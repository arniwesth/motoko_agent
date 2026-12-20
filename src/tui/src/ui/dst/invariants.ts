// src/tui/src/ui/dst/invariants.ts
//
// UI invariants checked after every step of a deterministic UI-DST run.
// Mirrors Motoko's core DST invariant discipline: every failure names the
// invariant id, step index, and exact witness payload.

import type { Surface } from "@oh-my-pi/pi-tui";
import { describeTree, CORPUS_NOW } from "@oh-my-pi/pi-tui/testing/corpus";
import { staticEnvironment } from "@oh-my-pi/pi-tui/term/paint";
import { PLAIN_THEME } from "@oh-my-pi/pi-tui/theme/plain";
import type { TspTrayStatus } from "@oh-my-pi/pi-wire";
import { mapRunStateToOsc7501 } from "../tern-status.js";
import type { MotokoUIStore } from "../store.js";
import type { RunState } from "../helpers/legacy.js";

export interface InvariantViolation {
  readonly invariant: string;
  readonly stepIndex: number;
  readonly detail: string;
}

export interface InvariantCheckContext {
  readonly store: MotokoUIStore;
  readonly surface?: Surface;
  readonly stepIndex: number;
  readonly lastEventType?: string;
  readonly lastWakeRequestId?: string;
  readonly lastOscState?: "idle" | "working" | "blocked";
}

const TRAY_RANK: Record<TspTrayStatus, number> = {
  failed: 0,
  running: 1,
  queued: 2,
  done: 3,
  stopped: 4,
};

function walkNodes(node: unknown, visit: (rec: Record<string, unknown>) => void): void {
  if (!node || typeof node !== "object") return;
  if (Array.isArray(node)) {
    for (const item of node) walkNodes(item, visit);
    return;
  }
  const rec = node as Record<string, unknown>;
  if (typeof rec.k === "string") visit(rec);
  if (Array.isArray(rec.c)) {
    for (const child of rec.c) walkNodes(child, visit);
  }
}

export const ALL_INVARIANT_NAMES = [
  "inv_osc_state_parity",
  "inv_terminal_not_waiting",
  "inv_parked_input_open",
  "inv_no_phantom_running_waits",
  "inv_unique_entry_and_thought_ids",
  "inv_no_live_thoughts_after_stream_end",
  "inv_tray_urgency_and_quiet_consistent",
  "inv_tape_spans_ordered",
  "inv_tsp_tree_well_formed",
] as const;

export function checkAllUiInvariants(ctx: InvariantCheckContext): InvariantViolation[] {
  const violations: InvariantViolation[] = [];
  const { store, stepIndex } = ctx;
  const runState: RunState = store.runState();

  const fail = (invariant: string, detail: string) => {
    violations.push({ invariant, stepIndex, detail });
  };

  // 1. OSC 7501 parity with RunState
  if (ctx.lastOscState !== undefined) {
    const expectedOsc = mapRunStateToOsc7501(runState).state;
    if (ctx.lastOscState !== expectedOsc) {
      fail("inv_osc_state_parity", `runState=${runState} expects OSC=${expectedOsc}, observed=${ctx.lastOscState}`);
    }
  }

  // 2. Terminal / settled turn states never leave spinner, batch progress, or compose footer stuck
  if (
    ctx.lastEventType === "done" ||
    ctx.lastEventType === "error" ||
    ctx.lastEventType === "run_suspended"
  ) {
    if (store.isWaiting()) {
      fail("inv_terminal_not_waiting", `isWaiting() stayed true after ${ctx.lastEventType} (runState=${runState})`);
    }
    if (!store.taskDone()) {
      fail("inv_terminal_not_waiting", `taskDone() is false after ${ctx.lastEventType}`);
    }
    if (store.composeFooterStatus() !== "") {
      fail("inv_terminal_not_waiting", `stale composeFooterStatus="${store.composeFooterStatus()}" after ${ctx.lastEventType}`);
    }
    if (store.toolBatchProgress() !== null) {
      fail("inv_terminal_not_waiting", `stale toolBatchProgress after ${ctx.lastEventType}`);
    }
    if (mapRunStateToOsc7501(runState).state === "working") {
      fail("inv_terminal_not_waiting", `OSC 7501 still working after ${ctx.lastEventType}`);
    }
  }

  // 3. Parked states must keep composer sendable whenever no modal overlay blocks input
  if (
    (runState === "parked" || runState === "suspended_child") &&
    store.picker() === null &&
    !store.tapeOpen()
  ) {
    if (!store.isSendable()) {
      fail("inv_parked_input_open", `isSendable() is false while runState=${runState} with no modal open`);
    }
  }

  // 3b. No phantom running waits after a wake_request resolves or a turn ends
  if (ctx.lastEventType === "wake_received" && ctx.lastWakeRequestId) {
    const stuck = store
      .trackedWaits()
      .filter((w) => w.requestId === ctx.lastWakeRequestId && w.status === "running");
    if (stuck.length > 0) {
      fail(
        "inv_no_phantom_running_waits",
        `wake_received(${ctx.lastWakeRequestId}) left ${stuck.length} sibling wait(s) running: ${stuck.map((w) => w.ref).join(", ")}`,
      );
    }
  }
  if (ctx.lastEventType === "done" || ctx.lastEventType === "error") {
    const stuck = store.trackedWaits().filter((w) => w.status === "running");
    if (stuck.length > 0) {
      fail(
        "inv_no_phantom_running_waits",
        `${ctx.lastEventType} left ${stuck.length} tracked wait(s) still running: ${stuck.map((w) => w.ref).join(", ")}`,
      );
    }
  }

  // 4. Every TranscriptEntry id and ThoughtEntry id must be strictly unique
  const entryIds = new Set<string>();
  const thoughtIds = new Set<string>();
  for (const entry of store.entries()) {
    if (entryIds.has(entry.id)) {
      fail("inv_unique_entry_and_thought_ids", `duplicate TranscriptEntry id="${entry.id}"`);
    }
    entryIds.add(entry.id);

    if (entry.kind === "reply") {
      for (const th of entry.thoughts()) {
        if (thoughtIds.has(th.id)) {
          fail("inv_unique_entry_and_thought_ids", `duplicate ThoughtEntry id="${th.id}"`);
        }
        thoughtIds.add(th.id);

        // 5. No live thought inside a completed reply
        if (!entry.streaming() && th.live()) {
          fail("inv_no_live_thoughts_after_stream_end", `thought "${th.id}" still live after reply "${entry.id}" finished streaming`);
        }
      }
    }
  }

  // 6. Tray urgency sort order + quiet predicate
  const tray = store.trayItems();
  for (let i = 1; i < tray.length; i++) {
    const prev = TRAY_RANK[tray[i - 1]!.status];
    const curr = TRAY_RANK[tray[i]!.status];
    if (curr < prev) {
      fail(
        "inv_tray_urgency_and_quiet_consistent",
        `tray out of urgency order at index ${i}: ${tray[i - 1]!.status} before ${tray[i]!.status}`,
      );
    }
  }
  const hasActiveOrFailed = tray.some((i) => i.status === "running" || i.status === "queued" || i.status === "failed");
  if (store.trayQuiet() !== !hasActiveOrFailed) {
    fail(
      "inv_tray_urgency_and_quiet_consistent",
      `trayQuiet()=${store.trayQuiet()} disagrees with hasActiveOrFailed=${hasActiveOrFailed}`,
    );
  }

  // 7. Work Tape spans must have finite t0 and (when closed) t1 >= t0
  for (const item of tray) {
    for (const span of item.spans) {
      if (!Number.isFinite(span.t0)) {
        fail("inv_tape_spans_ordered", `non-finite t0 on tray item ${item.ref}`);
      }
      if (span.t1 !== undefined && span.t1 < span.t0) {
        fail("inv_tape_spans_ordered", `t1 (${span.t1}) < t0 (${span.t0}) on tray item ${item.ref}`);
      }
    }
  }

  // 8. TSP native tree well-formedness (valid SHA-256 blobs, non-empty kinds, no NaN ages)
  if (ctx.surface) {
    const env = staticEnvironment(PLAIN_THEME, { now: CORPUS_NOW });
    try {
      const regions = [ctx.surface.main(), ctx.surface.dock(), ctx.surface.layer()];
      for (const nodes of regions) {
        for (const root of nodes) {
          const tree = describeTree(root, env, 100);
          walkNodes(tree, (rec) => {
            const props = (rec.p ?? {}) as Record<string, unknown>;
            if (rec.k === "image" && typeof props.blob === "string") {
              if (!/^[0-9a-f]{64}$/.test(props.blob)) {
                fail("inv_tsp_tree_well_formed", `invalid image blob id "${props.blob}"`);
              }
            }
            if (rec.k === "elapsed" && typeof props.age === "number") {
              if (!Number.isFinite(props.age) || props.age < 0) {
                fail("inv_tsp_tree_well_formed", `invalid elapsed age=${props.age}`);
              }
            }
          });
        }
      }
    } catch (err) {
      fail("inv_tsp_tree_well_formed", `describeTree threw: ${String(err)}`);
    }
  }

  return violations;
}
