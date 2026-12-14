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
  // §3.4 Dispatch, build
  "D-01",
  "D-03",
  "D-09",
  // §3.5 Gate
  "G-01",
  // §3.6 Integrate
  "I-01",
  // §3.7 Global transitions
  "Z-01",
  "Z-02",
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

  test("the table has exactly the 40 slice rows in spec order", () => {
    expect(TABLE.map((row) => row.id).join(",")).toBe(EXPECTED_ROW_IDS.join(","));
  });

  test("only Z-01 and Z-02 are global fallbacks with from 'any'", () => {
    const global = TABLE.filter((row) => row.tier === "global");
    expect(global.map((row) => row.id).join(",")).toBe("Z-01,Z-02");
    for (const row of global) {
      expect(row.from).toBe("any");
    }
    for (const row of TABLE) {
      if (row.id !== "Z-01" && row.id !== "Z-02") {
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

  test("a specific row beats the global Z-02 fallback", () => {
    const specific: TransitionRow = {
      id: "D-16",
      tier: "specific",
      from: ["BUILD"],
      event: ["user_abort"],
      guard: "always",
      action: "abort",
      to: "ABORTED",
    };

    expect(step([...TABLE, specific], "BUILD", "user_abort", empty).row.id).toBe("D-16");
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
    // §3.4 Dispatch, build
    {
      id: "D-01",
      from: "DISPATCH",
      event: "task_ready",
      ctx: context({
        task: { ready: true, deps_ok: true, role_tier_ok: true, profile_ok: true },
      }),
      to: "BUILD",
    },
    {
      id: "D-03",
      from: "DISPATCH",
      event: "no_task_ready",
      ctx: context({ plan: planBlock({ all_tasks_done: true }) }),
      to: "INTEGRATE",
    },
    {
      id: "D-09",
      from: "BUILD",
      event: "worker_handoff",
      ctx: context({ handoff: { status: "done", schema_valid: true } }),
      to: "GATE",
    },
    // §3.5 Gate
    {
      id: "G-01",
      from: "GATE",
      event: "gate_pass",
      ctx: context({ gate: { result: "pass", test_integrity: true, tree_match: true } }),
      to: "INTEGRATE",
    },
    // §3.6 Integrate
    {
      id: "I-01",
      from: "INTEGRATE",
      event: "integrate_ok",
      ctx: context({ integrate: { landing_ok: true, post_gate_pass: true } }),
      to: "DONE",
    },
    // §3.7 Global
    {
      id: "Z-01",
      from: "BUILD",
      event: "safety_trip",
      ctx: context(),
      to: "ABORTED_SAFETY",
    },
    { id: "Z-02", from: "BUILD", event: "user_abort", ctx: context(), to: "ABORTED" },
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

  test("Z-01 covers every non-terminal state", () => {
    const nonTerminal = FSM_STATES.filter((state) => !TERMINAL_STATES.includes(state));
    expect(nonTerminal.length).toBe(22);
    for (const state of nonTerminal) {
      expect(step(TABLE, state, "safety_trip", context()).row.id).toBe("Z-01");
    }
  });

  test("Z-02 covers every non-terminal state except the specific abort rows", () => {
    const nonTerminal = FSM_STATES.filter((state) => !TERMINAL_STATES.includes(state));
    expect(nonTerminal.length).toBe(22);
    for (const state of nonTerminal) {
      const expected = state === "INTAKE" ? "T-02" : state === "AWAIT_USER" ? "C-09" : "Z-02";
      expect(step(TABLE, state, "user_abort", context()).row.id).toBe(expected);
    }
  });

  test("terminal states only accept run_finished", () => {
    for (const state of TERMINAL_STATES) {
      expect(() => step(TABLE, state, "safety_trip", context())).toThrow(NoTransitionError);
      expect(() => step(TABLE, state, "user_abort", context())).toThrow(NoTransitionError);
      expect(step(TABLE, state, "run_finished", context()).to).toBe("terminal");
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

  test("task_ready requires ready, deps, role tier and profile", () => {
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
  });

  test("all_tasks_done", () => {
    const plan = (all_tasks_done: boolean) => context({ plan: planBlock({ all_tasks_done }) });

    expect(GUARDS.all_tasks_done(empty)).toBe(false);
    expect(GUARDS.all_tasks_done(plan(false))).toBe(false);
    expect(GUARDS.all_tasks_done(plan(true))).toBe(true);
  });

  test("handoff_done_valid requires status done and a valid schema", () => {
    expect(GUARDS.handoff_done_valid(empty)).toBe(false);
    expect(
      GUARDS.handoff_done_valid(context({ handoff: { status: "blocked", schema_valid: true } })),
    ).toBe(false);
    expect(
      GUARDS.handoff_done_valid(context({ handoff: { status: "done", schema_valid: false } })),
    ).toBe(false);
    expect(
      GUARDS.handoff_done_valid(context({ handoff: { status: "done", schema_valid: true } })),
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
      context({ integrate: { landing_ok, post_gate_pass } });

    expect(GUARDS.integrate_ok_direct(empty)).toBe(false);
    expect(GUARDS.integrate_ok_direct(integrate(false, true))).toBe(false);
    expect(GUARDS.integrate_ok_direct(integrate(true, false))).toBe(false);
    expect(GUARDS.integrate_ok_direct(integrate(true, true))).toBe(true);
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
      "gate",
      "integrate",
      "schema_repair",
      "escalate",
      "pause",
      "abort",
      "abort_safety",
      "finish",
    ];

    expect(Object.keys(ACTIONS).sort()).toEqual([...expected].sort());
    for (const id of expected) {
      expect(ACTIONS[id].kind.length).toBeGreaterThan(0);
      expect(ACTIONS[id].description.length).toBeGreaterThan(0);
    }
  });
});
