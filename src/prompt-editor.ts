import {
  CustomEditor,
  type Theme,
  type ThemeToken,
} from "@earendil-works/pi-coding-agent";
import {
  type TuiMouseEvent,
  type TuiMouseEventResult,
  visibleWidth,
} from "@earendil-works/pi-tui";
import { runAction } from "./actions.ts";
import { ESC, ESCAPE, GRAPHEMES } from "./cells.ts";
import { readClipboard, writeClipboard } from "./clipboard.ts";
import {
  DEFAULT_CHANGE_WRITES_REGISTER,
  DEFAULT_CURSOR_SHAPE,
  DEFAULT_LABEL_SIDE,
  DEFAULT_OPTS,
  type LabelSide,
  literalColor,
  type SurfaceSync,
} from "./config.ts";
import { cursorShapeFor, writeCursorShape } from "./cursor-shape.ts";
import { handleKey, opensOperator, type ZoneRunner } from "./dispatch.ts";
import { parseEx } from "./ex.ts";
import { incrementNumber } from "./increment.ts";
import type { Action, Keymap, ModeOf } from "./keys.ts";
import {
  KEY_OPTIONS,
  normalizeKey,
  promptKeymap,
  resolveKeys,
  typedChar,
} from "./keys.ts";
import { paintLeapLabel, resolveLeapConflicts } from "./leap.ts";
import { type MarkerPaint, markerWidth, paintMarker } from "./mode-marker.ts";
import {
  autowrapLine,
  leadingIndent,
  reflowLines,
  smartIndent,
} from "./reflow.ts";
import {
  keepRegister,
  lastRegister,
  type Register,
  registerOf,
} from "./register.ts";
import {
  type ChatLike,
  DEFAULT_STYLE,
  findChat,
  hostRect,
  type PaintStyle,
  type SearchBoxFrame,
  searchBox,
  searchBoxFrame,
  withCursorMarker,
} from "./rows.ts";
import type { SearchMatcher, SearchPrompt } from "./search.ts";
import {
  compileSearch,
  matchesOnRow,
  scopeHolds,
  searchCount,
  typeSearchText,
} from "./search.ts";
import {
  copyRange,
  copyRows,
  leaveVisual,
  rangeText,
  rowsText,
  selectionBounds,
} from "./selection.ts";
import type {
  ActionEffects,
  Click,
  Leave,
  Mode,
  OpenTarget,
  OperatorApplier,
  OperatorRange,
  State,
} from "./state.ts";
import {
  clampCol,
  clearOperator,
  createState,
  firstNonBlank,
  isIdle,
  isVisualMode,
  lastRow,
  move,
  setHeight,
} from "./state.ts";
import type { Bounds, Pos } from "./text.ts";
import { clamp, comparePos, FINAL_NEWLINE, selectionOnRow } from "./text.ts";

/** Marks an editor factory as already wrapped by this extension. */
const OURS = Symbol.for("vimify.editor");

/**
 * Pi's prompt glyph, with the SGR runs and spaces the footer pads it with.
 *
 * The footer builds the prefix as ` ${glyph} `, colored. Pi-Bolt's powerline
 * footer prepends that after the paint, and the vim mode marker sits ahead of
 * it. The pattern swallows the glyph, its two SGR runs and the spaces beside
 * it, and stops short of the marker's own reset.
 */
const PROMPT_GLYPH = new RegExp(` ${ESC}\\[[0-9;]*m[>$]${ESC}\\[[0-9;]*m `);

/**
 * Columns the prompt glyph adds to the marker's taken width.
 *
 * `glyphFree` cuts the prefix back out after the paint but keeps one space
 * between the marker and the text, so the row carries one extra column.
 */
const PROMPT_GLYPH_WIDTH = 1;

/** Set once a render cut the footer prefix out of the row. */
let glyphPrefixCut = false;

/** A key that carries no character: Pi keeps Enter, Tab and its own shortcuts. */
const isSpecial = (token: string): boolean => typedChar(token) === null;

/** The raw data a token came from, when a chunk held only that token. */
const dataFor = (
  tokens: readonly string[],
  data: string,
  token: string,
): string => (tokens.length === 1 ? data : token);

/** The actions INSERT runs itself: they leave the mode, which the keymap cannot. */
const INSERT_ACTIONS: ReadonlySet<string> = new Set(["cancel", "toTranscript"]);

/** How long `Ctrl-X` waits for `Ctrl-E` before it runs as decrement. */
const CTRL_X_TIMEOUT_MS = 300;

/** The system clipboard, or the register when there is none to read. */
type ClipboardReader = () => Promise<string | null | undefined>;

/** How the prompt editor reaches the world outside its text. */
export interface PromptOptions {
  /** Keys the prompt dispatches, by mode, compiled over the catalogue by the extension. */
  readonly keys: Readonly<Record<ModeOf<"prompt">, Keymap>>;
  /** Columns `>` and `<` shift a row by; `vimify.opts.shiftwidth`. */
  readonly shiftwidth?: number;
  /** Columns `gq` and `gw` wrap prose to; `vimify.opts.textwidth`. */
  readonly textwidth?: number;
  /** Whether INSERT wraps at `textwidth` as it types; `vimify.opts.autowrap`. */
  readonly autowrap?: boolean;
  /** Whether new lines and line changes preserve Markdown-aware indentation; `vimify.opts.smartindent`. */
  readonly smartindent?: boolean;
  /** Whether an uppercase character in the query makes a search case-sensitive; `vimify.opts.smartcase`. */
  readonly smartcase?: boolean;
  /** Whether the prompt sets the terminal cursor shape per mode. */
  readonly cursorShape?: boolean;
  /** Whether `c` and `s` write the changed text to the unnamed register. */
  readonly changeWritesRegister?: boolean;
  /** Active theme, for bar fragments that carry their own colour. */
  readonly theme?: Theme;
  readonly readClipboard?: ClipboardReader;
  readonly copy?: (text: string) => Promise<void>;
  readonly notify?: (
    text: string,
    level?: "info" | "warning" | "error",
  ) => void;
  readonly open?: (target: OpenTarget, tui: unknown) => Promise<void>;
  /** Abort the running response and its tools, as Pi's `app.interrupt`. */
  readonly interrupt?: () => void;
  /**
   * `ZZ`, `ZQ` and `ZR`: ask Pi to quit or restart; false while it cannot
   * leave yet and the request is not forced.
   */
  readonly leave?: (request: Leave) => boolean;
  /**
   * Take the cursor back from the reader, as a click on the bar asks: the
   * reader lets go of the keyboard and the bar keeps the mode it had.
   */
  readonly toPrompt?: () => void;
  /** The reader's paint, so a Visual selection uses the same colors. */
  readonly style?: PaintStyle;
  /**
   * Paint for the bar's upper and lower border lines while INSERT or REPLACE
   * types; null keeps Pi's own colour.
   */
  readonly borderTop?: ((text: string) => string) | null;
  readonly borderBottom?: ((text: string) => string) | null;
  /**
   * Paint for the mode marker in front of the composer text, or null to keep
   * Pi's own rendering.
   */
  readonly promptMarker?: MarkerPaint | null;
  /** Called whenever the prompt's vim mode changes outside `.` replay. */
  readonly onModeChange?: (mode: Mode) => void;
  /** Per-mode label paint policy. Defaults paint every mode's marker. */
  readonly labelSync?: Partial<Record<Mode, SurfaceSync>>;
  /** Side of the bar the label draws on. Defaults to the paired `both`. */
  readonly labelSide?: LabelSide;
  /**
   * Enables the NORMAL `Ctrl-X Ctrl-E` chord that opens Pi's external editor.
   * Off by default, so `Ctrl-X` stays a plain decrement.
   */
  readonly externalEditor?: boolean;
  /**
   * Opens a file picker and resolves to the `@path` text to insert. When set,
   * NORMAL `Ctrl-X Ctrl-F` calls it and inserts the result.
   */
  readonly filePicker?: () => Promise<string | undefined>;
  /**
   * Enables minimal EX. `:` opens an EX line in the composer, `w`/`wq`/`x`
   * submit, and the `q` family quits. Off by default.
   */
  readonly exCommand?: boolean;
}

/** Where a caret sits in a prompt: the row, and the cell within that row. */
interface PromptCursor {
  readonly line: number;
  readonly col: number;
}

/** Pi's editor action handlers, used to invoke the external editor. */
interface EditorActions {
  actionHandlers?: Map<string, () => void | Promise<void>>;
}

interface EditorLike {
  handleInput(data: string): void;
  /** Pi's own submit: it hands the bar's text over and clears the bar. */
  submitValue(): void;
  /** Pi's app-level keys, where its follow-up key is registered. */
  actionHandlers?: ReadonlyMap<string, () => void>;
  /** Pi's click handler: it moves the caret and picks the open autocomplete's row. */
  handleMouse?(event: TuiMouseEvent): TuiMouseEventResult | undefined;
  /** Whether Pi last gave this editor the keyboard; a dialog or an overlay takes it away. */
  focused?: boolean;
  /** Put `text` in at the cursor, as one undo step, as a paste would. */
  insertTextAtCursor(text: string): void;
  getText(): string;
  getCursor(): PromptCursor;
  render?(width: number): string[];
  /** The bar's top and bottom rules, which Pi colours through `borderColor`. */
  renderTopBorder?(width: number, hiddenLineCount: number): string;
  renderBottomBorder?(width: number, hiddenLineCount: number): string;
  borderColor?: (text: string) => string;
  /** Pi's own `Ctrl-]` character jump waits for a character while this is set. */
  jumpMode?: unknown;
  /** Pi's prompt glyph ahead of the bar's text: the prompt blanks it. */
  prompt?: string;
  /** Pi's own editor state and the operations the prompt's edits share. */
  state?: { lines: string[]; cursorLine: number; cursorCol: number };
  setCursorCol?(col: number): void;
  /** Step Pi's prompt history one entry older or newer, as its own arrows do. */
  navigateHistory(direction: 1 | -1): void;
  pushUndoSnapshot?(): void;
  undo?(): void;
  isShowingAutocomplete?(): boolean;
  cancelAutocomplete?(): void;
  onChange?: (text: string) => void;
  renderedVisibleLineCount?: number;
  scrollOffset?: number;
  lastWidth?: number;
  getPaddingX?(): number;
  buildVisualLineMap?(
    width: number,
  ): Array<{ logicalLine: number; startCol: number; length: number }>;
  tui?: {
    terminal?: { rows?: number; columns?: number; write?(data: string): void };
    requestRender?(): void;
    getShowHardwareCursor?(): boolean;
    /** Pi's last layout frame, which its fullscreen renderer keeps. */
    currentLayout?: unknown;
    /** The transcript's scroll view, whose child is the chat the mouse lands on. */
    getPrimaryScrollView?(): unknown;
    /** A passive overlay over the frame, which leaves the keyboard where it is. */
    showOverlay?(
      component: { render(width: number): string[] },
      options: Record<string, unknown>,
    ): { hide(): void };
  };
}

interface EditorUi {
  getEditorComponent?(): unknown;
  setEditorComponent?(factory: unknown): void;
}

/** A snapshot for the prompt's redo stack, which Pi itself does not keep. */
interface Snapshot {
  readonly lines: readonly string[];
  readonly cursor: PromptCursor;
}

/** Pi's own undo stack, whose entries a block's insert session merges. */
interface UndoStackLike {
  readonly length: number;
  pop(): unknown;
}

/** Pi's undo stack behind the private field its types declare. */
function editorUndo(editor: EditorLike): UndoStackLike | undefined {
  return (editor as unknown as { undoStack?: UndoStackLike }).undoStack;
}

/** The prompt editor the wrapper below last built, when it built one. */
let promptEditor: PromptSession | undefined;

/** The prompt's current vim mode, regardless of editor focus. */
export function promptMode(): Mode | undefined {
  return promptEditor?.mode();
}

/** The prompt only owns the terminal cursor while its editor has focus. */
export function promptCursorMode(): State["mode"] | undefined {
  return promptEditor?.cursorMode();
}

/** True while the reader covers the chat: the prompt then draws no cursor. */
let reading = false;

/** Pi's chat container, once a click on it has a reader to open. */
let chatClick: ChatLike | undefined;

/** pi-tui's zero-width APC markers: the hardware cursor and the fake cursor. */
const PI_MARKER = new RegExp(
  `${ESC}_pi:[^${String.fromCharCode(7)}]*${String.fromCharCode(7)}`,
  "g",
);

/**
 * Hide the prompt's cursor while the reader is open, so only the transcript
 * cursor is on screen.
 *
 * @param hidden - Whether the reader has the keyboard.
 */
export function setPromptCursor(hidden: boolean): void {
  reading = hidden;
}

/**
 * Put the prompt editor into INSERT, as its own `i` would.
 *
 * A plain editor is always typing already; a modal one is asked for INSERT only
 * when it is not there.
 */
export function enterInsert(): void {
  promptEditor?.enterInsert();
}

/**
 * Put the prompt editor into INSERT past its caret, as its own `a` would.
 *
 * A plain editor is always typing already; a modal one is asked for INSERT only
 * when it is not there.
 */
export function enterInsertAfter(): void {
  promptEditor?.enterInsertAfter();
}

/**
 * The query's box, drawn as a non-capturing overlay on the rows above the
 * prompt bar: the rows are covered, not moved, and the keyboard stays on the
 * editor the query is typed into.
 */
class SearchBoxView {
  private readonly session: PromptSession;

  constructor(session: PromptSession) {
    this.session = session;
  }

  render(_width: number): string[] {
    this.session.syncCursorShape();
    return [...(this.session.boxFrame()?.rows ?? [])];
  }

  invalidate(): void {}
}

/** One INSERT key held while a longer sequence may still complete. */
interface HeldKey {
  readonly token: string;
  readonly data: string;
}

/**
 * The prompt's vim session: one wrapped editor, its mode, and its history.
 */
class PromptSession {
  private readonly editor: EditorLike;
  private readonly forwardKey: (data: string) => void;
  private readonly openReader: () => void;
  private readonly options: Required<PromptOptions>;
  private readonly style: PaintStyle;
  private readonly runner: ReturnType<typeof promptRunner>;
  private readonly operator: OperatorApplier;
  private state: State;
  private redoStack: Snapshot[] = [];
  private redoing = false;
  private replaceOriginal: readonly string[] = [];
  /** INSERT's keys held while a longer sequence may still complete. */
  private insertKeys: HeldKey[] = [];
  /** Row whose whitespace was seeded by smartindent and not yet typed on. */
  private autoIndentedRow: number | null = null;
  /** Raw keys typed since the last complete command, for `.`. */
  private pendingRecord: string[] = [];
  /** The keys of the change being typed, from its command through its text. */
  private insertRecord: string[] | null = null;
  /** The last change, as the keys that made it, so `.` can replay it. */
  private lastChange: string[] | null = null;
  private replaying = false;
  private suppressRecord = false;
  /** Timer that ends a `Ctrl-X` chord. Undefined when no chord is open. */
  private ctrlXTimer: ReturnType<typeof setTimeout> | undefined;
  private blockInsert: {
    readonly targets: ReadonlyArray<{
      readonly row: number;
      readonly col: number;
    }>;
    readonly original: readonly string[];
  } | null = null;
  /** Undo entries before a block's edits that stay as its one undo step. */
  private blockUndoKeep: number | null = null;
  /** Where INSERT last stopped, which `gi` returns to. */
  private lastInsertPos: Pos | null = null;
  /** The cells a change was made at, oldest first, and the one last reached. */
  private changes: Pos[] = [];
  private changeIndex = -1;
  /** The last clipboard write, awaited before a put reads it back. */
  private clipboardWrite: Promise<void> = Promise.resolve();
  /** The box over the rows above the bar, while a query is typed. */
  private searchOverlay: { hide(): void } | null = null;
  /** The last cursor shape written to the terminal, to avoid repeat writes. */
  private lastCursorShape: string | null = null;
  /** The EX command line being typed, or null when EX is closed. */
  private exBuffer: string | null = null;
  /** The overlay options that place that box, updated before every frame. */
  private searchBoxOptions: Record<string, unknown> | null = null;
  /**
   * Whether Pi's own submit or follow-up key emptied the bar last: the text it
   * took is gone because Pi has it, not because an edit `.` could repeat did.
   */
  private piClearedBar = false;

  constructor(
    editor: EditorLike,
    options: PromptOptions,
    forwardKey: (data: string) => void,
    openReader: () => void,
  ) {
    this.editor = editor;
    this.forwardKey = forwardKey;
    this.openReader = openReader;
    this.options = {
      keys: options.keys,
      shiftwidth: options.shiftwidth ?? DEFAULT_OPTS.shiftwidth,
      textwidth: options.textwidth ?? DEFAULT_OPTS.textwidth,
      autowrap: options.autowrap ?? DEFAULT_OPTS.autowrap,
      smartindent: options.smartindent ?? DEFAULT_OPTS.smartindent,
      smartcase: options.smartcase ?? DEFAULT_OPTS.smartcase,
      changeWritesRegister:
        options.changeWritesRegister ?? DEFAULT_CHANGE_WRITES_REGISTER,
      cursorShape: options.cursorShape ?? DEFAULT_CURSOR_SHAPE,
      readClipboard: options.readClipboard ?? readClipboard,
      copy: options.copy ?? writeClipboard,
      notify: options.notify ?? (() => {}),
      open: options.open ?? (async () => {}),
      interrupt: options.interrupt ?? (() => {}),
      leave: options.leave ?? (() => false),
      toPrompt: options.toPrompt ?? (() => {}),
      style: options.style ?? DEFAULT_STYLE,
      borderTop: options.borderTop ?? null,
      borderBottom: options.borderBottom ?? null,
      promptMarker: options.promptMarker ?? null,
      onModeChange: options.onModeChange ?? (() => {}),
      externalEditor: options.externalEditor ?? false,
      filePicker: options.filePicker,
      labelSync: options.labelSync,
      labelSide: options.labelSide,
      exCommand: options.exCommand ?? false,
    };
    this.style = this.options.style;
    this.state = this.readState("insert");
    this.options.onModeChange(this.state.mode);
    const hooks: PromptHooks = {
      shiftwidth: this.options.shiftwidth,
      textwidth: this.options.textwidth,
      smartindent: this.options.smartindent,
      noteAutoIndent: (row) => {
        this.autoIndentedRow = row;
      },
      undo: () => this.undo(),
      redo: () => this.redo(),
      repeat: (_state, count) => this.repeatChange(count),
      insertBlock: (state, left) => this.beginBlockInsert(state, left),
      changeBlock: (state) => this.beginBlockChange(state),
      lastInsert: () => this.lastInsertPos,
      changeJump: (state, step, count) => this.changeJump(state, step, count),
      displayMove: (state, action, count) =>
        this.displayMove(state, action, count),
      historyStep: (direction) => this.historyStep(direction),
      submit: () => this.submitBar(),
      followUp: () => this.followUpBar(),
      changeWritesRegister: this.options.changeWritesRegister,
    };
    this.runner = promptRunner(hooks);
    this.operator = promptOperator(hooks);
  }

  /** Whether this key leaves the prompt for the transcript. */
  entersReader(data: string): boolean {
    const mode = this.state.mode;
    // INSERT resolves its own keys, sequences included: what a key does is not
    // known until the keys that complete it are typed.
    if (mode === "insert" || mode === "replace") return false;
    const tokens = normalizeKey(data, KEY_OPTIONS);
    if (tokens.length !== 1) return false;
    const keymap = promptKeymap(this.options.keys, mode);
    if (keymap.actions.get(tokens[0])?.name !== "toTranscript") return false;
    if (!this.canEnter()) return false;
    // NORMAL and the search box enter only when nothing is held, so Esc keeps
    // its cancel role; the selections enter at any time.
    return mode === "normal" || mode === "search" ? isIdle(this.state) : true;
  }

  /** Whether Pi waits for no key of its own and offers no autocomplete. */
  private canEnter(): boolean {
    const jump = this.editor.jumpMode;
    return (
      (jump === undefined || jump === null) &&
      !this.editor.isShowingAutocomplete?.()
    );
  }

  /** Put the prompt in INSERT without moving its caret. */
  enterInsert(): void {
    if (this.state.mode === "insert") return;
    this.startInsert("i");
  }

  /** Put the prompt in INSERT past its caret, as `a` does. */
  enterInsertAfter(): void {
    if (this.state.mode === "insert") return;
    this.writeCursor(afterCursor(this.readState("insert")));
    this.startInsert("a");
  }

  /** Update the prompt's state and report mode changes outside `.` replay. */
  private setState(next: State): void {
    const previous = this.state.mode;
    this.state = next;
    if (!this.replaying && next.mode !== previous) {
      this.options.onModeChange(next.mode);
    }
  }

  /** Write the terminal cursor shape for the current mode, when enabled. */
  syncCursorShape(): void {
    if (!this.options.cursorShape) return;
    // The TUI hides the hardware cursor by default, which also hides the
    // DECSCUSR shape and the terminal's own cursor look. Show it so the
    // shape and any native cursor smear reach the screen.
    const tui = this.editor.tui as
      | { setShowHardwareCursor?: (enabled: boolean) => void }
      | undefined;
    if (tui?.setShowHardwareCursor && !this.hardwareCursorShown) {
      tui.setShowHardwareCursor(true);
      this.hardwareCursorShown = true;
    }
    const shape = cursorShapeFor(this.state.mode);
    if (shape === this.lastCursorShape) return;
    // `tui.terminal` is the real writer; the editor's own `tui` field is a
    // TUI, so reading `tui.terminal.write` there misses it.
    const written =
      writeCursorShape(this.editor.tui, shape) ||
      writeCursorShape({ terminal: this.editor.tui?.terminal }, shape);
    if (written) this.lastCursorShape = shape;
  }

  private hardwareCursorShown = false;
  private swallowEscape = false;

  /** Start INSERT from the editor's caret, recording `key` for `.`. */
  private startInsert(key: "i" | "a"): void {
    this.setState(this.readState("insert"));
    this.insertKeys = [];
    this.autoIndentedRow = null;
    this.replaceOriginal = [];
    this.insertRecord = this.replaying ? null : [key];
    if (!this.replaying) this.redoStack = [];
    this.writeCursor(this.state.cursor);
  }

  handleInput(data: string): void {
    if (this.exBuffer !== null) {
      this.inputEx(data);
      return;
    }
    if (this.state.mode === "insert" || this.state.mode === "replace") {
      this.inputInsert(data);
      return;
    }
    this.inputNormal(data);
  }

  mode(): Mode {
    return this.state.mode;
  }

  cursorMode(): State["mode"] | undefined {
    return this.editor.focused ? this.state.mode : undefined;
  }

  /** The text the bar holds, which a quit would throw away. */
  draft(): string {
    return this.editor.getText();
  }

  /**
   * The paint for one border line: null keeps Pi's own border colour, so the
   * rules stay one colour across every vim mode.
   */
  borderPaint(_side: "top" | "bottom"): ((text: string) => string) | null {
    return null;
  }

  /**
   * Run the action INSERT's keymap gave a key, when INSERT runs it: `cancel`
   * leaves for NORMAL, `toTranscript` opens the reader.
   *
   * @returns Whether INSERT took the key. Every other action runs through the
   *   dispatcher, as it does in NORMAL.
   */
  private insertAction(name: string): boolean {
    switch (name) {
      case "cancel":
        if (this.editor.isShowingAutocomplete?.()) {
          this.editor.cancelAutocomplete?.();
          return true;
        }
        this.finishInsert();
        return true;
      case "toTranscript":
        if (!this.canEnter()) return false;
        this.openReader();
        return true;
      default:
        return false;
    }
  }

  /** Whether INSERT runs a command whose next key is its argument. */
  private insertWaiting(): boolean {
    const state = this.state;
    return (
      state.replaceWaiting !== null ||
      state.operator !== null ||
      state.charWaiting !== null ||
      state.markWaiting !== null
    );
  }

  /** Read Pi's text and caret into the state, keeping the command in progress. */
  private syncInsert(): void {
    const lines = this.editor.getText().split("\n");
    const cursor = this.editor.getCursor();
    this.state = {
      ...this.state,
      lines,
      cursor: {
        row: clamp(cursor.line, 0, Math.max(0, lines.length - 1)),
        col: clamp(cursor.col, 0, (lines[cursor.line] ?? "").length),
      },
      height: this.height(),
    };
  }

  /**
   * Submit the bar to Pi, as its own submit key does.
   *
   * @returns The state the empty bar leaves behind.
   */
  private submitBar(): State {
    this.piClearedBar = true;
    this.editor.submitValue();
    return this.readState("normal");
  }

  /**
   * Queue the bar as a follow-up message, as Pi's own follow-up key does.
   *
   * @returns The state the empty bar leaves behind.
   */
  private followUpBar(): State {
    this.piClearedBar = true;
    this.editor.actionHandlers?.get("app.message.followUp")?.();
    return this.readState("normal");
  }

  /**
   * Whether Pi's own key emptied the bar last, clearing the mark: its text is
   * no change `.` could repeat.
   */
  private piCleared(): boolean {
    const cleared = this.piClearedBar;
    this.piClearedBar = false;
    return cleared;
  }

  /** Record what an INSERT command changed, for the change list. */
  private noteInsertChange(before: string): void {
    if (this.piCleared()) return;
    if (this.replaying || this.editor.getText() === before) return;
    this.recordChange(this.state.cursor);
  }

  /**
   * Run one INSERT key through the dispatcher, as the command its mapping names.
   *
   * INSERT types through Pi's editor, so the state's text and caret are read
   * back first; what the command writes and where it leaves the caret then go to
   * the editor, as NORMAL's edits do.
   *
   * @param held - Keys the keymap held for the sequence this one completes.
   */
  private dispatchInsert(token: string, held: readonly string[]): void {
    // A command's arguments are NORMAL's keys: its motions and objects come
    // from that table, as `<C-o>` takes one command with vim's own mappings. A
    // doubled operator key is the one INSERT bound, so that repeat uses the
    // INSERT table.
    const operator = this.state.operator;
    const doubled = operator !== null && token === operator.key;
    const keymap =
      doubled || !this.insertWaiting()
        ? promptKeymap(this.options.keys, this.state.mode)
        : this.options.keys.n;
    this.syncInsert();
    // The dispatcher resolves the whole sequence, as the keymap just did.
    this.state = { ...this.state, pending: held };
    this.autoIndentedRow = null;
    const before = this.editor.getText();
    const next = handleKey(this.state, this.effects, token, keymap, [], {
      run: this.runner,
      operate: this.operator,
    });
    this.setState(next);
    this.writeState(next);
    this.noteInsertChange(before);
    this.syncSearchBox();
    if (next.mode === "insert" || next.mode === "replace") {
      if (next.mode === "replace") {
        // Overtype's Backspace restores the rows it covers now, after the command.
        this.replaceOriginal = [...next.lines];
      }
      return;
    }
    if (next.mode === "search") {
      // The search returns to INSERT, where the change being typed goes on.
      return;
    }
    // The command ended the insert: its caret names a character again, and the
    // change `.` repeats is the text typed up to here.
    this.setState(this.endInsert(place(next, next.lines, next.cursor)));
    this.writeState(this.state);
    this.collapseBlockUndo();
  }

  /** Type one INSERT key's text: Pi's editor gets it, then smartindent or autowrap runs. */
  private typeInsert(data: string, tokens: readonly string[]): void {
    // Typing sets the column the caret is in, as it does in vim.
    this.state = { ...this.state, wantCol: null };
    if (this.state.mode === "replace") {
      this.replaceKey(data, tokens);
      return;
    }
    // INSERT scrolls by half a page on Ctrl-D and Ctrl-U, as the Neovim
    // config does, instead of letting Pi's exit binding fire.
    if (
      tokens.length === 1 &&
      (tokens[0] === "ctrl+d" || tokens[0] === "ctrl+u")
    ) {
      this.state = runAction(
        this.state,
        tokens[0] === "ctrl+d" ? "halfPageDown" : "halfPageUp",
        this.effects,
      );
      this.writeState(this.state);
      return;
    }
    const autoRow = this.autoIndentedRow;
    this.autoIndentedRow = null;
    const before = this.newlineBefore(tokens);
    this.recordInsert(data);
    this.forwardKey(data);
    if (before !== null && this.applySmartIndent(before, autoRow)) return;
    this.autowrap(tokens);
  }

  /** Snapshot taken before forwarding a special INSERT key that may split a line. */
  private newlineBefore(
    tokens: readonly string[],
  ): { readonly count: number; readonly row: number } | null {
    if (!this.options.smartindent) return null;
    if (this.editor.isShowingAutocomplete?.()) return null;
    const token = tokens[0];
    if (tokens.length !== 1 || token === undefined || !isSpecial(token)) {
      return null;
    }
    const store = this.editor.state;
    if (store === undefined) return null;
    return { count: store.lines.length, row: store.cursorLine };
  }

  /**
   * Apply Markdown-aware indentation when Pi's editor just split `before.row`
   * into `before.row` and `before.row + 1`.
   *
   * @returns Whether a newline split was detected and handled.
   */
  private applySmartIndent(
    before: { readonly count: number; readonly row: number },
    autoRow: number | null,
  ): boolean {
    const store = this.editor.state;
    if (store === undefined) return false;
    const row = before.row + 1;
    if (
      store.lines.length !== before.count + 1 ||
      store.cursorLine !== row ||
      store.cursorCol !== 0
    ) {
      return false;
    }
    const lines = [...store.lines];
    const head = lines[before.row] ?? "";
    const tailRaw = lines[row] ?? "";
    // Splitting inside leading whitespace before text keeps that line's full
    // indent on the moved text and leaves the row above empty.
    if (head.trim() === "" && tailRaw.trim() !== "") {
      const indent = head + leadingIndent(tailRaw);
      lines[before.row] = "";
      lines[row] = indent + tailRaw.trimStart();
      this.replaceLines(lines);
      this.writeCursor({ row, col: indent.length });
      return true;
    }
    let carried = leadingIndent(head);
    if (autoRow === before.row && head.trim() === "" && tailRaw.trim() === "") {
      carried = head;
      lines[before.row] = "";
    }
    const tail = tailRaw.trimStart();
    lines[row] = tail;
    const indent = smartIndent(lines, row, this.options.shiftwidth, carried);
    lines[row] = indent + tail;
    this.replaceLines(lines);
    this.writeCursor({ row, col: indent.length });
    if (tail === "" && indent !== "") this.autoIndentedRow = row;
    return true;
  }

  /** Strip untouched auto-inserted whitespace on the current blank row. */
  private stripAutoIndent(): void {
    const row = this.autoIndentedRow;
    this.autoIndentedRow = null;
    if (row === null) return;
    const store = this.editor.state;
    if (store === undefined || store.cursorLine !== row) return;
    const line = store.lines[row] ?? "";
    if (line === "" || line.trim() !== "") return;
    const lines = [...store.lines];
    lines[row] = "";
    this.replaceLines(lines);
    this.writeCursor({ row, col: 0 });
  }

  /** Type the keys held for a sequence that no later key completed. */
  private typeInsertKeys(): void {
    const held = this.insertKeys;
    this.insertKeys = [];
    for (const key of held) this.typeInsert(key.data, [key.token]);
  }

  /** `r`'s character, typed into INSERT's command rather than into its text. */
  private replaceInsertChar(token: string): void {
    this.syncInsert();
    const before = this.editor.getText();
    this.replaceChars(token);
    this.noteInsertChange(before);
  }

  /**
   * Feed one INSERT key to the mode's keymap: run the command it names, hold it
   * while a longer sequence is still possible, or type it as text.
   *
   * Held keys are text once a key ends their sequence, so they type before that
   * key: `fd` bound to `cancel` leaves INSERT on `d`, while typing `f` and then
   * `j` puts `fj` in the prompt.
   */
  private insertKey(token: string, data: string): void {
    // Undo, redo and a replay leave this for the next key, as NORMAL's change
    // bookkeeping takes it.
    this.suppressRecord = false;
    // A command waiting for its argument takes every key, as NORMAL's does.
    if (this.insertWaiting()) {
      if (this.state.replaceWaiting !== null) this.replaceInsertChar(token);
      else this.dispatchInsert(token, []);
      return;
    }
    const keymap = promptKeymap(this.options.keys, this.state.mode);
    const held = this.insertKeys;
    const opens =
      held.length === 0 ? keymap.single.get(token)?.name : undefined;
    // An operator opens at once even when a longer sequence starts with it, as
    // NORMAL's `y` does before `yy`.
    if (opens !== undefined && opensOperator(opens)) {
      this.dispatchInsert(token, []);
      return;
    }
    const resolution = resolveKeys(
      keymap,
      held.map((key) => key.token),
      token,
    );
    const action = resolution.action;
    if (action !== undefined) {
      // Keys held for a sequence that this key drops are text, not its command.
      const keys = resolution.continued ? held : [];
      if (!resolution.continued) this.typeInsertKeys();
      this.insertKeys = [];
      if (INSERT_ACTIONS.has(action.name)) {
        if (this.insertAction(action.name)) return;
        // The action could not run here, so the keys that named it are text.
        for (const key of keys) this.typeInsert(key.data, [key.token]);
        this.typeInsert(data, [token]);
        return;
      }
      this.dispatchInsert(
        token,
        keys.map((key) => key.token),
      );
      return;
    }
    if (resolution.pending.length > 0) {
      // A sequence grows, or a new one starts where the held keys were text.
      if (!resolution.continued) this.typeInsertKeys();
      this.insertKeys.push({ token, data });
      return;
    }
    this.typeInsertKeys();
    this.typeInsert(data, [token]);
  }

  /** INSERT types Pi's own text, and runs a key its keymap names as a command. */
  private inputInsert(data: string): void {
    const tokens = normalizeKey(data, KEY_OPTIONS);
    // A chunk no key is named in is Pi's own: a bracketed paste, or a key the
    // terminal spells in no token. It types as it came, after any held keys.
    if (tokens.length === 0) {
      this.typeInsertKeys();
      this.typeInsert(data, tokens);
      return;
    }
    for (const token of tokens) {
      this.insertKey(token, dataFor(tokens, data, token));
    }
  }

  /** Wrap the row INSERT just overflowed, keeping its Markdown prefix. */
  private autowrap(tokens: readonly string[]): void {
    if (!this.options.autowrap) return;
    // Only a key that types a character wraps: a paste, a motion or Enter is
    // not the place to break a row.
    const token = tokens[0];
    if (tokens.length !== 1 || token === undefined || typedChar(token) === null)
      return;
    const cursor = this.editor.getCursor();
    const wrapped = autowrapLine(
      this.editor.getText().split("\n"),
      cursor.line,
      cursor.col,
      this.options.textwidth,
    );
    if (wrapped === null) return;
    this.replaceLines(wrapped.lines);
    this.writeCursor({ row: wrapped.row, col: wrapped.col });
  }

  /** Keep a key the change being typed inserts, for `.`. */
  private recordInsert(data: string): void {
    if (!this.replaying && this.insertRecord !== null) {
      this.insertRecord.push(data);
    }
  }

  /**
   * End the change INSERT is typing: `.` keeps the text it typed, a block
   * insert lands on every row it covered, and `gi` returns to where it stopped.
   *
   * @param state - The state INSERT ends in, holding its text and caret.
   * @returns That state, with the block insert's text on the rows it covered.
   */
  private endInsert(state: State): State {
    this.insertKeys = [];
    this.autoIndentedRow = null;
    if (!this.replaying && this.insertRecord !== null) {
      this.lastChange = this.insertRecord;
    }
    this.insertRecord = null;
    const finished = this.blockInsert
      ? applyBlockInsert(state, this.blockInsert)
      : state;
    this.blockInsert = null;
    if (!this.replaying) {
      this.lastInsertPos = finished.cursor;
      this.recordChange(finished.cursor);
    }
    this.replaceOriginal = [];
    return finished;
  }

  /** Leave INSERT or REPLACE, moving the cursor onto the character before it. */
  private finishInsert(): void {
    this.stripAutoIndent();
    const finished = this.endInsert(this.readState("normal"));
    const col = finished.cursor.col > 0 ? finished.cursor.col - 1 : 0;
    this.setState(
      move(finished, {
        row: finished.cursor.row,
        col: clampCol(finished, finished.cursor.row, col),
      }),
    );
    this.writeState(this.state);
    this.collapseBlockUndo();
  }

  /** `R`: overwrite the grapheme under the cursor and move past it. */
  private replaceKey(data: string, tokens: readonly string[]): void {
    const token = tokens[0];
    if (token === "backspace") {
      this.replaceBackspace();
      return;
    }
    const char = token === undefined ? null : typedChar(token);
    if (char === null) {
      this.forwardKey(data);
      return;
    }
    this.recordInsert(data);
    this.overtype(char);
  }

  private overtype(char: string): void {
    const store = this.editor.state;
    if (store === undefined) return;
    const lines = [...store.lines];
    const row = store.cursorLine;
    const col = store.cursorCol;
    const line = lines[row] ?? "";
    if (col < line.length) {
      const end = this.graphemeEnd(line, col);
      lines[row] = line.slice(0, col) + char + line.slice(end);
      this.replaceLines(lines);
      this.editor.setCursorCol?.(col + char.length);
    } else {
      lines[row] = line + char;
      this.replaceLines(lines);
      this.editor.setCursorCol?.(line.length + char.length);
    }
    this.state = this.readState("replace");
  }

  /** REPLACE's Backspace puts the original character back. */
  private replaceBackspace(): void {
    this.recordInsert("\x7f");
    const state = this.editor.state;
    if (state === undefined || state.cursorCol === 0) return;
    const lines = [...state.lines];
    const row = state.cursorLine;
    const col = state.cursorCol - 1;
    const original = this.replaceOriginal[row] ?? "";
    const line = lines[row] ?? "";
    if (col < line.length && col < original.length) {
      const end = this.graphemeEnd(line, col);
      lines[row] =
        line.slice(0, col) + original.slice(col, end) + line.slice(end);
    }
    this.replaceLines(lines);
    this.editor.setCursorCol?.(col);
    this.state = this.readState("replace");
  }

  /** The end of the grapheme that starts at `col`. */
  private graphemeEnd(line: string, col: number): number {
    for (const { segment, index } of GRAPHEMES.segment(line)) {
      if (index === col) return index + segment.length;
    }
    return Math.min(line.length, col + 1);
  }

  /** NORMAL, Visual and the search prompt run the shared dispatcher. */
  private inputNormal(data: string): void {
    this.syncFromEditor();
    const tokens = normalizeKey(data, KEY_OPTIONS);
    // A chunk that names no key is still text: an IME commit or a paste
    // arrives whole, and only the search prompt types it here.
    if (tokens.length === 0 && this.state.mode === "search") {
      this.state = typeSearchText(this.state, data);
    }
    if (this.takeCtrlXChord(tokens, data)) return;
    if (
      this.options.exCommand === true &&
      tokens.length === 1 &&
      tokens[0] === ":" &&
      isIdle(this.state)
    ) {
      this.openEx();
      return;
    }
    for (const rawToken of tokens) {
      let token = rawToken;
      if (!this.replaying)
        this.pendingRecord.push(dataFor(tokens, data, token));
      if (this.state.replaceWaiting !== null) {
        const before = this.editor.getText();
        this.replaceChars(token);
        this.noteChange(before);
        continue;
      }
      if (this.state.mode === "insert" || this.state.mode === "replace") {
        this.inputInsert(token);
        continue;
      }
      // A key the prompt knows nothing about belongs to Pi in NORMAL: Enter
      // submits, Tab completes, and Ctrl shortcuts keep their meaning. An open
      // leap session keeps every key, so Escape exits leap instead of Pi. Pi
      // flushes a lone ESC with the next key, so the flush's second escape
      // gets swallowed here too.
      if (this.swallowEscape) {
        this.swallowEscape = false;
        if (token === "escape" || token === "ctrl+[") continue;
        // Pi flushes the buffered ESC with the next key as alt+key: replay
        // that key plainly, like leap.nvim feeds an escape-back key back.
        if (token.startsWith("alt+")) token = token.slice(4);
      }
      if (this.unhandled(token) && this.state.leap === null) {
        if (isSpecial(token)) this.forwardKey(data);
        break;
      }
      this.autoIndentedRow = null;
      const before = this.editor.getText();
      const wasLeap = this.state.leap !== null;
      let next = handleKey(
        this.state,
        this.effects,
        token,
        promptKeymap(this.options.keys, this.state.mode),
        [],
        { run: this.runner, operate: this.operator },
      );
      // A leap key leap.nvim feeds back runs once more as a normal key.
      if (next.refeedToken !== null) {
        const refeed = next.refeedToken;
        next = handleKey(
          { ...next, refeedToken: null },
          this.effects,
          refeed,
          promptKeymap(this.options.keys, next.mode),
          [],
          { run: this.runner, operate: this.operator },
        );
      }
      if (token === "escape" || token === "ctrl+[")
        this.swallowEscape = this.state.leap !== null;
      if (next.mode === "insert" || next.mode === "replace") {
        this.beginInsert(next);
        continue;
      }
      this.setState(next);
      this.writeState(next);
      this.noteChange(before);
      // A cancel leaves the text as it was, so writeState writes nothing and
      // the painted labels would stay on screen: ask for the repaint.
      if (wasLeap && next.leap === null) this.redraw();
    }
    this.redoing = false;
    this.syncSearchBox();
  }

  /** Open the EX line in NORMAL, capturing keys until Enter or Escape. */
  private openEx(): void {
    this.exBuffer = "";
    this.editor.tui?.requestRender?.();
  }

  /** Ask Pi's TUI to repaint the bar. */
  private redraw(): void {
    this.editor.tui?.requestRender?.();
  }

  /** Handle one key while an EX command line is open. */
  private inputEx(data: string): void {
    const tokens = normalizeKey(data, KEY_OPTIONS);
    if (tokens.includes("escape") || tokens.includes("ctrl+[")) {
      this.exBuffer = null;
      this.redraw();
      return;
    }
    if (tokens.includes("enter") || tokens.includes("ctrl+m")) {
      this.executeEx(this.exBuffer ?? "");
      return;
    }
    if (tokens.includes("backspace")) {
      if (this.exBuffer === "") {
        this.exBuffer = null;
      } else {
        this.exBuffer = this.exBuffer.slice(0, -1);
      }
      this.redraw();
      return;
    }
    const [token] = tokens;
    if (token === undefined) return;
    const char = typedChar(token);
    if (char === null) return;
    this.exBuffer = (this.exBuffer ?? "") + char;
    this.redraw();
  }

  /** Run an EX command line, then close the EX input. */
  private executeEx(command: string): void {
    this.exBuffer = null;
    const parsed = parseEx(command);
    if (parsed.name === "") {
      this.redraw();
      return;
    }
    if (parsed.action === "submit") {
      this.redraw();
      this.forwardKey("\r");
      return;
    }
    if (parsed.action === "quit") {
      if (!parsed.force && this.draft() !== "") {
        this.options.notify(
          "Prompt is not empty; use :q! to quit anyway",
          "warning",
        );
        this.redraw();
        return;
      }
      this.options.leave({ type: "quit", force: parsed.force });
      this.redraw();
      return;
    }
    this.options.notify(`Unsupported ex command: :${command}`, "warning");
    this.redraw();
  }

  /**
   * Handle a `Ctrl-X` chord: `Ctrl-X Ctrl-E` opens the external editor.
   *
   * @returns True when the chord consumed the input.
   */
  private takeCtrlXChord(tokens: string[]): boolean {
    const token = tokens[0];
    if (token === undefined) return false;
    const external = this.options.externalEditor;
    const picker = this.options.filePicker;
    if (this.ctrlXTimer === undefined) {
      if (token !== "ctrl+x" || (external !== true && !picker)) return false;
      this.ctrlXTimer = setTimeout(() => {
        this.ctrlXTimer = undefined;
        this.runDecrement();
      }, CTRL_X_TIMEOUT_MS);
      return true;
    }
    clearTimeout(this.ctrlXTimer);
    this.ctrlXTimer = undefined;
    if (token === "ctrl+e" && external === true) {
      this.openExternalEditor();
      return true;
    }
    if (token === "ctrl+f" && picker) {
      void this.openFilePicker();
      return true;
    }
    this.runDecrement();
    // A repeat `Ctrl-X` only decrements. Any other key still runs its own action.
    return token === "ctrl+x";
  }

  /** Apply the decrement action once, without re-entering the `Ctrl-X` chord. */
  private runDecrement(): void {
    const before = this.editor.getText();
    const next = handleKey(
      this.state,
      this.effects,
      "ctrl+x",
      promptKeymap(this.options.keys, this.state.mode),
      [],
      { run: this.runner, operate: this.operator },
    );
    if (!this.replaying) this.pendingRecord.push("ctrl+x");
    this.state = next;
    this.writeState(next);
    this.noteChange(before);
    // A timer has no Pi render cycle, so ask for the repaint that shows the edit.
    this.redraw();
  }

  /** Invoke Pi's external editor action on the wrapped editor, when present. */
  private openExternalEditor(): void {
    const handlers = (this.editor as unknown as EditorActions).actionHandlers;
    void handlers?.get("app.editor.external")?.();
  }

  /** Run the file picker and insert its `@path` result at the cursor. */
  private async openFilePicker(): Promise<void> {
    const text = await this.options.filePicker?.();
    if (text === undefined || text === "") return;
    this.editor.handleInput(text);
  }
  /**
   * Paint what NORMAL shows over Pi's own rendered prompt: the matches of the
   * last search and the cells a Visual selection covers. A query being typed
   * gets its box placed on the rows above the bar, or painted into the bar
   * when the TUI cannot put an overlay there.
   */
  paint(lines: string[], width: number): string[] {
    this.syncCursorShape();
    if (this.exBuffer !== null) return this.paintEx(lines);
    const markerCols = markerWidth(this.state.mode, width);
    const [painted] = this.paintMarker(
      this.paintMarks(lines, width, markerCols),
      width,
    );
    const prompt = this.state.prompt;
    if (prompt === null) return this.paintLeap(painted, width, markerCols);
    const background = this.queryOwnsCursor()
      ? painted.map((line) => line.replace(PI_MARKER, ""))
      : painted;
    if (this.searchOverlay === null)
      return this.paintLeap(
        this.paintQuery(background, width, prompt),
        width,
        markerCols,
      );
    this.placeSearchBox();
    return this.paintLeap(background, width, markerCols);
  }

  /** Colour a bar fragment with a theme token, or leave it plain without one. */
  private styled(text: string, token: ThemeToken): string {
    return this.options.theme?.fg(token, text) ?? text;
  }

  /** Draw the EX command line over the bar's first text line. */
  private paintEx(lines: string[]): string[] {
    if (lines.length < 3) return lines;
    const out = [...lines];
    out[1] = this.styled(`:${this.exBuffer ?? ""}`, "accent");
    for (let i = 2; i < out.length - 1; i++) out[i] = "";
    return out;
  }

  /** Draw the open Leap session's labels over the bar's text lines. */
  private paintLeap(
    lines: string[],
    width: number,
    markerCols: number,
  ): string[] {
    const leap = this.state.leap;
    // A label shows as soon as the pattern names a match, at one character too.
    if (leap === null || leap.targets.length === 0) return lines;
    // The map must agree with the width the bar rendered at. The first text
    // row carries the marker prefix, so subtract it before comparing.
    const rows = lines.slice(1, -1).map((line) => visibleWidth(line));
    const first = Math.max(0, (rows[0] ?? 0) - markerCols);
    const contWidth = Math.max(first, ...rows.slice(1));
    const layout = this.editor.buildVisualLineMap?.(
      contWidth > 0 ? contWidth : width - 3,
    );
    if (layout === undefined) return lines;
    const maxPadding = Math.max(0, Math.floor((width - 1) / 2));
    const padding = Math.min(this.editor.getPaddingX?.() ?? 0, maxPadding);
    const offset = this.editor.scrollOffset ?? 0;
    const visible = this.editor.renderedVisibleLineCount ?? 0;
    // A colliding label blanks its cell instead of painting a letter.
    const blanked = resolveLeapConflicts(leap.targets);
    const out = [...lines];
    for (let index = 0; index < visible; index++) {
      const segment = layout[offset + index];
      if (segment === undefined) continue;
      // A label sits on the visual row that holds its match start, at the
      // column the match start holds inside that row. A wrapped word keeps
      // its label on the row where the match begins.
      const here = leap.targets
        .map((target, targetIndex) => ({ target, targetIndex }))
        .filter(
          ({ target }) =>
            target.pos.row === segment.logicalLine &&
            target.pos.col >= segment.startCol &&
            target.pos.col < segment.startCol + segment.length,
        );
      if (here.length === 0) continue;
      let line = out[index + 1];
      if (line === undefined) continue;
      // Only the marker's row shifts its text right; the rest keep the padding.
      const start = index === 0 ? padding + markerCols : padding;
      for (const { target, targetIndex } of here) {
        const col = start + target.pos.col - segment.startCol;
        if (target.label !== "")
          line =
            replaceCell(
              line,
              col,
              blanked[targetIndex] ? " " : paintLeapLabel(target.label),
            ) ?? line;
      }
      out[index + 1] = line;
    }
    return out;
  }

  /**
   * Draw the mode marker, and report the columns it puts before the first
   * text row.
   */
  private paintMarker(lines: string[], width: number): [string[], number] {
    const mode = this.state.mode;
    const policy = this.options.labelSync?.[mode] ?? "mode";
    if (policy === "host") return [lines, 0];
    const paint = this.options.promptMarker;
    if (paint === null) return [lines, 0];
    const side = this.options.labelSide ?? DEFAULT_LABEL_SIDE;
    const taken = markerWidth(mode, width);
    const painted = paintMarker(lines, width, mode, paint, side);
    return [
      painted,
      side === "right" ? 0 : taken + (glyphPrefixCut ? PROMPT_GLYPH_WIDTH : 0),
    ];
  }

  /** Paint the search matches and, in a Visual mode, the selected cells. */
  private paintMarks(
    lines: string[],
    width: number,
    markerCols: number,
  ): string[] {
    const matcher = this.viewMatcher();
    const bounds = isVisualMode(this.state.mode)
      ? selectionBounds(this.state)
      : null;
    if (matcher === null && bounds === null) return lines;
    const maxPadding = Math.max(0, Math.floor((width - 1) / 2));
    const padding = Math.min(this.editor.getPaddingX?.() ?? 0, maxPadding);
    const offset = this.editor.scrollOffset ?? 0;
    const visible = this.editor.renderedVisibleLineCount ?? 0;
    const out = [...lines];
    // A line mode paints whole rows, so the wrap map only sizes the rows.
    const lineMode = this.state.mode === "visual-line";
    const rows = lines.slice(1, -1).map((line) => visibleWidth(line));
    const first = Math.max(0, (rows[0] ?? 0) - markerCols);
    const contWidth = Math.max(first, ...rows.slice(1));
    const layout = lineMode
      ? rows.map((_, index) => ({
          logicalLine: index,
          startCol: 0,
          length: 0,
        }))
      : this.editor.buildVisualLineMap?.(contWidth > 0 ? contWidth : width - 3);
    if (layout === undefined) return lines;
    // renderedVisibleLineCount under-reports while a line mode paints rows.
    const limit = lineMode ? layout.length : visible;
    for (let index = 0; index < limit; index++) {
      const segment = layout[offset + index];
      if (segment === undefined) continue;
      const marks = lineMode
        ? bounds !== null &&
          bounds.start.row <= segment.logicalLine &&
          segment.logicalLine <= bounds.end.row
          ? [
              {
                // Stop one space past the last character of the row.
                from: 0,
                to: rowTextEnd(out[index + 1] ?? "", index > 0 ? 1 : 0) + 1,
                kind: "selection" as const,
              },
            ]
          : []
        : this.marksOn(segment, bounds, matcher);
      if (marks.length === 0) continue;
      // The footer indents continuation rows by one space; keep it plain.
      const indent = index > 0 ? 1 : 0;
      out[index + 1] = paintPromptMarks(
        out[index + 1] ?? "",
        padding + indent,
        marks,
        lineMode ? 0 : segment.startCol,
        this.style,
      );
    }
    return out;
  }

  /** The matcher the prompt's rows paint with, or null when no highlight is on. */
  private viewMatcher(): SearchMatcher | null {
    const query = this.state.searchQuery;
    // INSERT is Pi's own: it edits the text without the prompt's state seeing
    // it, so which columns a match covers is unknown until NORMAL reads it back.
    if (
      this.state.mode === "insert" ||
      !this.state.searchHighlight ||
      query === null ||
      query === ""
    ) {
      return null;
    }
    return compileSearch(query, this.state.smartcase);
  }

  /** The runs a Visual selection and the search matches mark on one rendered row. */
  private marksOn(
    segment: VisualSegment,
    bounds: Bounds | null,
    matcher: SearchMatcher | null,
  ): PromptMark[] {
    const marks: PromptMark[] = [];
    if (bounds !== null) {
      const range = selectionColumns(this.state, bounds, segment);
      if (range !== null) marks.push({ ...range, kind: "selection" });
    }
    if (matcher === null) return marks;
    const row = segment.logicalLine;
    const text = this.state.lines[row] ?? "";
    const scope = this.state.searchScope;
    const cursor = this.state.cursor;
    for (const hit of matchesOnRow(
      this.state.lines,
      this.state.breaks,
      row,
      matcher,
      this.state.searchWholeWord,
    )) {
      if (scope !== null && !scopeHolds(scope, row, text, hit)) continue;
      const from = Math.max(hit.start, segment.startCol);
      const to = Math.min(hit.end, segment.startCol + segment.length);
      if (to <= from) continue;
      const current =
        cursor.row === row && cursor.col >= hit.start && cursor.col < hit.end;
      marks.push({ from, to, kind: current ? "matchCurrent" : "match" });
    }
    return marks;
  }

  /**
   * Paint the query into the bar itself, for a TUI that keeps no layout frame
   * to put the box above it: the box starts flush with the bar's top rule and
   * overlaps the text, rather than lifting anything it holds.
   */
  private paintQuery(
    lines: string[],
    width: number,
    prompt: SearchPrompt,
  ): string[] {
    return searchBox(
      lines,
      width,
      this.queryLine(prompt),
      1 + prompt.cursor,
      this.queryStyle(),
      this.result(prompt),
      "flush",
    );
  }

  /**
   * Show the box on the rows above the bar while the query is up, and take it
   * down when the query ends. A TUI with no layout frame to place it, or no
   * overlay, gets the in-bar box instead.
   */
  private syncSearchBox(): void {
    const open = this.state.prompt !== null;
    if (open === (this.searchOverlay !== null)) return;
    if (!open) {
      this.hideSearchBox();
      return;
    }
    const tui = this.editor.tui;
    if (tui?.showOverlay === undefined) return;
    if (hostRect(tui, this.editor) === undefined) return;
    // Non-capturing: the box draws over the transcript and the keyboard stays
    // on Pi's editor, so the query keeps taking the keys.
    const options: Record<string, unknown> = { nonCapturing: true };
    this.searchBoxOptions = options;
    this.searchOverlay = tui.showOverlay(new SearchBoxView(this), options);
    this.placeSearchBox();
  }

  /** Take the box down, leaving the frame to Pi again. */
  hideSearchBox(): void {
    this.searchOverlay?.hide();
    this.searchOverlay = null;
    this.searchBoxOptions = null;
  }

  /**
   * Size and place the box on the last rows above the prompt bar, before a
   * frame: it ends where the bar begins, so no row is left between them.
   */
  private placeSearchBox(): void {
    const options = this.searchBoxOptions;
    const tui = this.editor.tui;
    if (options === null || tui === undefined) return;
    const rect = hostRect(tui, this.editor);
    const box = this.boxFrame();
    if (rect === undefined || box === null) return;
    options.width = box.width;
    options.row = Math.max(0, rect.y - box.rows.length);
    options.col = Math.max(0, rect.x + rect.width - box.width - box.margin);
  }

  /** The box for the query as it stands, as the overlay component draws it. */
  boxFrame(): SearchBoxFrame | null {
    const prompt = this.state.prompt;
    const columns = this.editor.tui?.terminal?.columns ?? 0;
    if (prompt === null || columns < 1) return null;
    return searchBoxFrame(
      columns,
      this.queryLine(prompt),
      1 + prompt.cursor,
      this.queryStyle(),
      this.result(prompt),
    );
  }

  private queryOwnsCursor(): boolean {
    return !!(
      this.editor.focused && this.editor.tui?.getShowHardwareCursor?.()
    );
  }

  private queryStyle(): PaintStyle {
    return this.queryOwnsCursor() ? withCursorMarker(this.style) : this.style;
  }

  /** The query as vim's command line spells it, `/` or `?` first. */
  private queryLine(prompt: SearchPrompt): string {
    return `${this.state.searchForward ? "/" : "?"}${prompt.input}`;
  }

  /** What the query typed so far matches, for the faint count in the box. */
  private result(prompt: SearchPrompt): string {
    if (prompt.input === "") return "";
    const { index, count } = searchCount(
      this.state.lines,
      this.state.cursor,
      prompt.input,
      this.state.searchWholeWord,
      this.state.smartcase,
      this.state.breaks,
      this.state.searchScope,
    );
    if (count === 0) return "No matches";
    return index === 0 ? "" : `${index}/${count}`;
  }

  /** Keep the keys that made a change, or drop the ones a motion left. */
  private noteChange(before: string): void {
    if (this.replaying) return;
    if (this.piCleared()) {
      this.pendingRecord = [];
      return;
    }
    if (this.suppressRecord) {
      this.suppressRecord = false;
      this.pendingRecord = [];
      return;
    }
    if (this.editor.getText() !== before) {
      this.lastChange = this.pendingRecord;
      this.pendingRecord = [];
      this.recordChange(this.state.cursor);
      return;
    }
    if (isIdle(this.state)) this.pendingRecord = [];
  }

  /** Pick up text or a caret Pi changed behind NORMAL's back. */
  private syncFromEditor(): void {
    if (!isIdle(this.state)) return;
    const text = this.editor.getText();
    const cursor = this.editor.getCursor();
    if (
      text === this.state.lines.join("\n") &&
      cursor.line === this.state.cursor.row &&
      cursor.col === this.state.cursor.col
    ) {
      // The text is the state's own -- a put wrote both -- but the rows it
      // fills belong to the editor's layout, and a put grows the prompt
      // without the text here changing. Read them again before the keys that
      // measure a page read a stale window.
      this.state = setHeight(this.state, this.height());
      return;
    }
    this.state = this.readState("normal");
  }

  /** `.` repeats the last change, which INSERT runs as `<C-o>.` does. */
  private repeatChange(count: number): State {
    const mode = this.state.mode;
    if (mode !== "insert" && mode !== "replace") return this.replay(count);
    const typing = this.insertRecord;
    const original = this.replaceOriginal;
    // The change starts with a NORMAL command, so it runs from a caret on a
    // character; INSERT then goes on from where the repeat left the caret.
    const placed = place(
      { ...this.state, mode: "normal" },
      this.state.lines,
      this.state.cursor,
    );
    this.state = placed;
    this.writeCursor(placed.cursor);
    const next = this.replay(count);
    this.insertRecord = typing;
    this.replaceOriginal = original;
    this.state = { ...next, mode };
    this.writeCursor(this.state.cursor);
    return this.state;
  }

  /** Replay the last change at the cursor, count times, as `.` does. */
  private replay(count: number): State {
    const record = this.lastChange;
    // A `.` bound in INSERT can sit in the change it replays; one replay at a
    // time keeps that from recursing.
    if (record === null || this.replaying) return this.state;
    this.replaying = true;
    for (let step = 0; step < count; step++) {
      for (const chunk of record) this.handleInput(chunk);
      // The change's own keys end in INSERT, and the key that ends it may be
      // rebound or unbound: the replay ends it the way it was recorded.
      if (this.state.mode === "insert" || this.state.mode === "replace") {
        this.finishInsert();
      }
    }
    this.replaying = false;
    this.lastChange = record;
    this.suppressRecord = true;
    return this.state;
  }

  /** Whether a normal-mode token would fall through the keymap untouched. */
  private unhandled(token: string): boolean {
    const state = this.state;
    if (state.mode === "search") return false;
    if (!isIdle(state)) return false;
    if (/^[0-9]$/.test(token)) return false;
    const keymap = promptKeymap(this.options.keys, state.mode);
    return !(keymap.actions.has(token) || keymap.prefixes.has(token));
  }

  /** `r<char>`: replace the character under the cursor, count times. */
  private replaceChars(token: string): void {
    const char = typedChar(token);
    const count = this.state.replaceWaiting ?? 1;
    const clean = { ...this.state, replaceWaiting: null };
    if (char === null) {
      this.state = clean;
      return;
    }
    if (isVisualMode(clean.mode)) {
      const next = replaceSelectedChars(clean, char);
      this.setState(next);
      this.writeState(next);
      return;
    }
    const row = clean.cursor.row;
    const line = clean.lines[row] ?? "";
    let col = clean.cursor.col;
    let text = line;
    for (let step = 0; step < count; step++) {
      if (col >= text.length) break;
      const end = this.graphemeEnd(text, col);
      text = text.slice(0, col) + char + text.slice(end);
      col += char.length;
    }
    const lines = [...clean.lines];
    lines[row] = text;
    this.state = move(
      { ...clean, lines },
      { row, col: Math.max(0, Math.min(col - 1, text.length - 1)) },
    );
    this.writeState(this.state);
  }

  /** Write an edit's lines and put the editor's cursor where the state has it. */
  private writeState(state: State): void {
    const text = state.lines.join("\n");
    if (this.editor.getText() !== text) {
      this.pushUndo();
      this.replaceLines(state.lines);
    }
    this.writeCursor(state.cursor);
  }

  /** Put `lines` in the editor without letting Pi reset the cursor. */
  private replaceLines(lines: readonly string[]): void {
    const store = this.editor.state;
    if (store === undefined) return;
    store.lines = [...(lines.length === 0 ? [""] : lines)];
    this.editor.onChange?.(store.lines.join("\n"));
  }

  /** Push the editor's undo snapshot before an edit. */
  private pushUndo(): void {
    this.editor.pushUndoSnapshot?.();
    if (!this.redoing) this.redoStack = [];
  }

  private writeCursor(at: Pos): void {
    const store = this.editor.state;
    if (store === undefined) return;
    store.cursorLine = clamp(at.row, 0, Math.max(0, store.lines.length - 1));
    this.editor.setCursorCol?.(
      clamp(at.col, 0, (store.lines[store.cursorLine] ?? "").length),
    );
  }

  /** `I` or `A` over a block: type once, and the text goes on every row. */
  private beginBlockInsert(state: State, left: boolean): State {
    const bounds = selectionBounds(state);
    if (bounds === null) return leaveVisual(state);
    const col = left ? bounds.start.col : bounds.end.col + 1;
    return this.startBlockInsert(state, bounds.start.row, bounds.end.row, col);
  }

  /** `c` or `s` over a block: type once where the rectangle was. */
  private beginBlockChange(state: State): State {
    const bounds = selectionBounds(state);
    if (bounds === null) return leaveVisual(state);
    const cleared = deleteBlock(leaveVisual(state), bounds);
    return this.startBlockInsert(
      cleared,
      bounds.start.row,
      bounds.end.row,
      bounds.start.col,
    );
  }

  /** Start typing once for rows `start` through `end`, at `col` on each. */
  private startBlockInsert(
    state: State,
    start: number,
    end: number,
    col: number,
  ): State {
    const targets: Array<{ row: number; col: number }> = [];
    for (let row = start; row <= end; row++) {
      const length = state.lines[row]?.length ?? 0;
      targets.push({ row, col: Math.min(col, length) });
    }
    this.blockInsert = { targets, original: [...state.lines] };
    const first = targets[0];
    return {
      ...leaveVisual(state),
      mode: "insert",
      cursor: { row: first.row, col: first.col },
    };
  }

  /** Drop the undo entries a block's typing added after its one undo step. */
  private collapseBlockUndo(): void {
    const keep = this.blockUndoKeep;
    this.blockUndoKeep = null;
    const stack = editorUndo(this.editor);
    if (keep === null || stack === undefined) return;
    while (stack.length > keep) stack.pop();
  }

  /** Start an insert command: write the text it changed, then type where it says. */
  private beginInsert(state: State): void {
    const block = this.blockInsert !== null;
    const before = block ? this.undoDepth() : 0;
    if (!this.replaying) {
      // A search that returns to INSERT goes on with the change it left: the
      // query's keys are not text that change typed.
      const returning = this.state.prompt?.returnTo === "insert";
      if (!returning) this.insertRecord = this.pendingRecord;
      this.pendingRecord = [];
      this.redoStack = [];
    }
    this.writeState({ ...state, mode: "normal" });
    // A block's typing may coalesce with the insert before it, so keep a
    // snapshot of the text it started from even when nothing was written yet.
    if (block && this.undoDepth() === before) {
      this.editor.pushUndoSnapshot?.();
    }
    this.setState(state);
    // Pi repaints on the next frame and may leave the hardware cursor as it
    // is, so ask for the shape the new mode wants right away.
    this.syncCursorShape();
    this.blockUndoKeep = block ? this.undoDepth() : null;
    this.replaceOriginal =
      state.mode === "replace"
        ? [...(this.editor.state?.lines ?? state.lines)]
        : [];
  }

  /** Entries Pi's undo stack holds now. */
  private undoDepth(): number {
    return editorUndo(this.editor)?.length ?? 0;
  }

  /** Build the vim state from what the editor holds now, keeping the session's marks. */
  private readState(mode: "normal" | "insert" | "replace" = "normal"): State {
    const lines = this.editor.getText().split("\n");
    const cursor = this.editor.getCursor();
    const at = {
      row: clamp(cursor.line, 0, Math.max(0, lines.length - 1)),
      col: clamp(cursor.col, 0, (lines[cursor.line] ?? "").length),
    };
    const height = this.height();
    if (this.state === undefined) {
      const base = createState(lines, {
        height,
        follow: false,
        smartcase: this.options.smartcase,
      });
      return { ...base, cursor: at, mode, breaks: [], pad: 0 };
    }
    return {
      ...this.state,
      lines,
      breaks: [],
      cursor: at,
      mode,
      wantCol: null,
      count: null,
      pending: [],
      operator: null,
      operatorKeys: [],
      charWaiting: null,
      replaceWaiting: null,
      markWaiting: null,
      objectKeys: [],
      height,
      top: 0,
      following: false,
    };
  }

  /** Rows Pi's prompt shows, so `ctrl+d` and `H`/`M`/`L` move by a screen. */
  private height(): number {
    const shown = this.editor.renderedVisibleLineCount ?? 0;
    if (shown > 0) return shown;
    const rows = this.editor.tui?.terminal?.rows ?? 0;
    return Math.max(1, Math.floor(rows * 0.3));
  }

  /**
   * `j` or `k` with no line left in its direction: step Pi's prompt history,
   * as its own arrows do past the first and last line of the bar. Pi keeps the
   * prompt being edited as the draft, so stepping forward again puts it back.
   */
  private historyStep(direction: 1 | -1): State {
    this.editor.navigateHistory(direction);
    // History is not the prompt's own text changing: `.` does not repeat the
    // step and the change list keeps the edits it had.
    this.suppressRecord = true;
    return this.readState("normal");
  }

  /** `gj`/`gk` and `g0`/`g$`: move by screen row, not logical line. */
  private displayMove(
    state: State,
    action: "displayDown" | "displayUp" | "displayLineStart" | "displayLineEnd",
    count: number,
  ): State | null {
    const layout = this.editor.buildVisualLineMap?.(
      this.editor.lastWidth ?? 80,
    );
    if (layout === undefined) return null;
    const index = visualIndex(layout, state.cursor);
    if (index < 0) return null;
    const segment = layout[index];
    if (action === "displayLineStart") {
      return move(state, {
        row: segment.logicalLine,
        col: segment.startCol,
      });
    }
    if (action === "displayLineEnd") {
      return move(state, {
        row: segment.logicalLine,
        col: segment.startCol + Math.max(0, segment.length - 1),
      });
    }
    const step = action === "displayDown" ? count : -count;
    const targetIndex = clamp(index + step, 0, layout.length - 1);
    if (targetIndex === index) return state;
    const target = layout[targetIndex];
    const offset = state.cursor.col - segment.startCol;
    const last = Math.max(0, target.length - 1);
    return move(state, {
      row: target.logicalLine,
      col: target.startCol + clamp(offset, 0, last),
    });
  }

  /** Keep the cell a change was made at, dropping any newer ones. */
  private recordChange(at: Pos): void {
    if (this.replaying) return;
    const current = this.changes[this.changeIndex];
    if (
      current !== undefined &&
      current.row === at.row &&
      current.col === at.col
    ) {
      return;
    }
    this.changes.splice(this.changeIndex + 1);
    this.changes.push(at);
    if (this.changes.length > 100) this.changes.shift();
    this.changeIndex = this.changes.length - 1;
  }

  /** `g;` and `g,`: step the change list older or newer, `count` times. */
  private changeJump(state: State, step: 1 | -1, count: number): State {
    if (this.changes.length === 0) {
      this.options.notify("Change list is empty", "warning");
      return state;
    }
    let index = this.changeIndex;
    for (let done = 0; done < count; done++) {
      const next = index + step;
      if (next < 0 || next >= this.changes.length) {
        this.options.notify(
          step < 0 ? "At start of change list" : "At end of change list",
          "warning",
        );
        break;
      }
      index = next;
    }
    this.changeIndex = index;
    const at = this.changes[index];
    const row = clamp(at.row, 0, lastRow(state));
    const col = clampCol(state, row, at.col);
    return move(state, { row, col });
  }

  /** Take back the last change, keeping it for redo. */
  private undo(): State {
    this.redoStack.push({
      lines: [...this.state.lines],
      cursor: { line: this.state.cursor.row, col: this.state.cursor.col },
    });
    this.editor.undo?.();
    this.setState(this.readState("normal"));
    this.writeCursor(this.state.cursor);
    this.suppressRecord = true;
    return this.state;
  }

  /** Put back the change the last undo took away. */
  private redo(): State {
    const snapshot = this.redoStack.pop();
    if (snapshot === undefined) return this.state;
    const state = this.readState("normal");
    const row = clamp(
      snapshot.cursor.line,
      0,
      Math.max(0, snapshot.lines.length - 1),
    );
    const col = clampCol({ lines: snapshot.lines }, row, snapshot.cursor.col);
    this.redoing = true;
    // Pi's own undo holds the restored text, so writeState must not push a
    // snapshot: that would clear the redo stack and leave the text stale.
    this.writeState({
      ...state,
      lines: [...snapshot.lines],
      cursor: { row, col },
    });
    this.state = { ...state, lines: [...snapshot.lines], cursor: { row, col } };
    this.redoing = false;
    this.suppressRecord = true;
    return this.state;
  }

  /** Where an asynchronous put puts its text, and how it gets there. */
  private async put(
    register: Register | null,
    after: boolean,
    count: number,
    at: Pos,
    source: State,
    keys: string[] | null,
  ): Promise<void> {
    await this.clipboardWrite;
    const clipboard = await this.options.readClipboard();
    const kept = lastRegister() ?? register;
    const text = clipboard ?? kept?.text ?? null;
    if (text === null || text === "") {
      this.options.notify("Nothing to paste", "warning");
      return;
    }
    this.putTextAt(registerOf(text, kept), after, count, at, source, keys);
  }

  /**
   * Put `register` at `at` `count` times over, replacing the selection when a
   * Visual mode is on.
   *
   * @param source - The state the put was asked for; an asynchronous read
   *   applies to it, not to whatever a later key left behind.
   * @param keys - The put's keys for `.`, or null when it should not be repeated.
   */
  private putTextAt(
    register: Register,
    after: boolean,
    count: number,
    at: Pos,
    source: State = this.state,
    keys: string[] | null = null,
  ): void {
    if (
      source !== this.state &&
      this.editor.getText() !== source.lines.join("\n")
    ) {
      this.options.notify("Prompt changed before the paste landed", "warning");
      return;
    }
    const base = source.mode.startsWith("visual")
      ? { ...source, cursor: at, anchor: source.anchor }
      : { ...source, cursor: at };
    const bounds = selectionBounds(base);
    let next: State;
    if (bounds === null) {
      next = putRegister(base, register, after, count);
    } else {
      const removed = selectedRegister(base, bounds);
      const left = leaveVisual(base);
      // Both visual puts replace what the selection covers, so a block removes
      // its rectangle rather than one run of characters across its rows.
      const cleared = bounds.linewise
        ? deleteRows(left, bounds.start.row, bounds.end.row)
        : bounds.block
          ? deleteBlock(left, bounds)
          : deleteChars(left, bounds.start, bounds.end);
      // Both visual puts put the text where the selection began. Deleting leaves
      // the cursor on the last character before it, which clamping drops when
      // the selection reached the end of the line; the start itself still says
      // where the text goes, so it keeps the space the selection followed.
      const target = { ...cleared, cursor: bounds.start };
      const put = registerForSelection(register, bounds);
      next = bounds.block
        ? putOnBlockRows(target, put, count, bounds)
        : putRegister(target, put, false, count);
      // Vim's Visual `p` leaves the text it replaced in the unnamed register,
      // so a later put can reach it; Visual `P` leaves the register alone. The
      // clipboard is where a put reads that register from, so the text goes
      // there too.
      if (after) {
        keepRegister(removed.text, removed.shape);
        this.effects.copy(removed.text);
        next = { ...next, register: removed };
      }
    }
    this.setState(next);
    this.writeState(next);
    this.editor.tui?.requestRender?.();
    if (!this.replaying) {
      this.recordChange(next.cursor);
      if (keys !== null) this.lastChange = keys;
    }
  }

  /** A paste from the transcript lands where this prompt's cursor stands. */
  paste(register: Register, after: boolean, count: number): void {
    const at = { row: this.state.cursor.row, col: this.state.cursor.col };
    this.putTextAt(register, after, count, at);
  }

  /** Take the put's keys for `.`; null while a replay records nothing. */
  private captureChange(): string[] | null {
    if (this.replaying) return null;
    const keys = this.pendingRecord;
    this.pendingRecord = [];
    return keys;
  }

  private readonly effects: ActionEffects = {
    close: () => {},
    interrupt: () => this.options.interrupt(),
    leave: (request) => this.options.leave(request),
    notify: (text) => this.options.notify(text, "warning"),
    copy: (text) => {
      this.clipboardWrite = this.clipboardWrite
        .then(() => this.options.copy(text))
        .catch(() => {
          this.options.notify("Copy failed", "warning");
        });
    },
    paste: (register, after, count) => {
      const keys = this.captureChange();
      const source = this.state;
      const at = { row: source.cursor.row, col: source.cursor.col };
      void this.put(register, after, count, at, source, keys).catch(() => {
        this.options.notify("Paste failed", "warning");
      });
    },
    open: (target) => {
      void this.options.open(target, this.editor.tui).catch(() => {
        this.options.notify("Open failed", "warning");
      });
    },
    fold: () => {},
    foldAll: () => {},
  };
}

/* The prompt's editing table. It shares the reader's state, motions, objects
 * and search; only the edits are new. */

/** What the prompt's edits need from the session they run in. */
interface PromptHooks {
  /** Columns `>` and `<` shift a row by. */
  readonly shiftwidth: number;
  /** Columns `gq` and `gw` wrap prose to. */
  readonly textwidth: number;
  /** Whether new lines and line changes preserve Markdown-aware indentation. */
  readonly smartindent: boolean;
  /** Record a blank row whose whitespace was seeded by smartindent. */
  noteAutoIndent(row: number): void;
  /** Whether `c`, `C` and `x` store the text they remove. */
  readonly changeWritesRegister: boolean;
  /** Take the editor back one change. */
  undo(): State;
  /** Put back the change the last undo took away. */
  redo(): State;
  /** Replay the last change at the cursor. */
  repeat(state: State, count: number): State;
  /** Start a Visual-block insert, left of the block or right of it. */
  insertBlock(state: State, left: boolean): State;
  /** Start typing once for every row of a block, in place of its rectangle. */
  changeBlock(state: State): State;
  /** Where INSERT last stopped, or null before the first one. */
  lastInsert(): Pos | null;
  /** Go `count` entries older or newer in the change list. */
  changeJump(state: State, step: 1 | -1, count: number): State;
  /** A screen-row motion; null when Pi's layout is unknown. */
  displayMove(
    state: State,
    action: "displayDown" | "displayUp" | "displayLineStart" | "displayLineEnd",
    count: number,
  ): State | null;
  /** Pi's previous (-1) or next (1) prompt, when the cursor is at that edge. */
  historyStep(direction: 1 | -1): State;
  /** Submit the bar to Pi, as its own submit key does. */
  submit(): State;
  /** Queue the bar as a follow-up message, as Pi's follow-up key does. */
  followUp(): State;
}

/** Remember the characters a plain edit takes, before taking them. */
function rememberChars(
  state: State,
  effects: ActionEffects,
  start: Pos,
  end: Pos,
): State {
  return keepRange(state, effects, { start, end, linewise: false });
}

/** Remember whole rows an edit takes, before taking them. */
function rememberRows(
  state: State,
  effects: ActionEffects,
  start: number,
  end: number,
): State {
  return keepRange(state, effects, {
    start: { row: start, col: 0 },
    end: { row: end, col: 0 },
    linewise: true,
  });
}

/** Remember a Visual selection before an edit replaces or removes it. */
/** The actions `vimify.opts.changeWritesRegister` gates: vim's `c`, `C`, `x`. */
const CHANGE_ACTIONS: ReadonlySet<Action> = new Set([
  "change",
  "changeToEnd",
  "deleteChar",
]);

/**
 * Whether `action` stores its text in the register. The black-hole register
 * never writes, and `changeWritesRegister` off drops the change family.
 */
function registerWrites(
  state: State,
  action: Action,
  changeWritesRegister: boolean,
): boolean {
  if (state.registerName === "_") return false;
  return !CHANGE_ACTIONS.has(action) || changeWritesRegister;
}

function rememberSelection(state: State, effects: ActionEffects): State {
  const bounds = selectionBounds(state);
  if (bounds === null) return state;
  const kept = selectedRegister(state, bounds);
  keepRegister(kept.text, kept.shape);
  effects.copy(kept.text);
  return { ...state, register: kept };
}

/** Put the range on the prompt's register, as a delete or change does. */
function keepRange(
  state: State,
  effects: ActionEffects,
  range: OperatorRange,
): State {
  const kept: Register = range.linewise
    ? {
        text: linewiseRegister(state, range.start.row, range.end.row),
        shape: "line",
      }
    : {
        text: rangeText(state.lines, state.breaks, range.start, range.end),
        shape: "char",
      };
  keepRegister(kept.text, kept.shape);
  effects.copy(kept.text);
  return { ...state, register: kept };
}

/** The text of whole rows, in the shape a linewise put reads. */
function linewiseRegister(state: State, start: number, end: number): string {
  return `${rowsText(state, start, end).replace(FINAL_NEWLINE, "")}\n`;
}

/** The prompt's own actions: its editing keys; the rest run from their definitions. */
function promptRunner(hooks: PromptHooks): ZoneRunner {
  return (state, action, effects, count) =>
    runEdit(state, action, effects, count ?? 1, hooks);
}

/**
 * The prompt's operator: yank, delete, change, shift or reformat the range it
 * found.
 */
function promptOperator(hooks: PromptHooks): OperatorApplier {
  return (state, effects, action, range) => {
    if (range === null) {
      effects.notify(nothingTo(action));
      return clearOperator(state);
    }
    return applyOperator(state, effects, action, range, hooks);
  };
}

/** Apply one operator to the range it found. */
function applyOperator(
  state: State,
  effects: ActionEffects,
  action: Action,
  range: OperatorRange,
  hooks: PromptHooks,
): State {
  const skipRegister = !registerWrites(
    state,
    action,
    hooks.changeWritesRegister,
  );
  if (action === "yank") {
    if (skipRegister) return clearOperator(state);
    return range.linewise
      ? copyRows(state, effects, range.start.row, range.end.row)
      : copyRange(state, effects, range.start, range.end);
  }
  if (action === "delete" || action === "change") {
    const kept = skipRegister
      ? clearOperator(state)
      : keepRange(state, effects, range);
    if (action === "delete") {
      return range.linewise
        ? deleteRows(kept, range.start.row, range.end.row)
        : deleteChars(kept, range.start, range.end);
    }
    return range.linewise
      ? changeRows(kept, range.start.row, range.end.row, hooks)
      : changeChars(kept, range.start, range.end);
  }
  if (action === "lowerCase" || action === "upperCase") {
    return transformRange(state, range, action === "lowerCase");
  }
  if (action === "reflow" || action === "reflowKeep") {
    return reflowRange(state, range, hooks.textwidth);
  }
  // A shift takes whole rows, whatever motion or object found the range.
  if (action === "indentLine" || action === "outdentLine") {
    return indentRange(
      clearOperator(state),
      range.start.row,
      range.end.row,
      action === "indentLine" ? 1 : -1,
      hooks.shiftwidth,
    );
  }
  return clearOperator(state);
}

/** What an operator says when its motion found nothing to cover. */
function nothingTo(action: Action): string {
  switch (action) {
    case "yank":
      return "Nothing to yank";
    case "indentLine":
      return "Nothing to indent";
    case "outdentLine":
      return "Nothing to outdent";
    default:
      return "Nothing to change";
  }
}

/**
 * Run an editing action the reader has no case for.
 *
 * @returns The next state, or undefined when the action belongs to the reader.
 */
function runEdit(
  state: State,
  action: Action,
  effects: ActionEffects,
  count: number,
  hooks: PromptHooks,
): State | undefined {
  switch (action) {
    case "displayDown":
    case "displayUp":
    case "displayLineStart":
    case "displayLineEnd": {
      const moved = hooks.displayMove(state, action, count);
      if (moved !== null) return moved;
      return runAction(state, action, effects, count);
    }
    case "downOrNextPrompt":
    case "upOrPrevPrompt": {
      const moved = runAction(state, action, effects, count);
      // Only a bare key on the line it cannot move off asks for the next or
      // previous prompt: a count, or a selection being extended, is a motion.
      if (
        count > 1 ||
        state.mode !== "normal" ||
        moved.cursor.row !== state.cursor.row
      ) {
        return moved;
      }
      return hooks.historyStep(action === "downOrNextPrompt" ? 1 : -1);
    }
    case "insertBefore":
      return insertAt(state, state.cursor);
    case "insertAfter":
      return insertAt(state, afterCursor(state));
    case "insertLineStart":
      return state.mode === "visual-block"
        ? hooks.insertBlock(state, true)
        : insertAt(state, firstNonBlank(state, state.cursor.row));
    case "insertLineBeginning":
      return insertAt(state, { row: state.cursor.row, col: 0 });
    case "insertLast": {
      const last = hooks.lastInsert();
      if (last === null) return insertAt(state, state.cursor);
      const row = clamp(last.row, 0, lastRow(state));
      return insertAt(state, {
        row,
        col: clamp(last.col, 0, lineLength(state, row)),
      });
    }
    case "insertLineEnd":
      return state.mode === "visual-block"
        ? hooks.insertBlock(state, false)
        : insertAt(state, {
            row: state.cursor.row,
            col: lineLength(state, state.cursor.row),
          });
    case "openBelow":
      if (isVisualMode(state.mode))
        return runAction(state, "swapEnds", effects);
      return openLine(state, state.cursor.row + 1, hooks);
    case "openBelowNormal":
      return openLineNormal(state, state.cursor.row + 1);
    case "openAbove":
      if (isVisualMode(state.mode))
        return runAction(state, "swapSides", effects);
      return openLine(state, state.cursor.row, hooks);
    case "openAboveNormal":
      return openLineNormal(state, state.cursor.row);
    case "replaceMode":
      return { ...state, mode: "replace", cursor: state.cursor };
    case "delete":
      return isVisualMode(state.mode)
        ? deleteSelection(rememberSelection(state, effects))
        : clearOperator(state);
    case "change":
      return isVisualMode(state.mode)
        ? changeSelection(
            registerWrites(state, action, hooks.changeWritesRegister)
              ? rememberSelection(state, effects)
              : state,
            hooks,
          )
        : clearOperator(state);
    case "deleteChar": {
      if (isVisualMode(state.mode))
        return deleteSelection(rememberSelection(state, effects));
      const end = targetAfter(state, count - 1);
      const kept = registerWrites(state, action, hooks.changeWritesRegister)
        ? rememberChars(state, effects, state.cursor, end)
        : state;
      return deleteChars(kept, state.cursor, end);
    }
    case "deleteCharBackward": {
      const end = previousPos(state, state.cursor);
      // The character before a column-0 cursor sits on the row above, which `X`
      // never reaches: it deletes nothing rather than joining the rows.
      if (end === null || end.row !== state.cursor.row) return state;
      let at = end;
      for (let step = 1; step < count; step++) {
        if (at.col === 0) break;
        at = previousPos(state, at) ?? at;
      }
      return deleteChars(rememberChars(state, effects, at, end), at, end);
    }
    case "substitute": {
      if (isVisualMode(state.mode))
        return changeSelection(rememberSelection(state, effects), hooks);
      const end = targetAfter(state, count - 1);
      return changeChars(
        rememberChars(state, effects, state.cursor, end),
        state.cursor,
        end,
      );
    }
    case "substituteLine": {
      const end = state.cursor.row + count - 1;
      return changeRows(
        rememberRows(state, effects, state.cursor.row, end),
        state.cursor.row,
        end,
        hooks,
      );
    }
    case "surroundVisual": {
      const bounds = selectionBounds(state);
      if (bounds === null) return leaveVisual(state);
      return {
        ...state,
        surround: {
          action: "visual",
          count,
          range: {
            start: bounds.start,
            end: bounds.end,
            linewise: bounds.linewise,
          },
          target: null,
          pending: [],
        },
      };
    }
    case "changeToEnd": {
      const end = {
        row: state.cursor.row,
        col: lineLength(state, state.cursor.row),
      };
      const kept = registerWrites(state, action, hooks.changeWritesRegister)
        ? rememberChars(state, effects, state.cursor, end)
        : state;
      return changeChars(kept, state.cursor, end);
    }
    case "deleteToEnd": {
      const end = {
        row: state.cursor.row,
        col: lineLength(state, state.cursor.row),
      };
      return deleteChars(
        rememberChars(state, effects, state.cursor, end),
        state.cursor,
        end,
      );
    }
    case "replaceChar":
      return { ...state, replaceWaiting: count };
    case "toggleCase":
      return isVisualMode(state.mode)
        ? caseSelection(state, null)
        : toggleChar(state, count);
    case "join":
      return isVisualMode(state.mode)
        ? joinSelection(state)
        : joinLines(state, count);
    case "indentLine":
      return isVisualMode(state.mode)
        ? indentSelection(state, 1, hooks.shiftwidth)
        : indentRange(
            state,
            state.cursor.row,
            state.cursor.row + count - 1,
            1,
            hooks.shiftwidth,
          );
    case "outdentLine":
      return isVisualMode(state.mode)
        ? indentSelection(state, -1, hooks.shiftwidth)
        : indentRange(
            state,
            state.cursor.row,
            state.cursor.row + count - 1,
            -1,
            hooks.shiftwidth,
          );
    case "lowerCase":
      return isVisualMode(state.mode)
        ? caseSelection(state, true)
        : startCaseOperator(state, "lowerCase", count);
    case "upperCase":
      return isVisualMode(state.mode)
        ? caseSelection(state, false)
        : startCaseOperator(state, "upperCase", count);
    case "reflow":
    case "reflowKeep":
      return isVisualMode(state.mode)
        ? reflowSelection(state, effects, hooks.textwidth)
        : startReflowOperator(state, action, count);
    case "undo":
      return isVisualMode(state.mode)
        ? caseSelection(state, true)
        : hooks.undo();
    case "redo":
      return hooks.redo();
    case "repeatChange":
      return hooks.repeat(state, count);
    case "changeOlder":
      return hooks.changeJump(state, -1, count);
    case "changeNewer":
      return hooks.changeJump(state, 1, count);
    case "increment":
      return applyIncrement(state, count, 1n);
    case "decrement":
      return applyIncrement(state, count, -1n);
    case "cancel":
      return isVisualMode(state.mode)
        ? leaveVisual(state)
        : { ...state, pending: [], count: null };
    case "submit":
      return hooks.submit();
    case "followUp":
      return hooks.followUp();
    default:
      return undefined;
  }
}

const lineLength = (state: State, row: number): number =>
  state.lines[row]?.length ?? 0;

/** The position after the cursor's character, or the line end. */
function afterCursor(state: State): Pos {
  const length = lineLength(state, state.cursor.row);
  return {
    row: state.cursor.row,
    col: Math.min(state.cursor.col + 1, length),
  };
}

/** The character `steps` to the right of the cursor, stopping at the line end. */
function targetAfter(state: State, steps: number): Pos {
  const length = lineLength(state, state.cursor.row);
  return {
    row: state.cursor.row,
    col: Math.min(
      state.cursor.col + Math.max(0, steps),
      Math.max(0, length - 1),
    ),
  };
}

/** The character before `pos`, crossing a line break into the row above. */
function previousPos(state: State, pos: Pos): Pos | null {
  if (pos.col > 0) return { row: pos.row, col: pos.col - 1 };
  if (pos.row === 0) return null;
  const row = pos.row - 1;
  return { row, col: Math.max(0, lineLength(state, row) - 1) };
}

/** Put the prompt in a mode that types at `at`, after writing any lines it changed. */
function insertAt(state: State, at: Pos): State {
  return { ...state, mode: "insert", cursor: at, wantCol: null };
}

/** Open a new row at `row` and type on it, indenting when `smartindent` is on. */
function openLine(state: State, row: number, hooks: PromptHooks): State {
  const lines = [...state.lines];
  lines.splice(row, 0, "");
  let indent = "";
  if (hooks.smartindent) {
    const carried = leadingIndent(state.lines[state.cursor.row] ?? "");
    indent = smartIndent(lines, row, hooks.shiftwidth, carried);
    lines[row] = indent;
    if (indent !== "") hooks.noteAutoIndent(row);
  }
  const at = insertAt(state, { row, col: indent.length });
  return { ...at, lines, cursor: { row, col: indent.length } };
}

/** Open a row like `openLine`, but keep NORMAL so the leader binds stay put. */
function openLineNormal(state: State, row: number): State {
  const lines = [...state.lines];
  lines.splice(row, 0, "");
  return { ...state, lines, cursor: { row, col: 0 } };
}

/** Remove `start` through `end` as characters, keeping the rows around them. */
function deleteChars(state: State, start: Pos, end: Pos): State {
  const [from, to] = ordered(start, end);
  const lines = [...state.lines];
  const startLine = lines[from.row] ?? "";
  const endLine = lines[to.row] ?? "";
  if (from.row === to.row) {
    lines[from.row] = startLine.slice(0, from.col) + endLine.slice(to.col + 1);
  } else {
    lines.splice(
      from.row,
      to.row - from.row + 1,
      startLine.slice(0, from.col) + endLine.slice(to.col + 1),
    );
  }
  return place(state, lines, from);
}

/** Delete the characters and start typing where they were. */
function changeChars(state: State, start: Pos, end: Pos): State {
  const [from] = ordered(start, end);
  const edited = deleteChars(state, start, end);
  return { ...edited, mode: "insert", cursor: from, wantCol: null };
}

/** Remove whole rows, leaving one empty row when every row goes. */
function deleteRows(state: State, start: number, end: number): State {
  const [from, to] = orderedRows(state, start, end);
  const lines = [...state.lines];
  lines.splice(from, to - from + 1);
  if (lines.length === 0) lines.push("");
  const row = clamp(from, 0, lines.length - 1);
  return place(state, lines, firstNonBlank({ ...state, lines }, row));
}

/** Clear whole rows into one row and start typing on it, preserving indent when `smartindent` is on. */
function changeRows(
  state: State,
  start: number,
  end: number,
  hooks: PromptHooks,
): State {
  const [from, to] = orderedRows(state, start, end);
  const original = state.lines[from] ?? "";
  const lines = [...state.lines];
  lines.splice(from, to - from + 1, "");
  let indent = "";
  if (hooks.smartindent) {
    if (original.trim() !== "") {
      indent = leadingIndent(original);
    } else {
      const carried =
        original !== ""
          ? original
          : from > 0
            ? leadingIndent(lines[from - 1] ?? "")
            : "";
      indent = smartIndent(lines, from, hooks.shiftwidth, carried);
    }
    lines[from] = indent;
    if (indent !== "") hooks.noteAutoIndent(from);
  }
  return {
    ...state,
    lines,
    mode: "insert",
    cursor: { row: from, col: indent.length },
    wantCol: null,
  };
}

/** Delete the current selection, keeping a block's rectangle within its rows. */
function deleteSelection(state: State): State {
  const bounds = selectionBounds(state);
  if (bounds === null) return leaveVisual(state);
  const left = leaveVisual(state);
  if (bounds.linewise) {
    return deleteRows(left, bounds.start.row, bounds.end.row);
  }
  if (bounds.block) return deleteBlock(left, bounds);
  return deleteChars(left, bounds.start, bounds.end);
}

/** Delete the selection and start typing where it was. */
function changeSelection(state: State, hooks: PromptHooks): State {
  const bounds = selectionBounds(state);
  if (bounds === null) return leaveVisual(state);
  if (bounds.block) return hooks.changeBlock(state);
  const left = leaveVisual(state);
  if (bounds.linewise) {
    return changeRows(left, bounds.start.row, bounds.end.row, hooks);
  }
  return changeChars(left, bounds.start, bounds.end);
}

/** Remove a block's columns from every row it covers. */
function deleteBlock(state: State, bounds: Bounds): State {
  const lines = [...state.lines];
  for (let row = bounds.start.row; row <= bounds.end.row; row++) {
    const line = lines[row] ?? "";
    const { start, end } = blockSlice(line, bounds);
    lines[row] = line.slice(0, start) + line.slice(end);
  }
  return place(state, lines, bounds.start);
}

/** Toggle the character under the cursor and step right, as `~` does. */
/** Add `delta` to the number at the cursor, or leave the state alone. */
function applyIncrement(state: State, count: number, delta: bigint): State {
  const line = state.lines[state.cursor.row] ?? "";
  const result = incrementNumber(line, state.cursor.col, delta * BigInt(count));
  if (result === null) return state;
  const lines = [...state.lines];
  lines[state.cursor.row] = result.line;
  return place(state, lines, {
    row: state.cursor.row,
    col: result.cursorCol,
  });
}

function toggleChar(state: State, count: number): State {
  const lines = [...state.lines];
  let { row, col } = state.cursor;
  for (let step = 0; step < count; step++) {
    const line = lines[row] ?? "";
    if (col >= line.length) break;
    lines[row] = line.slice(0, col) + toggle(line[col]) + line.slice(col + 1);
    if (col + 1 < line.length) col += 1;
  }
  return place(state, lines, { row, col });
}

const toggle = (char: string): string => {
  const upper = char.toUpperCase();
  return char === upper ? char.toLowerCase() : upper;
};

/** Lowercase, uppercase or toggle the selection. */
function caseSelection(state: State, lower: boolean | null): State {
  const bounds = selectionBounds(state);
  if (bounds === null) return leaveVisual(state);
  const lines = transformLines(state.lines, bounds, (text) =>
    text
      .split("")
      .map((char) =>
        lower === null
          ? toggle(char)
          : lower
            ? char.toLowerCase()
            : char.toUpperCase(),
      )
      .join(""),
  );
  return place(leaveVisual(state), lines, bounds.start);
}

/** Start a case operator when `gu` or `gU` is typed outside a selection. */
function startCaseOperator(
  state: State,
  action: "lowerCase" | "upperCase",
  count: number,
): State {
  return startPromptOperator(state, action, count);
}

/** Hold a `g`-prefixed operator until its motion or second key arrives. */
function startPromptOperator(
  state: State,
  action: Action,
  count: number,
): State {
  return {
    ...state,
    operator: { count, key: "g", action, force: false },
    count: null,
    pending: [],
  };
}

/** Apply a case change over an operator's range. */
function transformRange(
  state: State,
  range: OperatorRange,
  lower: boolean,
): State {
  const bounds: Bounds = range.linewise
    ? {
        start: { row: range.start.row, col: 0 },
        end: {
          row: range.end.row,
          col: Math.max(0, lineLength(state, range.end.row) - 1),
        },
        linewise: true,
        block: false,
        toLineEnd: false,
      }
    : {
        start: range.start,
        end: range.end,
        linewise: false,
        block: false,
        toLineEnd: false,
      };
  return place(
    clearOperator(state),
    transformLines(state.lines, bounds, (text) =>
      lower ? text.toLowerCase() : text.toUpperCase(),
    ),
    range.start,
  );
}

/** Transform the selected cells of each row. */
function transformLines(
  lines: readonly string[],
  bounds: Bounds,
  transform: (text: string) => string,
): string[] {
  const out = [...lines];
  for (let row = bounds.start.row; row <= bounds.end.row; row++) {
    const line = out[row] ?? "";
    const { start, end } = bounds.block
      ? blockSlice(line, bounds)
      : {
          start: row === bounds.start.row ? bounds.start.col : 0,
          end:
            row === bounds.end.row
              ? Math.min(line.length, bounds.end.col + 1)
              : line.length,
        };
    out[row] =
      line.slice(0, start) +
      transform(line.slice(start, end)) +
      line.slice(end);
  }
  return out;
}

/** The columns a block selection covers on one row. */
function blockSlice(
  line: string,
  bounds: Bounds,
): { start: number; end: number } {
  const start = Math.min(bounds.start.col, line.length);
  const end = bounds.toLineEnd
    ? line.length
    : Math.min(bounds.end.col + 1, line.length);
  return { start, end: Math.max(start, end) };
}

/** `J`: join the cursor's row and the next, with one space where vim puts one. */
function joinLines(state: State, count: number): State {
  let at = state;
  for (let step = 0; step < count; step++) {
    if (at.cursor.row >= lastRow(at)) break;
    at = joinTwo(at, at.cursor.row);
  }
  return at;
}

/** `J` in a selection: join every selected row. */
function joinSelection(state: State): State {
  const bounds = selectionBounds(state);
  if (bounds === null) return leaveVisual(state);
  let at = leaveVisual(state);
  for (let row = bounds.start.row; row < bounds.end.row; row++) {
    at = joinTwo(at, bounds.start.row);
  }
  return at;
}

/** Join `row` with the row below it. */
function joinTwo(state: State, row: number): State {
  const lines = [...state.lines];
  const first = lines[row] ?? "";
  const next = lines[row + 1] ?? "";
  const joined =
    first === "" || /\s$/.test(first)
      ? first + next.trimStart()
      : `${first} ${next.trimStart()}`;
  lines.splice(row, 2, joined);
  const col =
    first.trimEnd().length === first.length && first !== ""
      ? first.length
      : first.length;
  return place(state, lines, {
    row,
    col: clamp(col, 0, Math.max(0, joined.length - 1)),
  });
}

/**
 * `>>` and `<<`: add or remove one shift step on each row, as `>motion` does.
 *
 * @param shiftwidth - Columns one step is; vim's `shiftwidth`.
 */
function indentRange(
  state: State,
  start: number,
  end: number,
  direction: 1 | -1,
  shiftwidth: number,
): State {
  const [from, to] = orderedRows(state, start, end);
  const indent = " ".repeat(shiftwidth);
  const lines = [...state.lines];
  for (let row = from; row <= to; row++) {
    lines[row] = indentLine(lines[row] ?? "", indent, direction);
  }
  return place(state, lines, state.cursor);
}

/** Indent or outdent every selected row. */
function indentSelection(
  state: State,
  direction: 1 | -1,
  shiftwidth: number,
): State {
  const bounds = selectionBounds(state);
  if (bounds === null) return leaveVisual(state);
  const left = leaveVisual(state);
  return indentRange(
    left,
    bounds.start.row,
    bounds.end.row,
    direction,
    shiftwidth,
  );
}

/**
 * One row's shift: empty rows stay empty, as vim's do, and an outdent takes one
 * step of the row's own spaces, so a short indent loses what it has.
 */
function indentLine(line: string, indent: string, direction: 1 | -1): string {
  if (direction > 0) return line === "" ? line : indent + line;
  const spaces = /^ */.exec(line)?.[0].length ?? 0;
  return line.slice(Math.min(indent.length, spaces));
}

/** Start `gq` or `gw` when no selection is active; the next key names its range. */
function startReflowOperator(
  state: State,
  action: "reflow" | "reflowKeep",
  count: number,
): State {
  return startPromptOperator(state, action, count);
}

/** Reflow the rows a Visual selection touches and leave the selection. */
function reflowSelection(
  state: State,
  effects: ActionEffects,
  textwidth: number,
): State {
  const bounds = selectionBounds(state);
  if (bounds === null) return leaveVisual(state);
  return reflowRows(
    leaveVisual(state),
    bounds.start.row,
    bounds.end.row,
    effects,
    textwidth,
  );
}

/** Reflow the rows an operator range touches. */
function reflowRange(
  state: State,
  range: OperatorRange,
  textwidth: number,
): State {
  const low = Math.min(range.start.row, range.end.row);
  const high = Math.max(range.start.row, range.end.row);
  return reflowRows(clearOperator(state), low, high, undefined, textwidth);
}

/**
 * Wrap the non-blank paragraphs in rows `start` through `end`; a row that
 * holds a pasted block is left alone, as its marker is one unit.
 *
 * @param textwidth - Columns a wrapped row may hold, `vimify.opts.textwidth`.
 */
function reflowRows(
  state: State,
  start: number,
  end: number,
  effects: ActionEffects | undefined,
  textwidth: number,
): State {
  const [from, to] = orderedRows(state, start, end);
  const lines = [...state.lines];
  if (lines.slice(from, to + 1).some((line) => /\[paste #\d+/.test(line))) {
    effects?.notify("Cannot reflow a pasted block");
    return state;
  }
  const wrapped = reflowLines(lines, from, to, textwidth);
  lines.splice(from, to - from + 1, ...wrapped);
  return place(state, lines, { row: from, col: 0 });
}

/** Replace every character of a Visual selection with `char`. */
function replaceSelectedChars(state: State, char: string): State {
  const bounds = selectionBounds(state);
  if (bounds === null) return leaveVisual(state);
  const lines = transformLines(state.lines, bounds, (text) =>
    Array.from(text, () => char).join(""),
  );
  return place(leaveVisual(state), lines, bounds.start);
}

/**
 * Put a register at the cursor, in the shape its yank gave it: whole rows stack
 * above or below the cursor's row, a block takes a row each from the cursor's
 * column down, and characters go before or after the cursor's own. `count` puts
 * the text that many times over, as vim's counted put does, so whole rows stack
 * again, a block spreads across and characters repeat.
 */
function putRegister(
  state: State,
  register: Register,
  after: boolean,
  count: number,
): State {
  const times = Math.max(1, count);
  switch (register.shape) {
    case "block":
      return putBlock(state, register.text, after, times);
    case "line":
      return putRows(
        state,
        register.text.repeat(times).replace(FINAL_NEWLINE, ""),
        after,
      );
    case "char":
      return putChars(state, register.text.repeat(times), after);
  }
}

/**
 * The register a selection's put reads: a linewise selection takes a block's
 * rows as whole rows of their own, and every other selection takes the register
 * as its yank left it.
 */
function registerForSelection(register: Register, bounds: Bounds): Register {
  if (!bounds.linewise || register.shape !== "block") return register;
  return { text: `${register.text}\n`, shape: "line" };
}

/**
 * A block selection's put: a blockwise register fills the rows the rectangle
 * starts, one row each, and a characterwise text without rows of its own goes
 * into every row of the rectangle; anything else lands once, at its corner.
 *
 * @param bounds - The rectangle, whose text has already been deleted.
 */
function putOnBlockRows(
  state: State,
  register: Register,
  count: number,
  bounds: Bounds,
): State {
  // A blockwise register, and any text with rows of its own, land once where
  // the rectangle began.
  if (register.shape === "block" || register.text.includes("\n")) {
    return putRegister(state, register, false, count);
  }
  const body = register.text.repeat(Math.max(1, count));
  let at = state;
  for (let row = bounds.start.row; row <= bounds.end.row; row++) {
    at = putChars(
      { ...at, cursor: { row, col: bounds.start.col } },
      body,
      false,
    );
  }
  return at;
}

/**
 * A blockwise put: one register row on each row from the cursor's down, at the
 * cursor's column or the one after it, the whole block `count` times across.
 *
 * Every row of the register is as wide as the block, so the copies beside it
 * line up; a row that ends where the block lands takes none of that padding. A
 * row shorter than the column, and a row the buffer does not have yet, takes
 * the spaces that reach it.
 */
function putBlock(
  state: State,
  text: string,
  after: boolean,
  count: number,
): State {
  const rows = text.split("\n");
  const width = Math.max(...rows.map((row) => row.length));
  const lines = [...state.lines];
  const row = state.cursor.row;
  const col = Math.min(
    (lines[row] ?? "").length,
    state.cursor.col + (after ? 1 : 0),
  );
  for (let index = 0; index < rows.length; index++) {
    const line = lines[row + index] ?? "";
    const tail = line.slice(col);
    const cell = rows[index].padEnd(width).repeat(count);
    const drop = tail === "" ? width - rows[index].length : 0;
    lines[row + index] =
      line.slice(0, col).padEnd(col) + cell.slice(0, cell.length - drop) + tail;
  }
  return place(state, lines, { row, col });
}

function putRows(state: State, body: string, after: boolean): State {
  const lines = [...state.lines];
  const row = state.cursor.row + (after ? 1 : 0);
  const added = body.split("\n");
  lines.splice(row, 0, ...added);
  return place(state, lines, { row, col: 0 });
}

function putChars(state: State, body: string, after: boolean): State {
  const line = state.lines[state.cursor.row] ?? "";
  const at = Math.min(
    line.length,
    after ? state.cursor.col + 1 : state.cursor.col,
  );
  const inserted = body.split("\n");
  const lines = [...state.lines];
  if (inserted.length === 1) {
    const next = line.slice(0, at) + body + line.slice(at);
    lines[state.cursor.row] = next;
    const col = Math.min(next.length - 1, at + body.length - 1);
    return place(state, lines, { row: state.cursor.row, col });
  }
  const first = line.slice(0, at) + inserted[0];
  const last = inserted[inserted.length - 1] + line.slice(at);
  const added = [...inserted];
  added[0] = first;
  added[added.length - 1] = last;
  lines.splice(state.cursor.row, 1, ...added);
  const row = state.cursor.row + added.length - 1;
  return place(state, lines, { row, col: Math.max(0, last.length - 1) });
}

/** Replace the buffer and put the cursor on `at`. */
function place(state: State, lines: readonly string[], at: Pos): State {
  const nextLines = lines.length === 0 ? [""] : [...lines];
  const row = clamp(at.row, 0, nextLines.length - 1);
  const col = clampCol({ lines: nextLines }, row, at.col);
  return {
    ...state,
    lines: nextLines,
    cursor: { row, col },
    wantCol: null,
    mode: state.mode === "search" ? "normal" : state.mode,
  };
}

/** Order two positions top-left first. */
function ordered(a: Pos, b: Pos): [Pos, Pos] {
  return comparePos(a, b) <= 0 ? [a, b] : [b, a];
}

/** Order two row numbers. */
function orderedRows(state: State, a: number, b: number): [number, number] {
  const low = clamp(Math.min(a, b), 0, lastRow(state));
  const high = clamp(Math.max(a, b), 0, lastRow(state));
  return [low, high];
}

/** Put the text typed on a block's first row on every other row it covers. */
function applyBlockInsert(
  state: State,
  block: {
    readonly targets: ReadonlyArray<{
      readonly row: number;
      readonly col: number;
    }>;
    readonly original: readonly string[];
  },
): State {
  const first = block.targets[0];
  const before = block.original[first.row] ?? "";
  const after = state.lines[first.row] ?? "";
  const prefix = before.slice(0, first.col);
  const suffix = before.slice(first.col);
  if (!after.startsWith(prefix) || !after.endsWith(suffix)) return state;
  const inserted = after.slice(first.col, after.length - suffix.length);
  if (inserted === "") return state;
  const lines = [...state.lines];
  for (const target of block.targets.slice(1)) {
    const line = lines[target.row] ?? "";
    const at = Math.min(target.col, line.length);
    lines[target.row] = line.slice(0, at) + inserted + line.slice(at);
  }
  return { ...state, lines };
}

/** The text a Visual operation replaced, in the shape its register puts back. */
function selectedRegister(state: State, bounds: Bounds): Register {
  if (bounds.linewise) {
    return {
      text: linewiseRegister(state, bounds.start.row, bounds.end.row),
      shape: "line",
    };
  }
  if (bounds.block) {
    const rows: string[] = [];
    for (let row = bounds.start.row; row <= bounds.end.row; row++) {
      const line = state.lines[row] ?? "";
      const { start, end } = blockSlice(line, bounds);
      rows.push(line.slice(start, end));
    }
    return { text: rows.join("\n"), shape: "block" };
  }
  return {
    text: rangeText(state.lines, state.breaks, bounds.start, bounds.end),
    shape: "char",
  };
}

/**
 * Put the system clipboard into the prompt where vim's `p` or `P` would, and
 * leave the prompt in the mode it had while the reader had the keyboard.
 *
 * @param register - The clipboard's text with the shape it puts back in.
 * @param after - True for `p`, which puts below the rows or after the character.
 * @param count - How many times the put repeats, as `3p` asks.
 */
export function pasteIntoPrompt(
  register: Register,
  after: boolean,
  count = 1,
): void {
  promptEditor?.paste(register, after, count);
}

/** Pi's own prompt editor, used when no other extension fills the slot. */
const PI_EDITOR = (...args: unknown[]): unknown =>
  new CustomEditor(...(args as ConstructorParameters<typeof CustomEditor>));

/**
 * Wrap the prompt editor so a `toTranscript` key enters the reader.
 *
 * The wrapper edits the instance the current factory builds, so it sees keys
 * before Pi's editor does and forwards everything it does not take. Overlays
 * never reach it: Pi gives them the keyboard while the prompt editor waits.
 *
 * @param ui - Pi's editor slot.
 * @param enter - Opens the reader, on the cell a click on the chat hit when one did.
 * @param options - The prompt's keymaps and the host it reaches.
 * @returns The bar's text, as the session will hold it; undefined when Pi's
 *   editor slot is not one this extension can wrap.
 */
export function installPromptEntry(
  ui: EditorUi,
  enter: (at?: Click) => void,
  options: PromptOptions,
): (() => string) | undefined {
  const { getEditorComponent, setEditorComponent } = ui;
  if (
    typeof getEditorComponent !== "function" ||
    typeof setEditorComponent !== "function"
  ) {
    return undefined;
  }
  const previous = getEditorComponent.call(ui) as
    | ((...args: unknown[]) => EditorLike | undefined)
    | undefined;
  if (previous !== undefined) {
    if (typeof previous !== "function" || OURS in previous) return undefined;
  }
  // An empty slot means no other extension built an editor, so wrap Pi's own.
  // Pi copies its text, appearance and handlers onto whatever the slot builds.
  const base = (previous ?? PI_EDITOR) as (
    ...args: unknown[]
  ) => EditorLike | undefined;
  const factory = (...args: unknown[]): EditorLike | undefined => {
    const editor = base(...args);
    if (editor === undefined || typeof editor.handleInput !== "function") {
      return editor;
    }
    // Blank the `> ` glyph Pi draws ahead of the text, so the bar's text starts
    // at the padding column the marker and the selection paint assume.
    editor.prompt = "";
    if (
      editor.state === undefined ||
      typeof editor.setCursorCol !== "function"
    ) {
      // Without Pi's editor internals there is no NORMAL mode to keep, so the
      // prompt keeps its plain editing and the entry key is not installed.
      promptEditor = undefined;
      return clickable(glyphFree(hideCursor(editor)), enter, options);
    }
    const handle = editor.handleInput.bind(editor);
    const session = new PromptSession(editor, options, handle, () => enter());
    // A replaced editor leaves its box behind otherwise: overlays outlive the
    // session that asked for them.
    promptEditor?.hideSearchBox();
    promptEditor = session;
    editor.handleInput = (data: string): void => {
      if (session.entersReader(data)) {
        enter();
        return;
      }
      session.handleInput(data);
    };
    paintBorders(editor, session);
    const inst = clickable(
      glyphFree(hideCursor(editor, session)),
      enter,
      options,
    );
    // The powerline footer reads this symbol to drop its prompt glyph.
    Object.defineProperty(inst, OURS, { value: true });
    return inst;
  };
  Object.defineProperty(factory, OURS, { value: true });
  setEditorComponent.call(ui, factory);
  return () => promptEditor?.draft() ?? "";
}

/** The visible segment a logical position sits in, or -1 when none does. */
function visualIndex(layout: readonly VisualSegment[], at: Pos): number {
  for (let index = 0; index < layout.length; index++) {
    const segment = layout[index];
    if (segment.logicalLine !== at.row) continue;
    const end = segment.startCol + segment.length;
    if (at.col < end) return index;
    const next = layout[index + 1];
    if (at.col === end && next?.logicalLine !== at.row) return index;
  }
  for (let index = layout.length - 1; index >= 0; index--) {
    if (layout[index].logicalLine === at.row) return index;
  }
  return -1;
}

/** One visible segment of a logical line, as Pi's editor laid it out. */
interface VisualSegment {
  readonly logicalLine: number;
  readonly startCol: number;
  readonly length: number;
}

/** The logical columns a selection covers on one visible segment. */
function selectionColumns(
  state: State,
  bounds: Bounds,
  segment: VisualSegment,
): { from: number; to: number } | null {
  const row = segment.logicalLine;
  if (row < bounds.start.row || row > bounds.end.row) return null;
  const range = selectionOnRow(state.lines[row] ?? "", row, bounds);
  const low = Math.max(range.start, segment.startCol);
  const high = Math.min(range.end, segment.startCol + segment.length);
  return high > low ? { from: low, to: high } : null;
}

/** Visible width of a row's text with the leading indent and trailing spaces cut. */
function rowTextEnd(line: string, indent: number): number {
  return visibleWidth(line.slice(indent).replace(/\s+$/, ""));
}

/**
 * A run of cells on one rendered prompt row that the prompt's marks paint. The
 * columns are the prompt's own, so a row that soft-wraps one logical line
 * keeps that line's coordinates.
 */
interface PromptMark {
  readonly from: number;
  readonly to: number;
  readonly kind: "selection" | "match" | "matchCurrent";
}

/**
 * Paint the marked logical columns of a rendered prompt row, keeping the
 * escapes Pi drew into it.
 *
 * @param padding - The row's left padding, which is drawn before the text.
 * @param marks - Runs of logical columns, a selection before the matches it
 *   covers so the selection wins where they meet.
 * @param startCol - Logical column the rendered row starts at.
 */
function paintPromptMarks(
  line: string,
  padding: number,
  marks: readonly PromptMark[],
  startCol: number,
  style: PaintStyle,
): string {
  let out = "";
  let last = 0;
  let skip = padding;
  let source = startCol;
  let run = "";
  let kind: PromptMark["kind"] | null = null;
  const flush = (): void => {
    if (run === "") return;
    out += kind === null ? run : style[kind](run);
    run = "";
  };
  const kindOf = (offset: number, units: number): PromptMark["kind"] | null => {
    let hit: PromptMark["kind"] | null = null;
    for (const mark of marks) {
      if (offset >= mark.to || offset + units <= mark.from) continue;
      if (mark.kind === "selection") return "selection";
      hit = mark.kind;
    }
    return hit;
  };
  const text = (chunk: string): void => {
    for (const { segment } of GRAPHEMES.segment(chunk)) {
      if (skip > 0) {
        out += segment;
        skip -= visibleWidth(segment);
        continue;
      }
      const next = kindOf(source, segment.length);
      if (next !== kind) {
        flush();
        kind = next;
      }
      run += segment;
      source += segment.length;
    }
  };
  for (const match of line.matchAll(ESCAPE)) {
    if (match.index > last) text(line.slice(last, match.index));
    flush();
    out += match[0];
    last = match.index + match[0].length;
  }
  if (last < line.length) text(line.slice(last));
  flush();
  return out;
}

/**
 * Replace one display column of a rendered row, leaving its escapes in place.
 *
 * `cells` expects a row stripped of colours, so a styled row needs this walk.
 * An escape counts no column, and only the text around it moves.
 *
 * @param line - Row as Pi drew it, escapes included.
 * @param col - Display column to replace, counted over the row's text.
 * @param text - What to draw there, styling included.
 * @returns The new row, or undefined when `col` names no text cell.
 */
function replaceCell(
  line: string,
  col: number,
  text: string,
): string | undefined {
  let out = "";
  let at = 0;
  let done = false;
  let last = 0;
  const draw = (chunk: string): void => {
    for (const { segment } of GRAPHEMES.segment(chunk)) {
      const width = visibleWidth(segment);
      if (!done && at <= col && col < at + width) {
        out += text;
        done = true;
      } else {
        out += segment;
      }
      at += width;
    }
  };
  for (const match of line.matchAll(ESCAPE)) {
    if (match.index > last) draw(line.slice(last, match.index));
    out += match[0];
    last = match.index + match[0].length;
  }
  if (last < line.length) draw(line.slice(last));
  return done ? out : undefined;
}

/**
 * Paint one of the prompt bar's border lines with a theme palette token or a
 * colour value.
 *
 * @param theme - Pi's active theme, whose palette resolves a token.
 * @param side - The line, named in an error about the setting.
 * @param value - A token such as `thinkingMedium`, or a value `parseColor` reads.
 * @throws Error when the active theme has no such token.
 */
export function borderPaint(
  theme: Theme,
  side: "top" | "bottom",
  value: string,
): (text: string) => string {
  const color = literalColor(value);
  if (color !== undefined) return (text) => theme.style(text, { fg: color });
  const token = value as ThemeToken;
  if (theme.colors[token] === undefined) {
    throw new Error(
      `vimify.opts.insertBorder.${side}: ${JSON.stringify(value)} is not a theme token or a colour`,
    );
  }
  return (text) => theme.style(text, { fg: theme.colors[token] });
}

/**
 * Colour the bar's two border rules with the prompt's INSERT paint.
 *
 * Pi draws each rule through `borderColor`, so the wrapper swaps the paint in
 * for the original call and puts Pi's own colour back afterwards.
 */
function paintBorders(editor: EditorLike, session: PromptSession): void {
  editor.renderTopBorder = paintedBorder(
    editor,
    session,
    "top",
    editor.renderTopBorder,
  );
  editor.renderBottomBorder = paintedBorder(
    editor,
    session,
    "bottom",
    editor.renderBottomBorder,
  );
}

/**
 * Wrap one border rule so it draws in the prompt's INSERT paint while typing.
 *
 * @param render - Pi's rule, or undefined when this editor draws none.
 * @returns The wrapped rule; Pi's border colour is restored after each draw.
 */
function paintedBorder(
  editor: EditorLike,
  session: PromptSession,
  side: "top" | "bottom",
  render: ((width: number, hiddenLineCount: number) => string) | undefined,
): ((width: number, hiddenLineCount: number) => string) | undefined {
  if (render === undefined) return undefined;
  const draw = render.bind(editor);
  return (width, hiddenLineCount) => {
    const paint = session.borderPaint(side);
    const own = editor.borderColor;
    if (paint === null || own === undefined)
      return draw(width, hiddenLineCount);
    editor.borderColor = paint;
    try {
      return draw(width, hiddenLineCount);
    } finally {
      editor.borderColor = own;
    }
  };
}

/**
 * Cut Pi's prompt glyph off the bar's first text row.
 *
 * Pi hardcodes the glyph and colors it, so `editor.prompt` cannot reach it.
 * The wrapper cuts the glyph and the spaces beside it after the session paints.
 * The text then keeps its own columns, and the marker and the selection stay
 * aligned with it.
 *
 * @param editor - The prompt editor, wrapped in place.
 * @returns The same editor, wrapped.
 */
function glyphFree(editor: EditorLike): EditorLike {
  const render = editor.render?.bind(editor);
  if (render === undefined) return editor;
  editor.render = (width: number): string[] => {
    const lines = render(width);
    // The first text row carries the glyph; the row above it is a border.
    const first = lines.length > 1 ? 1 : 0;
    const line = lines[first];
    if (line !== undefined) lines[first] = cutGlyphPrefix(line);
    return lines;
  };
  return editor;
}

/**
 * Cut the footer's prompt prefix out of one rendered row.
 *
 * The glyph may carry SGR runs, and the vim mode marker may sit ahead of it.
 * The footer pads the glyph with spaces of its own. Cutting the glyph and every
 * space beside it drops the whole prefix, so no stray column survives. One
 * space keeps the marker off the text.
 *
 * @param line - One rendered row.
 * @returns The row without the prefix.
 */
function cutGlyphPrefix(line: string): string {
  const at = line.search(PROMPT_GLYPH);
  if (at < 0) return line;
  glyphPrefixCut = true;
  const hit = line.slice(at).match(PROMPT_GLYPH);
  if (hit === null) return line;
  let from = at;
  let to = at + hit[0].length;
  while (line[from - 1] === " ") from -= 1;
  while (line[to] === " ") to += 1;
  const head = line.slice(0, from);
  // Keep one space between the marker and the text. Keep none when the row
  // starts at the glyph. The marker already ends its own space.
  return head + (head === "" || head.endsWith(" ") ? "" : " ") + line.slice(to);
}

/** Hide the prompt's cursor while the reader is open, keeping the key handler. */
function hideCursor(editor: EditorLike, session?: PromptSession): EditorLike {
  const render = editor.render?.bind(editor);
  if (render === undefined) return editor;
  editor.render = (width: number): string[] => {
    const lines = render(width);
    const painted = session?.paint(lines, width) ?? lines;
    // While reading, the marker that positions the hardware cursor and the fake
    // cursor cell both go: the reader shows the only cursor.
    return reading
      ? painted.map((line) => line.replace(PI_MARKER, ""))
      : painted;
  };
  return editor;
}

/**
 * Give a click on either zone the cursor of the zone it landed in.
 *
 * Pi's editor already puts its caret where a click on the bar lands; this adds
 * the two halves the reader needs: a click on the bar takes the keyboard back
 * from an open reader, and a click on the transcript opens the reader on the
 * cell it hit.
 *
 * @param editor - The prompt editor, wrapped in place.
 * @param enter - Opens the reader on the clicked cell.
 * @param options - The prompt's host, whose `toPrompt` gives the bar its keyboard back.
 * @returns The same editor, wrapped.
 */
function clickable(
  editor: EditorLike,
  enter: (at?: Click) => void,
  options: PromptOptions,
): EditorLike {
  const handle = editor.handleMouse?.bind(editor);
  editor.handleMouse = (
    event: TuiMouseEvent,
  ): TuiMouseEventResult | undefined => {
    const result = handle?.(event);
    if (reading && event.type === "click" && event.button === "left") {
      options.toPrompt?.();
    }
    return result;
  };
  const render = editor.render?.bind(editor);
  if (render === undefined) return editor;
  let patched = false;
  editor.render = (width: number): string[] => {
    // Pi's chat is laid out after its first frame, which may come after the
    // editor is built, so the patch is retried until the container is there.
    if (!patched) patched = patchTranscript(editor, enter);
    return render(width);
  };
  return editor;
}

/**
 * Make a left click anywhere in Pi's transcript open the reader at that cell.
 *
 * Pi offers extensions no mouse hook, so the click is taken from the chat
 * container. While the bar owns the keyboard a left click opens the reader and
 * nothing else: no block under it folds. Once the reader is open, the click
 * comes back through the same container from the reader (`offerClick`), which
 * hands it on to Pi's own blocks, as it would without this extension. Every
 * other event goes down to Pi as before, so a drag still selects text and a
 * right click still does whatever the block makes of it. A click while a dialog
 * or an overlay has the keyboard is not a move between the zones and is left
 * alone.
 *
 * @param editor - The prompt editor, whose TUI holds the chat and whose focus
 *   says whether the bar owns the keyboard.
 * @param enter - Opens the reader on the clicked cell.
 * @returns True once the container is patched.
 */
function patchTranscript(
  editor: EditorLike,
  enter: (at?: Click) => void,
): boolean {
  const chat = findChat(editor.tui);
  if (chat === undefined) return false;
  if (chat === chatClick) return true;
  const handle = chat.handleMouse?.bind(chat);
  chat.handleMouse = (
    event: TuiMouseEvent,
  ): TuiMouseEventResult | undefined => {
    if (
      !reading &&
      editor.focused &&
      event.type === "click" &&
      event.button === "left"
    ) {
      enter({ x: event.screenX, y: event.screenY });
      return { handled: true };
    }
    return handle?.(event);
  };
  chatClick = chat;
  return true;
}
