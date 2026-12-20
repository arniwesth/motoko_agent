/** @jsxImportSource @oh-my-pi/pi-tui */
// src/tui/src/ui/views/TranscriptItem.tsx

import { effect, isUiNode, settle, type JSXNode } from "@oh-my-pi/pi-tui";
import type { MotokoUIStore } from "../store.js";
import type { TranscriptEntry } from "../store-types.js";
import { ComposeCard } from "./ComposeCard.js";
import { ReplyBlock } from "./ReplyBlock.js";
import { ScratchpadCard } from "./ScratchpadCard.js";
import { ToolCard } from "./ToolCard.js";

export interface TranscriptItemProps {
  readonly entry: TranscriptEntry;
  readonly store: MotokoUIStore;
  readonly now?: () => number;
}

function attachSettle(node: JSXNode, entry: TranscriptEntry): JSXNode {
  if (isUiNode(node)) {
    effect(() => {
      if (entry.settled()) settle(node);
    });
  }
  return node;
}

export function TranscriptItem({ entry, store, now = () => Date.now() }: TranscriptItemProps): JSXNode {
  switch (entry.kind) {
    case "prompt":
      return attachSettle(
        <col key={entry.id} chatPart="prompt" role="omp.user">
          <md text={entry.text} />
        </col>,
        entry,
      );

    case "reply":
      return attachSettle(
        <col key={entry.id}>
          <ReplyBlock entry={entry} />
        </col>,
        entry,
      );

    case "tool":
      return attachSettle(
        <col key={entry.id}>
          <ToolCard tool={entry.tool} now={now} />
        </col>,
        entry,
      );

    case "scratchpad":
      return attachSettle(
        <col key={entry.id}>
          <ScratchpadCard entry={entry} />
        </col>,
        entry,
      );

    case "compose":
      return attachSettle(
        <col key={entry.id}>
          <ComposeCard compose={entry.compose} now={now} />
        </col>,
        entry,
      );

    case "receipt":
      return attachSettle(
        <col
          key={entry.id}
          chatPart="note"
          role="omp.fleet.receipt"
          propRef={entry.ref}
          status={entry.status}
          gap="xs"
        >
          <row gap="xs" align="center">
            <text
              spans={[
                { t: entry.name, s: "strong" },
                {
                  t: ` ${entry.verb}`,
                  s: entry.status === "done" ? "success" : entry.status === "failed" ? "error" : "muted",
                },
                ...(entry.meta.length > 0 ? [{ t: ` · ${entry.meta.join(" · ")}`, s: "dim num" }] : []),
              ]}
            />
            <spacer />
            <button
              text="Show"
              variant="quiet"
              size="sm"
              actions={{ click: `tray.open=${entry.ref}` }}
              onAction={() => store.handleTrayAction("tray.open", entry.ref)}
            />
          </row>
          {entry.summary && <text spans={[{ t: entry.summary, s: "muted" }]} truncate="end" />}
        </col>,
        entry,
      );

    case "notice":
      return attachSettle(
        <card
          key={entry.id}
          chatPart="notice"
          tone={entry.tone}
          head={entry.title}
          variant={entry.title ? undefined : "bare"}
        >
          <text
            spans={[
              {
                t: entry.text,
                s:
                  entry.tone === "error"
                    ? "error"
                    : entry.tone === "warning"
                      ? "warning"
                      : entry.tone === "success"
                        ? "success"
                        : entry.tone === "info"
                          ? "info"
                          : "muted",
              },
            ]}
          />
        </card>,
        entry,
      );
  }
}
