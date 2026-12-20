/** @jsxImportSource @oh-my-pi/pi-tui */
// src/tui/src/ui/views/Composer.tsx
//
// Canonical Tern `omp.editor` / `omp.composer.*` composer layout aligned with
// stencil-hq/tern (`app/tern-acpchat/src/view/dock.rs`, `app/tern-surface/src/bar.rs`,
// and `app/tern-surface/styles/omp-composer.css`).

import { nativeRendering, Show, type Accessor, type JSXNode, type KeyEvent, type UiNode } from "@oh-my-pi/pi-tui";
import type { TspSpan } from "@oh-my-pi/pi-wire";
import { createCommandAutocompleteProvider, type AutocompleteItem } from "../../commands.js";
import { describeGitSummary, isGitSummaryDirty } from "../git-inspect.js";
import { formatContextUsage } from "../helpers/legacy.js";
import type { MotokoUI } from "../contract.js";
import type { MotokoUIStore } from "../store.js";

export interface ComposerProps {
  readonly store: MotokoUIStore;
  readonly uiFacade?: MotokoUI;
  readonly checkoutShown?: Accessor<boolean>;
  readonly onEditorRef?: (node: UiNode) => void;
}

function compactTokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1).replace(/\.0$/, "")}M`;
  if (n >= 1_000) return `${Math.round(n / 1_000)}K`;
  return String(n);
}

/**
 * Compact model label for the composer pill (matching omp's short pill display)
 * so long routed IDs like `openrouter/deepseek/deepseek-v4.1-flash-1214` don't
 * crowd out Tern's native folder / git-branch / PR chips in `omp.composer.bar`.
 * The full model ID remains in the tooltip, WelcomeCard, /model picker, and /context.
 */
function shortModelLabel(model: string): string {
  const trimmed = model.trim();
  if (!trimmed) return "select model";
  if (trimmed === "openrouter/auto") return trimmed;
  const parts = trimmed.split("/").filter(Boolean);
  if (parts.length >= 2) {
    return parts[parts.length - 1]!;
  }
  return trimmed;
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
    if (store.gitOverlay() !== null) {
      if (key.id === "ctrl+c") return false;
      if (key.id === "escape") return store.handleEscape();
      if (key.id === "up" || key.id === "k") {
        store.moveGitSelection(-1);
        return true;
      }
      if (key.id === "down" || key.id === "j") {
        store.moveGitSelection(1);
        return true;
      }
      if (key.id === "tab" || key.id === "right" || key.id === "l") {
        store.cycleGitTab(1);
        return true;
      }
      if (key.id === "shift+tab" || key.id === "left" || key.id === "h") {
        store.cycleGitTab(-1);
        return true;
      }
      if (key.id === "1") {
        store.setGitTab("changes");
        return true;
      }
      if (key.id === "2") {
        store.setGitTab("commits");
        return true;
      }
      if (key.id === "3") {
        store.setGitTab("branches");
        return true;
      }
      if (key.id === "r") {
        store.refreshGitOverlay();
        return true;
      }
      return true;
    }
    if (store.contextOverlay() !== null) {
      if (key.id === "ctrl+c") return false;
      if (key.id === "escape") return store.handleEscape();
      if (key.id === "up" || key.id === "k") {
        store.moveContextCategory(-1);
        return true;
      }
      if (key.id === "down" || key.id === "j") {
        store.moveContextCategory(1);
        return true;
      }
      return true;
    }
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
      <Show when={store.contextBar}>
        {(u) => {
          const share = Math.max(0, Math.min(1, u.tokensEst / u.limit));
          const pct = Math.round(share * 100);
          return (
            <meter
              key="context"
              role="omp.composer.context"
              style="bar"
              value={share}
              label={`${pct}%`}
              total={compactTokens(u.limit)}
              thresholds={{ warn: 0.6, bad: 0.85 }}
              title={`Context ${pct}% used (${compactTokens(u.tokensEst)} of ${compactTokens(u.limit)} tokens) — click or /context to inspect`}
              actions={{ click: "context.open" }}
              onAction={() => store.openContextOverlay()}
            />
          );
        }}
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

      <row key="line" role="omp.composer.line" align="start" gap="sm">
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
            return "Ask Motoko anything… (/model, /profile, /context, /git)";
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

      <row key="bar" role="omp.composer.bar" gap="sm" align="center">
        <row
          key="model"
          role="omp.composer.model"
          align="center"
          gap="xs"
          title={() => `Switch model (${store.model() || "none"})`}
          actions={{ click: "model.pick" }}
          onAction={() => store.onRequestModelPicker?.()}
        >
          <icon key="icon" name="model" />
          <text
            key="name"
            spans={() => [{ t: shortModelLabel(store.model()) }]}
            wrap="none"
          />
          <icon key="chev" name="chev" />
        </row>

        <row
          key="mode"
          role="omp.composer.mode"
          align="center"
          gap="xs"
          title={() => `Switch profile (${store.profile()})`}
          actions={{ click: "profile.pick" }}
          onAction={() => store.onRequestProfilePicker?.()}
        >
          <text
            key="name"
            spans={() => [{ t: store.profile() }]}
            wrap="none"
          />
        </row>

        <status key="extras" role="omp.composer.extras" grow={1} transparent={true}>
          <Show when={() => !checkoutShown() && store.branch().length > 0}>
            <seg
              key="branch"
              role="omp.composer.fact"
              icon="git-branch"
              priority={3}
              tone={() => (isGitSummaryDirty(store.gitSummary()) ? "warning" : undefined)}
              spans={() => {
                const name = store.branch();
                const s = store.gitSummary();
                const spans: TspSpan[] = [{ t: name, s: isGitSummaryDirty(s) ? "warning" : "muted path" }];
                if (s) {
                  if (s.stagedCount > 0) spans.push({ t: ` +${s.stagedCount}`, s: "success" });
                  if (s.modifiedCount + s.conflictedCount > 0) {
                    spans.push({ t: ` *${s.modifiedCount + s.conflictedCount}`, s: "warning" });
                  }
                  if (s.untrackedCount > 0) spans.push({ t: ` ?${s.untrackedCount}`, s: "dim" });
                  if (s.ahead > 0) spans.push({ t: ` ↑${s.ahead}`, s: "accent" });
                  if (s.behind > 0) spans.push({ t: ` ↓${s.behind}`, s: "dim" });
                }
                return spans;
              }}
              title={() => {
                const s = store.gitSummary();
                return s
                  ? `${describeGitSummary(s)} — click or /git to inspect`
                  : `Git branch: ${store.branch()} — click or /git to inspect`;
              }}
              actions={{ click: "git.open" }}
              onAction={() => store.openGitOverlay()}
            />
          </Show>
          <Show when={() => !nativeRendering() && store.contextUsage() !== undefined}>
            <seg
              key="ctx-text"
              role="omp.composer.fact"
              priority={4}
              spans={() => {
                const u = store.contextUsage();
                if (!u) return [];
                const ratio = u.limit > 0 ? u.tokensEst / u.limit : 0;
                const style = ratio >= 0.85 ? "error num" : ratio >= 0.6 ? "warning num" : "muted num";
                return [{ t: formatContextUsage(u.tokensEst, u.limit), s: style }];
              }}
            />
          </Show>
          <Show when={() => store.memoryLabel().length > 0}>
            <seg
              key="mem"
              role="omp.composer.fact"
              priority={1}
              spans={() => [{ t: store.memoryLabel(), s: "dim num" }]}
            />
          </Show>
        </status>

        <Show
          when={() => store.isWaiting() && !store.isParked()}
          fallback={
            <kbd
              key="send"
              role="omp.composer.send"
              keys={["enter"]}
              title="Send prompt (Enter)"
              actions={{ click: "composer.send" }}
              onAction={() => store.submitText(store.draftText(), uiFacade)}
            />
          }
        >
          <text
            key="stop"
            role="omp.composer.stop"
            tone="error"
            title="Stop running turn (Esc)"
            spans={[{ t: "Stop" }]}
            wrap="none"
            actions={{ click: "composer.stop" }}
            onAction={() => store.handleEscape()}
          />
        </Show>
      </row>
    </col>
  );
}
