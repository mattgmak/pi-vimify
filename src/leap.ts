/**
 * Leap two-key jump: type a pattern, pick a label, jump. Port of
 * andyg/leap.nvim, with the preview filter that hides whitespace and
 * word-internal letters, so labels land on word starts and punctuation only.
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
  /** The operator to run over [origin, target], or null for a plain jump. */
  readonly operator: Action | null;
  /** Where the cursor stood when the session opened. */
  readonly origin: Pos | null;
}

/** Label keys in the order hop and Leap order them (English letter frequency). */
export const LEAP_LABEL_KEYS = "sdnuxtvgclbrmwyqzhojkpfi";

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
 * Preview filter: hide whitespace and letters inside a word, so labels land on
 * word starts and punctuation only.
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

/** Every shown position of `pattern`, nearest forward match first, then backward. */
export function findLeapMatches(
  lines: readonly string[],
  cursor: Pos,
  pattern: string,
): Pos[] {
  if (pattern.length === 0) return [];
  const starts: number[] = [];
  let offset = 0;
  for (const line of lines) {
    starts.push(offset);
    offset += line.length + 1;
  }
  const cursorAbs =
    cursor.row < starts.length
      ? (starts[cursor.row] ?? 0) + cursor.col
      : Number.POSITIVE_INFINITY;
  const found: { pos: Pos; dist: number; forward: boolean }[] = [];
  for (let row = 0; row < lines.length; row++) {
    const text = lines[row] ?? "";
    for (const { segment, index } of GRAPHEMES.segment(text)) {
      if (segment !== pattern[0]) continue;
      const at = text.slice(index, index + pattern.length);
      if (at !== pattern) continue;
      const abs = (starts[row] ?? 0) + index;
      if (abs === cursorAbs) continue;
      const forward = abs > cursorAbs;
      const prev = index > 0 ? text[index - 1] : "";
      const afterIndex = index + pattern.length;
      const next = afterIndex < text.length ? text[afterIndex] : "";
      if (!leapPreviewAllowed(prev, pattern[0] ?? "", next)) continue;
      found.push({
        pos: { row, col: index },
        dist: Math.abs(abs - cursorAbs),
        forward,
      });
    }
  }
  return found
    .sort((a, b) =>
      a.forward !== b.forward
        ? a.forward
          ? -1
          : 1
        : a.dist !== b.dist
          ? a.dist - b.dist
          : a.pos.row !== b.pos.row
            ? a.pos.row - b.pos.row
            : a.pos.col - b.pos.col,
    )
    .map((entry) => entry.pos);
}

/**
 * Attach one label per match, nearest first. Beyond `LEAP_LABEL_KEYS.length`
 * matches the extra candidates stay unreachable, the same cap hop applies.
 */
export function assignLabels(matches: readonly Pos[]): LeapTarget[] {
  return matches
    .slice(0, LEAP_LABEL_KEYS.length)
    .map((pos, index) => ({ pos, label: LEAP_LABEL_KEYS[index] ?? "" }));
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
