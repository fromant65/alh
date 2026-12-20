export type Key =
  | "UP"
  | "DOWN"
  | "LEFT"
  | "RIGHT"
  | "HOME"
  | "END"
  | "ENTER"
  | "BACKSPACE"
  | "ESCAPE"
  | "CTRL_C"
  | `char:${string}`;

export interface InputParser {
  feed(chunk: string | Buffer | Uint8Array): Key[];
  flush(): Key[];
  hasPendingEscape(): boolean;
}

function decodeChunk(chunk: string | Buffer | Uint8Array): string {
  return typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8");
}

function consumeOsc(
  text: string,
  start: number,
): { next: number; incomplete: boolean } {
  let index = start + 2;
  while (index < text.length) {
    const code = text.charCodeAt(index);
    if (code === 0x07) return { next: index + 1, incomplete: false };
    if (code === 0x1b && text[index + 1] === "\\") {
      return { next: index + 2, incomplete: false };
    }
    index += 1;
  }
  return { next: text.length, incomplete: true };
}

function consumeCsi(
  text: string,
  start: number,
): { next: number; key: Key | null; incomplete: boolean } {
  let index = start + 2;
  while (index < text.length) {
    const code = text.charCodeAt(index);
    if (code >= 0x40 && code <= 0x7e) {
      const finalChar = text[index]!;
      const params = text.slice(start + 2, index);
      let key: Key | null = null;
      if (finalChar === "A") key = "UP";
      else if (finalChar === "B") key = "DOWN";
      else if (finalChar === "C") key = "RIGHT";
      else if (finalChar === "D") key = "LEFT";
      else if (finalChar === "H") key = "HOME";
      else if (finalChar === "F") key = "END";
      else if (finalChar === "~") {
        if (params === "1" || params === "7") key = "HOME";
        else if (params === "4" || params === "8") key = "END";
      }
      return { next: index + 1, key, incomplete: false };
    }
    if (code < 0x20 || code > 0x3f) {
      return { next: index, key: null, incomplete: false };
    }
    index += 1;
  }
  return { next: text.length, key: null, incomplete: true };
}

function consumeSso(
  text: string,
  start: number,
): { next: number; key: Key | null } {
  const finalChar = text[start + 2] ?? "";
  let key: Key | null = null;
  if (finalChar === "A") key = "UP";
  else if (finalChar === "B") key = "DOWN";
  else if (finalChar === "C") key = "RIGHT";
  else if (finalChar === "D") key = "LEFT";
  else if (finalChar === "H") key = "HOME";
  else if (finalChar === "F") key = "END";
  return { next: start + 3, key };
}

function parseCompleteText(text: string): { keys: Key[]; pending: string } {
  const keys: Key[] = [];
  let index = 0;

  while (index < text.length) {
    const code = text.charCodeAt(index);

    if (code === 0x1b) {
      const next = text[index + 1];
      if (next === undefined) {
        return { keys, pending: text.slice(index) };
      }
      if (next === "[") {
        const parsed = consumeCsi(text, index);
        if (parsed.incomplete) {
          return { keys, pending: text.slice(index) };
        }
        if (parsed.key !== null) keys.push(parsed.key);
        index = parsed.next;
        continue;
      }
      if (next === "O") {
        if (index + 2 >= text.length) {
          return { keys, pending: text.slice(index) };
        }
        const parsed = consumeSso(text, index);
        if (parsed.key !== null) keys.push(parsed.key);
        index = parsed.next;
        continue;
      }
      if (next === "]") {
        const parsed = consumeOsc(text, index);
        if (parsed.incomplete) {
          return { keys, pending: text.slice(index) };
        }
        index = parsed.next;
        continue;
      }
      keys.push("ESCAPE");
      index += 1;
      continue;
    }

    if (code === 0x0d || code === 0x0a) {
      keys.push("ENTER");
      index += 1;
      continue;
    }
    if (code === 0x7f || code === 0x08) {
      keys.push("BACKSPACE");
      index += 1;
      continue;
    }
    if (code === 0x03) {
      keys.push("CTRL_C");
      index += 1;
      continue;
    }
    if (code < 0x20) {
      index += 1;
      continue;
    }

    const codePoint = text.codePointAt(index);
    if (codePoint === undefined) break;
    const char = String.fromCodePoint(codePoint);
    keys.push(`char:${char}`);
    index += char.length;
  }

  return { keys, pending: "" };
}

export function createInputParser(): InputParser {
  let pending = "";

  return {
    feed(chunk: string | Buffer | Uint8Array): Key[] {
      const combined = pending + decodeChunk(chunk);
      const result = parseCompleteText(combined);
      pending = result.pending;
      return result.keys;
    },
    flush(): Key[] {
      const keys: Key[] = [];
      if (pending === "\x1b") keys.push("ESCAPE");
      pending = "";
      return keys;
    },
    hasPendingEscape(): boolean {
      return pending === "\x1b";
    },
  };
}

export function parseInputChunk(
  chunk: string | Buffer | Uint8Array,
): Key[] {
  const parser = createInputParser();
  const keys = parser.feed(chunk);
  keys.push(...parser.flush());
  return keys;
}

export const parseKeys: typeof parseInputChunk = parseInputChunk;
export const parseInput: typeof parseInputChunk = parseInputChunk;
