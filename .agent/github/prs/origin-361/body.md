---
repo: arniwesth/motoko_agent
pr: 361
branch: fix/install-ailang
ticket: null
title: "fix(install): unblock ailang install on host and harden macOS/lookup flow"
---

## Summary

Fixes `make install` (`scripts/install-prerequisites.sh`) aborting before reaching `install_bun_deps` and `install_ailang` on developer hosts (macOS/Linux with existing coding agents such as `claude`, `codex`, or `omp`), and hardens macOS `PATH` persistence and `AILANG_BIN` resolution.

Root cause: `install_context_mode` ran an unpinned `npm install -g context-mode`, pulling v2.2.16 whose `context-mode doctor` audits unrelated host coding agents and exits 1 whenever any detected agent is not configured (while silently passing in clean Docker builds that have no agents installed yet), and whose v2 MCP server also broke Node 22 (`>=24.15.0`) and `scripts/context-mode-mcp-call.mjs` (requiring `--agent`).

## Changes

- `scripts/install-prerequisites.sh`:
  - Pin `CONTEXT_MODE_VERSION="1.0.169"` (latest 1.x, compatible with Debian's Node 22.x and Motoko's bare stdio MCP bridge), detect and replace incompatible 2.x installs, and verify via `scripts/context-mode-mcp-call.mjs --tool ctx_doctor` instead of `context-mode doctor` (surfacing probe stderr on failure rather than swallowing it).
  - Add `persist_path_export()` so `.local/bin`, `.elan/bin`, and `.cargo/bin` are persisted to `~/.zprofile` and `~/.zshrc` on macOS/zsh in addition to `~/.bashrc` and `~/.profile`.
  - Call `ensure_user_local_bin_on_path` at the top of `install_ailang` before `ailang_version_ok`, and build `ailang` via `go build -o <tmp>` + atomic `mv` into `~/.local/bin/ailang` (keeping `~/.local/share/ailang` clean and avoiding `ETXTBSY`).
  - Run `install_ailang` and `install_bun_deps` before auxiliary tools (`duckdb`, `gh`, `chdb`, `context-mode`) so a third-party package cannot block core runtime setup.
  - Add `ripgrep` to both `install_brew_packages` (macOS) and `install_apt_packages` (Debian), and warn in `install_chdb` when `import chdb` fails under unsupported Python versions (e.g., Python 3.15) instead of reporting success.
- `Makefile`: mark `install` as `.PHONY` and strip trailing whitespace.
- `scripts/run-agent.sh`: guard the `ailang/bin/ailang` fallback with `-z "${AILANG_BIN:-}"` so explicit caller overrides are respected.
- `src/tui/src/index.ts`: honor `AILANG_BIN` for both `src/core/version.ail` (`print_version`) and `--version` probes via `execFileSync`.

4 files changed.

## Governing docs

- None — infrastructure/installer bug fix; references `.agent/issues/two-ailang-binaries-the-vendored-one-is-undeclared-and-stale.md` for `AILANG_BIN` / `ailang/bin/ailang` precedence and `.agent/projects/016_github_ops/ADR-001-github-pr-ops-pipeline.md` for PR publication.

## Predicted outcome

- Running `make install` on macOS arm64 (and Linux hosts with `claude`/`codex`/`omp` installed) completes end to end, installs `ailang` `v1.0.0-rc.4` into `~/.local/bin/ailang`, persists `~/.local/bin` for macOS `zsh` login/interactive shells, installs `ripgrep`, and installs a working `context-mode@1.0.169` verified through Motoko's MCP bridge.
- Re-running `make install` is idempotent and skips already-satisfied `ailang` and `context-mode` steps.
- `scripts/run-agent.sh` and `src/tui/src/index.ts` consistently honor explicit `AILANG_BIN` overrides.
- Verified by host `make install` (fresh + idempotent re-run), isolated helper tests, `make check_core`, `make test`, `make dst_l2`, `make tui_context_limit`, and `make verify_profile_dir_agreement`.

## Test evidence

Verified on macOS arm64 (`Darwin 27.2.0`, `zsh`, `go1.27.5`, `bun 1.4.5`, `node v26.15.0`, `python3 3.15.2`) in worktree `../motoko_agent-fix-install-ailang`:

- `bash -n scripts/install-prerequisites.sh scripts/run-agent.sh` — PASS
- Isolated helper tests (temp `HOME`): macOS `persist_path_export` writes `.bashrc`, `.profile`, `.zprofile`, `.zshrc` idempotently; Debian writes `.bashrc`, `.profile` only; `context_mode_installed_version` safe under `set -e` when absent; `context_mode_ok` rejects `2.2.16`; `AILANG_REF` matches `ailang.toml` floor (`v1.0.0-rc.4`) — PASS
- `make install` (first run, 1m13s) — exit 0; installed `ripgrep` 16.0.0, `ailang` `v1.0.0-rc.4` (`~/.local/bin/ailang`), built `src/tui/`, downgraded `context-mode` `2.2.16` -> `1.0.169` and passed MCP `ctx_doctor` probe
- `make install` (second run) — exit 0; idempotently skipped `ailang` and `context-mode`
- `zsh -lc 'which ailang && ailang --version && which rg && which context-mode'` — `/Users/arniwesthhansen/.local/bin/ailang` (`AILANG v1.0.0-rc.4`), `/opt/homebrew/bin/rg`, `/Users/arniwesthhansen/.local/bin/context-mode`; `~/.local/share/ailang/ailang` absent
- `node scripts/context-mode-mcp-call.mjs --context-mode-bin "$(command -v context-mode)" --tool ctx_doctor --args-json '{}' --timeout-ms 10000` — exit 0 (`Version: v1.0.169`, `Server test: PASS`, `FTS5 / SQLite: PASS`)
- `./scripts/run-agent.sh --version` (default and with explicit fake `AILANG_BIN`) — PASS (`ailang_built` reflects explicit override)
- `make CI=1 sync_packages` & `ailang lock --check` — PASS (`ailang.lock` unchanged)
- `make check_core` — PASS (`verify_extensions`: 9 booted, 0 failed; `check_single_construction`: 580 files, 0 breaches; `src/core/` type-check: 61 passed, 0 failed)
- `make test` — 12/12 passed
- `make dst_l2` — 25/25 passed
- `make tui_context_limit` — 14/14 passed
- `make verify_profile_dir_agreement` — 14/14 layouts passed
- `cd src/tui && bun run test` — 487/487 tests passed across 49 suites (4 pre-existing suites fail to import under Bun 1.4.5 with `depd` `callSite.getFileName is not a function`, unrelated to this PR)
