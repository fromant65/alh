import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import * as path from "node:path";
import { ArtifactStore, type ArtifactStat } from "../artifacts/store";
import { renderBrief } from "../brief/render";
import { persistSpec } from "../brief/spec";
import { step } from "../fsm/step";
import { TABLE } from "../fsm/table";
import type { FsmEvent, FsmState, TransitionContext } from "../fsm/types";
import { runGate } from "../gate/run";
import { HANDOFF_STATUSES, type HandoffStatus, type NewEvent } from "../ledger/events";
import { RunLog } from "../ledger/log";
import { landTask } from "../landing/land";
import { ConversationLog } from "../orchestrator/conversation";
import { buildSeed } from "../orchestrator/seed";
import { projectId, runDir as resolveRunDir } from "../store/paths";
import type { ClarifyChannel } from "./clarify";
import { DriverError, extractAmbiguityTarget, runClarifyFlow } from "./clarify-flow";
export { DriverError };

export type DecisionKind = "triage" | "plan" | "repair" | "clarify";

export interface DecideRequest {
  kind: DecisionKind;
  event: unknown;
  conversation: ConversationLog;
  artifacts: ArtifactStore;
  runId: string;
}
export type DecideFn = (input: DecideRequest) => Promise<{
  decision: unknown;
  decisionRef: string;
  conversationSeq: number;
}>;

export interface RoleRunRequest {
  role: "builder" | "verifier" | "researcher" | "architect";
  worktree: string;
  tempDir: string;
  briefPath: string;
  handoffPath: string;
  message: string;
  model: string;
}
export type RunRoleFn = (input: RoleRunRequest) => Promise<{
  handoff: Record<string, unknown>;
}>;

export interface DirectRunInput {
  projectRoot: string;
  storeRoot: string;
  worktreeRoot: string;
  runId: string;
  goal: string;
  requestText: string;
  constraints: readonly string[];
  charter: string;
  model: string;
  risk: "low" | "medium";
  profile: "1m" | "p4-256k" | "current";
  requires: { min_context_tokens: number; slots: number; tool_calling: boolean };
  commands: Array<{ id: string; cmd: string; cwd: string; timeout_s: number }>;
  gateCommand: string[];
  gateCommandId: string;
  decide: DecideFn;
  runRole: RunRoleFn;
  /** Optional clarify channel used for pre-plan clarification rounds. */
  clarify?: ClarifyChannel;
  /** When set, the dispatch message points at the handoff schema and example. */
  coreDir?: string;
  baseCommit?: string;
  branch?: string;
}
export interface DirectRunResult {
  runId: string;
  outcome: "done" | "escalated" | "paused";
  finalState: FsmState;
  landedCommit?: string;
  integrationRef?: string;
  gateTree?: string;
}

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

interface PlanTask {
  id: string;
  acceptance: string[];
  paths?: string[];
}

const BRIEF_TASK_ID = /^T-[A-Za-z0-9._-]+$/;
const BRIEF_TASK_ID_FALLBACK = "T-task";

/**
 * Map a plan task id into the brief task-id namespace. Already valid `T-` ids
 * are kept; any other id gets a `T-` prefix with disallowed characters replaced
 * by `-`. The degenerate `T-` result (empty id body) becomes `T-task`.
 */
export function briefTaskId(planId: string): string {
  if (BRIEF_TASK_ID.test(planId)) return planId;
  const sanitized = planId.replace(/[^A-Za-z0-9._-]/g, "-");
  return sanitized.length === 0 ? BRIEF_TASK_ID_FALLBACK : `T-${sanitized}`;
}

function parseFirstPlanTask(decision: unknown): PlanTask {
  if (!isRecord(decision)) {
    throw new DriverError("task", "plan decision must be an object");
  }
  const tasks = decision["tasks"];
  if (!Array.isArray(tasks) || tasks.length === 0) {
    throw new DriverError("task", "plan decision must contain at least one task");
  }
  const raw = tasks[0];
  if (!isRecord(raw)) {
    throw new DriverError("task", "first plan task must be an object");
  }
  const id = raw["id"];
  if (typeof id !== "string" || id.length === 0) {
    throw new DriverError("task", "first plan task must have a non-empty id");
  }
  const role = raw["role"];
  if (role !== "builder") {
    throw new DriverError(
      "task",
      `first plan task must have role 'builder', got ${JSON.stringify(role)}`,
    );
  }
  const deps = raw["deps"];
  if (!Array.isArray(deps) || deps.length !== 0) {
    throw new DriverError("task", "first plan task must have no dependencies");
  }
  const acceptanceRaw = raw["acceptance"];
  if (
    !Array.isArray(acceptanceRaw) ||
    acceptanceRaw.some((item) => typeof item !== "string")
  ) {
    throw new DriverError("task", "first plan task acceptance must be an array of strings");
  }
  const acceptance = acceptanceRaw as string[];

  let paths: string[] | undefined;
  const pathsRaw = raw["paths"];
  if (pathsRaw !== undefined) {
    if (
      !Array.isArray(pathsRaw) ||
      pathsRaw.some((item) => typeof item !== "string")
    ) {
      throw new DriverError("task", "first plan task paths must be an array of strings");
    }
    if (pathsRaw.length > 0) paths = pathsRaw as string[];
  }

  const task: PlanTask = { id, acceptance };
  if (paths !== undefined) task.paths = paths;
  return task;
}

function resolveModel(model: string): { provider: string; model: string } {
  const slash = model.indexOf("/");
  return {
    provider: slash > 0 ? model.slice(0, slash) : model,
    model,
  };
}

interface BriefArtifactEntry {
  path: string;
  sha256: string;
  kind: string;
  description: string;
}

function artifactEntry(stat: ArtifactStat, description: string): BriefArtifactEntry {
  return {
    path: stat.ref,
    sha256: stat.sha256,
    kind: stat.kind,
    description,
  };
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

/**
 * Drive one Direct run end to end. The Orchestrator decisions and role
 * execution are injected; git worktrees, gate, landing, artifacts, conversation
 * and ledger are real.
 */
export async function runDirect(input: DirectRunInput): Promise<DirectRunResult> {
  let stage = "resolve";
  try {
    const projectRoot = path.resolve(input.projectRoot);
    const storeRoot = path.resolve(input.storeRoot);
    const worktreeRoot = path.resolve(input.worktreeRoot);
    const baseCommit = input.baseCommit ?? git(projectRoot, ["rev-parse", "HEAD"]);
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
        base_commit: baseCommit,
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
      mode: "direct",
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
    transition("run_start", {}, undefined);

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
        };
      }
      if (clarifyOutcome.kind === "paused") {
        return {
          runId: input.runId,
          outcome: "paused",
          finalState: "PAUSED",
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
    const planTask = parseFirstPlanTask(planResult.decision);
    // The plan artifact keeps the raw Orchestrator id; the driver uses the
    // brief-safe id for brief, ledger, worktree temp dirs, gate and landing.
    const task: PlanTask = { ...planTask, id: briefTaskId(planTask.id) };

    stage = "worktree";
    const worktree = path.join(worktreeRoot, pid, "tasks", input.runId);
    const taskBranch = `harness/task/${input.runId}`;
    mkdirSync(path.dirname(worktree), { recursive: true });
    git(projectRoot, ["worktree", "add", "-b", taskBranch, worktree, baseCommit]);
    const tempDir = path.join(runDirPath, "tasks", task.id, "tmp");
    mkdirSync(tempDir, { recursive: true });

    stage = "brief";
    const allowedPaths = task.paths !== undefined ? task.paths : ["."];
    const acceptanceCriteria = task.acceptance.map((text, index) => ({
      id: `${task.id}-AC${index + 1}`,
      text,
      verification_method: "test",
    }));
    const resolvedModel = resolveModel(input.model);
    const draft: Record<string, unknown> = {
      brief_version: "1.1",
      task_id: task.id,
      run_id: input.runId,
      role: "builder",
      phase: "implement",
      goal: input.goal,
      context: input.goal,
      scope: [...allowedPaths],
      non_goals: [],
      acceptance_criteria: acceptanceCriteria,
      constraints: [...input.constraints],
      allowed_paths: [...allowedPaths],
      spec_ref: specRef,
      worktree,
      base_commit: baseCommit,
      temp_dir: tempDir,
      commands: input.commands.map((command) => ({ ...command })),
      requires: { ...input.requires },
      known_base_failures: [],
      risk: input.risk,
      profile: input.profile,
      constraint_epoch: constraintEpoch,
      attempt: 1,
      model_resolution: {
        role: "builder",
        tier: "exec",
        provider: resolvedModel.provider,
        model: resolvedModel.model,
      },
      permission_profile: {
        read: "repo",
        write: "worktree",
        shell: "allowlist",
        network: "none",
        secrets: "deny",
        external_dirs: [tempDir],
      },
      expected_output: "builder_handoff_v1.1",
    };

    let briefJson: string;
    try {
      briefJson = renderBrief(draft).json;
    } catch (error) {
      throw new DriverError("brief", messageOf(error));
    }
    const briefPath = path.join(tempDir, "brief.json");
    const handoffPath = path.join(tempDir, "handoff.json");
    writeFileSync(briefPath, briefJson);

    stage = "dispatch";
    transition(
      "task_ready",
      {
        task: {
          ready: true,
          deps_ok: true,
          role_tier_ok: true,
          profile_ok: true,
        },
      },
      task.id,
    );
    let builderAttempt = 1;
    log.append({
      type: "task_dispatched",
      task_id: task.id,
      role: "builder",
      attempt: builderAttempt,
    });

    const builderMessage = (
      taskBriefPath: string,
      taskHandoffPath: string,
    ): string =>
      `Read the task brief at ${taskBriefPath} and follow it. ` +
      `Write your Builder handoff JSON to ${taskHandoffPath}.` +
      (input.coreDir !== undefined
        ? ` It must validate against ${path.join(input.coreDir, "schemas", "handoff.v1.1.json")} ` +
          `(with ${path.join(input.coreDir, "schemas", "common.v1.json")}); ` +
          `an example is at ${path.join(input.coreDir, "examples", "builder-handoff.valid.json")}.`
        : "") +
      ` Do not commit.`;

    const runBuilder = async (
      taskBriefPath: string,
      taskHandoffPath: string,
      taskTempDir: string,
    ): Promise<void> => {
      const message = builderMessage(taskBriefPath, taskHandoffPath);
      stage = "run_role";
      const roleResult = await input.runRole({
        role: "builder",
        worktree,
        tempDir: taskTempDir,
        briefPath: taskBriefPath,
        handoffPath: taskHandoffPath,
        message,
        model: input.model,
      });

      stage = "handoff";
      const handoff = roleResult.handoff;
      if (!isRecord(handoff)) {
        throw new DriverError("handoff", "runRole returned an invalid handoff");
      }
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
    };

    await runBuilder(briefPath, handoffPath, tempDir);

    let gateAttempt = 0;
    while (true) {
      stage = "gate";
      gateAttempt += 1;
      const gateDir = path.join(runDirPath, "gate");
      const gateLogPath = path.join(gateDir, "gate.log");
      const gateSealPath = path.join(gateDir, "gate.seal.json");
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
          gateResult.reason ?? `gate outcome '${gateResult.outcome}' is not sealed as pass/fail`,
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

      if (seal.result === "fail") {
        const blockers: Array<Record<string, unknown>> = [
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
                orchestrated: false,
              },
            },
            task.id,
          );
          return {
            runId: input.runId,
            outcome: "escalated",
            finalState: state,
            gateTree: seal.tree_hash,
          };
        }

        stage = "repair";
        const repairResult = await input.decide({
          kind: "repair",
          event: {
            task_id: task.id,
            attempt: counters.repair + 1,
            source: "gate",
            prior_findings: blockers,
            evidence_refs: [gateSealStat.ref, gateLogStat.ref],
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

        transition(
          "gate_fail",
          {
            gate: {
              result: "fail",
              test_integrity: true,
              tree_match: true,
              orchestrated: false,
            },
          },
          task.id,
        );

        const nextAttempt = builderAttempt + 1;
        const repairNumber = counters.repair + 1;
        const repairDir = path.join(
          runDirPath,
          "tasks",
          task.id,
          `repair-${repairNumber}`,
        );
        const repairBriefPath = path.join(repairDir, "brief.json");
        const repairHandoffPath = path.join(repairDir, "handoff.json");
        const contextPrefix =
          `Repair attempt ${nextAttempt} after gate failure. ` +
          `address only prior_findings and direct regressions; do not expand scope. ` +
          `Strategy: `;
        const contextText = `${contextPrefix}${strategy}`.slice(0, 4000);

        stage = "brief";
        const repairDraft: Record<string, unknown> = {
          brief_version: "1.1",
          task_id: task.id,
          run_id: input.runId,
          role: "builder",
          phase: "repair",
          goal: input.goal,
          context: contextText,
          scope: [...allowedPaths],
          non_goals: [],
          acceptance_criteria: acceptanceCriteria.map((criterion) => ({
            ...criterion,
          })),
          constraints: [...input.constraints],
          allowed_paths: [...allowedPaths],
          spec_ref: specRef,
          worktree,
          base_commit: baseCommit,
          temp_dir: repairDir,
          commands: input.commands.map((command) => ({ ...command })),
          requires: { ...input.requires },
          known_base_failures: [],
          risk: input.risk,
          profile: input.profile,
          constraint_epoch: constraintEpoch,
          attempt: nextAttempt,
          model_resolution: {
            role: "builder",
            tier: "exec",
            provider: resolvedModel.provider,
            model: resolvedModel.model,
          },
          permission_profile: {
            read: "repo",
            write: "worktree",
            shell: "allowlist",
            network: "none",
            secrets: "deny",
            external_dirs: [repairDir],
          },
          expected_output: "builder_handoff_v1.1",
          prior_findings: blockers.map((finding) => ({ ...finding })),
          artifacts: [
            artifactEntry(
              gateSealStat,
              `Sealed gate evidence from attempt ${gateAttempt}`,
            ),
            artifactEntry(gateLogStat, `Gate log from attempt ${gateAttempt}`),
          ],
        };

        let repairBriefJson: string;
        try {
          repairBriefJson = renderBrief(repairDraft).json;
        } catch (error) {
          throw new DriverError("brief", messageOf(error));
        }
        mkdirSync(repairDir, { recursive: true });
        writeFileSync(repairBriefPath, repairBriefJson);

        transition("repair_ready", {}, task.id);
        counters.repair += 1;
        builderAttempt = nextAttempt;
        log.append({
          type: "task_dispatched",
          task_id: task.id,
          role: "builder",
          attempt: builderAttempt,
        });
        await runBuilder(repairBriefPath, repairHandoffPath, repairDir);
        continue;
      }

      transition(
        "gate_pass",
        {
          gate: {
            result: "pass",
            test_integrity: true,
            tree_match: true,
            orchestrated: false,
          },
        },
        task.id,
      );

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

      stage = "finish";
      transition(
        "integrate_ok",
        { integrate: { landing_ok: true, post_gate_pass: true, repair_ok: false } },
        task.id,
      );
      log.append({ type: "run_finished", outcome: "done" });

      return {
        runId: input.runId,
        outcome: "done",
        finalState: state,
        landedCommit: landed.landedCommit,
        integrationRef: landed.integrationRef,
        gateTree: seal.tree_hash,
      };
    }
  } catch (error) {
    if (error instanceof DriverError) throw error;
    throw new DriverError(stage, messageOf(error));
  }
}
