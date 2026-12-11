/**
 * Surround: add, delete and change the pair around a motion or a selection.
 *
 * The functions here answer with the next `State`. The caller writes it. The
 * unnamed register stays untouched, as vim-surround leaves it.
 */

import { rangeText } from "./selection.ts";
import type { OperatorRange, State } from "./state.ts";
import type { ObjectKind, ObjectSide } from "./text.ts";
import { textObject } from "./text.ts";

/** The pairs a surround action can add, by the character that names them.
 * Opening brackets keep an inner space, as mini.surround 0.18 does. */
const PAIRS: Record<string, readonly [string, string]> = {
  "(": ["( ", " )"],
  ")": ["(", ")"],
  b: ["(", ")"],
  "[": ["[ ", " ]"],
  "]": ["[", "]"],
  r: ["[", "]"],
  "{": ["{ ", " }"],
  "}": ["{", "}"],
  B: ["{", "}"],
  "<": ["< ", " >"],
  ">": ["<", ">"],
  a: ["<", ">"],
  '"': ['"', '"'],
  "'": ["'", "'"],
  "`": ["`", "`"],
  " ": [" ", " "],
};

/** The object each target character names, and whether it keeps its delimiters. */
const TARGETS: Record<string, readonly [ObjectSide, ObjectKind]> = {
  "(": ["outer", "paren"],
  ")": ["outer", "paren"],
  b: ["outer", "paren"],
  "[": ["outer", "square"],
  "]": ["outer", "square"],
  r: ["outer", "square"],
  "{": ["outer", "brace"],
  "}": ["outer", "brace"],
  B: ["outer", "brace"],
  "<": ["outer", "angle"],
  ">": ["outer", "angle"],
  a: ["outer", "angle"],
  '"': ["outer", "doubleQuote"],
  "'": ["outer", "singleQuote"],
  "`": ["outer", "backtick"],
  t: ["outer", "tag"],
  T: ["outer", "tag"],
  s: ["outer", "sentence"],
  p: ["outer", "paragraph"],
  w: ["outer", "word"],
  W: ["outer", "bigWord"],
};

/** Objects with no delimiters to take out: a delete removes the whole one. */
const WHOLE: ReadonlySet<ObjectKind> = new Set<ObjectKind>([
  "word",
  "bigWord",
  "sentence",
  "paragraph",
]);

/** The pair a character adds, or null when it names none. */
export function pairFor(char: string): readonly [string, string] | null {
  const pair = PAIRS[char];
  if (pair !== undefined) return pair;
  if (/^[A-Za-z]$/.test(char)) return null;
  return [char, char];
}

/** Wrap the range's text in the pair the character names. */
export function surroundAdd(
  state: State,
  range: OperatorRange,
  char: string,
): State | null {
  const pair = pairFor(char);
  if (pair === null) return null;
  const inner = rangeText(state.lines, state.breaks, range.start, range.end);
  const text = range.linewise
    ? `${pair[0]}\n${inner}\n${pair[1]}`
    : `${pair[0]}${inner}${pair[1]}`;
  return replaceRange(state, range.start, range.end, text, range.start);
}

/** Take the pair around the cursor's target out, keeping what it held. */
export function surroundDelete(state: State, target: string): State | null {
  const spec = TARGETS[target];
  if (spec === undefined) return null;
  const [side, kind] = spec;
  const outer = textObject(state.lines, state.breaks, state.cursor, side, kind);
  if (outer === null) return null;
  if (WHOLE.has(kind)) {
    return replaceRange(state, outer.start, outer.end, "", outer.start);
  }
  const inner = textObject(
    state.lines,
    state.breaks,
    state.cursor,
    "inner",
    kind,
  );
  if (inner === null) return null;
  const text = rangeText(state.lines, state.breaks, inner.start, inner.end);
  return replaceRange(state, outer.start, outer.end, text, outer.start);
}

/** Change the pair around the cursor's target into the pair the character names. */
export function surroundChange(
  state: State,
  target: string,
  char: string,
): State | null {
  const spec = TARGETS[target];
  if (spec === undefined) return null;
  const pair = pairFor(char);
  if (pair === null) return null;
  const [side, kind] = spec;
  const outer = textObject(state.lines, state.breaks, state.cursor, side, kind);
  if (outer === null) return null;
  const inner = textObject(
    state.lines,
    state.breaks,
    state.cursor,
    WHOLE.has(kind) ? "outer" : "inner",
    kind,
  );
  if (inner === null) return null;
  const held = rangeText(state.lines, state.breaks, inner.start, inner.end);
  const text = `${pair[0]}${held}${pair[1]}`;
  return replaceRange(state, outer.start, outer.end, text, outer.start);
}

/** Replace the inclusive range with `text`, which may hold newlines. */
function replaceRange(
  state: State,
  start: { row: number; col: number },
  end: { row: number; col: number },
  text: string,
  cursor: { row: number; col: number },
): State {
  const prefix = (state.lines[start.row] ?? "").slice(0, start.col);
  const suffix = (state.lines[end.row] ?? "").slice(end.col + 1);
  const rows = text.split("\n");
  const body =
    rows.length === 1
      ? [prefix + rows[0] + suffix]
      : [
          prefix + rows[0],
          ...rows.slice(1, -1),
          rows[rows.length - 1] + suffix,
        ];
  return {
    ...state,
    lines: [
      ...state.lines.slice(0, start.row),
      ...body,
      ...state.lines.slice(end.row + 1),
    ],
    cursor,
    wantCol: null,
  };
}
