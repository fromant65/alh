import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, renameSync, writeFileSync } from "node:fs";
import * as path from "node:path";
import { HandoffInvalidError, validateHandoff } from "../adapter/handoff";
import { ArtifactStore, type ArtifactStat } from "../artifacts/store";
import { runBaseline, type BaselineFailure } from "../brief/baseline";
import { renderBrief } from "../brief/render";
import { persistSpec } from "../brief/spec";
import { step } from "../fsm/step";
import { TABLE } from "../fsm/table";
import type { FsmEvent, FsmState, TransitionContext } from "../fsm/types";
import { runGate } from "../gate/run";
import type { GateSeal } from "../gate/seal";
import { gitTreeHash } from "../gate/tree";
import { HANDOFF_STATUSES, type HandoffStatus, type NewEvent } from "../ledger/events";
import { RunLog } from "../ledger/log";
import { landTask } from "../landing/land";
import { ConversationLog } from "../orchestrator/conversation";
import { buildSeed } from "../orchestrator/seed";
import { projectId, runDir as resolveRunDir } from "../store/paths";
import { extractAmbiguityTarget, runClarifyFlow } from "./clarify-flow";
import { briefTaskId, DriverError, type DirectRunInput } from "./run";

export interface FeatureTaskResult {
  taskId: string;
  landedCommit: string;
  gateTree: string;
}

export interface FeatureAdvisoryResult {
  taskId: string;
  role: "researcher" | "architect";
  handoffRef: string;
}

export interface FeatureRunResult {
  runId: string;
  outcome: "done" | "escalated" | "paused";
  finalState: FsmState;
  landedCommit?: string;
  integrationRef?: string;
  gateTree?: string;
  taskId?: string;
  tasks: FeatureTaskResult[];
  advisories: FeatureAdvisoryResult[];
}

type PlanRole = "builder" | "researcher" | "architect";

interface PlanTask {
  id: string;
  role: PlanRole;
  title?: string;
  acceptance: string[];
  paths?: string[];
  deps: string[];
}

type Finding = Record<string, unknown>;

interface BriefArtifactEntry {
  path: string;
  sha256: string;
  kind: string;
  description: string;
}

interface TaskContext {
  input: DirectRunInput;
  task: PlanTask;
  worktree: string;
  baseCommit: string;
  specRef: string;
  taskDir: string;
  allowedPaths: string[];
  acceptanceCriteria: Array<{
    id: string;
    text: string;
    verification_method: string;
  }>;
  knownBaseFailures: BaselineFailure[];
  resolvedModel: { provider: string; model: string };
  constraintEpoch: number;
}

interface CurrentGate {
  seal: GateSeal;
  gateLogStat: ArtifactStat;
  gateSealStat: ArtifactStat;
}

interface ReproEvidence {
  baselineTestRef: string;
  logStat: ArtifactStat;
  sealStat: ArtifactStat;
  treeHash: string;
}

interface HandoffValidation {
  handoff?: Record<string, unknown>;
  errors: string[];
}

interface NormalizedVerdict {
  verdict: "pass" | "fail" | "blocked";
  blocking: Finding[];
  criteriaMet: boolean;
  blockedReason?: string;
}

type BuilderStepResult =
  | { kind: "handoff"; handoff: Record<string, unknown> }
  | { kind: "escalated"; result: FeatureRunResult };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function git(cwd: string, args: readonly string[]): string {
  try {
    return execFileSync("git", args, {
      cwd,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      maxBuffer: 256 * 1024 * 1024,
    }).trim();
  } catch (error) {
    throw new Error(`git ${args.join(" ")} failed in ${cwd}: ${messageOf(error)}`);
  }
}

function gitRaw(cwd: string, args: readonly string[]): string {
  try {
    return execFileSync("git", args, {
      cwd,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      maxBuffer: 256 * 1024 * 1024,
    });
  } catch (error) {
    throw new Error(`git ${args.join(" ")} failed in ${cwd}: ${messageOf(error)}`);
  }
}

function initialCounters(): TransitionContext["counters"] {
  return {
    repair: 0,
    verify: 0,
    replan: 0,
    schema_repair: 0,
    handoff_invalid: 0,
    infra_retry: 0,
    stall: 0,
    transitions: 0,
  };
}

export const MAX_VERIFY_PER_TASK = 3;

export function incrementVerifyCount(current: number, taskId: string): number {
  if (current >= MAX_VERIFY_PER_TASK) {
    throw new DriverError(
      "verify",
      `task '${taskId}' exceeded the per-task verify ceiling of ${MAX_VERIFY_PER_TASK}`,
    );
  }
  return current + 1;
}

function resolveModel(model: string): { provider: string; model: string } {
  const slash = model.indexOf("/");
  return {
    provider: slash > 0 ? model.slice(0, slash) : model,
    model,
  };
}

function parsePlan(decision: unknown): PlanTask[] {
  if (!isRecord(decision)) {
    throw new DriverError("task", "plan decision must be an object");
  }
  if (decision["design_required"] === true) {
    throw new DriverError("task", "design_required plans are not supported in this slice");
  }
  const tasksRaw = decision["tasks"];
  if (!Array.isArray(tasksRaw) || tasksRaw.length === 0) {
    throw new DriverError("task", "plan decision must contain at least one task");
  }

  interface RawPlanTask {
    rawId: string;
    mappedId: string;
    role: PlanRole;
    title?: string;
    deps: string[];
    acceptance: string[];
    paths?: string[];
  }

  const rawTasks: RawPlanTask[] = [];
  const rawToMapped = new Map<string, string>();
  const mappedIds = new Set<string>();
  for (let index = 0; index < tasksRaw.length; index += 1) {
    const raw = tasksRaw[index];
    if (!isRecord(raw)) {
      throw new DriverError("task", `plan task ${index + 1} must be an object`);
    }
    const rawId = raw["id"];
    if (typeof rawId !== "string" || rawId.length === 0) {
      throw new DriverError("task", `plan task ${index + 1} must have a non-empty id`);
    }
    const role = raw["role"];
    if (role !== "builder" && role !== "researcher" && role !== "architect") {
      throw new DriverError(
        "task",
        `plan task '${rawId}' must have role 'builder', 'researcher' or 'architect', got ${JSON.stringify(role)}`,
      );
    }
    let title: string | undefined;
    const titleRaw = raw["title"];
    if (titleRaw !== undefined) {
      if (typeof titleRaw !== "string") {
        throw new DriverError("task", `plan task '${rawId}' title must be a string`);
      }
      if (titleRaw.length > 0) title = titleRaw;
    }
    const depsRaw = raw["deps"];
    if (!Array.isArray(depsRaw) || depsRaw.some((item) => typeof item !== "string")) {
      throw new DriverError("task", `plan task '${rawId}' deps must be an array of strings`);
    }
    if (raw["design_required"] === true) {
      throw new DriverError("task", "design_required tasks are not supported in this slice");
    }
    const acceptanceRaw = raw["acceptance"];
    if (
      !Array.isArray(acceptanceRaw) ||
      acceptanceRaw.length === 0 ||
      acceptanceRaw.some((item) => typeof item !== "string")
    ) {
      throw new DriverError(
        "task",
        `plan task '${rawId}' acceptance must be a non-empty array of strings`,
      );
    }
    let paths: string[] | undefined;
    const pathsRaw = raw["paths"];
    if (pathsRaw !== undefined) {
      if (
        !Array.isArray(pathsRaw) ||
        pathsRaw.some((item) => typeof item !== "string")
      ) {
        throw new DriverError("task", `plan task '${rawId}' paths must be an array of strings`);
      }
      if (pathsRaw.length > 0) paths = pathsRaw as string[];
    }

    const mappedId = briefTaskId(rawId);
    if (mappedIds.has(mappedId)) {
      throw new DriverError("task", `plan task ids map to duplicate id '${mappedId}'`);
    }
    mappedIds.add(mappedId);
    rawToMapped.set(rawId, mappedId);
    const parsed: RawPlanTask = {
      rawId,
      mappedId,
      role,
      deps: depsRaw as string[],
      acceptance: acceptanceRaw as string[],
    };
    if (title !== undefined) parsed.title = title;
    if (paths !== undefined) parsed.paths = paths;
    rawTasks.push(parsed);
  }

  for (const rawTask of rawTasks) {
    for (const dep of rawTask.deps) {
      if (dep === rawTask.rawId) {
        throw new DriverError("task", `plan task '${rawTask.rawId}' depends on itself`);
      }
      if (!rawToMapped.has(dep)) {
        throw new DriverError(
          "task",
          `plan task '${rawTask.rawId}' has unknown dependency '${dep}'`,
        );
      }
    }
  }

  const tasks: PlanTask[] = rawTasks.map((rawTask) => {
    const task: PlanTask = {
      id: rawTask.mappedId,
      role: rawTask.role,
      acceptance: [...rawTask.acceptance],
      deps: rawTask.deps.map((dep) => rawToMapped.get(dep)!),
    };
    if (rawTask.title !== undefined) task.title = rawTask.title;
    if (rawTask.paths !== undefined) task.paths = [...rawTask.paths];
    return task;
  });

  const taskById = new Map(tasks.map((task) => [task.id, task]));
  const visitState = new Map<string, "visiting" | "done">();
  const stack: string[] = [];
  const visit = (id: string): void => {
    const current = visitState.get(id);
    if (current === "done") return;
    if (current === "visiting") {
      const start = stack.indexOf(id);
      const cycle = [...stack.slice(start), id];
      throw new DriverError("task", `plan task graph has a cycle: ${cycle.join(" -> ")}`);
    }
    visitState.set(id, "visiting");
    stack.push(id);
    const task = taskById.get(id);
    if (task === undefined) {
      throw new DriverError("task", `plan task '${id}' is missing from the plan`);
    }
    for (const dep of task.deps) visit(dep);
    stack.pop();
    visitState.set(id, "done");
  };
  for (const task of tasks) visit(task.id);

  return tasks;
}

function validateRepairDecision(decision: unknown, taskId: string): string {
  if (!isRecord(decision)) {
    throw new DriverError("repair", "repair decision must be an object");
  }
  if (decision["task_id"] !== taskId) {
    throw new DriverError(
      "repair",
      `repair decision task_id must be '${taskId}', got ${JSON.stringify(decision["task_id"])}`,
    );
  }
  const strategy = decision["strategy"];
  if (typeof strategy !== "string" || strategy.trim().length === 0) {
    throw new DriverError("repair", "repair decision must include a non-empty strategy");
  }
  return strategy;
}

function handoffErrorMessages(error: HandoffInvalidError): string[] {
  const messages = [error.message];
  for (const detail of error.errors) {
    if (!error.message.includes(detail)) messages.push(detail);
  }
  return messages;
}

function validateRoleHandoff(
  raw: unknown,
  expected: {
    role: "builder" | "verifier" | "researcher" | "architect";
    taskId: string;
    runId: string;
    constraintEpoch: number;
  },
): HandoffValidation {
  const errors: string[] = [];
  let handoff: Record<string, unknown> | undefined;
  try {
    handoff = validateHandoff(raw);
  } catch (error) {
    if (!(error instanceof HandoffInvalidError)) throw error;
    errors.push(...handoffErrorMessages(error));
  }
  if (handoff !== undefined) {
    const role = handoff["role"];
    if (role !== expected.role) {
      errors.push(
        `handoff role must be '${expected.role}', got ${JSON.stringify(role)}`,
      );
    }
    const taskId = handoff["task_id"];
    if (taskId !== expected.taskId) {
      errors.push(
        `handoff task_id must be '${expected.taskId}', got ${JSON.stringify(taskId)}`,
      );
    }
    const runId = handoff["run_id"];
    if (runId !== expected.runId) {
      errors.push(
        `handoff run_id must be '${expected.runId}', got ${JSON.stringify(runId)}`,
      );
    }
    const epoch = handoff["constraint_epoch"];
    if (epoch !== expected.constraintEpoch) {
      errors.push(
        `handoff constraint_epoch must be ${expected.constraintEpoch}, got ${JSON.stringify(epoch)}`,
      );
    }
  }
  if (handoff !== undefined && errors.length === 0) {
    return { handoff, errors };
  }
  return { errors };
}

function schemaHint(coreDir: string | undefined, exampleName: string): string {
  if (coreDir === undefined) return "";
  return (
    ` It must validate against ${path.join(coreDir, "schemas", "handoff.v1.1.json")} ` +
    `(with ${path.join(coreDir, "schemas", "common.v1.json")}); ` +
    `an example is at ${path.join(coreDir, "examples", exampleName)}.`
  );
}

function builderInitialMessage(
  briefPath: string,
  handoffPath: string,
  coreDir: string | undefined,
): string {
  return (
    `Read the task brief at ${briefPath} and follow it. ` +
    `Write your Builder handoff JSON to ${handoffPath}.` +
    schemaHint(coreDir, "builder-handoff.valid.json") +
    ` Do not commit.`
  );
}

function builderCorrectionMessage(
  errors: readonly string[],
  briefPath: string,
  handoffPath: string,
  coreDir: string | undefined,
): string {
  return (
    `The previous Builder handoff was invalid: ${errors.join("; ")}. ` +
    `Read the task brief at ${briefPath} and follow it. ` +
    `Write a corrected Builder handoff JSON to ${handoffPath}.` +
    schemaHint(coreDir, "builder-handoff.valid.json") +
    ` Do not commit.`
  );
}

function verifierInitialMessage(
  briefPath: string,
  handoffPath: string,
  coreDir: string | undefined,
): string {
  return (
    `Read the verification brief at ${briefPath} and follow it. ` +
    `Write your Verifier handoff JSON to ${handoffPath}.` +
    schemaHint(coreDir, "verifier-handoff.valid.json") +
    ` Do not modify files and do not commit.`
  );
}

function verifierCorrectionMessage(
  errors: readonly string[],
  briefPath: string,
  handoffPath: string,
  coreDir: string | undefined,
): string {
  return (
    `The previous Verifier handoff was invalid: ${errors.join("; ")}. ` +
    `Read the verification brief at ${briefPath} and follow it. ` +
    `Write a corrected Verifier handoff JSON to ${handoffPath}.` +
    schemaHint(coreDir, "verifier-handoff.valid.json") +
    ` Do not modify files and do not commit.`
  );
}

function advisoryLabel(role: "researcher" | "architect"): string {
  return role === "researcher" ? "Researcher" : "Architect";
}

function advisoryExampleName(role: "researcher" | "architect"): string {
  return role === "researcher"
    ? "researcher-handoff.valid.json"
    : "architect-handoff.valid.json";
}

function advisoryInitialMessage(
  role: "researcher" | "architect",
  briefPath: string,
  handoffPath: string,
  coreDir: string | undefined,
): string {
  return (
    `Read the task brief at ${briefPath} and follow it. ` +
    `Write your ${advisoryLabel(role)} handoff JSON to ${handoffPath}.` +
    schemaHint(coreDir, advisoryExampleName(role)) +
    ` Do not modify files and do not commit.`
  );
}

function advisoryCorrectionMessage(
  role: "researcher" | "architect",
  errors: readonly string[],
  briefPath: string,
  handoffPath: string,
  coreDir: string | undefined,
): string {
  return (
    `The previous ${advisoryLabel(role)} handoff was invalid: ${errors.join("; ")}. ` +
    `Read the task brief at ${briefPath} and follow it. ` +
    `Write a corrected ${advisoryLabel(role)} handoff JSON to ${handoffPath}.` +
    schemaHint(coreDir, advisoryExampleName(role)) +
    ` Do not modify files and do not commit.`
  );
}

function renderDraft(draft: Record<string, unknown>): string {
  try {
    return renderBrief(draft).json;
  } catch (error) {
    throw new DriverError("brief", messageOf(error));
  }
}

function artifactEntry(stat: ArtifactStat, description: string): BriefArtifactEntry {
  return {
    path: stat.ref,
    sha256: stat.sha256,
    kind: stat.kind,
    description,
  };
}

function mergeArtifactEntries(
  ...groups: readonly (readonly BriefArtifactEntry[])[]
): BriefArtifactEntry[] {
  const merged: BriefArtifactEntry[] = [];
  const seen = new Set<string>();
  for (const group of groups) {
    for (const entry of group) {
      if (seen.has(entry.path)) continue;
      seen.add(entry.path);
      merged.push({ ...entry });
    }
  }
  return merged;
}

function dependencyArtifacts(
  task: PlanTask,
  completedArtifacts: ReadonlyMap<string, BriefArtifactEntry[]>,
): BriefArtifactEntry[] {
  const groups: BriefArtifactEntry[][] = [];
  for (const dep of task.deps) {
    const entries = completedArtifacts.get(dep);
    if (entries !== undefined) groups.push(entries);
  }
  return mergeArtifactEntries(...groups);
}

function reproArtifactEntries(repro: ReproEvidence): BriefArtifactEntry[] {
  return [
    artifactEntry(repro.logStat, "Sealed red reproduction log on the base commit"),
    artifactEntry(
      repro.sealStat,
      "Sealed red reproduction gate evidence on the base commit",
    ),
  ];
}

function reproBriefGoal(goal: string): string {
  const text = `Write a failing reproduction test for: ${goal}`;
  return text.length > 1000 ? text.slice(0, 1000) : text;
}

function reproBriefContext(attempt: number): string {
  const core =
    "REPRODUCE: write or update ONLY the reproduction test so it fails on the unmodified base commit; do not implement the fix. The harness copies the worktree changes to a clean base-commit worktree and runs the task commands there.";
  const text =
    attempt > 1
      ? `The previous reproduction did not fail on base. ${core}`
      : core;
  return text.length > 4000 ? text.slice(0, 4000) : text;
}

const BUGFIX_BUILDER_CONTEXT =
  "The reproduction test is already in the worktree and failed in the sealed base run; implement the fix and keep the reproduction test.";

function stringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === "string");
}

function builderBriefDraft(
  ctx: TaskContext,
  options: {
    attempt: number;
    phase: "implement" | "repair";
    tempDir: string;
    priorFindings?: Finding[];
    artifacts?: BriefArtifactEntry[];
    contextText?: string;
    goalText?: string;
    baselineTestRef?: string;
  },
): Record<string, unknown> {
  const draft: Record<string, unknown> = {
    brief_version: "1.1",
    task_id: ctx.task.id,
    run_id: ctx.input.runId,
    role: "builder",
    phase: options.phase,
    goal: options.goalText ?? ctx.input.goal,
    context: options.contextText ?? ctx.input.goal,
    scope: [...ctx.allowedPaths],
    non_goals: [],
    acceptance_criteria: ctx.acceptanceCriteria.map((criterion) => ({
      ...criterion,
    })),
    constraints: [...ctx.input.constraints],
    allowed_paths: [...ctx.allowedPaths],
    spec_ref: ctx.specRef,
    worktree: ctx.worktree,
    base_commit: ctx.baseCommit,
    temp_dir: options.tempDir,
    commands: ctx.input.commands.map((command) => ({ ...command })),
    requires: { ...ctx.input.requires },
    known_base_failures: ctx.knownBaseFailures.map((failure) => ({ ...failure })),
    risk: ctx.input.risk,
    profile: ctx.input.profile,
    constraint_epoch: ctx.constraintEpoch,
    attempt: options.attempt,
    model_resolution: {
      role: "builder",
      tier: "exec",
      provider: ctx.resolvedModel.provider,
      model: ctx.resolvedModel.model,
    },
    permission_profile: {
      read: "repo",
      write: "worktree",
      shell: "allowlist",
      network: "none",
      secrets: "deny",
      external_dirs: [options.tempDir],
    },
    expected_output: "builder_handoff_v1.1",
  };
  if (options.priorFindings !== undefined) {
    draft["prior_findings"] = options.priorFindings.map((finding) => ({ ...finding }));
  }
  if (options.artifacts !== undefined) {
    draft["artifacts"] = options.artifacts.map((entry) => ({ ...entry }));
  }
  if (options.baselineTestRef !== undefined) {
    draft["baseline_test_ref"] = options.baselineTestRef;
  }
  return draft;
}

function verifierBriefDraft(
  ctx: TaskContext,
  options: {
    attempt: number;
    verifyDir: string;
    seal: GateSeal;
    gateLogStat: ArtifactStat;
    gateSealStat: ArtifactStat;
    baselineLogStat: ArtifactStat;
    diffStat: ArtifactStat;
    changedFiles: string[];
    builderHandoff: Record<string, unknown>;
    priorFindings?: Finding[];
    baselineTestRef?: string;
    reproArtifacts?: BriefArtifactEntry[];
  },
): Record<string, unknown> {
  const context =
    `Task ${ctx.task.id}. Builder status: ${String(options.builderHandoff["status"])}. ` +
    `Gate command: ${ctx.input.gateCommand.join(" ")}. Gate result: ${options.seal.result}. ` +
    `Gate tree: ${options.seal.tree_hash}. Gate command id: ${options.seal.command_id}. ` +
    `Verify the diff, acceptance criteria, and sealed evidence independently; ` +
    `do not rely on the builder summary.`;
  const boundedContext = context.length > 4000 ? context.slice(0, 4000) : context;
  const artifacts: BriefArtifactEntry[] = [
    artifactEntry(options.gateLogStat, "Gate log sealed by the harness"),
    artifactEntry(options.gateSealStat, "Sealed gate evidence"),
    artifactEntry(options.baselineLogStat, "Baseline gate log at base commit"),
    artifactEntry(options.diffStat, "Diff under verification"),
  ];
  if (options.reproArtifacts !== undefined) {
    for (const entry of options.reproArtifacts) artifacts.push({ ...entry });
  }
  const draft: Record<string, unknown> = {
    brief_version: "1.1",
    task_id: ctx.task.id,
    run_id: ctx.input.runId,
    role: "verifier",
    phase: "verify",
    goal: `Independently verify task ${ctx.task.id} against its acceptance criteria and sealed gate evidence.`,
    context: boundedContext,
    scope: [...ctx.allowedPaths],
    non_goals: [],
    acceptance_criteria: ctx.acceptanceCriteria.map((criterion) => ({
      ...criterion,
    })),
    constraints: [...ctx.input.constraints],
    artifacts,
    worktree: ctx.worktree,
    base_commit: ctx.baseCommit,
    temp_dir: options.verifyDir,
    commands: ctx.input.commands.map((command) => ({ ...command })),
    requires: { ...ctx.input.requires },
    known_base_failures: ctx.knownBaseFailures.map((failure) => ({ ...failure })),
    risk: ctx.input.risk,
    profile: ctx.input.profile,
    constraint_epoch: ctx.constraintEpoch,
    attempt: options.attempt,
    spec_ref: ctx.specRef,
    gate_ref: options.gateSealStat.ref,
    gate_command_id: options.seal.command_id,
    baseline_test_ref: options.baselineTestRef ?? options.baselineLogStat.ref,
    diff_ref: options.diffStat.ref,
    changed_files: [...options.changedFiles],
    builder_assumptions: stringArray(options.builderHandoff["assumptions"]),
    builder_risks: stringArray(options.builderHandoff["risks"]),
    model_resolution: {
      role: "verifier",
      tier: "review",
      provider: ctx.resolvedModel.provider,
      model: ctx.resolvedModel.model,
    },
    permission_profile: {
      read: "repo",
      write: "temp_dir",
      shell: "allowlist",
      network: "none",
      secrets: "deny",
      external_dirs: [options.verifyDir],
    },
    expected_output: "verifier_handoff_v1.1",
  };
  if (options.priorFindings !== undefined) {
    draft["prior_findings"] = options.priorFindings.map((finding) => ({ ...finding }));
  }
  return draft;
}

function advisoryBriefDraft(
  ctx: TaskContext,
  options: {
    role: "researcher" | "architect";
    tempDir: string;
    artifacts?: BriefArtifactEntry[];
  },
): Record<string, unknown> {
  const role = options.role;
  const rawGoal =
    ctx.task.title !== undefined && ctx.task.title.trim().length > 0
      ? ctx.task.title
      : ctx.input.goal;
  const goal = rawGoal.length > 1000 ? rawGoal.slice(0, 1000) : rawGoal;
  const hasArtifacts = options.artifacts !== undefined && options.artifacts.length > 0;
  const contextText =
    `Read-only task ${ctx.task.id}. Follow the ${role} role charter. ` +
    `Inspect the repository at base_commit ${ctx.baseCommit} in ${ctx.worktree}; ` +
    `do not modify files. Use dependency artifacts if provided. ` +
    `Do not commit or push.` +
    (hasArtifacts ? " Dependency handoff artifacts are listed in the artifacts field." : "");
  const context = contextText.length > 4000 ? contextText.slice(0, 4000) : contextText;
  const draft: Record<string, unknown> = {
    brief_version: "1.1",
    task_id: ctx.task.id,
    run_id: ctx.input.runId,
    role,
    phase: role === "researcher" ? "research" : "design",
    goal,
    context,
    scope: [...ctx.allowedPaths],
    non_goals: [
      "Modify repository files, tests, or artifacts.",
      "Commit or push changes.",
    ],
    constraints: [...ctx.input.constraints],
    spec_ref: ctx.specRef,
    worktree: ctx.worktree,
    base_commit: ctx.baseCommit,
    temp_dir: options.tempDir,
    requires: { ...ctx.input.requires },
    risk: ctx.input.risk,
    profile: ctx.input.profile,
    constraint_epoch: ctx.constraintEpoch,
    attempt: 1,
    model_resolution: {
      role,
      tier: role === "researcher" ? "review" : "lead",
      provider: ctx.resolvedModel.provider,
      model: ctx.resolvedModel.model,
    },
    permission_profile: {
      read: "repo",
      write: "temp_dir",
      shell: role === "researcher" ? "allowlist" : "none",
      network: "none",
      secrets: "deny",
      external_dirs: [options.tempDir],
    },
    expected_output:
      role === "researcher" ? "research_handoff_v1.1" : "design_handoff_v1.1",
  };
  if (hasArtifacts) {
    draft["artifacts"] = options.artifacts!.map((entry) => ({ ...entry }));
  }
  return draft;
}

function normalizeIssueText(issue: string): string {
  return issue
    .normalize("NFKC")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim()
    .replace(/[.!;:]+$/, "")
    .trim();
}

function normalizeVerifierVerdict(
  handoff: Record<string, unknown>,
  options: {
    acceptanceIds: readonly string[];
    handoffRef: string;
    priorBatch?: Finding[];
  },
): NormalizedVerdict {
  const rawVerdict = handoff["verdict"];
  const status = handoff["status"];
  if (rawVerdict === "blocked" || status === "blocked") {
    const blockedReason =
      typeof handoff["blocked_reason"] === "string"
        ? handoff["blocked_reason"]
        : typeof handoff["summary"] === "string"
          ? handoff["summary"]
          : "verifier blocked";
    return {
      verdict: "blocked",
      blocking: [],
      criteriaMet: false,
      blockedReason,
    };
  }

  const findingsRaw = Array.isArray(handoff["findings"]) ? handoff["findings"] : [];
  const rawBlockers: Finding[] = [];
  for (const raw of findingsRaw) {
    if (!isRecord(raw)) continue;
    const severity = raw["severity"];
    if (
      (severity === "blocker" || severity === "critical") &&
      typeof raw["issue"] === "string"
    ) {
      rawBlockers.push(raw);
    }
  }

  const blocking: Finding[] = [];
  let demotedCount = 0;
  const priorBatch = options.priorBatch;
  if (priorBatch !== undefined) {
    const priorIssues = new Set(
      priorBatch
        .map((finding) =>
          typeof finding["issue"] === "string"
            ? normalizeIssueText(finding["issue"])
            : "",
        )
        .filter((issue) => issue.length > 0),
    );
    for (const finding of rawBlockers) {
      const issue = normalizeIssueText(finding["issue"] as string);
      if (issue.length > 0 && priorIssues.has(issue)) blocking.push(finding);
      else demotedCount += 1;
    }
  } else {
    blocking.push(...rawBlockers);
  }

  const criteriaRaw = Array.isArray(handoff["criteria"]) ? handoff["criteria"] : [];
  const passedCriteria = new Set<string>();
  for (const raw of criteriaRaw) {
    if (!isRecord(raw)) continue;
    const id = raw["criterion_id"];
    if (typeof id === "string" && raw["status"] === "pass") passedCriteria.add(id);
  }
  let criteriaMet = true;
  for (const id of options.acceptanceIds) {
    if (!passedCriteria.has(id)) {
      criteriaMet = false;
      blocking.push({
        severity: "blocker",
        issue: `acceptance criterion ${id} not met`,
        evidence_ref: options.handoffRef,
      });
    }
  }

  if (
    rawVerdict === "fail" &&
    blocking.length === 0 &&
    criteriaMet &&
    !(priorBatch !== undefined && demotedCount > 0)
  ) {
    blocking.push({
      severity: "blocker",
      issue: "verifier returned fail without blocking findings",
      evidence_ref: options.handoffRef,
    });
  }

  if (status !== "done") {
    blocking.push({
      severity: "blocker",
      issue: `verifier handoff status ${String(status)} is not done`,
      evidence_ref: options.handoffRef,
    });
  }

  const passed = status === "done" && blocking.length === 0 && criteriaMet;
  return {
    verdict: passed ? "pass" : "fail",
    blocking,
    criteriaMet,
  };
}

/**
 * Drive one Feature run end to end: validate the task graph, dispatch ready
 * builder tasks in plan order, land each on the integration branch and repeat
 * until done or escalated. The Orchestrator decisions and role execution are
 * injected; git worktrees, baseline, gate, verification, repair, landing,
 * artifacts, conversation and ledger are real.
 */
export async function runFeature(input: DirectRunInput): Promise<FeatureRunResult> {
  return runFeatureEngine(input, "feature");
}

/**
 * Drive one Bugfix run: the same multi-task engine as Feature, with every
 * task treated as class "bugfix" and required to reproduce on a clean base
 * worktree before BUILD.
 */
export async function runBugfix(input: DirectRunInput): Promise<FeatureRunResult> {
  return runFeatureEngine(input, "bugfix");
}

async function runFeatureEngine(
  input: DirectRunInput,
  mode: "feature" | "bugfix",
): Promise<FeatureRunResult> {
  let stage = "resolve";
  try {
    const projectRoot = path.resolve(input.projectRoot);
    const storeRoot = path.resolve(input.storeRoot);
    const worktreeRoot = path.resolve(input.worktreeRoot);
    const initialBaseCommit = input.baseCommit ?? git(projectRoot, ["rev-parse", "HEAD"]);
    const branch =
      input.branch ?? git(projectRoot, ["rev-parse", "--abbrev-ref", "HEAD"]);
    const pid = projectId(projectRoot);

    stage = "spec";
    const runDirPath = resolveRunDir(storeRoot, input.runId);
    mkdirSync(runDirPath, { recursive: true });
    const artifacts = ArtifactStore.open(storeRoot);
    const specStat = persistSpec(artifacts, input.requestText, { runId: input.runId });
    const specRef = specStat.ref;

    stage = "seed";
    const seed = buildSeed({
      charter: input.charter,
      goal: input.goal,
      constraints: input.constraints,
      repo: {
        base_commit: initialBaseCommit,
        branch,
        worktree: projectRoot,
      },
      spec_ref: specRef,
      constraint_epoch: 0,
    });
    const conversation = ConversationLog.open(runDirPath);
    for (const message of seed) {
      conversation.append({
        role: message.role,
        kind: "seed",
        content: message.content,
      });
    }

    stage = "ledger";
    const log = RunLog.open(storeRoot, input.runId);
    log.append({
      type: "run_started",
      mode,
      goal: input.goal,
      constraint_epoch: 0,
    });
    log.append({ type: "state_entered", state: "INTAKE", from: null });

    let state: FsmState = "INTAKE";
    let constraintEpoch = 0;
    const counters = initialCounters();

    const transition = (
      event: FsmEvent,
      overrides: Omit<Partial<TransitionContext>, "counters"> = {},
      taskId?: string,
    ): void => {
      const result = step(TABLE, state, event, { ...overrides, counters });
      if (result.to === "origin" || result.to === "terminal") {
        throw new DriverError(
          "fsm",
          `row ${result.row.id} produced unsupported target ${result.to}`,
        );
      }
      const from = state;
      state = result.to;
      counters.transitions += 1;
      const ledgerEvent: Extract<NewEvent, { type: "state_entered" }> = {
        type: "state_entered",
        state,
        from,
        event,
        guard: result.row.guard,
        actor: "driver",
        ...(taskId !== undefined ? { task_id: taskId } : {}),
      };
      log.append(ledgerEvent);
    };

    stage = "intake";
    transition("run_start");

    stage = "triage";
    const triageResult = await input.decide({
      kind: "triage",
      event: { goal: input.goal, spec_ref: specRef },
      conversation,
      artifacts,
      runId: input.runId,
    });
    const ambiguityTarget = extractAmbiguityTarget(triageResult.decision);
    log.append({
      type: "decision",
      kind: "triage",
      decision_ref: triageResult.decisionRef,
      conversation_seq: triageResult.conversationSeq,
    });
    transition("triage_decision", { decision: { schema_valid: true } });

    stage = "profile";
    transition("profile_ok", {
      profile: {
        matches_task: true,
        no_active_workers: true,
        switch_attempts: 0,
        props_match: true,
        ambiguity_target: ambiguityTarget,
      },
    });

    // transition() mutates state through a closure; widen the narrowed type.
    if ((state as FsmState) === "CLARIFY") {
      stage = "clarify";
      const clarifyOutcome = await runClarifyFlow({
        goal: input.goal,
        specRef,
        target: ambiguityTarget,
        constraintEpoch,
        ...(input.clarify !== undefined ? { channel: input.clarify } : {}),
        decideClarify: async (event) => {
          const clarifyResult = await input.decide({
            kind: "clarify",
            event,
            conversation,
            artifacts,
            runId: input.runId,
          });
          log.append({
            type: "decision",
            kind: "clarify",
            decision_ref: clarifyResult.decisionRef,
            conversation_seq: clarifyResult.conversationSeq,
          });
          return clarifyResult.decision;
        },
        transition: (event, clarify) => transition(event, { clarify }),
        onEpochIncrement: (epoch) => {
          constraintEpoch = epoch;
          log.append({
            type: "constraint_epoch_changed",
            constraint_epoch: epoch,
          });
        },
      });
      if (clarifyOutcome.kind === "escalated") {
        return {
          runId: input.runId,
          outcome: "escalated",
          finalState: "ESCALATE",
          tasks: [],
          advisories: [],
        };
      }
      if (clarifyOutcome.kind === "paused") {
        return {
          runId: input.runId,
          outcome: "paused",
          finalState: "PAUSED",
          tasks: [],
          advisories: [],
        };
      }
    }

    stage = "plan";
    const planResult = await input.decide({
      kind: "plan",
      event: { goal: input.goal, spec_ref: specRef },
      conversation,
      artifacts,
      runId: input.runId,
    });
    log.append({
      type: "decision",
      kind: "plan",
      decision_ref: planResult.decisionRef,
      conversation_seq: planResult.conversationSeq,
    });
    transition("plan_ready", {
      plan: {
        valid: true,
        deps_ok: true,
        design_required: false,
        all_tasks_done: false,
      },
    });

    stage = "task";
    const tasks = parsePlan(planResult.decision);
    const done = new Set<string>();
    const landedTasks: FeatureTaskResult[] = [];
    const advisories: FeatureAdvisoryResult[] = [];
    const completedArtifacts = new Map<string, BriefArtifactEntry[]>();
    let currentBaseCommit = initialBaseCommit;
    let lastGateTree: string | undefined;
    let lastIntegrationRef: string | undefined;

    const makeEscalatedResult = (taskId: string): FeatureRunResult => {
      const result: FeatureRunResult = {
        runId: input.runId,
        outcome: "escalated",
        finalState: state,
        taskId,
        tasks: [...landedTasks],
        advisories: [...advisories],
      };
      if (lastGateTree !== undefined) result.gateTree = lastGateTree;
      if (landedTasks.length > 0) {
        const lastLanded = landedTasks[landedTasks.length - 1]!;
        result.landedCommit = lastLanded.landedCommit;
        if (lastIntegrationRef !== undefined) result.integrationRef = lastIntegrationRef;
      }
      return result;
    };

    while (done.size < tasks.length) {
      stage = "dispatch";
      const task = tasks.find(
        (candidate) =>
          !done.has(candidate.id) &&
          candidate.deps.every((dep) => done.has(dep)),
      );
      if (task === undefined) {
        throw new DriverError(
          "dispatch",
          "no ready task found for the remaining plan tasks",
        );
      }
      // The verify ceiling is per task; other counters stay run-global.
      counters.verify = 0;
      // Each task branches from the current integration tip; task-local code
      // below uses this per-task base.
      const baseCommit = currentBaseCommit;

      stage = "worktree";
      const worktree = path.join(worktreeRoot, pid, "tasks", input.runId, task.id);
      const taskBranch = `harness/task/${input.runId}/${task.id}`;
      mkdirSync(path.dirname(worktree), { recursive: true });
      if (task.role === "builder") {
        git(projectRoot, ["worktree", "add", "-b", taskBranch, worktree, baseCommit]);
      } else {
        git(projectRoot, ["worktree", "add", "--detach", worktree, baseCommit]);
      }
      const taskDir = path.join(runDirPath, "tasks", task.id);
      mkdirSync(taskDir, { recursive: true });

      const allowedPaths = task.paths !== undefined ? [...task.paths] : ["."];
      const acceptanceCriteria = task.acceptance.map((text, index) => ({
        id: `${task.id}-AC${index + 1}`,
        text,
        verification_method: "test",
      }));
      const resolvedModel = resolveModel(input.model);

      if (task.role !== "builder") {
        const advisoryRole = task.role;
        const ctx: TaskContext = {
          input,
          task,
          worktree,
          baseCommit,
          specRef,
          taskDir,
          allowedPaths,
          acceptanceCriteria,
          knownBaseFailures: [],
          resolvedModel,
          constraintEpoch,
        };
        const advisoryDir = path.join(taskDir, "advisory-1");
        mkdirSync(advisoryDir, { recursive: true });
        const briefPath = path.join(advisoryDir, "brief.json");
        const handoffPath = path.join(advisoryDir, "handoff.json");

        stage = "brief";
        const depArtifacts = dependencyArtifacts(task, completedArtifacts);
        const draft = advisoryBriefDraft(ctx, {
          role: advisoryRole,
          tempDir: advisoryDir,
          ...(depArtifacts.length > 0 ? { artifacts: depArtifacts } : {}),
        });
        writeFileSync(briefPath, renderDraft(draft));

        stage = "dispatch";
        transition(
          "task_ready",
          {
            task: {
              ready: true,
              deps_ok: true,
              role_tier_ok: true,
              profile_ok: true,
              role: advisoryRole,
            },
          },
          task.id,
        );
        log.append({
          type: "task_dispatched",
          task_id: task.id,
          role: advisoryRole,
          attempt: 1,
        });

        let correction: string | undefined;
        while (true) {
          const message =
            correction ??
            advisoryInitialMessage(advisoryRole, briefPath, handoffPath, input.coreDir);
          stage = "run_role";
          let rawHandoff: unknown;
          let errors: string[] = [];
          try {
            const roleResult = await input.runRole({
              role: advisoryRole,
              worktree,
              tempDir: advisoryDir,
              briefPath,
              handoffPath,
              message,
              model: input.model,
            });
            rawHandoff = roleResult.handoff;
          } catch (error) {
            if (error instanceof HandoffInvalidError) {
              errors = handoffErrorMessages(error);
            } else {
              throw error;
            }
          }
          if (errors.length === 0) {
            const validation = validateRoleHandoff(rawHandoff, {
              role: advisoryRole,
              taskId: task.id,
              runId: input.runId,
              constraintEpoch: ctx.constraintEpoch,
            });
            if (validation.handoff !== undefined) {
              stage = "handoff";
              const handoff = validation.handoff;
              const rawStatus = handoff["status"];
              if (
                typeof rawStatus !== "string" ||
                !(HANDOFF_STATUSES as readonly string[]).includes(rawStatus)
              ) {
                throw new DriverError(
                  "handoff",
                  `invalid handoff status: ${JSON.stringify(rawStatus)}`,
                );
              }
              const status = rawStatus as HandoffStatus;
              log.append({
                type: "handoff_received",
                task_id: task.id,
                status,
              });
              if (status !== "done") {
                throw new DriverError(
                  "handoff",
                  `handoff status '${status}' is not supported in this slice`,
                );
              }
              const handoffStat = artifacts.putBytes(
                new TextEncoder().encode(JSON.stringify(handoff)),
                {
                  kind: "report",
                  media_type: "application/json",
                  producer: advisoryRole,
                  run_id: input.runId,
                  task_id: task.id,
                },
              );
              const handoffRef = handoffStat.ref;
              completedArtifacts.set(task.id, [
                artifactEntry(handoffStat, `Handoff from ${task.id} (${advisoryRole})`),
              ]);
              advisories.push({
                taskId: task.id,
                role: advisoryRole,
                handoffRef,
              });
              transition(
                "worker_handoff",
                { handoff: { status: "done", schema_valid: true, repair_ok: false } },
                task.id,
              );
              done.add(task.id);
              break;
            }
            errors = validation.errors;
          }

          stage = "handoff";
          if (existsSync(handoffPath)) {
            const invalidPath = path.join(
              advisoryDir,
              `handoff.invalid-${counters.handoff_invalid + 1}.json`,
            );
            renameSync(handoffPath, invalidPath);
          }
          if (counters.handoff_invalid < 2) {
            transition("handoff_invalid", {}, task.id);
            counters.handoff_invalid += 1;
            correction = advisoryCorrectionMessage(
              advisoryRole,
              errors,
              briefPath,
              handoffPath,
              input.coreDir,
            );
            continue;
          }
          transition("handoff_invalid", {}, task.id);
          return makeEscalatedResult(task.id);
        }
        continue;
      }

      stage = "baseline";
      const baseline = runBaseline({
        worktree,
        baseCommit,
        command: input.gateCommand,
        commandId: input.gateCommandId,
        storeRoot,
      });
      const baselineLogStat = artifacts.putFile(baseline.log_path, {
        kind: "log",
        media_type: "text/plain",
        producer: "gate",
        run_id: input.runId,
        task_id: task.id,
      });
      const knownBaseFailures: BaselineFailure[] = baseline.failures.map((failure) => ({
        ...failure,
      }));

      const ctx: TaskContext = {
        input,
        task,
        worktree,
        baseCommit,
        specRef,
        taskDir,
        allowedPaths,
        acceptanceCriteria,
        knownBaseFailures,
        resolvedModel,
        constraintEpoch,
      };

      let builderAttempt = 1;
      let gateAttempt = 0;
      let verifierAttempt = 0;
      let lastRepairBatch: Finding[] | undefined;
      let builderHandoff: Record<string, unknown> = {};
      let currentGate: CurrentGate | undefined;
      let reproEvidence: ReproEvidence | undefined;

      const makeEscalated = (): FeatureRunResult => makeEscalatedResult(task.id);

      const runBuilderSchemaLoop = async (): Promise<BuilderStepResult> => {
        const buildDir = path.join(taskDir, `build-${builderAttempt}`);
        const briefPath = path.join(buildDir, "brief.json");
        const handoffPath = path.join(buildDir, "handoff.json");
        let correction: string | undefined;
        while (true) {
          const message =
            correction ?? builderInitialMessage(briefPath, handoffPath, input.coreDir);
          stage = "run_role";
          let rawHandoff: unknown;
          let errors: string[] = [];
          try {
            const roleResult = await input.runRole({
              role: "builder",
              worktree,
              tempDir: buildDir,
              briefPath,
              handoffPath,
              message,
              model: input.model,
            });
            rawHandoff = roleResult.handoff;
          } catch (error) {
            if (error instanceof HandoffInvalidError) {
              errors = handoffErrorMessages(error);
            } else {
              throw error;
            }
          }
          if (errors.length === 0) {
            const validation = validateRoleHandoff(rawHandoff, {
              role: "builder",
              taskId: task.id,
              runId: input.runId,
              constraintEpoch: ctx.constraintEpoch,
            });
            if (validation.handoff !== undefined) {
              stage = "handoff";
              const handoff = validation.handoff;
              const rawStatus = handoff["status"];
              if (
                typeof rawStatus !== "string" ||
                !(HANDOFF_STATUSES as readonly string[]).includes(rawStatus)
              ) {
                throw new DriverError(
                  "handoff",
                  `invalid handoff status: ${JSON.stringify(rawStatus)}`,
                );
              }
              const status = rawStatus as HandoffStatus;
              log.append({
                type: "handoff_received",
                task_id: task.id,
                status,
              });
              if (status !== "done") {
                throw new DriverError(
                  "handoff",
                  `handoff status '${status}' is not supported in this slice`,
                );
              }
              transition(
                "worker_handoff",
                { handoff: { status: "done", schema_valid: true, repair_ok: false } },
                task.id,
              );
              return { kind: "handoff", handoff };
            }
            errors = validation.errors;
          }

          stage = "handoff";
          if (existsSync(handoffPath)) {
            const invalidPath = path.join(
              buildDir,
              `handoff.invalid-${counters.handoff_invalid + 1}.json`,
            );
            renameSync(handoffPath, invalidPath);
          }
          if (counters.handoff_invalid < 2) {
            transition("handoff_invalid", {}, task.id);
            counters.handoff_invalid += 1;
            correction = builderCorrectionMessage(
              errors,
              briefPath,
              handoffPath,
              input.coreDir,
            );
            continue;
          }
          transition("handoff_invalid", {}, task.id);
          return { kind: "escalated", result: makeEscalated() };
        }
      };

      const prepareAndEnterRepair = async (options: {
        source: "gate" | "verify";
        blockers: Finding[];
        evidenceRefs: string[];
        evidenceEntries: BriefArtifactEntry[];
        enterRepair: () => void;
      }): Promise<number> => {
        stage = "repair";
        const repairResult = await input.decide({
          kind: "repair",
          event: {
            task_id: task.id,
            attempt: counters.repair + 1,
            source: options.source,
            prior_findings: options.blockers,
            evidence_refs: options.evidenceRefs,
          },
          conversation,
          artifacts,
          runId: input.runId,
        });
        log.append({
          type: "decision",
          kind: "repair",
          decision_ref: repairResult.decisionRef,
          conversation_seq: repairResult.conversationSeq,
        });
        const strategy = validateRepairDecision(repairResult.decision, task.id);
        options.enterRepair();
        const nextAttempt = builderAttempt + 1;
        const nextBuildDir = path.join(taskDir, `build-${nextAttempt}`);
        const contextPrefix =
          `Repair attempt ${nextAttempt} after ${options.source} failure. ` +
          `address only prior_findings and direct regressions; do not expand scope. ` +
          `Strategy: `;
        const contextText = `${contextPrefix}${strategy}`.slice(0, 4000);
        stage = "brief";
        const evidenceEntries = mergeArtifactEntries(
          dependencyArtifacts(task, completedArtifacts),
          options.evidenceEntries,
          reproEvidence !== undefined ? reproArtifactEntries(reproEvidence) : [],
        );
        const draft = builderBriefDraft(ctx, {
          attempt: nextAttempt,
          phase: "repair",
          tempDir: nextBuildDir,
          priorFindings: options.blockers,
          artifacts: evidenceEntries,
          contextText,
          ...(reproEvidence !== undefined
            ? { baselineTestRef: reproEvidence.baselineTestRef }
            : {}),
        });
        const briefJson = renderDraft(draft);
        mkdirSync(nextBuildDir, { recursive: true });
        writeFileSync(path.join(nextBuildDir, "brief.json"), briefJson);
        return nextAttempt;
      };

      const continueRepairWithBuilder = async (options: {
        source: "gate" | "verify";
        blockers: Finding[];
        evidenceRefs: string[];
        evidenceEntries: BriefArtifactEntry[];
        enterRepair: () => void;
      }): Promise<BuilderStepResult> => {
        const nextAttempt = await prepareAndEnterRepair(options);
        transition("repair_ready", {}, task.id);
        counters.repair += 1;
        builderAttempt = nextAttempt;
        log.append({
          type: "task_dispatched",
          task_id: task.id,
          role: "builder",
          attempt: builderAttempt,
        });
        return runBuilderSchemaLoop();
      };

      const runVerifierSchemaLoop = async (options: {
        verifyDir: string;
        briefPath: string;
        handoffPath: string;
        attempt: number;
      }): Promise<Record<string, unknown>> => {
        let correction: string | undefined;
        while (true) {
          const message =
            correction ??
            verifierInitialMessage(
              options.briefPath,
              options.handoffPath,
              input.coreDir,
            );
          stage = "run_role";
          log.append({
            type: "verify_dispatched",
            task_id: task.id,
            attempt: options.attempt,
          });
          let rawHandoff: unknown;
          let errors: string[] = [];
          try {
            const roleResult = await input.runRole({
              role: "verifier",
              worktree,
              tempDir: options.verifyDir,
              briefPath: options.briefPath,
              handoffPath: options.handoffPath,
              message,
              model: input.model,
            });
            rawHandoff = roleResult.handoff;
          } catch (error) {
            if (error instanceof HandoffInvalidError) {
              errors = handoffErrorMessages(error);
            } else {
              throw error;
            }
          }
          if (errors.length === 0) {
            const validation = validateRoleHandoff(rawHandoff, {
              role: "verifier",
              taskId: task.id,
              runId: input.runId,
              constraintEpoch: ctx.constraintEpoch,
            });
            if (validation.handoff !== undefined) return validation.handoff;
            errors = validation.errors;
          }
          stage = "handoff";
          if (counters.handoff_invalid >= 2) {
            throw new DriverError(
              "handoff",
              `invalid verifier handoff after 2 schema repairs: ${errors.join("; ")}`,
            );
          }
          counters.handoff_invalid += 1;
          correction = verifierCorrectionMessage(
            errors,
            options.briefPath,
            options.handoffPath,
            input.coreDir,
          );
        }
      };

      if (mode === "bugfix") {
        let reproAttempt = 0;
        let previousReproLogStat: ArtifactStat | undefined;

        stage = "dispatch";
        transition(
          "task_ready",
          {
            task: {
              ready: true,
              deps_ok: true,
              role_tier_ok: true,
              profile_ok: true,
              class: "bugfix",
              reproduced: false,
            },
          },
          task.id,
        );

        while (reproEvidence === undefined) {
          stage = "reproduce";
          reproAttempt += 1;
          const reproDir = path.join(taskDir, `repro-${reproAttempt}`);
          mkdirSync(reproDir, { recursive: true });
          const reproBriefPath = path.join(reproDir, "brief.json");
          const reproHandoffPath = path.join(reproDir, "handoff.json");

          stage = "brief";
          const reproDraft = builderBriefDraft(ctx, {
            attempt: reproAttempt,
            phase: "implement",
            tempDir: reproDir,
            goalText: reproBriefGoal(input.goal),
            contextText: reproBriefContext(reproAttempt),
            ...(previousReproLogStat !== undefined
              ? {
                  artifacts: [
                    artifactEntry(
                      previousReproLogStat,
                      `Reproduction log from attempt ${reproAttempt - 1}: previous reproduction did not fail on base`,
                    ),
                  ],
                }
              : {}),
          });
          writeFileSync(reproBriefPath, renderDraft(reproDraft));

          stage = "reproduce";
          log.append({
            type: "reproduce_dispatched",
            task_id: task.id,
            attempt: reproAttempt,
          });

          let correction: string | undefined;
          let reproHandoffValid = false;
          while (!reproHandoffValid) {
            const message =
              correction ??
              builderInitialMessage(reproBriefPath, reproHandoffPath, input.coreDir);
            stage = "run_role";
            let rawHandoff: unknown;
            let errors: string[] = [];
            try {
              const roleResult = await input.runRole({
                role: "builder",
                worktree,
                tempDir: reproDir,
                briefPath: reproBriefPath,
                handoffPath: reproHandoffPath,
                message,
                model: input.model,
              });
              rawHandoff = roleResult.handoff;
            } catch (error) {
              if (error instanceof HandoffInvalidError) {
                errors = handoffErrorMessages(error);
              } else {
                throw error;
              }
            }
            if (errors.length === 0) {
              const validation = validateRoleHandoff(rawHandoff, {
                role: "builder",
                taskId: task.id,
                runId: input.runId,
                constraintEpoch: ctx.constraintEpoch,
              });
              if (validation.handoff !== undefined) {
                stage = "handoff";
                const handoff = validation.handoff;
                const rawStatus = handoff["status"];
                if (
                  typeof rawStatus !== "string" ||
                  !(HANDOFF_STATUSES as readonly string[]).includes(rawStatus)
                ) {
                  throw new DriverError(
                    "handoff",
                    `invalid handoff status: ${JSON.stringify(rawStatus)}`,
                  );
                }
                if (rawStatus !== "done") {
                  throw new DriverError(
                    "handoff",
                    `handoff status '${rawStatus}' is not supported in this slice`,
                  );
                }
                reproHandoffValid = true;
                break;
              }
              errors = validation.errors;
            }

            stage = "handoff";
            if (existsSync(reproHandoffPath)) {
              const invalidPath = path.join(
                reproDir,
                `handoff.invalid-${counters.handoff_invalid + 1}.json`,
              );
              renameSync(reproHandoffPath, invalidPath);
            }
            if (counters.handoff_invalid < 2) {
              counters.handoff_invalid += 1;
              correction = builderCorrectionMessage(
                errors,
                reproBriefPath,
                reproHandoffPath,
                input.coreDir,
              );
              continue;
            }
            throw new DriverError(
              "handoff",
              `invalid repro builder handoff after 2 schema repairs: ${errors.join("; ")}`,
            );
          }

          stage = "reproduce";
          const reproWt = path.join(
            worktreeRoot,
            pid,
            "repro",
            input.runId,
            `${task.id}-attempt-${reproAttempt}`,
          );
          mkdirSync(path.dirname(reproWt), { recursive: true });
          git(projectRoot, ["worktree", "add", "--detach", reproWt, baseCommit]);
          const taskTree = gitTreeHash(worktree);
          const patchText = gitRaw(worktree, ["diff", baseCommit, taskTree]);
          const patchPath = path.join(reproDir, "repro.patch");
          writeFileSync(patchPath, patchText, "utf8");

          let reproLogStat: ArtifactStat | undefined;
          let reproSealStat: ArtifactStat | undefined;
          let sealResult: "pass" | "fail" | undefined;
          let sealTreeHash: string | undefined;

          if (patchText.length > 0) {
            stage = "reproduce";
            git(reproWt, ["apply", "--whitespace=nowarn", patchPath]);

            stage = "gate";
            const reproLogPath = path.join(taskDir, `repro-${reproAttempt}.log`);
            const reproSealPath = path.join(
              taskDir,
              `repro-${reproAttempt}.seal.json`,
            );
            const gateResult = runGate({
              worktree: reproWt,
              command: input.gateCommand,
              commandId: input.gateCommandId,
              logPath: reproLogPath,
              sealPath: reproSealPath,
            });
            const seal = gateResult.seal;
            if (
              gateResult.outcome === "invalid" ||
              seal === null ||
              (seal.result !== "pass" && seal.result !== "fail")
            ) {
              throw new DriverError(
                "gate",
                gateResult.reason ??
                  `gate outcome '${gateResult.outcome}' is not sealed as pass/fail`,
              );
            }
            reproLogStat = artifacts.putFile(reproLogPath, {
              kind: "log",
              media_type: "text/plain",
              producer: "gate",
              run_id: input.runId,
              task_id: task.id,
            });
            reproSealStat = artifacts.putFile(reproSealPath, {
              kind: "report",
              media_type: "application/json",
              producer: "gate",
              run_id: input.runId,
              task_id: task.id,
            });
            log.append({
              type: "reproduce_sealed",
              task_id: task.id,
              attempt: reproAttempt,
              command_id: seal.command_id,
              tree_hash: seal.tree_hash,
              result: seal.result,
            });
            sealResult = seal.result;
            sealTreeHash = seal.tree_hash;
          }

          if (
            sealResult === "fail" &&
            reproLogStat !== undefined &&
            reproSealStat !== undefined &&
            sealTreeHash !== undefined
          ) {
            stage = "reproduce";
            reproEvidence = {
              baselineTestRef: reproLogStat.ref,
              logStat: reproLogStat,
              sealStat: reproSealStat,
              treeHash: sealTreeHash,
            };
            transition(
              "reproduced",
              {
                reproduce: {
                  reproduced: true,
                  test_fails_on_base: true,
                  attempts: reproAttempt,
                  ambiguous: false,
                },
              },
              task.id,
            );
            break;
          }

          if (reproLogStat !== undefined) {
            previousReproLogStat = reproLogStat;
          }
          if (reproAttempt < 2) {
            transition(
              "not_reproduced",
              {
                reproduce: {
                  reproduced: false,
                  test_fails_on_base: false,
                  attempts: reproAttempt,
                  ambiguous: false,
                },
              },
              task.id,
            );
            continue;
          }
          transition(
            "not_reproduced",
            {
              reproduce: {
                reproduced: false,
                test_fails_on_base: false,
                attempts: reproAttempt,
                ambiguous: false,
              },
            },
            task.id,
          );
          return makeEscalated();
        }
      }

      stage = "brief";
      const initialBuildDir = path.join(taskDir, "build-1");
      mkdirSync(initialBuildDir, { recursive: true });
      const initialArtifacts = mergeArtifactEntries(
        dependencyArtifacts(task, completedArtifacts),
        reproEvidence !== undefined ? reproArtifactEntries(reproEvidence) : [],
      );
      const initialDraft = builderBriefDraft(ctx, {
        attempt: builderAttempt,
        phase: "implement",
        tempDir: initialBuildDir,
        ...(reproEvidence !== undefined
          ? {
              contextText: BUGFIX_BUILDER_CONTEXT,
              baselineTestRef: reproEvidence.baselineTestRef,
            }
          : {}),
        ...(initialArtifacts.length > 0 ? { artifacts: initialArtifacts } : {}),
      });
      writeFileSync(
        path.join(initialBuildDir, "brief.json"),
        renderDraft(initialDraft),
      );

      stage = "dispatch";
      if (mode === "bugfix") {
        transition(
          "task_ready",
          {
            task: {
              ready: true,
              deps_ok: true,
              role_tier_ok: true,
              profile_ok: true,
              class: "bugfix",
              reproduced: true,
            },
          },
          task.id,
        );
      } else {
        transition(
          "task_ready",
          {
            task: {
              ready: true,
              deps_ok: true,
              role_tier_ok: true,
              profile_ok: true,
              class: "feature",
            },
          },
          task.id,
        );
      }
      log.append({
        type: "task_dispatched",
        task_id: task.id,
        role: "builder",
        attempt: builderAttempt,
      });

      const initialOutcome = await runBuilderSchemaLoop();
      if (initialOutcome.kind === "escalated") return initialOutcome.result;
      builderHandoff = initialOutcome.handoff;

      while (true) {
        if (currentGate === undefined) {
          stage = "gate";
          gateAttempt += 1;
          const gateLogPath = path.join(taskDir, `gate-${gateAttempt}.log`);
          const gateSealPath = path.join(taskDir, `gate-${gateAttempt}.seal.json`);
          const gateResult = runGate({
            worktree,
            command: input.gateCommand,
            commandId: input.gateCommandId,
            logPath: gateLogPath,
            sealPath: gateSealPath,
          });
          const seal = gateResult.seal;
          if (
            gateResult.outcome === "invalid" ||
            seal === null ||
            (seal.result !== "pass" && seal.result !== "fail")
          ) {
            throw new DriverError(
              "gate",
              gateResult.reason ??
                `gate outcome '${gateResult.outcome}' is not sealed as pass/fail`,
            );
          }
          const gateLogStat = artifacts.putFile(gateLogPath, {
            kind: "log",
            media_type: "text/plain",
            producer: "gate",
            run_id: input.runId,
            task_id: task.id,
          });
          const gateSealStat = artifacts.putFile(gateSealPath, {
            kind: "report",
            media_type: "application/json",
            producer: "gate",
            run_id: input.runId,
            task_id: task.id,
          });
          log.append({
            type: "gate_sealed",
            task_id: task.id,
            command_id: seal.command_id,
            tree_hash: seal.tree_hash,
            result: seal.result,
          });
          lastGateTree = seal.tree_hash;

          if (seal.result === "fail") {
            const blockers: Finding[] = [
              {
                severity: "blocker",
                issue: `gate failed: ${input.gateCommand.join(" ")}`,
                evidence_ref: gateSealStat.ref,
              },
            ];
            if (counters.repair >= 2) {
              transition(
                "gate_fail",
                {
                  gate: {
                    result: "fail",
                    test_integrity: true,
                    tree_match: true,
                    orchestrated: true,
                  },
                },
                task.id,
              );
              return makeEscalated();
            }
            const repairOutcome = await continueRepairWithBuilder({
              source: "gate",
              blockers,
              evidenceRefs: [gateSealStat.ref, gateLogStat.ref],
              evidenceEntries: [
                artifactEntry(
                  gateSealStat,
                  `Sealed gate evidence from attempt ${gateAttempt}`,
                ),
                artifactEntry(gateLogStat, `Gate log from attempt ${gateAttempt}`),
              ],
              enterRepair: () =>
                transition(
                  "gate_fail",
                  {
                    gate: {
                      result: "fail",
                      test_integrity: true,
                      tree_match: true,
                      orchestrated: true,
                    },
                  },
                  task.id,
                ),
            });
            if (repairOutcome.kind === "escalated") return repairOutcome.result;
            builderHandoff = repairOutcome.handoff;
            continue;
          }

          counters.verify = incrementVerifyCount(counters.verify, task.id);
          transition(
            "gate_pass",
            {
              gate: {
                result: "pass",
                test_integrity: true,
                tree_match: true,
                orchestrated: true,
              },
            },
            task.id,
          );
          currentGate = { seal, gateLogStat, gateSealStat };
        }

        stage = "verify";
        const gate = currentGate;
        const seal = gate.seal;
        verifierAttempt += 1;
        const verifyDir = path.join(taskDir, `verify-${verifierAttempt}`);
        mkdirSync(verifyDir, { recursive: true });

        const diffText = gitRaw(worktree, [
          "diff",
          baseCommit,
          seal.tree_hash,
        ]);
        const changedFiles = git(worktree, [
          "diff",
          "--name-only",
          baseCommit,
          seal.tree_hash,
        ])
          .split(/\r?\n/)
          .filter((line) => line.length > 0);
        const diffStat = artifacts.putBytes(new TextEncoder().encode(diffText), {
          kind: "diff",
          media_type: "text/x-diff",
          producer: "driver",
          run_id: input.runId,
          task_id: task.id,
        });

        stage = "brief";
        const verifierDraft = verifierBriefDraft(ctx, {
          attempt: verifierAttempt,
          verifyDir,
          seal,
          gateLogStat: gate.gateLogStat,
          gateSealStat: gate.gateSealStat,
          baselineLogStat,
          diffStat,
          changedFiles,
          builderHandoff,
          ...(reproEvidence !== undefined
            ? {
                baselineTestRef: reproEvidence.baselineTestRef,
                reproArtifacts: reproArtifactEntries(reproEvidence),
              }
            : {}),
          ...(lastRepairBatch !== undefined ? { priorFindings: lastRepairBatch } : {}),
        });
        const verifyBriefPath = path.join(verifyDir, "brief.json");
        const verifyHandoffPath = path.join(verifyDir, "handoff.json");
        writeFileSync(verifyBriefPath, renderDraft(verifierDraft));

        const verifierHandoff = await runVerifierSchemaLoop({
          verifyDir,
          briefPath: verifyBriefPath,
          handoffPath: verifyHandoffPath,
          attempt: verifierAttempt,
        });

        stage = "verify";
        const handoffStat = artifacts.putBytes(
          new TextEncoder().encode(JSON.stringify(verifierHandoff)),
          {
            kind: "report",
            media_type: "application/json",
            producer: "verifier",
            run_id: input.runId,
            task_id: task.id,
          },
        );
        const handoffRef = handoffStat.ref;
        const normalized = normalizeVerifierVerdict(verifierHandoff, {
          acceptanceIds: acceptanceCriteria.map((criterion) => criterion.id),
          handoffRef,
          ...(lastRepairBatch !== undefined ? { priorBatch: lastRepairBatch } : {}),
        });
        log.append({
          type: "verify_verdict",
          task_id: task.id,
          verdict: normalized.verdict,
          handoff_ref: handoffRef,
        });

        if (normalized.verdict === "blocked") {
          throw new DriverError(
            "verify",
            `verifier blocked: ${normalized.blockedReason ?? "no reason provided"}`,
          );
        }

        if (normalized.verdict === "pass") {
          transition(
            "verify_pass",
            {
              verify: {
                no_blocking_findings: true,
                criteria_met: true,
                repair_ok: true,
              },
            },
            task.id,
          );

          const builderHandoffStat = artifacts.putBytes(
            new TextEncoder().encode(JSON.stringify(builderHandoff)),
            {
              kind: "report",
              media_type: "application/json",
              producer: "builder",
              run_id: input.runId,
              task_id: task.id,
            },
          );
          completedArtifacts.set(task.id, [
            artifactEntry(builderHandoffStat, `Handoff from ${task.id} (builder)`),
          ]);

          stage = "integrate";
          const landed = landTask({
            projectRoot,
            storeRoot,
            worktreeRoot,
            projectId: pid,
            baseCommit,
            verifiedTree: seal.tree_hash,
            taskId: task.id,
            message: `land ${input.runId} ${task.id}`,
            postGate: {
              command: input.gateCommand,
              commandId: input.gateCommandId,
            },
          });

          lastIntegrationRef = landed.integrationRef;
          stage = "finish";
          landedTasks.push({
            taskId: task.id,
            landedCommit: landed.landedCommit,
            gateTree: seal.tree_hash,
          });
          currentBaseCommit = landed.landedCommit;
          done.add(task.id);
          const tasksRemaining = done.size < tasks.length;
          transition(
            "integrate_ok",
            {
              integrate: {
                landing_ok: true,
                post_gate_pass: true,
                repair_ok: false,
                tasks_remaining: tasksRemaining,
              },
            },
            task.id,
          );
          if (tasksRemaining) break;
          log.append({ type: "run_finished", outcome: "done" });
          return {
            runId: input.runId,
            outcome: "done",
            finalState: state,
            landedCommit: landed.landedCommit,
            integrationRef: landed.integrationRef,
            gateTree: seal.tree_hash,
            tasks: landedTasks,
            advisories: [...advisories],
          };
        }

        if (counters.repair >= 2) {
          transition(
            "verify_fail",
            {
              verify: {
                no_blocking_findings: false,
                criteria_met: normalized.criteriaMet,
                repair_ok: false,
              },
            },
            task.id,
          );
          return makeEscalated();
        }

        const blockers = normalized.blocking;
        lastRepairBatch = blockers;
        const repairOutcome = await continueRepairWithBuilder({
          source: "verify",
          blockers,
          evidenceRefs: [handoffRef],
          evidenceEntries: [artifactEntry(handoffStat, "Verifier handoff findings")],
          enterRepair: () =>
            transition(
              "verify_fail",
              {
                verify: {
                  no_blocking_findings: false,
                  criteria_met: normalized.criteriaMet,
                  repair_ok: true,
                },
              },
              task.id,
            ),
        });
        if (repairOutcome.kind === "escalated") return repairOutcome.result;
        builderHandoff = repairOutcome.handoff;
        currentGate = undefined;
      }
    }

    stage = "dispatch";
    transition("no_task_ready", {
      plan: {
        valid: true,
        deps_ok: true,
        design_required: false,
        all_tasks_done: true,
        integration_pending: false,
      },
    });
    log.append({ type: "run_finished", outcome: "done" });
    const finalResult: FeatureRunResult = {
      runId: input.runId,
      outcome: "done",
      finalState: state,
      tasks: [...landedTasks],
      advisories: [...advisories],
    };
    if (landedTasks.length > 0) {
      const lastLanded = landedTasks[landedTasks.length - 1]!;
      finalResult.landedCommit = lastLanded.landedCommit;
      if (lastIntegrationRef !== undefined) finalResult.integrationRef = lastIntegrationRef;
      if (lastGateTree !== undefined) finalResult.gateTree = lastGateTree;
    }
    return finalResult;
  } catch (error) {
    if (error instanceof DriverError) throw error;
    throw new DriverError(stage, messageOf(error));
  }
}
