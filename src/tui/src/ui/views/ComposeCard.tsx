/** @jsxImportSource @oh-my-pi/pi-tui */
// src/tui/src/ui/views/ComposeCard.tsx

import { For, Show, type JSXNode } from "@oh-my-pi/pi-tui";
import type { TspTone } from "@oh-my-pi/pi-wire";
import type { ComposeAttemptView, ComposeModel } from "../store-types.js";

export interface ComposeCardProps {
  readonly compose: ComposeModel;
  readonly now?: () => number;
}

function verdictTone(verdict: ComposeAttemptView["claimcheckVerdict"]): TspTone {
  switch (verdict) {
    case "confirmed":
      return "success";
    case "disputed":
    case "vacuous":
      return "error";
    case "surprising_restriction":
      return "warning";
    default:
      return "muted";
  }
}

function extractAilangDraft(raw: string): string {
  const fence = "```ailang";
  const i = raw.indexOf(fence);
  if (i < 0) return raw;
  let body = raw.slice(i + fence.length).replace(/^\r?\n/, "");
  const end = body.indexOf("```");
  if (end >= 0) body = body.slice(0, end);
  return body;
}

function ComposeAttemptBlock({
  attempt,
  maxAttempts,
}: {
  readonly attempt: ComposeAttemptView;
  readonly maxAttempts: number;
}): JSXNode {
  const checkLabel =
    attempt.checkPassed === true
      ? "check passed"
      : attempt.checkPassed === false
        ? "check failed"
        : "pending";
  const codeText = attempt.snippet.trim() || extractAilangDraft(attempt.authorDelta).trim();

  return (
    <section
      key={`att.${attempt.attempt}`}
      head={`Attempt ${attempt.attempt}/${maxAttempts} · ${checkLabel}`}
      collapsible={true}
      collapsed={false}
    >
      <col gap="xs">
        {codeText.length > 0 && (
          <code text={codeText} lang="ailang" numbers={true} preview={{ lines: 12 }} />
        )}

        {attempt.authorError && (
          <text tone="error" spans={[{ t: `Author error: ${attempt.authorError}`, s: "error" }]} />
        )}

        {attempt.checkPassed === false && attempt.checkErrors && (
          <ansi text={attempt.checkErrors} tone="error" preview={{ lines: 8 }} />
        )}

        {attempt.retryReason && (
          <text spans={[{ t: `Retry: ${attempt.retryReason}`, s: "warning" }]} />
        )}

        {typeof attempt.exitCode === "number" && (
          <col gap="xs">
            <badge
              text={`exec exit=${attempt.exitCode}`}
              tone={attempt.exitCode === 0 ? "success" : "error"}
            />
            {attempt.stdout && attempt.stdout.trim().length > 0 && (
              <ansi text={attempt.stdout} preview={{ lines: 10 }} />
            )}
            {attempt.stderr && attempt.stderr.trim().length > 0 && (
              <ansi text={attempt.stderr} tone="error" preview={{ lines: 6 }} />
            )}
          </col>
        )}

        {attempt.claimcheckVerdict && (
          <col gap="xs">
            <row role="motoko.compose.verdict" gap="xs" align="center">
              <badge
                text={`claimcheck: ${attempt.claimcheckVerdict}`}
                tone={verdictTone(attempt.claimcheckVerdict)}
              />
              {attempt.claimcheckConfidence && (
                <badge text={`confidence: ${attempt.claimcheckConfidence}`} tone="muted" />
              )}
            </row>
            {attempt.claimcheckReason && (
              <text spans={[{ t: attempt.claimcheckReason, s: "muted" }]} />
            )}
          </col>
        )}
      </col>
    </section>
  );
}

export function ComposeCard({ compose, now = () => Date.now() }: ComposeCardProps): JSXNode {
  return (
    <agent
      key={compose.id}
      propKey={`compose.${compose.composeId}`}
      name={compose.composeId}
      agent="compose"
      task={compose.intent}
      model={compose.model}
      status={() => {
        const fin = compose.finishedAt();
        if (fin === undefined) return "running";
        return compose.exitCode() === 0 ? "done" : "failed";
      }}
      badges={() => {
        const list: Array<{ text: string; tone?: TspTone }> = [];
        if (compose.intentKind) list.push({ text: compose.intentKind, tone: "info" });
        const sf5 = compose.sf5();
        if (sf5) {
          list.push({
            text: `sf5:${sf5.status}`,
            tone: sf5.status === "pass" ? "success" : sf5.status === "issues" ? "error" : "muted",
          });
        } else if (compose.claimcheckEnabled) {
          list.push({ text: "sf5", tone: "muted" });
        }
        return list;
      }}
      stats={() => {
        const fin = compose.finishedAt();
        const attCount = compose.attempts().length;
        return {
          requests: attCount > 0 ? attCount : undefined,
          age: fin === undefined ? Math.max(0, now() - compose.startedAt) : undefined,
          took: fin !== undefined ? Math.max(0, fin - compose.startedAt) : undefined,
        };
      }}
      tool={() =>
        compose.finishedAt() === undefined
          ? { name: "eval", intent: compose.phase(), age: Math.max(0, now() - compose.startedAt) }
          : null
      }
      collapsible={true}
      collapsed={() => !compose.expanded()}
      onToggle={(collapsed) => compose.expanded.set(!collapsed)}
    >
      <col gap="xs">
        <For each={compose.attempts}>
          {(attempt) => <ComposeAttemptBlock attempt={attempt} maxAttempts={compose.maxAttempts} />}
        </For>
        <Show when={() => compose.summary().trim().length > 0}>
          <md text={compose.summary} />
        </Show>
      </col>
    </agent>
  );
}
