import { describe, expect, test } from "bun:test";
import {
  FSM_STATES as LEDGER_FSM_STATES,
  type FsmState as LedgerFsmState,
} from "../src/ledger/events";
import { ACTIONS } from "../src/fsm/actions";
import { GUARDS } from "../src/fsm/guards";
import { TABLE } from "../src/fsm/table";
import {
  AmbiguousTransitionError,
  NoTransitionError,
  TableValidationError,
  step,
  validateTable,
} from "../src/fsm/step";
import {
  FSM_EVENTS,
  FSM_STATES,
  TERMINAL_STATES,
  type ActionId,
  type FsmEvent,
  type FsmState,
  type GuardId,
  type TransitionContext,
  type TransitionRow,
} from "../src/fsm/types";

// docs/fsm-spec.md §1, table only. Phase 2 states are out of scope.
const SPEC_STATES: readonly FsmState[] = [
  "INTAKE",
  "TRIAGE",
  "PROFILE",
  "PROFILE_SWITCH",
  "CLARIFY",
  "AWAIT_USER",
  "PLAN",
  "DESIGN",
  "ADVISORY",
  "DISPATCH",
  "REPRODUCE",
  "BUILD",
  "GATE",
  "VERIFY",
  "REPAIR",
  "INTEGRATE",
  "REPLAN",
  "BLOCKED",
  "SCHEMA_REPAIR",
  "INFRA_RETRY",
  "ESCALATE",
  "AWAIT_HUMAN",
  "PAUSED",
  "DONE",
  "FAILED",
  "ABORTED",
  "ABORTED_SAFETY",
];

// docs/fsm-spec.md §2, phase 1 only. `no_task_ready` (D-03), `triage_revise`
// (T-10), `no_progress` (C-07) and `unresolved_blocker` (P-04) are required by
// their rows even though §2 does not list them.
const SPEC_EVENTS: readonly FsmEvent[] = [
  // Entry / control
  "run_start",
  "user_message",
  "user_abort",
  "user_pause",
  "user_resume",
  "user_override",
  "constraint_override",
  "safety_trip",
  "run_finished",
  // Triage / profile
  "triage_decision",
  "triage_invalid",
  "triage_revise",
  "profile_ok",
  "profile_mismatch",
  "profile_ready",
  "profile_failed",
  // Clarify
  "clarify_needed",
  "clarify_question",
  "clarify_answer",
  "clarify_timeout",
  "clarify_converged",
  "clarify_user_stop",
  "no_progress",
  // Plan / design
  "unresolved_blocker",
  "plan_ready",
  "plan_invalid",
  "design_required",
  "design_ready",
  "design_blocked",
  "replan_requested",
  "replan_ready",
  "replan_exhausted",
  // Execution
  "task_ready",
  "dispatch",
  "reproduced",
  "not_reproduced",
  "worker_handoff",
  "handoff_invalid",
  "worker_timeout",
  "worker_lost",
  "no_task_ready",
  "brief_invalid",
  // Gate / verify
  "gate_pass",
  "gate_fail",
  "gate_error",
  "verify_pass",
  "verify_fail",
  "verify_blocked",
  "stale_work",
  // Repair / integrate
  "repair_ready",
  "repair_exhausted",
  "integrate_ok",
  "integrate_conflict",
  "post_gate_fail",
  // Exception / human
  "blocked",
  "schema_fixed",
  "schema_exhausted",
  "infra_ready",
  "infra_exhausted",
  "human_approved",
  "human_rejected",
  "human_timeout",
  "transition_limit",
];

const EXPECTED_ROW_IDS: readonly string[] = [
  // §3.1 Intake, triage, profile (T-05 split into T-05a/T-05b)
  "T-01",
  "T-02",
  "T-03",
  "T-04",
  "T-05a",
  "T-05b",
  "T-06",
  "T-07",
  "T-08",
  "T-09",
  "T-10",
  // §3.2 Clarify (C-07 split into C-07a/C-07b)
  "C-01",
  "C-02",
  "C-03",
  "C-04",
  "C-05",
  "C-06",
  "C-07a",
  "C-07b",
  "C-08",
  "C-09",
  // §3.3 Plan, design, replan (P-02 before P-01; P-04 split)
  "P-02",
  "P-01",
  "P-03",
  "P-04a",
  "P-04b",
  "P-05",
  "P-06",
  "P-07",
  "P-08",
  "P-09",
  "P-10",
  // §3.4 Dispatch, reproduce, build (D-03 split into D-03a/D-03b; D-08 split into D-08a/D-08b)
  "D-02",
  "D-01",
  "D-18",
  "D-03a",
  "D-03b",
  "D-04",
  "D-05",
  "D-06",
  "D-07",
  "D-08a",
  "D-08b",
  "D-09",
  "D-10",
  "D-11",
  "D-12",
  "D-13",
  "D-14",
  "D-15",
  "D-16",
  "D-17",
  "A-01",
  "A-02",
  "A-03",
  // §3.5 Gate, verify, repair (G-01 split into G-01a/G-01b)
  "G-01a",
  "G-01b",
  "G-02",
  "G-03",
  "G-04",
  "G-05",
  "G-06",
  "G-07",
  "G-08",
  "G-09",
  "G-10",
  "G-11",
  "G-12",
  // §3.6 Integrate (I-01 split into I-01a/I-01b)
  "I-01a",
  "I-01b",
  "I-02",
  "I-03",
  "I-04",
  "I-05",
  // §3.6 Blocked routes (X-02/X-04 split; X-16 next to its siblings)
  "X-01",
  "X-02a",
  "X-02b",
  "X-03",
  "X-04a",
  "X-04b",
  "X-04c",
  "X-05",
  "X-16",
  // §3.6 Schema, infra, human, pause
  "X-06",
  "X-07",
  "X-08",
  "X-09",
  "X-10",
  "X-11",
  "X-12",
  "X-13",
  "X-14",
  // §3.7 Global transitions
  "Z-01",
  "Z-02",
  "Z-03",
  "Z-04a",
  "Z-04b",
  "Z-05",
  // §3.6 Terminal close
  "X-15",
];

function counters(): TransitionContext["counters"] {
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

function context(overrides: Partial<TransitionContext> = {}): TransitionContext {
  return { counters: counters(), ...overrides };
}

function profileBlock(
  overrides: Partial<NonNullable<TransitionContext["profile"]>> = {},
): NonNullable<TransitionContext["profile"]> {
  return {
    matches_task: true,
    no_active_workers: true,
    switch_attempts: 0,
    props_match: true,
    ambiguity_target: "low",
    ...overrides,
  };
}

function clarifyBlock(
  overrides: Partial<NonNullable<TransitionContext["clarify"]>> = {},
): NonNullable<TransitionContext["clarify"]> {
  return {
    target: "high",
    target_met: false,
    converged: false,
    answer_valid: false,
    changed_scope: false,
    rounds_no_change: 0,
    can_assume: false,
    new_target: false,
    ...overrides,
  };
}

function planBlock(
  overrides: Partial<NonNullable<TransitionContext["plan"]>> = {},
): NonNullable<TransitionContext["plan"]> {
  return {
    valid: true,
    deps_ok: true,
    design_required: false,
    all_tasks_done: false,
    ...overrides,
  };
}

function designBlock(
  overrides: Partial<NonNullable<TransitionContext["design"]>> = {},
): NonNullable<TransitionContext["design"]> {
  return { adr_valid: true, ...overrides };
}

function taskBlock(
  overrides: Partial<NonNullable<TransitionContext["task"]>> = {},
): NonNullable<TransitionContext["task"]> {
  return {
    ready: true,
    deps_ok: true,
    role_tier_ok: true,
    profile_ok: true,
    ...overrides,
  };
}

function reproduceBlock(
  overrides: Partial<NonNullable<TransitionContext["reproduce"]>> = {},
): NonNullable<TransitionContext["reproduce"]> {
  return {
    reproduced: true,
    test_fails_on_base: true,
    attempts: 0,
    ...overrides,
  };
}

function handoffBlock(
  overrides: Partial<NonNullable<TransitionContext["handoff"]>> = {},
): NonNullable<TransitionContext["handoff"]> {
  return { status: "done", schema_valid: true, repair_ok: true, ...overrides };
}

function gateBlock(
  overrides: Partial<NonNullable<TransitionContext["gate"]>> = {},
): NonNullable<TransitionContext["gate"]> {
  return { result: "pass", test_integrity: true, tree_match: true, ...overrides };
}

function verifyBlock(
  overrides: Partial<NonNullable<TransitionContext["verify"]>> = {},
): NonNullable<TransitionContext["verify"]> {
  return {
    no_blocking_findings: true,
    criteria_met: true,
    repair_ok: true,
    ...overrides,
  };
}

function integrateBlock(
  overrides: Partial<NonNullable<TransitionContext["integrate"]>> = {},
): NonNullable<TransitionContext["integrate"]> {
  return { landing_ok: true, post_gate_pass: true, repair_ok: true, ...overrides };
}

function blockedBlock(
  overrides: Partial<NonNullable<TransitionContext["blocked"]>> = {},
): NonNullable<TransitionContext["blocked"]> {
  return { reason: "ambiguity", repairable: false, ...overrides };
}

function constraintBlock(
  overrides: Partial<NonNullable<TransitionContext["constraint"]>> = {},
): NonNullable<TransitionContext["constraint"]> {
  return { epoch_mismatch: false, ambiguous: false, ...overrides };
}

describe("state and event vocabulary", () => {
  test("FsmState covers §1 including INTAKE", () => {
    expect([...FSM_STATES].sort()).toEqual([...SPEC_STATES].sort());
    expect(FSM_STATES).toContain("INTAKE");
  });

  test("FsmEvent covers the full phase-1 §2 vocabulary", () => {
    expect([...FSM_EVENTS].sort()).toEqual([...SPEC_EVENTS].sort());
  });

  test("the ledger re-exports FsmState and the same state list", () => {
    expect(LEDGER_FSM_STATES).toEqual(FSM_STATES);
    const intake: LedgerFsmState = "INTAKE";
    expect(LEDGER_FSM_STATES).toContain(intake);
  });
});

describe("table validation", () => {
  test("the implemented table is valid", () => {
    expect(() => validateTable(TABLE)).not.toThrow();
  });

  test("the table has exactly the 99 slice rows in spec order", () => {
    expect(TABLE.map((row) => row.id).join(",")).toBe(EXPECTED_ROW_IDS.join(","));
  });

  test("only the Z rows are global fallbacks with from 'any'", () => {
    const global = TABLE.filter((row) => row.tier === "global");
    expect(global.map((row) => row.id).join(",")).toBe("Z-01,Z-02,Z-03,Z-04a,Z-04b,Z-05");
    for (const row of global) {
      expect(row.from).toBe("any");
    }
    for (const row of TABLE) {
      if (!row.id.startsWith("Z-")) {
        expect(row.tier).toBe("specific");
      }
    }
  });

  function row(overrides: Partial<TransitionRow> = {}): TransitionRow {
    return {
      id: "A-1",
      tier: "specific",
      from: ["TRIAGE"],
      event: ["triage_decision"],
      guard: "always",
      action: "triage",
      to: "PROFILE",
      ...overrides,
    };
  }

  test("rejects duplicate row ids", () => {
    expect(() => validateTable([row(), row()])).toThrow(TableValidationError);
    expect(() => validateTable([row(), row()])).toThrow(/duplicate row id/);
  });

  test("rejects an unknown from state", () => {
    const bad = row({ from: ["NOPE" as FsmState] });
    expect(() => validateTable([bad])).toThrow(/unknown state/);
  });

  test("rejects an unknown target state", () => {
    const bad = row({ to: "NOPE" as FsmState });
    expect(() => validateTable([bad])).toThrow(/unknown target/);
  });

  test("rejects an unknown event", () => {
    const bad = row({ event: ["nope" as FsmEvent] });
    expect(() => validateTable([bad])).toThrow(/unknown event/);
  });

  test("rejects an unknown guard", () => {
    const bad = row({ guard: "nope" as GuardId });
    expect(() => validateTable([bad])).toThrow(/unknown guard/);
  });

  test("rejects an unknown action", () => {
    const bad = row({ action: "nope" as ActionId });
    expect(() => validateTable([bad])).toThrow(/unknown action/);
  });

  test("rejects an unknown tier", () => {
    const bad = row({ tier: "nope" as TransitionRow["tier"] });
    expect(() => validateTable([bad])).toThrow(/unknown tier/);
  });

  test("rejects two rows in the same tier with the same (from, event, guard) and a different to", () => {
    expect(() => validateTable([row(), row({ id: "A-2", to: "PLAN" })])).toThrow(
      /conflicting target/,
    );
  });

  test("allows a specific row and a global row to overlap", () => {
    const specific = row({ id: "A-1", from: ["BUILD"], event: ["user_abort"] });
    const global = row({
      id: "A-2",
      tier: "global",
      from: ["BUILD"],
      event: ["user_abort"],
      to: "ABORTED_SAFETY",
    });

    expect(() => validateTable([specific, global])).not.toThrow();
  });

  test("accepts the same (from, event, guard) when the target matches", () => {
    expect(() => validateTable([row(), row({ id: "A-2" })])).not.toThrow();
  });
});

describe("step", () => {
  const empty = context();

  test("zero matches raise NoTransitionError", () => {
    expect(() => step([], "TRIAGE", "triage_decision", empty)).toThrow(NoTransitionError);
  });

  test("an event with no row raises NoTransitionError", () => {
    expect(() => step(TABLE, "TRIAGE", "gate_pass", empty)).toThrow(
      /no transition from TRIAGE on gate_pass/,
    );
  });

  test("more than one match raises AmbiguousTransitionError", () => {
    const table: readonly TransitionRow[] = [
      {
        id: "S-1",
        tier: "specific",
        from: ["TRIAGE"],
        event: ["triage_decision"],
        guard: "always",
        action: "triage",
        to: "PROFILE",
      },
      {
        id: "S-2",
        tier: "specific",
        from: ["TRIAGE"],
        event: ["triage_decision"],
        guard: "decision_schema_valid",
        action: "triage",
        to: "PLAN",
      },
    ];
    const ambiguous = context({ decision: { schema_valid: true } });

    expect(() => validateTable(table)).not.toThrow();
    expect(() => step(table, "TRIAGE", "triage_decision", ambiguous)).toThrow(
      AmbiguousTransitionError,
    );
    expect(() => step(table, "TRIAGE", "triage_decision", ambiguous)).toThrow(/S-1, S-2/);
  });

  test("exactly one true guard wins even when another row matches the event", () => {
    const table: readonly TransitionRow[] = [
      {
        id: "S-1",
        tier: "specific",
        from: ["TRIAGE"],
        event: ["triage_decision"],
        guard: "always",
        action: "triage",
        to: "PROFILE",
      },
      {
        id: "S-2",
        tier: "specific",
        from: ["TRIAGE"],
        event: ["triage_decision"],
        guard: "decision_schema_valid",
        action: "triage",
        to: "PLAN",
      },
    ];
    const invalid = context({ decision: { schema_valid: false } });

    expect(step(table, "TRIAGE", "triage_decision", invalid).row.id).toBe("S-1");
  });

  test("the specific D-16 row beats the global Z-02 fallback", () => {
    expect(step(TABLE, "BUILD", "user_abort", empty).row.id).toBe("D-16");
    expect(step(TABLE, "BUILD", "user_abort", empty).to).toBe("ABORTED");
  });

  test("a state with no specific row falls back to Z-02", () => {
    const result = step(TABLE, "PLAN", "user_abort", empty);

    expect(result.row.id).toBe("Z-02");
    expect(result.to).toBe("ABORTED");
  });

  test("a false specific guard falls back to the global row", () => {
    const specific: TransitionRow = {
      id: "S-specific",
      tier: "specific",
      from: ["PLAN"],
      event: ["user_abort"],
      guard: "decision_schema_valid",
      action: "abort",
      to: "ABORTED_SAFETY",
    };
    const result = step(
      [...TABLE, specific],
      "PLAN",
      "user_abort",
      context({ decision: { schema_valid: false } }),
    );

    expect(result.row.id).toBe("Z-02");
    expect(result.to).toBe("ABORTED");
  });

  test("two global matches raise AmbiguousTransitionError", () => {
    const table: readonly TransitionRow[] = [
      {
        id: "G-1",
        tier: "global",
        from: "any",
        event: ["user_abort"],
        guard: "always",
        action: "abort",
        to: "ABORTED",
      },
      {
        id: "G-2",
        tier: "global",
        from: "any",
        event: ["user_abort"],
        guard: "decision_schema_valid",
        action: "abort",
        to: "ABORTED_SAFETY",
      },
    ];
    const ambiguous = context({ decision: { schema_valid: true } });

    expect(() => validateTable(table)).not.toThrow();
    expect(() => step(table, "BUILD", "user_abort", ambiguous)).toThrow(
      AmbiguousTransitionError,
    );
    expect(() => step(table, "BUILD", "user_abort", ambiguous)).toThrow(/G-1, G-2/);
  });

  test("a global row never fires on a terminal state", () => {
    for (const state of TERMINAL_STATES) {
      expect(() => step(TABLE, state, "user_abort", empty)).toThrow(NoTransitionError);
      expect(() => step(TABLE, state, "safety_trip", empty)).toThrow(NoTransitionError);
    }
  });

  test("is deterministic for the same (state, event, ctx)", () => {
    const ctx = context({ plan: planBlock() });
    const first = step(TABLE, "PLAN", "plan_ready", ctx);
    const second = step(TABLE, "PLAN", "plan_ready", ctx);

    expect(second).toEqual(first);
    expect(second.row).toBe(first.row);
  });
});

describe("the table rows", () => {
  interface RowCase {
    id: string;
    from: FsmState;
    event: FsmEvent;
    ctx: TransitionContext;
    to: FsmState | "origin" | "terminal";
  }

  const cases: readonly RowCase[] = [
    // §3.1 Intake, triage, profile
    { id: "T-01", from: "INTAKE", event: "run_start", ctx: context(), to: "TRIAGE" },
    { id: "T-02", from: "INTAKE", event: "user_abort", ctx: context(), to: "ABORTED" },
    {
      id: "T-03",
      from: "TRIAGE",
      event: "triage_decision",
      ctx: context({ decision: { schema_valid: true } }),
      to: "PROFILE",
    },
    {
      id: "T-04",
      from: "TRIAGE",
      event: "triage_invalid",
      ctx: context({ counters: { ...counters(), schema_repair: 0 } }),
      to: "SCHEMA_REPAIR",
    },
    {
      id: "T-05a",
      from: "PROFILE",
      event: "profile_ok",
      ctx: context({ profile: profileBlock({ ambiguity_target: "medium" }) }),
      to: "CLARIFY",
    },
    {
      id: "T-05b",
      from: "PROFILE",
      event: "profile_ok",
      ctx: context({ profile: profileBlock({ ambiguity_target: "high" }) }),
      to: "PLAN",
    },
    {
      id: "T-06",
      from: "PROFILE",
      event: "profile_mismatch",
      ctx: context({ profile: profileBlock({ matches_task: false, no_active_workers: true }) }),
      to: "PROFILE_SWITCH",
    },
    {
      id: "T-07",
      from: "PROFILE_SWITCH",
      event: "profile_ready",
      ctx: context({ profile: profileBlock({ props_match: true }) }),
      to: "PLAN",
    },
    {
      id: "T-08",
      from: "PROFILE_SWITCH",
      event: "profile_failed",
      ctx: context({ profile: profileBlock({ switch_attempts: 1 }) }),
      to: "PROFILE",
    },
    {
      id: "T-09",
      from: "PROFILE_SWITCH",
      event: "profile_failed",
      ctx: context({ profile: profileBlock({ switch_attempts: 2 }) }),
      to: "ESCALATE",
    },
    {
      id: "T-10",
      from: "PROFILE",
      event: "triage_revise",
      ctx: context({ clarify: clarifyBlock({ changed_scope: true }) }),
      to: "TRIAGE",
    },
    // §3.2 Clarify
    {
      id: "C-01",
      from: "CLARIFY",
      event: "clarify_needed",
      ctx: context({ clarify: clarifyBlock({ target_met: false }) }),
      to: "AWAIT_USER",
    },
    {
      id: "C-02",
      from: "CLARIFY",
      event: "clarify_converged",
      ctx: context({ clarify: clarifyBlock({ target_met: true, converged: true }) }),
      to: "PLAN",
    },
    {
      id: "C-03",
      from: "AWAIT_USER",
      event: "clarify_answer",
      ctx: context({ clarify: clarifyBlock({ answer_valid: true }) }),
      to: "CLARIFY",
    },
    {
      id: "C-04",
      from: "AWAIT_USER",
      event: "clarify_timeout",
      ctx: context({ clarify: clarifyBlock({ target: "high" }) }),
      to: "PLAN",
    },
    {
      id: "C-05",
      from: "AWAIT_USER",
      event: "clarify_timeout",
      ctx: context({ clarify: clarifyBlock({ target: "low" }) }),
      to: "PAUSED",
    },
    {
      id: "C-06",
      from: "AWAIT_USER",
      event: "clarify_user_stop",
      ctx: context(),
      to: "PLAN",
    },
    {
      id: "C-07a",
      from: "CLARIFY",
      event: "no_progress",
      ctx: context({ clarify: clarifyBlock({ rounds_no_change: 2, can_assume: true }) }),
      to: "PLAN",
    },
    {
      id: "C-07b",
      from: "CLARIFY",
      event: "no_progress",
      ctx: context({ clarify: clarifyBlock({ rounds_no_change: 2, can_assume: false }) }),
      to: "ESCALATE",
    },
    {
      id: "C-08",
      from: "CLARIFY",
      event: "user_override",
      ctx: context({ clarify: clarifyBlock({ new_target: true }) }),
      to: "CLARIFY",
    },
    { id: "C-09", from: "AWAIT_USER", event: "user_abort", ctx: context(), to: "ABORTED" },
    // §3.3 Plan, design, replan. P-02 is ordered before P-01 on purpose.
    {
      id: "P-02",
      from: "PLAN",
      event: "plan_ready",
      ctx: context({ plan: planBlock({ design_required: true }) }),
      to: "DESIGN",
    },
    {
      id: "P-01",
      from: "PLAN",
      event: "plan_ready",
      ctx: context({ plan: planBlock({ design_required: false }) }),
      to: "DISPATCH",
    },
    {
      id: "P-03",
      from: "PLAN",
      event: "plan_invalid",
      ctx: context({ counters: { ...counters(), schema_repair: 1 } }),
      to: "SCHEMA_REPAIR",
    },
    {
      id: "P-04a",
      from: "PLAN",
      event: "unresolved_blocker",
      ctx: context({ plan: planBlock({ blocker: "ambiguity" }) }),
      to: "CLARIFY",
    },
    {
      id: "P-04b",
      from: "PLAN",
      event: "unresolved_blocker",
      ctx: context({ plan: planBlock({ blocker: "other" }) }),
      to: "ESCALATE",
    },
    {
      id: "P-05",
      from: "DESIGN",
      event: "design_ready",
      ctx: context({ design: designBlock({ adr_valid: true }) }),
      to: "PLAN",
    },
    {
      id: "P-06",
      from: "DESIGN",
      event: "design_blocked",
      ctx: context({ design: designBlock({ blocked_reason: "ambiguity" }) }),
      to: "CLARIFY",
    },
    {
      id: "P-07",
      from: "DESIGN",
      event: "design_blocked",
      ctx: context({ design: designBlock({ blocked_reason: "architecture" }) }),
      to: "ESCALATE",
    },
    {
      id: "P-08",
      from: "PLAN",
      event: "replan_requested",
      ctx: context({ counters: { ...counters(), replan: 1 } }),
      to: "REPLAN",
    },
    {
      id: "P-09",
      from: "REPLAN",
      event: "replan_ready",
      ctx: context({ replan: { schema_valid: true } }),
      to: "PLAN",
    },
    {
      id: "P-10",
      from: "REPLAN",
      event: "replan_exhausted",
      ctx: context({ counters: { ...counters(), replan: 2 } }),
      to: "ESCALATE",
    },
    // §3.4 Dispatch, reproduce, build. D-03 and D-08 are split.
    {
      id: "D-02",
      from: "DISPATCH",
      event: "task_ready",
      ctx: context({ task: taskBlock({ class: "bugfix", reproduced: false }) }),
      to: "REPRODUCE",
    },
    {
      id: "D-01",
      from: "DISPATCH",
      event: "task_ready",
      ctx: context({ task: taskBlock({ class: "feature" }) }),
      to: "BUILD",
    },
    {
      id: "D-18",
      from: "DISPATCH",
      event: "task_ready",
      ctx: context({ task: taskBlock({ role: "researcher" }) }),
      to: "ADVISORY",
    },
    {
      id: "D-03a",
      from: "DISPATCH",
      event: "no_task_ready",
      ctx: context({ plan: planBlock({ all_tasks_done: true, integration_pending: true }) }),
      to: "INTEGRATE",
    },
    {
      id: "D-03b",
      from: "DISPATCH",
      event: "no_task_ready",
      ctx: context({ plan: planBlock({ all_tasks_done: true, integration_pending: false }) }),
      to: "DONE",
    },
    {
      id: "D-04",
      from: "DISPATCH",
      event: "no_task_ready",
      ctx: context({ dispatch: { blocked: true } }),
      to: "BLOCKED",
    },
    {
      id: "D-05",
      from: "DISPATCH",
      event: "brief_invalid",
      ctx: context({ counters: { ...counters(), schema_repair: 0 } }),
      to: "SCHEMA_REPAIR",
    },
    {
      id: "D-06",
      from: "REPRODUCE",
      event: "reproduced",
      ctx: context({ reproduce: reproduceBlock({ reproduced: true, test_fails_on_base: true }) }),
      to: "DISPATCH",
    },
    {
      id: "D-07",
      from: "REPRODUCE",
      event: "not_reproduced",
      ctx: context({
        reproduce: reproduceBlock({ reproduced: false, test_fails_on_base: false, attempts: 1 }),
      }),
      to: "REPRODUCE",
    },
    {
      id: "D-08a",
      from: "REPRODUCE",
      event: "not_reproduced",
      ctx: context({
        reproduce: reproduceBlock({
          reproduced: false,
          test_fails_on_base: false,
          attempts: 2,
          ambiguous: true,
        }),
      }),
      to: "CLARIFY",
    },
    {
      id: "D-08b",
      from: "REPRODUCE",
      event: "not_reproduced",
      ctx: context({
        reproduce: reproduceBlock({
          reproduced: false,
          test_fails_on_base: false,
          attempts: 2,
          ambiguous: false,
        }),
      }),
      to: "ESCALATE",
    },
    {
      id: "D-09",
      from: "BUILD",
      event: "worker_handoff",
      ctx: context({ handoff: handoffBlock({ status: "done" }) }),
      to: "GATE",
    },
    {
      id: "D-10",
      from: "BUILD",
      event: "worker_handoff",
      ctx: context({ handoff: handoffBlock({ status: "blocked" }) }),
      to: "BLOCKED",
    },
    {
      id: "D-11",
      from: "BUILD",
      event: "worker_handoff",
      ctx: context({ handoff: handoffBlock({ status: "failed", repair_ok: true }) }),
      to: "REPAIR",
    },
    {
      id: "D-12",
      from: "BUILD",
      event: "worker_handoff",
      ctx: context({ handoff: handoffBlock({ status: "failed", repair_ok: false }) }),
      to: "ESCALATE",
    },
    {
      id: "D-13",
      from: "BUILD",
      event: "handoff_invalid",
      ctx: context({ counters: { ...counters(), handoff_invalid: 1 } }),
      to: "BUILD",
    },
    {
      id: "D-14",
      from: "BUILD",
      event: "handoff_invalid",
      ctx: context({ counters: { ...counters(), handoff_invalid: 2 } }),
      to: "ESCALATE",
    },
    {
      id: "D-15",
      from: "BUILD",
      event: "worker_timeout",
      ctx: context({ counters: { ...counters(), infra_retry: 0 }, infra: { retry_ok: true } }),
      to: "INFRA_RETRY",
    },
    {
      id: "D-16",
      from: "BUILD",
      event: "user_abort",
      ctx: context(),
      to: "ABORTED",
    },
    {
      id: "D-17",
      from: "BUILD",
      event: "safety_trip",
      ctx: context(),
      to: "ABORTED_SAFETY",
    },
    {
      id: "A-01",
      from: "ADVISORY",
      event: "worker_handoff",
      ctx: context({ handoff: handoffBlock({ status: "done", schema_valid: true }) }),
      to: "DISPATCH",
    },
    {
      id: "A-02",
      from: "ADVISORY",
      event: "handoff_invalid",
      ctx: context({ counters: { ...counters(), handoff_invalid: 1 } }),
      to: "ADVISORY",
    },
    {
      id: "A-03",
      from: "ADVISORY",
      event: "handoff_invalid",
      ctx: context({ counters: { ...counters(), handoff_invalid: 2 } }),
      to: "ESCALATE",
    },
    // §3.5 Gate, verify, repair. G-01a is the orchestrated branch, G-01b Direct.
    {
      id: "G-01a",
      from: "GATE",
      event: "gate_pass",
      ctx: context({ gate: gateBlock({ orchestrated: true }) }),
      to: "VERIFY",
    },
    {
      id: "G-01b",
      from: "GATE",
      event: "gate_pass",
      ctx: context({ gate: gateBlock({ orchestrated: false }) }),
      to: "INTEGRATE",
    },
    {
      id: "G-02",
      from: "GATE",
      event: "gate_fail",
      ctx: context({ counters: { ...counters(), repair: 1 } }),
      to: "REPAIR",
    },
    {
      id: "G-03",
      from: "GATE",
      event: "gate_fail",
      ctx: context({ counters: { ...counters(), repair: 2 } }),
      to: "ESCALATE",
    },
    {
      id: "G-04",
      from: "GATE",
      event: "gate_error",
      ctx: context({ counters: { ...counters(), infra_retry: 0 }, infra: { retry_ok: true } }),
      to: "INFRA_RETRY",
    },
    {
      id: "G-05",
      from: "VERIFY",
      event: "verify_pass",
      ctx: context({ verify: verifyBlock() }),
      to: "INTEGRATE",
    },
    {
      id: "G-06",
      from: "VERIFY",
      event: "verify_fail",
      ctx: context({ verify: verifyBlock({ repair_ok: true }) }),
      to: "REPAIR",
    },
    {
      id: "G-07",
      from: "VERIFY",
      event: "verify_fail",
      ctx: context({ verify: verifyBlock({ repair_ok: false }) }),
      to: "ESCALATE",
    },
    {
      id: "G-08",
      from: "VERIFY",
      event: "verify_blocked",
      ctx: context({ verify: verifyBlock({ blocked_reason: "environment" }) }),
      to: "INFRA_RETRY",
    },
    {
      id: "G-09",
      from: "VERIFY",
      event: "verify_blocked",
      ctx: context({ verify: verifyBlock({ blocked_reason: "ambiguity" }) }),
      to: "CLARIFY",
    },
    {
      id: "G-10",
      from: "VERIFY",
      event: "stale_work",
      ctx: context({ constraint: constraintBlock({ epoch_mismatch: true }) }),
      to: "REPLAN",
    },
    {
      id: "G-11",
      from: "REPAIR",
      event: "repair_ready",
      ctx: context({ counters: { ...counters(), repair: 1 } }),
      to: "BUILD",
    },
    {
      id: "G-12",
      from: "REPAIR",
      event: "repair_exhausted",
      ctx: context({ counters: { ...counters(), repair: 2 } }),
      to: "ESCALATE",
    },
    // §3.6 Integrate. I-01 is split: remaining tasks re-dispatch, otherwise close.
    {
      id: "I-01a",
      from: "INTEGRATE",
      event: "integrate_ok",
      ctx: context({ integrate: integrateBlock({ tasks_remaining: true }) }),
      to: "DISPATCH",
    },
    {
      id: "I-01b",
      from: "INTEGRATE",
      event: "integrate_ok",
      ctx: context({ integrate: integrateBlock({ tasks_remaining: false }) }),
      to: "DONE",
    },
    {
      id: "I-02",
      from: "INTEGRATE",
      event: "integrate_conflict",
      ctx: context({ integrate: integrateBlock({ repair_ok: true }) }),
      to: "REPAIR",
    },
    {
      id: "I-03",
      from: "INTEGRATE",
      event: "integrate_conflict",
      ctx: context({ integrate: integrateBlock({ repair_ok: false }) }),
      to: "ESCALATE",
    },
    {
      id: "I-04",
      from: "INTEGRATE",
      event: "post_gate_fail",
      ctx: context({ integrate: integrateBlock({ repair_ok: true }) }),
      to: "REPAIR",
    },
    {
      id: "I-05",
      from: "INTEGRATE",
      event: "post_gate_fail",
      ctx: context({ integrate: integrateBlock({ repair_ok: false }) }),
      to: "ESCALATE",
    },
    // §3.6 Blocked routes. test_integrity and other fail closed (no row).
    {
      id: "X-01",
      from: "BLOCKED",
      event: "blocked",
      ctx: context({ blocked: blockedBlock({ reason: "ambiguity" }) }),
      to: "CLARIFY",
    },
    {
      id: "X-02a",
      from: "BLOCKED",
      event: "blocked",
      ctx: context({ blocked: blockedBlock({ reason: "brief", repairable: true }) }),
      to: "DISPATCH",
    },
    {
      id: "X-02b",
      from: "BLOCKED",
      event: "blocked",
      ctx: context({ blocked: blockedBlock({ reason: "artifact", repairable: false }) }),
      to: "REPLAN",
    },
    {
      id: "X-03",
      from: "BLOCKED",
      event: "blocked",
      ctx: context({ blocked: blockedBlock({ reason: "architecture" }) }),
      to: "DESIGN",
    },
    {
      id: "X-04a",
      from: "BLOCKED",
      event: "blocked",
      ctx: context({
        counters: { ...counters(), infra_retry: 0 },
        blocked: blockedBlock({ reason: "environment" }),
        infra: { retry_ok: true },
      }),
      to: "INFRA_RETRY",
    },
    {
      id: "X-04b",
      from: "BLOCKED",
      event: "blocked",
      ctx: context({
        blocked: blockedBlock({ reason: "environment" }),
        infra: { retry_ok: false },
      }),
      to: "ESCALATE",
    },
    {
      id: "X-04c",
      from: "BLOCKED",
      event: "blocked",
      ctx: context({ blocked: blockedBlock({ reason: "permission" }) }),
      to: "ESCALATE",
    },
    {
      id: "X-05",
      from: "BLOCKED",
      event: "blocked",
      ctx: context({ blocked: blockedBlock({ reason: "dependency" }) }),
      to: "REPLAN",
    },
    {
      id: "X-16",
      from: "BLOCKED",
      event: "blocked",
      ctx: context({ blocked: blockedBlock({ reason: "human_decision" }) }),
      to: "ESCALATE",
    },
    // §3.6 Schema, infra, human, pause
    {
      id: "X-06",
      from: "SCHEMA_REPAIR",
      event: "schema_fixed",
      ctx: context(),
      to: "origin",
    },
    {
      id: "X-07",
      from: "SCHEMA_REPAIR",
      event: "schema_exhausted",
      ctx: context(),
      to: "ESCALATE",
    },
    {
      id: "X-08",
      from: "INFRA_RETRY",
      event: "infra_ready",
      ctx: context(),
      to: "origin",
    },
    {
      id: "X-09",
      from: "INFRA_RETRY",
      event: "infra_exhausted",
      ctx: context(),
      to: "PAUSED",
    },
    {
      id: "X-10",
      from: "ESCALATE",
      event: "human_approved",
      ctx: context(),
      to: "INTEGRATE",
    },
    {
      id: "X-11",
      from: "ESCALATE",
      event: "human_rejected",
      ctx: context(),
      to: "FAILED",
    },
    {
      id: "X-12",
      from: "ESCALATE",
      event: "human_timeout",
      ctx: context(),
      to: "PAUSED",
    },
    {
      id: "X-13",
      from: "PAUSED",
      event: "user_resume",
      ctx: context(),
      to: "origin",
    },
    {
      id: "X-14",
      from: "PAUSED",
      event: "user_abort",
      ctx: context(),
      to: "ABORTED",
    },
    // §3.7 Global
    {
      id: "Z-01",
      from: "GATE",
      event: "safety_trip",
      ctx: context(),
      to: "ABORTED_SAFETY",
    },
    { id: "Z-02", from: "GATE", event: "user_abort", ctx: context(), to: "ABORTED" },
    {
      id: "Z-03",
      from: "BUILD",
      event: "user_pause",
      ctx: context({ pause: { no_critical_write: true } }),
      to: "PAUSED",
    },
    {
      id: "Z-04a",
      from: "BUILD",
      event: "constraint_override",
      ctx: context({ constraint: constraintBlock({ ambiguous: true }) }),
      to: "CLARIFY",
    },
    {
      id: "Z-04b",
      from: "BUILD",
      event: "constraint_override",
      ctx: context({ constraint: constraintBlock({ ambiguous: false }) }),
      to: "REPLAN",
    },
    {
      id: "Z-05",
      from: "BUILD",
      event: "transition_limit",
      ctx: context({ counters: { ...counters(), transitions: 40 } }),
      to: "ABORTED_SAFETY",
    },
    // §3.6 Terminal close
    {
      id: "X-15",
      from: "DONE",
      event: "run_finished",
      ctx: context(),
      to: "terminal",
    },
  ];

  for (const c of cases) {
    test(`${c.id}: ${c.from} + ${c.event}`, () => {
      const result = step(TABLE, c.from, c.event, c.ctx);
      expect(result.row.id).toBe(c.id);
      expect(result.to).toBe(c.to);
    });
  }

  test("P-02 is ordered before P-01 in the table", () => {
    const p02 = TABLE.findIndex((row) => row.id === "P-02");
    const p01 = TABLE.findIndex((row) => row.id === "P-01");

    expect(p02).toBeGreaterThanOrEqual(0);
    expect(p01).toBeGreaterThanOrEqual(0);
    expect(p02).toBeLessThan(p01);
  });

  test("a design-required plan goes to DESIGN; otherwise it goes to DISPATCH", () => {
    const design = step(
      TABLE,
      "PLAN",
      "plan_ready",
      context({ plan: planBlock({ design_required: true }) }),
    );
    const dispatch = step(
      TABLE,
      "PLAN",
      "plan_ready",
      context({ plan: planBlock({ design_required: false }) }),
    );

    expect([design.row.id, design.to]).toEqual(["P-02", "DESIGN"]);
    expect([dispatch.row.id, dispatch.to]).toEqual(["P-01", "DISPATCH"]);
  });

  test("D-02 is ordered before D-01 in the table", () => {
    const d02 = TABLE.findIndex((row) => row.id === "D-02");
    const d01 = TABLE.findIndex((row) => row.id === "D-01");

    expect(d02).toBeGreaterThanOrEqual(0);
    expect(d01).toBeGreaterThanOrEqual(0);
    expect(d02).toBeLessThan(d01);
  });

  test("D-18 is ordered directly after D-01 in the table", () => {
    const d01 = TABLE.findIndex((row) => row.id === "D-01");
    const d18 = TABLE.findIndex((row) => row.id === "D-18");

    expect(d01).toBeGreaterThanOrEqual(0);
    expect(d18).toBe(d01 + 1);
  });

  test("D-01 and D-02 route unreproduced bugfixes to REPRODUCE and everything else to BUILD", () => {
    const routes = [
      { task: taskBlock({ class: "bugfix", reproduced: false }), id: "D-02", to: "REPRODUCE" },
      { task: taskBlock({ class: "bugfix" }), id: "D-02", to: "REPRODUCE" },
      { task: taskBlock({ class: "bugfix", reproduced: true }), id: "D-01", to: "BUILD" },
      { task: taskBlock({ class: "feature" }), id: "D-01", to: "BUILD" },
      { task: taskBlock(), id: "D-01", to: "BUILD" },
    ] as const;

    for (const c of routes) {
      const result = step(TABLE, "DISPATCH", "task_ready", context({ task: c.task }));
      expect(result.row.id).toBe(c.id);
      expect(result.to).toBe(c.to);
    }
  });

  test("D-18 routes researcher and architect tasks to ADVISORY", () => {
    for (const role of ["researcher", "architect"] as const) {
      const result = step(TABLE, "DISPATCH", "task_ready", context({ task: taskBlock({ role }) }));

      expect(result.row.id).toBe("D-18");
      expect(result.to).toBe("ADVISORY");
    }
  });

  test("D-01, D-02 and D-18 are mutually exclusive for builder and advisory tasks", () => {
    const routes = [
      {
        task: taskBlock({ role: "builder", class: "feature" }),
        id: "D-01",
        to: "BUILD",
      },
      {
        task: taskBlock({ role: "builder", class: "bugfix", reproduced: false }),
        id: "D-02",
        to: "REPRODUCE",
      },
      {
        task: taskBlock({ role: "builder", class: "bugfix" }),
        id: "D-02",
        to: "REPRODUCE",
      },
      {
        task: taskBlock({ role: "builder", class: "bugfix", reproduced: true }),
        id: "D-01",
        to: "BUILD",
      },
      {
        task: taskBlock({ class: "feature" }),
        id: "D-01",
        to: "BUILD",
      },
      {
        task: taskBlock({ role: "researcher", class: "bugfix" }),
        id: "D-18",
        to: "ADVISORY",
      },
      {
        task: taskBlock({ role: "architect", class: "bugfix", reproduced: false }),
        id: "D-18",
        to: "ADVISORY",
      },
    ] as const;

    for (const c of routes) {
      const result = step(TABLE, "DISPATCH", "task_ready", context({ task: c.task }));
      expect(result.row.id).toBe(c.id);
      expect(result.to).toBe(c.to);
    }
  });

  test("A-01 sends a done, valid advisory handoff back to DISPATCH", () => {
    const result = step(
      TABLE,
      "ADVISORY",
      "worker_handoff",
      context({ handoff: handoffBlock({ status: "done", schema_valid: true }) }),
    );

    expect(result.row.id).toBe("A-01");
    expect(result.to).toBe("DISPATCH");
    expect(() => step(TABLE, "ADVISORY", "worker_handoff", context())).toThrow(NoTransitionError);
  });

  test("A-02 retries advisory handoff_invalid while the counter is below two", () => {
    for (const handoff_invalid of [0, 1]) {
      const result = step(
        TABLE,
        "ADVISORY",
        "handoff_invalid",
        context({ counters: { ...counters(), handoff_invalid } }),
      );

      expect(result.row.id).toBe("A-02");
      expect(result.to).toBe("ADVISORY");
    }
  });

  test("A-03 escalates advisory handoff_invalid when the counter reaches two", () => {
    for (const handoff_invalid of [2, 3]) {
      const result = step(
        TABLE,
        "ADVISORY",
        "handoff_invalid",
        context({ counters: { ...counters(), handoff_invalid } }),
      );

      expect(result.row.id).toBe("A-03");
      expect(result.to).toBe("ESCALATE");
    }
  });

  test("ADVISORY has only the A-01..A-03 specific rows", () => {
    const specific = TABLE.filter(
      (row) =>
        row.tier === "specific" &&
        (row.from as readonly FsmState[]).includes("ADVISORY"),
    );

    expect(specific.map((row) => row.id)).toEqual(["A-01", "A-02", "A-03"]);
  });

  test("I-01b closes DONE when integrate.tasks_remaining is omitted", () => {
    const result = step(
      TABLE,
      "INTEGRATE",
      "integrate_ok",
      context({ integrate: integrateBlock() }),
    );

    expect(result.row.id).toBe("I-01b");
    expect(result.to).toBe("DONE");
  });

  test("Z-01 covers every non-terminal state except the specific BUILD safety row", () => {
    const nonTerminal = FSM_STATES.filter((state) => !TERMINAL_STATES.includes(state));
    expect(nonTerminal.length).toBe(23);
    for (const state of nonTerminal) {
      const expected = state === "BUILD" ? "D-17" : "Z-01";
      expect(step(TABLE, state, "safety_trip", context()).row.id).toBe(expected);
    }
  });

  test("Z-02 covers every non-terminal state except the specific abort rows", () => {
    const nonTerminal = FSM_STATES.filter((state) => !TERMINAL_STATES.includes(state));
    expect(nonTerminal.length).toBe(23);
    for (const state of nonTerminal) {
      const expected =
        state === "INTAKE"
          ? "T-02"
          : state === "AWAIT_USER"
            ? "C-09"
            : state === "BUILD"
              ? "D-16"
              : state === "PAUSED"
                ? "X-14"
                : "Z-02";
      expect(step(TABLE, state, "user_abort", context()).row.id).toBe(expected);
    }
  });

  test("D-15 covers both worker_timeout and worker_lost", () => {
    const ctx = context({ counters: { ...counters(), infra_retry: 0 }, infra: { retry_ok: true } });
    expect(step(TABLE, "BUILD", "worker_timeout", ctx).row.id).toBe("D-15");
    expect(step(TABLE, "BUILD", "worker_lost", ctx).row.id).toBe("D-15");
  });

  test("X-10, X-11 and X-12 cover both ESCALATE and AWAIT_HUMAN", () => {
    for (const state of ["ESCALATE", "AWAIT_HUMAN"] as const) {
      expect(step(TABLE, state, "human_approved", context()).to).toBe("INTEGRATE");
      expect(step(TABLE, state, "human_rejected", context()).to).toBe("FAILED");
      expect(step(TABLE, state, "human_timeout", context()).to).toBe("PAUSED");
    }
  });

  test("terminal states only accept run_finished", () => {
    for (const state of TERMINAL_STATES) {
      expect(() => step(TABLE, state, "safety_trip", context())).toThrow(NoTransitionError);
      expect(() => step(TABLE, state, "user_abort", context())).toThrow(NoTransitionError);
      expect(() => step(TABLE, state, "user_pause", context())).toThrow(NoTransitionError);
      expect(() => step(TABLE, state, "constraint_override", context())).toThrow(NoTransitionError);
      expect(() => step(TABLE, state, "transition_limit", context())).toThrow(NoTransitionError);
      expect(step(TABLE, state, "run_finished", context()).to).toBe("terminal");
    }
  });

  test("Z-03, Z-04 and Z-05 never fire on terminal states", () => {
    const firing = [
      ["user_pause", context({ pause: { no_critical_write: true } })],
      ["constraint_override", context({ constraint: constraintBlock({ ambiguous: true }) })],
      ["transition_limit", context({ counters: { ...counters(), transitions: 40 } })],
    ] as const;

    for (const state of TERMINAL_STATES) {
      for (const [event, ctx] of firing) {
        expect(() => step(TABLE, state, event, ctx)).toThrow(NoTransitionError);
      }
    }
  });
});

describe("guards", () => {
  const empty = context();

  test("always", () => {
    expect(GUARDS.always(empty)).toBe(true);
  });

  test("decision_schema_valid", () => {
    expect(GUARDS.decision_schema_valid(empty)).toBe(false);
    expect(GUARDS.decision_schema_valid(context({ decision: { schema_valid: false } }))).toBe(
      false,
    );
    expect(GUARDS.decision_schema_valid(context({ decision: { schema_valid: true } }))).toBe(true);
  });

  test("profile_matches_task", () => {
    expect(GUARDS.profile_matches_task(empty)).toBe(false);
    expect(GUARDS.profile_matches_task(context({ profile: profileBlock({ matches_task: false }) }))).toBe(
      false,
    );
    expect(GUARDS.profile_matches_task(context({ profile: profileBlock({ matches_task: true }) }))).toBe(
      true,
    );
  });

  test("plan_valid requires a valid plan and dependencies", () => {
    const plan = (valid: boolean, deps_ok: boolean) =>
      context({ plan: planBlock({ valid, deps_ok }) });

    expect(GUARDS.plan_valid(empty)).toBe(false);
    expect(GUARDS.plan_valid(plan(false, true))).toBe(false);
    expect(GUARDS.plan_valid(plan(true, false))).toBe(false);
    expect(GUARDS.plan_valid(plan(true, true))).toBe(true);
  });

  test("task_ready requires ready, deps, role tier and profile and excludes unreproduced bugfixes", () => {
    const task = (overrides: Partial<NonNullable<TransitionContext["task"]>>) =>
      context({
        task: {
          ready: true,
          deps_ok: true,
          role_tier_ok: true,
          profile_ok: true,
          ...overrides,
        },
      });

    expect(GUARDS.task_ready(empty)).toBe(false);
    expect(GUARDS.task_ready(task({}))).toBe(true);
    expect(GUARDS.task_ready(task({ ready: false }))).toBe(false);
    expect(GUARDS.task_ready(task({ deps_ok: false }))).toBe(false);
    expect(GUARDS.task_ready(task({ role_tier_ok: false }))).toBe(false);
    expect(GUARDS.task_ready(task({ profile_ok: false }))).toBe(false);
    expect(GUARDS.task_ready(task({ class: "feature" }))).toBe(true);
    expect(GUARDS.task_ready(task({ class: "bugfix", reproduced: true }))).toBe(true);
    expect(GUARDS.task_ready(task({ class: "bugfix", reproduced: false }))).toBe(false);
    expect(GUARDS.task_ready(task({ class: "bugfix" }))).toBe(false);
  });

  test("task_bugfix_unreproduced requires a bugfix task without reproduced true", () => {
    expect(GUARDS.task_bugfix_unreproduced(empty)).toBe(false);
    expect(
      GUARDS.task_bugfix_unreproduced(context({ task: taskBlock({ class: "feature" }) })),
    ).toBe(false);
    expect(
      GUARDS.task_bugfix_unreproduced(context({ task: taskBlock({ class: "refactor" }) })),
    ).toBe(false);
    expect(
      GUARDS.task_bugfix_unreproduced(
        context({ task: taskBlock({ class: "bugfix", reproduced: true }) }),
      ),
    ).toBe(false);
    expect(
      GUARDS.task_bugfix_unreproduced(
        context({ task: taskBlock({ class: "bugfix", reproduced: false }) }),
      ),
    ).toBe(true);
    expect(
      GUARDS.task_bugfix_unreproduced(context({ task: taskBlock({ class: "bugfix" }) })),
    ).toBe(true);
  });

  test("task_ready excludes advisory roles while builder and verifier keep working", () => {
    for (const role of ["researcher", "architect"] as const) {
      expect(
        GUARDS.task_ready(context({ task: taskBlock({ role, class: "feature" }) })),
      ).toBe(false);
      expect(
        GUARDS.task_ready(context({ task: taskBlock({ role, class: "bugfix", reproduced: true }) })),
      ).toBe(false);
    }
    expect(GUARDS.task_ready(context({ task: taskBlock({ role: "builder" }) }))).toBe(true);
    expect(GUARDS.task_ready(context({ task: taskBlock({ role: "verifier" }) }))).toBe(true);
  });

  test("task_bugfix_unreproduced never treats advisory roles as unreproduced bugfixes", () => {
    for (const role of ["researcher", "architect"] as const) {
      expect(
        GUARDS.task_bugfix_unreproduced(context({ task: taskBlock({ role, class: "bugfix" }) })),
      ).toBe(false);
      expect(
        GUARDS.task_bugfix_unreproduced(
          context({ task: taskBlock({ role, class: "bugfix", reproduced: false }) }),
        ),
      ).toBe(false);
    }
  });

  test("task_advisory_ready requires an advisory role and all ready flags", () => {
    const advisoryTask = (
      overrides: Partial<NonNullable<TransitionContext["task"]>> = {},
      omit?: keyof NonNullable<TransitionContext["task"]>,
    ) => {
      const task: Partial<NonNullable<TransitionContext["task"]>> = {
        role: "researcher",
        ready: true,
        deps_ok: true,
        role_tier_ok: true,
        profile_ok: true,
        ...overrides,
      };
      if (omit !== undefined) delete task[omit];
      return context({ task: task as NonNullable<TransitionContext["task"]> });
    };

    expect(GUARDS.task_advisory_ready(empty)).toBe(false);
    expect(GUARDS.task_advisory_ready({} as TransitionContext)).toBe(false);
    expect(GUARDS.task_advisory_ready(context({ task: taskBlock() }))).toBe(false);

    expect(GUARDS.task_advisory_ready(advisoryTask({ role: "researcher" }))).toBe(true);
    expect(GUARDS.task_advisory_ready(advisoryTask({ role: "architect" }))).toBe(true);

    for (const role of ["builder", "verifier"] as const) {
      expect(GUARDS.task_advisory_ready(advisoryTask({ role }))).toBe(false);
    }

    for (const flag of ["ready", "deps_ok", "role_tier_ok", "profile_ok"] as const) {
      expect(GUARDS.task_advisory_ready(advisoryTask({ [flag]: false }))).toBe(false);
      expect(GUARDS.task_advisory_ready(advisoryTask({}, flag))).toBe(false);
    }
  });

  test("all_tasks_done", () => {
    const plan = (all_tasks_done: boolean) => context({ plan: planBlock({ all_tasks_done }) });

    expect(GUARDS.all_tasks_done(empty)).toBe(false);
    expect(GUARDS.all_tasks_done(plan(false))).toBe(false);
    expect(GUARDS.all_tasks_done(plan(true))).toBe(true);
  });

  test("all_tasks_done split guards require a done plan and split on integration_pending", () => {
    const pending = (all_tasks_done: boolean, integration_pending?: boolean) =>
      context({
        plan: planBlock({
          all_tasks_done,
          ...(integration_pending === undefined ? {} : { integration_pending }),
        }),
      });

    expect(GUARDS.all_tasks_done_integration_pending(empty)).toBe(false);
    expect(GUARDS.all_tasks_done_no_integration_pending(empty)).toBe(false);
    expect(GUARDS.all_tasks_done_integration_pending(pending(false, true))).toBe(false);
    expect(GUARDS.all_tasks_done_no_integration_pending(pending(false))).toBe(false);
    expect(GUARDS.all_tasks_done_integration_pending(pending(true, true))).toBe(true);
    expect(GUARDS.all_tasks_done_no_integration_pending(pending(true, true))).toBe(false);
    expect(GUARDS.all_tasks_done_integration_pending(pending(true, false))).toBe(false);
    expect(GUARDS.all_tasks_done_no_integration_pending(pending(true, false))).toBe(true);
    expect(GUARDS.all_tasks_done_integration_pending(pending(true))).toBe(false);
    expect(GUARDS.all_tasks_done_no_integration_pending(pending(true))).toBe(true);
  });

  test("reproduced_on_base requires reproduced and test_fails_on_base", () => {
    expect(GUARDS.reproduced_on_base(empty)).toBe(false);
    expect(
      GUARDS.reproduced_on_base(
        context({ reproduce: reproduceBlock({ reproduced: true, test_fails_on_base: false }) }),
      ),
    ).toBe(false);
    expect(
      GUARDS.reproduced_on_base(
        context({ reproduce: reproduceBlock({ reproduced: false, test_fails_on_base: true }) }),
      ),
    ).toBe(false);
    expect(
      GUARDS.reproduced_on_base(
        context({ reproduce: reproduceBlock({ reproduced: true, test_fails_on_base: true }) }),
      ),
    ).toBe(true);
  });

  test("reproduce attempt guards split at two and on ambiguity", () => {
    const repro = (attempts: number, ambiguous?: boolean) =>
      context({
        reproduce: reproduceBlock({
          reproduced: false,
          test_fails_on_base: false,
          attempts,
          ...(ambiguous === undefined ? {} : { ambiguous }),
        }),
      });

    expect(GUARDS.reproduce_attempts_lt_2(empty)).toBe(false);
    expect(GUARDS.reproduce_attempts_gte_2_ambiguous(empty)).toBe(false);
    expect(GUARDS.reproduce_attempts_gte_2_not_ambiguous(empty)).toBe(false);
    expect(GUARDS.reproduce_attempts_lt_2(repro(0))).toBe(true);
    expect(GUARDS.reproduce_attempts_lt_2(repro(1))).toBe(true);
    expect(GUARDS.reproduce_attempts_gte_2_ambiguous(repro(1, true))).toBe(false);
    expect(GUARDS.reproduce_attempts_gte_2_not_ambiguous(repro(1, false))).toBe(false);
    expect(GUARDS.reproduce_attempts_lt_2(repro(2))).toBe(false);
    expect(GUARDS.reproduce_attempts_gte_2_ambiguous(repro(2, true))).toBe(true);
    expect(GUARDS.reproduce_attempts_gte_2_not_ambiguous(repro(2, true))).toBe(false);
    expect(GUARDS.reproduce_attempts_gte_2_ambiguous(repro(2, false))).toBe(false);
    expect(GUARDS.reproduce_attempts_gte_2_not_ambiguous(repro(2, false))).toBe(true);
    expect(GUARDS.reproduce_attempts_gte_2_ambiguous(repro(2))).toBe(false);
    expect(GUARDS.reproduce_attempts_gte_2_not_ambiguous(repro(2))).toBe(true);
  });

  test("handoff_done_valid requires status done and a valid schema", () => {
    expect(GUARDS.handoff_done_valid(empty)).toBe(false);
    expect(
      GUARDS.handoff_done_valid(
        context({ handoff: { status: "blocked", schema_valid: true, repair_ok: true } }),
      ),
    ).toBe(false);
    expect(
      GUARDS.handoff_done_valid(
        context({ handoff: { status: "done", schema_valid: false, repair_ok: true } }),
      ),
    ).toBe(false);
    expect(
      GUARDS.handoff_done_valid(
        context({ handoff: { status: "done", schema_valid: true, repair_ok: true } }),
      ),
    ).toBe(true);
  });

  test("gate_pass_direct requires pass, test integrity and tree match", () => {
    const gate = (result: "pass" | "fail" | "error", test_integrity: boolean, tree_match: boolean) =>
      context({ gate: { result, test_integrity, tree_match } });

    expect(GUARDS.gate_pass_direct(empty)).toBe(false);
    expect(GUARDS.gate_pass_direct(gate("fail", true, true))).toBe(false);
    expect(GUARDS.gate_pass_direct(gate("error", true, true))).toBe(false);
    expect(GUARDS.gate_pass_direct(gate("pass", false, true))).toBe(false);
    expect(GUARDS.gate_pass_direct(gate("pass", true, false))).toBe(false);
    expect(GUARDS.gate_pass_direct(gate("pass", true, true))).toBe(true);
  });

  test("integrate_ok_direct requires landing and a passing post gate", () => {
    const integrate = (landing_ok: boolean, post_gate_pass: boolean) =>
      context({ integrate: { landing_ok, post_gate_pass, repair_ok: true } });

    expect(GUARDS.integrate_ok_direct(empty)).toBe(false);
    expect(GUARDS.integrate_ok_direct(integrate(false, true))).toBe(false);
    expect(GUARDS.integrate_ok_direct(integrate(true, false))).toBe(false);
    expect(GUARDS.integrate_ok_direct(integrate(true, true))).toBe(true);
  });

  test("integrate_ok split guards require landing and a post gate and split on tasks_remaining", () => {
    const integrate = (tasks_remaining?: boolean) =>
      context({
        integrate: {
          landing_ok: true,
          post_gate_pass: true,
          repair_ok: true,
          ...(tasks_remaining === undefined ? {} : { tasks_remaining }),
        },
      });

    expect(GUARDS.integrate_ok_tasks_remaining(empty)).toBe(false);
    expect(GUARDS.integrate_ok_direct(empty)).toBe(false);
    expect(GUARDS.integrate_ok_tasks_remaining(integrate(true))).toBe(true);
    expect(GUARDS.integrate_ok_direct(integrate(true))).toBe(false);
    expect(GUARDS.integrate_ok_tasks_remaining(integrate(false))).toBe(false);
    expect(GUARDS.integrate_ok_direct(integrate(false))).toBe(true);
    expect(GUARDS.integrate_ok_tasks_remaining(integrate())).toBe(false);
    expect(GUARDS.integrate_ok_direct(integrate())).toBe(true);
    expect(
      GUARDS.integrate_ok_tasks_remaining(
        context({ integrate: integrateBlock({ landing_ok: false, tasks_remaining: true }) }),
      ),
    ).toBe(false);
    expect(
      GUARDS.integrate_ok_tasks_remaining(
        context({ integrate: integrateBlock({ post_gate_pass: false, tasks_remaining: true }) }),
      ),
    ).toBe(false);
    expect(
      GUARDS.integrate_ok_direct(context({ integrate: integrateBlock({ landing_ok: false }) })),
    ).toBe(false);
    expect(
      GUARDS.integrate_ok_direct(context({ integrate: integrateBlock({ post_gate_pass: false }) })),
    ).toBe(false);
  });
});

describe("control guards", () => {
  const empty = context();

  test("schema_repair_ok allows fewer than two schema repairs", () => {
    expect(GUARDS.schema_repair_ok(empty)).toBe(true);
    expect(
      GUARDS.schema_repair_ok(context({ counters: { ...counters(), schema_repair: 1 } })),
    ).toBe(true);
    expect(
      GUARDS.schema_repair_ok(context({ counters: { ...counters(), schema_repair: 2 } })),
    ).toBe(false);
    expect(GUARDS.schema_repair_ok({} as TransitionContext)).toBe(false);
  });

  test("no_active_workers", () => {
    expect(GUARDS.no_active_workers(empty)).toBe(false);
    expect(
      GUARDS.no_active_workers(context({ profile: profileBlock({ no_active_workers: false }) })),
    ).toBe(false);
    expect(
      GUARDS.no_active_workers(context({ profile: profileBlock({ no_active_workers: true }) })),
    ).toBe(true);
  });

  test("props_match", () => {
    expect(GUARDS.props_match(empty)).toBe(false);
    expect(GUARDS.props_match(context({ profile: profileBlock({ props_match: false }) }))).toBe(
      false,
    );
    expect(GUARDS.props_match(context({ profile: profileBlock({ props_match: true }) }))).toBe(true);
  });

  test("switch_attempts_lt_2 and switch_attempts_gte_2 split at two", () => {
    const attempts = (n: number) => context({ profile: profileBlock({ switch_attempts: n }) });

    expect(GUARDS.switch_attempts_lt_2(empty)).toBe(false);
    expect(GUARDS.switch_attempts_gte_2(empty)).toBe(false);
    expect(GUARDS.switch_attempts_lt_2(attempts(1))).toBe(true);
    expect(GUARDS.switch_attempts_gte_2(attempts(1))).toBe(false);
    expect(GUARDS.switch_attempts_lt_2(attempts(2))).toBe(false);
    expect(GUARDS.switch_attempts_gte_2(attempts(2))).toBe(true);
  });

  test("clarify_changed_scope", () => {
    expect(GUARDS.clarify_changed_scope(empty)).toBe(false);
    expect(
      GUARDS.clarify_changed_scope(context({ clarify: clarifyBlock({ changed_scope: false }) })),
    ).toBe(false);
    expect(
      GUARDS.clarify_changed_scope(context({ clarify: clarifyBlock({ changed_scope: true }) })),
    ).toBe(true);
  });

  test("target_not_met", () => {
    expect(GUARDS.target_not_met(empty)).toBe(false);
    expect(GUARDS.target_not_met(context({ clarify: clarifyBlock({ target_met: true }) }))).toBe(
      false,
    );
    expect(GUARDS.target_not_met(context({ clarify: clarifyBlock({ target_met: false }) }))).toBe(
      true,
    );
  });

  test("all_blocking_minima_met requires a met target and convergence", () => {
    const met = (target_met: boolean, converged: boolean) =>
      context({ clarify: clarifyBlock({ target_met, converged }) });

    expect(GUARDS.all_blocking_minima_met(empty)).toBe(false);
    expect(GUARDS.all_blocking_minima_met(met(false, true))).toBe(false);
    expect(GUARDS.all_blocking_minima_met(met(true, false))).toBe(false);
    expect(GUARDS.all_blocking_minima_met(met(true, true))).toBe(true);
  });

  test("answer_valid", () => {
    expect(GUARDS.answer_valid(empty)).toBe(false);
    expect(GUARDS.answer_valid(context({ clarify: clarifyBlock({ answer_valid: false }) }))).toBe(
      false,
    );
    expect(GUARDS.answer_valid(context({ clarify: clarifyBlock({ answer_valid: true }) }))).toBe(true);
  });

  test("target_high and target_low are mutually exclusive", () => {
    expect(GUARDS.target_high(empty)).toBe(false);
    expect(GUARDS.target_low(empty)).toBe(false);
    expect(GUARDS.target_high(context({ clarify: clarifyBlock({ target: "high" }) }))).toBe(true);
    expect(GUARDS.target_low(context({ clarify: clarifyBlock({ target: "high" }) }))).toBe(false);
    expect(GUARDS.target_high(context({ clarify: clarifyBlock({ target: "low" }) }))).toBe(false);
    expect(GUARDS.target_low(context({ clarify: clarifyBlock({ target: "low" }) }))).toBe(true);
  });

  test("clarify_assume and clarify_escalate require two unchanged rounds", () => {
    const stalled = (rounds_no_change: number, can_assume: boolean) =>
      context({ clarify: clarifyBlock({ rounds_no_change, can_assume }) });

    expect(GUARDS.clarify_assume(empty)).toBe(false);
    expect(GUARDS.clarify_escalate(empty)).toBe(false);
    expect(GUARDS.clarify_assume(stalled(1, true))).toBe(false);
    expect(GUARDS.clarify_escalate(stalled(1, false))).toBe(false);
    expect(GUARDS.clarify_assume(stalled(2, true))).toBe(true);
    expect(GUARDS.clarify_escalate(stalled(2, true))).toBe(false);
    expect(GUARDS.clarify_assume(stalled(2, false))).toBe(false);
    expect(GUARDS.clarify_escalate(stalled(2, false))).toBe(true);
  });

  test("new_target", () => {
    expect(GUARDS.new_target(empty)).toBe(false);
    expect(GUARDS.new_target(context({ clarify: clarifyBlock({ new_target: false }) }))).toBe(false);
    expect(GUARDS.new_target(context({ clarify: clarifyBlock({ new_target: true }) }))).toBe(true);
  });

  test("profile_matches_and_needs_clarify requires a medium or low target", () => {
    const target = (
      ambiguity_target: NonNullable<TransitionContext["profile"]>["ambiguity_target"],
    ) => context({ profile: profileBlock({ ambiguity_target }) });

    expect(GUARDS.profile_matches_and_needs_clarify(empty)).toBe(false);
    expect(GUARDS.profile_matches_and_needs_clarify(target("low"))).toBe(true);
    expect(GUARDS.profile_matches_and_needs_clarify(target("medium"))).toBe(true);
    expect(GUARDS.profile_matches_and_needs_clarify(target("high"))).toBe(false);
    expect(
      GUARDS.profile_matches_and_needs_clarify(
        context({ profile: profileBlock({ matches_task: false, ambiguity_target: "medium" }) }),
      ),
    ).toBe(false);
  });

  test("profile_matches_and_can_plan requires a high target", () => {
    expect(GUARDS.profile_matches_and_can_plan(empty)).toBe(false);
    expect(
      GUARDS.profile_matches_and_can_plan(
        context({ profile: profileBlock({ ambiguity_target: "high" }) }),
      ),
    ).toBe(true);
    expect(
      GUARDS.profile_matches_and_can_plan(
        context({ profile: profileBlock({ ambiguity_target: "medium" }) }),
      ),
    ).toBe(false);
    expect(
      GUARDS.profile_matches_and_can_plan(
        context({ profile: profileBlock({ ambiguity_target: "low" }) }),
      ),
    ).toBe(false);
    expect(
      GUARDS.profile_matches_and_can_plan(
        context({ profile: profileBlock({ matches_task: false, ambiguity_target: "high" }) }),
      ),
    ).toBe(false);
  });

  test("design_required", () => {
    expect(GUARDS.design_required(empty)).toBe(false);
    expect(GUARDS.design_required(context({ plan: planBlock({ design_required: false }) }))).toBe(
      false,
    );
    expect(GUARDS.design_required(context({ plan: planBlock({ design_required: true }) }))).toBe(
      true,
    );
  });

  test("plan_dispatch_ready excludes design-required plans", () => {
    expect(GUARDS.plan_dispatch_ready(empty)).toBe(false);
    expect(GUARDS.plan_dispatch_ready(context({ plan: planBlock({ valid: false }) }))).toBe(false);
    expect(GUARDS.plan_dispatch_ready(context({ plan: planBlock({ deps_ok: false }) }))).toBe(
      false,
    );
    expect(
      GUARDS.plan_dispatch_ready(context({ plan: planBlock({ design_required: true }) })),
    ).toBe(false);
    expect(
      GUARDS.plan_dispatch_ready(context({ plan: planBlock({ design_required: false }) })),
    ).toBe(true);
  });

  test("adr_valid", () => {
    expect(GUARDS.adr_valid(empty)).toBe(false);
    expect(GUARDS.adr_valid(context({ design: designBlock({ adr_valid: false }) }))).toBe(false);
    expect(GUARDS.adr_valid(context({ design: designBlock({ adr_valid: true }) }))).toBe(true);
  });

  test("design_blocked_ambiguity and design_blocked_architecture split on the reason", () => {
    expect(GUARDS.design_blocked_ambiguity(empty)).toBe(false);
    expect(GUARDS.design_blocked_architecture(empty)).toBe(false);
    expect(
      GUARDS.design_blocked_ambiguity(
        context({ design: designBlock({ blocked_reason: "ambiguity" }) }),
      ),
    ).toBe(true);
    expect(
      GUARDS.design_blocked_architecture(
        context({ design: designBlock({ blocked_reason: "ambiguity" }) }),
      ),
    ).toBe(false);
    expect(
      GUARDS.design_blocked_ambiguity(
        context({ design: designBlock({ blocked_reason: "architecture" }) }),
      ),
    ).toBe(false);
    expect(
      GUARDS.design_blocked_architecture(
        context({ design: designBlock({ blocked_reason: "architecture" }) }),
      ),
    ).toBe(true);
  });

  test("plan_blocker_ambiguity and plan_blocker_other split on the blocker", () => {
    expect(GUARDS.plan_blocker_ambiguity(empty)).toBe(false);
    expect(GUARDS.plan_blocker_other(empty)).toBe(false);
    expect(
      GUARDS.plan_blocker_ambiguity(context({ plan: planBlock({ blocker: "ambiguity" }) })),
    ).toBe(true);
    expect(
      GUARDS.plan_blocker_other(context({ plan: planBlock({ blocker: "ambiguity" }) })),
    ).toBe(false);
    expect(GUARDS.plan_blocker_ambiguity(context({ plan: planBlock({ blocker: "other" }) }))).toBe(
      false,
    );
    expect(GUARDS.plan_blocker_other(context({ plan: planBlock({ blocker: "other" }) }))).toBe(true);
  });

  test("replan_counter_lt_2 and replan_counter_gte_2 split at two", () => {
    const replans = (n: number) => context({ counters: { ...counters(), replan: n } });

    expect(GUARDS.replan_counter_lt_2(replans(1))).toBe(true);
    expect(GUARDS.replan_counter_gte_2(replans(1))).toBe(false);
    expect(GUARDS.replan_counter_lt_2(replans(2))).toBe(false);
    expect(GUARDS.replan_counter_gte_2(replans(2))).toBe(true);
    expect(GUARDS.replan_counter_lt_2({} as TransitionContext)).toBe(false);
    expect(GUARDS.replan_counter_gte_2({} as TransitionContext)).toBe(false);
  });

  test("replan_schema_valid", () => {
    expect(GUARDS.replan_schema_valid(empty)).toBe(false);
    expect(GUARDS.replan_schema_valid(context({ replan: { schema_valid: false } }))).toBe(false);
    expect(GUARDS.replan_schema_valid(context({ replan: { schema_valid: true } }))).toBe(true);
  });
});

describe("execution guards", () => {
  const empty = context();

  test("every execution guard fails closed on a missing context", () => {
    const guards: readonly GuardId[] = [
      "task_advisory_ready",
      "task_bugfix_unreproduced",
      "all_tasks_done_integration_pending",
      "all_tasks_done_no_integration_pending",
      "reproduced_on_base",
      "reproduce_attempts_lt_2",
      "reproduce_attempts_gte_2_ambiguous",
      "reproduce_attempts_gte_2_not_ambiguous",
      "integrate_ok_tasks_remaining",
      "dispatch_blocked",
      "handoff_blocked",
      "handoff_failed_repair_ok",
      "handoff_failed_repair_exhausted",
      "handoff_invalid_lt_2",
      "handoff_invalid_gte_2",
      "infra_retry_ok",
      "gate_pass_orchestrated",
      "gate_repair_ok",
      "gate_repair_exhausted",
      "verify_pass_ready",
      "verify_repair_ok",
      "verify_repair_exhausted",
      "verify_blocked_environment",
      "verify_blocked_ambiguity",
      "constraint_epoch_mismatch",
      "repair_counter_lt_2",
      "repair_counter_gte_2",
      "integrate_repair_ok",
      "integrate_repair_exhausted",
      "blocked_ambiguity",
      "blocked_brief_or_artifact_repairable",
      "blocked_brief_or_artifact_unrepairable",
      "blocked_architecture",
      "blocked_environment_retry_ok",
      "blocked_environment_retry_exhausted",
      "blocked_permission",
      "blocked_dependency_or_scope",
      "blocked_human_decision",
      "no_critical_write",
      "constraint_ambiguous",
      "constraint_not_ambiguous",
      "transitions_gte_40",
    ];

    for (const id of guards) {
      expect(typeof GUARDS[id]).toBe("function");
      expect(GUARDS[id]({} as TransitionContext)).toBe(false);
    }
  });

  test("dispatch_blocked excludes an already completed plan", () => {
    expect(GUARDS.dispatch_blocked(context({ dispatch: { blocked: false } }))).toBe(false);
    expect(GUARDS.dispatch_blocked(context({ dispatch: { blocked: true } }))).toBe(true);
    expect(
      GUARDS.dispatch_blocked(
        context({ dispatch: { blocked: true }, plan: planBlock({ all_tasks_done: true }) }),
      ),
    ).toBe(false);
    expect(GUARDS.dispatch_blocked(empty)).toBe(false);
  });

  test("handoff_blocked requires status blocked", () => {
    expect(GUARDS.handoff_blocked(empty)).toBe(false);
    expect(GUARDS.handoff_blocked(context({ handoff: handoffBlock({ status: "done" }) }))).toBe(
      false,
    );
    expect(GUARDS.handoff_blocked(context({ handoff: handoffBlock({ status: "failed" }) }))).toBe(
      false,
    );
    expect(GUARDS.handoff_blocked(context({ handoff: handoffBlock({ status: "blocked" }) }))).toBe(
      true,
    );
  });

  test("handoff_failed_repair_ok and handoff_failed_repair_exhausted split on repair_ok", () => {
    const failed = (repair_ok: boolean) =>
      context({ handoff: handoffBlock({ status: "failed", repair_ok }) });

    expect(GUARDS.handoff_failed_repair_ok(empty)).toBe(false);
    expect(GUARDS.handoff_failed_repair_exhausted(empty)).toBe(false);
    expect(GUARDS.handoff_failed_repair_ok(failed(true))).toBe(true);
    expect(GUARDS.handoff_failed_repair_exhausted(failed(true))).toBe(false);
    expect(GUARDS.handoff_failed_repair_ok(failed(false))).toBe(false);
    expect(GUARDS.handoff_failed_repair_exhausted(failed(false))).toBe(true);
    expect(
      GUARDS.handoff_failed_repair_ok(context({ handoff: handoffBlock({ status: "done" }) })),
    ).toBe(false);
  });

  test("handoff_invalid_lt_2 and handoff_invalid_gte_2 split at two", () => {
    const invalid = (n: number) => context({ counters: { ...counters(), handoff_invalid: n } });

    expect(GUARDS.handoff_invalid_lt_2({} as TransitionContext)).toBe(false);
    expect(GUARDS.handoff_invalid_gte_2({} as TransitionContext)).toBe(false);
    expect(GUARDS.handoff_invalid_lt_2(invalid(1))).toBe(true);
    expect(GUARDS.handoff_invalid_gte_2(invalid(1))).toBe(false);
    expect(GUARDS.handoff_invalid_lt_2(invalid(2))).toBe(false);
    expect(GUARDS.handoff_invalid_gte_2(invalid(2))).toBe(true);
  });

  test("infra_retry_ok requires retry_ok and an infra retry under the ceiling", () => {
    expect(GUARDS.infra_retry_ok(empty)).toBe(false);
    expect(GUARDS.infra_retry_ok(context({ infra: { retry_ok: false } }))).toBe(false);
    expect(
      GUARDS.infra_retry_ok(
        context({ counters: { ...counters(), infra_retry: 0 }, infra: { retry_ok: true } }),
      ),
    ).toBe(true);
    expect(
      GUARDS.infra_retry_ok(
        context({ counters: { ...counters(), infra_retry: 3 }, infra: { retry_ok: true } }),
      ),
    ).toBe(false);
  });

  test("gate_pass_orchestrated and gate_pass_direct split on orchestrated", () => {
    expect(GUARDS.gate_pass_orchestrated(empty)).toBe(false);
    expect(
      GUARDS.gate_pass_orchestrated(context({ gate: gateBlock({ orchestrated: true }) })),
    ).toBe(true);
    expect(
      GUARDS.gate_pass_orchestrated(context({ gate: gateBlock({ orchestrated: false }) })),
    ).toBe(false);
    expect(GUARDS.gate_pass_direct(context({ gate: gateBlock({ orchestrated: true }) }))).toBe(
      false,
    );
    expect(GUARDS.gate_pass_direct(context({ gate: gateBlock({ orchestrated: false }) }))).toBe(
      true,
    );
    expect(GUARDS.gate_pass_direct(empty)).toBe(false);
    expect(
      GUARDS.gate_pass_orchestrated(
        context({ gate: gateBlock({ orchestrated: true, test_integrity: false }) }),
      ),
    ).toBe(false);
  });

  test("gate_repair_ok and gate_repair_exhausted split the repair ceiling", () => {
    const repair = (n: number) => context({ counters: { ...counters(), repair: n } });

    expect(GUARDS.gate_repair_ok(repair(1))).toBe(true);
    expect(GUARDS.gate_repair_exhausted(repair(1))).toBe(false);
    expect(GUARDS.gate_repair_ok(repair(2))).toBe(false);
    expect(GUARDS.gate_repair_exhausted(repair(2))).toBe(true);
    expect(GUARDS.gate_repair_ok({} as TransitionContext)).toBe(false);
    expect(GUARDS.gate_repair_exhausted({} as TransitionContext)).toBe(false);
  });

  test("verify_pass_ready requires no blocking findings and met criteria", () => {
    expect(GUARDS.verify_pass_ready(empty)).toBe(false);
    expect(
      GUARDS.verify_pass_ready(
        context({ verify: verifyBlock({ no_blocking_findings: false, criteria_met: true }) }),
      ),
    ).toBe(false);
    expect(
      GUARDS.verify_pass_ready(
        context({ verify: verifyBlock({ no_blocking_findings: true, criteria_met: false }) }),
      ),
    ).toBe(false);
    expect(GUARDS.verify_pass_ready(context({ verify: verifyBlock() }))).toBe(true);
  });

  test("verify_repair_ok and verify_repair_exhausted split on repair_ok", () => {
    const verify = (repair_ok: boolean) => context({ verify: verifyBlock({ repair_ok }) });

    expect(GUARDS.verify_repair_ok(empty)).toBe(false);
    expect(GUARDS.verify_repair_exhausted(empty)).toBe(false);
    expect(GUARDS.verify_repair_ok(verify(true))).toBe(true);
    expect(GUARDS.verify_repair_exhausted(verify(true))).toBe(false);
    expect(GUARDS.verify_repair_ok(verify(false))).toBe(false);
    expect(GUARDS.verify_repair_exhausted(verify(false))).toBe(true);
  });

  test("verify_blocked_environment and verify_blocked_ambiguity split on the reason", () => {
    expect(GUARDS.verify_blocked_environment(empty)).toBe(false);
    expect(GUARDS.verify_blocked_ambiguity(empty)).toBe(false);
    expect(
      GUARDS.verify_blocked_environment(
        context({ verify: verifyBlock({ blocked_reason: "environment" }) }),
      ),
    ).toBe(true);
    expect(
      GUARDS.verify_blocked_ambiguity(
        context({ verify: verifyBlock({ blocked_reason: "environment" }) }),
      ),
    ).toBe(false);
    expect(
      GUARDS.verify_blocked_environment(
        context({ verify: verifyBlock({ blocked_reason: "ambiguity" }) }),
      ),
    ).toBe(false);
    expect(
      GUARDS.verify_blocked_ambiguity(
        context({ verify: verifyBlock({ blocked_reason: "ambiguity" }) }),
      ),
    ).toBe(true);
  });

  test("constraint_epoch_mismatch", () => {
    expect(GUARDS.constraint_epoch_mismatch(empty)).toBe(false);
    expect(
      GUARDS.constraint_epoch_mismatch(context({ constraint: constraintBlock({ epoch_mismatch: false }) })),
    ).toBe(false);
    expect(
      GUARDS.constraint_epoch_mismatch(context({ constraint: constraintBlock({ epoch_mismatch: true }) })),
    ).toBe(true);
  });

  test("repair_counter_lt_2 and repair_counter_gte_2 split at two", () => {
    const repair = (n: number) => context({ counters: { ...counters(), repair: n } });

    expect(GUARDS.repair_counter_lt_2(repair(1))).toBe(true);
    expect(GUARDS.repair_counter_gte_2(repair(1))).toBe(false);
    expect(GUARDS.repair_counter_lt_2(repair(2))).toBe(false);
    expect(GUARDS.repair_counter_gte_2(repair(2))).toBe(true);
    expect(GUARDS.repair_counter_lt_2({} as TransitionContext)).toBe(false);
    expect(GUARDS.repair_counter_gte_2({} as TransitionContext)).toBe(false);
  });

  test("integrate_repair_ok and integrate_repair_exhausted split on repair_ok", () => {
    const integrate = (repair_ok: boolean) =>
      context({ integrate: integrateBlock({ repair_ok }) });

    expect(GUARDS.integrate_repair_ok(empty)).toBe(false);
    expect(GUARDS.integrate_repair_exhausted(empty)).toBe(false);
    expect(GUARDS.integrate_repair_ok(integrate(true))).toBe(true);
    expect(GUARDS.integrate_repair_exhausted(integrate(true))).toBe(false);
    expect(GUARDS.integrate_repair_ok(integrate(false))).toBe(false);
    expect(GUARDS.integrate_repair_exhausted(integrate(false))).toBe(true);
  });

  test("blocked reason guards are mutually exclusive and match their reason", () => {
    const reasons = [
      "ambiguity",
      "brief",
      "artifact",
      "architecture",
      "environment",
      "permission",
      "dependency",
      "scope",
      "human_decision",
      "test_integrity",
      "other",
    ] as const;

    for (const reason of reasons) {
      const ctx = context({
        blocked: blockedBlock({ reason, repairable: true }),
        infra: { retry_ok: true },
      });

      expect(GUARDS.blocked_ambiguity(ctx)).toBe(reason === "ambiguity");
      expect(GUARDS.blocked_brief_or_artifact_repairable(ctx)).toBe(
        reason === "brief" || reason === "artifact",
      );
      expect(GUARDS.blocked_brief_or_artifact_unrepairable(ctx)).toBe(false);
      expect(GUARDS.blocked_architecture(ctx)).toBe(reason === "architecture");
      expect(GUARDS.blocked_environment_retry_ok(ctx)).toBe(reason === "environment");
      expect(GUARDS.blocked_environment_retry_exhausted(ctx)).toBe(false);
      expect(GUARDS.blocked_permission(ctx)).toBe(reason === "permission");
      expect(GUARDS.blocked_dependency_or_scope(ctx)).toBe(
        reason === "dependency" || reason === "scope",
      );
      expect(GUARDS.blocked_human_decision(ctx)).toBe(reason === "human_decision");
    }
  });

  test("blocked brief and artifact split on repairable", () => {
    const unrepairable = (reason: "brief" | "artifact") =>
      blockedBlock({ reason, repairable: false });

    for (const reason of ["brief", "artifact"] as const) {
      expect(
        GUARDS.blocked_brief_or_artifact_repairable(context({ blocked: unrepairable(reason) })),
      ).toBe(false);
      expect(
        GUARDS.blocked_brief_or_artifact_unrepairable(context({ blocked: unrepairable(reason) })),
      ).toBe(true);
    }
    expect(
      GUARDS.blocked_brief_or_artifact_unrepairable(
        context({ blocked: blockedBlock({ reason: "brief", repairable: true }) }),
      ),
    ).toBe(false);
  });

  test("blocked environment splits on infra retry availability", () => {
    const environment = (retry_ok: boolean) =>
      context({
        counters: { ...counters(), infra_retry: 0 },
        blocked: blockedBlock({ reason: "environment" }),
        infra: { retry_ok },
      });

    expect(GUARDS.blocked_environment_retry_ok(environment(true))).toBe(true);
    expect(GUARDS.blocked_environment_retry_exhausted(environment(true))).toBe(false);
    expect(GUARDS.blocked_environment_retry_ok(environment(false))).toBe(false);
    expect(GUARDS.blocked_environment_retry_exhausted(environment(false))).toBe(true);
    expect(
      GUARDS.blocked_environment_retry_exhausted(
        context({ blocked: blockedBlock({ reason: "environment" }) }),
      ),
    ).toBe(false);
  });

  test("no_critical_write", () => {
    expect(GUARDS.no_critical_write(empty)).toBe(false);
    expect(GUARDS.no_critical_write(context({ pause: { no_critical_write: false } }))).toBe(false);
    expect(GUARDS.no_critical_write(context({ pause: { no_critical_write: true } }))).toBe(true);
  });

  test("constraint_ambiguous and constraint_not_ambiguous split on ambiguity", () => {
    expect(GUARDS.constraint_ambiguous(empty)).toBe(false);
    expect(GUARDS.constraint_not_ambiguous(empty)).toBe(false);
    expect(
      GUARDS.constraint_ambiguous(context({ constraint: constraintBlock({ ambiguous: true }) })),
    ).toBe(true);
    expect(
      GUARDS.constraint_not_ambiguous(context({ constraint: constraintBlock({ ambiguous: true }) })),
    ).toBe(false);
    expect(
      GUARDS.constraint_ambiguous(context({ constraint: constraintBlock({ ambiguous: false }) })),
    ).toBe(false);
    expect(
      GUARDS.constraint_not_ambiguous(context({ constraint: constraintBlock({ ambiguous: false }) })),
    ).toBe(true);
  });

  test("transitions_gte_40", () => {
    const transitions = (n: number) => context({ counters: { ...counters(), transitions: n } });

    expect(GUARDS.transitions_gte_40({} as TransitionContext)).toBe(false);
    expect(GUARDS.transitions_gte_40(transitions(39))).toBe(false);
    expect(GUARDS.transitions_gte_40(transitions(40))).toBe(true);
    expect(GUARDS.transitions_gte_40(transitions(41))).toBe(true);
  });
});

describe("split rows are mutually exclusive", () => {
  test("T-05a and T-05b pick exactly one destination per ambiguity target", () => {
    for (const ambiguity_target of ["low", "medium", "high"] as const) {
      const ctx = context({ profile: profileBlock({ ambiguity_target }) });
      const clarify = GUARDS.profile_matches_and_needs_clarify(ctx);
      const plan = GUARDS.profile_matches_and_can_plan(ctx);

      expect([clarify, plan].filter(Boolean)).toHaveLength(1);
      expect(clarify).toBe(ambiguity_target !== "high");
      expect(plan).toBe(ambiguity_target === "high");
    }
  });

  test("C-07a and C-07b never hold together", () => {
    for (const can_assume of [true, false]) {
      for (const rounds_no_change of [0, 1, 2, 3]) {
        const ctx = context({ clarify: clarifyBlock({ rounds_no_change, can_assume }) });
        const hits = [GUARDS.clarify_assume(ctx), GUARDS.clarify_escalate(ctx)].filter(Boolean);

        expect(hits).toHaveLength(rounds_no_change >= 2 ? 1 : 0);
      }
    }
  });

  test("P-04a and P-04b never hold together", () => {
    const withBlocker = (blocker: "ambiguity" | "other") =>
      context({ plan: planBlock({ blocker }) });

    expect(
      [
        GUARDS.plan_blocker_ambiguity(withBlocker("ambiguity")),
        GUARDS.plan_blocker_other(withBlocker("ambiguity")),
      ].filter(Boolean),
    ).toHaveLength(1);
    expect(
      [
        GUARDS.plan_blocker_ambiguity(withBlocker("other")),
        GUARDS.plan_blocker_other(withBlocker("other")),
      ].filter(Boolean),
    ).toHaveLength(1);
    expect(
      [
        GUARDS.plan_blocker_ambiguity(context({ plan: planBlock() })),
        GUARDS.plan_blocker_other(context({ plan: planBlock() })),
      ].filter(Boolean),
    ).toHaveLength(0);
  });

  test("D-01 and D-02 pick exactly one task_ready route", () => {
    for (const task of [
      taskBlock({ class: "bugfix", reproduced: false }),
      taskBlock({ class: "bugfix" }),
      taskBlock({ class: "bugfix", reproduced: true }),
      taskBlock({ class: "feature" }),
      taskBlock(),
    ]) {
      const ctx = context({ task });
      const hits = [GUARDS.task_ready(ctx), GUARDS.task_bugfix_unreproduced(ctx)].filter(Boolean);

      expect(hits).toHaveLength(1);
    }
  });

  test("D-01, D-02 and D-18 pick exactly one task_ready route", () => {
    for (const task of [
      taskBlock({ class: "bugfix", reproduced: false }),
      taskBlock({ class: "bugfix" }),
      taskBlock({ class: "bugfix", reproduced: true }),
      taskBlock({ class: "feature" }),
      taskBlock(),
      taskBlock({ role: "builder", class: "bugfix" }),
      taskBlock({ role: "builder", class: "feature" }),
      taskBlock({ role: "researcher" }),
      taskBlock({ role: "researcher", class: "bugfix" }),
      taskBlock({ role: "architect", class: "bugfix", reproduced: false }),
    ]) {
      const ctx = context({ task });
      const hits = [
        GUARDS.task_ready(ctx),
        GUARDS.task_bugfix_unreproduced(ctx),
        GUARDS.task_advisory_ready(ctx),
      ].filter(Boolean);

      expect(hits).toHaveLength(1);
    }
  });

  test("D-03a, D-03b and D-04 never hold together", () => {
    for (const integration_pending of [true, false, undefined] as const) {
      const ctx = context({
        dispatch: { blocked: true },
        plan: planBlock({
          all_tasks_done: true,
          ...(integration_pending === undefined ? {} : { integration_pending }),
        }),
      });
      const hits = [
        GUARDS.all_tasks_done_integration_pending(ctx),
        GUARDS.all_tasks_done_no_integration_pending(ctx),
        GUARDS.dispatch_blocked(ctx),
      ].filter(Boolean);

      expect(hits).toHaveLength(1);
      expect(GUARDS.all_tasks_done_integration_pending(ctx)).toBe(integration_pending === true);
      expect(GUARDS.all_tasks_done_no_integration_pending(ctx)).toBe(integration_pending !== true);
    }
  });

  test("D-07, D-08a and D-08b pick exactly one not_reproduced route", () => {
    for (const attempts of [0, 1, 2, 3]) {
      for (const ambiguous of [true, false, undefined] as const) {
        const ctx = context({
          reproduce: reproduceBlock({
            reproduced: false,
            test_fails_on_base: false,
            attempts,
            ...(ambiguous === undefined ? {} : { ambiguous }),
          }),
        });
        const hits = [
          GUARDS.reproduce_attempts_lt_2(ctx),
          GUARDS.reproduce_attempts_gte_2_ambiguous(ctx),
          GUARDS.reproduce_attempts_gte_2_not_ambiguous(ctx),
        ].filter(Boolean);

        expect(hits).toHaveLength(1);
      }
    }
  });

  test("I-01a and I-01b pick exactly one integrate_ok route", () => {
    for (const tasks_remaining of [true, false, undefined] as const) {
      const ctx = context({
        integrate: {
          landing_ok: true,
          post_gate_pass: true,
          repair_ok: true,
          ...(tasks_remaining === undefined ? {} : { tasks_remaining }),
        },
      });
      const hits = [
        GUARDS.integrate_ok_tasks_remaining(ctx),
        GUARDS.integrate_ok_direct(ctx),
      ].filter(Boolean);

      expect(hits).toHaveLength(1);
      expect(GUARDS.integrate_ok_tasks_remaining(ctx)).toBe(tasks_remaining === true);
      expect(GUARDS.integrate_ok_direct(ctx)).toBe(tasks_remaining !== true);
    }
  });

  test("D-09, D-10, D-11 and D-12 pick exactly one handoff route", () => {
    const routes = (ctx: TransitionContext) =>
      [
        GUARDS.handoff_done_valid(ctx),
        GUARDS.handoff_blocked(ctx),
        GUARDS.handoff_failed_repair_ok(ctx),
        GUARDS.handoff_failed_repair_exhausted(ctx),
      ].filter(Boolean);

    expect(routes(context({ handoff: handoffBlock({ status: "done" }) }))).toHaveLength(1);
    expect(routes(context({ handoff: handoffBlock({ status: "blocked" }) }))).toHaveLength(1);
    expect(
      routes(context({ handoff: handoffBlock({ status: "failed", repair_ok: true }) })),
    ).toHaveLength(1);
    expect(
      routes(context({ handoff: handoffBlock({ status: "failed", repair_ok: false }) })),
    ).toHaveLength(1);
    expect(routes(context())).toHaveLength(0);
  });

  test("D-13 and D-14 never hold together", () => {
    for (const handoff_invalid of [0, 1, 2, 3]) {
      const ctx = context({ counters: { ...counters(), handoff_invalid } });

      expect([GUARDS.handoff_invalid_lt_2(ctx), GUARDS.handoff_invalid_gte_2(ctx)].filter(Boolean)).toHaveLength(1);
      expect(GUARDS.handoff_invalid_lt_2(ctx)).toBe(handoff_invalid < 2);
      expect(GUARDS.handoff_invalid_gte_2(ctx)).toBe(handoff_invalid >= 2);
    }
  });

  test("G-01a and G-01b pick exactly one gate pass route", () => {
    for (const orchestrated of [true, false]) {
      const ctx = context({ gate: gateBlock({ orchestrated }) });
      const hits = [GUARDS.gate_pass_orchestrated(ctx), GUARDS.gate_pass_direct(ctx)].filter(
        Boolean,
      );

      expect(hits).toHaveLength(1);
      expect(GUARDS.gate_pass_direct(ctx)).toBe(!orchestrated);
    }
  });

  test("G-02/G-03, G-06/G-07, G-08/G-09, G-10 and I/X splits are exclusive", () => {
    const repair = (n: number) => context({ counters: { ...counters(), repair: n } });
    const verify = (overrides: Partial<NonNullable<TransitionContext["verify"]>>) =>
      context({ verify: verifyBlock(overrides) });
    const integrate = (repair_ok: boolean) =>
      context({ integrate: integrateBlock({ repair_ok }) });

    expect([GUARDS.gate_repair_ok(repair(1)), GUARDS.gate_repair_exhausted(repair(1))].filter(Boolean)).toHaveLength(1);
    expect([GUARDS.gate_repair_ok(repair(2)), GUARDS.gate_repair_exhausted(repair(2))].filter(Boolean)).toHaveLength(1);
    expect([GUARDS.verify_repair_ok(verify({ repair_ok: true })), GUARDS.verify_repair_exhausted(verify({ repair_ok: true }))].filter(Boolean)).toHaveLength(1);
    expect([GUARDS.verify_repair_ok(verify({ repair_ok: false })), GUARDS.verify_repair_exhausted(verify({ repair_ok: false }))].filter(Boolean)).toHaveLength(1);
    expect([GUARDS.verify_blocked_environment(verify({ blocked_reason: "environment" })), GUARDS.verify_blocked_ambiguity(verify({ blocked_reason: "environment" }))].filter(Boolean)).toHaveLength(1);
    expect([GUARDS.verify_blocked_environment(verify({ blocked_reason: "ambiguity" })), GUARDS.verify_blocked_ambiguity(verify({ blocked_reason: "ambiguity" }))].filter(Boolean)).toHaveLength(1);
    expect([GUARDS.integrate_repair_ok(integrate(true)), GUARDS.integrate_repair_exhausted(integrate(true))].filter(Boolean)).toHaveLength(1);
    expect([GUARDS.integrate_repair_ok(integrate(false)), GUARDS.integrate_repair_exhausted(integrate(false))].filter(Boolean)).toHaveLength(1);
  });

  test("X-02a and X-02b never hold together", () => {
    for (const repairable of [true, false]) {
      const ctx = context({ blocked: blockedBlock({ reason: "brief", repairable }) });
      const hits = [
        GUARDS.blocked_brief_or_artifact_repairable(ctx),
        GUARDS.blocked_brief_or_artifact_unrepairable(ctx),
      ].filter(Boolean);

      expect(hits).toHaveLength(1);
    }
  });

  test("X-04a and X-04b never hold together", () => {
    for (const retry_ok of [true, false]) {
      const ctx = context({
        counters: { ...counters(), infra_retry: 0 },
        blocked: blockedBlock({ reason: "environment" }),
        infra: { retry_ok },
      });
      const hits = [
        GUARDS.blocked_environment_retry_ok(ctx),
        GUARDS.blocked_environment_retry_exhausted(ctx),
      ].filter(Boolean);

      expect(hits).toHaveLength(1);
    }
  });

  test("Z-04a and Z-04b never hold together", () => {
    for (const ambiguous of [true, false]) {
      const ctx = context({ constraint: constraintBlock({ ambiguous }) });
      const hits = [GUARDS.constraint_ambiguous(ctx), GUARDS.constraint_not_ambiguous(ctx)].filter(
        Boolean,
      );

      expect(hits).toHaveLength(1);
    }
  });
});

describe("actions", () => {
  test("every implemented action has a descriptor", () => {
    const expected: readonly ActionId[] = [
      "start_run",
      "triage",
      "profile",
      "profile_switch",
      "clarify",
      "plan",
      "design",
      "replan",
      "dispatch",
      "advisory",
      "reproduce",
      "gate",
      "verify",
      "integrate",
      "repair",
      "schema_repair",
      "infra_retry",
      "block",
      "escalate",
      "pause",
      "resume",
      "abort",
      "abort_safety",
      "fail",
      "finish",
    ];

    expect(Object.keys(ACTIONS).sort()).toEqual([...expected].sort());
    for (const id of expected) {
      expect(ACTIONS[id].kind.length).toBeGreaterThan(0);
      expect(ACTIONS[id].description.length).toBeGreaterThan(0);
    }
  });

  test("advisory action records a read-only researcher/architect handoff", () => {
    expect(ACTIONS.advisory.kind).toBe("record");
    expect(ACTIONS.advisory.description.length).toBeGreaterThan(0);
  });
});
