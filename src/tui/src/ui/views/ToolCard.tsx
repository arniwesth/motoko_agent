/** @jsxImportSource @oh-my-pi/pi-tui */
// src/tui/src/ui/views/ToolCard.tsx

import { For, Show, type JSXNode } from "@oh-my-pi/pi-tui";
import type { ToolModel } from "../store-types.js";

export interface ToolCardProps {
  readonly tool: ToolModel;
  readonly now?: () => number;
  readonly nested?: boolean;
}

export function ToolCard({ tool, now = () => Date.now(), nested = false }: ToolCardProps): JSXNode {
  const isCommand = tool.targetKind === "command";
  const hasBody = (): boolean =>
    tool.children().length > 0 ||
    tool.diff() !== null ||
    Boolean(tool.codeContent) ||
    tool.stdout().trim().length > 0 ||
    tool.stderr().trim().length > 0;

  return (
    <tool
      key={tool.id}
      propKey={tool.key}
      name={tool.tspName}
      title={tool.title}
      target={tool.target}
      targetKind={tool.targetKind}
      command={tool.command}
      meta={tool.meta}
      badges={tool.badges}
      status={tool.status}
      age={() => {
        const st = tool.status();
        return st === "running" || st === "pending" ? Math.max(0, now() - tool.startedAt) : undefined;
      }}
      took={tool.tookMs}
      at={tool.startedAt}
      exit={() => {
        const code = tool.exitCode();
        return code !== undefined && code !== 0 ? code : null;
      }}
      note={tool.note}
      frame={nested ? "inline" : "card"}
      collapsible={hasBody}
      collapsed={tool.collapsed}
      preview={() => {
        if (tool.children().length > 0) return "children";
        return isCommand ? { tail: 8 } : { lines: 10 };
      }}
      onToggle={(collapsed) => tool.collapsed.set(collapsed)}
    >
      <Show when={() => tool.children().length > 0}>
        <For each={tool.children}>
          {(child) => <ToolCard tool={child} now={now} nested={true} />}
        </For>
      </Show>

      <Show when={tool.diff}>
        {(diff) => (
          <diff
            key={`${tool.id}.diff`}
            text={diff.text}
            path={tool.path}
            lang={tool.codeLang}
            mode="auto"
          />
        )}
      </Show>

      <Show when={() => tool.diff() === null && Boolean(tool.codeContent)}>
        <code
          key={`${tool.id}.code`}
          text={tool.codeContent!}
          lang={tool.codeLang}
          path={tool.path}
          start={tool.startLine ?? 1}
          numbers={true}
        />
      </Show>

      <Show when={() => tool.diff() === null && !tool.codeContent && tool.stdout().trim().length > 0}>
        {() =>
          tool.tspName === "read" && tool.codeLang ? (
            <code
              key={`${tool.id}.read`}
              text={tool.stdout}
              lang={tool.codeLang}
              path={tool.path}
              start={tool.startLine ?? 1}
              numbers={true}
            />
          ) : (
            <ansi
              key={`${tool.id}.out`}
              text={tool.stdout}
              follow={() => tool.status() === "running"}
            />
          )
        }
      </Show>

      <Show when={() => tool.stderr().trim().length > 0}>
        <ansi key={`${tool.id}.err`} text={tool.stderr} tone="error" />
      </Show>
    </tool>
  );
}
