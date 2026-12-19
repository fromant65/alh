import { createConfigTui } from "./app";
import { parseInputChunk } from "./input";

export interface TuiInputStream {
  isTTY?: boolean | undefined;
  setRawMode?(mode: boolean): unknown;
  resume?(): unknown;
  pause?(): unknown;
  on?(event: string, listener: (...args: any[]) => void): unknown;
  removeListener?(event: string, listener: (...args: any[]) => void): unknown;
  off?(event: string, listener: (...args: any[]) => void): unknown;
}

export interface TuiOutputStream {
  isTTY?: boolean | undefined;
  columns?: number | undefined;
  rows?: number | undefined;
  write(chunk: string): unknown;
  on?(event: string, listener: (...args: any[]) => void): unknown;
  removeListener?(event: string, listener: (...args: any[]) => void): unknown;
  off?(event: string, listener: (...args: any[]) => void): unknown;
}

export interface RunConfigTuiOptions {
  coreDir: string;
  input?: TuiInputStream | undefined;
  output?: TuiOutputStream | undefined;
}

const ENTER_ALT_SCREEN = "\x1b[?1049h";
const LEAVE_ALT_SCREEN = "\x1b[?1049l";
const HIDE_CURSOR = "\x1b[?25l";
const SHOW_CURSOR = "\x1b[?25h";
const RESET_STYLE = "\x1b[0m";

function detachListener(
  emitter: Pick<TuiInputStream, "removeListener" | "off">,
  event: string,
  listener: (...args: any[]) => void,
): void {
  if (typeof emitter.removeListener === "function") {
    emitter.removeListener(event, listener);
  } else if (typeof emitter.off === "function") {
    emitter.off(event, listener);
  }
}

export async function runConfigTui(
  options: RunConfigTuiOptions,
): Promise<void> {
  const input = options.input ?? process.stdin;
  const output = options.output ?? process.stdout;
  if (!input.isTTY || !output.isTTY) {
    throw new Error("config tui requires an interactive terminal (TTY)");
  }

  const app = createConfigTui({ coreDir: options.coreDir });
  const getColumns = (): number => {
    const columns = output.columns;
    return typeof columns === "number" && Number.isFinite(columns) && columns >= 1
      ? Math.floor(columns)
      : 80;
  };
  const getRows = (): number => {
    const rows = output.rows;
    return typeof rows === "number" && Number.isFinite(rows) && rows >= 1
      ? Math.floor(rows)
      : 24;
  };

  let dataListener: ((chunk: Buffer | string) => void) | undefined;
  let resizeListener: (() => void) | undefined;
  let finished = false;
  let resolveExit!: () => void;
  let rejectExit!: (error: unknown) => void;
  const exitPromise = new Promise<void>((resolve, reject) => {
    resolveExit = resolve;
    rejectExit = reject;
  });

  const writeFrame = (): void => {
    output.write(app.render({ columns: getColumns(), rows: getRows() }));
  };
  const finish = (): void => {
    if (finished) return;
    finished = true;
    resolveExit();
  };
  const fail = (error: unknown): void => {
    if (finished) return;
    finished = true;
    rejectExit(error);
  };

  try {
    if (typeof input.setRawMode === "function") {
      input.setRawMode(true);
    }
    output.write(`${ENTER_ALT_SCREEN}${HIDE_CURSOR}`);
    writeFrame();

    dataListener = (chunk: Buffer | string) => {
      if (finished) return;
      try {
        for (const key of parseInputChunk(chunk)) {
          app.handleKey(key);
          if (app.shouldExit()) {
            finish();
            return;
          }
          writeFrame();
        }
      } catch (error) {
        fail(error);
      }
    };
    resizeListener = () => {
      if (finished) return;
      try {
        writeFrame();
      } catch (error) {
        fail(error);
      }
    };

    if (typeof input.on !== "function") {
      throw new Error("config tui input stream does not support data events");
    }
    input.on("data", dataListener);
    if (typeof output.on === "function") {
      output.on("resize", resizeListener);
    }
    if (typeof input.resume === "function") {
      input.resume();
    }

    await exitPromise;
  } finally {
    try {
      if (dataListener !== undefined) {
        detachListener(input, "data", dataListener);
      }
    } catch {
      // Continue restoring the terminal even if listener removal fails.
    }
    try {
      if (resizeListener !== undefined) {
        detachListener(output, "resize", resizeListener);
      }
    } catch {
      // Continue restoring the terminal.
    }
    try {
      if (typeof input.setRawMode === "function") {
        input.setRawMode(false);
      }
    } catch {
      // Terminal cleanup must continue even if raw mode restoration fails.
    }
    try {
      if (typeof input.pause === "function") {
        input.pause();
      }
    } catch {
      // Stream cleanup must continue.
    }
    try {
      output.write(`${RESET_STYLE}${SHOW_CURSOR}${LEAVE_ALT_SCREEN}`);
    } catch {
      // Nothing else can restore the terminal if output is already closed.
    }
  }
}
