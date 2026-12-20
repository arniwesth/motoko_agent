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
import { ContextOverlay } from "./ContextOverlay.js";
import { GitOverlay } from "./GitOverlay.js";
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

  let surface: Surface | undefined;

  surface = createSurface(() => ({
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
        <Show when={() => store.isParked() || store.runState() === "suspended"}>
          <row key="parked-banner" chatPart="hud" role="motoko.parked-banner" gap="sm" align="center">
            <icon name="clock" tone="warning" />
            <text
              spans={() => {
                const state = store.runState();
                if (state === "suspended") {
                  return [
                    { t: "Step budget reached · ", s: "warning strong" },
                    { t: "type a message to continue this run", s: "muted" },
                  ];
                }
                return [
                  { t: "Parked · ", s: "warning strong" },
                  { t: "type to wake with operator input, or press ", s: "muted" },
                  { t: "Esc", s: "key" },
                  { t: " to cancel", s: "muted" },
                ];
              }}
            />
          </row>
        </Show>
        <TrayDock store={store} hasTray={options.hasTray} now={now} />
        <Composer
          store={store}
          uiFacade={options.uiFacade}
          checkoutShown={options.checkoutShown}
          onEditorRef={(node) => {
            editorNode = node;
            if (surface && store.picker() === null) surface.focus(node);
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
            if (surface && node) surface.focus(node);
          }}
        />
        <WorkTapeOverlay store={store} now={now} />
        <ContextOverlay store={store} />
        <GitOverlay store={store} />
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

  const mountedSurface = surface;
  if (editorNode && store.picker() === null) mountedSurface.focus(editorNode);

  // Keep focus aligned when overlays open/close so keys never leak into the
  // composer editor behind a modal overlay (context / git / Work Tape).
  effect(() => {
    const p = store.picker();
    const modalOverlayOpen =
      store.contextOverlay() !== null || store.gitOverlay() !== null || store.tapeOpen();
    if (p !== null && pickerNode) {
      mountedSurface.focus(pickerNode);
    } else if (modalOverlayOpen) {
      mountedSurface.focus(null);
    } else if (editorNode) {
      mountedSurface.focus(editorNode);
    }
  });

  return {
    surface: mountedSurface,
    focusEditor: () => {
      if (editorNode) mountedSurface.focus(editorNode);
    },
  };
}
