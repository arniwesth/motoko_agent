#!/usr/bin/env bun
// src/tui/scripts/tern-ui-demo.ts
//
// Interactive demo / Tier-4 headless Tern smoke harness for Motoko's new
// @oh-my-pi/pi-tui surface. Drives AgentUI with a deterministic sequence of
// realistic AgentEvents so Tern renders every Motoko widget natively.

import { AgentUI } from "../src/ui.js";
import * as zlib from "node:zlib";

/** Generate a small valid RGBA PNG bar chart in memory (no external deps). */
function makeDemoChartPng(width = 240, height = 96): string {
  const raw = Buffer.alloc(height * (1 + width * 4));
  const bars = [0.42, 0.68, 0.85, 0.94, 0.76, 0.98];
  for (let y = 0; y < height; y++) {
    const row = y * (1 + width * 4);
    raw[row] = 0; // filter: None
    for (let x = 0; x < width; x++) {
      const px = row + 1 + x * 4;
      // Dark slate card background
      let r = 18;
      let g = 22;
      let b = 30;
      const barIdx = Math.floor((x - 16) / 36);
      const barLocal = (x - 16) % 36;
      if (barIdx >= 0 && barIdx < bars.length && barLocal >= 4 && barLocal < 28) {
        const barHeight = Math.round(bars[barIdx]! * (height - 24));
        if (y >= height - 12 - barHeight && y < height - 12) {
          r = 88;
          g = 176;
          b = 255;
        }
      }
      // Subtle baseline
      if (y === height - 12 && x >= 12 && x < width - 12) {
        r = 70;
        g = 82;
        b = 98;
      }
      raw[px] = r;
      raw[px + 1] = g;
      raw[px + 2] = b;
      raw[px + 3] = 255;
    }
  }

  function crc32(buf: Buffer): number {
    let crc = 0xffffffff;
    for (let i = 0; i < buf.length; i++) {
      crc ^= buf[i]!;
      for (let k = 0; k < 8; k++) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
    }
    return (crc ^ 0xffffffff) >>> 0;
  }

  function chunk(type: string, data: Buffer): Buffer {
    const typeBuf = Buffer.from(type, "ascii");
    const lenBuf = Buffer.alloc(4);
    lenBuf.writeUInt32BE(data.length, 0);
    const crcBuf = Buffer.alloc(4);
    crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
    return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  const idat = zlib.deflateSync(raw);

  const png = Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", ihdr),
    chunk("IDAT", idat),
    chunk("IEND", Buffer.alloc(0)),
  ]);
  return png.toString("base64");
}

const ui = new AgentUI({
  version: "0.2.0",
  model: "anthropic/claude-sonnet-4-6",
  profile: "dogfood",
  ailangVersion: "2026-12-19",
  extensions: ["scratchpad", "compose", "herdr"],
});

ui.onAbort = () => {
  ui.stop();
  process.exit(0);
};
ui.onInterrupt = () => {
  ui.store.setRunState("idle");
  ui.store.taskDone.set(true);
};

// Feed a realistic Motoko session after the TSP surface attaches
setTimeout(() => {
  ui.handleEvent({
    type: "session_start",
    task: "",
    model: "anthropic/claude-sonnet-4-6",
    brainVersion: "0.9.4",
    ailangBuilt: "2026-12-19",
    config_profile: "dogfood",
    loaded_extensions: ["scratchpad", "compose", "herdr"],
  });
  ui.setAwaitingTask(true);
  ui.store.submitText("Fix the parser off-by-one, verify bounds in scratchpad, and audit DST invariants");

  ui.handleEvent({ type: "context_usage", step: 1, tokens_est: 38_400, limit: 200_000 });
  ui.handleEvent({ type: "thinking_stream_start", step: 1, stream_id: "s1", model: "anthropic/claude-sonnet-4-6" });
  ui.handleEvent({
    type: "reasoning_delta",
    step: 1,
    stream_id: "s1",
    seq: 0,
    text_delta: "Inspecting `parse.ail`: slice upper bound is exclusive, so `len - 1` drops the final token on single-line inputs.",
  });
  ui.handleEvent({
    type: "thinking_delta",
    step: 1,
    stream_id: "s1",
    seq: 0,
    text_delta: "Found the off-by-one in `src/core/parse.ail`. Patching the slice bound and verifying the contract in scratchpad.",
  });
  ui.handleEvent({ type: "thinking_stream_end", step: 1, stream_id: "s1", status: "completed" });

  // EditFile tool with unified diff (expanded so the screenshot shows syntax-highlighted diff)
  ui.handleEvent({
    type: "native_tool_calls",
    request_id: "req.1",
    tool_calls: [{ id: "e1", tool: "EditFile", path: "src/core/parse.ail", edits: [{ old: "a", new: "b" }] }],
  });
  ui.handleEvent({
    type: "native_tool_results",
    request_id: "req.1",
    results: [
      {
        tool_call_id: "e1",
        exit_code: 0,
        stdout: [
          "--- a/src/core/parse.ail",
          "+++ b/src/core/parse.ail",
          "@@ -18,6 +18,7 @@",
          " export pure func slice_tokens(xs: [string], n: int) -> [string]",
          "   requires { n >= 0 }",
          " {",
          "-  take(n - 1, xs)",
          "+  let limit = if n > length(xs) then length(xs) else n in",
          "+  take(limit, xs)",
          " }",
        ].join("\n"),
      },
    ],
  });
  // Expand the diff card for visibility
  for (const e of ui.store.entries()) {
    if (e.kind === "tool") e.tool.collapsed.set(false);
  }

  // Scratchpad cell with AILANG/Z3 verification + real PNG blob
  ui.handleEvent({
    type: "scratchpad_result",
    request_id: "req.2",
    tool_call_id: "sp1",
    step: 2,
    cells_json: JSON.stringify([
      {
        index: 0,
        language: "ail",
        title: "Verify slice_tokens contract + latency plot",
        code: "export pure func clamp(n: int, cap: int) -> int",
        durationMs: 64,
        exit_code: 0,
        stdout: "All 12 boundary property checks passed.",
        stderr: "",
        metadata: {
          ailang: {
            check: "passed",
            verify: "verified",
            verifyAvailable: true,
            committed: true,
            ran: true,
            functions: [{ function: "slice_tokens", status: "verified" }],
          },
        },
        displays: [{ type: "image", mime: "image/png", data: makeDemoChartPng() }],
      },
    ]),
  });

  // Active compose subagent + parked Herdr delegate (fills omp.tray above composer!)
  ui.handleEvent({
    type: "compose_start",
    step: 3,
    compose_id: "DstAudit",
    intent: "Verify replay invariants across 16 seeds",
    claimcheck_enabled: true,
    model: "openai/gpt-5",
    max_attempts: 3,
  });
  ui.handleEvent({
    type: "compose_snippet",
    step: 3,
    compose_id: "DstAudit",
    attempt: 1,
    code: "export func check_seeds() -> bool = true",
  });
  ui.handleEvent({
    type: "compose_check",
    step: 3,
    compose_id: "DstAudit",
    attempt: 1,
    passed: true,
  });
  ui.handleEvent({
    type: "compose_claimcheck_compare_result",
    step: 3,
    compose_id: "DstAudit",
    attempt: 1,
    verdict: "confirmed",
    confidence: "high",
    reason: "Implementation matches the replay invariant specification.",
  });

  ui.handleEvent({
    type: "wake_request",
    request_id: "s.r0.3.p1",
    step: 3,
    attempt: 1,
    waits: [
      {
        id: "d1",
        delegate_kind: "claude",
        locator: { pane: "%14" },
        answer_path: ".motoko/herdr-delegates/d1.md",
        run_key: "corpus-judge",
      },
    ],
  });
}, 250);

// Keep alive until killed or Ctrl+C
setInterval(() => {}, 60_000);
