// src/tui/src/ui/git-inspect.test.ts
import { describe, expect, it } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { execFileSync } from "node:child_process";
import {
  collectGitSnapshot,
  collectGitSummary,
  describeGitSummary,
  gitLangForPath,
  isGitSummaryDirty,
  loadGitCommitDiff,
  loadGitFileDiff,
  parseBranches,
  parseCommits,
  parseNumstat,
  parsePorcelainV2,
  truncateDiffText,
} from "./git-inspect.js";

describe("git-inspect parsers", () => {
  it("parses porcelain v2 branch, ahead/behind, staged, unstaged, rename, conflict, and untracked", () => {
    const raw = [
      "# branch.oid 1234567890abcdef1234567890abcdef12345678",
      "# branch.head feat/tern-native-ui",
      "# branch.upstream origin/feat/tern-native-ui",
      "# branch.ab +2 -1",
      "1 MM N... 100644 100644 100644 aaa bbb src/tui/src/ui/views/Composer.tsx",
      "1 A. N... 000000 100644 100644 000 ccc src/tui/src/ui/views/GitOverlay.tsx",
      "2 R. N... 100644 100644 100644 ddd eee R100 new/name.ail\told/name.ail",
      "u UU N... 100644 100644 100644 100644 111 222 333 src/core/conflict.ail",
      "? scratch/notes.md",
    ].join("\n");

    const parsed = parsePorcelainV2(raw);
    expect(parsed.summary).toEqual({
      branch: "feat/tern-native-ui",
      detached: false,
      commit: "1234567",
      upstream: "origin/feat/tern-native-ui",
      ahead: 2,
      behind: 1,
      stagedCount: 3,
      modifiedCount: 1,
      untrackedCount: 1,
      conflictedCount: 1,
    });
    expect(isGitSummaryDirty(parsed.summary)).toBe(true);
    expect(describeGitSummary(parsed.summary)).toContain("feat/tern-native-ui");
    expect(describeGitSummary(parsed.summary)).toContain("3 staged");
    expect(describeGitSummary(parsed.summary)).toContain("1 modified");
    expect(describeGitSummary(parsed.summary)).toContain("2 ahead, 1 behind origin/feat/tern-native-ui");

    // Staged files come first, then unstaged, then untracked
    expect(parsed.files.map((f) => `${f.section}:${f.code}:${f.path}`)).toEqual([
      "staged:R:new/name.ail",
      "staged:M:src/tui/src/ui/views/Composer.tsx",
      "staged:A:src/tui/src/ui/views/GitOverlay.tsx",
      "unstaged:U:src/core/conflict.ail",
      "unstaged:M:src/tui/src/ui/views/Composer.tsx",
      "untracked:?:scratch/notes.md",
    ]);
    expect(parsed.files[0]?.origPath).toBe("old/name.ail");
  });

  it("handles detached HEAD cleanly", () => {
    const parsed = parsePorcelainV2([
      "# branch.oid deadbeef1234567890",
      "# branch.head (detached)",
    ].join("\n"));
    expect(parsed.summary.detached).toBe(true);
    expect(parsed.summary.branch).toBe("detached@deadbee");
    expect(isGitSummaryDirty(parsed.summary)).toBe(false);
    expect(describeGitSummary(parsed.summary)).toContain("clean");
  });

  it("parses numstat including binary entries", () => {
    const map = parseNumstat("14\t3\tsrc/a.ts\n-\t-\tassets/logo.png\n");
    expect(map.get("src/a.ts")).toEqual({ added: 14, removed: 3 });
    expect(map.get("assets/logo.png")).toEqual({ added: undefined, removed: undefined });
  });

  it("parses commits and branches with current branch pinned first", () => {
    const commits = parseCommits(
      "abc1234\x1fabc1234567890\x1fAdd git overlay\x1fArni\x1f2 hours ago\x1fHEAD -> feat/ui\n",
    );
    expect(commits).toHaveLength(1);
    expect(commits[0]).toEqual({
      hash: "abc1234",
      fullHash: "abc1234567890",
      subject: "Add git overlay",
      author: "Arni",
      relativeDate: "2 hours ago",
      refs: "HEAD -> feat/ui",
    });

    const branches = parseBranches([
      " \x1fmain\x1forigin/main\x1fbehind 2\x1f1111111\x1fLatest main",
      "*\x1ffeat/ui\x1forigin/feat/ui\x1fahead 3, behind 1\x1f2222222\x1fNative UI",
      " \x1fstale\x1forigin/stale\x1fgone\x1f3333333\x1fOld topic",
    ].join("\n"));
    expect(branches.map((b) => b.name)).toEqual(["feat/ui", "main", "stale"]);
    expect(branches[0]).toMatchObject({ current: true, ahead: 3, behind: 1, gone: false });
    expect(branches[2]).toMatchObject({ current: false, gone: true });
  });

  it("maps .ail to ailang and truncates oversized diffs", () => {
    expect(gitLangForPath("src/core/supervisor.ail")).toBe("ailang");
    expect(gitLangForPath("src/tui/src/ui/views/GitOverlay.tsx")).toBe("typescript");

    const huge = Array.from({ length: 650 }, (_, i) => `+line ${i}`).join("\n");
    const res = truncateDiffText(huge);
    expect(res.truncated).toBe(true);
    expect(res.text.split("\n").length).toBeLessThanOrEqual(500);
  });
});

describe("git-inspect end-to-end against a temporary git repo", () => {
  it("collects summary, snapshot, file diffs (staged/unstaged/untracked), and commit diffs", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "motoko-git-inspect-"));
    try {
      const git = (...args: string[]) =>
        execFileSync("git", args, {
          cwd: dir,
          encoding: "utf8",
          env: {
            ...process.env,
            GIT_AUTHOR_NAME: "Motoko Test",
            GIT_AUTHOR_EMAIL: "test@example.com",
            GIT_COMMITTER_NAME: "Motoko Test",
            GIT_COMMITTER_EMAIL: "test@example.com",
          },
        });

      git("init", "-b", "main");
      fs.writeFileSync(path.join(dir, "hello.ail"), "module hello\nlet x = 1\n");
      git("add", "hello.ail");
      git("commit", "-m", "Initial commit");

      // Create staged edit, unstaged edit, and untracked file
      fs.writeFileSync(path.join(dir, "hello.ail"), "module hello\nlet x = 2\n");
      git("add", "hello.ail");
      fs.writeFileSync(path.join(dir, "hello.ail"), "module hello\nlet x = 3\n");
      fs.writeFileSync(path.join(dir, "extra.ts"), "export const ok = true;\n");

      const sub = path.join(dir, "nested");
      fs.mkdirSync(sub);

      // Works from nested subdirectory too
      const summary = collectGitSummary(sub);
      expect(summary).not.toBeNull();
      expect(summary!.branch).toBe("main");
      expect(summary!.stagedCount).toBe(1);
      expect(summary!.modifiedCount).toBe(1);
      expect(summary!.untrackedCount).toBe(1);

      const snap = collectGitSnapshot(sub);
      expect(snap.available).toBe(true);
      expect(fs.realpathSync(snap.repoRoot)).toBe(fs.realpathSync(dir));
      expect(snap.commits).toHaveLength(1);
      expect(snap.commits[0]!.subject).toBe("Initial commit");
      expect(snap.branches).toHaveLength(1);
      expect(snap.branches[0]!.current).toBe(true);

      const staged = snap.files.find((f) => f.section === "staged")!;
      const unstaged = snap.files.find((f) => f.section === "unstaged")!;
      const untracked = snap.files.find((f) => f.section === "untracked")!;

      const stagedDiff = loadGitFileDiff(snap.repoRoot, staged);
      expect(stagedDiff.isUnifiedDiff).toBe(true);
      expect(stagedDiff.text).toContain("-let x = 1");
      expect(stagedDiff.text).toContain("+let x = 2");

      const unstagedDiff = loadGitFileDiff(snap.repoRoot, unstaged);
      expect(unstagedDiff.isUnifiedDiff).toBe(true);
      expect(unstagedDiff.text).toContain("-let x = 2");
      expect(unstagedDiff.text).toContain("+let x = 3");

      const untrackedDiff = loadGitFileDiff(snap.repoRoot, untracked);
      expect(untrackedDiff.isUnifiedDiff).toBe(true);
      expect(untrackedDiff.text).toContain("+++ b/extra.ts");
      expect(untrackedDiff.text).toContain("+export const ok = true;");

      const commitDetail = loadGitCommitDiff(snap.repoRoot, snap.commits[0]!.fullHash);
      expect(commitDetail.isUnifiedDiff).toBe(true);
      expect(commitDetail.diffText).toContain("+module hello");
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("returns available=false cleanly outside a git repository", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "motoko-nogit-"));
    try {
      expect(collectGitSummary(dir)).toBeNull();
      const snap = collectGitSnapshot(dir);
      expect(snap.available).toBe(false);
      expect(snap.files).toHaveLength(0);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
