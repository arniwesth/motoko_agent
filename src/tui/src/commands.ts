// tui/src/commands.ts
//
// Declarative slash-command registry for the Motoko TUI.
//
// Modelled on oh-my-pi's pattern ({ name, description, handle }) and
// decoupled from any specific TUI library so both commands and autocomplete
// remain pure TypeScript.
//
// Builtin commands: /model (pick or direct-switch) and /abort (stop runtime process).
// Additional commands can be appended to BUILTIN_SLASH_COMMANDS at runtime.

import type { RuntimeProcess } from "./runtime-process.js";
import type { MotokoUI } from "./ui/contract.js";
import {
  fetchDynamicModelsFromEnv,
} from "./models.js";
import {
  fetchAvailableProfiles,
} from "./profiles.js";

// ---------------------------------------------------------------------------
// Public types
// ---------------------------------------------------------------------------

export interface AutocompleteItem {
  value: string;
  label: string;
  description?: string;
}

export interface AutocompleteSuggestions {
  prefix: string;
  items: AutocompleteItem[];
}

export interface AutocompleteProvider {
  getSuggestions(
    lines: string[],
    cursorLine: number,
    cursorCol: number,
    options: { signal: AbortSignal; force?: boolean },
  ): Promise<AutocompleteSuggestions | null>;
  applyCompletion(
    lines: string[],
    cursorLine: number,
    cursorCol: number,
    item: AutocompleteItem,
    prefix: string,
  ): { lines: string[]; cursorLine: number; cursorCol: number };
}

export interface SlashCommandHandlerCtx {
  /** Top-level interactive UI instance (for switchModel, addHistoryText, etc.). */
  ui: MotokoUI;
  /** The AILANG runtime process, or undefined once it has exited. */
  runtimeProcess: RuntimeProcess | undefined;
}

/**
 * Lightweight command descriptor with an `execute` callback so the registry
 * can dispatch without requiring a switch statement in ui.ts.
 */
export interface SlashCommand {
  name: string;
  description?: string;
  /** Called when the user submits a line matching this command. */
  execute(args: string, ctx: SlashCommandHandlerCtx): void | Promise<void>;
}

// ---------------------------------------------------------------------------
// Command: /model
// ---------------------------------------------------------------------------

const modelCommand: SlashCommand = {
  name: "model",
  description: "Switch model (opens picker; /model <name> skips picker)",

  execute(args: string, ctx: SlashCommandHandlerCtx) {
    if (args.trim().length > 0) {
      ctx.ui.switchModel(args.trim());
    } else {
      ctx.ui.showModelPicker();
    }
  },
};

// ---------------------------------------------------------------------------
// Command: /abort
// ---------------------------------------------------------------------------

const abortCommand: SlashCommand = {
  name: "abort",
  description: "Stop the runtime process (Ctrl+C equivalent)",

  execute(_args: string, ctx: SlashCommandHandlerCtx) {
    ctx.runtimeProcess?.abort();
    ctx.ui.addHistoryText("Aborted", "dim");
  },
};

// ---------------------------------------------------------------------------
// Command: /restart
// ---------------------------------------------------------------------------

const restartCommand: SlashCommand = {
  name: "restart",
  description: "Restart session (optionally with a different profile)",

  execute(args: string, ctx: SlashCommandHandlerCtx) {
    const profileName = args.trim();
    if (profileName.length > 0) {
      // Restart with specified profile
      ctx.ui.restartWithProfile(profileName);
    } else {
      // Restart with current profile
      ctx.ui.restartSession();
    }
  },
};

// ---------------------------------------------------------------------------
// Command: /profile
// ---------------------------------------------------------------------------

const profileCommand: SlashCommand = {
  name: "profile",
  description: "Switch profile (opens picker; /profile <name> switches directly)",

  execute(args: string, ctx: SlashCommandHandlerCtx) {
    if (args.trim().length > 0) {
      ctx.ui.restartWithProfile(args.trim());
    } else {
      ctx.ui.showProfilePicker();
    }
  },
};

// ---------------------------------------------------------------------------
// Command: /context
// ---------------------------------------------------------------------------

const contextCommand: SlashCommand = {
  name: "context",
  description: "Inspect context window usage breakdown",

  execute(_args: string, ctx: SlashCommandHandlerCtx) {
    ctx.ui.showContextOverlay();
  },
};

// ---------------------------------------------------------------------------
// Command: /git & /branch
// ---------------------------------------------------------------------------

const gitCommand: SlashCommand = {
  name: "git",
  description: "Inspect git branch, working-tree diffs, and recent commits",

  execute(_args: string, ctx: SlashCommandHandlerCtx) {
    ctx.ui.showGitOverlay();
  },
};

const branchCommand: SlashCommand = {
  name: "branch",
  description: "Inspect local git branches and upstream status",

  execute(_args: string, ctx: SlashCommandHandlerCtx) {
    ctx.ui.showGitOverlay("branches");
  },
};

// ---------------------------------------------------------------------------
// Public registry
// ---------------------------------------------------------------------------

export const BUILTIN_SLASH_COMMANDS: SlashCommand[] = [
  modelCommand,
  abortCommand,
  restartCommand,
  profileCommand,
  contextCommand,
  gitCommand,
  branchCommand,
];

// ---------------------------------------------------------------------------
// Parsing helpers
// ---------------------------------------------------------------------------

/**
 * Given a raw input line, return the matching builtin command + args or null.
 * Handles /name and /name <args...>.  Aliases are not supported yet; the plan
 * only lists /model and /abort so there is no ambiguity.
 */
export function parseSlashCommand(
  line: string,
): { cmd: SlashCommand; args: string } | null {
  if (!line.startsWith("/")) return null;
  const body = line.slice(1).trim();
  if (!body) return null;

  const spaceIdx = body.search(/\s/);
  const name = spaceIdx === -1 ? body : body.slice(0, spaceIdx);
  const args = spaceIdx === -1 ? "" : body.slice(spaceIdx).trim();

  const match = BUILTIN_SLASH_COMMANDS.find((c) => c.name === name);
  if (!match) return null;
  return { cmd: match, args };
}

// ---------------------------------------------------------------------------
// Autocomplete provider (wired into pi-tui Editor)
// ---------------------------------------------------------------------------

/**
 * Returns an AutocompleteProvider compatible with Editor.setAutocompleteProvider().
 *
 * Behaviour:
 *   - Line starts with "/" and no space yet → suggest command names from the registry
 *   - "/model <prefix>" → filter known + dynamically discovered models
 *   - Everything else → null (no autocomplete)
 */
export function createCommandAutocompleteProvider(): AutocompleteProvider {
  // Cached model list — resolved lazily when /model autocomplete fires.
  let cachedModels: string[] | null = null;
  let modelFetch: Promise<string[]> | null = null;

  const getAllModels = async (): Promise<string[]> => {
    if (cachedModels) return cachedModels;
    if (modelFetch) return modelFetch;

    modelFetch = (async () => {
      cachedModels = await fetchDynamicModelsFromEnv();
      return cachedModels!;
    })();
    return modelFetch;
  };

  return {
    async getSuggestions(
      lines: string[],
      cursorLine: number,
      cursorCol: number,
      options: { signal: AbortSignal; force?: boolean },
    ): Promise<AutocompleteSuggestions | null> {
      if (options.signal.aborted) return null;
      const line = lines[cursorLine] ?? "";
      const prefix = line.slice(0, cursorCol);
      if (!prefix.startsWith("/")) return null;

      const body = prefix.slice(1);
      const spaceIdx = body.search(/\s/);

      // Case 1: filtering command names — no space yet
      if (spaceIdx === -1) {
        const lower = body.toLowerCase();
        const matches = BUILTIN_SLASH_COMMANDS.filter((c) =>
          c.name.startsWith(lower),
        );
        if (matches.length === 0) return null;
        return {
          prefix: body,
          items: matches.map((c) => ({
            value: c.name,
            label: "/" + c.name,
            description: c.description,
          })),
        };
      }

      // Case 2: filtering arguments after a known subcommand
      const cmdName = body.slice(0, spaceIdx);
      if (cmdName === "model") {
        const argPrefix = body.slice(spaceIdx + 1);
        const allModels = await getAllModels();
        const lower = argPrefix.toLowerCase();
        const matches = allModels.filter((m) => m.toLowerCase().includes(lower));
        if (matches.length === 0) return null;
        return {
          prefix: argPrefix,
          items: matches.map((m) => ({
            value: m,
            label: m,
            description: m,
          })),
        };
      }

      // Case 2b: filtering profiles for /profile or /restart
      if (cmdName === "profile" || cmdName === "restart") {
        const argPrefix = body.slice(spaceIdx + 1);
        const allProfiles = fetchAvailableProfiles();
        const lower = argPrefix.toLowerCase();
        const matches = allProfiles.filter((p) => p.name.toLowerCase().includes(lower));
        if (matches.length === 0) return null;
        return {
          prefix: argPrefix,
          items: matches.map((p) => ({
            value: p.name,
            label: p.name,
            description: `${p.model} | ext: ${p.extensions.slice(0, 3).join(",")}${p.extensions.length > 3 ? ",…" : ""}`,
          })),
        };
      }

      // Case 3: unknown command or no argument completions
      return null;
    },

    /**
     * Insert the chosen item by replacing the current prefix segment.
     *
     * For command names: replace from the start of "/..." to cursor.
     * For /model subarguments: replace the last word-like segment after "/model ".
     */
    applyCompletion(
      lines: string[],
      cursorLine: number,
      cursorCol: number,
      item: AutocompleteItem,
      prefix: string,
    ): { lines: string[]; cursorLine: number; cursorCol: number } {
      const line = lines[cursorLine] ?? "";
      const before = line.slice(0, cursorCol - prefix.length);
      const after = line.slice(cursorCol);
      const newLine = before + item.value + after;
      const newLines = [...lines];
      newLines[cursorLine] = newLine;

      return {
        lines: newLines,
        cursorLine,
        cursorCol: cursorCol - prefix.length + item.value.length,
      };
    },
  };
}
