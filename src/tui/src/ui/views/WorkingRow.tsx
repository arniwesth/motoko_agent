/** @jsxImportSource @oh-my-pi/pi-tui */
// src/tui/src/ui/views/WorkingRow.tsx

import { Show, type JSXNode } from "@oh-my-pi/pi-tui";
import type { MotokoUIStore } from "../store.js";

export interface WorkingRowProps {
  readonly store: MotokoUIStore;
  readonly now?: () => number;
}

export function WorkingRow({ store, now = () => Date.now() }: WorkingRowProps): JSXNode {
  return (
    <Show when={store.isWaiting}>
      <row
        key="working"
        chatPart="working"
        role="omp.working"
        gap="sm"
        align="center"
      >
        <spinner style="starburst" />
        <elapsed age={() => Math.max(0, now() - store.runStateSinceMs())} format="short" />
        <text spans={[{ t: "·", s: "dim" }]} />
        <shimmer text={store.workingLabel} mode="classic" />
        <spacer />
        <button
          text="Stop"
          variant="quiet"
          size="sm"
          keys={["esc"]}
          actions={{ click: "interrupt" }}
          onAction={() => store.handleEscape()}
        />
      </row>
    </Show>
  );
}
