/** @jsxImportSource @oh-my-pi/pi-tui */
// src/tui/src/ui/views/WorkTapeOverlay.tsx
//
// Full-size Work Tape timeline overlay (`omp.tape`, documented in
// `tern docs protocol/surfaces#tape`) showing Compose attempts and parked
// Herdr delegate spans across time.

import { For, Show, type JSXNode } from "@oh-my-pi/pi-tui";
import type { MotokoUIStore } from "../store.js";

export interface WorkTapeOverlayProps {
  readonly store: MotokoUIStore;
  readonly now?: () => number;
}

export function WorkTapeOverlay({ store, now = () => Date.now() }: WorkTapeOverlayProps): JSXNode {
  return (
    <Show when={store.tapeOpen}>
      <overlay
        key="tape.overlay"
        size="full"
        modal={true}
        role="omp.overlay.tape"
        head="Work Tape"
        actions={{ outside: "fleet.tape=off" }}
        onAction={(act, ev) => store.handleTrayAction(act, typeof ev.value === "string" ? ev.value : undefined)}
      >
        <col
          key="omp.tape"
          role="omp.tape"
          start={() => {
            const items = store.trayItems();
            if (items.length === 0) return store.sessionStartMs;
            return Math.min(...items.map((i) => i.startedAt));
          }}
          now={() => now()}
          follow={true}
          onAction={(act, ev) => store.handleTrayAction(act, typeof ev.value === "string" ? ev.value : undefined)}
        >
          <For each={store.trayItems}>
            {(item) => (
              <col
                key={`lane.${item.ref}`}
                role="omp.tape.lane"
                propRef={item.ref}
                name={item.name}
                kind={item.item}
                status={item.status}
                meta={item.meta ?? item.model}
              >
                {item.spans.map((span, idx) => (
                  <row
                    key={`span.${idx}`}
                    role="omp.tape.span"
                    t0={span.t0}
                    t1={span.t1}
                    state={span.state}
                    label={span.label}
                  />
                ))}
              </col>
            )}
          </For>
        </col>
      </overlay>
    </Show>
  );
}
