import { spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import * as path from "node:path";
import { ArtifactStore, artifactRef } from "../artifacts/store";
import { environmentHash } from "../gate/run";
import {
  gateCacheKey,
  parseGateSeal,
  type GateSeal,
  type GateSealV2,
} from "../gate/seal";
import { pinnedGateTreeTarget, testFilesHash } from "../gate/tree";
import type { LedgerEvent } from "../ledger/events";

const INTEGRATION_REF = "refs/heads/alh/integration";
const RUN_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

type LandedEvent = Extract<LedgerEvent, { type: "landed" }>;
type GateSealedEvent = Extract<LedgerEvent, { type: "gate_sealed" }>;

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function sha256Hex(data: Uint8Array | string): string {
  return createHash("sha256").update(data).digest("hex");
}

function outputOf(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

/** Unique directory for post-gate evidence; keeps post-gate file basenames. */
export function uniquePostGateDir(baseDir: string, runId?: string): string {
  const runPart = runId !== undefined && RUN_ID_RE.test(runId) ? runId : "direct";
  return path.join(baseDir, `${runPart}-${randomBytes(6).toString("hex")}`);
}

function readSealAndBytes(sealPath: string): { seal: GateSeal; bytes: Buffer } {
  let bytes: Buffer;
  try {
    bytes = readFileSync(sealPath);
  } catch (error) {
    throw new Error(`could not read seal ${sealPath}: ${messageOf(error)}`);
  }
  let raw: unknown;
  try {
    raw = JSON.parse(bytes.toString("utf8"));
  } catch (error) {
    throw new Error(`invalid seal JSON in ${sealPath}: ${messageOf(error)}`);
  }
  const seal = parseGateSeal(raw, `invalid seal ${sealPath}`);
  return { seal, bytes };
}

export function verifySealAgainstRepo(projectRoot: string, seal: GateSealV2): void {
  const pinned = pinnedGateTreeTarget(projectRoot, seal.tree_hash);
  if (pinned !== seal.tree_hash) {
    throw new Error(
      `gate tree ${seal.tree_hash} is not pinned at refs/alh/gates/${seal.tree_hash}`,
    );
  }

  let actualTestFiles: string;
  try {
    actualTestFiles = testFilesHash(projectRoot, seal.tree_hash);
  } catch (error) {
    throw new Error(
      `could not verify seal test_files_hash for tree ${seal.tree_hash}: ${messageOf(error)}`,
    );
  }
  if (actualTestFiles !== seal.test_files_hash) {
    throw new Error(
      `seal test_files_hash mismatch: expected ${seal.test_files_hash}, computed ${actualTestFiles}`,
    );
  }

  let actualEnv: string;
  try {
    actualEnv = environmentHash(projectRoot, seal.tree_hash, seal.env_allow);
  } catch (error) {
    throw new Error(
      `could not verify seal env_hash for tree ${seal.tree_hash}: ${messageOf(error)}`,
    );
  }
  if (actualEnv !== seal.env_hash) {
    throw new Error(
      `seal env_hash mismatch: expected ${seal.env_hash}, computed ${actualEnv}`,
    );
  }

  const actualCacheKey = gateCacheKey({
    treeHash: seal.tree_hash,
    testFilesHash: seal.test_files_hash,
    commandId: seal.command_id,
    envHash: seal.env_hash,
  });
  if (actualCacheKey !== seal.cache_key) {
    throw new Error(
      `seal cache_key mismatch: expected ${seal.cache_key}, computed ${actualCacheKey}`,
    );
  }
}

function verifySealArtifactChain(input: {
  projectRoot: string;
  store: ArtifactStore;
  sealRef: string;
  logRef: string;
  expectedTreeHash: string;
  expectedCommandId?: string;
  source: string;
}): GateSealV2 {
  let sealBytes: Uint8Array;
  try {
    sealBytes = input.store.get(input.sealRef);
  } catch (error) {
    throw new Error(
      `${input.source}: gate seal artifact ${input.sealRef} is missing or corrupt: ${messageOf(error)}`,
    );
  }
  const computedSealRef = artifactRef(sha256Hex(sealBytes));
  if (computedSealRef !== input.sealRef) {
    throw new Error(
      `${input.source}: gate seal artifact ref ${input.sealRef} does not match seal bytes (${computedSealRef})`,
    );
  }
  let raw: unknown;
  try {
    raw = JSON.parse(Buffer.from(sealBytes).toString("utf8"));
  } catch (error) {
    throw new Error(
      `${input.source}: gate seal artifact ${input.sealRef} is not valid JSON: ${messageOf(error)}`,
    );
  }
  let seal: GateSeal;
  try {
    seal = parseGateSeal(raw, `${input.source}: gate seal artifact ${input.sealRef}`);
  } catch (error) {
    throw new Error(
      `${input.source}: invalid gate seal artifact ${input.sealRef}: ${messageOf(error)}`,
    );
  }
  if (seal.version !== 2) {
    throw new Error(
      `${input.source}: legacy v${seal.version} gate seal (version ${seal.version}) cannot be used; expected version 2`,
    );
  }
  if (seal.result !== "pass") {
    throw new Error(
      `${input.source}: gate seal result is ${JSON.stringify(seal.result)} (expected "pass")`,
    );
  }
  if (seal.tree_hash !== input.expectedTreeHash) {
    throw new Error(
      `${input.source}: gate seal tree_hash ${seal.tree_hash} does not match ${input.expectedTreeHash}`,
    );
  }
  if (input.expectedCommandId !== undefined && seal.command_id !== input.expectedCommandId) {
    throw new Error(
      `${input.source}: gate seal command_id ${seal.command_id} does not match event ${input.expectedCommandId}`,
    );
  }
  const expectedLogRef = artifactRef(seal.log_sha256);
  if (input.logRef !== expectedLogRef) {
    throw new Error(
      `${input.source}: log_ref ${input.logRef} does not match seal log hash ${seal.log_sha256} (expected ${expectedLogRef})`,
    );
  }
  let logBytes: Uint8Array;
  try {
    logBytes = input.store.get(input.logRef);
  } catch (error) {
    throw new Error(
      `${input.source}: gate log artifact ${input.logRef} is missing or corrupt: ${messageOf(error)}`,
    );
  }
  if (sha256Hex(logBytes) !== seal.log_sha256) {
    throw new Error(
      `${input.source}: gate log artifact does not hash to seal log_sha256 ${seal.log_sha256}`,
    );
  }
  verifySealAgainstRepo(input.projectRoot, seal);
  return seal;
}

/**
 * Verify that a seal file is an authentic v2 passing seal recorded in this
 * run's ledger/artifact store and matches the repository/tree hashes.
 */
export function verifyLandSealEvidence(input: {
  projectRoot: string;
  storeRoot: string;
  sealPath: string;
  events: readonly LedgerEvent[];
}): GateSealV2 {
  const { seal, bytes } = readSealAndBytes(input.sealPath);
  if (seal.version !== 2) {
    throw new Error(
      `legacy v${seal.version} gate seal (version ${seal.version}) cannot be used to land; expected version 2 (re-run gate run)`,
    );
  }
  if (seal.result !== "pass") {
    throw new Error(
      `refusing to land: seal result is ${JSON.stringify(seal.result)} (expected "pass")`,
    );
  }

  const store = ArtifactStore.open(input.storeRoot);
  const sealRef = artifactRef(sha256Hex(bytes));
  let storedSealBytes: Uint8Array;
  try {
    storedSealBytes = store.get(sealRef);
  } catch (error) {
    throw new Error(
      `gate seal ${sealRef} or its log evidence is not recorded in the artifact store: ${messageOf(error)}`,
    );
  }
  if (!Buffer.from(storedSealBytes).equals(bytes)) {
    throw new Error(
      `gate seal artifact ${sealRef} does not match seal file ${input.sealPath}`,
    );
  }

  const matching = input.events.find(
    (event): event is GateSealedEvent =>
      event.type === "gate_sealed" &&
      event.result === "pass" &&
      event.tree_hash === seal.tree_hash &&
      event.command_id === seal.command_id &&
      event.seal_ref === sealRef,
  );
  if (matching === undefined) {
    throw new Error(
      `gate seal/log evidence ${sealRef} for command ${seal.command_id} and tree ${seal.tree_hash} is not recorded as a passing gate_sealed event in this run ledger`,
    );
  }
  if (matching.log_ref === undefined) {
    throw new Error(`gate_sealed event for seal ${sealRef} is missing log_ref`);
  }
  const expectedLogRef = artifactRef(seal.log_sha256);
  if (matching.log_ref !== expectedLogRef) {
    throw new Error(
      `gate_sealed event log_ref ${matching.log_ref} does not match seal log hash ${seal.log_sha256} (expected ${expectedLogRef})`,
    );
  }
  verifySealArtifactChain({
    projectRoot: input.projectRoot,
    store,
    sealRef,
    logRef: matching.log_ref,
    expectedTreeHash: seal.tree_hash,
    expectedCommandId: seal.command_id,
    source: "land gate evidence",
  });
  return seal;
}

function runGit(projectRoot: string, args: readonly string[]) {
  return spawnSync("git", args, {
    cwd: projectRoot,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    maxBuffer: 256 * 1024 * 1024,
  });
}

function resolvePublishCommit(projectRoot: string, raw: string): string {
  const typeResult = runGit(projectRoot, ["cat-file", "-t", raw]);
  if (
    typeResult.error !== undefined ||
    typeResult.status !== 0 ||
    outputOf(typeResult.stdout) !== "commit"
  ) {
    throw new Error(`publish commit does not exist or is not a commit: ${raw}`);
  }
  const resolved = runGit(projectRoot, ["rev-parse", "--verify", `${raw}^{commit}`]);
  const commit = outputOf(resolved.stdout);
  if (resolved.error !== undefined || resolved.status !== 0 || commit === "") {
    throw new Error(`could not resolve publish commit: ${raw}`);
  }
  return commit;
}

function treeOfCommit(projectRoot: string, commit: string): string {
  const result = runGit(projectRoot, ["rev-parse", "--verify", `${commit}^{tree}`]);
  const tree = outputOf(result.stdout);
  if (result.error !== undefined || result.status !== 0 || tree === "") {
    throw new Error(`could not resolve tree for commit ${commit}`);
  }
  return tree;
}

function resolveIntegrationTip(projectRoot: string): string | undefined {
  const result = runGit(projectRoot, [
    "rev-parse",
    "--verify",
    "--quiet",
    `${INTEGRATION_REF}^{commit}`,
  ]);
  const tip = outputOf(result.stdout);
  if (result.error !== undefined || result.status !== 0 || tip === "") return undefined;
  return tip;
}

function checkPublishEvidence(input: {
  projectRoot: string;
  store: ArtifactStore;
  events: readonly LedgerEvent[];
  landedEvent: LandedEvent;
}): { ok: true } | { ok: false; error: string | undefined } {
  let lastError: string | undefined;
  const gateEvents = input.events.filter(
    (event): event is GateSealedEvent =>
      event.type === "gate_sealed" &&
      event.result === "pass" &&
      event.tree_hash === input.landedEvent.tree_hash,
  );
  for (const event of gateEvents) {
    if (event.seal_ref === undefined || event.log_ref === undefined) {
      lastError = `gate_sealed event for tree ${input.landedEvent.tree_hash} is missing seal_ref/log_ref`;
      continue;
    }
    try {
      verifySealArtifactChain({
        projectRoot: input.projectRoot,
        store: input.store,
        sealRef: event.seal_ref,
        logRef: event.log_ref,
        expectedTreeHash: input.landedEvent.tree_hash,
        expectedCommandId: event.command_id,
        source: `publish gate evidence for tree ${input.landedEvent.tree_hash}`,
      });
      return { ok: true };
    } catch (error) {
      lastError = messageOf(error);
    }
  }

  const sealRef = input.landedEvent.post_gate_seal_ref;
  const logRef = input.landedEvent.post_gate_log_ref;
  if (sealRef !== undefined && logRef !== undefined) {
    try {
      verifySealArtifactChain({
        projectRoot: input.projectRoot,
        store: input.store,
        sealRef,
        logRef,
        expectedTreeHash: input.landedEvent.tree_hash,
        source: `publish post-gate evidence for tree ${input.landedEvent.tree_hash}`,
      });
      return { ok: true };
    } catch (error) {
      return { ok: false, error: messageOf(error) };
    }
  }
  if (sealRef !== undefined || logRef !== undefined) {
    return {
      ok: false,
      error: `incomplete post-gate evidence on landed event for tree ${input.landedEvent.tree_hash}`,
    };
  }
  return { ok: false, error: lastError };
}

/**
 * Verify that a publish commit is a landed commit in this run with matching
 * pinned tree/gate evidence and is reachable from alh/integration.
 */
export function verifyPublishChain(input: {
  projectRoot: string;
  storeRoot: string;
  runId: string;
  events: readonly LedgerEvent[];
  commit: string;
}): { commit: string; treeHash: string; landedEvent: LandedEvent } {
  const commit = resolvePublishCommit(input.projectRoot, input.commit);
  const landedEvent = input.events.find(
    (event): event is LandedEvent =>
      event.type === "landed" && event.landed_commit === commit,
  );
  if (landedEvent === undefined) {
    throw new Error(`commit ${commit} was not recorded as landed in run ${input.runId}`);
  }
  const tree = treeOfCommit(input.projectRoot, commit);
  if (tree !== landedEvent.tree_hash) {
    throw new Error(
      `landed commit ${commit} tree ${tree} does not match landed event tree_hash ${landedEvent.tree_hash}`,
    );
  }
  const pinned = pinnedGateTreeTarget(input.projectRoot, landedEvent.tree_hash);
  if (pinned !== landedEvent.tree_hash) {
    throw new Error(
      `tree ${landedEvent.tree_hash} for landed commit ${commit} is not pinned at refs/alh/gates/${landedEvent.tree_hash}`,
    );
  }

  const store = ArtifactStore.open(input.storeRoot);
  const evidence = checkPublishEvidence({
    projectRoot: input.projectRoot,
    store,
    events: input.events,
    landedEvent,
  });
  if (!evidence.ok) {
    const detail =
      evidence.error ??
      `no gate_sealed or post-gate evidence for tree ${landedEvent.tree_hash} in run ${input.runId}`;
    throw new Error(
      `missing or invalid gate evidence for landed commit ${commit} (tree ${landedEvent.tree_hash}): ${detail}`,
    );
  }

  const integrationTip = resolveIntegrationTip(input.projectRoot);
  if (integrationTip === undefined) {
    throw new Error(
      `cannot publish commit ${commit}: integration ref ${INTEGRATION_REF} does not exist`,
    );
  }
  const ancestor = runGit(input.projectRoot, [
    "merge-base",
    "--is-ancestor",
    commit,
    integrationTip,
  ]);
  if (ancestor.error !== undefined || ancestor.status === 1) {
    throw new Error(`landed commit ${commit} is not reachable from ${INTEGRATION_REF}`);
  }
  if (ancestor.status !== 0) {
    throw new Error(
      `could not verify landed commit ${commit} is reachable from ${INTEGRATION_REF}: ${outputOf(ancestor.stderr)}`,
    );
  }
  return { commit, treeHash: landedEvent.tree_hash, landedEvent };
}
