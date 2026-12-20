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
