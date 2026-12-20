/** @jsxImportSource @oh-my-pi/pi-tui */
// src/tui/src/ui/views/ScratchpadCard.tsx

import { For, Show, type JSXNode } from "@oh-my-pi/pi-tui";
import type { TspTone } from "@oh-my-pi/pi-wire";
import type { ScratchpadCellView, TranscriptEntry } from "../store-types.js";

type ScratchpadEntry = Extract<TranscriptEntry, { kind: "scratchpad" }>;

export interface ScratchpadCardProps {
  readonly entry: ScratchpadEntry;
}

function cellBadges(view: ScratchpadCellView): Array<{ text: string; tone?: TspTone }> {
  const { cell } = view;
  const badges: Array<{ text: string; tone?: TspTone }> = [{ text: cell.language, tone: "info" }];

  const ail = cell.metadata?.ailang;
  if (ail) {
    badges.push({ text: `check:${ail.check}`, tone: ail.check === "passed" ? "success" : "error" });
    const vTone: TspTone =
      ail.verify === "verified" ? "success" : ail.verify === "failed" ? "error" : ail.verify === "timeout" ? "warning" : "muted";
    badges.push({ text: `z3:${ail.verify}`, tone: vTone });
    if (ail.committed) badges.push({ text: "committed", tone: "accent" });
  }

  const lean = cell.metadata?.lean;
  if (lean) {
    badges.push({ text: `elab:${lean.elaborated}`, tone: lean.elaborated === "passed" ? "success" : "error" });
    const pTone: TspTone =
      lean.proof === "verified" ? "success" : lean.proof === "failed" ? "error" : lean.proof === "sorry" ? "warning" : "muted";
    badges.push({ text: `proof:${lean.proof}`, tone: pTone });
    if ((lean.sorries ?? 0) > 0) badges.push({ text: `${lean.sorries} sorry`, tone: "warning" });
    if ((lean.unexpectedAxioms?.length ?? 0) > 0) {
      badges.push({ text: `axioms:${lean.unexpectedAxioms!.join(",")}`, tone: "warning" });
    }
    if (lean.committed) badges.push({ text: "committed", tone: "accent" });
  }

  return badges;
}

function scratchpadCodeLang(language: string): string {
  const lower = language.trim().toLowerCase();
  if (lower === "ail" || lower === "ailang") return "ailang";
  if (lower === "py" || lower === "python") return "python";
  if (lower === "js" || lower === "javascript") return "javascript";
  if (lower === "ts" || lower === "typescript") return "typescript";
  if (lower === "lean" || lower === "lean4") return "lean";
  if (lower === "sh" || lower === "bash" || lower === "zsh") return "bash";
  return lower || "text";
}

function ScratchpadCellBlock({ view }: { readonly view: ScratchpadCellView }): JSXNode {
  const { cell, images } = view;
  const ok = cell.exit_code === 0 && !cell.error;
  const dur = typeof cell.durationMs === "number" ? `${Math.max(0, Math.round(cell.durationMs))}ms` : "";
  const badges = cellBadges(view);
  const ailangFns = cell.metadata?.ailang?.functions ?? [];
  const leanThms = cell.metadata?.lean?.theorems ?? [];

  return (
    <section
      key={`cell.${cell.index}`}
      head={`${ok ? "✓" : "✗"} [${cell.index + 1}] ${cell.title || cell.language}${dur ? ` (${dur})` : ""}`}
      collapsible={true}
      collapsed={false}
    >
      <col gap="xs">
        <row role="motoko.scratchpad.cell-head" gap="xs" wrap={true}>
          {badges.map((b, i) => (
            <badge key={`b.${i}`} text={b.text} tone={b.tone} />
          ))}
        </row>

        {typeof cell.code === "string" && cell.code.trim().length > 0 && (
          <code
            key={`code.${cell.index}`}
            text={cell.code}
            lang={scratchpadCodeLang(cell.language)}
            numbers={true}
            preview={{ lines: 8 }}
          />
        )}

        {ailangFns.length > 0 && (
          <kv
            items={ailangFns.map((f) => ({
              k: f.function,
              v: f.detail ? `${f.status} (${f.detail})` : f.status,
            }))}
          />
        )}

        {leanThms.length > 0 && (
          <kv
            items={leanThms.map((t) => ({
              k: t.name,
              v: t.axioms?.length ? `${t.status} · axioms: ${t.axioms.join(", ")}` : t.status,
            }))}
          />
        )}

        {cell.stdout.trim().length > 0 && (
          <ansi text={cell.stdout} preview={{ lines: 12 }} />
        )}

        {cell.stderr.trim().length > 0 && (
          <ansi text={cell.stderr} tone="error" preview={{ lines: 8 }} />
        )}

        {cell.error && (
          <text
            tone="error"
            spans={[
              { t: `${cell.error.ename}: `, s: "error strong" },
              { t: cell.error.evalue, s: "error" },
            ]}
          />
        )}

        {cell.displays.map((d, di) => {
          if (d.type === "markdown" && typeof d.data === "string") {
            return <md key={`md.${di}`} text={d.data} />;
          }
          if (d.type === "json") {
            return <json key={`json.${di}`} value={d.data} />;
          }
          return null;
        })}

        {images.map((img, ii) =>
          img.blob ? (
            <image
              key={`img.${ii}`}
              blob={img.blob.blob}
              w={img.blob.width}
              h={img.blob.height}
              alt={img.title}
              actions={{ click: "zoom" }}
            />
          ) : (
            <text key={`imgfb.${ii}`} spans={[{ t: img.fallbackLabel, s: "muted" }]} />
          ),
        )}
      </col>
    </section>
  );
}

export function ScratchpadCard({ entry }: ScratchpadCardProps): JSXNode {
  return (
    <tool
      key={entry.id}
      propKey={entry.key}
      name="eval"
      title="Scratchpad"
      target={() => {
        const list = entry.cells();
        return `${list.length} ${list.length === 1 ? "cell" : "cells"}`;
      }}
      targetKind="text"
      meta={() => {
        const list = entry.cells();
        const passed = list.filter((v) => v.cell.exit_code === 0 && !v.cell.error).length;
        const failed = list.length - passed;
        const totalMs = list.reduce((acc, v) => acc + (v.cell.durationMs ?? 0), 0);
        const parts = [`✓${passed}`];
        if (failed > 0) parts.push(`✗${failed}`);
        if (totalMs > 0) parts.push(`${Math.round(totalMs)}ms`);
        return parts;
      }}
      status={() => {
        const list = entry.cells();
        const anyFailed = list.some((v) => v.cell.exit_code !== 0 || Boolean(v.cell.error));
        return anyFailed ? "error" : "done";
      }}
      at={entry.at}
      collapsible={true}
      collapsed={() => !entry.expanded()}
      preview="children"
      onToggle={(collapsed) => entry.expanded.set(!collapsed)}
    >
      <Show when={() => entry.cells().length > 0}>
        <For each={entry.cells}>
          {(view) => <ScratchpadCellBlock view={view} />}
        </For>
      </Show>
    </tool>
  );
}
