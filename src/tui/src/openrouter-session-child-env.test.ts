import { describe, it, expect, beforeEach, afterEach } from "@jest/globals";
import * as fs from "fs";
import * as path from "path";
import * as os from "os";
import { buildChildEnv } from "./runtime-process.js";

// AILANG's OpenRouter client sends OPENROUTER_SESSION_ID as x-session-id, so one
// motoko session stays on one upstream host and keeps its prompt cache.
// buildChildEnv is an allowlist, so the id reaches the runtime only if it is
// forwarded explicitly.

let workdir: string;
let saved: string | undefined;

beforeEach(() => {
  workdir = fs.mkdtempSync(path.join(os.tmpdir(), "openrouter-session-child-env-"));
  saved = process.env.OPENROUTER_SESSION_ID;
});

afterEach(() => {
  if (saved === undefined) delete process.env.OPENROUTER_SESSION_ID;
  else process.env.OPENROUTER_SESSION_ID = saved;
  fs.rmSync(workdir, { recursive: true, force: true });
});

describe("buildChildEnv carries an OpenRouter session id", () => {
  it("defaults to the motoko session identity", () => {
    delete process.env.OPENROUTER_SESSION_ID;
    const env = buildChildEnv(workdir, "default", "", "");
    expect(env.OPENROUTER_SESSION_ID).toBe(env.MOTOKO_SESSION_ID);
    expect((env.OPENROUTER_SESSION_ID ?? "").length).toBeGreaterThan(0);
  });

  it("keeps an id the parent already set", () => {
    process.env.OPENROUTER_SESSION_ID = "harness-chosen-session";
    const env = buildChildEnv(workdir, "default", "", "");
    expect(env.OPENROUTER_SESSION_ID).toBe("harness-chosen-session");
  });
});
