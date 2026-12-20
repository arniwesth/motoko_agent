/** @jsxImportSource @oh-my-pi/pi-tui */
// src/tui/src/ui/dst/ui-dst.test.ts
//
// Deterministic UI-DST corpus sweep (32 seeds) + determinism check +
// fault-coverage gate + negative controls proving the invariant judge catches bugs.

import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { describe, expect, it } from "bun:test";
import { signal } from "@oh-my-pi/pi-tui";
import { MotokoUIStore } from "../store.js";
import { generateUiDstScenario } from "./generator.js";
import { ALL_INVARIANT_NAMES, checkAllUiInvariants } from "./invariants.js";
import { applyDstStep, loadJsonlEvents, runDstScenario } from "./replay.js";

describe("UI-DST deterministic corpus sweep (32 seeds)", () => {
  const SEEDS = Array.from({ length: 32 }, (_, i) => i + 1);

  it("passes all 9 UI invariants across 32 fault-injected seeds (TSP + ANSI)", () => {
    const faultsSeen = new Set<string>();

    for (const seed of SEEDS) {
      const scenario = generateUiDstScenario(seed);
      // Run ANSI terminal backend check on every 4th seed to keep suite fast while proving full render parity
      const result = runDstScenario(scenario, { checkAnsiTerminal: seed % 4 === 0 });
      expect(result.violations).toEqual([]);
      expect(result.stepsExecuted).toBeGreaterThan(15);
      for (const f of result.faultsInjected) faultsSeen.add(f);
    }

    // Verify the corpus genuinely exercised all major fault families
    for (const requiredFault of [
      "stream_error_retryable",
      "out_of_order_tool_results",
      "duplicate_tool_result",
      "scratchpad_z3_timeout",
      "compose_check_failed_retry",
      "park_exits_suspended_child",
      "delegate_lost",
      "step_budget_run_suspended",
      "terminal_provider_error",
    ]) {
      expect(faultsSeen.has(requiredFault)).toBe(true);
    }
  });

  it("is strictly deterministic for any given seed", () => {
    const a = runDstScenario(generateUiDstScenario(42));
    const b = runDstScenario(generateUiDstScenario(42));
    expect(a).toEqual(b);
  });

  it("replays multiple seeds sequentially after resetSession() with zero violations", () => {
    const store = new MotokoUIStore({ version: "0.2.0", model: "claude" });
    for (const seed of [7, 42, 42]) {
      store.resetSession();
      const scenario = generateUiDstScenario(seed);
      for (let i = 0; i < scenario.steps.length; i++) {
        const applied = applyDstStep(store, scenario.steps[i]!);
        const violations = checkAllUiInvariants({
          store,
          stepIndex: i,
          lastEventType: applied.eventType,
          lastWakeRequestId: applied.wakeRequestId,
        });
        expect(violations).toEqual([]);
      }
    }
  });

  it("loads and replays a recorded Motoko JSONL session log with all invariants green", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "motoko-ui-dst-"));
    const jsonlPath = path.join(tmpDir, "session.jsonl");
    try {
      const lines = [
        JSON.stringify({ type: "session_start", task: "replay test", model: "anthropic/claude-sonnet-4-6" }),
        "not-json-should-be-ignored",
        "",
        JSON.stringify({ type: "thinking", step: 1, text: "Checking invariants." }),
        JSON.stringify({ type: "done", step: 1, output: "Verified replay." }),
      ];
      fs.writeFileSync(jsonlPath, lines.join("\n"), "utf8");
      const events = loadJsonlEvents(jsonlPath);
      expect(events).toHaveLength(3);

      const store = new MotokoUIStore({ version: "0.2.0", model: "claude" });
      for (let i = 0; i < events.length; i++) {
        const ev = events[i]!;
        store.handleEvent(ev);
        const violations = checkAllUiInvariants({
          store,
          stepIndex: i,
          lastEventType: ev.type,
          lastWakeRequestId: ev.type === "wake_received" ? ev.request_id : undefined,
        });
        expect(violations).toEqual([]);
      }
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});

describe("UI-DST invariant negative controls (judge falsifiability)", () => {
  it("detects OSC 7501 parity drift", () => {
    const store = new MotokoUIStore({ version: "0.2.0", model: "claude" });
    store.setRunState("parked");
    const violations = checkAllUiInvariants({
      store,
      stepIndex: 1,
      lastOscState: "working", // planted mismatch: parked expects blocked
    });
    expect(violations.some((v) => v.invariant === "inv_osc_state_parity")).toBe(true);
  });

  it("detects a stuck working state after a terminal done event", () => {
    const store = new MotokoUIStore({ version: "0.2.0", model: "claude" });
    store.setRunState("thinking"); // planted bug: still waiting after done
    const violations = checkAllUiInvariants({
      store,
      stepIndex: 2,
      lastEventType: "done",
    });
    expect(violations.some((v) => v.invariant === "inv_terminal_not_waiting")).toBe(true);
  });

  it("detects a live thought left open after reply streaming finished", () => {
    const store = new MotokoUIStore({ version: "0.2.0", model: "claude" });
    store.entries.set([
      {
        kind: "reply",
        id: "r1",
        step: 1,
        thoughts: signal([
          {
            id: "th1",
            kind: "reason",
            step: 1,
            text: signal("still thinking"),
            live: signal(true), // planted bug: reply finished streaming but thought is still live
            collapsed: signal(false),
            startedAt: 1000,
            tookMs: signal<number | undefined>(undefined),
          },
        ]),
        text: signal("done"),
        streaming: signal(false),
        interrupted: signal(false),
        at: 1000,
        settled: signal(true),
      },
    ]);
    const violations = checkAllUiInvariants({ store, stepIndex: 3 });
    expect(violations.some((v) => v.invariant === "inv_no_live_thoughts_after_stream_end")).toBe(true);
  });

  it("detects duplicate TranscriptEntry IDs", () => {
    const store = new MotokoUIStore({ version: "0.2.0", model: "claude" });
    const notice = {
      kind: "notice" as const,
      id: "dup-1",
      tone: "info" as const,
      text: "hello",
      at: 1000,
      settled: signal(true),
    };
    store.entries.set([notice, notice]);
    const violations = checkAllUiInvariants({ store, stepIndex: 4 });
    expect(violations.some((v) => v.invariant === "inv_unique_entry_and_thought_ids")).toBe(true);
  });

  it("detects a phantom running wait left behind after wake_received", () => {
    const store = new MotokoUIStore({ version: "0.2.0", model: "claude" });
    store.trackedWaits.set([
      {
        requestId: "req.park.1",
        descriptor: { id: "d1", delegate_kind: "claude", locator: { pane: "%1" }, answer_path: "a.md", run_key: "k1" },
        kind: "delegate",
        ref: "wait:req.park.1:d1",
        label: "claude:%1",
        startedAt: 1000,
        status: "running", // planted bug: sibling wait still running after wake_received
      },
    ]);
    const violations = checkAllUiInvariants({
      store,
      stepIndex: 5,
      lastEventType: "wake_received",
      lastWakeRequestId: "req.park.1",
    });
    expect(violations.some((v) => v.invariant === "inv_no_phantom_running_waits")).toBe(true);
  });

  it("exports the full invariant catalogue", () => {
    expect(ALL_INVARIANT_NAMES).toHaveLength(9);
  });
});
