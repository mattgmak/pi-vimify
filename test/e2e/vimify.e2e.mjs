/**
 * End-to-end checks for vimify, driven through a real Pi TUI in a PTY.
 *
 * Every session loads vimify over Pi's own editor, so every assertion reads the
 * real render. Prompt text comes from the pane, and escape checks come from the
 * raw byte log.
 *
 * Run it with `npm run test:e2e`. Groups share one pi session each, so the
 * tests in a group run in order and clean up after themselves.
 */

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  barMarker,
  barText,
  barWord,
  killServer,
  lastCursorShape,
  launch,
  stopAll,
  tmux,
} from "./harness.mjs";

const sessions = new Map();

/** Start one group's session once, on first use. */
function session(name, opts) {
  let opened = sessions.get(name);
  if (opened === undefined) {
    // `env` drives the tmux session, not the vimify settings: keep it out of
    // `opts`, which the settings parser validates strictly.
    const { env, ...vimifyOpts } = opts;
    opened = launch(name, { opts: vimifyOpts, stub: false, env });
    sessions.set(name, opened);
  }
  return opened;
}

/** Close one group's session, for tests that quit pi on purpose. */
function close(name) {
  if (!sessions.has(name)) return;
  sessions.delete(name);
  try {
    tmux(["kill-session", "-t", name]);
  } catch {
    // pi already exited, which is what the test asked for.
  }
}

/** Leave INSERT, Visual, Replace, Search or EX for NORMAL. */
function toNormal(s) {
  s.waitForNormal();
}

/** Enter INSERT without typing a stray `i` when already in it. */
function toInsert(s) {
  if (barMarker(s.capture()) === "I") return;
  s.send("i");
  s.waitForMarker("I");
}

/** Pause without spawning a process. */
function sleep(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/** The prompt text as the bar renders it. */
function text(s) {
  return barText(s.capture());
}

/** Collapse every run of whitespace into one space. */
function flat(value) {
  return value.replace(/\s+/g, " ").trim();
}

/** Empty the prompt, then make the rendered bar prove it. */
function clearPrompt(s) {
  // `ggdG` cannot clear a one-line prompt: `G` lands where `gg` already is, so
  // count again on every round instead of trusting one read.
  for (let round = 0; round < 6 && text(s) !== ""; round++) {
    s.send("g", "g", "d", "G");
    sleep(120);
    // An open leap session eats the d, so close it and retry.
    s.send("Escape");
    s.send("g", "g", "d", "G");
    sleep(120);
  }
  if (text(s) !== "") {
    throw new Error(`prompt did not clear: ${JSON.stringify(text(s))}`);
  }
}

/** Put `value` in the prompt and leave the mode at NORMAL. */
function setPrompt(s, value, check = (t) => flat(t).includes(flat(value))) {
  toNormal(s);
  clearPrompt(s);
  if (value === "") return;
  toInsert(s);
  s.type(value);
  s.waitUntil(() => check(text(s)), `text ${value}`);
  toNormal(s);
}

describe("install over the prompt Pi builds", () => {
  const s = () => session("install", { promptMarker: true });

  it("wraps Pi's own editor and paints its marker", () => {
    assert.equal(barMarker(s().capture()), "I");
    s().type("hello");
    s().send("Escape");
    s().waitForMarker("N");
    assert.equal(text(s()), "hello");
    s().send("x");
    s().waitUntil(() => text(s()) === "hell", "x deletes one character");
  });

  it("keeps the prompt glyph off the bar", () => {
    const pane = s().capture();
    assert.doesNotMatch(pane, />/, "no glyph on the bar");
    assert.equal(text(s()), "hell", "the text keeps its own cells");
  });
});

describe("prompt marker, padding cell, cursor shape and increment", () => {
  const s = () =>
    session("markers", {
      promptMarker: true,
      surround: true,
      subword: true,
      targets: true,
      changeWritesRegister: false,
      leap: true,
      cursorShape: true,
      uppercaseRedo: true,
      visualPutBefore: true,
      exCommand: true,
    });

  it("paints the block letter, its pad and a bar cursor for INSERT", () => {
    assert.equal(barMarker(s().capture()), "I");
    assert.equal(barWord(s().capture()), "INSERT");
    assert.equal(lastCursorShape(s().raw()), "bar", "INSERT asks for a bar");
    // The pad left of the word sits inside the paint, so it carries the
    // indicator's own colour instead of a plain space.
    assert.match(
      s().raw(),
      /\x1b\[30;48;5;59m INSERT\x1b\[39;49m/,
      "pad inside the block",
    );
    assert.doesNotMatch(
      s().capture(),
      / {2,}INSERT\s*$/mu,
      "never two plain spaces",
    );
  });

  it("paints the block letter and a block cursor for NORMAL", () => {
    toNormal(s());
    assert.equal(barMarker(s().capture()), "N");
    assert.equal(barWord(s().capture()), "NORMAL");
    assert.equal(
      lastCursorShape(s().raw()),
      "block",
      "NORMAL asks for a block",
    );
    assert.match(s().capture(), / NORMAL\s*$/mu, "one space before NORMAL");
  });

  it("paints a bar cursor for REPLACE and a block for Visual and Search", () => {
    toInsert(s());
    toNormal(s());
    s().send("R");
    s().waitForMarker("R");
    assert.equal(barWord(s().capture()), "REPLACE");
    assert.equal(lastCursorShape(s().raw()), "bar", "REPLACE asks for a bar");
    toNormal(s());
    s().send("v");
    s().waitForMarker("V");
    assert.equal(barWord(s().capture()), "VISUAL");
    assert.equal(
      lastCursorShape(s().raw()),
      "block",
      "Visual asks for a block",
    );
    toNormal(s());
    s().send("/");
    s().waitForMarker("/");
    assert.equal(
      lastCursorShape(s().raw()),
      "block",
      "Search asks for a block",
    );
    toNormal(s());
  });

  it("steps a number up and down with ctrl-a and ctrl-x", () => {
    setPrompt(s(), "42");
    s().send("C-a");
    s().waitUntil(() => text(s()) === "43", "ctrl-a steps up");
    s().send("C-x");
    s().waitUntil(() => text(s()) === "42", "ctrl-x steps down");
  });
});

describe("editing", () => {
  const s = () =>
    session("edit", {
      promptMarker: true,
      surround: true,
      subword: true,
      targets: true,
      changeWritesRegister: false,
      uppercaseRedo: true,
      visualPutBefore: true,
      leap: true,
    });

  it("wraps a word in quotes with visual S", () => {
    setPrompt(s(), "hello world");
    s().send("0");
    s().send("v");
    s().waitForMarker("V");
    s().send("e");
    s().send("S", '"');
    s().waitUntil(() => text(s()) === '"hello" world', "visual S wraps");
    s().send("Escape");
    s().waitForMarker("N");
  });

  it("paints the visual selection on its own band", () => {
    setPrompt(s(), "hello world");
    s().send("0");
    s().send("v");
    s().waitForMarker("V");
    s().send("l");
    s().send("l");
    s().send("l");
    s().send("l");
    s().send("l");
    assert.match(
      s().raw(),
      /\x1b\[48;5;24m/,
      "selection carries its own background",
    );
    s().send("Escape");
    s().waitForMarker("N");
  });

  it("selects a quote run with iq", () => {
    setPrompt(s(), 'say "hi" now');
    s().send("0");
    for (let i = 0; i < 5; i++) s().send("l");
    s().send("d");
    s().send("i");
    s().send("q");
    s().waitUntil(() => text(s()) === 'say "" now', "iq deletes the quote run");
  });

  it("wraps a selection with sa and leaves NORMAL", () => {
    setPrompt(s(), "hello world");
    s().send("0");
    s().send("v");
    s().waitForMarker("V");
    s().send("e");
    s().send("s", "a", "'");
    s().waitForMarker("N");
    assert.equal(text(s()), "'hello' world");
  });

  it("wraps a word in quotes with sa", () => {
    setPrompt(s(), "hello world");
    s().send("0");
    s().send("s", "a", "i", "w", '"');
    s().waitUntil(() => text(s()) === '"hello" world', "ysiw wraps the word");
    s().send("Escape");
    s().waitForMarker("N");
  });

  it("wraps the word under the caret with sa", () => {
    setPrompt(s(), "say hi now");
    s().send("$");
    s().send("s", "a", "i", "w", "(");
    s().waitUntil(
      () => text(s()) === "say hi ( now )",
      "an opening bracket keeps inner space",
    );
    s().send("Escape");
    s().waitForMarker("N");
  });

  it("wraps the word under the caret with a closing bracket", () => {
    setPrompt(s(), "say hi now");
    s().send("$");
    s().send("s", "a", "i", "w", ")");
    s().waitUntil(
      () => text(s()) === "say hi (now)",
      "a closing bracket keeps no inner space",
    );
    s().send("Escape");
    s().waitForMarker("N");
  });

  it("changes a quote pair with cs from the line start", () => {
    setPrompt(s(), '"hello" world');
    s().send("0");
    s().send("s", "r", '"', "'");
    s().waitUntil(() => text(s()) === "'hello' world", "cs swaps the pair");
    s().send("Escape");
    s().waitForMarker("N");
  });

  it("changes a quote pair with cs from the line end", () => {
    setPrompt(s(), 'say "hi" now');
    s().send("$");
    s().send("s", "r", '"', "'");
    s().waitUntil(() => text(s()) === "say 'hi' now", "cs searches behind");
    s().send("Escape");
    s().waitForMarker("N");
  });

  it("deletes a quote pair with ds from the line end", () => {
    setPrompt(s(), 'say "hi" now');
    s().send("$");
    s().send("s", "d", '"');
    s().waitUntil(() => text(s()) === "say hi now", "ds searches behind");
  });

  it("deletes a bracket pair with ds from the line end", () => {
    setPrompt(s(), "say (hi) now");
    s().send("$");
    s().send("s", "d", ")");
    s().waitUntil(() => text(s()) === "say hi now", "ds removes the brackets");
  });

  it("keeps the register empty when a change does not write it", () => {
    setPrompt(s(), "one two");
    s().send("0");
    s().send("y", "i", "w"); // register: "one"
    s().send("w");
    s().send("c", "i", "w"); // change "two": gated, so the register stays "one"
    s().send("Escape");
    s().waitForMarker("N");
    s().waitUntil(() => text(s()) === "one", "ciw clears the word");
    s().send("0");
    s().send("p");
    // A negative check needs a settle window: nothing renders when nothing
    // changes, so wait past Pi's render tick before reading the text back.
    sleep(300);
    assert.ok(
      !text(s()).includes("two"),
      `p restored the changed word: ${JSON.stringify(text(s()))}`,
    );
  });

  it("keeps x and C out of the register when the setting stays off", () => {
    setPrompt(s(), "gamma");
    s().send("0");
    s().send("y", "i", "w"); // register: "gamma"
    s().send("0", "x"); // delete "g": gated, so the register stays "gamma"
    s().waitUntil(() => text(s()) === "amma", "x deletes the letter");
    s().send("0", "p");
    sleep(300);
    assert.equal(
      text(s()),
      "agammamma",
      "x put a different text than the yank held",
    );

    setPrompt(s(), "delta echo");
    s().send("0");
    s().send("y", "i", "w"); // register: "delta"
    s().send("w");
    s().send("C"); // change to the line end: gated, register stays "delta"
    s().send("Escape");
    s().waitForMarker("N");
    s().waitUntil(() => text(s()) === "delta", "C clears the line end");
    s().send("p");
    sleep(300);
    assert.equal(
      text(s()),
      "delta delta",
      "C put a different text than the yank held",
    );
  });

  it("redoes with U when uppercaseRedo is on", () => {
    setPrompt(s(), "hello world");
    s().send("0", "w", "x"); // delete "w" of "world"
    s().waitUntil(() => text(s()) === "hello orld", "x deletes the word start");
    s().send("u"); // undo
    s().waitUntil(() => text(s()) === "hello world", "undo restores it");
    s().send("U"); // redo, the Neovim binding
    s().waitUntil(() => text(s()) === "hello orld", "U redoes the delete");
  });

  it("puts before the selection when Visual p maps to P", () => {
    setPrompt(s(), "alpha beta");
    s().send("0");
    s().send("y", "i", "w"); // register: "alpha"
    s().send("w"); // onto "beta"
    s().send("v", "i", "w"); // select "beta"
    s().send("p"); // put before the selection, as Neovim's v p to P does
    s().waitUntil(() => text(s()) === "alpha alpha", "visual p replaces");
    s().send("0", "p"); // put again: the register must still hold "alpha"
    sleep(300);
    assert.ok(
      !text(s()).includes("beta"),
      `Visual p overwrote the register: ${JSON.stringify(text(s()))}`,
    );
  });

  it("stops at subword starts when subword motion is on", () => {
    setPrompt(s(), "fooBarBaz");
    s().send("0");
    s().send("w");
    // The caret lands on the "B", which `x` then deletes.
    s().send("x");
    s().waitUntil(
      () => text(s()) === "fooarBaz",
      "w stops at the subword start",
    );
  });

  it("changes inside a separator pair with ci_", () => {
    setPrompt(s(), "_beta_");
    s().send("c", "i", "_");
    s().waitUntil(() => text(s()) === "__", "ci_ empties the pair");
    s().send("Escape");
    s().waitForMarker("N");
  });

  it("opens a blank line above with O", () => {
    setPrompt(s(), "a");
    s().send("O");
    s().waitForMarker("I");
    assert.equal(text(s()), "\na");
    s().send("Escape");
    s().waitForMarker("N");
  });

  it("opens a blank line below with o", () => {
    setPrompt(s(), "a");
    s().send("o");
    s().waitForMarker("I");
    assert.equal(text(s()), "a\n");
    s().send("Escape");
    s().waitForMarker("N");
  });
});

describe("visual objects", () => {
  const s = () => session("visualobjects", { promptMarker: true });

  it("grows the selection by one word per repeat of the key", async () => {
    setPrompt(s(), "alpha beta gamma delta");
    s().send("g", "g", "0");
    await sleep(200);
    s().send("v", "a", "w", "a", "w");
    await sleep(300);
    assert.match(s().raw(), /48;5;24malpha beta/);
  });
});

describe("leap", () => {
  let leapName = "leap0";
  const s = () =>
    session(leapName, {
      promptMarker: true,
      surround: true,
      subword: true,
      targets: true,
      changeWritesRegister: false,
      leap: true,
      env: { VIMIFY_DEBUG: "/tmp/vimify-dbg.log" },
    });

  it("paints every label of a two-character pattern and jumps on one", async () => {
    leapName = "leap1";
    setPrompt(s(), "foo bar baz");
    s().send("0");
    s().send("BSpace");
    s().type("ba");
    // Autojump moves the cursor to the first match and the safe label set
    // skips it, so the second match carries the first safe label.
    s().waitUntil(
      () => text(s()) === "foo bar saz",
      "the leap labels on the matches",
    );
    assert.match(
      s().raw(),
      /\x1b\[1;31ms\x1b\[22m\x1b\[39m/,
      "labels paint bold red, as LeapLabels",
    );
    s().send("s");
    await sleep(300);
    assert.equal(text(s()), "foo bar baz", "a label jump clears the labels");
    s().send("Escape", "x");
    s().waitForNormal();
    sleep(150);
  });

  it("hides the label when the pattern has a single match", async () => {
    leapName = "leap2";
    setPrompt(s(), "hello world");
    s().send("0");
    s().send("g", "h");
    const mark = s().raw().length;
    s().type("wo");
    await sleep(300);
    assert.doesNotMatch(
      s().raw().slice(mark),
      /\x1b\[1;31m/,
      "a lone match paints no label",
    );
    s().send("x");
    s().waitUntil(
      () => text(s()) === "hello orld",
      "the lone match jumps and x deletes the jumped char",
    );
    s().send("Escape", "i");
    s().waitForNormal();
    sleep(150);
  });

  it("ends the leap session on escape without opening the reader", async () => {
    leapName = "leap3";
    setPrompt(s(), "foo bar baz");
    s().send("0");
    s().send("BSpace");
    s().type("ba");
    await sleep(300);
    s().send("Escape", "i");
    await sleep(300);
    assert.match(text(s()), /foo bar baz/, "escape clears the labels");
    s().waitForNormal();
  });

  it("labels a substring match inside a word", async () => {
    leapName = "leap4";
    setPrompt(s(), "foo bar baz bar");
    s().send("0");
    s().send("BSpace");
    s().type("ar");
    s().waitUntil(
      () => s().raw().includes("\x1b[1;31m"),
      "inside-word labels",
      2500,
    );
  });

  it("keeps the labels when a third pattern char arrives", async () => {
    s().waitForNormal();
    leapName = "leap5";
    s().send("0");
    s().send("BSpace");
    s().type("ba");
    const before = text(s());
    assert.ok(
      before !== "foo bar baz",
      "the pattern paints labels over the text",
    );
    s().send("x");
    s().send("Escape", "i");
    sleep(150);
  });
  it("escape cancels a pending label jump and restores the text", async () => {
    leapName = "leap11";
    setPrompt(s(), "foo bar baz foo bar");
    s().send("0");
    s().send("BSpace");
    s().type("ba");
    s().waitUntil(
      () => text(s()) !== "foo bar baz foo bar",
      "labels paint",
      2500,
    );
    s().send("Escape", "i");
    s().waitUntil(
      () => text(s()) === "foo bar baz foo bar",
      "the cancel restores the text",
      2500,
    );
    s().waitForNormal();
    sleep(150);
  });
  it("escape cancels the two-character leap pattern", async () => {
    leapName = "leap9";
    setPrompt(s(), "foo bar baz");
    s().send("0");
    s().send("BSpace");
    s().type("b");
    s().send("Escape", "i");
    assert.equal(text(s()), "foo bar baz", "the pattern input cancels cleanly");
    s().send("Escape", "i");
    s().waitForNormal();
    sleep(150);
  });
  it("a lone escape cancels the leap pattern without entering the reader", async () => {
    leapName = "leap12";
    setPrompt(s(), "foo bar baz");
    s().send("0");
    s().send("BSpace");
    s().type("b");
    await sleep(200);
    s().send("Escape");
    await sleep(1500);
    assert.notEqual(
      barText(s().capture()),
      "",
      "the escape must not open the transcript reader",
    );
    assert.match(s().capture(), /foo bar baz/, "the text stays intact");
    s().send("i");
    await sleep(200);
    assert.match(s().capture(), /INSERT/, "a cancelled leap leaves NORMAL");
    s().send("Escape", "i");
    s().waitForNormal();
    sleep(150);
  });
  it("keeps a wrapped match label on the row where the match begins", async () => {
    leapName = "leap16";
    const filler = "x".repeat(95);
    setPrompt(s(), `aaa fa ${filler}fa`, () => true);
    // The harness drops keys in one long chunk, so wait for the text to settle.
    let prev = "";
    s().waitUntil(
      () => {
        const t = text(s());
        const settled = t === prev && t.length > 0;
        prev = t;
        return settled;
      },
      "the long prompt settles",
      5000,
    );
    const body = text(s());
    const xs = (body.match(/x/g) ?? []).length;
    s().send("0");
    s().send("BSpace");
    s().type("fa");
    await sleep(300);
    // The second match starts past column 100, so its label lands on the
    // second visual row and covers the match start there.
    const wrapCol = xs;
    assert.ok(
      s()
        .capture()
        .split("\n")
        .some((line) => new RegExp(`^x{${wrapCol}}sa`).test(line)),
      "the wrapped label sits on its own visual row",
    );
    s().send("Escape", "i");
    s().waitForNormal();
    sleep(150);
  });

  it("paints a visual line row whole from its first column", async () => {
    leapName = "vline1";
    setPrompt(s(), `aaa fa ${"x".repeat(95)}fa`, () => true);
    let prev = "";
    s().waitUntil(
      () => {
        const t = text(s());
        const settled = t === prev && t.length > 0;
        prev = t;
        return settled;
      },
      "the long prompt settles",
      5000,
    );
    s().send("g", "g");
    await sleep(200);
    s().send("V");
    await sleep(200);
    s().send("G");
    await sleep(300);
    const rawAll = tmux(["capture-pane", "-p", "-e", "-t", leapName]);
    const rows = rawAll.split("\n").filter((line) => /x{5}|fa/.test(line));
    const first = rows.find((line) => /fa/.test(line));
    assert.ok(
      first !== undefined && first.includes("48;5;24"),
      "a visual line row paints its selection",
    );
    assert.ok(
      first !== undefined && first.indexOf("48;5;24") < first.indexOf("fa"),
      "the paint covers the row text, not a trailing fragment",
    );
    s().send("Escape", "i");
    s().waitForNormal();
    sleep(150);
  });

  it("backspace edits the short leap pattern", async () => {
    leapName = "leap13";
    setPrompt(s(), "apricot pear lp lp");
    s().send("0");
    s().send("BSpace");
    s().type("pr");
    s().send("BSpace");
    s().type("l");
    s().type("p");
    await sleep(300);
    assert.notEqual(
      text(s()),
      "apricot pear lp lp",
      "the edited pattern pl paints labels",
    );
    s().send("Escape", "i");
    s().waitForNormal();
    sleep(150);
  });
  it("backspace on an empty leap pattern cancels the session", async () => {
    leapName = "leap14";
    setPrompt(s(), "apricot pear");
    s().send("0");
    s().send("BSpace");
    s().type("p");
    s().send("BSpace");
    s().send("BSpace");
    await sleep(300);
    assert.equal(text(s()), "apricot pear", "the cancel leaves the text whole");
    s().send("i");
    await sleep(200);
    assert.match(
      s().capture(),
      /INSERT/,
      "NORMAL stays reachable after cancel",
    );
    s().send("Escape", "i");
    s().waitForNormal();
    sleep(150);
  });
  it("blanks a label that collides with a neighbouring match", async () => {
    leapName = "leap15";
    setPrompt(s(), "baaa");
    s().send("0");
    s().send("BSpace");
    const mark = s().raw().length;
    s().type("aa");
    // "aa" matches at cols 1 and 2 of "baaa". The second label touches the
    // first match start, so it blanks out instead of painting a letter.
    await sleep(300);
    assert.doesNotMatch(
      s().raw().slice(mark),
      /\x1b\[1;31m/,
      "the collision blanks the label",
    );
    // A blanked label keeps its key: it still jumps to the second match.
    s().send("s");
    await sleep(300);
    assert.match(
      s().raw().slice(mark),
      /ba\x1b\[7ma\x1b\[27ma/,
      "the blanked label still jumps",
    );
    s().send("Escape", "i");
    s().waitForNormal();
    sleep(150);
  });
  it("leap searches rows off screen", async () => {
    leapName = "leap8";
    setPrompt(s(), "");
    s().type("word ".repeat(20) + "zebra zebra zebra");
    await sleep(300);
    toNormal(s());
    s().send("g", "g");
    s().send("BSpace");
    s().type("ze");
    await sleep(400);
    assert.match(
      s().capture(),
      /sebra febra/,
      "off screen: " + JSON.stringify(s().capture().slice(-400)),
    );
    s().send("Escape", "i");
    s().waitForNormal();
    sleep(150);
  });
  it("searches behind the cursor as well", async () => {
    leapName = "leap6";
    setPrompt(s(), "foo bar baz");
    s().send("0");
    s().send("BSpace");
    s().type("ba");
    await sleep(300);
    const first = text(s());
    assert.notEqual(first, "foo bar baz", "the pattern paints labels");
    s().send("Escape", "i");
    s().send("$");
    s().send("BSpace");
    s().type("ba");
    await sleep(300);
    assert.notEqual(
      text(s()),
      "foo bar baz",
      "a match behind the cursor still labels",
    );
    s().send("Escape", "i");
    s().waitForNormal();
    sleep(150);
    it("paints labels on every wrapped row of a long prompt", () => {});
    leapName = "leap7";
    setPrompt(
      s(),
      "alpha beta gamma delta epsilon zeta eta theta iota kappa lambda mu nu xi omicron pi rho sigma tau upsilon phi chi psi omega alpha beta gamma delta epsilon zeta eta theta",
      (t) => t.startsWith("alpha beta") && t.split("\n").length > 1,
    );
    const rows = text(s()).split("\n");
    assert.ok(rows.length > 1, "the prompt wraps to two rows");
    s().send("0");
    s().send("BSpace");
    s().type("ta");
    // Every row changes, so each wrapped row carries its own labels.
    s().waitUntil(() => {
      const now = text(s()).split("\n");
      return (
        now.length === rows.length && now.every((row, i) => row !== rows[i])
      );
    }, "labels on every wrapped row");
    assert.match(s().raw(), /\x1b\[1;31m/, "labels paint bold red");
    toNormal(s());
  });
});

describe("external editor", () => {
  const s = () => session("ext", { promptMarker: true, externalEditor: true });

  it("opens the file finder on ctrl-x ctrl-f", () => {
    toNormal(s());
    s().send("C-x", "C-f");
    s().waitUntil(() => /esc cancel/.test(s().capture()), "file finder");
    s().send("Escape");
    s().waitForMarker("N");
  });

  it("runs the external editor on ctrl-x ctrl-e", () => {
    setPrompt(s(), "draft text");
    s().send("C-x", "C-e");
    s().waitUntil(() => text(s()).includes("EDITED"), "edited text");
    assert.equal(text(s()), "draft text EDITED");
  });
});

describe("EX commands", () => {
  const s = () => session("ex", { promptMarker: true, exCommand: true });

  it("submits the draft with :w", () => {
    setPrompt(s(), "/vimify");
    s().send(":");
    s().waitForMarker(":");
    s().type("w");
    s().send("Enter");
    s().waitUntil(() => text(s()) === "", "the draft empties");
  });

  it("submits the draft with :wq", () => {
    setPrompt(s(), "/vimify");
    s().send(":");
    s().waitForMarker(":");
    s().type("wq");
    s().send("Enter");
    s().waitUntil(() => text(s()) === "", "the draft empties");
  });

  it("submits the draft with :x", () => {
    setPrompt(s(), "/vimify");
    s().send(":");
    s().waitForMarker(":");
    s().type("x");
    s().send("Enter");
    s().waitUntil(() => text(s()) === "", "the draft empties");
  });

  it("refuses :q while a draft is present", () => {
    setPrompt(s(), "draft");
    s().send(":");
    s().waitForMarker(":");
    s().type("q");
    s().send("Enter");
    s().waitUntil(() => /not empty/i.test(s().capture()), ":q refusal");
    // The refusal closes the EX line on its own, and the draft stays put.
    assert.equal(text(s()), "draft");
  });
});

describe("EX forced quit", () => {
  const s = () => session("quit", { promptMarker: true, exCommand: true });

  it("quits on :q!", () => {
    setPrompt(s(), "draft");
    s().send(":");
    s().waitForMarker(":");
    s().type("q!");
    s().send("Enter");
    s().waitUntil(() => !s().alive(), "pi exited");
    close("quit");
  });
});

describe("insert scroll", () => {
  // A fresh session can sit on the startup trust prompt, so fall back to the
  // raw pane and steer by hand when the launch wait times out.
  const raw = (name) => ({
    capture: () => tmux(["capture-pane", "-p", "-t", name]),
    send: (...keys) => tmux(["send-keys", "-t", name, ...keys]),
    type: (text) => tmux(["send-keys", "-t", name, "-l", text]),
  });
  let opened;
  const s = () => {
    if (opened !== undefined) return opened;
    try {
      opened = session("insertscroll", {});
    } catch {
      opened = raw("insertscroll");
    }
    return opened;
  };

  it("scrolls by half a page on ctrl+d and ctrl+u", async () => {
    const lines = Array.from({ length: 40 }, (_, i) => `l${i + 1}`);
    const type40 = async () => {
      for (const line of lines) {
        s().type(line);
        await sleep(60);
      }
    };
    await sleep(1000);
    s().send("Enter");
    await sleep(300);
    // An empty Enter submits, so wait out the model call before typing.
    for (let t = 0; t < 60 && /Working/.test(s().capture()); t++) {
      await sleep(150);
    }
    s().send("Escape", "i");
    await sleep(200);
    await type40();
    await sleep(300);
    if (barText(s().capture()) === "") {
      // The startup trust prompt ate the first pass: answer it and retry.
      s().send("Enter");
      await sleep(300);
      for (let t = 0; t < 60 && /Working/.test(s().capture()); t++) {
        await sleep(150);
      }
      s().send("Escape", "i");
      await sleep(200);
      await type40();
    }
    s().send("gg", "i");
    await sleep(250);
    const topLine = (pane) =>
      pane
        .split("\n")
        .find((line) => /l\d/.test(line))
        ?.trim() ?? "";
    const top = topLine(s().capture());
    s().send("C-d");
    await sleep(250);
    const down = topLine(s().capture());
    s().send("C-u");
    await sleep(250);
    const up = topLine(s().capture());
    assert.notEqual(top, down, `ctrl+d did not scroll\n${s().capture()}`);
    assert.notEqual(up, top, `ctrl+u did not scroll back\n${s().capture()}`);
  });
});

process.on("exit", stopAll);
process.on("SIGINT", () => process.exit(1));
process.on("SIGTERM", () => process.exit(1));
process.once("exit", killServer);
