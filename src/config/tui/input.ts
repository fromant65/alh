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

function interruptSequence(
  text: string,
  start: number,
  terminator: string,
): number {
  const index = text.indexOf(terminator, start);
  return index === -1 ? text.length : index + terminator.length;
}

function consumeOsc(text: string, start: number): number {
  let index = start + 2;
  while (index < text.length) {
    const code = text.charCodeAt(index);
    if (code === 0x07) return index + 1;
    if (code === 0x1b && text[index + 1] === "\\") return index + 2;
    index += 1;
  }
  return text.length;
}

function consumeCsi(
  text: string,
  start: number,
): { next: number; key: Key | null } {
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
      return { next: index + 1, key };
    }
    if (code < 0x20 || code > 0x3f) {
      return { next: index, key: null };
    }
    index += 1;
  }
  return { next: text.length, key: null };
}

function consumeSso(
  text: string,
  start: number,
): { next: number; key: Key | null } {
  if (start + 2 >= text.length) return { next: text.length, key: null };
  const finalChar = text[start + 2]!;
  let key: Key | null = null;
  if (finalChar === "A") key = "UP";
  else if (finalChar === "B") key = "DOWN";
  else if (finalChar === "C") key = "RIGHT";
  else if (finalChar === "D") key = "LEFT";
  else if (finalChar === "H") key = "HOME";
  else if (finalChar === "F") key = "END";
  return { next: start + 3, key };
}

export function parseInputChunk(
  chunk: string | Buffer | Uint8Array,
): Key[] {
  const text =
    typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8");
  const keys: Key[] = [];
  let index = 0;

  while (index < text.length) {
    const code = text.charCodeAt(index);

    if (code === 0x1b) {
      const next = text[index + 1];
      if (next === "[") {
        const parsed = consumeCsi(text, index);
        if (parsed.key !== null) keys.push(parsed.key);
        index = parsed.next;
        continue;
      }
      if (next === "O") {
        const parsed = consumeSso(text, index);
        if (parsed.key !== null) keys.push(parsed.key);
        index = parsed.next;
        continue;
      }
      if (next === "]") {
        index = consumeOsc(text, index);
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

  return keys;
}

export const parseKeys: typeof parseInputChunk = parseInputChunk;
export const parseInput: typeof parseInputChunk = parseInputChunk;
