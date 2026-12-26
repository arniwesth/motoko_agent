#!/usr/bin/env bash
# Serve the web chess game. Creates symlinks to the WASM runtime on first run.
set -euo pipefail
cd "$(dirname "$0")"

# Locate the AILANG WASM runtime and its browser loader. Order of preference:
#   1. a usable ailang.wasm / wasm_exec.js already in this directory (real files
#      or symlinks that resolve),
#   2. $AILANG_HOME/bin/ailang.wasm and $AILANG_HOME/docs/static/wasm/wasm_exec.js,
#   3. a few common checkout locations.
find_runtime() {
  # $1 = file name, $2 = subdirectory under each candidate checkout root
  local name="$1" sub="$2" cand
  for cand in \
    "./$name" \
    "${AILANG_HOME:-}/$sub/$name" \
    "$HOME/ailang/$sub/$name" \
    "$HOME/projects/ailang/$sub/$name" \
    "$HOME/src/ailang/$sub/$name"; do
    [ -n "$cand" ] || continue
    if [ -f "$cand" ]; then echo "$cand"; return 0; fi
  done
  return 1
}

WASM="$(find_runtime ailang.wasm bin || true)"
[ -n "$WASM" ] || {
  echo "ailang.wasm not found. Put it in this directory, or set AILANG_HOME"
  echo "to your AILANG checkout (the directory containing bin/ and docs/)."
  exit 1
}
EXEC="$(find_runtime wasm_exec.js docs/static/wasm || true)"
[ -n "$EXEC" ] || {
  echo "wasm_exec.js not found. Put it in this directory, or set AILANG_HOME"
  echo "to your AILANG checkout (the directory containing bin/ and docs/)."
  exit 1
}

# If the local entries are missing or dangling, (re)create them as symlinks.
if [ ! -e ailang.wasm ]; then
  rm -f ailang.wasm
  ln -s "$WASM" ailang.wasm
  echo "created symlink ailang.wasm -> $WASM"
fi
if [ ! -e wasm_exec.js ]; then
  rm -f wasm_exec.js
  ln -s "$EXEC" wasm_exec.js
  echo "created symlink wasm_exec.js -> $EXEC"
fi

PORT="${1:-8090}"
echo "Serving webchess on http://localhost:$PORT (Ctrl-C to stop)"
exec python3 -m http.server "$PORT"