/** @jsxImportSource @oh-my-pi/pi-tui */
// src/tui/src/ui/views/surface.test.tsx
//
// Tier 2 (TSP native corpus via describeTree) + Tier 3 (in-memory ANSI
// terminal backend via createTestTerminal) tests for Motoko's @oh-my-pi/pi-tui
// surface.

import { describe, expect, it } from "bun:test";
import { signal } from "@oh-my-pi/pi-tui";
import { setNativeRenderingForTest } from "@oh-my-pi/pi-tui/host";
import { describeTree, CORPUS_NOW } from "@oh-my-pi/pi-tui/testing/corpus";
import { createTestTerminal } from "@oh-my-pi/pi-tui/testing/terminal";
import { staticEnvironment } from "@oh-my-pi/pi-tui/term/paint";
import { PLAIN_THEME } from "@oh-my-pi/pi-tui/theme/plain";
import { handleGlobalKey } from "../keybindings.js";
import { MotokoUIStore } from "../store.js";
import { createMotokoSurface } from "./AppSurface.js";

// Valid 1x1 red PNG
const PNG_1x1 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

function collectNodes(tree: unknown, out: Array<Record<string, unknown>> = []): Array<Record<string, unknown>> {
  if (!tree || typeof tree !== "object") return out;
  if (Array.isArray(tree)) {
    for (const item of tree) collectNodes(item, out);
    return out;
  }
  const rec = tree as Record<string, unknown>;
  if (typeof rec.k === "string") out.push(rec);
  if (Array.isArray(rec.c)) {
    for (const child of rec.c) collectNodes(child, out);
  }
  return out;
}

describe("Motoko surface TSP corpus (Tier 2)", () => {
  it("emits semantic chatPart, tool/diff, scratchpad image blob, compose agent, omp.tray, and omp.tape nodes", () => {
    let now = CORPUS_NOW;
    const store = new MotokoUIStore(
      {
        version: "0.2.0",
        model: "anthropic/claude-sonnet-4-6",
        profile: "dogfood",
        ailangVersion: "2026-12-19",
        extensions: ["scratchpad", "compose"],
      },
      { clock: () => now, branch: "feat/tern-native-ui" },
    );
    const hasTray = signal(true);
    const { surface } = createMotokoSurface(store, { hasTray, now: () => now });
    const env = staticEnvironment(PLAIN_THEME, { now: CORPUS_NOW });

    // Populate a rich realistic Motoko turn
    store.setAwaitingTask(true);
    store.submitText("Refactor parser and verify contracts");
    store.handleEvent({ type: "thinking_stream_start", step: 1, stream_id: "s1", model: "claude" });
    store.handleEvent({ type: "reasoning_delta", step: 1, stream_id: "s1", seq: 0, text_delta: "Checking parse.ail" });
    now += 800;
    store.handleEvent({ type: "thinking_delta", step: 1, stream_id: "s1", seq: 0, text_delta: "Applying fix to `src/core/parse.ail`." });
    store.handleEvent({ type: "thinking_stream_end", step: 1, stream_id: "s1", status: "completed" });

    // EditFile with unified diff
    store.handleEvent({
      type: "native_tool_calls",
      request_id: "req.1",
      tool_calls: [{ id: "e1", tool: "EditFile", path: "src/core/parse.ail", edits: [{ old: "a", new: "b" }] }],
    });
    store.handleEvent({
      type: "native_tool_results",
      request_id: "req.1",
      results: [
        {
          tool_call_id: "e1",
          exit_code: 0,
          stdout: "--- a/src/core/parse.ail\n+++ b/src/core/parse.ail\n@@ -1,2 +1,2 @@\n-let x = 1\n+let x = 2\n",
        },
      ],
    });

    // Scratchpad cell with AILANG/Z3 verification + real PNG blob
    store.handleEvent({
      type: "scratchpad_result",
      request_id: "req.2",
      tool_call_id: "sp1",
      step: 2,
      cells_json: JSON.stringify([
        {
          index: 0,
          language: "ail",
          title: "verify bounds",
          code: "export pure func clamp(x: int) -> int = x",
          durationMs: 35,
          exit_code: 0,
          stdout: "ok",
          stderr: "",
          metadata: {
            ailang: {
              check: "passed",
              verify: "verified",
              verifyAvailable: true,
              committed: true,
              ran: false,
              functions: [{ function: "clamp", status: "verified" }],
            },
          },
          displays: [{ type: "image", mime: "image/png", data: PNG_1x1 }],
        },
      ]),
    });

    // Compose subagent + tray peek + Work Tape
    store.handleEvent({
      type: "compose_start",
      step: 3,
      compose_id: "cmp-audit",
      intent: "Audit DST invariants",
      claimcheck_enabled: true,
      model: "openai/gpt-5",
      max_attempts: 2,
    });
    store.handleEvent({
      type: "compose_snippet",
      step: 3,
      compose_id: "cmp-audit",
      attempt: 1,
      code: "export func check() -> bool = true",
    });
    store.handleEvent({
      type: "compose_claimcheck_compare_result",
      step: 3,
      compose_id: "cmp-audit",
      attempt: 1,
      verdict: "confirmed",
      confidence: "high",
      reason: "Sound",
    });
    store.handleTrayAction("tray.peek", "compose:cmp-audit");
    store.handleTrayAction("fleet.tape", "on");

    const mainNodes = surface.main().flatMap((n) => collectNodes(describeTree(n, env, 100)));
    const dockNodes = surface.dock().flatMap((n) => collectNodes(describeTree(n, env, 100)));
    const layerNodes = surface.layer().flatMap((n) => collectNodes(describeTree(n, env, 100)));

    // Verify main region TSP primitives
    expect(mainNodes.some((n) => (n.p as Record<string, unknown>)?.chatPart === "welcome")).toBe(true);
    expect(mainNodes.some((n) => (n.p as Record<string, unknown>)?.chatPart === "prompt")).toBe(true);
    expect(mainNodes.some((n) => (n.p as Record<string, unknown>)?.chatPart === "reply")).toBe(true);
    expect(mainNodes.some((n) => (n.p as Record<string, unknown>)?.chatPart === "thought")).toBe(true);

    const diffNode = mainNodes.find((n) => n.k === "diff");
    expect(diffNode).toBeDefined();
    expect((diffNode?.p as Record<string, unknown>)?.path).toBe("src/core/parse.ail");
    expect((diffNode?.p as Record<string, unknown>)?.lang).toBe("ailang");

    const scratchpadCode = mainNodes.find(
      (n) =>
        n.k === "code" &&
        (n.p as Record<string, unknown>)?.lang === "ailang" &&
        String((n.p as Record<string, unknown>)?.text ?? "").includes("export pure func clamp"),
    );
    expect(scratchpadCode).toBeDefined();

    const imageNode = mainNodes.find((n) => n.k === "image");
    expect(imageNode).toBeDefined();
    expect(typeof (imageNode?.p as Record<string, unknown>)?.blob).toBe("string");
    expect(((imageNode?.p as Record<string, unknown>)?.blob as string).length).toBe(64);

    const agentNode = mainNodes.find((n) => n.k === "agent");
    expect(agentNode).toBeDefined();
    expect((agentNode?.p as Record<string, unknown>)?.name).toBe("cmp-audit");
    expect((agentNode?.p as Record<string, unknown>)?.agent).toBe("compose");

    // Verify dock region TSP primitives (working row, omp.tray + card + peek, composer + bar)
    expect(dockNodes.some((n) => (n.p as Record<string, unknown>)?.role === "omp.working")).toBe(true);
    expect(dockNodes.some((n) => (n.p as Record<string, unknown>)?.role === "omp.tray")).toBe(true);
    expect(dockNodes.some((n) => (n.p as Record<string, unknown>)?.role === "omp.tray.card")).toBe(true);
    expect(dockNodes.some((n) => (n.p as Record<string, unknown>)?.role === "omp.tray.peek")).toBe(true);
    expect(dockNodes.some((n) => n.k === "editor")).toBe(true);
    expect(dockNodes.some((n) => (n.p as Record<string, unknown>)?.role === "omp.composer.bar")).toBe(true);

    // Verify layer region Work Tape overlay
    expect(layerNodes.some((n) => (n.p as Record<string, unknown>)?.role === "omp.overlay.tape")).toBe(true);
    expect(layerNodes.some((n) => (n.p as Record<string, unknown>)?.role === "omp.tape")).toBe(true);
    expect(layerNodes.some((n) => (n.p as Record<string, unknown>)?.role === "omp.tape.lane")).toBe(true);
    expect(layerNodes.some((n) => (n.p as Record<string, unknown>)?.role === "omp.tape.span")).toBe(true);

    // Header portrait is omitted in non-native mode, and emitted with a valid SHA-256 blob in native Tern mode
    expect(mainNodes.some((n) => (n.p as Record<string, unknown>)?.role === "motoko.welcome.portrait")).toBe(false);
    setNativeRenderingForTest(true);
    try {
      const nativeMainNodes = surface.main().flatMap((n) => collectNodes(describeTree(n, env, 100)));
      const portrait = nativeMainNodes.find((n) => (n.p as Record<string, unknown>)?.role === "motoko.welcome.portrait");
      expect(portrait?.k).toBe("image");
      expect(String((portrait?.p as Record<string, unknown>)?.blob ?? "")).toMatch(/^[0-9a-f]{64}$/);
    } finally {
      setNativeRenderingForTest(false);
    }

    surface.dispose();
  });
});

describe("Motoko surface ANSI terminal backend (Tier 3)", () => {
  it("submits typed prompts, renders streamed replies & diffs, and supports interactive /model picker", () => {
    const store = new MotokoUIStore(
      { version: "0.2.0", model: "anthropic/claude-sonnet-4-6", profile: "default" },
      { branch: "feat/tern-native-ui" },
    );
    const submitted: string[] = [];
    const switchedModels: string[] = [];
    store.onInitialTask = (t) => submitted.push(t);
    store.onModelChange = (m) => switchedModels.push(m);
    store.onRequestModelPicker = () =>
      store.openModelPicker(["anthropic/claude-sonnet-4-6", "openai/gpt-5", "google/gemini-2.5-pro"]);
    store.setAwaitingTask(true);

    const { surface, focusEditor } = createMotokoSurface(store);
    const term = createTestTerminal(() => ({}), {
      surface,
      columns: 100,
      rows: 30,
      onKey: (k) => handleGlobalKey(k, store),
    });
    focusEditor();
    term.render();

    // Welcome + composer visible on initial frame
    const initialScreen = term.screen().join("\n");
    expect(initialScreen).toContain("Motoko");
    expect(initialScreen).toContain("anthropic/claude-sonnet-4-6");

    // Type a prompt and hit Enter
    term.type("Hello Motoko");
    term.press("enter");
    expect(submitted).toEqual(["Hello Motoko"]);
    expect(store.runState()).toBe("thinking");

    // Stream answer + finish turn
    store.handleEvent({ type: "thinking_stream_start", step: 1, stream_id: "s1", model: "claude" });
    store.handleEvent({ type: "thinking_delta", step: 1, stream_id: "s1", seq: 0, text_delta: "All systems nominal." });
    store.handleEvent({ type: "thinking_stream_end", step: 1, stream_id: "s1", status: "completed" });
    store.handleEvent({ type: "done", step: 1, output: "All systems nominal." });
    term.render();

    const afterTurn = [...term.history(), ...term.screen()].join("\n");
    expect(afterTurn).toContain("Hello Motoko");
    expect(afterTurn).toContain("All systems nominal.");

    // Open /model picker via typed slash command, filter, and activate
    term.type("/model");
    term.press("enter");
    term.render();
    expect(store.picker()?.kind).toBe("model");

    term.type("gpt-5");
    term.press("enter");
    term.render();

    expect(store.picker()).toBeNull();
    expect(switchedModels).toEqual(["openai/gpt-5"]);
    expect(store.model()).toBe("openai/gpt-5");

    term.dispose();
  });

  it("routes Esc to interrupt running task and Ctrl+C to abort", () => {
    const store = new MotokoUIStore({ version: "0.2.0", model: "claude" });
    let aborted = 0;
    let interrupted = 0;
    store.onAbort = () => {
      aborted += 1;
    };
    store.onInterrupt = () => {
      interrupted += 1;
    };
    store.runtimeProcess = { isParked: false } as unknown as typeof store.runtimeProcess;
    store.setRunState("thinking");

    const { surface, focusEditor } = createMotokoSurface(store);
    const term = createTestTerminal(() => ({}), {
      surface,
      columns: 90,
      rows: 24,
      onKey: (k) => handleGlobalKey(k, store),
    });
    focusEditor();

    term.press("escape");
    expect(interrupted).toBe(1);

    term.press("ctrl+c");
    expect(aborted).toBe(1);

    term.dispose();
  });

  it("opens /context overlay with stacked meter parts, navigates categories, and closes on Esc", () => {
    const store = new MotokoUIStore(
      {
        version: "0.2.0",
        model: "openrouter/deepseek/deepseek-v4.1-flash-1214",
        profile: "default",
        extensions: ["compaction_ai", "scratchpad"],
      },
      {
        staticContextProbe: {
          systemPromptItems: [{ label: "SYSTEM.md", detail: "3,108 bytes", tokens: 777 }],
          instructionItems: [{ label: "AGENTS.md", detail: "1,960 bytes", tokens: 490 }],
          skillItems: [],
          profileContextLimit: null,
          autoCompactPct: 75,
          compactorName: "compaction_ai",
          catalogLimit: 1_048_576,
        },
      },
    );
    store.setAwaitingTask(true);

    const { surface, focusEditor } = createMotokoSurface(store);
    const term = createTestTerminal(() => ({}), {
      surface,
      columns: 110,
      rows: 34,
      onKey: (k) => handleGlobalKey(k, store),
    });
    focusEditor();

    // Composer context bar is available from resolved catalog limit even before turn 1
    expect(store.contextBar()?.limit).toBe(1_048_576);

    // Open via /context slash command
    term.type("/context");
    term.press("enter");
    term.render();

    expect(store.contextOverlay()).not.toBeNull();
    expect(store.contextSelectedId()).toBe("systemPrompt");

    // Verify TSP layer contains canonical omp.overlay.report + stacked <meter parts marks>
    const env = staticEnvironment(PLAIN_THEME, { now: CORPUS_NOW });
    const allNodes = surface.layer().flatMap((n) => collectNodes(describeTree(n, env, 110)));
    const reportOverlay = allNodes.find(
      (n) => n.k === "overlay" && (n.p as Record<string, unknown> | undefined)?.role === "omp.overlay.report",
    );
    expect(reportOverlay).toBeDefined();

    const stackedMeter = allNodes.find((n) => {
      if (n.k !== "meter") return false;
      const p = n.p as Record<string, unknown> | undefined;
      return Array.isArray(p?.parts) && (p.parts as unknown[]).length >= 3 && Array.isArray(p?.marks);
    });
    expect(stackedMeter).toBeDefined();

    // ANSI screen renders key labels
    const screen = term.screen().join("\n");
    expect(screen).toContain("System Prompt");
    expect(screen).toContain("Auto-Compact Buffer");
    expect(screen).toContain("Free Space");

    // Arrow navigation moves category selection
    term.press("down");
    expect(store.contextSelectedId()).toBe("instructionFiles");
    term.press("up");
    expect(store.contextSelectedId()).toBe("systemPrompt");

    // Ctrl+C still passes through to global abort while overlay is open
    let overlayAborts = 0;
    store.onAbort = () => {
      overlayAborts += 1;
    };
    term.press("ctrl+c");
    expect(overlayAborts).toBe(1);

    // Esc closes overlay without interrupting
    term.press("escape");
    expect(store.contextOverlay()).toBeNull();

    term.dispose();
  });
});
