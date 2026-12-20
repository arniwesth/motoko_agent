import { describe, expect, it } from "bun:test";
import { MotokoUIStore } from "./store.js";
import type { RunState } from "../ui.js";
import type { SuspendedChild } from "../runtime-process.js";

function makeStore(startMs = 1_700_000_000_000) {
  let now = startMs;
  const states: RunState[] = [];
  const store = new MotokoUIStore(
    {
      version: "0.2.0",
      model: "anthropic/claude-sonnet-4-6",
      profile: "default",
      ailangVersion: "2026-12-19T12:08:46Z",
      extensions: ["scratchpad", "compose"],
    },
    {
      clock: () => now,
      branch: "feat/tern-native-ui",
      onRunState: (s) => states.push(s),
      registerImage: (_data, mime = "image/png") => ({
        blob: "a".repeat(64),
        mime,
        width: 640,
        height: 480,
      }),
    },
  );
  return {
    store,
    states,
    advance: (ms: number) => {
      now += ms;
    },
  };
}

describe("MotokoUIStore deterministic event replay (Tier 1)", () => {
  it("streams reasoning_delta + <thinking> + markdown reply and settles cleanly on done", () => {
    const { store, states, advance } = makeStore();
    store.setAwaitingTask(true);
    let submittedTask = "";
    store.onInitialTask = (t) => {
      submittedTask = t;
    };

    store.submitText("Fix parser bug");
    expect(submittedTask).toBe("Fix parser bug");
    expect(store.runState()).toBe("thinking");
    expect(store.entries().length).toBe(1);
    expect(store.entries()[0]?.kind).toBe("prompt");

    // session_start carrying ailangBuilt="unknown" must not overwrite a known build string
    store.handleEvent({ type: "session_start", task: "Fix parser bug", model: "claude", ailangBuilt: "unknown" });
    expect(store.ailangVersion()).toBe("2026-12-19T12:08:46Z");

    store.handleEvent({ type: "thinking_stream_start", step: 1, stream_id: "s1", model: "claude" });
    store.handleEvent({ type: "reasoning_delta", step: 1, stream_id: "s1", seq: 0, text_delta: "Checking parse.ail" });
    advance(1200);
    store.handleEvent({ type: "thinking_delta", step: 1, stream_id: "s1", seq: 0, text_delta: "<thinking>Check edge case</thinking>Fixed `parse.ail`." });
    store.handleEvent({ type: "thinking_stream_end", step: 1, stream_id: "s1", status: "completed" });
    store.handleEvent({ type: "done", step: 1, output: "Fixed `parse.ail`." });

    const reply = store.entries().find((e) => e.kind === "reply");
    expect(reply).toBeDefined();
    if (reply && reply.kind === "reply") {
      expect(reply.text()).toBe("Fixed `parse.ail`.");
      expect(reply.streaming()).toBe(false);
      expect(reply.settled()).toBe(true);
      expect(reply.thoughts().map((t) => [t.kind, t.text(), t.live()])).toEqual([
        ["reason", "Checking parse.ail", false],
        ["think", "Check edge case", false],
      ]);
      expect(reply.thoughts()[0]!.tookMs()).toBe(1200);
    }

    expect(store.runState()).toBe("done");
    expect(store.taskDone()).toBe(true);
    expect(states).toEqual(["thinking", "done"]);
  });

  it("reconciles planned tools into native_tool_calls and parses EditFile unified diffs", () => {
    const { store, advance } = makeStore();
    store.handleEvent({ type: "thinking_stream_start", step: 2, stream_id: "s2", model: "claude" });
    store.handleEvent({
      type: "thinking_delta",
      step: 2,
      stream_id: "s2",
      seq: 0,
      text_delta: '```json\n{"tool_calls":[{"id":"e1","tool":"EditFile","path":"src/cli.py","edits":[{"old":"a","new":"b"}]}]}\n```',
    });
    store.handleEvent({ type: "thinking_stream_end", step: 2, stream_id: "s2", status: "completed" });

    const toolEntries = store.entries().filter((e) => e.kind === "tool");
    expect(toolEntries).toHaveLength(1);
    const editTool = toolEntries[0]!.kind === "tool" ? toolEntries[0]!.tool : null;
    expect(editTool?.status()).toBe("pending");
    expect(editTool?.tspName).toBe("edit");
    expect(editTool?.target()).toBe("src/cli.py");

    store.handleEvent({
      type: "native_tool_calls",
      request_id: "req.2.1",
      tool_calls: [{ id: "e1", tool: "EditFile", path: "src/cli.py", edits: [{ old: "a", new: "b" }] }],
    });
    expect(editTool?.status()).toBe("running");

    advance(450);
    store.handleEvent({
      type: "native_tool_results",
      request_id: "req.2.1",
      results: [
        {
          tool_call_id: "e1",
          exit_code: 0,
          stdout: "--- a/src/cli.py\n+++ b/src/cli.py\n@@ -1,2 +1,2 @@\n-old\n+new\n+extra\n",
        },
      ],
    });

    expect(editTool?.status()).toBe("done");
    expect(editTool?.tookMs()).toBe(450);
    expect(editTool?.diff()?.additions).toBe(2);
    expect(editTool?.diff()?.deletions).toBe(1);
    expect(editTool?.meta()).toEqual(["+2 −1"]);
    // Still only 1 tool entry (reconciled in place, not duplicated)
    expect(store.entries().filter((e) => e.kind === "tool")).toHaveLength(1);
  });

  it("groups multiple ReadFile calls into one parent tool card with nested children", () => {
    const { store } = makeStore();
    store.handleEvent({
      type: "native_tool_calls",
      request_id: "req.3",
      tool_calls: [
        { id: "r1", tool: "ReadFile", path: "a.ail", start: 1, end: 20 },
        { id: "r2", tool: "ReadFile", path: "b.ail", start: 1, end: 30 },
      ],
    });

    const tools = store.entries().filter((e) => e.kind === "tool");
    expect(tools).toHaveLength(1);
    const parent = tools[0]!.kind === "tool" ? tools[0]!.tool : null;
    expect(parent?.title).toBe("Read");
    expect(parent?.target()).toBe("2 files");
    expect(parent?.children()).toHaveLength(2);

    store.handleEvent({
      type: "native_tool_results",
      request_id: "req.3",
      results: [
        { tool_call_id: "r1", exit_code: 0, stdout: "module a" },
        { tool_call_id: "r2", exit_code: 0, stdout: "module b" },
      ],
    });
    expect(parent?.status()).toBe("done");
    expect(parent?.meta()).toEqual(["2/2"]);
  });

  it("registers blob images on scratchpad_result and replaces generic scratchpad tool row", () => {
    const { store } = makeStore();
    store.handleEvent({
      type: "native_tool_calls",
      request_id: "req.4",
      tool_calls: [{ id: "sp1", tool: "scratchpad", arguments: { cells: [{ language: "py", code: "plot()" }] } }],
    });
    expect(store.entries().filter((e) => e.kind === "tool")).toHaveLength(1);

    store.handleEvent({
      type: "scratchpad_result",
      request_id: "req.4",
      tool_call_id: "sp1",
      step: 4,
      cells_json: JSON.stringify([
        {
          index: 0,
          language: "py",
          title: "plot curve",
          code: "plot()",
          durationMs: 42,
          exit_code: 0,
          stdout: "plotted",
          stderr: "",
          displays: [{ type: "image", mime: "image/png", data: "iVBORw0KGgo=" }],
        },
      ]),
    });

    expect(store.entries().filter((e) => e.kind === "tool")).toHaveLength(0);
    const sp = store.entries().find((e) => e.kind === "scratchpad");
    expect(sp).toBeDefined();
    if (sp && sp.kind === "scratchpad") {
      expect(sp.expanded()).toBe(true);
      expect(sp.cells()[0]!.images[0]!.blob?.blob).toBe("a".repeat(64));
    }
  });

  it("populates omp.tray and Work Tape spans for Compose subagents and parked Herdr delegates", () => {
    const { store, advance } = makeStore();
    store.handleEvent({
      type: "compose_start",
      step: 5,
      compose_id: "cmp-1",
      intent: "Analyze benchmark regressions",
      claimcheck_enabled: true,
      model: "openai/gpt-5",
      max_attempts: 3,
    });
    expect(store.trayItems()).toHaveLength(1);
    expect(store.trayQuiet()).toBe(false);
    expect(store.trayItems()[0]!.ref).toBe("compose:cmp-1");
    expect(store.trayItems()[0]!.status).toBe("running");

    advance(1500);
    store.handleEvent({
      type: "compose_snippet",
      step: 5,
      compose_id: "cmp-1",
      attempt: 1,
      code: "export func main() -> int = 42",
    });
    store.handleEvent({
      type: "compose_check",
      step: 5,
      compose_id: "cmp-1",
      attempt: 1,
      passed: true,
    });
    store.handleEvent({
      type: "compose_claimcheck_compare_result",
      step: 5,
      compose_id: "cmp-1",
      attempt: 1,
      verdict: "confirmed",
      confidence: "high",
      reason: "Matches intent",
    });
    advance(1000);
    store.handleEvent({
      type: "compose_result",
      step: 5,
      compose_id: "cmp-1",
      attempts: 1,
      summary: "Found 2 regressions",
      stdout: "42",
      stderr: "",
      exit_code: 0,
      truncated: false,
      telemetry_json: JSON.stringify({ sf5: { invocations: 1, verdicts: { confirmed: 1 } } }),
    });

    expect(store.trayQuiet()).toBe(true);
    expect(store.trayItems()[0]!.status).toBe("done");
    expect(store.trayItems()[0]!.spans.length).toBeGreaterThanOrEqual(3);
    expect(store.entries().some((e) => e.kind === "receipt" && e.ref === "compose:cmp-1")).toBe(true);

    // Park on a Herdr delegate + operator wait
    store.handleEvent({
      type: "wake_request",
      request_id: "s.r0.6.p1",
      step: 6,
      attempt: 1,
      waits: [
        {
          id: "d1",
          delegate_kind: "claude",
          locator: { pane: "%12" },
          answer_path: ".motoko/answer.md",
          run_key: "run-12",
        },
        { id: "op1" },
      ],
    });
    expect(store.runState()).toBe("parked");
    expect(store.trayQuiet()).toBe(false);
    expect(store.trayItems().some((i) => i.ref === "wait:s.r0.6.p1:d1" && i.status === "running")).toBe(true);

    // Wake received from delegate
    advance(3000);
    store.handleEvent({
      type: "wake_received",
      request_id: "s.r0.6.p1",
      wait_id: "d1",
      outcome: "settled",
      detail: "answer written",
    });
    expect(store.runState()).toBe("thinking");
    expect(store.trayQuiet()).toBe(true);
    expect(store.entries().some((e) => e.kind === "receipt" && e.ref === "wait:s.r0.6.p1:d1")).toBe(true);
  });

  it("handles run_suspended, suspended_child wake delivery, draft undo, and Esc priority", () => {
    const { store } = makeStore();
    let delivered: unknown = null;
    const fakeSuspended: SuspendedChild = {
      request: {
        type: "wake_request",
        request_id: "s.r0.9.p1",
        step: 9,
        attempt: 1,
        waits: [{ id: "op1" }],
      },
      deliver: (reply) => {
        delivered = reply;
        return true;
      },
      close: () => {},
      onReply: () => {},
    } as unknown as SuspendedChild;

    store.showSuspendedChild(fakeSuspended);
    expect(store.runState()).toBe("suspended_child");

    // Draft edit + undo
    store.applyDraftEdit(0, 0, "hello world", 11, 0);
    expect(store.draftText()).toBe("hello world");
    store.applyDraftEdit(6, 11, "motoko", 12, 11);
    expect(store.draftText()).toBe("hello motoko");
    store.undoDraft();
    expect(store.draftText()).toBe("hello world");

    // Stale edit (mismatched len) is ignored
    store.applyDraftEdit(0, 5, "stale", 5, 999);
    expect(store.draftText()).toBe("hello world");

    // Plain submission routes to suspendedChild.deliver as operator_input
    store.submitText("continue with plan B");
    expect(delivered).toEqual({
      request_id: "s.r0.9.p1",
      wait_id: "",
      outcome: "operator_input",
      detail: "continue with plan B",
    });

    // Esc closes picker before interrupting
    let interrupted = false;
    store.onInterrupt = () => {
      interrupted = true;
    };
    store.openModelPicker(["openai/gpt-5", "anthropic/claude-sonnet-4-6"]);
    expect(store.handleEscape()).toBe(true);
    expect(store.picker()).toBeNull();
    expect(interrupted).toBe(false);

    // Second Esc interrupts suspendedChild
    expect(store.handleEscape()).toBe(true);
    expect(interrupted).toBe(true);

    // run_suspended opens follow-up input
    store.suspendedChild = undefined;
    store.handleEvent({ type: "run_suspended", session_id: "s", run_id: "r1", reason: "step_budget", step: 50 });
    expect(store.runState()).toBe("suspended");
    expect(store.taskDone()).toBe(true);
  });

  it("extracts ReadFile content and EditFile diff from real AILANG v1.1.0 native_tool_results payloads", () => {
    const { store } = makeStore();
    store.handleEvent({
      type: "native_tool_calls",
      request_id: "step-0",
      tool_calls: [
        { id: "r1", tool: "ReadFile", arguments: { path: "src/core/tool_fault.ail", start: 1, end: 10 } },
        { id: "e1", tool: "EditFile", arguments: { path: "src/core/tool_fault.ail", edits: [{ old: "a", new: "b" }] } },
      ],
    });
    store.handleEvent({
      type: "native_tool_results",
      request_id: "step-0",
      results: [
        {
          tool_call_id: "r1",
          exit_code: 0,
          stdout: "",
          stderr: "",
          truncated: true,
          payload: {
            tool: "ReadFile",
            path: "src/core/tool_fault.ail",
            content: "module src/core/tool_fault\nexport pure func fault_key() -> string = \"fault\"",
            truncated: true,
          },
        },
        {
          tool_call_id: "e1",
          exit_code: 0,
          stdout: "",
          stderr: "",
          payload: {
            tool: "EditFile",
            path: "src/core/tool_fault.ail",
            diff: "--- a/src/core/tool_fault.ail\n+++ b/src/core/tool_fault.ail\n@@ -1,2 +1,2 @@\n-let x = 1\n+let x = 2\n",
          },
        },
      ],
    });

    const tools = store.entries().filter((e) => e.kind === "tool").map((e) => e.tool);
    const readTool = tools.find((t) => t.tspName === "read");
    const editTool = tools.find((t) => t.tspName === "edit");

    expect(readTool?.codeLang).toBe("ailang");
    expect(readTool?.stdout()).toContain("module src/core/tool_fault");
    expect(readTool?.truncated()).toBe(true);

    expect(editTool?.codeLang).toBe("ailang");
    expect(editTool?.diff()?.additions).toBe(1);
    expect(editTool?.diff()?.deletions).toBe(1);
    expect(editTool?.meta()).toEqual(["+1 −1"]);
  });
});
