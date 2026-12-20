// src/tui/src/ui/dst/generator.ts
//
// Deterministic seeded scenario + logical fault-injection generator for Motoko's
// UI-DST corpus and live Tern DST demo.

import * as zlib from "node:zlib";
import type { AgentEvent, DelegatedCall } from "../../runtime-process.js";
import type { WaitDescriptor } from "../../wake-waiter.js";
import { SeededRng } from "./rng.js";

export type DstStep =
  | { readonly delayMs: number; readonly kind: "event"; readonly event: AgentEvent; readonly label: string }
  | { readonly delayMs: number; readonly kind: "submit"; readonly text: string; readonly label: string }
  | { readonly delayMs: number; readonly kind: "key"; readonly key: "ctrl+o" | "ctrl+t" | "escape"; readonly label: string }
  | { readonly delayMs: number; readonly kind: "tray_action"; readonly act: string; readonly value?: string; readonly label: string }
  | { readonly delayMs: number; readonly kind: "draft_edit_race"; readonly label: string }
  | { readonly delayMs: number; readonly kind: "suspended_child"; readonly requestId: string; readonly waits: WaitDescriptor[]; readonly label: string }
  | { readonly delayMs: number; readonly kind: "resuming"; readonly label: string };

export interface DstScenario {
  readonly seed: number;
  readonly faultsInjected: readonly string[];
  readonly steps: readonly DstStep[];
}

const TASKS = [
  "Fix the slice off-by-one in src/core/parse.ail and prove bounds with Z3",
  "Audit compaction replay invariants across 16 DST seeds",
  "Add retry backoff telemetry and verify scratchpad latency distribution",
  "Harden delegate park/wake recovery on mid-turn timeout",
] as const;

const MODELS = [
  "anthropic/claude-sonnet-4-6",
  "openai/gpt-5",
  "google/gemini-2.5-pro",
] as const;

const FILES = [
  "src/core/parse.ail",
  "src/core/session.ail",
  "src/core/compaction.ail",
  "src/core/tool_fault.ail",
] as const;

/** Generate a deterministic small PNG bar chart seeded by `seed` (no external deps). */
export function generateSeededChartPng(seed: number, width = 240, height = 92): string {
  const rng = new SeededRng(seed ^ 0x517cc1b7);
  const bars = Array.from({ length: 6 }, () => 0.25 + rng.next() * 0.72);
  const raw = Buffer.alloc(height * (1 + width * 4));
  for (let y = 0; y < height; y++) {
    const row = y * (1 + width * 4);
    raw[row] = 0;
    for (let x = 0; x < width; x++) {
      const px = row + 1 + x * 4;
      let r = 18;
      let g = 22;
      let b = 30;
      const barIdx = Math.floor((x - 16) / 36);
      const barLocal = (x - 16) % 36;
      if (barIdx >= 0 && barIdx < bars.length && barLocal >= 4 && barLocal < 28) {
        const barH = Math.round(bars[barIdx]! * (height - 22));
        if (y >= height - 10 - barH && y < height - 10) {
          r = barIdx === bars.length - 1 ? 72 : 88;
          g = barIdx === bars.length - 1 ? 214 : 176;
          b = barIdx === bars.length - 1 ? 156 : 255;
        }
      }
      if (y === height - 10 && x >= 12 && x < width - 12) {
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
  ihdr[8] = 8;
  ihdr[9] = 6;
  const idat = zlib.deflateSync(raw);
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", ihdr),
    chunk("IDAT", idat),
    chunk("IEND", Buffer.alloc(0)),
  ]).toString("base64");
}

/** Generate a complete multi-turn seeded UI-DST scenario with logical fault injection. */
export function generateUiDstScenario(seed: number): DstScenario {
  const rng = new SeededRng(seed);
  const steps: DstStep[] = [];
  const faults: string[] = [];

  const model = rng.pick(MODELS);
  const task = rng.pick(TASKS);
  const targetFile = rng.pick(FILES);
  const peerFile = rng.pick(FILES.filter((f) => f !== targetFile));

  const pushEvent = (delayMs: number, event: AgentEvent, label: string) =>
    steps.push({ delayMs, kind: "event", event, label });

  // 1. Session start + initial user prompt
  pushEvent(
    60,
    {
      type: "session_start",
      task: "",
      model,
      brainVersion: "0.9.4",
      ailangBuilt: "2026-12-19",
      config_profile: "dogfood",
      loaded_extensions: ["scratchpad", "compose", "herdr"],
    },
    "session_start",
  );
  steps.push({ delayMs: 120, kind: "submit", text: task, label: "user_initial_task" });
  pushEvent(80, { type: "context_usage", step: 1, tokens_est: rng.int(12_000, 48_000), limit: 200_000 }, "context_usage");

  // 2. Step 1: Streaming dual reasoning + planned tools + optional stream fault
  const streamId1 = `s1-${seed}`;
  pushEvent(120, { type: "thinking_stream_start", step: 1, stream_id: streamId1, model }, "stream_start_1");
  pushEvent(
    180,
    {
      type: "reasoning_delta",
      step: 1,
      stream_id: streamId1,
      seq: 0,
      text_delta: `Checking ${targetFile} and ${peerFile} for boundary regressions under seed ${seed}. `,
    },
    "reasoning_delta_1a",
  );
  pushEvent(
    160,
    {
      type: "reasoning_delta",
      step: 1,
      stream_id: streamId1,
      seq: 0,
      text_delta: "Will read both files first, then patch and verify contracts in scratchpad.",
    },
    "reasoning_delta_1b",
  );

  // Inject occasional stream error + recovery
  if (rng.chance(0.35)) {
    faults.push("stream_error_retryable");
    pushEvent(
      140,
      {
        type: "thinking_stream_error",
        step: 1,
        stream_id: streamId1,
        message: "transient 529 overloaded (retrying)",
        retryable: true,
      },
      "fault:stream_error",
    );
  }

  pushEvent(
    180,
    {
      type: "thinking_delta",
      step: 1,
      stream_id: streamId1,
      seq: 0,
      text_delta: `<thinking>Inspecting ${targetFile} before editing.</thinking>Reading \`${targetFile}\` and \`${peerFile}\` first.`,
    },
    "thinking_delta_1",
  );
  pushEvent(120, { type: "thinking_stream_end", step: 1, stream_id: streamId1, status: "completed" }, "stream_end_1");

  // 3. Multi-file ReadFile batch (tests ReadFile grouping + out-of-order / duplicate result faults)
  const moduleName = targetFile.replace(/\.ail$/, "");
  const sampleAilangFile = [
    `-- ${targetFile} — bounded slice & recovery policy (seed ${seed})`,
    "{- Verified under Z3: every public function carries explicit",
    "   requires/ensures contracts over non-negative bounds. -}",
    `module ${moduleName}`,
    "",
    "import std/list (length, take)",
    "import std/option (Option, Some, None)",
    "import std/result (Result, Ok, Err)",
    "",
    "export type SliceOutcome =",
    "  | SliceExact(items: [string], count: int)",
    "  | SliceClamped(items: [string], requested: int, available: int)",
    "  | SliceEmpty(reason: string)",
    "",
    "export pure func clamp_limit(requested: int, available: int) -> int",
    "  requires { requested >= 0 && available >= 0 }",
    "  ensures  { result >= 0 && result <= available && result <= requested }",
    "{",
    "  if requested > available then available else requested",
    "}",
    "",
    "export pure func slice_tokens(xs: [string], n: int) -> SliceOutcome",
    "  requires { n >= 0 }",
    "{",
    "  let avail = length(xs);",
    "  if avail == 0 then SliceEmpty(\"empty token stream\\n\")",
    "  else if n > avail then SliceClamped(take(avail, xs), n, avail)",
    "  else SliceExact(take(n, xs), n)",
    "}",
    "",
    "export func audit_slice(path: string, limit: int) -> Result[int, string] ! {IO, FS}",
    "{",
    "  let max_bytes = 0x10000;",
    "  let ok = limit >= 0 && limit <= max_bytes;",
    "  match ok {",
    "    true  => Ok(clamp_limit(limit, 256)),",
    "    false => Err(\"limit out of range: \\\"\" ++ path ++ \"\\\"\")",
    "  }",
    "}",
    "",
    "pure func test_clamp_bounds() -> bool",
    "  tests [((), true)]",
    "{",
    "  clamp_limit(0, 10) == 0 && clamp_limit(42, 12) == 12",
    "}",
  ].join("\n");

  const readCalls: DelegatedCall[] = [
    { id: "r1", tool: "ReadFile", path: targetFile, start: 1, end: 45 },
    { id: "r2", tool: "ReadFile", path: peerFile, start: 1, end: 20 },
  ];
  pushEvent(150, { type: "native_tool_calls", request_id: "req.1", tool_calls: readCalls }, "readfile_batch");

  const readResults = [
    { tool_call_id: "r1", exit_code: 0, stdout: sampleAilangFile },
    {
      tool_call_id: "r2",
      exit_code: 0,
      stdout: [
        `-- ${peerFile}`,
        `module ${peerFile.replace(/\.ail$/, "")}`,
        "export pure func default_budget() -> int",
        "  ensures { result > 0 && result <= 1200 }",
        "{ 1200 }",
      ].join("\n"),
    },
  ];
  const deliveredReads = rng.chance(0.5) ? (faults.push("out_of_order_tool_results"), rng.shuffle(readResults)) : readResults;
  if (rng.chance(0.4)) {
    faults.push("duplicate_tool_result");
    deliveredReads.push(deliveredReads[0]!);
  }
  pushEvent(220, { type: "native_tool_results", request_id: "req.1", results: deliveredReads }, "readfile_results");

  // 4. EditFile with unified diff (+2 -1)
  pushEvent(
    200,
    {
      type: "native_tool_calls",
      request_id: "req.2",
      tool_calls: [{ id: "e1", tool: "EditFile", path: targetFile, edits: [{ old: "take(n - 1, xs)", new: "take(limit, xs)" }] }],
    },
    "editfile_call",
  );
  pushEvent(
    260,
    {
      type: "native_tool_results",
      request_id: "req.2",
      results: [
        {
          tool_call_id: "e1",
          exit_code: 0,
          stdout: [
            `--- a/${targetFile}`,
            `+++ b/${targetFile}`,
            "@@ -18,12 +18,15 @@",
            " -- Clamp requested slice length before calling take()",
            " export pure func slice_tokens(xs: [string], n: int) -> SliceOutcome",
            "   requires { n >= 0 }",
            " {",
            "   let avail = length(xs);",
            "-  if avail == 0 then SliceEmpty(\"empty\")",
            "-  else SliceExact(take(n - 1, xs), n)",
            "+  let limit = clamp_limit(n, avail);",
            "+  match avail == 0 {",
            "+    true  => SliceEmpty(\"empty token stream\\n\"),",
            "+    false => if n > avail then SliceClamped(take(limit, xs), n, avail)",
            "+             else SliceExact(take(limit, xs), limit)",
            "+  }",
            " }",
          ].join("\n"),
        },
      ],
    },
    "editfile_diff_result",
  );

  // 5. Scratchpad verification cell (Z3 verified or fault-injected Z3 timeout) + seeded PNG chart
  const z3Timeout = rng.chance(0.3);
  if (z3Timeout) faults.push("scratchpad_z3_timeout");
  pushEvent(
    220,
    {
      type: "scratchpad_result",
      request_id: "req.3",
      tool_call_id: "sp1",
      step: 2,
      cells_json: JSON.stringify([
        {
          index: 0,
          language: "ail",
          title: `Verify ${targetFile} contract (seed ${seed})`,
          code: [
            "-- Scratchpad Z3 contract verification cell",
            "export pure func clamp_limit(requested: int, available: int) -> int",
            "  requires { requested >= 0 && available >= 0 }",
            "  ensures  { result >= 0 && result <= available && result <= requested }",
            "{",
            "  if requested > available then available else requested",
            "}",
          ].join("\n"),
          durationMs: rng.int(28, 140),
          exit_code: z3Timeout ? 1 : 0,
          stdout: z3Timeout ? "Z3 solver hit 500ms timeout on recursive lemma" : "All 12 boundary checks verified.",
          stderr: z3Timeout ? "verify: timeout" : "",
          metadata: {
            ailang: {
              check: "passed",
              verify: z3Timeout ? "timeout" : "verified",
              verifyAvailable: true,
              committed: !z3Timeout,
              ran: !z3Timeout,
              functions: [{ function: "slice_tokens", status: z3Timeout ? "timeout" : "verified" }],
            },
          },
          displays: [{ type: "image", mime: "image/png", data: generateSeededChartPng(seed) }],
        },
      ]),
    },
    "scratchpad_result",
  );

  // 6. Compose subagent with retry + claimcheck verdict (drives omp.tray + Work Tape)
  const composeId = `DstAudit-${seed % 100}`;
  const composeRetry = rng.chance(0.5);
  const verdict = rng.pick(["confirmed", "confirmed", "surprising_restriction", "disputed"] as const);
  if (composeRetry) faults.push("compose_check_failed_retry");
  if (verdict !== "confirmed") faults.push(`compose_claimcheck_${verdict}`);

  pushEvent(
    200,
    {
      type: "compose_start",
      step: 3,
      compose_id: composeId,
      intent: `Verify DST invariants for ${targetFile} (seed ${seed})`,
      claimcheck_enabled: true,
      model: "openai/gpt-5",
      max_attempts: 3,
    },
    "compose_start",
  );

  if (composeRetry) {
    pushEvent(160, { type: "compose_snippet", step: 3, compose_id: composeId, attempt: 1, code: "export func bad() -> int = \"oops\"" }, "compose_snippet_1");
    pushEvent(150, { type: "compose_check", step: 3, compose_id: composeId, attempt: 1, passed: false, errors: "TC_UNIFY: expected int, got string" }, "compose_check_1_fail");
    pushEvent(140, { type: "compose_retry", step: 3, compose_id: composeId, attempt: 2, reason: "typecheck error" }, "compose_retry_2");
  }

  const finalAttempt = composeRetry ? 2 : 1;
  pushEvent(
    180,
    { type: "compose_snippet", step: 3, compose_id: composeId, attempt: finalAttempt, code: "export pure func invariant_ok(n: int) -> bool = n >= 0" },
    "compose_snippet_ok",
  );
  pushEvent(150, { type: "compose_check", step: 3, compose_id: composeId, attempt: finalAttempt, passed: true }, "compose_check_ok");
  pushEvent(
    180,
    {
      type: "compose_claimcheck_compare_result",
      step: 3,
      compose_id: composeId,
      attempt: finalAttempt,
      verdict,
      confidence: verdict === "confirmed" ? "high" : "low",
      reason: verdict === "confirmed" ? "Invariant predicate matches specification." : `Claimcheck flagged ${verdict}.`,
    },
    "compose_claimcheck",
  );
  steps.push({ delayMs: 120, kind: "tray_action", act: "tray.peek", value: `compose:${composeId}`, label: "tray_peek_compose" });
  steps.push({ delayMs: 120, kind: "tray_action", act: "tray.peek", value: "", label: "tray_unpeek" });

  // 7. Parked Herdr delegate + optional suspended_child fault + wake
  const parkReqId = `s.r0.4.p${seed % 9}`;
  const delegateOutcome = rng.pick(["settled", "settled", "lost", "operator_input"] as const);
  const useSuspendedChild = rng.chance(0.45);
  if (useSuspendedChild) faults.push("park_exits_suspended_child");
  if (delegateOutcome === "lost") faults.push("delegate_lost");

  const waits: WaitDescriptor[] = [
    {
      id: "d1",
      delegate_kind: "claude",
      locator: { pane: `%${10 + (seed % 20)}` },
      answer_path: `.motoko/herdr-delegates/seed-${seed}.md`,
      run_key: `corpus-${seed}`,
    },
    { id: "op1" },
  ];

  pushEvent(180, { type: "wake_request", request_id: parkReqId, step: 4, attempt: 1, waits }, "wake_request_park");
  if (useSuspendedChild) {
    steps.push({ delayMs: 160, kind: "suspended_child", requestId: parkReqId, waits, label: "fault:suspended_child" });
  }
  steps.push({ delayMs: 100, kind: "draft_edit_race", label: "composer_native_edit_race" });

  // Toggle Work Tape briefly to verify omp.tape lane/span validity
  if (rng.chance(0.5)) {
    steps.push({ delayMs: 100, kind: "tray_action", act: "fleet.tape", value: "on", label: "open_work_tape" });
    steps.push({ delayMs: 120, kind: "tray_action", act: "fleet.tape", value: "off", label: "close_work_tape" });
  }

  if (useSuspendedChild) {
    steps.push({ delayMs: 150, kind: "resuming", label: "resuming_from_wake" });
    pushEvent(
      140,
      {
        type: "session_resumed",
        resume_count: 1,
        from_id: "0001",
        from_ordinal: 1,
        profile_from: "dogfood",
        profile_to: "dogfood",
        prompt_digest_from: "sha256:a",
        prompt_digest_to: "sha256:a",
        forced: false,
      },
      "session_resumed",
    );
  }

  pushEvent(
    200,
    {
      type: "wake_received",
      request_id: parkReqId,
      wait_id: delegateOutcome === "operator_input" ? "op1" : "d1",
      outcome: delegateOutcome,
      detail: delegateOutcome === "lost" ? "delegate pane exited before publishing answer" : "all corpus invariants checked",
    },
    `wake_${delegateOutcome}`,
  );

  // Settle compose subagent
  pushEvent(
    180,
    {
      type: "compose_result",
      step: 4,
      compose_id: composeId,
      attempts: finalAttempt,
      summary: verdict === "confirmed" ? "All 16 replay seeds passed with 0 invariant violations." : `Flagged ${verdict}; fallback check applied.`,
      stdout: "ok",
      stderr: "",
      exit_code: verdict === "disputed" ? 1 : 0,
      truncated: false,
      telemetry_json: JSON.stringify({ sf5: { invocations: 1, verdicts: { [verdict]: 1 } } }),
    },
    "compose_result",
  );

  // 8. Final turn outcome: either done, run_suspended -> follow-up -> done, or error
  const endMode = rng.pick(["done", "done", "run_suspended", "error"] as const);
  if (endMode === "run_suspended") {
    faults.push("step_budget_run_suspended");
    pushEvent(
      180,
      { type: "run_suspended", session_id: `dst-${seed}`, run_id: "r1", reason: "step_budget", step: 50 },
      "fault:run_suspended",
    );
    steps.push({ delayMs: 160, kind: "submit", text: "continue", label: "operator_continue_after_suspend" });
    pushEvent(
      200,
      { type: "done", step: 51, output: `Completed task for \`${targetFile}\` after continuing from step budget (seed ${seed}).` },
      "done_after_continue",
    );
  } else if (endMode === "error") {
    faults.push("terminal_provider_error");
    pushEvent(180, { type: "error", message: `Provider 503 after retries (seed ${seed})` }, "fault:terminal_error");
  } else {
    pushEvent(
      200,
      {
        type: "context_usage",
        step: 5,
        tokens_est: rng.int(60_000, 185_000),
        limit: 200_000,
      },
      "context_usage_final",
    );
    pushEvent(
      200,
      {
        type: "done",
        step: 5,
        output: `Patched \`${targetFile}\`, verified contracts in scratchpad, and completed \`${composeId}\` (seed ${seed}).`,
      },
      "done",
    );
  }

  // Interactive key toggles at the end
  steps.push({ delayMs: 100, kind: "key", key: "ctrl+t", label: "key_ctrl_t" });
  steps.push({ delayMs: 100, kind: "key", key: "ctrl+o", label: "key_ctrl_o" });

  return { seed, faultsInjected: faults, steps };
}
