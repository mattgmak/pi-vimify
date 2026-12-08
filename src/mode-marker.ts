/**
 * The mode marker: the ` N ` / ` I ` / ` V ` / ` L ` badge drawn before the
 * composer's first line, in the mode's colour.
 *
 * Pure: it takes the bar's rendered lines and returns them with the marker in
 * front of the first text line. That line shifts right by the marker's width.
 */

import type { Theme, ThemeToken } from "@earendil-works/pi-coding-agent";
import { sliceByColumn, visibleWidth } from "@earendil-works/pi-tui";

import type { LabelSide, SurfaceSync } from "./config.ts";
import type { Mode } from "./state.ts";

/** The letter each mode's marker draws, padded to three columns. */
const MARKER: Record<Mode, string> = {
  normal: " N ",
  insert: " I ",
  replace: " R ",
  search: " / ",
  visual: " V ",
  "visual-line": " L ",
  "visual-block": " B ",
};

/** The theme token each marker is painted with. */
const TOKEN: Record<Mode, ThemeToken> = {
  normal: "borderAccent",
  insert: "borderMuted",
  replace: "warning",
  search: "borderAccent",
  visual: "customMessageLabel",
  "visual-line": "customMessageLabel",
  "visual-block": "customMessageLabel",
};

/** Paints a mode's marker; built once from the active theme. */
export type MarkerPaint = (mode: Mode, text: string) => string;

/**
 * The marker painter for a theme.
 *
 * @param theme - Active theme.
 * @param labelSync - Per-mode label policy. Defaults paint every mode's marker.
 * @returns A painter that colours each mode's marker.
 */
export function markerPaint(
  theme: Theme,
  labelSync?: Partial<Record<Mode, SurfaceSync>>,
): MarkerPaint {
  return (mode, text) =>
    theme.fg(labelToken(mode, labelSync?.[mode] ?? "mode"), text);
}

/** The token a label policy paints with. */
export function labelToken(mode: Mode, policy: SurfaceSync): ThemeToken {
  if (policy === "thinking") return "thinkingMedium";
  return TOKEN[mode];
}

/**
 * Columns the marker takes on the composer's first line.
 *
 * @param mode - Mode whose marker is measured.
 * @param width - Bar width in cells. The marker yields when it fills the bar.
 * @returns The marker's width plus one space, or 0 when it does not fit.
 */
export function markerWidth(mode: Mode, width: number): number {
  const taken = visibleWidth(MARKER[mode]) + 1;
  return taken >= width ? 0 : taken;
}

/**
 * Draw the marker in front of one rendered line, shifting its text right.
 *
 * @param line - The bar's first text line, with Pi's escapes in it.
 * @param width - Bar width in cells. The shifted line stays inside it.
 * @param mode - Mode whose marker is drawn.
 * @param paint - Colours the marker, from `markerPaint`.
 * @returns The line with the marker in front, unchanged when it does not fit.
 */
export function shiftLine(
  line: string,
  width: number,
  mode: Mode,
  paint: MarkerPaint,
  side: LabelSide = "left",
): string {
  const taken = markerWidth(mode, width);
  if (taken === 0) return line;
  const marker = `${paint(mode, MARKER[mode])} `;
  if (side === "right") {
    return sliceByColumn(line, 0, width - taken) + marker;
  }
  return marker + sliceByColumn(line, 0, width - taken);
}

/**
 * Draw the marker on the bar's first text line.
 *
 * @param lines - The bar's rendered lines: border, text, border.
 * @param width - Bar width in cells.
 * @param mode - Mode whose marker is drawn.
 * @param paint - Colours the marker, from `markerPaint`.
 * @returns The lines with the marker on the first text line, unchanged when
 *   there is no such line or the marker does not fit.
 */
export function paintMarker(
  lines: string[],
  width: number,
  mode: Mode,
  paint: MarkerPaint,
  side: LabelSide = "left",
): string[] {
  if (lines.length < 3 || markerWidth(mode, width) === 0) return lines;
  const out = lines.slice();
  out[1] = shiftLine(lines[1] ?? "", width, mode, paint, side);
  return out;
}
