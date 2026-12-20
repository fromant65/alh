export type LineStyle = "none" | "selected" | "bold" | "error";

export interface RenderLine {
  text: string;
  style?: LineStyle | undefined;
}

export interface FrameOptions {
  header: string;
  body: readonly RenderLine[];
  status?: string | undefined;
  statusError?: boolean | undefined;
  footer: string;
  columns?: number | undefined;
  rows?: number | undefined;
}

export const ANSI_CLEAR = "\x1b[2J\x1b[H";
export const ANSI_RESET = "\x1b[0m";
export const ANSI_BOLD = "\x1b[1m";
export const ANSI_REVERSE = "\x1b[7m";
export const ANSI_RED = "\x1b[31m";

export function stripAnsi(text: string): string {
  return text.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, "");
}

export function sanitizeText(text: string): string {
  // Strip C0 controls (preserving newlines handled by layout), ESC, DEL, and C1.
  return text.replace(/[\x00-\x09\x0b-\x1f\x7f-\x9f]/g, "");
}

function normalizeColumns(columns: number | undefined): number {
  if (typeof columns !== "number" || !Number.isFinite(columns) || columns < 1) {
    return 80;
  }
  return Math.floor(columns);
}

function normalizeRows(rows: number | undefined): number {
  if (typeof rows !== "number" || !Number.isFinite(rows) || rows < 1) {
    return 24;
  }
  return Math.floor(rows);
}

const ZERO_WIDTH_PATTERN = /[\p{Mark}\p{Format}]/u;

function isWideCodePoint(codePoint: number): boolean {
  return (
    (codePoint >= 0x1100 && codePoint <= 0x115f) ||
    codePoint === 0x2329 ||
    codePoint === 0x232a ||
    (codePoint >= 0x2e80 && codePoint <= 0x303e) ||
    (codePoint >= 0x3040 && codePoint <= 0xa4cf) ||
    (codePoint >= 0xa960 && codePoint <= 0xa97f) ||
    (codePoint >= 0xac00 && codePoint <= 0xd7a3) ||
    (codePoint >= 0xf900 && codePoint <= 0xfaff) ||
    (codePoint >= 0xfe10 && codePoint <= 0xfe19) ||
    (codePoint >= 0xfe30 && codePoint <= 0xfe6f) ||
    (codePoint >= 0xff00 && codePoint <= 0xff60) ||
    (codePoint >= 0xffe0 && codePoint <= 0xffe6) ||
    (codePoint >= 0x1b000 && codePoint <= 0x1b2ff) ||
    (codePoint >= 0x1f000 && codePoint <= 0x1f02f) ||
    (codePoint >= 0x1f0a0 && codePoint <= 0x1faff) ||
    (codePoint >= 0x20000 && codePoint <= 0x3fffd)
  );
}

export function charCellWidth(char: string): number {
  const codePoint = char.codePointAt(0);
  if (codePoint === undefined) return 0;
  if (
    codePoint === 0 ||
    codePoint < 0x20 ||
    (codePoint >= 0x7f && codePoint <= 0x9f)
  ) {
    return 0;
  }
  if (ZERO_WIDTH_PATTERN.test(char)) return 0;
  if (isWideCodePoint(codePoint)) return 2;
  return 1;
}

export function textWidth(text: string): number {
  let width = 0;
  for (const char of sanitizeText(text)) {
    width += charCellWidth(char);
  }
  return width;
}

interface CellCluster {
  text: string;
  width: number;
}

function toCellClusters(text: string): CellCluster[] {
  const clusters: CellCluster[] = [];
  for (const char of text) {
    const width = charCellWidth(char);
    if (width === 0 && clusters.length > 0) {
      clusters[clusters.length - 1]!.text += char;
    } else {
      clusters.push({ text: char, width });
    }
  }
  return clusters;
}

function clustersWidth(clusters: readonly CellCluster[]): number {
  let width = 0;
  for (const cluster of clusters) width += cluster.width;
  return width;
}

function takeWidthPrefix(
  clusters: readonly CellCluster[],
  width: number,
): { chunk: string; rest: CellCluster[]; progressed: boolean } {
  const taken: string[] = [];
  let used = 0;
  let index = 0;
  while (index < clusters.length) {
    const cluster = clusters[index]!;
    if (cluster.width > width) {
      if (taken.length > 0) break;
      // A single glyph wider than the whole line cannot fit; drop it.
      index += 1;
      continue;
    }
    if (used + cluster.width > width) break;
    used += cluster.width;
    taken.push(cluster.text);
    index += 1;
  }
  return {
    chunk: taken.join(""),
    rest: clusters.slice(index),
    progressed: index > 0,
  };
}

function splitLongWord(
  word: string,
  width: number,
  result: string[],
): string {
  let clusters = toCellClusters(word);
  while (clustersWidth(clusters) > width) {
    const { chunk, rest, progressed } = takeWidthPrefix(clusters, width);
    if (!progressed) {
      clusters = clusters.slice(1);
      continue;
    }
    if (chunk.length > 0) result.push(chunk);
    clusters = rest;
  }
  return clusters.map((cluster) => cluster.text).join("");
}

export function truncateToWidth(text: string, columns: number): string {
  const width = normalizeColumns(columns);
  const safe = sanitizeText(text);
  if (textWidth(safe) <= width) return safe;
  let used = 0;
  let result = "";
  for (const char of safe) {
    const cell = charCellWidth(char);
    if (used + cell > width) break;
    result += char;
    used += cell;
  }
  return result;
}

export function wrapToWidth(text: string, columns: number): string[] {
  const width = normalizeColumns(columns);
  const safe = sanitizeText(text);
  const result: string[] = [];
  for (const paragraph of safe.split("\n")) {
    if (paragraph.length === 0) {
      result.push("");
      continue;
    }
    const words = paragraph.trim().split(/\s+/).filter((word) => word.length > 0);
    if (words.length === 0) {
      result.push("");
      continue;
    }
    let current = "";
    for (const word of words) {
      if (current.length === 0) {
        current = splitLongWord(word, width, result);
        continue;
      }
      if (textWidth(current) + 1 + textWidth(word) <= width) {
        current += ` ${word}`;
        continue;
      }
      result.push(current);
      current = splitLongWord(word, width, result);
    }
    result.push(current);
  }
  return result.length > 0 ? result : [""];
}

export function statusLinesFor(
  status: string | undefined,
  columns: number,
  rows: number,
): string[] {
  if (status === undefined) return [];
  const safeStatus = sanitizeText(status);
  if (safeStatus.trim().length === 0) return [];
  const safeCols = normalizeColumns(columns);
  const safeRows = normalizeRows(rows);
  if (safeRows <= 1) return [];
  const wrapped = wrapToWidth(safeStatus, safeCols);
  if (safeRows === 2) return [wrapped[0] ?? ""];
  const maxLines =
    safeRows === 3 ? 1 : Math.min(6, Math.max(1, safeRows - 3));
  return wrapped.slice(0, maxLines);
}

export function bodyRowsFor(
  columns: number,
  rows: number,
  status?: string,
): number {
  const safeCols = normalizeColumns(columns);
  const safeRows = normalizeRows(rows);
  if (safeRows <= 2) return 0;
  const statusCount = statusLinesFor(status, safeCols, safeRows).length;
  return Math.max(0, safeRows - 2 - statusCount);
}

function styleLine(text: string, columns: number, style: LineStyle): string {
  const singleLine = sanitizeText(text).replace(/\n/g, " ");
  const clipped = truncateToWidth(singleLine, columns);
  if (style === "selected") return `${ANSI_REVERSE}${clipped}${ANSI_RESET}`;
  if (style === "bold") return `${ANSI_BOLD}${clipped}${ANSI_RESET}`;
  if (style === "error") return `${ANSI_RED}${clipped}${ANSI_RESET}`;
  return clipped;
}

export function renderFrame(options: FrameOptions): string {
  const columns = normalizeColumns(options.columns);
  const rows = normalizeRows(options.rows);
  const statusLines = statusLinesFor(options.status, columns, rows);
  const statusStyle: LineStyle = options.statusError === true ? "error" : "none";

  if (rows === 1) {
    return styleLine(options.footer, columns, "none");
  }

  if (rows === 2) {
    const lines: string[] = [];
    if (statusLines.length > 0) {
      lines.push(styleLine(statusLines[0]!, columns, statusStyle));
    } else {
      lines.push(styleLine(options.header, columns, "bold"));
    }
    lines.push(styleLine(options.footer, columns, "none"));
    return lines.join("\n");
  }

  const bodyAvailable = bodyRowsFor(columns, rows, options.status);
  const lines: string[] = [styleLine(options.header, columns, "bold")];

  for (let index = 0; index < bodyAvailable; index += 1) {
    const line = options.body[index];
    if (line === undefined) {
      lines.push("");
    } else {
      lines.push(styleLine(line.text, columns, line.style ?? "none"));
    }
  }

  for (const statusLine of statusLines) {
    lines.push(styleLine(statusLine, columns, statusStyle));
  }
  lines.push(styleLine(options.footer, columns, "none"));
  return lines.join("\n");
}
