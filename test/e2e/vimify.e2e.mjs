/**
 * End-to-end checks for vimify, driven through a real Pi TUI in a PTY.
 *
 * Run it with `npm run test:e2e`. Groups share one pi session each, so the
 * tests in a group run in order and clean up after themselves.
 */

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  barLines,
  barMarker,
  barWord,
  killServer,
  launch,
  stopAll,
  tmux,
} from "./harness.mjs";

const sessions = new Map();

/** Start a group's session once, on first use. */
function session(name, opts, options = {}) {
  let opened = sessions.get(name);
  if (opened === undefined) {
    opened = launch(name, { opts, ...options });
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

/** Pause without spawning a process. */
function sleep(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/** Empty the prompt with `x`, re-reading the state until it reports empty. */
function clearPrompt(s) {
  // `ggdG` cannot clear a one-line prompt: `G` lands where `gg` already is, so
  // the range is empty. The state file can lag one render behind, so count
  // again on every round instead of trusting one read.
  for (let round = 0; round < 6 && text(s) !== ""; round++) {
    if (text(s).includes("\n")) {
      // `x` cannot delete a newline from the line below it: join with `dG`.
      s.send("g", "g", "d", "G");
    } else {
      const n = Math.min(text(s).length + 8, 96);
      s.send(...Array.from({ length: n }, () => "x"));
    }
    sleep(120);
  }
  if (text(s) !== "") {
    throw new Error(`prompt did not clear: ${JSON.stringify(text(s))}`);
  }
}

/** Put `value` in the prompt and leave the mode at NORMAL. */
function setPrompt(s, value) {
  toNormal(s);
  clearPrompt(s);
  if (value === "") return;
  s.send("i");
  s.waitForMarker("I");
  s.type(value);
  s.waitForText(value);
  toNormal(s);
}

/** The prompt's current text, or an empty string before the first render. */
function text(s) {
  return s.state()?.text ?? "";
}

describe("install over the prompt Pi builds", () => {
  const s = () => session("install", { promptMarker: true }, { stub: false });

  it("wraps Pi's own editor when no custom editor fills the slot", () => {
    assert.equal(barMarker(s().capture()), "I");
    s().type("hello");
    s().send("Escape");
    s().waitForMarker("N");
    s().send("x");
    s().waitUntil(() => barLines(s().capture()).join(" ").includes("hell"));
    assert.ok(barLines(s().capture()).join(" ").includes("hell"));
  });
});

describe("prompt marker, escape path and increment", () => {
  const s = () =>
    session("markers", {
      promptMarker: true,
      surround: true,
      subword: true,
      targets: true,
      changeWritesRegister: false,
      leap: true,
    });

  it("draws the block letter left and the word right in INSERT and NORMAL", () => {
    assert.equal(barMarker(s().capture()), "I");
    assert.equal(barWord(s().capture()), "INSERT");
    s().send("Escape");
    s().waitForMarker("N");
    assert.equal(barWord(s().capture()), "NORMAL");
    s().send("i");
    s().waitForMarker("I");
    assert.equal(barWord(s().capture()), "INSERT");
    s().send("Escape");
    s().waitForMarker("N");
    assert.equal(barWord(s().capture()), "NORMAL");
  });

  it("pads the bottom-right mode word with one space", () => {
    s().send("i");
    s().waitForMarker("I");
    assert.match(s().capture(), / INSERT\s*$/mu, "one space before INSERT");
    assert.doesNotMatch(s().capture(), /  INSERT\s*$/mu, "never two spaces");
    s().send("Escape");
    s().waitForMarker("N");
    assert.match(s().capture(), / NORMAL\s*$/mu, "one space before NORMAL");
  });

  it("draws V, R and / for Visual, Replace and Search", () => {
    s().send("v");
    s().waitForMarker("V");
    assert.equal(barWord(s().capture()), "VISUAL");
    s().send("Escape");
    s().waitForMarker("N");
    s().send("R");
    s().waitForMarker("R");
    assert.equal(barWord(s().capture()), "REPLACE");
    s().send("Escape");
    s().waitForMarker("N");
    s().send("/");
    s().waitForMarker("/");
    s().send("Escape");
    s().waitForMarker("N");
  });

  it("steps a number up and down with ctrl-a and ctrl-x", () => {
    setPrompt(s(), "42");
    s().send("C-a");
    s().waitForText("43");
    s().send("C-x");
    s().waitForText("42");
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
    s().waitForCursor({ line: 0, col: 0 });
    s().send("v");
    s().waitForMarker("V");
    s().send("e");
    s().send("S", '"');
    s().waitForText('"hello" world');
    s().send("Escape");
    s().waitForMarker("N");
    assert.equal(text(s()), '"hello" world');
  });

  it("wraps a selection with lowercase s and leaves NORMAL", () => {
    setPrompt(s(), "hello world");
    s().send("0");
    s().waitForCursor({ line: 0, col: 0 });
    s().send("v");
    s().waitForMarker("V");
    s().send("e");
    s().send("s", "'");
    s().waitForMarker("N");
    assert.equal(text(s()), "'hello' world");
  });

  it("wraps a word in quotes with ys", () => {
    setPrompt(s(), "hello world");
    s().send("0");
    s().send("y", "s", "i", "w", '"');
    s().waitForText('"hello" world');
    s().send("Escape");
    s().waitForMarker("N");
    assert.equal(text(s()), '"hello" world');
  });

  it("changes a quote pair with cs", () => {
    setPrompt(s(), '"hello" world');
    s().send("0");
    s().send("c", "s", '"', "'");
    s().waitForText("'hello' world");
    s().send("Escape");
    s().waitForMarker("N");
    assert.equal(text(s()), "'hello' world");
  });

  it("deletes a quote pair with ds", () => {
    setPrompt(s(), '"hello" world');
    s().send("0");
    s().send("d", "s", '"');
    s().waitForText("hello world");
    s().send("Escape");
    s().waitForMarker("N");
    assert.equal(text(s()), "hello world");
  });

  it("keeps the register empty when a change does not write it", () => {
    setPrompt(s(), "one two");
    s().send("0");
    s().send("y", "i", "w"); // register: "one"
    s().send("w");
    s().send("c", "i", "w"); // change "two": gated, so the register stays "one"
    s().send("Escape");
    s().waitForText("one ");
    s().send("0");
    s().send("p");
    // A negative check needs a settle window: nothing renders when nothing
    // changes, so wait past Pi's render tick before reading the text back.
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 300);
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
    s().waitForText("amma");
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
    s().waitForText("delta ");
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
    s().waitForText("hello orld");
    s().send("u"); // undo
    s().waitForText("hello world");
    s().send("U"); // redo, the Neovim binding
    s().waitForText("hello orld");
    s().waitForCursor({ line: 0, col: 6 });
  });

  it("puts before the selection when Visual p maps to P", () => {
    setPrompt(s(), "alpha beta");
    s().send("0");
    s().send("y", "i", "w"); // register: "alpha"
    s().send("w"); // onto "beta"
    s().send("v", "i", "w"); // select "beta"
    s().send("p"); // put before the selection, as Neovim's v p to P does
    s().waitForText("alpha alpha");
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
    s().waitForCursor({ line: 0, col: 0 });
    s().send("w");
    s().waitForCursor({ line: 0, col: 3 });
  });

  it("changes inside a separator pair with ci_", () => {
    setPrompt(s(), "_beta_");
    s().send("c", "i", "_");
    s().waitForText("__");
    s().send("Escape");
    s().waitForMarker("N");
    assert.equal(text(s()), "__");
  });

  it("opens a blank line above with O", () => {
    setPrompt(s(), "a");
    s().send("O");
    s().waitForMarker("I");
    assert.equal(text(s()), "\na");
  });

  it("opens a blank line below with o", () => {
    setPrompt(s(), "a");
    s().send("o");
    s().waitForMarker("I");
    assert.equal(text(s()), "a\n");
  });
});

describe("leap", () => {
  const s = () =>
    session("leap", {
      promptMarker: true,
      surround: true,
      subword: true,
      targets: true,
      changeWritesRegister: false,
      leap: true,
    });

  it("jumps to a labelled match of a two-character pattern", () => {
    setPrompt(s(), "foo bar baz");
    s().send("0");
    s().waitForCursor({ line: 0, col: 0 });
    s().send("BSpace");
    s().type("ba");
    // The bar paints every label over the matches before any jump key arrives.
    s().waitUntil(
      () => s().capture().includes("foo sar daz"),
      "the leap labels on the matches",
    );
    assert.match(
      s().raw(),
      /\x1b\[1;31ms\x1b\[22m\x1b\[39m/,
      "labels paint bold red, as LeapLabels",
    );
    s().send("s");
    s().waitForCursor({ line: 0, col: 4 });
  });

  it("labels the only match and jumps when its key arrives", () => {
    setPrompt(s(), "hello world");
    s().send("0");
    s().waitForCursor({ line: 0, col: 0 });
    s().send("BSpace");
    s().type("w");
    // Leap never jumps on its own: the match carries a label until a key picks it.
    s().waitUntil(
      () => s().capture().includes("hello sorld"),
      "the label over the only match",
    );
    s().send("s");
    s().waitForCursor({ line: 0, col: 6 });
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
    s().waitForText(/EDITED/);
    assert.equal(text(s()), "draft text EDITED");
  });
});

describe("cursor shape", () => {
  const s = () => session("shape", { promptMarker: true, cursorShape: true });

  it("asks the terminal for a bar in INSERT and a block in NORMAL", () => {
    assert.match(s().raw(), /\x1b\[6 q/, "INSERT asks for a bar cursor");
    toNormal(s());
    assert.match(s().raw(), /\x1b\[2 q/, "NORMAL asks for a block cursor");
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
    s().waitForText("", 4000);
  });

  it("submits the draft with :wq", () => {
    setPrompt(s(), "/vimify");
    s().send(":");
    s().waitForMarker(":");
    s().type("wq");
    s().send("Enter");
    s().waitForText("", 4000);
  });

  it("submits the draft with :x", () => {
    setPrompt(s(), "/vimify");
    s().send(":");
    s().waitForMarker(":");
    s().type("x");
    s().send("Enter");
    s().waitForText("", 4000);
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

process.on("exit", stopAll);
process.on("SIGINT", () => process.exit(1));
process.on("SIGTERM", () => process.exit(1));
process.once("exit", killServer);
