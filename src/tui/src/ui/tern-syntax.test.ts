import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { describe, expect, it } from "bun:test";
import {
  AILANG_SUBLIME_SYNTAX,
  AILANG_SYNTAX_FILENAME,
  ensureTernAilangSyntaxInstalled,
  resolveTernConfigDir,
  resolveTernSyntaxesDir,
} from "./tern-syntax.js";

// Documented scope prefixes colored by Tern (`tern docs guides/syntaxes`).
const TERN_COLORED_SCOPE_PREFIXES = [
  "comment",
  "string",
  "constant.numeric",
  "constant.language",
  "constant.character.escape",
  "keyword",
  "storage.type",
  "entity.name.function",
  "entity.name.type",
  "support.type",
  "variable",
  "punctuation",
  "markup.heading",
  "markup.inserted",
  "markup.deleted",
] as const;

describe("AILANG Sublime Syntax for Tern", () => {
  it("bundles a valid YAML 1.2 Sublime Syntax grammar with Tern-colored scopes and compilable regexes", () => {
    expect(AILANG_SUBLIME_SYNTAX.startsWith("%YAML 1.2\n---\n")).toBe(true);
    const yamlBody = AILANG_SUBLIME_SYNTAX.slice(AILANG_SUBLIME_SYNTAX.indexOf("---\n") + 4);
    const doc = Bun.YAML.parse(yamlBody) as {
      name: string;
      file_extensions: string[];
      scope: string;
      contexts: Record<string, Array<Record<string, unknown>>>;
    };

    expect(doc.name).toBe("AILANG");
    expect(doc.file_extensions).toContain("ail");
    expect(doc.file_extensions).toContain("ailang");
    expect(doc.scope).toBe("source.ailang");
    expect(doc.contexts.main?.length).toBeGreaterThan(10);

    const hasColoredPrefix = (scope: string) =>
      TERN_COLORED_SCOPE_PREFIXES.some((prefix) => scope === prefix || scope.startsWith(`${prefix}.`));

    for (const [, rules] of Object.entries(doc.contexts)) {
      for (const rule of rules) {
        if (typeof rule.match === "string") {
          expect(() => new RegExp(rule.match as string)).not.toThrow();
        }
        if (typeof rule.push === "string") {
          expect(doc.contexts[rule.push]).toBeDefined();
        }
        if (typeof rule.scope === "string") {
          expect(hasColoredPrefix(rule.scope)).toBe(true);
        }
        if (typeof rule.meta_scope === "string") {
          expect(hasColoredPrefix(rule.meta_scope)).toBe(true);
        }
        if (rule.captures && typeof rule.captures === "object") {
          for (const sc of Object.values(rule.captures as Record<string, string>)) {
            expect(hasColoredPrefix(sc)).toBe(true);
          }
        }
      }
    }
  });

  it("resolves Tern config and syntaxes directories across platforms and TERN_CONFIG_DIR", () => {
    expect(resolveTernConfigDir({ env: { TERN_CONFIG_DIR: "/custom/tern" }, platform: "darwin", homeDir: "/Users/me" })).toBe(
      "/custom/tern",
    );
    expect(resolveTernConfigDir({ env: {}, platform: "darwin", homeDir: "/Users/me" })).toBe(
      path.join("/Users/me", "Library", "Application Support", "Tern"),
    );
    expect(resolveTernConfigDir({ env: {}, platform: "linux", homeDir: "/home/me" })).toBe(
      path.join("/home/me", ".config", "tern"),
    );
    expect(resolveTernConfigDir({ env: { XDG_CONFIG_HOME: "/xdg" }, platform: "linux", homeDir: "/home/me" })).toBe(
      path.join("/xdg", "tern"),
    );
    expect(resolveTernConfigDir({ env: { APPDATA: "C:\\AppData" }, platform: "win32", homeDir: "C:\\Users\\me" })).toBe(
      path.join("C:\\AppData", "Tern"),
    );
    expect(resolveTernSyntaxesDir({ env: { TERN_CONFIG_DIR: "/custom/tern" } })).toBe(
      path.join("/custom/tern", "syntaxes"),
    );
  });

  it("installs, detects up-to-date, updates stale copies, and respects MOTOKO_TERN_INSTALL_SYNTAX=0", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "motoko-tern-syntax-"));
    try {
      const syntaxesDir = path.join(tmpDir, "syntaxes");
      const target = path.join(syntaxesDir, AILANG_SYNTAX_FILENAME);

      const first = ensureTernAilangSyntaxInstalled({ syntaxesDir, env: {} });
      expect(first).toEqual({ status: "installed", path: target });
      expect(fs.readFileSync(target, "utf8")).toBe(AILANG_SUBLIME_SYNTAX);

      const second = ensureTernAilangSyntaxInstalled({ syntaxesDir, env: {} });
      expect(second).toEqual({ status: "up_to_date", path: target });

      fs.writeFileSync(target, "# outdated\n", "utf8");
      const third = ensureTernAilangSyntaxInstalled({ syntaxesDir, env: {} });
      expect(third).toEqual({ status: "updated", path: target });
      expect(fs.readFileSync(target, "utf8")).toBe(AILANG_SUBLIME_SYNTAX);

      const skipped = ensureTernAilangSyntaxInstalled({
        syntaxesDir,
        env: { MOTOKO_TERN_INSTALL_SYNTAX: "0" },
      });
      expect(skipped).toEqual({ status: "skipped", path: null });
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
