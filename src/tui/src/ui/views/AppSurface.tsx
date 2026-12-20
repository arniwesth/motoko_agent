/** @jsxImportSource @oh-my-pi/pi-tui */
// src/tui/src/ui/views/AppSurface.tsx
//
// Top-level @oh-my-pi/pi-tui surface binding main (transcript), dock
// (working row + subagent/delegate tray + composer), and layer (pickers,
// Work Tape, toasts). Shared identically by live AgentUI and Tier 2/3 tests.

import {
  createSurface,
  effect,
  For,
  Show,
  type Accessor,
  type Surface,
  type UiNode,
} from "@oh-my-pi/pi-tui";
import type { MotokoUI } from "../contract.js";
import type { MotokoUIStore } from "../store.js";
import { Composer } from "./Composer.js";
import { PickerOverlay } from "./PickerOverlay.js";
import { TranscriptItem } from "./TranscriptItem.js";
import { TrayDock } from "./TrayDock.js";
import { WelcomeCard } from "./WelcomeCard.js";
import { WorkingRow } from "./WorkingRow.js";
import { WorkTapeOverlay } from "./WorkTapeOverlay.js";

export interface CreateMotokoSurfaceOptions {
  readonly uiFacade?: MotokoUI;
  readonly hasTray?: Accessor<boolean>;
  readonly checkoutShown?: Accessor<boolean>;
  readonly now?: () => number;
}

export interface MotokoSurfaceHandle {
  readonly surface: Surface;
  readonly focusEditor: () => void;
}

export function createMotokoSurface(
  store: MotokoUIStore,
  options: CreateMotokoSurfaceOptions = {},
): MotokoSurfaceHandle {
  const now = options.now ?? (() => Date.now());
  let editorNode: UiNode | null = null;
  let pickerNode: UiNode | null = null;

  const surface = createSurface(() => ({
    main: (
      <col gap="sm">
        <WelcomeCard store={store} />
        <For each={store.entries}>
          {(entry) => <TranscriptItem entry={entry} store={store} now={now} />}
        </For>
      </col>
    ),
    dock: (
      <col gap="xs">
        <WorkingRow store={store} now={now} />
        <TrayDock store={store} hasTray={options.hasTray} now={now} />
        <Composer
          store={store}
          uiFacade={options.uiFacade}
          checkoutShown={options.checkoutShown}
          onEditorRef={(node) => {
            editorNode = node;
            if (store.picker() === null) surface.focus(node);
          }}
        />
      </col>
    ),
    layer: (
      <col>
        <PickerOverlay
          store={store}
          onPickerRef={(node) => {
            pickerNode = node;
            if (node) surface.focus(node);
          }}
        />
        <WorkTapeOverlay store={store} now={now} />
        <Show when={store.toastMessage}>
          {(toast) => (
            <toast
              key={`toast.${toast.id}`}
              text={toast.text}
              tone={toast.tone}
            />
          )}
        </Show>
      </col>
    ),
  }));

  // Keep focus aligned when overlays open/close
  effect(() => {
    const p = store.picker();
    if (p !== null && pickerNode) {
      surface.focus(pickerNode);
    } else if (p === null && editorNode) {
      surface.focus(editorNode);
    }
  });

  return {
    surface,
    focusEditor: () => {
      if (editorNode) surface.focus(editorNode);
    },
  };
}
