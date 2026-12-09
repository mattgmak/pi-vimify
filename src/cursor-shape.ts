/**
 * Cursor shape control: the DECSCUSR sequence each mode asks the terminal for.
 *
 * The prompt writes the sequence through the TUI so the hardware cursor shows
 * a bar while INSERT or REPLACE types and a block otherwise.
 */

import type { Mode } from "./state.ts";

/** Block cursor, for NORMAL, Visual and search. */
export const BLOCK_CURSOR_SHAPE = "\x1b[2 q";
/** Bar cursor, for INSERT and REPLACE. */
export const BAR_CURSOR_SHAPE = "\x1b[6 q";
/** Return the cursor to the terminal's own default. */
export const RESET_CURSOR_SHAPE = "\x1b[0 q";

/** The sequence a mode asks for, for every mode. */
const CURSOR_SHAPES: Record<Mode, string> = {
  normal: BLOCK_CURSOR_SHAPE,
  insert: BAR_CURSOR_SHAPE,
  replace: BAR_CURSOR_SHAPE,
  search: BLOCK_CURSOR_SHAPE,
  visual: BLOCK_CURSOR_SHAPE,
  "visual-line": BLOCK_CURSOR_SHAPE,
  "visual-block": BLOCK_CURSOR_SHAPE,
};

/** The sequence a mode asks for. */
export function cursorShapeFor(mode: Mode): string {
  return CURSOR_SHAPES[mode];
}

/**
 * Write a sequence through the TUI's terminal, when it exposes a writer.
 */
export function writeCursorShape(tui: unknown, sequence: string): boolean {
  const terminal = (tui as { terminal?: { write?: unknown } })?.terminal;
  const write = terminal?.write;
  if (typeof write !== "function") return false;
  (write as (data: string) => void).call(terminal, sequence);
  return true;
}
