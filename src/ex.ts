/**
 * Minimal EX: parse a command line typed after `:` in the composer.
 *
 * Three verbs act. `w`, `wq` and `x` submit the draft. The `q` family quits.
 * Anything else reports as unsupported. Pi's own command and shell dispatch
 * stays out of scope.
 */

/** What an EX line asks the composer to do. */
export type ExAction = "submit" | "quit" | "unsupported";

/** A parsed EX line: the verb, a `!` flag, and the raw name. */
export type ExCommand = {
  readonly action: ExAction;
  readonly force: boolean;
  readonly name: string;
};

const SUBMIT_NAMES: ReadonlySet<string> = new Set(["w", "wq", "x", "write"]);

const QUIT_NAMES: ReadonlySet<string> = new Set([
  "q",
  "qa",
  "quit",
  "qall",
  "quitall",
]);

/** Split a command line into its name and a trailing `!` flag. */
function splitForce(command: string): { name: string; force: boolean } {
  const trimmed = command.trim();
  const force = trimmed.endsWith("!");
  const name = force ? trimmed.slice(0, -1) : trimmed;
  return { name, force };
}

/**
 * Parse an EX command line (no leading `:`). An empty line yields `submit`
 * with no name, which the caller treats as a no-op close.
 */
export function parseEx(command: string): ExCommand {
  const separator = command.search(/\s/);
  const head = separator === -1 ? command : command.slice(0, separator);
  const { name, force } = splitForce(head);
  if (name === "") return { action: "submit", force: false, name: "" };
  if (SUBMIT_NAMES.has(name)) return { action: "submit", force, name };
  if (QUIT_NAMES.has(name)) return { action: "quit", force, name };
  return { action: "unsupported", force, name };
}
