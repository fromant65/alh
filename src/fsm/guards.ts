import type { GuardId, TransitionContext } from "./types";

/**
 * Pure guard registry. Every guard reads only the transition context: no
 * clock, no I/O, no mutation. Missing context is a false guard (fail closed).
 */
export const GUARDS: Record<GuardId, (ctx: TransitionContext) => boolean> = {
  always: () => true,

  decision_schema_valid: (ctx) => ctx.decision?.schema_valid === true,

  profile_matches_task: (ctx) => ctx.profile?.matches_task === true,

  plan_valid: (ctx) => ctx.plan?.valid === true && ctx.plan.deps_ok === true,

  task_ready: (ctx) =>
    ctx.task?.ready === true &&
    ctx.task.deps_ok === true &&
    ctx.task.role_tier_ok === true &&
    ctx.task.profile_ok === true,

  all_tasks_done: (ctx) => ctx.plan?.all_tasks_done === true,

  handoff_done_valid: (ctx) =>
    ctx.handoff?.status === "done" && ctx.handoff.schema_valid === true,

  gate_pass_direct: (ctx) =>
    ctx.gate?.result === "pass" &&
    ctx.gate.test_integrity === true &&
    ctx.gate.tree_match === true,

  integrate_ok_direct: (ctx) =>
    ctx.integrate?.landing_ok === true && ctx.integrate.post_gate_pass === true,
};
