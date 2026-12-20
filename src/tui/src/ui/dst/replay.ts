// src/tui/src/ui/dst/replay.ts
//
// Execute a DstScenario (or any recorded Motoko JSONL session log) against a
// MotokoUIStore + optional Surface + optional TestTerminal, checking all UI
// invariants after every step.

import * as fs from "node:fs";
import { signal, type Surface } from "@oh-my-pi/pi-tui";
import { createTestTerminal } from "@oh-my-pi/pi-tui/testing/terminal";
import { parseAgentEventLine, type AgentEvent, type SuspendedChild } from "../../runtime-process.js";
import { handleGlobalKey } from "../keybindings.js";
import { MotokoUIStore } from "../store.js";
import { mapRunStateToOsc7501 } from "../tern-status.js";
import { createMotokoSurface } from "../views/AppSurface.js";
import type { DstScenario, DstStep } from "./generator.js";
import { checkAllUiInvariants, type InvariantViolation } from "./invariants.js";

export interface DstRunResult {
  readonly seed: number;
  readonly stepsExecuted: number;
  readonly faultsInjected: readonly string[];
  readonly violations: readonly InvariantViolation[];
  readonly finalRunState: string;
  readonly entryCount: number;
}

export interface AppliedDstStep {
  readonly eventType?: string;
  readonly wakeRequestId?: string;
}

/** Apply one DstStep to a store (shared by corpus tests and the live Tern demo). */
export function applyDstStep(store: MotokoUIStore, step: DstStep): AppliedDstStep {
  switch (step.kind) {
    case "event":
      store.handleEvent(step.event);
      return {
        eventType: step.event.type,
        wakeRequestId: step.event.type === "wake_received" ? step.event.request_id : undefined,
      };
    case "submit":
      store.submitText(step.text);
      return {};
    case "key":
      handleGlobalKey({ id: step.key, kind: "press", raw: "" }, store);
      return {};
    case "tray_action":
      store.handleTrayAction(step.act, step.value);
      return {};
    case "draft_edit_race":
      // Exercise native edit + undo + stale-len race guard
      store.applyDraftEdit(0, 0, "draft ", 6, 0);
      store.applyDraftEdit(6, 6, "race", 10, 999); // stale len -> ignored
      store.undoDraft();
      return {};
    case "suspended_child": {
      const fake: SuspendedChild = {
        request: {
          type: "wake_request",
          request_id: step.requestId,
          step: store.step(),
          attempt: 1,
          waits: step.waits,
        },
        deliver: () => true,
        close: () => {},
        onReply: () => {},
      } as unknown as SuspendedChild;
      store.showSuspendedChild(fake);
      return { eventType: "suspended_child" };
    }
    case "resuming":
      store.showResuming();
      return { eventType: "resuming" };
  }
}

/** Run a complete DstScenario deterministically, checking every UI invariant at every step. */
export function runDstScenario(
  scenario: DstScenario,
  options: { checkAnsiTerminal?: boolean; startMs?: number } = {},
): DstRunResult {
  let now = options.startMs ?? 1_700_000_000_000;
  let lastOscState: "idle" | "working" | "blocked" = "idle";

  const store = new MotokoUIStore(
    {
      version: "0.2.0",
      model: "anthropic/claude-sonnet-4-6",
      profile: "dogfood",
      ailangVersion: "2026-12-19",
      extensions: ["scratchpad", "compose", "herdr"],
    },
    {
      clock: () => now,
      branch: "feat/tern-native-ui",
      onRunState: (state) => {
        lastOscState = mapRunStateToOsc7501(state).state;
      },
    },
  );
  store.setAwaitingTask(true);

  const hasTray = signal(true);
  const { surface } = createMotokoSurface(store, { hasTray, now: () => now });
  const term = options.checkAnsiTerminal
    ? createTestTerminal(() => ({}), { surface, columns: 100, rows: 30 })
    : null;

  const violations: InvariantViolation[] = [];
  for (let i = 0; i < scenario.steps.length; i++) {
    const step = scenario.steps[i]!;
    now += step.delayMs;
    const applied = applyDstStep(store, step);
    if (term) term.render();
    violations.push(
      ...checkAllUiInvariants({
        store,
        surface,
        stepIndex: i,
        lastEventType: applied.eventType,
        lastWakeRequestId: applied.wakeRequestId,
        lastOscState,
      }),
    );
  }

  term?.dispose();
  surface.dispose();

  return {
    seed: scenario.seed,
    stepsExecuted: scenario.steps.length,
    faultsInjected: scenario.faultsInjected,
    violations,
    finalRunState: store.runState(),
    entryCount: store.entries().length,
  };
}

/** Parse a recorded Motoko JSONL session log into replayable AgentEvents. */
export function loadJsonlEvents(filePath: string): AgentEvent[] {
  const lines = fs.readFileSync(filePath, "utf8").split(/\r?\n/);
  const events: AgentEvent[] = [];
  for (const line of lines) {
    const ev = parseAgentEventLine(line);
    if (ev) events.push(ev);
  }
  return events;
}
