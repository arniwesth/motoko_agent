// src/tui/src/profiles.test.ts
import { describe, expect, it } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fetchAvailableProfiles, resolveProfilesDir } from "./profiles.js";

describe("profiles discovery", () => {
  it("walks up from a subdirectory (e.g. src/tui) to find .motoko/config", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "motoko-profiles-"));
    try {
      const profileDir = path.join(root, ".motoko", "config", "default");
      fs.mkdirSync(profileDir, { recursive: true });
      fs.writeFileSync(
        path.join(profileDir, "config.json"),
        JSON.stringify({
          agent: { model: "openrouter/deepseek/deepseek-v4.1-flash-1214" },
          extensions: { order: ["scratchpad", "compose"] },
        }),
      );
      const subDir = path.join(root, "src", "tui");
      fs.mkdirSync(subDir, { recursive: true });

      expect(resolveProfilesDir(subDir, "")).toBe(path.join(root, ".motoko", "config"));
      const profiles = fetchAvailableProfiles(subDir, "");
      expect(profiles).toHaveLength(1);
      expect(profiles[0]).toEqual({
        name: "default",
        model: "openrouter/deepseek/deepseek-v4.1-flash-1214",
        extensions: ["scratchpad", "compose"],
      });
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it("falls back to MOTOKO_REPO when workdir is outside the repo", () => {
    const repo = fs.mkdtempSync(path.join(os.tmpdir(), "motoko-repo-"));
    const external = fs.mkdtempSync(path.join(os.tmpdir(), "motoko-ext-"));
    try {
      const profileDir = path.join(repo, ".motoko", "config", "dogfood");
      fs.mkdirSync(profileDir, { recursive: true });
      fs.writeFileSync(
        path.join(profileDir, "config.json"),
        JSON.stringify({ agent: { model: "openai/gpt-5" }, extensions: { order: [] } }),
      );

      expect(fetchAvailableProfiles(external, "")).toEqual([]);
      const fromRepo = fetchAvailableProfiles(external, repo);
      expect(fromRepo.map((p) => p.name)).toEqual(["dogfood"]);
    } finally {
      fs.rmSync(repo, { recursive: true, force: true });
      fs.rmSync(external, { recursive: true, force: true });
    }
  });
});
