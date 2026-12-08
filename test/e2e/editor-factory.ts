/**
 * The base prompt editor the PTY suite installs before vimify loads.
 *
 * Pi's `getEditorComponent()` answers undefined until a custom editor fills
 * the slot, and vimify wraps only an existing factory, so the suite puts this
 * one in first. Load it ahead of `src/index.ts` with `-e`.
 *
 * The editor also copies its text and cursor to `VIMIFY_E2E_STATE`, so a test
 * reads exact state instead of scraping the pane.
 */

import { writeFileSync } from "node:fs";

import type {
  ExtensionAPI,
  ExtensionContext,
} from "@earendil-works/pi-coding-agent";
import { CustomEditor } from "@earendil-works/pi-coding-agent";

const STATE = process.env.VIMIFY_E2E_STATE;

class ProbeEditor extends CustomEditor {
  render(width: number): string[] {
    const lines = super.render(width);
    if (STATE) {
      try {
        writeFileSync(
          STATE,
          JSON.stringify({ cursor: this.getCursor(), text: this.getText() }),
        );
      } catch {
        // A missing file must not break the prompt.
      }
    }
    return lines;
  }
}

export default function (pi: ExtensionAPI): void {
  pi.on("session_start", (_event, ctx: ExtensionContext) => {
    ctx.ui.setEditorComponent(
      (tui, theme, keybindings) => new ProbeEditor(tui, theme, keybindings),
    );
  });
}
