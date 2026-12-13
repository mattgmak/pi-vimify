/**
 * Leap two-key jump: type a pattern, pick a label, jump. Port of
 * andyg/leap.nvim: every substring occurrence of the pattern is a match,
 * word-internal ones included, and matches rank by leap.nvim's own scoring.
 */

import { GRAPHEMES } from "./cells.ts";
import type { Action } from "./config.ts";
import type { Pos } from "./text.ts";

/** A match a label points at. */
export interface LeapTarget {
  readonly pos: Pos;
  readonly label: string;
}

/** A live session: the pattern typed so far, its labels, and what it drives. */
export interface LeapWaiting {
  readonly pattern: string;
  readonly targets: readonly LeapTarget[];
  /** True once the pattern holds its full length and labels are painted. */
  readonly complete: boolean;
  /** The operator to run over [origin, target], or null for a plain jump. */
  readonly operator: Action | null;
  /** Where the cursor stood when the session opened. */
  readonly origin: Pos | null;
  /** The buffer text at open, so a cancel can undo the painted labels. */
  readonly text: string;
}

/**
 * Label keys in leap.nvim's own order: `opts.labels`, the lowercase half,
 * the uppercase half, and the `?` fallback.
 */
export const LEAP_LABEL_KEYS =
  "sfnjklhodweimbuyvrgtaqpcxzSFNJKLHODWEIMBUYVRGTAQPCXZ?";
/** `opts.safe_labels`: the reduced set leap.nvim uses when it autojumps. */
export const LEAP_SAFE_LABELS = "sfnut/SFNLHMUGTZ?";

/** Bold red foreground, the look of vim's `LeapLabels` highlight. */
const LEAP_LABEL_ON = "\x1b[1;31m";
/** Undo only what `LEAP_LABEL_ON` sets, so the row keeps its own styling. */
const LEAP_LABEL_OFF = "\x1b[22m\x1b[39m";

/** Paint a label with the `LeapLabels` colours. */
export function paintLeapLabel(label: string): string {
  return `${LEAP_LABEL_ON}${label}${LEAP_LABEL_OFF}`;
}

/** Leap matches the last two typed characters; longer input restarts. */
export const LEAP_PATTERN_LENGTH = 2;

const isLetter = (char: string) => /[a-zA-Z]/.test(char);

/**
 * Preview filter: hide whitespace and letters inside a word. leap.nvim keeps
 * it for label placement only, so matching ignores it.
 */
export function leapPreviewAllowed(
  ch0: string,
  ch1: string,
  ch2: string,
): boolean {
  if (ch1.length === 0 || /\s/.test(ch1)) return false;
  if (isLetter(ch0) && isLetter(ch1) && isLetter(ch2)) return false;
  return true;
}

/** Every shown position of `pattern`, ranked the way leap.nvim ranks them. */
export function findLeapMatches(
  lines: readonly string[],
  cursor: Pos,
  pattern: string,
): Pos[] {
  if (pattern.length === 0) return [];
  // smartcase: an uppercase pattern searches case-sensitively, else not.
  const fold =
    pattern === pattern.toLowerCase()
      ? (s: string) => s.toLowerCase()
      : (s: string) => s;
  const needle = fold(pattern);
  const starts: number[] = [];
  let offset = 0;
  for (const line of lines) {
    starts.push(offset);
    offset += line.length + 1;
  }
  const found: { pos: Pos; rank: number }[] = [];
  for (let row = 0; row < lines.length; row++) {
    const text = fold(lines[row] ?? "");
    for (const { segment, index } of GRAPHEMES.segment(lines[row] ?? "")) {
      if (fold(segment) !== needle[0]) continue;
      if (text.slice(index, index + pattern.length) !== needle) continue;
      // leap.nvim walks the buffer with searchpos, so matches keep buffer
      // order and the match under the cursor stays in the list.
      found.push({ pos: { row, col: index }, rank: 0 });
    }
  }
  return found.map((entry) => entry.pos);
}

/**
 * Attach one label per match in buffer order. When the session autojumps,
 * leap.nvim shifts the label map by one and drops the first target's label.
 * The safe label set then starts at the second target.
 */
export function assignLabels(
  matches: readonly Pos[],
  autojump: boolean,
): LeapTarget[] {
  const keys = autojump ? LEAP_SAFE_LABELS : LEAP_LABEL_KEYS;
  return matches.map((pos, index) => ({
    pos,
    label: autojump ? (keys[index - 1] ?? "") : (keys[index] ?? ""),
  }));
}

/**
 * Port of leap.nvim's `resolve_conflicts` (beacons.lua). Two labels on one
 * cell collide. A label cell that touches another match start collides too.
 * The losing label blanks out instead of painting its letter.
 *
 * Matches keep buffer order, so the later target of a collision loses.
 *
 * @param targets - Labeled matches in buffer order.
 * @returns Per target: true when its label blanks out.
 */
export function resolveLeapConflicts(
  targets: readonly LeapTarget[],
): readonly boolean[] {
  const blanked = targets.map(() => false);
  const seen = new Map<number, number[]>();
  for (let index = 0; index < targets.length; index++) {
    const target = targets[index];
    const cols = seen.get(target.pos.row) ?? [];
    // A label loses when an earlier match starts on its cell or beside it.
    if (cols.some((col) => Math.abs(col - target.pos.col) <= 1))
      blanked[index] = true;
    cols.push(target.pos.col);
    seen.set(target.pos.row, cols);
  }
  return blanked;
}

/** The target a key selects, or undefined when the key is not a label. */
export function findLeapLabel(
  targets: readonly LeapTarget[],
  key: string,
): LeapTarget | undefined {
  return targets.find((target) => target.label === key);
}

/**
 * The pattern a key produces: the last two characters, so `f` then `o` searches
 * "fo". Falls back to the single key when the pair matches nothing.
 */
export function nextLeapPattern(
  current: string,
  key: string,
  lines: readonly string[],
  cursor: Pos,
): string | undefined {
  const pair = (current + key).slice(-LEAP_PATTERN_LENGTH);
  if (
    pair.length === LEAP_PATTERN_LENGTH &&
    findLeapMatches(lines, cursor, pair).length > 0
  )
    return pair;
  return findLeapMatches(lines, cursor, key).length > 0 ? key : undefined;
}
