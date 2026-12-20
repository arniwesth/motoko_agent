// src/tui/src/ui/keybindings.ts
//
// Global shortcut handler shared across Tern native and ANSI terminal backends.

import type { KeyEvent } from "@oh-my-pi/pi-tui";
import type { MotokoUIStore } from "./store.js";

/**
 * Handle global Motoko shortcuts that weren't consumed by the focused widget:
 *   - Ctrl+C: abort / quit
 *   - Esc: close overlays/peek or interrupt running/parked task
 *   - Ctrl+O: toggle expansion of scratchpad / compose / tool cards
 *   - Ctrl+T: cycle backward through thought/reasoning blocks
 */
export function handleGlobalKey(key: KeyEvent, store: MotokoUIStore): boolean {
  if (key.kind === "release") return false;

  if (key.id === "ctrl+c") {
    store.onAbort?.();
    return true;
  }

  if (key.id === "escape") {
    return store.handleEscape();
  }

  if (store.contextOverlay() !== null) {
    if (key.id === "up" || key.id === "k") {
      store.moveContextCategory(-1);
      return true;
    }
    if (key.id === "down" || key.id === "j") {
      store.moveContextCategory(1);
      return true;
    }
  }

  if (key.id === "ctrl+o") {
    store.toggleExpandCards();
    return true;
  }

  if (key.id === "ctrl+t") {
    return store.cycleThoughts();
  }

  return false;
}
