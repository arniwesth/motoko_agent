import { describe, expect, it } from "bun:test";
import { encodeOsc7501, mapRunStateToOsc7501, TernStatusReporter } from "./tern-status.js";
import type { RunState } from "../ui.js";

describe("OSC 7501 mapping (ADR-001 D5)", () => {
  it("maps every RunState to the specified Tern program status", () => {
    const expected: Record<RunState, "idle" | "working" | "blocked"> = {
      idle: "idle",
      done: "idle",
      error: "idle",
      thinking: "working",
      tools_wait: "working",
      tools_run: "working",
      resuming: "working",
      parked: "blocked",
      suspended_child: "blocked",
      suspended: "blocked",
    };

    for (const [runState, oscState] of Object.entries(expected) as Array<[RunState, "idle" | "working" | "blocked"]>) {
      expect(mapRunStateToOsc7501(runState).state).toBe(oscState);
    }
  });

  it("encodes valid 7-bit ST sequences and strips semicolons/controls from msg", () => {
    expect(encodeOsc7501({ state: "working" })).toBe("\x1b]7501;state=working\x1b\\");
    expect(encodeOsc7501({ state: "blocked", msg: "Waiting; line\n2" })).toBe(
      "\x1b]7501;state=blocked;msg=Waiting line 2\x1b\\",
    );
  });

  it("deduplicates identical consecutive transitions and releases cleanly to idle", () => {
    const writes: string[] = [];
    const reporter = new TernStatusReporter({ enabled: true, write: (chunk) => writes.push(chunk) });

    reporter.report("thinking");
    reporter.report("tools_run"); // still state=working -> deduplicated
    reporter.report("parked");
    reporter.report("error");
    reporter.release(); // already idle -> deduplicated

    expect(writes).toEqual([
      "\x1b]7501;state=working\x1b\\",
      "\x1b]7501;state=blocked;msg=Parked on open waits\x1b\\",
      "\x1b]7501;state=idle\x1b\\",
    ]);
  });

  it("is inert when disabled (non-TTY)", () => {
    const writes: string[] = [];
    const reporter = new TernStatusReporter({ enabled: false, write: (chunk) => writes.push(chunk) });
    reporter.report("thinking");
    reporter.release();
    expect(writes).toEqual([]);
  });
});
