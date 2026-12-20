/** @jsxImportSource @oh-my-pi/pi-tui */
// src/tui/src/ui/views/Composer.tsx

import { Show, type Accessor, type JSXNode, type KeyEvent, type UiNode } from "@oh-my-pi/pi-tui";
import type { TspSpan } from "@oh-my-pi/pi-wire";
import { createCommandAutocompleteProvider, type AutocompleteItem } from "../../commands.js";
import { formatContextUsage } from "../helpers/legacy.js";
import type { MotokoUI } from "../contract.js";
import type { MotokoUIStore } from "../store.js";

export interface ComposerProps {
  readonly store: MotokoUIStore;
  readonly uiFacade?: MotokoUI;
  readonly checkoutShown?: Accessor<boolean>;
  readonly onEditorRef?: (node: UiNode) => void;
}

export function Composer({
  store,
  uiFacade,
  checkoutShown = () => false,
  onEditorRef,
}: ComposerProps): JSXNode {
  const autocomplete = createCommandAutocompleteProvider();
  let acAbort: AbortController | null = null;

  const refreshCompletion = (): void => {
    const text = store.draftText();
    const cursor = store.draftCursor();
    if (!text.startsWith("/") || text.includes("\n")) {
      acAbort?.abort();
      acAbort = null;
      store.completion.set(null);
      return;
    }
    acAbort?.abort();
    const controller = new AbortController();
    acAbort = controller;
    void autocomplete
      .getSuggestions([text], 0, cursor, { signal: controller.signal })
      .then((res) => {
        if (controller.signal.aborted) return;
        if (!res || res.items.length === 0) {
          store.completion.set(null);
          return;
        }
        store.completion.set({ items: res.items, prefix: res.prefix, selectedIndex: 0 });
      })
      .catch(() => {
        if (!controller.signal.aborted) store.completion.set(null);
      });
  };

  const acceptCompletion = (item: AutocompleteItem, prefix: string): void => {
    const text = store.draftText();
    const cursor = store.draftCursor();
    const applied = autocomplete.applyCompletion([text], 0, cursor, item, prefix);
    const nextLine = applied.lines[0] ?? "";
    const withSpace = nextLine.startsWith("/") && !nextLine.includes(" ") ? `${nextLine} ` : nextLine;
    store.setDraft(withSpace, withSpace.length);
    store.completion.set(null);
    refreshCompletion();
  };

  const handleEditorKey = (key: KeyEvent): boolean => {
    if (key.kind === "release") return false;
    const comp = store.completion();

    if (comp && comp.items.length > 0) {
      if (key.id === "up") {
        const next = (comp.selectedIndex - 1 + comp.items.length) % comp.items.length;
        store.completion.set({ ...comp, selectedIndex: next });
        return true;
      }
      if (key.id === "down") {
        const next = (comp.selectedIndex + 1) % comp.items.length;
        store.completion.set({ ...comp, selectedIndex: next });
        return true;
      }
      if (key.id === "tab") {
        const item = comp.items[comp.selectedIndex];
        if (item) acceptCompletion(item, comp.prefix);
        return true;
      }
      if (key.id === "escape") {
        store.completion.set(null);
        return true;
      }
    }

    if (key.id === "enter") {
      const currentText = store.draftText();
      // If slash completion matches a partial prefix (e.g. "/mo"), Enter completes if exact command not matched
      if (comp && comp.items.length > 0 && currentText.startsWith("/") && !currentText.includes(" ")) {
        const exact = comp.items.find((i) => `/${i.value}` === currentText.trim());
        if (!exact) {
          const picked = comp.items[comp.selectedIndex];
          if (picked) {
            acceptCompletion(picked, comp.prefix);
            return true;
          }
        }
      }
      store.submitText(currentText, uiFacade);
      return true;
    }

    if (key.id === "up") {
      const text = store.draftText();
      const cursor = store.draftCursor();
      const beforeCursor = text.slice(0, cursor);
      if (!beforeCursor.includes("\n")) {
        return store.recallHistory("up");
      }
    }

    if (key.id === "down") {
      const text = store.draftText();
      const cursor = store.draftCursor();
      const afterCursor = text.slice(cursor);
      if (!afterCursor.includes("\n")) {
        return store.recallHistory("down");
      }
    }

    return false;
  };

  return (
    <col
      key="composer"
      role="omp.editor"
      tone={() => (store.isWaiting() ? "pending" : undefined)}
      gap="xs"
    >
      <Show when={() => store.isParked() || store.runState() === "suspended"}>
        <row key="parked-banner" role="motoko.parked-banner" gap="sm" align="center">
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

      <Show when={store.completion}>
        {(comp) => (
          <card key="slash-complete" role="omp.composer.complete" inset={true}>
            <col gap="none">
              {comp.items.slice(0, 8).map((item, idx) => (
                <row
                  key={`ac.${item.value}`}
                  gap="sm"
                  align="center"
                  mark={idx === comp.selectedIndex ? "pick" : undefined}
                  actions={{ click: `ac=${idx}` }}
                  onAction={() => acceptCompletion(item, comp.prefix)}
                >
                  <text
                    spans={[
                      { t: item.label, s: idx === comp.selectedIndex ? "accent strong" : "strong" },
                      ...(item.description ? [{ t: `  ${item.description}`, s: "muted" }] : []),
                    ]}
                  />
                </row>
              ))}
            </col>
          </card>
        )}
      </Show>

      <row key="line" role="omp.editor.line" align="center" gap="xs">
        <editor
          key="ed"
          ref={(node) => onEditorRef?.(node)}
          text={store.draftText}
          cursor={store.draftCursor}
          anchor={store.draftAnchor}
          placeholder={() => {
            if (store.isParked()) return "Type operator input to wake…";
            if (store.runState() === "suspended") return "Send \"continue\" to resume this run…";
            if (store.isWaiting()) return "Task running — Esc to interrupt, /abort to stop…";
            return "Ask Motoko anything… (/model, /profile, /restart)";
          }}
          prompt={[{ t: "› ", s: "accent strong" }]}
          sendable={store.isSendable}
          maxLines={12}
          onEdit={(ev) => {
            store.applyDraftEdit(ev.from, ev.to, ev.text, ev.cursor, ev.len);
            refreshCompletion();
          }}
          onUndo={() => {
            store.undoDraft();
            refreshCompletion();
          }}
          onSend={(text) => store.submitText(text, uiFacade)}
          onKey={handleEditorKey}
        />
      </row>

      <row key="bar" role="omp.composer.bar" gap="sm" align="center" justify="between">
        <row gap="sm" align="center" wrap={true}>
          <text
            key="model"
            role="omp.composer.model"
            spans={() => [
              { t: store.model() || "select model", s: "accent" },
              { t: " ▾", s: "dim" },
            ]}
            actions={{ click: "model.pick" }}
            onAction={() => store.onRequestModelPicker?.()}
          />
          <text
            key="profile"
            role="omp.composer.extras"
            spans={() => [{ t: store.profile(), s: "muted" }]}
            actions={{ click: "profile.pick" }}
            onAction={() => store.onRequestProfilePicker?.()}
          />
          <Show when={() => !checkoutShown() && store.branch().length > 0}>
            <text
              key="branch"
              spans={() => [{ t: store.branch(), s: "dim path" }]}
            />
          </Show>
          <Show when={() => store.contextUsage() !== undefined}>
            <text
              key="usage"
              role="omp.composer.usage"
              spans={(): TspSpan[] => {
                const u = store.contextUsage();
                if (!u) return [];
                const ratio = u.limit > 0 ? u.tokensEst / u.limit : 0;
                const style = ratio >= 0.9 ? "error num" : ratio >= 0.75 ? "warning num" : "muted num";
                return [{ t: formatContextUsage(u.tokensEst, u.limit), s: style }];
              }}
            />
          </Show>
          <Show when={() => store.memoryLabel().length > 0}>
            <text
              key="mem"
              spans={() => [{ t: store.memoryLabel(), s: "dim num" }]}
            />
          </Show>
        </row>

        <Show
          when={() => store.isWaiting() && !store.isParked()}
          fallback={
            <button
              key="send"
              text="Send"
              variant="primary"
              size="sm"
              disabled={() => store.draftText().trim().length === 0}
              actions={{ click: "composer.send" }}
              onAction={() => store.submitText(store.draftText(), uiFacade)}
            />
          }
        >
          <button
            key="stop"
            text="Stop"
            variant="danger"
            size="sm"
            actions={{ click: "composer.stop" }}
            onAction={() => store.handleEscape()}
          />
        </Show>
      </row>
    </col>
  );
}
