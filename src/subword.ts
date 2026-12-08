/**
 * Subword word motion: a port of vim-wordmotion's word pattern.
 *
 * `w`, `b`, `e` and `ge` use `classAt`, which reads a run of letters as one
 * word. When subword motion is on, those keys use `subwordClassAt` instead, so
 * `myVar`, `snake_case`, `kebab-case` and `ACRONYMs` break into their parts.
 */

import { type ClassAt, classAt } from "./text.ts";

const ALPHA = "\\p{Lu}\\p{Ll}";
const ALNUM = `${ALPHA}0-9`;
const KEYWORD = "\\p{L}\\p{N}_";
/** Blanks, plus a hyphen between letters or an underscore between alphanumerics. */
const SPACE = `(?:\\s|(?<=[${ALPHA}]-*)-(?=-*[${ALPHA}])|(?<=[${ALNUM}]_*)_(?=_*[${ALNUM}]))`;
const WORD = [
  "\\p{Lu}\\p{Ll}+",
  "\\p{Lu}+(?!\\p{Ll})",
  "\\p{Ll}+",
  `#[0-9A-Fa-f]+(?![${KEYWORD}])`,
  `(?<![${KEYWORD}])0[xX][0-9A-Fa-f]+(?![${KEYWORD}])`,
  `(?<![${KEYWORD}])0[oO][0-7]+(?![${KEYWORD}])`,
  `(?<![${KEYWORD}])0[bB][01]+(?![${KEYWORD}])`,
  "[0-9]+",
  `(?:(?![${ALNUM}]|${SPACE}|#[0-9A-Fa-f])[^\\p{Cc}])+`,
].join("|");

const WORD_RE = new RegExp(WORD, "uy");
const SPACE_RE = new RegExp(SPACE, "uy");

/** Token spans for one line, cached by line text. */
const spans = new Map<string, { start: number; end: number }[]>();

function lineSpans(line: string): { start: number; end: number }[] {
  const hit = spans.get(line);
  if (hit !== undefined) return hit;
  const out: { start: number; end: number }[] = [];
  let i = 0;
  while (i < line.length) {
    const word = matchAt(WORD_RE, line, i);
    const space = matchAt(SPACE_RE, line, i);
    const wlen = word?.length ?? 0;
    const slen = space?.length ?? 0;
    if (wlen > 0) {
      out.push({ start: i, end: i + wlen });
      i += wlen;
    } else if (slen > 0) {
      i += slen;
    } else {
      i++;
    }
  }
  if (spans.size > 256) spans.clear();
  spans.set(line, out);
  return out;
}

/** A sticky match of `re` at `at`, or null. */
function matchAt(re: RegExp, line: string, at: number): string | null {
  re.lastIndex = at;
  const m = re.exec(line);
  return m && m.index === at ? m[0] : null;
}

/**
 * Class of the character at `pos` for subword motion. Each token gets a class
 * that differs from its neighbours, so the word motions stop at every part of
 * a `camelCase`, `snake_case` or `kebab-case` name.
 */
export const subwordClassAt: ClassAt = (lines, pos) => {
  const line = lines[pos.row] ?? "";
  if (pos.col >= line.length) return 0;
  if (/\s/.test(line[pos.col])) return 0;
  const list = lineSpans(line);
  for (const t of list) {
    if (pos.col >= t.start && pos.col < t.end) return t.start + 1;
  }
  return 0;
};

/** Whether subword motion replaces `w`, `b`, `e` and `ge`. */
let subwordOn = false;

/** Turn subword word motion on or off; off keeps vim's word classes. */
export function setSubwordMotion(on: boolean): void {
  subwordOn = on;
}

/** The class function the word motions should use now. */
export function wordClassAt(): ClassAt {
  return subwordOn ? subwordClassAt : classAt;
}
