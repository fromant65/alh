import type {
  ClarifyChannel,
  ClarifyQuestion,
  ClarifyResponse,
  ClarifyTarget,
} from "./clarify";
import type { FsmEvent, TransitionContext } from "../fsm/types";

type ClarifyTransitionContext = NonNullable<TransitionContext["clarify"]>;

/**
 * Driver-local error. Defined here so clarify-flow stays independent of
 * run.ts and the driver error class has a single identity via re-export.
 */
export class DriverError extends Error {
  constructor(
    readonly step: string,
    message: string,
  ) {
    super(`${step}: ${message}`);
    this.name = "DriverError";
  }
}

export function extractAmbiguityTarget(decision: unknown): ClarifyTarget {
  if (
    typeof decision !== "object" ||
    decision === null ||
    Array.isArray(decision)
  ) {
    throw new DriverError(
      "triage",
      "triage decision must be an object with ambiguity_target",
    );
  }
  const raw = (decision as Record<string, unknown>)["ambiguity_target"];
  if (raw === "low" || raw === "medium" || raw === "high") return raw;
  throw new DriverError(
    "triage",
    `triage decision ambiguity_target must be low, medium or high, got ${JSON.stringify(raw)}`,
  );
}

export interface ClarifyFlowOptions {
  goal: string;
  specRef: string;
  target: ClarifyTarget;
  constraintEpoch: number;
  channel?: ClarifyChannel;
  decideClarify: (event: Record<string, unknown>) => Promise<unknown>;
  transition: (
    event: FsmEvent,
    clarify: NonNullable<TransitionContext["clarify"]>,
  ) => void;
  onEpochIncrement: (epoch: number) => void;
}

export type ClarifyFlowOutcome =
  | { kind: "plan"; constraintEpoch: number; assumptions: string[] }
  | { kind: "paused"; constraintEpoch: number }
  | { kind: "escalated"; constraintEpoch: number };

interface ValidatedClarifyDecision {
  target: ClarifyTarget;
  questions: ClarifyQuestion[];
  assumptions: string[];
  converged: boolean;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const DECISION_KEYS = new Set(["target", "questions", "assumptions", "converged"]);
const QUESTION_KEYS = new Set(["id", "text", "default", "impact"]);

function rejectUnknownKeys(
  value: Record<string, unknown>,
  allowed: ReadonlySet<string>,
  label: string,
): void {
  const unknown = Object.keys(value).filter((key) => !allowed.has(key));
  if (unknown.length > 0) {
    throw new DriverError(
      "clarify",
      `${label} has unknown field(s): ${unknown.join(", ")}`,
    );
  }
}

function validateClarifyDecision(value: unknown): ValidatedClarifyDecision {
  if (!isRecord(value)) {
    throw new DriverError("clarify", "clarify decision must be an object");
  }
  rejectUnknownKeys(value, DECISION_KEYS, "clarify decision");

  const target = value["target"];
  if (target !== "low" && target !== "medium" && target !== "high") {
    throw new DriverError(
      "clarify",
      `clarify decision target must be low, medium or high, got ${JSON.stringify(target)}`,
    );
  }

  const converged = value["converged"];
  if (typeof converged !== "boolean") {
    throw new DriverError(
      "clarify",
      "clarify decision converged must be a boolean",
    );
  }

  const assumptionsRaw = value["assumptions"];
  if (
    !Array.isArray(assumptionsRaw) ||
    assumptionsRaw.some((item) => typeof item !== "string")
  ) {
    throw new DriverError(
      "clarify",
      "clarify decision assumptions must be an array of strings",
    );
  }

  const questionsRaw = value["questions"];
  if (!Array.isArray(questionsRaw)) {
    throw new DriverError(
      "clarify",
      "clarify decision questions must be an array",
    );
  }
  if (questionsRaw.length > 3) {
    throw new DriverError(
      "clarify",
      `clarify decision questions must contain at most 3 items, got ${questionsRaw.length}`,
    );
  }

  const questions: ClarifyQuestion[] = [];
  const ids = new Set<string>();
  for (let index = 0; index < questionsRaw.length; index += 1) {
    const raw = questionsRaw[index];
    if (!isRecord(raw)) {
      throw new DriverError(
        "clarify",
        `clarify question ${index + 1} must be an object`,
      );
    }
    rejectUnknownKeys(raw, QUESTION_KEYS, `clarify question ${index + 1}`);
    const id = raw["id"];
    const text = raw["text"];
    const defaultValue = raw["default"];
    const impact = raw["impact"];
    if (typeof id !== "string" || id.length === 0) {
      throw new DriverError(
        "clarify",
        `clarify question ${index + 1} must have a non-empty string id`,
      );
    }
    if (typeof text !== "string" || text.length === 0) {
      throw new DriverError(
        "clarify",
        `clarify question '${id}' must have a non-empty string text`,
      );
    }
    if (typeof defaultValue !== "string" || defaultValue.length === 0) {
      throw new DriverError(
        "clarify",
        `clarify question '${id}' must have a non-empty string default`,
      );
    }
    if (typeof impact !== "string" || impact.length === 0) {
      throw new DriverError(
        "clarify",
        `clarify question '${id}' must have a non-empty string impact`,
      );
    }
    if (ids.has(id)) {
      throw new DriverError("clarify", `clarify question id '${id}' is duplicated`);
    }
    ids.add(id);
    questions.push({ id, text, default: defaultValue, impact });
  }

  return {
    target,
    questions,
    assumptions: assumptionsRaw.map((item) => item as string),
    converged,
  };
}

function questionSignature(questions: readonly ClarifyQuestion[]): string {
  return JSON.stringify(
    questions.map((question) => ({
      id: question.id,
      text: question.text,
      default: question.default,
      impact: question.impact,
    })),
  );
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export async function runClarifyFlow(
  options: ClarifyFlowOptions,
): Promise<ClarifyFlowOutcome> {
  let constraintEpoch = options.constraintEpoch;
  const rounds: Array<{
    questions: ClarifyQuestion[];
    answers: Record<string, string>;
  }> = [];
  let lastAssumptions: string[] = [];
  let previousSignature: string | undefined;
  let roundsNoChange = 0;

  for (;;) {
    const rawDecision = await options.decideClarify({
      goal: options.goal,
      spec_ref: options.specRef,
      target: options.target,
      answers: rounds.map((round) => ({
        questions: round.questions.map((question) => ({ ...question })),
        answers: { ...round.answers },
      })),
      assumptions: [...lastAssumptions],
      constraint_epoch: constraintEpoch,
    });
    const decision = validateClarifyDecision(rawDecision);
    lastAssumptions = decision.assumptions;
    const canAssume = decision.assumptions.length > 0;
    // TransitionContext historically types clarify.target as low|high; the
    // clarify decision carries low|medium|high and medium is fail-closed only
    // for timeout, so preserve the decision target at runtime.
    const contextTarget = decision.target as ClarifyTransitionContext["target"];

    if (decision.converged) {
      options.transition("clarify_converged", {
        target: contextTarget,
        target_met: true,
        converged: true,
        answer_valid: false,
        changed_scope: false,
        rounds_no_change: 0,
        can_assume: canAssume,
        new_target: false,
      });
      return { kind: "plan", constraintEpoch, assumptions: lastAssumptions };
    }

    if (decision.questions.length === 0) {
      throw new DriverError(
        "clarify",
        "clarify decision is not converged and has no questions",
      );
    }

    const signature = questionSignature(decision.questions);
    if (previousSignature !== undefined && previousSignature === signature) {
      roundsNoChange += 1;
    } else {
      roundsNoChange = 0;
    }
    previousSignature = signature;

    if (roundsNoChange >= 2) {
      options.transition("no_progress", {
        target: contextTarget,
        target_met: false,
        converged: false,
        answer_valid: false,
        changed_scope: false,
        rounds_no_change: roundsNoChange,
        can_assume: canAssume,
        new_target: false,
      });
      if (canAssume) {
        return { kind: "plan", constraintEpoch, assumptions: lastAssumptions };
      }
      return { kind: "escalated", constraintEpoch };
    }

    if (options.channel === undefined) {
      throw new DriverError(
        "clarify",
        "clarify channel is not configured and questions require user input",
      );
    }

    options.transition("clarify_needed", {
      target: contextTarget,
      target_met: false,
      converged: false,
      answer_valid: false,
      changed_scope: false,
      rounds_no_change: roundsNoChange,
      can_assume: canAssume,
      new_target: false,
    });

    let response: ClarifyResponse;
    try {
      response = await options.channel.ask({
        target: decision.target,
        questions: decision.questions,
      });
    } catch (error) {
      if (error instanceof DriverError) throw error;
      throw new DriverError("clarify", messageOf(error));
    }

    if (response.kind === "answered") {
      const answers: Record<string, string> = {};
      for (const question of decision.questions) {
        const raw = Object.hasOwn(response.answers, question.id)
          ? response.answers[question.id]
          : undefined;
        answers[question.id] =
          typeof raw === "string" ? raw : question.default;
      }
      constraintEpoch += 1;
      options.onEpochIncrement(constraintEpoch);
      rounds.push({ questions: decision.questions, answers });
      options.transition("clarify_answer", {
        target: contextTarget,
        target_met: false,
        converged: false,
        answer_valid: true,
        changed_scope: false,
        rounds_no_change: roundsNoChange,
        can_assume: canAssume,
        new_target: false,
      });
      continue;
    }

    if (response.kind === "stopped") {
      options.transition("clarify_user_stop", {
        target: contextTarget,
        target_met: false,
        converged: false,
        answer_valid: false,
        changed_scope: false,
        rounds_no_change: roundsNoChange,
        can_assume: canAssume,
        new_target: false,
      });
      return { kind: "plan", constraintEpoch, assumptions: lastAssumptions };
    }

    if (decision.target === "high") {
      options.transition("clarify_timeout", {
        target: "high",
        target_met: false,
        converged: false,
        answer_valid: false,
        changed_scope: false,
        rounds_no_change: roundsNoChange,
        can_assume: canAssume,
        new_target: false,
      });
      return { kind: "plan", constraintEpoch, assumptions: lastAssumptions };
    }
    if (decision.target === "low") {
      options.transition("clarify_timeout", {
        target: "low",
        target_met: false,
        converged: false,
        answer_valid: false,
        changed_scope: false,
        rounds_no_change: roundsNoChange,
        can_assume: canAssume,
        new_target: false,
      });
      return { kind: "paused", constraintEpoch };
    }
    throw new DriverError(
      "clarify",
      "clarify timeout for medium target is not defined",
    );
  }
}
