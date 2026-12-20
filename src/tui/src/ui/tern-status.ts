// src/tui/src/ui/tern-status.ts
//
// OSC 7501 Program Status reporter for Tern (and any terminal supporting
// Mitchell Hashimoto's OSC 7501 specification).
//
// Driven from the same single RunState transition point as herdr-agent-state.ts
// so Tern's tab spinner, needs-attention inbox, close-confirmation guard, and
// Herdr's sidebar stay in sync.
//
// Mapping (ADR-001 D5):
//   idle, done, error                     -> state=idle
//   thinking, tools_wait, tools_run,
//   resuming                              -> state=working
//   parked, suspended_child, suspended    -> state=blocked

import type { RunState } from "./helpers/legacy.js";

export type Osc7501State = "idle" | "working" | "blocked";

export interface Osc7501Report {
  state: Osc7501State;
  msg?: string;
}

export function mapRunStateToOsc7501(state: RunState): Osc7501Report {
  switch (state) {
    case "thinking":
    case "tools_wait":
    case "tools_run":
    case "resuming":
      return { state: "working" };
    case "parked":
      return { state: "blocked", msg: "Parked on open waits" };
    case "suspended_child":
      return { state: "blocked", msg: "Parked (child exited; awaiting wake)" };
    case "suspended":
      return { state: "blocked", msg: "Step budget reached; send a message to continue" };
    case "idle":
    case "done":
    case "error":
      return { state: "idle" };
  }
}

/** Sanitize a message value for OSC 7501 parameters (strip controls and semicolons). */
function sanitizeParam(value: string): string {
  return value.replace(/[\x00-\x1f\x7f;]/g, " ").replace(/\s+/g, " ").trim().slice(0, 120);
}

/** Encode an OSC 7501 sequence terminated by 7-bit ST (`ESC \`). */
export function encodeOsc7501(report: Osc7501Report): string {
  const parts = [`state=${report.state}`];
  if (report.msg) {
    const clean = sanitizeParam(report.msg);
    if (clean.length > 0) parts.push(`msg=${clean}`);
  }
  return `\x1b]7501;${parts.join(";")}\x1b\\`;
}

export class TernStatusReporter {
  private lastKey = "";
  private readonly write: (chunk: string) => void;
  private readonly enabled: boolean;

  constructor(options?: { write?: (chunk: string) => void; enabled?: boolean }) {
    this.enabled = options?.enabled ?? Boolean(process.stdout.isTTY);
    this.write = options?.write ?? ((chunk) => {
      try {
        process.stdout.write(chunk);
      } catch {
        // Best-effort status reporting; never crash on closed TTY.
      }
    });
  }

  report(state: RunState): void {
    if (!this.enabled) return;
    const mapped = mapRunStateToOsc7501(state);
    const key = `${mapped.state}|${mapped.msg ?? ""}`;
    if (key === this.lastKey) return;
    this.lastKey = key;
    this.write(encodeOsc7501(mapped));
  }

  release(): void {
    if (!this.enabled) return;
    if (this.lastKey === "idle|") return;
    this.lastKey = "idle|";
    this.write(encodeOsc7501({ state: "idle" }));
  }
}
