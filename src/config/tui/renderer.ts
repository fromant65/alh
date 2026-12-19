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

export function truncateToWidth(text: string, columns: number): string {
  const width = normalizeColumns(columns);
  const chars = Array.from(text);
  if (chars.length <= width) return text;
  return chars.slice(0, width).join("");
}

function charLength(text: string): number {
  return Array.from(text).length;
}

export function wrapToWidth(text: string, columns: number): string[] {
  const width = normalizeColumns(columns);
  const result: string[] = [];
  for (const paragraph of text.split("\n")) {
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
        let chars = Array.from(word);
        while (chars.length > width) {
          result.push(chars.slice(0, width).join(""));
          chars = chars.slice(width);
        }
        current = chars.join("");
        continue;
      }
      if (charLength(current) + 1 + charLength(word) <= width) {
        current += ` ${word}`;
        continue;
      }
      result.push(current);
      current = "";
      let chars = Array.from(word);
      while (chars.length > width) {
        result.push(chars.slice(0, width).join(""));
        chars = chars.slice(width);
      }
      current = chars.join("");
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
  if (status === undefined || status.trim().length === 0) return [];
  const safeCols = normalizeColumns(columns);
  const safeRows = normalizeRows(rows);
  if (safeRows <= 1) return [];
  const wrapped = wrapToWidth(status, safeCols);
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
  const clipped = truncateToWidth(text, columns);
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
