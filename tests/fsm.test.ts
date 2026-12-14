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

// docs/fsm-spec.md §2, phase 1 only. `no_task_ready` is required by D-03 even
// though §2 does not list it.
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
  // Plan / design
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
  "T-01",
  "T-02",
  "T-03",
  "T-05",
  "P-01",
  "D-01",
  "D-03",
  "D-09",
  "G-01",
  "I-01",
  "Z-01",
  "Z-02",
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

  test("the table has exactly the 13 slice rows in spec order", () => {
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
    const ctx = context({ plan: { valid: true, deps_ok: true, all_tasks_done: false } });
    const first = step(TABLE, "PLAN", "plan_ready", ctx);
    const second = step(TABLE, "PLAN", "plan_ready", ctx);

    expect(second).toEqual(first);
    expect(second.row).toBe(first.row);
  });
});

describe("the 13 slice rows", () => {
  interface RowCase {
    id: string;
    from: FsmState;
    event: FsmEvent;
    ctx: TransitionContext;
    to: FsmState | "origin" | "terminal";
  }

  const cases: readonly RowCase[] = [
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
      id: "T-05",
      from: "PROFILE",
      event: "profile_ok",
      ctx: context({ profile: { matches_task: true } }),
      to: "PLAN",
    },
    {
      id: "P-01",
      from: "PLAN",
      event: "plan_ready",
      ctx: context({ plan: { valid: true, deps_ok: true, all_tasks_done: false } }),
      to: "DISPATCH",
    },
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
      ctx: context({ plan: { valid: true, deps_ok: true, all_tasks_done: true } }),
      to: "INTEGRATE",
    },
    {
      id: "D-09",
      from: "BUILD",
      event: "worker_handoff",
      ctx: context({ handoff: { status: "done", schema_valid: true } }),
      to: "GATE",
    },
    {
      id: "G-01",
      from: "GATE",
      event: "gate_pass",
      ctx: context({ gate: { result: "pass", test_integrity: true, tree_match: true } }),
      to: "INTEGRATE",
    },
    {
      id: "I-01",
      from: "INTEGRATE",
      event: "integrate_ok",
      ctx: context({ integrate: { landing_ok: true, post_gate_pass: true } }),
      to: "DONE",
    },
    {
      id: "Z-01",
      from: "BUILD",
      event: "safety_trip",
      ctx: context(),
      to: "ABORTED_SAFETY",
    },
    { id: "Z-02", from: "BUILD", event: "user_abort", ctx: context(), to: "ABORTED" },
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

  test("Z-01 covers every non-terminal state", () => {
    const nonTerminal = FSM_STATES.filter((state) => !TERMINAL_STATES.includes(state));
    expect(nonTerminal.length).toBe(22);
    for (const state of nonTerminal) {
      expect(step(TABLE, state, "safety_trip", context()).row.id).toBe("Z-01");
    }
  });

  test("Z-02 covers every non-terminal state and T-02 wins at INTAKE", () => {
    const nonTerminal = FSM_STATES.filter((state) => !TERMINAL_STATES.includes(state));
    expect(nonTerminal.length).toBe(22);
    for (const state of nonTerminal) {
      const expected = state === "INTAKE" ? "T-02" : "Z-02";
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
    expect(GUARDS.profile_matches_task(context({ profile: { matches_task: false } }))).toBe(false);
    expect(GUARDS.profile_matches_task(context({ profile: { matches_task: true } }))).toBe(true);
  });

  test("plan_valid requires a valid plan and dependencies", () => {
    const plan = (valid: boolean, deps_ok: boolean) =>
      context({ plan: { valid, deps_ok, all_tasks_done: false } });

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
    const plan = (all_tasks_done: boolean) =>
      context({ plan: { valid: true, deps_ok: true, all_tasks_done } });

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

describe("actions", () => {
  test("every implemented action has a descriptor", () => {
    const expected: readonly ActionId[] = [
      "start_run",
      "triage",
      "profile",
      "plan",
      "dispatch",
      "gate",
      "integrate",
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
