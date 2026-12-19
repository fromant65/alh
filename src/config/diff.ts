import * as path from "node:path";

type DiffOpType = "equal" | "delete" | "insert";

interface DiffOp {
  type: DiffOpType;
  line: string;
}

interface HunkRange {
  start: number;
  end: number;
}

function splitLines(text: string): string[] {
  if (text.length === 0) return [];
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  if (lines[lines.length - 1] === "") lines.pop();
  return lines;
}

function computeDiffOps(before: readonly string[], after: readonly string[]): DiffOp[] {
  const beforeCount = before.length;
  const afterCount = after.length;
  const lcs: number[][] = Array.from({ length: beforeCount + 1 }, () =>
    new Array<number>(afterCount + 1).fill(0),
  );

  for (let i = beforeCount - 1; i >= 0; i -= 1) {
    const row = lcs[i]!;
    const nextRow = lcs[i + 1]!;
    for (let j = afterCount - 1; j >= 0; j -= 1) {
      if (before[i] === after[j]) {
        row[j] = nextRow[j + 1]! + 1;
      } else {
        row[j] = Math.max(nextRow[j]!, row[j + 1]!);
      }
    }
  }

  const ops: DiffOp[] = [];
  let i = 0;
  let j = 0;
  while (i < beforeCount && j < afterCount) {
    if (before[i] === after[j]) {
      ops.push({ type: "equal", line: before[i]! });
      i += 1;
      j += 1;
    } else if (lcs[i + 1]![j]! >= lcs[i]![j + 1]!) {
      ops.push({ type: "delete", line: before[i]! });
      i += 1;
    } else {
      ops.push({ type: "insert", line: after[j]! });
      j += 1;
    }
  }
  while (i < beforeCount) {
    ops.push({ type: "delete", line: before[i]! });
    i += 1;
  }
  while (j < afterCount) {
    ops.push({ type: "insert", line: after[j]! });
    j += 1;
  }
  return ops;
}

function buildHunks(ops: readonly DiffOp[], context: number): HunkRange[] {
  const changeIndices: number[] = [];
  for (let index = 0; index < ops.length; index += 1) {
    if (ops[index]!.type !== "equal") changeIndices.push(index);
  }
  const ranges: HunkRange[] = [];
  for (const index of changeIndices) {
    const start = Math.max(0, index - context);
    const end = Math.min(ops.length, index + context + 1);
    const last = ranges[ranges.length - 1];
    if (last !== undefined && start <= last.end) {
      last.end = Math.max(last.end, end);
    } else {
      ranges.push({ start, end });
    }
  }
  return ranges;
}

export function unifiedDiff(
  beforeText: string,
  afterText: string,
  fileName: string,
  context = 3,
): string {
  if (beforeText === afterText) return "";
  const beforeLines = splitLines(beforeText);
  const afterLines = splitLines(afterText);
  const ops = computeDiffOps(beforeLines, afterLines);
  if (!ops.some((op) => op.type !== "equal")) return "";

  const hunks = buildHunks(ops, context);
  if (hunks.length === 0) return "";

  const baseName = path.basename(fileName);
  let output = `--- a/${baseName}\n+++ b/${baseName}\n`;

  let oldConsumed = 0;
  let newConsumed = 0;
  let opIndex = 0;

  const advance = (op: DiffOp): void => {
    if (op.type !== "insert") oldConsumed += 1;
    if (op.type !== "delete") newConsumed += 1;
  };

  for (const hunk of hunks) {
    while (opIndex < hunk.start) {
      advance(ops[opIndex]!);
      opIndex += 1;
    }

    let oldCount = 0;
    let newCount = 0;
    for (let index = hunk.start; index < hunk.end; index += 1) {
      const op = ops[index]!;
      if (op.type !== "insert") oldCount += 1;
      if (op.type !== "delete") newCount += 1;
    }

    const oldStart = oldCount === 0 ? oldConsumed : oldConsumed + 1;
    const newStart = newCount === 0 ? newConsumed : newConsumed + 1;
    output += `@@ -${oldStart},${oldCount} +${newStart},${newCount} @@\n`;

    for (let index = hunk.start; index < hunk.end; index += 1) {
      const op = ops[index]!;
      const prefix = op.type === "equal" ? " " : op.type === "delete" ? "-" : "+";
      output += `${prefix}${op.line}\n`;
      advance(op);
      opIndex += 1;
    }
  }

  return output;
}
