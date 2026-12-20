/** @jsxImportSource @oh-my-pi/pi-tui */
// src/tui/src/ui/views/TrayDock.tsx
//
// Floating subagent/delegate tray above the composer (Tern `omp.tray` protocol,
// documented in `tern docs protocol/surfaces#tray`), with a compact HUD pill
// fallback when running in terminals without the `tray` feature.

import { For, Show, type Accessor, type JSXNode } from "@oh-my-pi/pi-tui";
import type { MotokoUIStore } from "../store.js";
import type { TrayItemModel } from "../store-types.js";

export interface TrayDockProps {
  readonly store: MotokoUIStore;
  readonly hasTray?: Accessor<boolean>;
  readonly now?: () => number;
}

function TrayCard({ item, now }: { readonly item: TrayItemModel; readonly now: () => number }): JSXNode {
  const age = Math.max(0, (item.finishedAt ?? now()) - item.startedAt);
  return (
    <col
      key={`tray.${item.ref}`}
      role="omp.tray.card"
      item={item.item}
      propRef={item.ref}
      status={item.status}
      look={item.detailLines.length > 0}
      aria={`${item.name} ${item.status}`}
      gap="none"
    >
      <row role="omp.tray.head" gap="xs" align="center">
        <text role="omp.tray.name" spans={[{ t: item.name, s: "strong" }]} truncate="end" />
        <spacer />
        <elapsed
          role="omp.tray.time"
          age={age}
          stopped={item.finishedAt !== undefined ? age : undefined}
          format="short"
        />
        {item.toolsCount !== undefined && item.toolsCount > 0 && (
          <row role="omp.tray.tools" gap="none" align="center">
            <text spans={[{ t: `/${item.toolsCount}`, s: "dim num" }]} />
            <icon name="gear" />
          </row>
        )}
      </row>

      {item.why ? (
        <text role="omp.tray.why" spans={[{ t: item.why, s: "error" }]} truncate="end" />
      ) : (
        <text
          role="omp.tray.doing"
          spans={[
            { t: item.doingTool, s: "strong" },
            { t: ` ${item.doingText}`, s: "muted" },
          ]}
          truncate="end"
        />
      )}

      {(item.model || item.meta) && (
        <row role="omp.tray.meta" gap="xs" align="center" justify="between">
          {item.model && <text role="omp.tray.model" spans={[{ t: item.model, s: "dim" }]} truncate="end" />}
          {item.meta && <text role="omp.tray.stats" spans={[{ t: item.meta, s: "dim num" }]} />}
        </row>
      )}
    </col>
  );
}

function TrayPeek({ item, now, onClose }: { readonly item: TrayItemModel; readonly now: () => number; readonly onClose: () => void }): JSXNode {
  const age = Math.max(0, (item.finishedAt ?? now()) - item.startedAt);
  return (
    <col key={`peek.${item.ref}`} role="omp.tray.peek" propRef={item.ref} gap="xs">
      <row role="omp.tray.peek.head" gap="sm" align="center">
        <text role="omp.tray.name" spans={[{ t: item.name, s: "strong" }]} />
        {item.model && <text role="omp.tray.peek.meta" spans={[{ t: item.model, s: "muted" }]} />}
        <spacer />
        <elapsed age={age} stopped={item.finishedAt !== undefined ? age : undefined} format="short" />
        <button
          text="Close"
          variant="quiet"
          size="sm"
          actions={{ click: "peek.close" }}
          onAction={() => onClose()}
        />
      </row>
      <col role="omp.tray.tail" gap="none">
        {item.detailLines.map((line, idx) => (
          <row key={`ev.${idx}`} role="omp.tray.ev" state={item.status === "failed" ? "err" : item.status === "done" ? "ok" : "run"}>
            <text spans={[{ t: line, s: "muted" }]} />
          </row>
        ))}
      </col>
    </col>
  );
}

export function TrayDock({ store, hasTray = () => false, now = () => Date.now() }: TrayDockProps): JSXNode {
  return (
    <Show when={() => store.trayItems().length > 0}>
      <Show
        when={hasTray}
        fallback={
          <row key="tray-hud" chatPart="hud" gap="sm" align="center">
            <For each={store.trayItems}>
              {(item) => (
                <badge
                  key={`hud.${item.ref}`}
                  text={`${item.name} · ${item.status}`}
                  tone={
                    item.status === "failed"
                      ? "error"
                      : item.status === "running"
                        ? "pending"
                        : item.status === "done"
                          ? "success"
                          : "muted"
                  }
                />
              )}
            </For>
          </row>
        }
      >
        <col
          key="omp.tray"
          role="omp.tray"
          main={() => (store.isParked() ? "waiting" : store.isWaiting() ? "working" : "idle")}
          quiet={store.trayQuiet}
          focus={store.trayFocusNonce}
          peek={() => store.trayPeekRef() ?? undefined}
          hidden={() => store.trayItems().length === 0}
          onAction={(act, ev) => store.handleTrayAction(act, typeof ev.value === "string" ? ev.value : undefined)}
        >
          <For each={store.trayItems}>
            {(item) => <TrayCard item={item} now={now} />}
          </For>
          <Show
            when={() => {
              const ref = store.trayPeekRef();
              if (!ref) return null;
              return store.trayItems().find((i) => i.ref === ref) ?? null;
            }}
          >
            {(item) => <TrayPeek item={item} now={now} onClose={() => store.trayPeekRef.set(null)} />}
          </Show>
        </col>
      </Show>
    </Show>
  );
}
