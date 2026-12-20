/** @jsxImportSource @oh-my-pi/pi-tui */
// src/tui/src/ui/views/ContextOverlay.tsx
//
// Native Tern `omp.overlay.report` / `omp.context` modal overlay for `/context`
// and clicking the composer context meter bar. Renders a stacked multi-segment
// `<meter>` with compaction threshold mark + hatched Auto-Compact Buffer,
// interactive category breakdown rows, and a right-hand drilldown panel for the
// selected category's entries. Also degrades cleanly under ANSI terminal mode.

import { Show, type JSXNode } from "@oh-my-pi/pi-tui";
import {
  formatCompactTokens,
  formatExactTokens,
  formatSharePct,
  type ContextBreakdown,
  type ContextCategory,
} from "../context-breakdown.js";
import type { MotokoUIStore } from "../store.js";

export interface ContextOverlayProps {
  readonly store: MotokoUIStore;
}

const MAX_DETAIL_ROWS = 10;

function roomSummaryText(ov: ContextBreakdown): string {
  if (ov.limitDisabled) return "Context limit disabled in profile";
  if (ov.limitTokens <= 0) return "Context window unknown (not in model-catalog.json)";
  if (ov.autoCompactPct !== null) {
    if (ov.roomTokens > 0) {
      return `${formatCompactTokens(ov.roomTokens)} left before auto-compaction at ${ov.autoCompactPct}%`;
    }
    return `Auto-compaction threshold reached (${ov.autoCompactPct}%)`;
  }
  return `${formatCompactTokens(ov.freeTokens)} free · no compactor loaded`;
}

function categoryRole(cat: ContextCategory): string {
  if (cat.kind === "buffer") return "omp.context.cat.buffer";
  if (cat.kind === "free") return "omp.context.cat.free";
  return "omp.context.cat";
}

export function ContextOverlay({ store }: ContextOverlayProps): JSXNode {
  return (
    <Show when={store.contextOverlay}>
      {(ov) => {
        const usedPct = ov.limitTokens > 0 ? Math.round((ov.usedTokens / ov.limitTokens) * 100) : 0;
        const usedValue = ov.limitTokens > 0 ? Math.max(0, Math.min(1, ov.usedTokens / ov.limitTokens)) : null;

        return (
          <overlay
            key="context.overlay"
            anchor="center"
            size="lg"
            modal={true}
            role="omp.overlay.report"
            head={[
              { t: "Context", s: "strong" },
              { t: ` · ${ov.model || "unknown"}`, s: "muted" },
            ]}
            actions={{ outside: "context.close" }}
            onAction={() => store.closeContextOverlay()}
          >
            <col gap="md">
              <col role="omp.report.body">
                <col role="omp.context">
                  <row role="omp.context.summary" align="baseline" wrap={true}>
                    <text
                      role="omp.context.used"
                      grow={1}
                      wrap="none"
                      spans={[
                        { t: formatCompactTokens(ov.usedTokens), s: "strong" },
                        {
                          t:
                            ov.limitTokens > 0
                              ? ` of ${formatCompactTokens(ov.limitTokens)} tokens · ${usedPct}%`
                              : " tokens · window unknown",
                          s: "dim",
                        },
                      ]}
                    />
                    <text
                      role="omp.context.room"
                      wrap="none"
                      text={roomSummaryText(ov)}
                    />
                  </row>

                  <Show when={() => ov.limitTokens > 0}>
                    <meter
                      key="context.bar"
                      value={usedValue}
                      style="bar"
                      size="lg"
                      parts={ov.meterParts}
                      marks={ov.meterMarks}
                      aria="Context usage by category"
                    />
                  </Show>

                  <row role="motoko.context.split" gap="lg" align="stretch">
                    <col role="omp.context.cats" grow={1}>
                      {ov.categories.map((cat) => (
                        <row
                          key={`cat.${cat.id}`}
                          role={categoryRole(cat)}
                          align="center"
                          mark={() => (store.contextSelectedId() === cat.id ? "pick" : undefined)}
                          title={`${cat.label} · ${formatExactTokens(cat.tokens)} tokens`}
                          actions={{ click: `context.cat=${cat.id}` }}
                          onAction={() => store.selectContextCategory(cat.id)}
                        >
                          <text
                            role="omp.context.swatch"
                            wrap="none"
                            spans={[{ t: cat.swatch, s: cat.token }]}
                          />
                          <text
                            role="omp.context.label"
                            grow={1}
                            wrap="none"
                            truncate="end"
                            text={cat.label}
                          />
                          <text
                            role="omp.context.tokens"
                            wrap="none"
                            text={formatCompactTokens(cat.tokens)}
                          />
                          <text
                            role="omp.context.share"
                            wrap="none"
                            text={formatSharePct(cat.tokens, ov.limitTokens)}
                          />
                        </row>
                      ))}
                    </col>

                    <Show
                      when={() => {
                        const sel = ov.categories.find((c) => c.id === store.contextSelectedId());
                        return sel && sel.items.length > 0 ? sel : null;
                      }}
                    >
                      {(sel) => {
                        const visible = sel.items.slice(0, MAX_DETAIL_ROWS);
                        const hiddenCount = Math.max(0, sel.items.length - visible.length);
                        return (
                          <col key={`detail.${sel.id}`} role="motoko.context.detail-pane" gap="xs">
                            <text
                              role="omp.context.snap.head"
                              wrap="none"
                              spans={[
                                { t: sel.label, s: "strong" },
                                {
                                  t: ` · ${sel.items.length} ${sel.items.length === 1 ? "entry" : "entries"}`,
                                  s: "dim",
                                },
                              ]}
                            />
                            {visible.map((item, idx) => (
                              <row
                                key={`item.${idx}`}
                                role="omp.context.snap.row"
                                align="baseline"
                                gap="sm"
                                title={item.detail ? `${item.label} — ${item.detail}` : item.label}
                              >
                                <text
                                  role="omp.context.label"
                                  grow={1}
                                  wrap="none"
                                  truncate="end"
                                  text={item.label}
                                />
                                <Show when={() => Boolean(item.detail)}>
                                  <text
                                    role="omp.context.detail"
                                    wrap="none"
                                    truncate="end"
                                    text={item.detail ?? ""}
                                  />
                                </Show>
                                <text
                                  role="omp.context.tokens"
                                  wrap="none"
                                  text={formatCompactTokens(item.tokens)}
                                />
                              </row>
                            ))}
                            <Show when={() => hiddenCount > 0}>
                              <text
                                role="omp.context.snap.note"
                                wrap="none"
                                text={`+${hiddenCount} more ${hiddenCount === 1 ? "entry" : "entries"}`}
                              />
                            </Show>
                          </col>
                        );
                      }}
                    </Show>
                  </row>

                  <text
                    role="omp.context.snap.note"
                    wrap="word"
                    text={
                      ov.reconciled
                        ? "Category totals split Used by estimated share; the entries inside may not add up to them."
                        : "Pre-turn estimate from workspace files and active tool schemas."
                    }
                  />
                </col>
              </col>

              <row role="omp.actions" gap="sm" align="center">
                <spacer grow={1} />
                <row
                  key="context.close"
                  role="omp.btn"
                  gap="xs"
                  align="center"
                  actions={{ click: "close" }}
                  title="Close  esc"
                  onAction={() => store.closeContextOverlay()}
                >
                  <text text="Close" />
                  <kbd keys={["escape"]} />
                </row>
              </row>
            </col>
          </overlay>
        );
      }}
    </Show>
  );
}
