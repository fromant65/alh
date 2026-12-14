import type { GuardId, TransitionContext } from "./types";

/**
 * Counter reads fail closed: a missing counter becomes NaN, so every numeric
 * comparison against it is false rather than a thrown TypeError.
 */
function counter(ctx: TransitionContext, key: keyof TransitionContext["counters"]): number {
  return ctx.counters?.[key] ?? Number.NaN;
}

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

  schema_repair_ok: (ctx) => counter(ctx, "schema_repair") < 2,

  no_active_workers: (ctx) => ctx.profile?.no_active_workers === true,

  props_match: (ctx) => ctx.profile?.props_match === true,

  switch_attempts_lt_2: (ctx) =>
    ctx.profile !== undefined && ctx.profile.switch_attempts < 2,

  switch_attempts_gte_2: (ctx) =>
    ctx.profile !== undefined && ctx.profile.switch_attempts >= 2,

  clarify_changed_scope: (ctx) => ctx.clarify?.changed_scope === true,

  target_not_met: (ctx) => ctx.clarify !== undefined && ctx.clarify.target_met === false,

  all_blocking_minima_met: (ctx) =>
    ctx.clarify?.target_met === true && ctx.clarify.converged === true,

  answer_valid: (ctx) => ctx.clarify?.answer_valid === true,

  target_high: (ctx) => ctx.clarify?.target === "high",

  target_low: (ctx) => ctx.clarify?.target === "low",

  clarify_assume: (ctx) =>
    ctx.clarify !== undefined &&
    ctx.clarify.rounds_no_change >= 2 &&
    ctx.clarify.can_assume === true,

  clarify_escalate: (ctx) =>
    ctx.clarify !== undefined &&
    ctx.clarify.rounds_no_change >= 2 &&
    ctx.clarify.can_assume === false,

  new_target: (ctx) => ctx.clarify?.new_target === true,

  // docs/fsm-spec.md §11 defines the targets by minima: `high` is the loosest
  // (goal/scope/acceptance >= 2) and can proceed with assumptions, while
  // `medium` and `low` require more dimensions and need the clarify pass.
  // Both guards require the profile to match the task, so T-05a/T-05b are
  // mutually exclusive and exhaustive.
  profile_matches_and_needs_clarify: (ctx) => {
    const target = ctx.profile?.ambiguity_target;
    return ctx.profile?.matches_task === true && (target === "medium" || target === "low");
  },

  profile_matches_and_can_plan: (ctx) =>
    ctx.profile?.matches_task === true && ctx.profile.ambiguity_target === "high",

  design_required: (ctx) => ctx.plan?.design_required === true,

  // P-01 must exclude design-required plans so P-02 (evaluated first) is the
  // only match when a design task is required.
  plan_dispatch_ready: (ctx) =>
    ctx.plan?.valid === true &&
    ctx.plan.deps_ok === true &&
    ctx.plan.design_required === false,

  adr_valid: (ctx) => ctx.design?.adr_valid === true,

  design_blocked_ambiguity: (ctx) => ctx.design?.blocked_reason === "ambiguity",

  design_blocked_architecture: (ctx) => ctx.design?.blocked_reason === "architecture",

  plan_blocker_ambiguity: (ctx) => ctx.plan?.blocker === "ambiguity",

  plan_blocker_other: (ctx) => ctx.plan?.blocker === "other",

  replan_counter_lt_2: (ctx) => counter(ctx, "replan") < 2,

  replan_counter_gte_2: (ctx) => counter(ctx, "replan") >= 2,

  replan_schema_valid: (ctx) => ctx.replan?.schema_valid === true,
};
