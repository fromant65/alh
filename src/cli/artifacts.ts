import { mkdirSync, statSync, writeFileSync } from "node:fs";
import * as path from "node:path";
import {
  ArtifactStore,
  parseArtifactRef,
  type ArtifactKind,
  type ArtifactMetaInput,
} from "../artifacts/store";
import { storeRoot } from "../store/paths";
import {
  messageOf,
  optionalRunId,
  parseFlags,
  requireFlag,
  resolveCwd,
  resolveFromCwd,
  writeJson,
} from "./args";

const ARTIFACT_KINDS: readonly ArtifactKind[] = [
  "diff",
  "file",
  "report",
  "log",
  "screenshot",
  "design",
  "evidence",
];

function parseArtifactKind(raw: string): ArtifactKind {
  if (!(ARTIFACT_KINDS as readonly string[]).includes(raw)) {
    throw new Error(
      `invalid artifact kind: ${raw} (expected one of: ${ARTIFACT_KINDS.join(", ")})`,
    );
  }
  return raw as ArtifactKind;
}

export function artifactPutCommand(args: readonly string[]): number {
  const { flags } = parseFlags(args, [
    "--file",
    "--kind",
    "--producer",
    "--run",
    "--task",
    "--media-type",
    "--cwd",
  ]);
  const fileFlag = requireFlag(flags, "--file");
  const kind = parseArtifactKind(requireFlag(flags, "--kind"));
  const producer = requireFlag(flags, "--producer");
  const runId = optionalRunId(flags);
  const taskId = flags["--task"];
  const mediaType = flags["--media-type"];
  const cwd = resolveCwd(flags);
  const filePath = resolveFromCwd(cwd, fileFlag);

  let stat;
  try {
    stat = statSync(filePath);
  } catch (error) {
    throw new Error(`could not read artifact file ${filePath}: ${messageOf(error)}`);
  }
  if (!stat.isFile()) {
    throw new Error(`artifact path is not a file: ${filePath}`);
  }

  const meta: ArtifactMetaInput = {
    kind,
    producer,
    ...(runId !== undefined ? { run_id: runId } : {}),
    ...(taskId !== undefined ? { task_id: taskId } : {}),
    ...(mediaType !== undefined ? { media_type: mediaType } : {}),
  };
  const store = ArtifactStore.open(storeRoot(cwd));
  let result;
  try {
    result = store.putFile(filePath, meta);
  } catch (error) {
    throw new Error(`could not store artifact ${filePath}: ${messageOf(error)}`);
  }
  writeJson(result);
  return 0;
}

export function artifactStatCommand(args: readonly string[]): number {
  const { flags } = parseFlags(args, ["--ref", "--cwd"]);
  const ref = requireFlag(flags, "--ref");
  const cwd = resolveCwd(flags);
  const stat = ArtifactStore.open(storeRoot(cwd)).stat(ref);
  writeJson(stat);
  return 0;
}

export function artifactGetCommand(args: readonly string[]): number {
  const { flags } = parseFlags(args, ["--ref", "--out", "--cwd"]);
  const ref = requireFlag(flags, "--ref");
  const outFlag = requireFlag(flags, "--out");
  const cwd = resolveCwd(flags);
  const outPath = resolveFromCwd(cwd, outFlag);
  const store = ArtifactStore.open(storeRoot(cwd));
  const data = store.get(ref);
  const sha256 = parseArtifactRef(ref);
  mkdirSync(path.dirname(outPath), { recursive: true });
  writeFileSync(outPath, data);
  writeJson({ ref, sha256, bytes: data.byteLength, out_path: outPath });
  return 0;
}
