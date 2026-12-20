/** @jsxImportSource @oh-my-pi/pi-tui */
// src/tui/src/ui/views/GitOverlay.tsx
//
// Native Tern `omp.overlay.report` modal overlay for `/git`, `/branch`, and
// clicking the composer branch chip. Provides Changes (staged / modified /
// untracked with on-demand syntax-highlighted `<diff>`), Commits (recent log
// with patch preview), and Branches (local branches with upstream tracking).

import { Show, type JSXNode } from "@oh-my-pi/pi-tui";
import type { TspSpan } from "@oh-my-pi/pi-wire";
import {
  describeGitSummary,
  gitLangForPath,
  type GitBranchInfo,
  type GitChangedFile,
  type GitCommitInfo,
  type GitOverlayTab,
  type GitSnapshot,
} from "../git-inspect.js";
import type { MotokoUIStore } from "../store.js";

export interface GitOverlayProps {
  readonly store: MotokoUIStore;
}

function sectionBadge(file: GitChangedFile): { label: string; glyph: string; style: string; tone: "success" | "warning" | "error" | "muted" } {
  if (file.code === "U") {
    return { label: "Conflict", glyph: "!", style: "error strong mono", tone: "error" };
  }
  if (file.section === "staged") {
    return { label: "Staged", glyph: file.code === "D" ? "-" : "+", style: "success strong mono", tone: "success" };
  }
  if (file.section === "untracked") {
    return { label: "Untracked", glyph: "?", style: "dim strong mono", tone: "muted" };
  }
  return { label: "Modified", glyph: file.code === "D" ? "-" : "~", style: "warning strong mono", tone: "warning" };
}

function fileStatSpans(file: GitChangedFile): TspSpan[] {
  const spans: TspSpan[] = [];
  if (typeof file.added === "number" && file.added > 0) {
    spans.push({ t: `+${file.added}`, s: "success mono" });
  }
  if (typeof file.removed === "number" && file.removed > 0) {
    if (spans.length > 0) spans.push({ t: " ", s: "dim" });
    spans.push({ t: `-${file.removed}`, s: "error mono" });
  }
  return spans;
}

function summarySpans(snap: GitSnapshot): TspSpan[] {
  const spans: TspSpan[] = [];
  const pushPart = (text: string, style: string): void => {
    if (spans.length > 0) spans.push({ t: " · ", s: "dim" });
    spans.push({ t: text, s: style });
  };
  if (snap.conflictedCount > 0) pushPart(`${snap.conflictedCount} conflicted`, "error");
  if (snap.stagedCount > 0) pushPart(`+${snap.stagedCount} staged`, "success");
  if (snap.modifiedCount > 0) pushPart(`~${snap.modifiedCount} modified`, "warning");
  if (snap.untrackedCount > 0) pushPart(`?${snap.untrackedCount} untracked`, "dim");
  if (spans.length === 0) {
    spans.push({ t: "Working tree clean", s: "success" });
  }
  return spans;
}

function headSpans(snap: GitSnapshot): TspSpan[] {
  const spans: TspSpan[] = [{ t: "Git", s: "strong" }];
  if (snap.available && snap.branch) {
    spans.push({ t: ` · ${snap.branch}`, s: "muted" });
  }
  if (snap.available && (snap.ahead > 0 || snap.behind > 0)) {
    const ab: string[] = [];
    if (snap.ahead > 0) ab.push(`↑${snap.ahead}`);
    if (snap.behind > 0) ab.push(`↓${snap.behind}`);
    spans.push({ t: `  ${ab.join(" ")}`, s: "dim num" });
  }
  return spans;
}

function branchTrackingText(b: GitBranchInfo): string {
  if (!b.upstream) return "No upstream configured";
  if (b.gone) return `${b.upstream} (remote branch gone)`;
  if (b.ahead === 0 && b.behind === 0) return `Up to date with ${b.upstream}`;
  const parts: string[] = [];
  if (b.ahead > 0) parts.push(`${b.ahead} ahead`);
  if (b.behind > 0) parts.push(`${b.behind} behind`);
  return `${parts.join(", ")} (${b.upstream})`;
}

const MAX_VISIBLE_BRANCHES = 40;

function compactRelativeDate(rel: string): string {
  const m = /^(\d+)\s+([a-z]+)/i.exec(rel.trim());
  if (!m) return rel;
  const n = m[1]!;
  const unit = m[2]!.toLowerCase();
  if (unit.startsWith("sec")) return `${n}s`;
  if (unit.startsWith("min")) return `${n}m`;
  if (unit.startsWith("hour")) return `${n}h`;
  if (unit.startsWith("day")) return `${n}d`;
  if (unit.startsWith("week")) return `${n}w`;
  if (unit.startsWith("mon")) return `${n}mo`;
  if (unit.startsWith("year")) return `${n}y`;
  return rel;
}

function firstDiffPath(diffText: string): string | undefined {
  const m = /^diff --git a\/.+ b\/(.+)$/m.exec(diffText);
  return m?.[1]?.trim();
}

function compactPathLabel(filePath: string): string {
  const parts = filePath.split("/");
  if (parts.length <= 2) return filePath;
  return `${parts[0]}/…/${parts[parts.length - 1]}`;
}

export function GitOverlay({ store }: GitOverlayProps): JSXNode {
  return (
    <Show when={store.gitOverlay}>
      {(snap) => {
        const tabs = [
          {
            id: "changes",
            label: snap.files.length > 0
              ? [{ t: "Changes" }, { t: ` ${snap.files.length}`, s: "dim" }]
              : "Changes",
          },
          {
            id: "commits",
            label: snap.commits.length > 0
              ? [{ t: "Commits" }, { t: ` ${snap.commits.length}`, s: "dim" }]
              : "Commits",
          },
          {
            id: "branches",
            label: snap.branches.length > 0
              ? [{ t: "Branches" }, { t: ` ${snap.branches.length}`, s: "dim" }]
              : "Branches",
          },
        ];

        const selectTab = (id: string): void => {
          if (id === "changes" || id === "commits" || id === "branches") {
            store.setGitTab(id as GitOverlayTab);
          }
        };

        return (
          <overlay
            key="git.overlay"
            anchor="center"
            size="lg"
            modal={true}
            role="omp.overlay.report"
            head={headSpans(snap)}
            actions={{ outside: "git.close" }}
            onAction={() => store.closeGitOverlay()}
          >
            <col gap="md" role="motoko.git">
              <col role="omp.report.body">
                <Show
                  when={() => snap.available}
                  fallback={
                    <col role="motoko.git.empty" gap="xs">
                      <text text={snap.error ?? "Not inside a git repository."} tone="muted" />
                    </col>
                  }
                >
                  <col gap="sm">
                    <row role="motoko.git.toolbar" align="center" gap="md" wrap={true}>
                      <tabs
                        key="git.tabs"
                        variant="segmented"
                        items={tabs}
                        active={store.gitTab}
                        aria="Git views"
                        onSelect={selectTab}
                      />
                      <spacer grow={1} />
                      <text
                        role="motoko.git.summary"
                        wrap="none"
                        spans={summarySpans(snap)}
                        title={describeGitSummary(snap)}
                      />
                    </row>

                    <row role="motoko.git.split" gap="md" align="stretch">
                      {/* ── Left pane: selectable list ── */}
                      <col role="motoko.git.list" gap="none">
                        <Show when={() => store.gitTab() === "changes"}>
                          <Show
                            when={() => snap.files.length > 0}
                            fallback={
                              <col role="motoko.git.empty" gap="xs">
                                <text text="Working tree clean" tone="success" />
                                <text
                                  text="Switch to Commits or Branches to inspect repository history."
                                  tone="muted"
                                  wrap="word"
                                />
                              </col>
                            }
                          >
                            {snap.files.map((file) => {
                              const badge = sectionBadge(file);
                              const stats = fileStatSpans(file);
                              const label = file.origPath ? `${compactPathLabel(file.origPath)} → ${compactPathLabel(file.path)}` : file.path;
                              return (
                                <row
                                  key={`file.${file.id}`}
                                  role="motoko.git.row"
                                  align="center"
                                  gap="xs"
                                  mark={() => (store.gitSelectedId() === file.id ? "pick" : undefined)}
                                  title={`${badge.label}: ${file.origPath ? `${file.origPath} → ` : ""}${file.path}`}
                                  actions={{ click: `git.file=${file.id}` }}
                                  onAction={() => store.selectGitItem(file.id)}
                                >
                                  <text
                                    role="motoko.git.code"
                                    wrap="none"
                                    spans={[{ t: badge.glyph, s: badge.style }]}
                                  />
                                  <text
                                    role="motoko.git.label"
                                    grow={1}
                                    wrap="none"
                                    truncate="start"
                                    text={label}
                                  />
                                  <Show when={() => stats.length > 0}>
                                    <text role="motoko.git.stat" wrap="none" spans={stats} />
                                  </Show>
                                </row>
                              );
                            })}
                          </Show>
                        </Show>

                        <Show when={() => store.gitTab() === "commits"}>
                          <Show
                            when={() => snap.commits.length > 0}
                            fallback={
                              <col role="motoko.git.empty" gap="xs">
                                <text text="No commits yet on this branch." tone="muted" />
                              </col>
                            }
                          >
                            {snap.commits.map((c: GitCommitInfo) => (
                              <row
                                key={`commit.${c.fullHash}`}
                                role="motoko.git.row"
                                align="center"
                                gap="xs"
                                mark={() => (store.gitSelectedId() === c.fullHash ? "pick" : undefined)}
                                title={`${c.hash} · ${c.subject} (${c.author}, ${c.relativeDate})`}
                                actions={{ click: `git.commit=${c.fullHash}` }}
                                onAction={() => store.selectGitItem(c.fullHash)}
                              >
                                <text
                                  role="motoko.git.hash"
                                  wrap="none"
                                  spans={[{ t: c.hash, s: "accent mono" }]}
                                />
                                <text
                                  role="motoko.git.label"
                                  grow={1}
                                  wrap="none"
                                  truncate="end"
                                  text={c.subject || "(no message)"}
                                />
                                <text
                                  role="motoko.git.meta"
                                  wrap="none"
                                  text={compactRelativeDate(c.relativeDate)}
                                />
                              </row>
                            ))}
                          </Show>
                        </Show>

                        <Show when={() => store.gitTab() === "branches"}>
                          <Show
                            when={() => snap.branches.length > 0}
                            fallback={
                              <col role="motoko.git.empty" gap="xs">
                                <text text="No local branches found." tone="muted" />
                              </col>
                            }
                          >
                            {snap.branches.slice(0, MAX_VISIBLE_BRANCHES).map((b: GitBranchInfo) => (
                              <row
                                key={`branch.${b.name}`}
                                role="motoko.git.row"
                                align="center"
                                gap="xs"
                                mark={() => (store.gitSelectedId() === b.name ? "pick" : undefined)}
                                title={`${b.name} (${b.commit}) — ${branchTrackingText(b)}`}
                                actions={{ click: `git.branch=${b.name}` }}
                                onAction={() => store.selectGitItem(b.name)}
                              >
                                <text
                                  role="motoko.git.code"
                                  wrap="none"
                                  spans={[{ t: b.current ? "●" : "○", s: b.current ? "success" : "dim" }]}
                                />
                                <text
                                  role="motoko.git.label"
                                  grow={1}
                                  wrap="none"
                                  truncate="end"
                                  spans={[{ t: b.name, s: b.current ? "strong" : "muted" }]}
                                />
                                <text
                                  role="motoko.git.meta"
                                  wrap="none"
                                  text={
                                    b.ahead > 0 || b.behind > 0
                                      ? `${b.ahead > 0 ? `↑${b.ahead}` : ""}${b.ahead > 0 && b.behind > 0 ? " " : ""}${b.behind > 0 ? `↓${b.behind}` : ""}`
                                      : b.commit
                                  }
                                />
                              </row>
                            ))}
                            <Show when={() => snap.branches.length > MAX_VISIBLE_BRANCHES}>
                              <text
                                role="motoko.git.more"
                                wrap="none"
                                tone="muted"
                                text={`+${snap.branches.length - MAX_VISIBLE_BRANCHES} older local branches`}
                              />
                            </Show>
                          </Show>
                        </Show>
                      </col>

                      {/* ── Right pane: diff / commit / branch detail preview ── */}
                      <col role="motoko.git.preview" gap="sm" grow={1}>
                        <Show when={() => store.gitTab() === "changes"}>
                          <Show
                            when={() => snap.files.find((f) => f.id === store.gitSelectedId()) ?? null}
                            fallback={
                              <col role="motoko.git.empty" gap="xs">
                                <text
                                  text={
                                    snap.files.length > 0
                                      ? "Select a changed file to view its diff."
                                      : `Branch ${snap.branch || "HEAD"} is clean at ${snap.commit || "HEAD"}.`
                                  }
                                  tone="muted"
                                  wrap="word"
                                />
                              </col>
                            }
                          >
                            {(file) => {
                              const badge = sectionBadge(file);
                              const stats = fileStatSpans(file);
                              return (
                                <col key={`preview.file.${file.id}`} gap="xs">
                                  <row role="motoko.git.preview-head" align="center" gap="sm">
                                    <badge text={badge.label} tone={badge.tone} />
                                    <text
                                      grow={1}
                                      wrap="none"
                                      truncate="start"
                                      spans={[{ t: file.path, s: "strong mono" }]}
                                      title={file.path}
                                    />
                                    <Show when={() => stats.length > 0}>
                                      <text wrap="none" spans={stats} />
                                    </Show>
                                  </row>

                                  <Show when={store.gitFileDiff}>
                                    {(loaded) => (
                                      <col gap="xs">
                                        <Show when={() => Boolean(loaded.isUnifiedDiff && loaded.text)}>
                                          <diff
                                            key={`diff.${file.id}`}
                                            text={loaded.text}
                                            path={file.path}
                                            lang={gitLangForPath(file.path)}
                                            mode="unified"
                                            wrap={true}
                                          />
                                        </Show>

                                        <Show when={() => Boolean(!loaded.isUnifiedDiff && loaded.text)}>
                                          <code
                                            key={`raw.${file.id}`}
                                            text={loaded.text}
                                            path={file.path}
                                            numbers={false}
                                          />
                                        </Show>

                                        <Show when={() => Boolean(loaded.note)}>
                                          <text text={loaded.note!} tone="muted" wrap="word" />
                                        </Show>
                                      </col>
                                    )}
                                  </Show>
                                </col>
                              );
                            }}
                          </Show>
                        </Show>

                        <Show when={() => store.gitTab() === "commits"}>
                          <Show
                            when={() => snap.commits.find((c) => c.fullHash === store.gitSelectedId()) ?? null}
                            fallback={
                              <col role="motoko.git.empty" gap="xs">
                                <text text="Select a commit to inspect its patch." tone="muted" />
                              </col>
                            }
                          >
                            {(commit) => (
                              <col key={`preview.commit.${commit.fullHash}`} gap="xs">
                                <col role="motoko.git.preview-head" gap="xs">
                                  <text
                                    wrap="word"
                                    spans={[{ t: commit.subject || "(no commit message)", s: "strong" }]}
                                  />
                                  <row align="center" gap="sm" wrap={true}>
                                    <text wrap="none" spans={[{ t: commit.hash, s: "accent mono" }]} />
                                    <text wrap="none" text={commit.author} tone="muted" />
                                    <text wrap="none" text={commit.relativeDate} tone="muted" />
                                    <Show when={() => commit.refs.length > 0}>
                                      <badge text={commit.refs} tone="accent" />
                                    </Show>
                                  </row>
                                  <Show when={() => Boolean(store.gitCommitDetail()?.stat)}>
                                    <text text={() => store.gitCommitDetail()?.stat ?? ""} tone="muted" wrap="word" />
                                  </Show>
                                </col>

                                <Show when={store.gitCommitDetail}>
                                  {(detail) => {
                                    const diffPath = firstDiffPath(detail.diffText);
                                    return (
                                      <col gap="xs">
                                        <Show when={() => Boolean(detail.isUnifiedDiff && detail.diffText)}>
                                          <diff
                                            key={`commitdiff.${commit.fullHash}`}
                                            text={detail.diffText}
                                            path={diffPath}
                                            lang={diffPath ? gitLangForPath(diffPath) : undefined}
                                            mode="unified"
                                            wrap={true}
                                          />
                                        </Show>

                                        <Show when={() => Boolean(detail.note)}>
                                          <text text={detail.note!} tone="muted" wrap="word" />
                                        </Show>
                                      </col>
                                    );
                                  }}
                                </Show>
                              </col>
                            )}
                          </Show>
                        </Show>

                        <Show when={() => store.gitTab() === "branches"}>
                          <Show
                            when={() => snap.branches.find((b) => b.name === store.gitSelectedId()) ?? null}
                            fallback={
                              <col role="motoko.git.empty" gap="xs">
                                <text text="Select a branch to inspect its tracking state." tone="muted" />
                              </col>
                            }
                          >
                            {(branch) => (
                              <col key={`preview.branch.${branch.name}`} gap="sm">
                                <row role="motoko.git.preview-head" align="center" gap="sm">
                                  <icon name="git-branch" tone={branch.current ? "success" : "muted"} />
                                  <text
                                    grow={1}
                                    wrap="none"
                                    truncate="end"
                                    spans={[{ t: branch.name, s: "strong" }]}
                                  />
                                  <Show when={() => branch.current}>
                                    <badge text="Checked out" tone="success" />
                                  </Show>
                                </row>

                                <kv
                                  items={[
                                    { k: "HEAD", v: branch.commit || "—" },
                                    { k: "Tracking", v: branchTrackingText(branch) },
                                    { k: "Latest commit", v: branch.subject || "—" },
                                    ...(branch.current
                                      ? [{ k: "Working tree", v: describeGitSummary(snap) }]
                                      : []),
                                  ]}
                                />

                                <Show when={() => branch.current && snap.files.length > 0}>
                                  <row align="center" gap="sm">
                                    <row
                                      key="git.goto-changes"
                                      role="omp.btn"
                                      gap="xs"
                                      align="center"
                                      actions={{ click: "git.tab.changes" }}
                                      onAction={() => store.setGitTab("changes")}
                                    >
                                      <text
                                        text={`Inspect ${snap.files.length} changed ${snap.files.length === 1 ? "file" : "files"}`}
                                      />
                                    </row>
                                  </row>
                                </Show>
                              </col>
                            )}
                          </Show>
                        </Show>
                      </col>
                    </row>
                  </col>
                </Show>
              </col>

              <row role="omp.actions" gap="sm" align="center">
                <text
                  role="motoko.git.hint"
                  wrap="none"
                  text="↑↓ select · ←→ switch view · r refresh"
                />
                <spacer grow={1} />
                <row
                  key="git.refresh"
                  role="omp.btn"
                  gap="xs"
                  align="center"
                  actions={{ click: "refresh" }}
                  title="Refresh git status  r"
                  onAction={() => store.refreshGitOverlay()}
                >
                  <text text="Refresh" />
                  <kbd keys={["r"]} />
                </row>
                <row
                  key="git.close"
                  role="omp.btn"
                  gap="xs"
                  align="center"
                  actions={{ click: "close" }}
                  title="Close  esc"
                  onAction={() => store.closeGitOverlay()}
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
