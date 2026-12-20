/** @jsxImportSource @oh-my-pi/pi-tui */
// src/tui/src/ui/views/ReplyBlock.tsx

import { For, Show, type JSXNode } from "@oh-my-pi/pi-tui";
import type { ThoughtEntry, TranscriptEntry } from "../store-types.js";

type ReplyEntry = Extract<TranscriptEntry, { kind: "reply" }>;

export interface ReplyBlockProps {
  readonly entry: ReplyEntry;
}

function ThoughtSection({ thought }: { readonly thought: ThoughtEntry }): JSXNode {
  return (
    <section
      key={thought.id}
      propKey={thought.id}
      chatPart="thought"
      role={() => (thought.live() ? "omp.thinking.live" : "omp.thinking")}
      head={() => {
        const label = thought.kind === "reason" ? "Reasoning" : "Thinking";
        const took = thought.tookMs();
        if (thought.live()) return `${label}…`;
        if (took !== undefined && took >= 1000) return `${label} · ${(took / 1000).toFixed(1)}s`;
        return label;
      }}
      collapsible={true}
      collapsed={thought.collapsed}
      took={thought.tookMs}
      onToggle={(collapsed) => thought.collapsed.set(collapsed)}
    >
      <md text={thought.text} stream={thought.live} />
    </section>
  );
}

export function ReplyBlock({ entry }: ReplyBlockProps): JSXNode {
  return (
    <col
      key={entry.id}
      chatPart="reply"
      role="omp.assistant"
      gap="sm"
    >
      <For each={entry.thoughts}>
        {(thought) => <ThoughtSection thought={thought} />}
      </For>
      <Show when={() => entry.text().trim().length > 0}>
        <md key={`${entry.id}.md`} text={entry.text} stream={entry.streaming} />
      </Show>
      <Show when={entry.interrupted}>
        <text spans={[{ t: "Interrupted", s: "muted em" }]} />
      </Show>
    </col>
  );
}
