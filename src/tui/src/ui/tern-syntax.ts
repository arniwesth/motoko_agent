// src/tui/src/ui/tern-syntax.ts
//
// Resolves Tern's `<config>/syntaxes/` directory and installs/updates Motoko's
// bundled AILANG Sublime Syntax grammar (`ailang.sublime-syntax`) so Tern
// natively highlights `.ail` files, `<code>`, `<diff>`, and Markdown fences.

import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import ailangSublimeSyntax from "../../../../tools/tern/syntaxes/ailang.sublime-syntax" with { type: "text" };

export const AILANG_SYNTAX_FILENAME = "ailang.sublime-syntax";
export const AILANG_SUBLIME_SYNTAX: string = ailangSublimeSyntax;

export interface ResolveTernConfigOptions {
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly platform?: NodeJS.Platform;
  readonly homeDir?: string;
}

/**
 * Resolve Tern's `<config>` directory per `tern docs concepts/packages#directories`:
 * - Any platform with `TERN_CONFIG_DIR` set: `$TERN_CONFIG_DIR`
 * - macOS: `~/Library/Application Support/Tern`
 * - Linux: `${XDG_CONFIG_HOME:-~/.config}/tern`
 * - Windows: `%APPDATA%\Tern`
 */
export function resolveTernConfigDir(opts: ResolveTernConfigOptions = {}): string | null {
  const env = opts.env ?? process.env;
  const override = env.TERN_CONFIG_DIR?.trim();
  if (override) return override;

  const platform = opts.platform ?? process.platform;
  const home = opts.homeDir ?? os.homedir();

  if (platform === "darwin") {
    return home ? path.join(home, "Library", "Application Support", "Tern") : null;
  }
  if (platform === "win32") {
    const appData = env.APPDATA?.trim() || (home ? path.join(home, "AppData", "Roaming") : "");
    return appData ? path.join(appData, "Tern") : null;
  }
  const xdg = env.XDG_CONFIG_HOME?.trim() || (home ? path.join(home, ".config") : "");
  return xdg ? path.join(xdg, "tern") : null;
}

export function resolveTernSyntaxesDir(opts: ResolveTernConfigOptions = {}): string | null {
  const configDir = resolveTernConfigDir(opts);
  return configDir ? path.join(configDir, "syntaxes") : null;
}

export type TernSyntaxInstallStatus = "installed" | "updated" | "up_to_date" | "skipped" | "error";

export interface TernSyntaxInstallResult {
  readonly status: TernSyntaxInstallStatus;
  readonly path: string | null;
  readonly error?: string;
}

export interface InstallTernSyntaxOptions extends ResolveTernConfigOptions {
  /** Override destination directory (primarily for tests). */
  readonly syntaxesDir?: string;
  /** Override grammar payload (defaults to bundled AILANG syntax). */
  readonly content?: string;
}

/**
 * Idempotently install or update `ailang.sublime-syntax` in Tern's `<config>/syntaxes/`.
 * Never throws; returns a structured status so `AgentUI` can notify the user on first install.
 */
export function ensureTernAilangSyntaxInstalled(opts: InstallTernSyntaxOptions = {}): TernSyntaxInstallResult {
  const env = opts.env ?? process.env;
  if (env.MOTOKO_TERN_INSTALL_SYNTAX === "0") {
    return { status: "skipped", path: null };
  }

  const syntaxesDir = opts.syntaxesDir ?? resolveTernSyntaxesDir(opts);
  if (!syntaxesDir) {
    return { status: "skipped", path: null };
  }

  const targetPath = path.join(syntaxesDir, AILANG_SYNTAX_FILENAME);
  const content = opts.content ?? AILANG_SUBLIME_SYNTAX;

  try {
    const existed = fs.existsSync(targetPath);
    if (existed) {
      const current = fs.readFileSync(targetPath, "utf8");
      if (current === content) {
        return { status: "up_to_date", path: targetPath };
      }
    }
    fs.mkdirSync(syntaxesDir, { recursive: true });
    const tmpPath = `${targetPath}.${process.pid}.tmp`;
    fs.writeFileSync(tmpPath, content, "utf8");
    fs.renameSync(tmpPath, targetPath);
    return { status: existed ? "updated" : "installed", path: targetPath };
  } catch (err) {
    return { status: "error", path: targetPath, error: String(err) };
  }
}
