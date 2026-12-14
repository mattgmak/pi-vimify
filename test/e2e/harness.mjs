/**
 * The PTY harness: run pi in a detached tmux session, send keys, read results.
 *
 * Each session uses its own tmux server socket and a fixed window size. Each
 * one also uses a throwaway agent dir and makes no model call, so two runs see
 * the same pane.
 */

import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

/** Socket, size and paths shared by every session, fixed for determinism. */
const SOCKET = "pi-vimify-e2e";
const WIDTH = 100;
const HEIGHT = 24;
const ROOT = fileURLToPath(new URL("../..", import.meta.url));
const EDITOR_FACTORY = join(ROOT, "test/e2e/editor-factory.ts");
const VIMIFY = join(ROOT, "src/index.ts");
const FAKE_EDITOR = join(ROOT, "test/e2e/fake-editor.sh");

/** Sessions to close when the run ends. */
const live = new Set();

/** Run tmux on the suite's own server socket. */
export function tmux(args) {
  return execFileSync("tmux", ["-L", SOCKET, ...args], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
}

/** Kill every session the harness started; safe to call twice. */
export function stopAll() {
  for (const name of [...live]) {
    try {
      tmux(["kill-session", "-t", name]);
    } catch {
      // The session already went away, which is what the call asked for.
    }
    live.delete(name);
  }
}

/**
 * Start one pi session and wait until its prompt bar draws.
 *
 * @param name - tmux session name, unique per run.
 * @param options - `opts` for the vimify settings, plus extra env. `stub:
 *   false` loads vimify alone, so the run shows a plain install.
 */
export function launch(name, options = {}) {
  const dir = mkdtempSync(join(tmpdir(), `pi-vimify-e2e-${name}-`));
  try {
    tmux(["kill-session", "-t", name]);
  } catch {
    // No stale session of that name.
  }
  writeFileSync(
    join(dir, "settings.json"),
    JSON.stringify({ vimify: { opts: options.opts ?? {} } }),
  );
  const env = {
    PI_CODING_AGENT_DIR: dir,
    TERM: "xterm-256color",
    COLUMNS: String(WIDTH),
    LINES: String(HEIGHT),
    VISUAL: FAKE_EDITOR,
    VIMIFY_E2E_STATE: join(dir, "state.json"),
    ...(process.env.VLINE_DEBUG ? { VLINE_DEBUG: "1" } : {}),
    ...options.env,
  };
  const exports = Object.entries(env)
    .map(([key, value]) => `${key}='${value}'`)
    .join(" ");
  const extensions =
    options.stub === false
      ? [`-e '${VIMIFY}'`]
      : [`-e '${EDITOR_FACTORY}'`, `-e '${VIMIFY}'`];
  const command = [
    `env ${exports}`,
    "pi",
    ...extensions,
    "--no-session",
    "--no-mcp",
    "--no-skills",
    "--no-themes",
    "--no-context-files",
  ].join(" ");
  tmux([
    "new-session",
    "-d",
    "-s",
    name,
    "-x",
    String(WIDTH),
    "-y",
    String(HEIGHT),
    command,
  ]);
  live.add(name);
  tmux(["pipe-pane", "-t", name, `cat >> '${join(dir, "raw.log")}'`]);
  const session = makeSession(name, dir);
  session.waitUntil(() => barMarker(session.capture()) === "I");
  return session;
}

/** Build the handle for a running session. */
function makeSession(name, dir) {
  const statePath = join(dir, "state.json");
  const capture = () => tmux(["capture-pane", "-p", "-t", name]);
  const state = () => {
    if (!existsSync(statePath)) return undefined;
    try {
      return JSON.parse(readFileSync(statePath, "utf8"));
    } catch {
      // The editor writes the file while we read it, so a partial read is
      // simply not a state yet.
      return undefined;
    }
  };
  /** The prompt text: from the stub's state file, else from the rendered bar. */
  const textNow = () => state()?.text ?? barText(capture());
  const waitUntil = (check, label, timeoutMs = 8000) => {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const value = check();
      if (value) return value;
      if (Date.now() > deadline) {
        throw new Error(
          `timeout waiting for ${label}\n--- pane ---\n${capture()}`,
        );
      }
      sleep(30);
    }
  };
  return {
    name,
    /** Send key names, in order, as tmux spells them. */
    send(...keys) {
      tmux(["send-keys", "-t", name, ...keys]);
    },
    /** Send literal text, so vim keys reach the prompt as characters. */
    type(text) {
      tmux(["send-keys", "-t", name, "-l", text]);
    },
    capture,
    /** False once pi exits and tmux drops the pane. */
    alive() {
      try {
        capture();
        return true;
      } catch {
        return false;
      }
    },
    state,
    /** Wait for a condition, and name it in errors with `label`. */
    waitUntil,
    /** Wait until the bar draws the given mode marker, such as `N`. */
    waitForMarker(marker, timeoutMs = 8000) {
      return waitUntil(
        () => barMarker(capture()) === marker,
        `marker ${marker}`,
        timeoutMs,
      );
    },
    /**
     * Leave any mode for NORMAL, sending Escape until the bar agrees.
     *
     * Pi can spend the first Escape on a startup notice, so one key is not
     * enough: keep sending it until the marker reads `N`.
     */
    waitForNormal(timeoutMs = 8000) {
      const deadline = Date.now() + timeoutMs;
      for (;;) {
        if (barMarker(capture()) === "N") return true;
        if (Date.now() > deadline) {
          throw new Error(
            `timeout waiting for marker N\n--- pane ---\n${capture()}`,
          );
        }
        tmux(["send-keys", "-t", name, "Escape"]);
        sleep(120);
      }
    },
    /** Wait until the prompt text matches `pattern`. */
    waitForText(pattern, timeoutMs = 8000) {
      const check = () => {
        const now = textNow();
        return pattern instanceof RegExp ? pattern.test(now) : now === pattern;
      };
      return waitUntil(check, `text ${String(pattern)}`, timeoutMs);
    },
    /** Wait until the caret reaches `{ line, col }`. */
    waitForCursor(cursor, timeoutMs = 8000) {
      return waitUntil(
        () => {
          const now = state()?.cursor;
          return now?.line === cursor.line && now?.col === cursor.col;
        },
        `cursor ${cursor.line}:${cursor.col}`,
        timeoutMs,
      );
    },
    /** Raw bytes tmux read from the pane, for escape-sequence checks. */
    raw() {
      const path = join(dir, "raw.log");
      return existsSync(path) ? readFileSync(path, "utf8") : "";
    },
    /** Stop the session, leaving the server for the runner's trap. */
    kill() {
      try {
        tmux(["kill-session", "-t", name]);
      } catch {
        // Already gone.
      }
      live.delete(name);
    },
  };
}

/** Block for `ms` without spawning a process. */
function sleep(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/**
 * The mode word painted on a bar border line, `""` for a plain one, and null
 * for a line that is no border.
 */
function borderLabel(line) {
  if (/^─{10,}$/.test(line)) return "";
  return (
    line.match(/^─{6,} ?([A-Z][A-Z-]{1,7})$/)?.[1] ??
    line.match(/^([A-Z][A-Z-]{1,7})─{6,}$/)?.[1] ??
    null
  );
}

/** The bar's two border lines, or null when no bar draws. */
function barEdges(pane) {
  const lines = pane.split("\n").map((line) => line.replace(/\s+$/, ""));
  const bottom = lines.reduce(
    (found, line, i) => (borderLabel(line) !== null ? i : found),
    -1,
  );
  if (bottom < 1) return null;
  for (let i = bottom - 1; i >= 0; i--) {
    if (borderLabel(lines[i]) !== null) return { lines, top: i, bottom };
  }
  return null;
}

/**
 * The prompt bar's text lines, marker included, or an empty list when no bar
 * draws: the reader overlay and a quit both take it away.
 */
export function barLines(pane) {
  const edges = barEdges(pane);
  return edges === null ? [] : edges.lines.slice(edges.top + 1, edges.bottom);
}

/** The mode marker the bar draws, as `I`, `N`, `V`, `R`, `/`, `:` or `>`, or "". */
export function barMarker(pane) {
  return barLines(pane)[0]?.match(/^\s*([A-Za-z/:>])/)?.[1] ?? "";
}

/** The mode word painted on the bar's lower border, or "" when it draws none. */
export function barWord(pane) {
  const edges = barEdges(pane);
  if (edges === null) return "";
  return borderLabel(edges.lines[edges.bottom] ?? "") ?? "";
}

/** The marker prefix a bar paints in front of its first text row. */
const MARKER_PREFIX = /^\s*[A-Za-z/:>]\s*/;

/**
 * The prompt text as the bar renders it, marker stripped, or "" when no bar
 * draws. Soft-wrapped rows join with newlines.
 */
export function barText(pane) {
  const edges = barEdges(pane);
  if (edges === null) return "";
  const rows = edges.lines.slice(edges.top + 1, edges.bottom);
  // Only a painted marker may be cut from the first row, never the text's own
  // first letter, so a bar with no marker keeps its text whole.
  const painted =
    borderLabel(edges.lines[edges.top] ?? "") !== "" ||
    borderLabel(edges.lines[edges.bottom] ?? "") !== "";
  return rows
    .map((row, i) =>
      i === 0 && painted ? row.replace(MARKER_PREFIX, "") : row,
    )
    .join("\n");
}

/**
 * The cursor shape the terminal was last asked for: `bar`, `block` or "".
 *
 * Pi writes a DECSCUSR sequence on every render, so the later of the two in
 * the raw log names the mode now on screen.
 */
export function lastCursorShape(raw) {
  const block = raw.lastIndexOf("\x1b[2 q");
  const bar = raw.lastIndexOf("\x1b[6 q");
  if (block < 0 && bar < 0) return "";
  return bar > block ? "bar" : "block";
}

/** Kill the suite's tmux server, whatever sessions it holds. */
export function killServer() {
  spawnSync("tmux", ["-L", SOCKET, "kill-server"], { stdio: "ignore" });
}
