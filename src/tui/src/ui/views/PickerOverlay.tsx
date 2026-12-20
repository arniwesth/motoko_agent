/** @jsxImportSource @oh-my-pi/pi-tui */
// src/tui/src/ui/views/PickerOverlay.tsx

import { Show, type JSXNode, type KeyEvent, type UiNode } from "@oh-my-pi/pi-tui";
import type { TspPickerItem } from "@oh-my-pi/pi-wire";
import type { MotokoUIStore } from "../store.js";
import type { PickerState } from "../store-types.js";

export interface PickerOverlayProps {
  readonly store: MotokoUIStore;
  readonly onPickerRef?: (node: UiNode | null) => void;
}

function filteredIds(state: PickerState | null): string[] {
  if (!state) return [];
  const q = state.query.trim().toLowerCase();
  if (!q) return state.items.map((i) => i.id);
  return state.items
    .filter((i) => i.label.toLowerCase().includes(q) || (i.detail ?? "").toLowerCase().includes(q))
    .map((i) => i.id);
}

export function PickerOverlay({ store, onPickerRef }: PickerOverlayProps): JSXNode {
  const handleKey = (key: KeyEvent): boolean => {
    if (key.kind === "release") return false;
    if (key.id === "escape") {
      store.closePicker();
      return true;
    }
    if (key.id === "backspace") {
      const cur = store.picker()?.query ?? "";
      if (cur.length > 0) store.updatePickerQuery(cur.slice(0, -1));
      return true;
    }
    if (key.id === "ctrl+u") {
      store.updatePickerQuery("");
      return true;
    }
    if (key.text && !key.id.includes("ctrl+") && !key.id.includes("alt+") && !key.id.includes("super+")) {
      const cur = store.picker()?.query ?? "";
      store.updatePickerQuery(cur + key.text);
      return true;
    }
    return false;
  };

  return (
    <Show when={() => store.picker() !== null}>
      {() => (
        <picker
          key="motoko.picker"
          ref={(node) => onPickerRef?.(node)}
          title={() => store.picker()?.title ?? "Select"}
          noun={() => store.picker()?.noun ?? "items"}
          size="md"
          modal={true}
          search="head"
          query={() => store.picker()?.query ?? ""}
          placeholder={() => {
            const p = store.picker();
            return p?.loading ? "Loading…" : `Filter ${p?.noun ?? "items"}…`;
          }}
          items={(): TspPickerItem[] =>
            (store.picker()?.items ?? []).map((opt) => ({
              id: opt.id,
              label: opt.label,
              detail: opt.detail,
              badges: opt.badges ? [...opt.badges] : undefined,
            }))
          }
          order={() => filteredIds(store.picker())}
          selected={() => store.picker()?.selectedId ?? null}
          current={() => {
            const id = store.picker()?.currentId;
            return id ? [id] : undefined;
          }}
          total={() => store.picker()?.items.length ?? 0}
          actions={[{ id: "close", label: "Close", keys: ["esc"] }]}
          onSelect={(id) => store.selectPickerItem(id)}
          onActivate={(id) => store.activatePickerItem(id)}
          onAction={(act) => {
            if (act === "close") store.closePicker();
          }}
          onKey={handleKey}
        />
      )}
    </Show>
  );
}
