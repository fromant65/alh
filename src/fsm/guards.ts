import type { GuardId, TransitionContext } from "./types";

/**
 * Counter reads fail closed: a missing counter becomes NaN, so every numeric
 * comparison against it is false rather than a thrown TypeError.
 */
function counter(ctx: TransitionContext, key: keyof TransitionContext["counters"]): number {
  return ctx.counters?.[key] ?? Number.NaN;
}

/**
 * `repair_ok` is the spec ceiling, not a step to exhaust: below two repair
 * cycles there is budget, at two or more the row escalates.
 */
function repairBudgetAvailable(ctx: TransitionContext): boolean {
  return counter(ctx, "repair") < 2;
}

/**
 * `infra.retry_ok` is the driver's precomputed retry signal; the counter is
 * added as the spec ceiling (`infra_retry < 3`) so a stale signal cannot loop.
 */
function infraRetryOk(ctx: TransitionContext): boolean {
  return ctx.infra?.retry_ok === true && counter(ctx, "infra_retry") < 3;
}

/** Advisory roles are read-only plan workers and never enter the build path. */
function isAdvisoryRole(ctx: TransitionContext): boolean {
  const role = ctx.task?.role;
  return role === "researcher" || role === "architect";
}

/** Bugfix tasks must reproduce before the build dispatch (D-02 vs D-01). */
function unreproducedBugfix(ctx: TransitionContext): boolean {
  return (
    !isAdvisoryRole(ctx) &&
    ctx.task?.class === "bugfix" &&
    ctx.task.reproduced !== true
  );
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
    !isAdvisoryRole(ctx) &&
    ctx.task?.ready === true &&
    ctx.task.deps_ok === true &&
    ctx.task.role_tier_ok === true &&
    ctx.task.profile_ok === true &&
    !unreproducedBugfix(ctx),

  task_advisory_ready: (ctx) =>
    isAdvisoryRole(ctx) &&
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
    ctx.gate.tree_match === true &&
    ctx.gate.orchestrated !== true,

  // Kept as the historical guard id for the Direct ledger: it covers the
  // no-tasks-remaining branch, including contexts that omit the field.
  integrate_ok_direct: (ctx) =>
    ctx.integrate?.landing_ok === true &&
    ctx.integrate.post_gate_pass === true &&
    ctx.integrate.tasks_remaining !== true,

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

  // §3.4 Dispatch / reproduce / build
  task_bugfix_unreproduced: unreproducedBugfix,

  all_tasks_done_integration_pending: (ctx) =>
    ctx.plan?.all_tasks_done === true && ctx.plan.integration_pending === true,

  all_tasks_done_no_integration_pending: (ctx) =>
    ctx.plan?.all_tasks_done === true && ctx.plan.integration_pending !== true,

  reproduced_on_base: (ctx) =>
    ctx.reproduce?.reproduced === true && ctx.reproduce.test_fails_on_base === true,

  reproduce_attempts_lt_2: (ctx) =>
    ctx.reproduce !== undefined && ctx.reproduce.attempts < 2,

  reproduce_attempts_gte_2_ambiguous: (ctx) =>
    ctx.reproduce !== undefined &&
    ctx.reproduce.attempts >= 2 &&
    ctx.reproduce.ambiguous === true,

  reproduce_attempts_gte_2_not_ambiguous: (ctx) =>
    ctx.reproduce !== undefined &&
    ctx.reproduce.attempts >= 2 &&
    ctx.reproduce.ambiguous !== true,

  dispatch_blocked: (ctx) =>
    ctx.dispatch?.blocked === true && ctx.plan?.all_tasks_done !== true,

  handoff_blocked: (ctx) => ctx.handoff?.status === "blocked",

  handoff_failed_repair_ok: (ctx) =>
    ctx.handoff?.status === "failed" && ctx.handoff.repair_ok === true,

  handoff_failed_repair_exhausted: (ctx) =>
    ctx.handoff?.status === "failed" && ctx.handoff.repair_ok === false,

  handoff_invalid_lt_2: (ctx) => counter(ctx, "handoff_invalid") < 2,

  handoff_invalid_gte_2: (ctx) => counter(ctx, "handoff_invalid") >= 2,

  infra_retry_ok: infraRetryOk,

  // §3.5 Gate / verify / repair
  gate_pass_orchestrated: (ctx) =>
    ctx.gate?.result === "pass" &&
    ctx.gate.test_integrity === true &&
    ctx.gate.tree_match === true &&
    ctx.gate.orchestrated === true,

  gate_repair_ok: repairBudgetAvailable,

  gate_repair_exhausted: (ctx) => counter(ctx, "repair") >= 2,

  verify_pass_ready: (ctx) =>
    ctx.verify?.no_blocking_findings === true && ctx.verify.criteria_met === true,

  verify_repair_ok: (ctx) => ctx.verify?.repair_ok === true,

  verify_repair_exhausted: (ctx) => ctx.verify?.repair_ok === false,

  verify_blocked_environment: (ctx) => ctx.verify?.blocked_reason === "environment",

  verify_blocked_ambiguity: (ctx) => ctx.verify?.blocked_reason === "ambiguity",

  constraint_epoch_mismatch: (ctx) => ctx.constraint?.epoch_mismatch === true,

  repair_counter_lt_2: repairBudgetAvailable,

  repair_counter_gte_2: (ctx) => counter(ctx, "repair") >= 2,

  // §3.6 Integrate / exceptions
  integrate_ok_tasks_remaining: (ctx) =>
    ctx.integrate?.landing_ok === true &&
    ctx.integrate.post_gate_pass === true &&
    ctx.integrate.tasks_remaining === true,

  integrate_repair_ok: (ctx) => ctx.integrate?.repair_ok === true,

  integrate_repair_exhausted: (ctx) => ctx.integrate?.repair_ok === false,

  blocked_ambiguity: (ctx) => ctx.blocked?.reason === "ambiguity",

  blocked_brief_or_artifact_repairable: (ctx) => {
    const blocked = ctx.blocked;
    return (
      blocked !== undefined &&
      (blocked.reason === "brief" || blocked.reason === "artifact") &&
      blocked.repairable === true
    );
  },

  blocked_brief_or_artifact_unrepairable: (ctx) => {
    const blocked = ctx.blocked;
    return (
      blocked !== undefined &&
      (blocked.reason === "brief" || blocked.reason === "artifact") &&
      blocked.repairable === false
    );
  },

  blocked_architecture: (ctx) => ctx.blocked?.reason === "architecture",

  blocked_environment_retry_ok: (ctx) =>
    ctx.blocked?.reason === "environment" && infraRetryOk(ctx),

  blocked_environment_retry_exhausted: (ctx) =>
    ctx.blocked?.reason === "environment" && ctx.infra !== undefined && !infraRetryOk(ctx),

  blocked_permission: (ctx) => ctx.blocked?.reason === "permission",

  blocked_dependency_or_scope: (ctx) =>
    ctx.blocked?.reason === "dependency" || ctx.blocked?.reason === "scope",

  blocked_human_decision: (ctx) => ctx.blocked?.reason === "human_decision",

  // §3.7 Global
  no_critical_write: (ctx) => ctx.pause?.no_critical_write === true,

  constraint_ambiguous: (ctx) => ctx.constraint?.ambiguous === true,

  constraint_not_ambiguous: (ctx) => ctx.constraint?.ambiguous === false,

  transitions_gte_40: (ctx) => counter(ctx, "transitions") >= 40,
};
