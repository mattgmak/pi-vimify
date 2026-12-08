/**
 * Bridge from the prompt's State to the vendored targets.vim resolver.
 *
 * Each definition joins the prompt's lines and calls resolveTargetsObject,
 * then maps the fork's {line,col} back to the prompt's {row,col}.
 */

import type { State } from "./state.ts";
import {
  isTargetsTrigger,
  resolveTargetsObject,
  TARGETS_SEPARATORS,
  type TargetsModifier,
} from "./targets.ts";
import type { ObjectDefinition, TextObject } from "./text.ts";

/** Bracket and quote aliases, each paired with its inner and inline forms. */
const BRACKET_ALIASES: readonly [TargetsModifier, string][] = [
  ["i", "("],
  ["i", ")"],
  ["i", "b"],
  ["a", "("],
  ["a", ")"],
  ["a", "b"],
  ["I", "("],
  ["I", ")"],
  ["I", "b"],
  ["A", "("],
  ["A", ")"],
  ["A", "b"],
  ["i", "["],
  ["i", "]"],
  ["a", "["],
  ["a", "]"],
  ["I", "["],
  ["I", "]"],
  ["A", "["],
  ["A", "]"],
  ["i", "{"],
  ["i", "}"],
  ["i", "B"],
  ["a", "{"],
  ["a", "}"],
  ["a", "B"],
  ["I", "{"],
  ["I", "}"],
  ["I", "B"],
  ["A", "{"],
  ["A", "}"],
  ["A", "B"],
  ["i", "<"],
  ["i", ">"],
  ["a", "<"],
  ["a", ">"],
  ["I", "<"],
  ["I", ">"],
  ["A", "<"],
  ["A", ">"],
  ["i", '"'],
  ["a", '"'],
  ["I", '"'],
  ["A", '"'],
  ["i", "'"],
  ["a", "'"],
  ["I", "'"],
  ["A", "'"],
  ["i", "`"],
  ["a", "`"],
  ["I", "`"],
  ["A", "`"],
  ["I", "t"],
  ["A", "t"],
  ["i", "a"],
  ["a", "a"],
  ["I", "a"],
  ["A", "a"],
];

/** Build one definition that resolves a targets object at the cursor. */
function define(
  name: string,
  modifier: TargetsModifier,
  trigger: string,
): ObjectDefinition {
  return {
    name,
    select: (state: State, count: number): TextObject | null => {
      const result = resolveTargetsObject(
        state.lines.join("\n"),
        { line: state.cursor.row, col: state.cursor.col },
        modifier,
        "c",
        trigger,
        count,
      );
      if (result === null) return null;
      return {
        start: { row: result.start.line, col: result.start.col },
        end: { row: result.end.line, col: result.end.col },
        linewise: result.linewise,
      };
    },
  };
}

/** Every extra object definition targets.vim adds, by name. */
export const TARGETS_OBJECTS: ReadonlyMap<string, ObjectDefinition> =
  buildTargetsObjects();

/** The key sequences targets.vim adds, by name, for the prompt's keymap. */
export const TARGETS_OBJECT_KEYS: Readonly<Record<string, readonly string[]>> =
  buildTargetsObjectKeys();

/** Every extra (key, modifier, trigger) triple, deduplicated by key. */
function extras(): Map<string, [TargetsModifier, string]> {
  const byKey = new Map<string, [TargetsModifier, string]>();
  for (const [modifier, trigger] of BRACKET_ALIASES) {
    if (!isTargetsTrigger(trigger)) continue;
    byKey.set(`${modifier}${trigger}`, [modifier, trigger]);
  }
  for (const char of TARGETS_SEPARATORS) {
    if (char === "." || char === "+") continue; // `i.` names a block; `+` is a modifier separator.
    for (const modifier of ["i", "a", "I", "A"] as const) {
      const key = `${modifier}${char}`;
      if (!byKey.has(key)) byKey.set(key, [modifier, char]);
    }
  }
  return byKey;
}

function buildTargetsObjects(): ReadonlyMap<string, ObjectDefinition> {
  const map = new Map<string, ObjectDefinition>();
  for (const [key, [modifier, trigger]] of extras()) {
    map.set(key, define(key, modifier, trigger));
  }
  return map;
}

function buildTargetsObjectKeys(): Record<string, readonly string[]> {
  const keys: Record<string, readonly string[]> = {};
  for (const key of extras().keys()) {
    keys[key] = [key];
  }
  return keys;
}
