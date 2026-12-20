// src/tui/src/ui/theme.ts
//
// @oh-my-pi/pi-tui theme bridge + Motoko's surface-scoped Tern CSS sheet.
// Uses Tern's semantic CSS variables (--tc, --t1..--t4, --sf-ok, --sf-warn,
// --sf-bad) so both light and dark Tern themes work automatically.

import { currentTheme, setCurrentTheme } from "@oh-my-pi/pi-tui/theme/runtime";
import { loadThemeSync } from "@oh-my-pi/pi-tui/theme/loader";
import type { ResolvedTheme } from "@oh-my-pi/pi-tui/theme/theme";
import type { Accessor } from "@oh-my-pi/pi-tui";

/**
 * Surface-scoped stylesheet installed via TSP `s` verb when running in Tern.
 * Kept minimal so Tern's native Reader / Spine / Console skins own layout.
 */
export const MOTOKO_SURFACE_CSS = `
[data-role="motoko.welcome"] {
  border-color: rgb(from var(--accent) r g b / 28%);
}
[data-role="motoko.welcome.body"] {
  align-items: center;
  gap: 14px;
}
.sf-image[data-role="motoko.welcome.portrait"] {
  flex-shrink: 0;
  border-radius: 8px;
  object-fit: cover;
  image-rendering: pixelated;
  border: 1px solid rgb(from var(--accent) r g b / 35%);
}
[data-role="motoko.parked-banner"] {
  padding: 6px 10px;
  border-radius: 6px;
  background: rgb(from var(--sf-warn) r g b / 10%);
  border: 1px solid rgb(from var(--sf-warn) r g b / 28%);
}
[data-role="motoko.scratchpad.cell-head"] {
  gap: 6px;
  align-items: center;
}
[data-role="motoko.compose.verdict"] {
  gap: 6px;
  align-items: center;
}
.sf-overlay.sz-lg[data-role="omp.overlay.report"] .sf-ov-card {
  width: min(840px, 94vw);
}
.sf-overlay[data-role="omp.overlay.report"] [data-role="omp.report.body"] {
  max-height: min(560px, 78vh);
}
[data-role="motoko.git.toolbar"] {
  align-items: center;
  padding-bottom: 8px;
  border-bottom: 1px solid var(--l1);
}
[data-role="motoko.git.split"] {
  align-items: stretch;
  gap: 14px;
  min-height: 300px;
}
[data-role="motoko.git.list"] {
  flex: 0 0 265px;
  min-width: 220px;
  max-width: 290px;
  max-height: min(420px, 60vh);
  overflow-y: auto;
  align-items: stretch;
}
[data-role="motoko.git.list"] > .sf-row {
  width: 100%;
  box-sizing: border-box;
}
.sf-row[data-role="motoko.git.row"] {
  position: relative;
  padding: 6px 10px;
  border-radius: 6px;
  cursor: pointer;
}
.sf-row[data-role="motoko.git.row"]:hover {
  background-color: var(--fill-1);
}
.sf-row[data-role="motoko.git.row"][data-mark="pick"] {
  background-color: var(--fill-2);
  border-radius: 6px;
}
.sf-row[data-role="motoko.git.row"][data-mark="pick"]::after {
  content: "";
  position: absolute;
  left: 0;
  top: 5px;
  bottom: 5px;
  width: 2px;
  border-radius: 1px;
  background: var(--accent);
}
.sf-row[data-role="motoko.git.row"][data-mark="pick"] .sf-text[data-role="motoko.git.label"] {
  color: var(--accent);
  font-weight: 600;
}
[data-role="motoko.git.code"] {
  width: 14px;
  flex-shrink: 0;
  text-align: center;
}
[data-role="motoko.git.hash"] {
  flex-shrink: 0;
  font-size: 12px;
}
[data-role="motoko.git.meta"],
[data-role="motoko.git.stat"] {
  flex-shrink: 0;
  font-size: 11px;
  color: var(--t3);
}
[data-role="motoko.git.preview"] {
  flex: 1 1 420px;
  min-width: 0;
  max-height: min(420px, 60vh);
  overflow-y: auto;
  align-items: stretch;
  padding-left: 16px;
  box-shadow: inset 1px 0 0 var(--l1);
}
[data-role="motoko.git.preview-head"] {
  padding-bottom: 6px;
  border-bottom: 1px solid var(--l1);
}
[data-role="motoko.git.empty"] {
  padding: 14px 8px;
}
[data-role="motoko.git.more"] {
  padding: 6px 10px;
  font-size: 11px;
}
[data-role="motoko.git.hint"] {
  font-size: 11px;
  color: var(--t3);
}
[data-role="motoko.context.split"] {
  align-items: stretch;
  gap: 20px;
  margin-bottom: 12px;
}
[data-role="motoko.context.split"] > [data-role="omp.context.cats"] {
  flex: 1 1 320px;
  min-width: 280px;
  align-items: stretch;
}
[data-role="omp.context.cats"] > .sf-row {
  width: 100%;
  box-sizing: border-box;
}
[data-role="motoko.context.detail-pane"] {
  flex: 1 1 280px;
  min-width: 230px;
  align-items: stretch;
  padding-left: 18px;
  box-shadow: inset 1px 0 0 var(--l1);
}
[data-role="motoko.context.detail-pane"] > .sf-row {
  width: 100%;
  box-sizing: border-box;
}
.sf-row[data-role^="omp.context.cat"][data-mark="pick"] {
  background-color: var(--fill-2);
  border-radius: 6px;
}
.sf-row[data-role^="omp.context.cat"][data-mark="pick"]::after {
  content: "";
  position: absolute;
  left: 0;
  top: 5px;
  bottom: 5px;
  width: 2px;
  border-radius: 1px;
  background: var(--accent);
}
.sf-row[data-role^="omp.context.cat"][data-mark="pick"] .sf-text[data-role="omp.context.label"] {
  color: var(--accent);
  font-weight: 600;
}
.sf-row[data-role^="omp.context.cat"][data-mark="pick"] .sf-text[data-role="omp.context.tokens"] {
  color: var(--accent);
}
`.trim();

/** Resolve the reactive @oh-my-pi/pi-tui theme, respecting an optional theme name. */
export function resolvePiTuiTheme(name?: string): Accessor<ResolvedTheme> {
  if (name) {
    const normalized = name.trim().toLowerCase();
    if (normalized === "light" || normalized === "dark") {
      try {
        setCurrentTheme(loadThemeSync(normalized));
      } catch {
        // Keep default built-in dark theme on load failure.
      }
    }
  }
  return currentTheme;
}
