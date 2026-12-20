#!/usr/bin/env bun
// src/tui/scripts/install-tern-syntax.ts
//
// Install or update Motoko's AILANG Sublime Syntax grammar into Tern's
// `<config>/syntaxes/ailang.sublime-syntax`.
//
// Usage:
//   bun run tern:install-syntax
//   bun scripts/install-tern-syntax.ts

import { ensureTernAilangSyntaxInstalled } from "../src/ui/tern-syntax.js";

const res = ensureTernAilangSyntaxInstalled();
if (res.status === "error") {
  console.error(`Failed to install AILANG syntax for Tern (${res.path ?? "unknown"}): ${res.error}`);
  process.exit(1);
}
if (res.status === "skipped") {
  console.log("Skipped installing AILANG syntax for Tern (no config directory or MOTOKO_TERN_INSTALL_SYNTAX=0).");
  process.exit(0);
}
if (res.status === "up_to_date") {
  console.log(`AILANG syntax for Tern is already up to date: ${res.path}`);
  process.exit(0);
}
console.log(`${res.status === "installed" ? "Installed" : "Updated"} AILANG syntax for Tern: ${res.path}`);
console.log("Run `tern restart` once so Tern loads the AILANG grammar (running tabs & panes stay alive).");
