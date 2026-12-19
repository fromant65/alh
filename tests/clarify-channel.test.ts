import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import * as path from "node:path";
import { PassThrough, Writable } from "node:stream";
import {
  ClarifyChannelError,
  createScriptedClarifyChannel,
  createTerminalClarifyChannel,
  loadScriptedRounds,
  parseScriptedRounds,
  type ClarifyQuestion,
  type ScriptedRound,
} from "../src/driver/clarify";

const tempDirs: string[] = [];

function tempDir(): string {
  const dir = mkdtempSync(path.join(tmpdir(), "harness-clarify-test-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

const QUESTION_A: ClarifyQuestion = {
  id: "scope",
  text: "Which directories may change?",
  default: "src only",
  impact: "Determines which reviewers must approve the patch.",
};

const QUESTION_B: ClarifyQuestion = {
  id: "tests",
  text: "Should the change include new tests?",
  default: "yes",
  impact: "Controls whether the gate runs the new suite.",
};

function expectClarifyError(fn: () => unknown): ClarifyChannelError {
  let thrown: unknown;
  try {
    fn();
  } catch (error) {
    thrown = error;
  }
  expect(thrown).toBeInstanceOf(ClarifyChannelError);
  const error = thrown as ClarifyChannelError;
  expect(error.name).toBe("ClarifyChannelError");
  expect(error.message.length).toBeGreaterThan(0);
  return error;
}

async function expectClarifyRejection(
  promise: Promise<unknown>,
): Promise<ClarifyChannelError> {
  let thrown: unknown;
  try {
    await promise;
  } catch (error) {
    thrown = error;
  }
  expect(thrown).toBeInstanceOf(ClarifyChannelError);
  const error = thrown as ClarifyChannelError;
  expect(error.name).toBe("ClarifyChannelError");
  expect(error.message.length).toBeGreaterThan(0);
  return error;
}

function terminalHarness(): {
  input: PassThrough;
  output: Writable;
  channel: ReturnType<typeof createTerminalClarifyChannel>;
  text: () => string;
} {
  const input = new PassThrough();
  const chunks: string[] = [];
  const output = new Writable({
    write(chunk, _encoding, callback) {
      chunks.push(chunk.toString());
      callback();
    },
  });
  return {
    input,
    output,
    channel: createTerminalClarifyChannel({ input, output }),
    text: () => chunks.join(""),
  };
}

describe("parseScriptedRounds", () => {
  test("parses answers, stop and timeout rounds in order", () => {
    const rounds = parseScriptedRounds(
      JSON.stringify([
        { answers: { scope: "src", tests: "yes" } },
        { stop: true },
        { timeout: true },
      ]),
    );
    expect(rounds).toEqual([
      { answers: { scope: "src", tests: "yes" } },
      { stop: true },
      { timeout: true },
    ]);
  });

  test("accepts an empty array", () => {
    expect(parseScriptedRounds("[]")).toEqual([]);
  });

  test("rejects non-arrays and non-object rounds", () => {
    for (const text of [
      JSON.stringify({ stop: true }),
      JSON.stringify("stop"),
      JSON.stringify(null),
      JSON.stringify([null]),
      JSON.stringify([1]),
      JSON.stringify(["stop"]),
      JSON.stringify([[]]),
    ]) {
      expectClarifyError(() => parseScriptedRounds(text));
    }
  });

  test("rejects missing, mixed, and extra keys", () => {
    const mixed = expectClarifyError(() =>
      parseScriptedRounds(JSON.stringify([{ answers: { scope: "src" }, stop: true }])),
    );
    expect(mixed.message).toContain("exactly one");

    const mixedFlags = expectClarifyError(() =>
      parseScriptedRounds(JSON.stringify([{ stop: true, timeout: true }])),
    );
    expect(mixedFlags.message).toContain("exactly one");

    const emptyObject = expectClarifyError(() =>
      parseScriptedRounds(JSON.stringify([{}])),
    );
    expect(emptyObject.message).toContain("exactly one");

    const extraKey = expectClarifyError(() =>
      parseScriptedRounds(JSON.stringify([{ stop: true, extra: true }])),
    );
    expect(extraKey.message).toContain("extra");
  });

  test("rejects non-true stop/timeout and invalid answer objects", () => {
    for (const round of [
      { stop: false },
      { timeout: false },
      { stop: "true" },
      { timeout: 1 },
      { answers: ["scope"] },
      { answers: null },
      { answers: "scope" },
      { answers: { scope: 1 } },
      { answers: { scope: null } },
      { answers: { scope: ["src"] } },
    ]) {
      expectClarifyError(() => parseScriptedRounds(JSON.stringify([round])));
    }
  });

  test("rejects invalid JSON", () => {
    expectClarifyError(() => parseScriptedRounds("{not json"));
  });
});

describe("loadScriptedRounds", () => {
  test("reads UTF-8 JSON from a file", () => {
    const dir = tempDir();
    const file = path.join(dir, "rounds.json");
    writeFileSync(
      file,
      JSON.stringify([{ answers: { scope: "src/ñ" } }, { stop: true }]),
      "utf8",
    );
    expect(loadScriptedRounds(file)).toEqual([
      { answers: { scope: "src/ñ" } },
      { stop: true },
    ]);
  });

  test("mentions the path when the file is missing", () => {
    const file = path.join(tempDir(), "missing.json");
    const error = expectClarifyError(() => loadScriptedRounds(file));
    expect(error.message).toContain(file);
  });

  test("mentions the path when the JSON is invalid", () => {
    const file = path.join(tempDir(), "bad.json");
    writeFileSync(file, "{not json", "utf8");
    const error = expectClarifyError(() => loadScriptedRounds(file));
    expect(error.message).toContain(file);
    expect(error.message.toLowerCase()).toContain("json");
  });

  test("mentions the path when a round is invalid", () => {
    const file = path.join(tempDir(), "invalid-round.json");
    writeFileSync(file, JSON.stringify([{ stop: false }]), "utf8");
    const error = expectClarifyError(() => loadScriptedRounds(file));
    expect(error.message).toContain(file);
  });
});

describe("scripted clarify channel", () => {
  test("returns answers in order across multiple rounds", async () => {
    const channel = createScriptedClarifyChannel([
      { answers: { scope: "src/", tests: "no" } },
      { answers: { scope: "docs/", tests: "yes" } },
    ]);

    expect(
      await channel.ask({ target: "low", questions: [QUESTION_A, QUESTION_B] }),
    ).toEqual({ kind: "answered", answers: { scope: "src/", tests: "no" } });
    expect(
      await channel.ask({ target: "high", questions: [QUESTION_A, QUESTION_B] }),
    ).toEqual({ kind: "answered", answers: { scope: "docs/", tests: "yes" } });
  });

  test("falls back to defaults for missing ids and keeps explicit empty answers", async () => {
    const channel = createScriptedClarifyChannel([{ answers: { tests: "" } }]);

    expect(
      await channel.ask({ target: "medium", questions: [QUESTION_A, QUESTION_B] }),
    ).toEqual({
      kind: "answered",
      answers: { scope: QUESTION_A.default, tests: "" },
    });
  });

  test("throws ClarifyChannelError naming an unknown answer id", async () => {
    const channel = createScriptedClarifyChannel([{ answers: { scpoe: "src" } }]);
    const error = await expectClarifyRejection(
      channel.ask({ target: "low", questions: [QUESTION_A] }),
    );
    expect(error.message).toContain("scpoe");
  });

  test("returns stopped and timeout responses", async () => {
    const channel = createScriptedClarifyChannel([{ stop: true }, { timeout: true }]);

    expect(
      await channel.ask({ target: "low", questions: [QUESTION_A] }),
    ).toEqual({ kind: "stopped" });
    expect(
      await channel.ask({ target: "low", questions: [QUESTION_A] }),
    ).toEqual({ kind: "timeout" });
  });

  test("throws ClarifyChannelError when rounds are exhausted", async () => {
    const channel = createScriptedClarifyChannel([
      { answers: { scope: "src" } },
    ]);
    await channel.ask({ target: "low", questions: [QUESTION_A] });

    const error = await expectClarifyRejection(
      channel.ask({ target: "low", questions: [QUESTION_A] }),
    );
    expect(error.message.toLowerCase()).toContain("exhaust");
  });

  test("does not mutate the input rounds array", async () => {
    const rounds: ScriptedRound[] = [
      { answers: { scope: "src" } },
      { stop: true },
      { timeout: true },
    ];
    const snapshot = JSON.parse(JSON.stringify(rounds)) as ScriptedRound[];
    const channel = createScriptedClarifyChannel(rounds);

    await channel.ask({ target: "low", questions: [QUESTION_A] });
    await channel.ask({ target: "low", questions: [QUESTION_A] });
    await channel.ask({ target: "low", questions: [QUESTION_A] });

    expect(rounds).toEqual(snapshot);
  });
});

describe("terminal clarify channel", () => {
  test("writes question text, default, impact and prompt and trims typed answers", async () => {
    const h = terminalHarness();
    const pending = h.channel.ask({
      target: "low",
      questions: [QUESTION_A],
    });
    h.input.write("  src/ and tests/  \n");

    expect(await pending).toEqual({
      kind: "answered",
      answers: { scope: "src/ and tests/" },
    });

    const output = h.text();
    expect(output).toContain(QUESTION_A.text);
    expect(output).toContain(QUESTION_A.default);
    expect(output).toContain(QUESTION_A.impact);
    expect(output).toContain(">");
    expect(output.toLowerCase()).toContain("default");
    expect(output.toLowerCase()).toContain("impact");
  });

  test("empty or whitespace-only line accepts the default", async () => {
    for (const line of ["\n", "   \t \n"]) {
      const h = terminalHarness();
      const pending = h.channel.ask({
        target: "medium",
        questions: [QUESTION_A],
      });
      h.input.write(line);

      expect(await pending).toEqual({
        kind: "answered",
        answers: { scope: QUESTION_A.default },
      });
    }
  });

  test("collects multiple questions in one batch in input order", async () => {
    const h = terminalHarness();
    const pending = h.channel.ask({
      target: "low",
      questions: [QUESTION_A, QUESTION_B],
    });
    h.input.write("custom scope\n   \n");
    const response = await pending;

    expect(response).toEqual({
      kind: "answered",
      answers: {
        [QUESTION_A.id]: "custom scope",
        [QUESTION_B.id]: QUESTION_B.default,
      },
    });
    if (response.kind === "answered") {
      expect(Object.keys(response.answers)).toEqual([
        QUESTION_A.id,
        QUESTION_B.id,
      ]);
    }

    const output = h.text();
    expect(output).toContain(QUESTION_A.text);
    expect(output).toContain(QUESTION_B.text);
    expect(output.indexOf(QUESTION_A.text)).toBeLessThan(
      output.indexOf(QUESTION_B.text),
    );
  });

  test("returns stopped on EOF before a line arrives", async () => {
    const h = terminalHarness();
    const pending = h.channel.ask({
      target: "low",
      questions: [QUESTION_A, QUESTION_B],
    });
    h.input.end();

    expect(await pending).toEqual({ kind: "stopped" });
  });

  test("returns stopped when the input stream is already closed", async () => {
    const h = terminalHarness();
    h.input.end();

    expect(
      await h.channel.ask({ target: "low", questions: [QUESTION_A] }),
    ).toEqual({ kind: "stopped" });
  });

  test("returns stopped when EOF arrives mid-batch", async () => {
    const h = terminalHarness();
    const pending = h.channel.ask({
      target: "low",
      questions: [QUESTION_A, QUESTION_B],
    });
    h.input.write("first\n");
    h.input.end();

    expect(await pending).toEqual({ kind: "stopped" });
  });

  test("does not leave listeners or open handles after ask resolves", async () => {
    const h = terminalHarness();
    const pending = h.channel.ask({
      target: "low",
      questions: [QUESTION_A],
    });
    h.input.write("done\n");

    expect(await pending).toEqual({
      kind: "answered",
      answers: { scope: "done" },
    });
    expect(h.input.listenerCount("data")).toBe(0);
    expect(h.input.listenerCount("end")).toBe(0);
    expect(h.input.listenerCount("close")).toBe(0);
    expect(h.input.listenerCount("error")).toBe(0);
    expect(h.input.isPaused()).toBe(true);

    const stoppedPromise = h.channel.ask({
      target: "low",
      questions: [QUESTION_A],
    });
    h.input.end();
    expect(await stoppedPromise).toEqual({ kind: "stopped" });
    expect(h.input.listenerCount("data")).toBe(0);
  });

  test("supports sequential asks on the same channel", async () => {
    const h = terminalHarness();
    const first = h.channel.ask({
      target: "low",
      questions: [QUESTION_A],
    });
    h.input.write("one\n");
    expect(await first).toEqual({
      kind: "answered",
      answers: { scope: "one" },
    });

    const second = h.channel.ask({
      target: "low",
      questions: [QUESTION_B],
    });
    h.input.write("two\n");
    expect(await second).toEqual({
      kind: "answered",
      answers: { tests: "two" },
    });
  });

  test("preserves buffered lines across sequential asks", async () => {
    const h = terminalHarness();
    h.input.write("one\ntwo\n");

    expect(
      await h.channel.ask({ target: "low", questions: [QUESTION_A] }),
    ).toEqual({ kind: "answered", answers: { scope: "one" } });
    expect(
      await h.channel.ask({ target: "low", questions: [QUESTION_B] }),
    ).toEqual({ kind: "answered", answers: { tests: "two" } });
  });

  test("can be constructed with the default streams", () => {
    const channel = createTerminalClarifyChannel();
    expect(typeof channel.ask).toBe("function");
  });
});
