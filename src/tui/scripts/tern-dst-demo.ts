#!/usr/bin/env bun
// src/tui/scripts/tern-dst-demo.ts
//
// Live interactive Deterministic Simulation Testing (DST) demo in Tern.
//
// Plays a seeded, fault-injected Motoko session live through AgentUI while
// checking all 9 UI invariants after every single step — OR replays any real
// recorded Motoko JSONL session log.
//
// Usage:
//   bun scripts/tern-dst-demo.ts
//   bun scripts/tern-dst-demo.ts --seed 7 --speed 2
//   bun scripts/tern-dst-demo.ts --replay /path/to/session.jsonl
//
// Interactive controls once running:
//   - Click any tool/diff/scratchpad/compose card to expand/collapse
//   - Click a scratchpad plot to zoom
//   - Click cards in the floating tray or click "Tape" to open the Work Tape
//   - Type `seed <number>` in the composer to run another deterministic seed live
//   - Press Ctrl+C to quit cleanly

import * as fs from "node:fs";
import { AgentUI } from "../src/ui.js";
import { generateUiDstScenario } from "../src/ui/dst/generator.js";
import { ALL_INVARIANT_NAMES, checkAllUiInvariants, type InvariantViolation } from "../src/ui/dst/invariants.js";
import { applyDstStep, loadJsonlEvents } from "../src/ui/dst/replay.js";
import { mapRunStateToOsc7501 } from "../src/ui/tern-status.js";

function parseArgs(argv: string[]): { seed: number; speed: number; replayPath: string | null; instant: boolean } {
  let seed = 42;
  let speed = 1;
  let replayPath: string | null = null;
  let instant = false;

  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === "--seed" && argv[i + 1]) {
      const n = Number.parseInt(argv[++i]!, 10);
      if (Number.isFinite(n)) seed = n;
    } else if (a === "--speed" && argv[i + 1]) {
      const s = Number.parseFloat(argv[++i]!);
      if (Number.isFinite(s) && s > 0) speed = s;
    } else if (a === "--replay" && argv[i + 1]) {
      replayPath = argv[++i]!;
    } else if (a === "--instant") {
      instant = true;
    }
  }
  return { seed, speed, replayPath, instant };
}

const opts = parseArgs(process.argv.slice(2));

const ui = new AgentUI({
  version: "0.2.0-dst",
  model: "anthropic/claude-sonnet-4-6",
  profile: "dogfood",
  ailangVersion: "2026-12-19",
  extensions: ["scratchpad", "compose", "herdr"],
});

let timers: ReturnType<typeof setTimeout>[] = [];
let running = false;

function clearTimers(): void {
  for (const t of timers) clearTimeout(t);
  timers = [];
}

ui.onAbort = () => {
  clearTimers();
  ui.stop();
  process.exit(0);
};

ui.onInterrupt = () => {
  clearTimers();
  running = false;
  ui.store.setRunState("idle");
  ui.store.taskDone.set(true);
};

function runSeedLive(seed: number): void {
  clearTimers();
  running = true;
  ui.store.resetSession();
  const scenario = generateUiDstScenario(seed);
  const violations: InvariantViolation[] = [];
  let stepsRun = 0;

  ui.addHistoryText(
    `UI-DST · seed=${seed} · planned faults=[${scenario.faultsInjected.join(", ") || "none"}] · checking ${ALL_INVARIANT_NAMES.length} invariants per step`,
    "cyan",
  );

  let offsetMs = opts.instant ? 0 : 250;
  for (let i = 0; i < scenario.steps.length; i++) {
    const step = scenario.steps[i]!;
    offsetMs += opts.instant ? 0 : Math.max(40, Math.round(step.delayMs / opts.speed));
    const t = setTimeout(() => {
      const applied = applyDstStep(ui.store, step);
      stepsRun += 1;
      // Keep the Read (.ail module) and Edit diff expanded during the demo so
      // syntax-highlighted AILANG code and diffs are immediately visible.
      if (step.label === "readfile_results" || step.label === "editfile_diff_result" || step.label === "key_ctrl_o") {
        for (const e of ui.store.entries()) {
          if (e.kind === "tool" && (e.tool.tspName === "edit" || e.tool.tspName === "read")) {
            e.tool.collapsed.set(false);
            const kids = e.tool.children();
            if (kids.length > 0) kids[0]!.collapsed.set(false);
          }
        }
      }
      const osc = mapRunStateToOsc7501(ui.store.runState()).state;
      violations.push(
        ...checkAllUiInvariants({
          store: ui.store,
          stepIndex: i,
          lastEventType: applied.eventType,
          lastWakeRequestId: applied.wakeRequestId,
          lastOscState: osc,
        }),
      );

      if (i === scenario.steps.length - 1) {
        running = false;
        const ok = violations.length === 0;
        ui.addHistoryText(
          ok
            ? `DST PASS · seed=${seed} · ${stepsRun} steps · ${ALL_INVARIANT_NAMES.length}/${ALL_INVARIANT_NAMES.length} invariants green · type "seed <n>" to run another seed`
            : `DST FAIL · seed=${seed} · ${violations.length} violation(s): ${violations[0]!.invariant} (${violations[0]!.detail})`,
          ok ? "green" : "red",
        );
      }
    }, offsetMs);
    timers.push(t);
  }
}

function runJsonlReplay(filePath: string): void {
  if (!fs.existsSync(filePath)) {
    ui.addHistoryText(`Replay file not found: ${filePath}`, "red");
    return;
  }
  ui.store.resetSession();
  const events = loadJsonlEvents(filePath);
  const violations: InvariantViolation[] = [];
  ui.addHistoryText(`Replaying ${events.length} recorded AgentEvents from ${filePath}…`, "cyan");

  let offsetMs = opts.instant ? 0 : 250;
  for (let i = 0; i < events.length; i++) {
    const ev = events[i]!;
    offsetMs += opts.instant ? 0 : Math.max(25, Math.round(120 / opts.speed));
    const t = setTimeout(() => {
      ui.handleEvent(ev);
      const osc = mapRunStateToOsc7501(ui.store.runState()).state;
      violations.push(
        ...checkAllUiInvariants({
          store: ui.store,
          stepIndex: i,
          lastEventType: ev.type,
          lastWakeRequestId: ev.type === "wake_received" ? ev.request_id : undefined,
          lastOscState: osc,
        }),
      );
      if (i === events.length - 1) {
        const ok = violations.length === 0;
        ui.addHistoryText(
          ok
            ? `REPLAY PASS · ${events.length} events · ${ALL_INVARIANT_NAMES.length}/${ALL_INVARIANT_NAMES.length} invariants green`
            : `REPLAY FAIL · ${violations.length} violation(s): ${violations[0]!.invariant} (${violations[0]!.detail})`,
          ok ? "green" : "red",
        );
      }
    }, offsetMs);
    timers.push(t);
  }
}

// Allow typing `seed 99` as a follow-up in the composer to replay another seed live!
const handleFollowUp = (text: string): void => {
  const m = /^seed\s+(\d+)$/i.exec(text.trim());
  if (m) {
    runSeedLive(Number.parseInt(m[1]!, 10));
    return;
  }
  if (!running) {
    ui.addHistoryText(`Live DST demo: type "seed <number>" (e.g. "seed 7") to replay another fault-injected seed, or /model / /profile.`, "dim");
    ui.store.setRunState("done");
    ui.store.taskDone.set(true);
  }
};
ui.onUserMessage = handleFollowUp;

if (opts.replayPath) {
  runJsonlReplay(opts.replayPath);
} else {
  runSeedLive(opts.seed);
}

setInterval(() => {}, 60_000);
