/**
 * The base prompt editor the PTY suite installs before vimify loads.
 *
 * Pi's `getEditorComponent()` answers undefined until a custom editor fills
 * the slot, and vimify wraps whatever the slot holds. Loading this editor
 * first lets a test read exact prompt state instead of scraping the pane.
 * Load it ahead of `src/index.ts` with `-e`.
 *
 * The editor copies its text and cursor to `VIMIFY_E2E_STATE` on every change.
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
