#!/usr/bin/env bun
// src/tui/scripts/test-tern-e2e.ts
//
// Tier 4 headless Tern end-to-end smoke test.
// Starts a real offscreen Tern instance (`tern shot`) with our AILANG sublime-syntax
// installed in an isolated TERN_CONFIG_DIR, runs `scripts/tern-ui-demo.ts`, and
// verifies the rendered DOM layout JSON contains every Motoko native surface
// component with zero TSP fallback rows.

import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

const tuiDir = path.resolve(import.meta.dirname, "..");
const repoRoot = path.resolve(tuiDir, "../..");
const syntaxSrc = path.join(repoRoot, "tools/tern/syntaxes/ailang.sublime-syntax");
const outDirArg = process.argv[2];

const whichTern = spawnSync("which", ["tern"], { encoding: "utf8" });
if (whichTern.status !== 0) {
  console.error("tern CLI not found on PATH; cannot run Tier 4 headless Tern E2E.");
  process.exit(1);
}

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "motoko-tern-e2e-"));
const configDir = path.join(tmpDir, "config");
const syntaxesDir = path.join(configDir, "syntaxes");
const shotDir = outDirArg ? path.resolve(outDirArg) : path.join(tmpDir, "shots");
fs.mkdirSync(syntaxesDir, { recursive: true });
fs.mkdirSync(shotDir, { recursive: true });
fs.copyFileSync(syntaxSrc, path.join(syntaxesDir, "ailang.sublime-syntax"));

const scenarioPath = path.join(tmpDir, "motoko-e2e.txt");
const scenario = [
  "size 1100 1050 2",
  "ready",
  `run "cd '${tuiDir}' && bun scripts/tern-ui-demo.ts"`,
  "wait 1800",
  "shot motoko-e2e",
  "key Control+c",
  "finished",
  "",
].join("\n");
fs.writeFileSync(scenarioPath, scenario, "utf8");

try {
  const res = spawnSync(
    "tern",
    ["shot", scenarioPath, "--out", shotDir, "--theme", "dark", "--flat"],
    {
      encoding: "utf8",
      env: { ...process.env, TERN_CONFIG_DIR: configDir },
      timeout: 30_000,
    },
  );
  if (res.status !== 0) {
    console.error("tern shot failed:", res.stdout, res.stderr);
    process.exit(res.status ?? 1);
  }

  const layoutPath = path.join(shotDir, "motoko-e2e-dark.layout.json");
  const pngPath = path.join(shotDir, "motoko-e2e-dark.png");
  if (!fs.existsSync(layoutPath) || !fs.existsSync(pngPath)) {
    console.error("Expected shot outputs missing:", { layoutPath, pngPath });
    process.exit(1);
  }

  const layoutRaw = fs.readFileSync(layoutPath, "utf8");
  const checks: Array<[string, boolean]> = [
    ["pane recognized as native agent (.tn-pane...agent)", /\.tn-pane[^"]*\.agent/.test(layoutRaw)],
    ["chat reader skin active (.sf-chat-reader)", layoutRaw.includes("sf-chat-reader")],
    ["main & dock regions mounted (.sf-main, .sf-dock)", layoutRaw.includes("sf-main") && layoutRaw.includes("sf-dock")],
    ["tool card (.sf-tool)", layoutRaw.includes("sf-tool")],
    ["diff view (.sf-diff)", layoutRaw.includes("sf-diff")],
    ["code block (.sf-code)", layoutRaw.includes("sf-code")],
    ["compose agent card (.sf-agent)", layoutRaw.includes("sf-agent")],
    ["scratchpad blob image (.sf-image)", layoutRaw.includes("sf-image")],
    ["floating tray & cards (.sf-tray, .sf-tray-card)", layoutRaw.includes("sf-tray") && layoutRaw.includes("sf-tray-card")],
    ["Work Tape button (.sf-tray-tape)", layoutRaw.includes("sf-tray-tape")],
    ["working row spinner & shimmer (.sf-spindle, .sf-shimmer)", layoutRaw.includes("sf-spindle") && layoutRaw.includes("sf-shimmer")],
    ["docked composer (.sf-editor)", layoutRaw.includes("sf-editor")],
    ["no fallback rows marker (.sf-rows-mark)", !layoutRaw.includes("sf-rows-mark")],
  ];

  let failed = 0;
  for (const [label, ok] of checks) {
    console.log(`${ok ? "✓" : "✗"} ${label}`);
    if (!ok) failed++;
  }

  console.log(`PNG rendered: ${pngPath} (${fs.statSync(pngPath).size} bytes)`);
  if (failed > 0) process.exit(1);
} finally {
  if (!outDirArg) {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  } else {
    fs.rmSync(configDir, { recursive: true, force: true });
    fs.rmSync(scenarioPath, { force: true });
  }
}
