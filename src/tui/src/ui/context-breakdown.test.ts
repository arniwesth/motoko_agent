import { describe, expect, it } from "bun:test";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  computeContextBreakdown,
  estimateTokens,
  formatCompactTokens,
  formatSharePct,
  probeStaticContext,
} from "./context-breakdown.js";
import { MotokoUIStore } from "./store.js";

describe("context-breakdown formatting & helpers", () => {
  it("matches core estimate_tokens ceil(len / 4)", () => {
    expect(estimateTokens("")).toBe(0);
    expect(estimateTokens("abcd")).toBe(1);
    expect(estimateTokens("abcde")).toBe(2);
  });

  it("formats compact tokens and shares cleanly", () => {
    expect(formatCompactTokens(0)).toBe("0");
    expect(formatCompactTokens(645)).toBe("645");
    expect(formatCompactTokens(4400)).toBe("4.4K");
    expect(formatCompactTokens(11200)).toBe("11K");
    expect(formatCompactTokens(262144)).toBe("262K");
    expect(formatCompactTokens(1048576)).toBe("1M");
    expect(formatSharePct(4400, 262144)).toBe("1.7%");
    expect(formatSharePct(4400, 0)).toBe("—");
  });
});

describe("computeContextBreakdown", () => {
  it("computes pre-turn static footprint, hatched auto-compact buffer, and free space", () => {
    const breakdown = computeContextBreakdown({
      model: "openrouter/deepseek/deepseek-v4.1-flash-1214",
      profile: "default",
      cwd: "/tmp/unused",
      loadedExtensions: ["compaction_ai", "scratchpad", "herdr"],
      entries: [],
      staticProbe: {
        systemPromptItems: [{ label: "SYSTEM.md", detail: "4,000 bytes", tokens: 1000 }],
        instructionItems: [{ label: "AGENTS.md", detail: "2,000 bytes", tokens: 500 }],
        skillItems: [],
        profileContextLimit: null,
        autoCompactPct: 75,
        compactorName: "compaction_ai",
        catalogLimit: 1_048_576,
      },
    });

    expect(breakdown.limitTokens).toBe(1_048_576);
    expect(breakdown.autoCompactPct).toBe(75);
    expect(breakdown.reconciled).toBe(false);
    expect(breakdown.bufferTokens).toBe(1_048_576 - Math.round(1_048_576 * 0.75));
    expect(breakdown.usedTokens).toBeGreaterThan(1500);
    expect(breakdown.usedTokens + breakdown.freeTokens + breakdown.bufferTokens).toBe(breakdown.limitTokens);

    // Stacked meter: used parts + track free space + hatched buffer on right
    expect(breakdown.meterMarks).toHaveLength(1);
    expect(breakdown.meterMarks[0]!.at).toBe(0.75);
    expect(breakdown.meterParts.some((p) => p.token === "track")).toBe(true);
    expect(breakdown.meterParts.some((p) => p.hatch === true && p.token === "warning")).toBe(true);

    // Categories include Auto-Compact Buffer and Free Space
    expect(breakdown.categories.find((c) => c.id === "systemPrompt")?.tokens).toBe(1000);
    expect(breakdown.categories.find((c) => c.id === "instructionFiles")?.tokens).toBe(500);
    expect(breakdown.categories.find((c) => c.id === "autoCompactBuffer")?.hatch).toBe(true);
    expect(breakdown.categories.find((c) => c.id === "freeSpace")?.tokens).toBe(breakdown.freeTokens);
  });

  it("scales category totals to authoritative runtimeTokensEst while preserving drilldown entries", () => {
    const store = new MotokoUIStore(
      {
        version: "0.2.0",
        model: "anthropic/claude-sonnet-4-6",
        profile: "default",
        extensions: ["compaction_ai", "scratchpad"],
      },
      {
        staticContextProbe: {
          systemPromptItems: [{ label: "SYSTEM.md", tokens: 800 }],
          instructionItems: [{ label: "AGENTS.md", tokens: 400 }],
          skillItems: [],
          profileContextLimit: null,
          autoCompactPct: 85,
          compactorName: "compaction_ai",
          catalogLimit: 200_000,
        },
      },
    );

    store.setAwaitingTask(true);
    store.submitText("Explain the context usage module in detail.");
    store.handleEvent({ type: "thinking_stream_start", step: 1, stream_id: "s1", model: "claude" });
    store.handleEvent({ type: "reasoning_delta", step: 1, stream_id: "s1", seq: 0, text_delta: "Let me read context_usage.ail." });
    store.handleEvent({ type: "thinking_delta", step: 1, stream_id: "s1", seq: 0, text_delta: "Reading `src/core/context_usage.ail`." });
    store.handleEvent({ type: "thinking_stream_end", step: 1, stream_id: "s1", status: "completed" });
    store.handleEvent({
      type: "native_tool_calls",
      request_id: "r1",
      tool_calls: [{ id: "tc1", tool: "ReadFile", path: "src/core/context_usage.ail" }],
    });
    store.handleEvent({
      type: "native_tool_results",
      request_id: "r1",
      results: [{ tool_call_id: "tc1", exit_code: 0, stdout: "x".repeat(8000) }],
    });
    store.handleEvent({ type: "context_usage", step: 1, tokens_est: 24_000, limit: 200_000 });

    store.openContextOverlay();
    const ov = store.contextOverlay();
    expect(ov).not.toBeNull();
    expect(ov!.reconciled).toBe(true);
    expect(ov!.usedTokens).toBe(24_000);
    expect(ov!.limitTokens).toBe(200_000);
    expect(ov!.bufferTokens).toBe(30_000);
    expect(ov!.roomTokens).toBe(146_000);

    const usedSum = ov!.categories
      .filter((c) => c.kind === "used")
      .reduce((acc, c) => acc + c.tokens, 0);
    expect(usedSum).toBe(24_000);

    const toolOut = ov!.categories.find((c) => c.id === "toolOutput");
    expect(toolOut).toBeDefined();
    expect(toolOut!.items[0]?.label).toBe("ReadFile");
    expect(toolOut!.tokens).toBeGreaterThan(10_000);
  });

  it("reads real SYSTEM.md, AGENTS.md, skills, compaction_ai.json, and model-catalog.json from disk", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "motoko-ctx-probe-"));
    try {
      mkdirSync(path.join(dir, ".motoko", "config", "custom"), { recursive: true });
      mkdirSync(path.join(dir, ".claude", "skills", "demo-skill"), { recursive: true });
      writeFileSync(path.join(dir, "SYSTEM.md"), "System instructions ".repeat(50), "utf8");
      writeFileSync(path.join(dir, "AGENTS.md"), "Repo rules ".repeat(40), "utf8");
      writeFileSync(
        path.join(dir, ".claude", "skills", "demo-skill", "SKILL.md"),
        "---\nname: demo-skill\ndescription: A demo skill for testing\n---\nBody\n",
        "utf8",
      );
      writeFileSync(
        path.join(dir, ".motoko", "config", "custom", "config.json"),
        JSON.stringify({ agent: { model: "openrouter/deepseek/deepseek-v4.1-flash-1214" } }),
        "utf8",
      );
      writeFileSync(
        path.join(dir, ".motoko", "config", "custom", "compaction_ai.json"),
        JSON.stringify({ threshold_pct: 80 }),
        "utf8",
      );
      writeFileSync(
        path.join(dir, ".motoko", "model-catalog.json"),
        JSON.stringify({ context_limits: { "deepseek/deepseek-v4.1-flash-1214": 1_048_576 } }),
        "utf8",
      );

      const probe = probeStaticContext(
        dir,
        "custom",
        "openrouter/deepseek/deepseek-v4.1-flash-1214",
        ["compaction_ai", "skills"],
        { MOTOKO_MODELS_FILE: path.join(dir, ".motoko", "model-catalog.json") },
      );

      expect(probe.systemPromptItems).toHaveLength(1);
      expect(probe.systemPromptItems[0]!.label).toBe("SYSTEM.md");
      expect(probe.instructionItems.some((i) => i.label === "AGENTS.md")).toBe(true);
      expect(probe.skillItems).toHaveLength(1);
      expect(probe.skillItems[0]!.label).toBe("demo-skill");
      expect(probe.autoCompactPct).toBe(80);
      expect(probe.compactorName).toBe("compaction_ai");
      expect(probe.catalogLimit).toBe(1_048_576);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
