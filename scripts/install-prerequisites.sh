#!/usr/bin/env bash
# install-prerequisites.sh
#
# Installs all dependencies required to build and run Motoko:
#   - System packages (git, curl, build-essential)
#   - Go 1.22+
#   - Bun 1.x
#   - Node.js 18+ and npm
#   - DuckDB CLI
#   - GitHub CLI (gh) — transport for the .agent/github/ PR ops pipeline
#   - Python data science packages for scratchpad cells (pandas, polars, numpy, SciPy, scikit-learn)
#   - context-mode CLI
#   - AILANG runtime (cloned from github.com/sunholo-data/ailang at pinned tag)
#   - Z3 solver (required by AILANG `verify` / `ai-check` for contract proofs,
#     used by the AILANG scratchpad kernel)
#   - bun dependencies for the TypeScript frontend (src/tui/)
#   - Optional: Omnigraph CLI/server (with --with-omnigraph)
#   - Optional: Lean 4 REPL backend (with --with-lean)
#   - Optional: Lean Mathlib cache/project (with --with-lean-mathlib)
# Usage:
#   ./scripts/install-prerequisites.sh
#
# Supported OS:
#   - Debian / Ubuntu (apt)
#   - macOS (Homebrew)
#
# Run as a non-root user with sudo access. Root is supported for minimal containers.
# Without either it still runs, and stops only at a step that must install
# system-wide (apt, Go in /usr/local, Node from NodeSource, Omnigraph's /opt
# clone), naming the command. When those are already installed, the rest,
# AILANG included, installs under $HOME.

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"

GO_VERSION="1.22.5"
GO_MIN_MAJOR=1
GO_MIN_MINOR=22
BUN_MIN_MAJOR=1
NODE_MIN_MAJOR=18
OMNIGRAPH_MIN_VERSION="0.3.0"
AILANG_REF="v1.0.0-rc.4"
AILANG_MIN_VERSION="1.0.0-rc.4"
# Pin context-mode to 1.x: v2.x raised the Node floor to >=24.15.0 (breaking
# Debian's Node 22.x), turned `context-mode doctor` into a host-agent audit
# that exits 1 whenever unrelated CLIs like codex/claude aren't configured, and
# requires `--agent <id>` on the MCP server (breaking scripts/context-mode-mcp-call.mjs).
CONTEXT_MODE_VERSION="1.0.169"
DUCKDB_VERSION="1.1.3"
# Ubuntu noble's universe carries gh 2.45.0 and will for the life of the release.
# The PR ops pipeline (.agent/projects/016_github_ops/) needs newer: `gh api
# --slurp` — how the comment sync pages review threads — landed in 2.51.0. Pin the
# official release tarball instead, the same way duckdb and ailang are pinned here.
GH_VERSION="2.97.0"
GH_MIN_VERSION="2.51.0"
INSTALL_OMNIGRAPH=0
INSTALL_LEAN=0
INSTALL_LEAN_MATHLIB=0
SUDO=()
SUDO_E=()

# ---------------------------------------------------------------------------
# Colours
# ---------------------------------------------------------------------------
RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[0;33m'
BLUE='\033[0;34m'
BOLD='\033[1m'
NC='\033[0m'

log_info()   { echo -e "${BLUE}  →${NC} $1"; }
log_ok()     { echo -e "${GREEN}  ✓${NC} $1"; }
log_warn()   { echo -e "${YELLOW}  ⚠${NC} $1"; }
log_error()  { echo -e "${RED}  ✗${NC} $1" >&2; }
log_header() { echo -e "\n${BOLD}$1${NC}"; }

die() { log_error "$1"; exit 1; }

usage() {
  cat <<'EOF'
Usage: ./scripts/install-prerequisites.sh [--with-omnigraph] [--with-lean] [--with-lean-mathlib] [--help]

Options:
  --with-omnigraph   Build and install Omnigraph CLI/server from source
  --with-lean        Install elan and build leanprover-community/repl for Lean scratchpad
  --with-lean-mathlib
                     Also create a Mathlib-enabled Lean scratchpad project and fetch cache
  --help             Show this help text
EOF
}

parse_args() {
  while [[ $# -gt 0 ]]; do
    case "$1" in
      --with-omnigraph) INSTALL_OMNIGRAPH=1; shift ;;
      --with-lean) INSTALL_LEAN=1; shift ;;
      --with-lean-mathlib) INSTALL_LEAN=1; INSTALL_LEAN_MATHLIB=1; shift ;;
      --help|-h) usage; exit 0 ;;
      *) die "Unknown argument: $1" ;;
    esac
  done
}

install_lean_scratchpad() {
  log_header "Lean 4 scratchpad backend (optional)"
  if [[ "$INSTALL_LEAN" -ne 1 ]]; then
    log_info "Skipping Lean scratchpad backend (pass --with-lean to enable)"
    return
  fi

  ensure_user_local_bin_on_path
  if [[ ! -x "$HOME/.elan/bin/elan" ]]; then
    log_info "Installing elan toolchain manager..."
    curl https://raw.githubusercontent.com/leanprover/elan/master/elan-init.sh -sSf | sh -s -- -y --default-toolchain leanprover/lean4:stable
  else
    log_ok "elan already installed"
  fi
  export PATH="$HOME/.elan/bin:$PATH"
  persist_path_export '.elan/bin' 'export PATH="$HOME/.elan/bin:$PATH"'

  local repl_dir="$HOME/.local/share/lean-repl"
  if [[ -d "$repl_dir/.git" ]]; then
    log_info "Updating leanprover-community/repl at $repl_dir..."
    git -C "$repl_dir" fetch --all
    git -C "$repl_dir" pull --ff-only
  else
    log_info "Cloning leanprover-community/repl to $repl_dir..."
    rm -rf "$repl_dir"
    git clone https://github.com/leanprover-community/repl.git "$repl_dir"
  fi
  log_info "Building Lean REPL (uses the repo-pinned lean-toolchain)..."
  (cd "$repl_dir" && lake build)
  log_ok "Lean REPL built at $repl_dir/.lake/build/bin/repl"
  log_info "Set MOTOKO_LEAN_REPL_BIN=$repl_dir/.lake/build/bin/repl for scratchpad language:\"lean\""

  if [[ "$INSTALL_LEAN_MATHLIB" -ne 1 ]]; then
    log_info "Skipping Mathlib cache/project (pass --with-lean-mathlib to enable)"
    return
  fi

  local mathlib_dir="$HOME/.local/share/motoko-lean-mathlib"
  mkdir -p "$mathlib_dir"
  if [[ ! -f "$mathlib_dir/lean-toolchain" ]]; then
    cp "$repl_dir/lean-toolchain" "$mathlib_dir/lean-toolchain"
  fi
  if [[ ! -f "$mathlib_dir/lakefile.toml" ]]; then
    cat > "$mathlib_dir/lakefile.toml" <<'EOF'
name = "MotokoLeanMathlib"
version = "0.1.0"
defaultTargets = ["MotokoLeanMathlib"]

[[lean_lib]]
name = "MotokoLeanMathlib"

[[require]]
name = "mathlib"
scope = "leanprover-community"
rev = "master"
EOF
    echo 'import Mathlib' > "$mathlib_dir/MotokoLeanMathlib.lean"
  fi
  log_info "Resolving Mathlib and fetching cache (large, opt-in)..."
  (cd "$mathlib_dir" && lake update && lake exe cache get)
  log_ok "Mathlib project ready at $mathlib_dir"
  log_info "Set MOTOKO_LEAN_MATHLIB_CWD=$mathlib_dir and MOTOKO_LEAN_MATHLIB_REPL_BIN=$repl_dir/.lake/build/bin/repl for mathlib:true"
}

# ---------------------------------------------------------------------------
# Detect OS
# ---------------------------------------------------------------------------
detect_os() {
  if [[ "$(uname)" == "Darwin" ]]; then
    OS="macos"
  elif [[ -f /etc/debian_version ]]; then
    OS="debian"
  else
    die "Unsupported OS. This script supports Debian/Ubuntu and macOS only."
  fi
}

# ---------------------------------------------------------------------------
# Detect CPU architecture (for Go tarball selection)
# ---------------------------------------------------------------------------
detect_arch() {
  local machine
  machine="$(uname -m)"
  case "$machine" in
    x86_64)  ARCH="amd64" ;;
    aarch64) ARCH="arm64" ;;
    arm64)   ARCH="arm64" ;;
    *)       die "Unsupported architecture: $machine" ;;
  esac
}

configure_privilege() {
  if [[ "$OS" != "debian" ]]; then
    return
  fi

  export DEBIAN_FRONTEND="${DEBIAN_FRONTEND:-noninteractive}"
  export TZ="${TZ:-Etc/UTC}"

  if [[ "$(id -u)" -eq 0 ]]; then
    SUDO=()
    SUDO_E=()
  elif command -v sudo &>/dev/null; then
    SUDO=(sudo)
    SUDO_E=(sudo -E)
  else
    # Not fatal yet: a dev container often has every system package already,
    # and then nothing here needs root. need_root stops the run at the first
    # step that does.
    SUDO=(need_root)
    SUDO_E=(need_root)
    log_warn "Not root and no sudo: running as $(id -un). A step that must install system-wide will stop with an error."
  fi
}

# Stands in for sudo when there is none.
need_root() {
  die "This step needs root: $*. Run as root or install sudo."
}

# ---------------------------------------------------------------------------
# Version comparison helpers
# ---------------------------------------------------------------------------
version_ge() {
  # Returns 0 (true) if $1 >= $2 (dot-separated version strings)
  printf '%s\n%s\n' "$2" "$1" | sort -V -C
}

semver_ge() {
  # Returns 0 (true) if $1 >= $2 by SemVer precedence. X.Y.Z compares as
  # version_ge does; at an equal X.Y.Z a release outranks its prereleases
  # (1.0.0 > 1.0.0-rc.4), which `sort -V` gets backwards. Two prereleases compare
  # with `sort -V` (rc.4 < rc.10), enough for the rc.N tags AILANG cuts.
  local a="$1" b="$2" a_pre="" b_pre=""
  [[ "$a" == *-* ]] && a_pre="${a#*-}"
  [[ "$b" == *-* ]] && b_pre="${b#*-}"
  if [[ "${a%%-*}" != "${b%%-*}" ]]; then
    version_ge "${a%%-*}" "${b%%-*}"
    return
  fi
  [[ -z "$a_pre" ]] && return 0
  [[ -z "$b_pre" ]] && return 1
  version_ge "$a_pre" "$b_pre"
}

go_version_ok() {
  if ! command -v go &>/dev/null; then return 1; fi
  local ver major minor
  ver="$(go version | awk '{print $3}' | sed 's/go//')"
  major="$(echo "$ver" | cut -d. -f1)"
  minor="$(echo "$ver" | cut -d. -f2)"
  [[ "$major" -gt "$GO_MIN_MAJOR" ]] || \
    { [[ "$major" -eq "$GO_MIN_MAJOR" ]] && [[ "$minor" -ge "$GO_MIN_MINOR" ]]; }
}

bun_version_ok() {
  if ! command -v bun &>/dev/null; then return 1; fi
  local major
  major="$(bun --version | cut -d. -f1)"
  [[ "$major" -ge "$BUN_MIN_MAJOR" ]]
}

node_version_ok() {
  if ! command -v node &>/dev/null; then return 1; fi
  local major
  major="$(node --version | sed 's/^v//' | cut -d. -f1)"
  [[ "$major" -ge "$NODE_MIN_MAJOR" ]]
}

npm_ok() {
  command -v npm &>/dev/null
}

duckdb_ok() {
  command -v duckdb &>/dev/null
}

gh_version_ok() {
  if ! command -v gh &>/dev/null; then return 1; fi
  local ver
  ver="$(gh --version 2>/dev/null | grep -Eo '[0-9]+\.[0-9]+\.[0-9]+' | head -n1 || true)"
  [[ -n "$ver" ]] && version_ge "$ver" "$GH_MIN_VERSION"
}

context_mode_installed_version() {
  local bin
  bin="$(command -v context-mode 2>/dev/null || true)"
  [[ -n "$bin" ]] || return 0
  node -e '
    const fs = require("fs");
    const path = require("path");
    const real = fs.realpathSync(process.argv[1]);
    const pkg = path.join(path.dirname(real), "package.json");
    if (fs.existsSync(pkg)) {
      const v = JSON.parse(fs.readFileSync(pkg, "utf8")).version;
      if (typeof v === "string") console.log(v);
    }
  ' "$bin" 2>/dev/null || true
}

context_mode_probe() {
  local bin
  bin="$(command -v context-mode 2>/dev/null || true)"
  [[ -n "$bin" ]] || return 1
  local bridge="${PROJECT_ROOT}/scripts/context-mode-mcp-call.mjs"
  if [[ -f "$bridge" ]]; then
    # Exercise the exact stdio MCP path Motoko uses rather than `context-mode doctor`,
    # which in v2 audits unrelated host agents and fails whenever they aren't set up.
    node "$bridge" --context-mode-bin "$bin" --tool ctx_doctor --args-json '{}' --timeout-ms 15000
  else
    "$bin" doctor < /dev/null
  fi
}

context_mode_ok() {
  if ! command -v context-mode &>/dev/null; then return 1; fi
  local ver
  ver="$(context_mode_installed_version)"
  if [[ -n "$ver" && "$ver" != 1.* ]]; then
    return 1
  fi
  context_mode_probe &>/dev/null
}

omnigraph_version_ok() {
  if ! command -v omnigraph &>/dev/null; then return 1; fi
  local ver
  ver="$(omnigraph version 2>/dev/null | grep -Eo '[0-9]+\.[0-9]+\.[0-9]+' | head -n1 || true)"
  [[ -n "$ver" ]] && version_ge "$ver" "$OMNIGRAPH_MIN_VERSION"
}

persist_path_export() {
  local needle="$1" line="$2"
  local rcfiles=("$HOME/.bashrc" "$HOME/.profile")
  # macOS defaults to zsh, which ignores .bashrc and .profile. Write both
  # .zprofile (login shells, including `zsh -lc`) and .zshrc (interactive).
  if [[ "${OS:-}" == "macos" || "${SHELL:-}" == */zsh ]]; then
    rcfiles+=("$HOME/.zprofile" "$HOME/.zshrc")
  fi
  local rcfile
  for rcfile in "${rcfiles[@]}"; do
    if ! grep -qF "$needle" "$rcfile" 2>/dev/null; then
      echo "$line" >> "$rcfile"
    fi
  done
}

ensure_user_local_bin_on_path() {
  mkdir -p "$HOME/.local/bin"
  persist_path_export '.local/bin' 'export PATH="$HOME/.local/bin:$PATH"'
  export PATH="$HOME/.local/bin:$PATH"
  # GitHub Actions gives every `run:` step a fresh non-interactive shell, which
  # reads neither .bashrc nor .profile, so the two lines above reach nothing but
  # the rest of THIS process. $GITHUB_PATH is the only channel that carries a
  # PATH entry to the next step; without it a workflow that installs the
  # toolchain here and calls `ailang` in a later step fails instantly with
  # "command not found" while the install step reports success.
  if [[ -n "${GITHUB_PATH:-}" ]]; then
    if ! grep -qxF "$HOME/.local/bin" "$GITHUB_PATH" 2>/dev/null; then
      echo "$HOME/.local/bin" >> "$GITHUB_PATH"
    fi
  fi
}

# ---------------------------------------------------------------------------
# Debian: system packages
# ---------------------------------------------------------------------------
install_apt_packages() {
  log_header "System packages (apt)"

  local pkgs=(
    git
    curl
    build-essential
    ca-certificates
    jq
    rsync
    python3-pip
    python3-numpy
    python3-pandas
    python3-scipy
    python3-sklearn
    ripgrep
    z3
  )
  local missing=()
  for pkg in "${pkgs[@]}"; do
    dpkg -s "$pkg" &>/dev/null || missing+=("$pkg")
  done

  if [[ ${#missing[@]} -eq 0 ]]; then
    log_ok "All system packages already installed"
  else
    # Only when something is missing: the package lists are needed to install,
    # not to check, and updating them takes root.
    log_info "Installing: ${missing[*]}"
    log_info "Updating package lists..."
    "${SUDO[@]}" env DEBIAN_FRONTEND=noninteractive TZ="${TZ:-Etc/UTC}" apt-get update -qq
    "${SUDO[@]}" env DEBIAN_FRONTEND=noninteractive TZ="${TZ:-Etc/UTC}" apt-get install -y -qq "${missing[@]}"
    log_ok "System packages installed"
  fi
}

install_python_data_science_packages() {
  log_header "Python data science packages"

  if python3 - <<'PY' >/dev/null 2>&1
import polars
PY
  then
    log_ok "polars already installed"
    return
  fi

  log_info "Installing polars with pip for the current user..."
  python3 -m pip install --user --break-system-packages polars
  log_ok "polars installed"
}

chdb_ok() {
  python3 - <<'PY' >/dev/null 2>&1
import chdb
PY
}

install_chdb() {
  log_header "chDB embedded ClickHouse"

  if chdb_ok; then
    log_ok "chDB already installed"
    return
  fi

  log_info "Installing chDB with pip for the current user (~712 MB installed footprint)..."
  python3 -m pip install --user --break-system-packages chdb
  if chdb_ok; then
    log_ok "chDB installed"
  else
    log_warn "chDB package installed, but 'import chdb' failed under $(python3 --version 2>&1) (native wheel may not yet support this Python version)"
  fi
}

# ---------------------------------------------------------------------------
# macOS: Homebrew
# ---------------------------------------------------------------------------
install_brew_packages() {
  log_header "Homebrew packages"
  if ! command -v brew &>/dev/null; then
    log_info "Installing Homebrew..."
    /bin/bash -c "$(curl -fsSL https://raw.githubusercontent.com/Homebrew/install/HEAD/install.sh)"
    # Add brew to PATH for the rest of this script
    eval "$(/opt/homebrew/bin/brew shellenv 2>/dev/null || /usr/local/bin/brew shellenv)"
  else
    log_ok "Homebrew already installed"
  fi

  for pkg in git curl z3 ripgrep; do
    if brew list "$pkg" &>/dev/null; then
      log_ok "$pkg already installed"
    else
      log_info "Installing $pkg..."
      brew install "$pkg"
      log_ok "$pkg installed"
    fi
  done
}

# ---------------------------------------------------------------------------
# Go
# ---------------------------------------------------------------------------
install_go() {
  log_header "Go"
  if go_version_ok; then
    log_ok "Go $(go version | awk '{print $3}') already installed (>= ${GO_MIN_MAJOR}.${GO_MIN_MINOR})"
    return
  fi

  if [[ "$OS" == "macos" ]]; then
    log_info "Installing Go via Homebrew..."
    brew install go
    log_ok "Go installed via Homebrew"
    return
  fi

  # Debian: download official tarball
  local tarball="go${GO_VERSION}.linux-${ARCH}.tar.gz"
  local url="https://go.dev/dl/${tarball}"
  local tmp
  tmp="$(mktemp -d)"

  log_info "Downloading Go ${GO_VERSION} (linux/${ARCH})..."
  curl -fsSL "$url" -o "${tmp}/${tarball}"

  log_info "Installing to /usr/local/go..."
  "${SUDO[@]}" rm -rf /usr/local/go
  "${SUDO[@]}" tar -C /usr/local -xzf "${tmp}/${tarball}"
  rm -rf "$tmp"

  # Persist PATH for future shells
  local profile_line='export PATH="$PATH:/usr/local/go/bin"'
  for rcfile in "$HOME/.bashrc" "$HOME/.profile"; do
    if [[ -f "$rcfile" ]] && ! grep -qF '/usr/local/go/bin' "$rcfile"; then
      echo "$profile_line" >> "$rcfile"
    fi
  done

  # Make available in this session
  export PATH="$PATH:/usr/local/go/bin"

  log_ok "Go ${GO_VERSION} installed"
}

# ---------------------------------------------------------------------------
# Bun
# ---------------------------------------------------------------------------
install_bun() {
  log_header "Bun"
  if bun_version_ok; then
    log_ok "Bun $(bun --version) already installed (>= ${BUN_MIN_MAJOR}.x)"
    return
  fi

  log_info "Installing Bun via official installer..."
  curl -fsSL https://bun.sh/install | bash
  export BUN_INSTALL="${BUN_INSTALL:-$HOME/.bun}"
  export PATH="$BUN_INSTALL/bin:$PATH"
  if ! command -v bun &>/dev/null; then
    die "Bun install completed but bun is not on PATH. Add ~/.bun/bin to PATH and rerun."
  fi
  log_ok "Bun $(bun --version) installed"
}

# ---------------------------------------------------------------------------
# Node.js + npm
# ---------------------------------------------------------------------------
install_node() {
  log_header "Node.js"
  if node_version_ok && npm_ok; then
    log_ok "Node.js $(node --version) and npm $(npm --version) already installed"
    return
  fi

  if [[ "$OS" == "macos" ]]; then
    log_info "Installing Node.js via Homebrew..."
    brew install node
  else
    log_info "Installing Node.js 22.x via NodeSource..."
    curl -fsSL https://deb.nodesource.com/setup_22.x | "${SUDO_E[@]}" bash -
    "${SUDO[@]}" env DEBIAN_FRONTEND=noninteractive TZ="${TZ:-Etc/UTC}" apt-get install -y -qq nodejs
  fi

  if ! node_version_ok; then
    die "Node.js install completed but node >= ${NODE_MIN_MAJOR} is not on PATH."
  fi
  if ! npm_ok; then
    die "Node.js install completed but npm is not on PATH."
  fi
  log_ok "Node.js $(node --version) and npm $(npm --version) installed"
}

# ---------------------------------------------------------------------------
# DuckDB CLI
# ---------------------------------------------------------------------------
install_duckdb() {
  log_header "DuckDB CLI"
  if duckdb_ok; then
    log_ok "duckdb already installed at $(command -v duckdb)"
    return
  fi

  if [[ "$OS" == "macos" ]]; then
    log_info "Installing duckdb via Homebrew..."
    brew install duckdb
  else
    # DuckDB is not packaged in Debian/Ubuntu apt repos, so download the
    # official CLI release binary for this architecture into ~/.local/bin.
    ensure_user_local_bin_on_path
    local ddb_arch
    case "$ARCH" in
      amd64) ddb_arch="amd64" ;;
      arm64) ddb_arch="aarch64" ;;
      *)     log_warn "No DuckDB CLI release for arch '$ARCH'. Install duckdb manually."; return ;;
    esac
    local url="https://github.com/duckdb/duckdb/releases/download/v${DUCKDB_VERSION}/duckdb_cli-linux-${ddb_arch}.zip"
    local tmp
    tmp="$(mktemp -d)"
    log_info "Downloading DuckDB ${DUCKDB_VERSION} CLI (linux/${ddb_arch})..."
    if ! curl -fsSL "$url" -o "${tmp}/duckdb.zip"; then
      log_warn "Failed to download DuckDB CLI from ${url}. Install duckdb manually."
      rm -rf "$tmp"; return
    fi
    unzip -o -q "${tmp}/duckdb.zip" -d "$tmp"
    cp "${tmp}/duckdb" "$HOME/.local/bin/duckdb"
    chmod +x "$HOME/.local/bin/duckdb"
    rm -rf "$tmp"
  fi

  if duckdb_ok; then
    log_ok "duckdb installed at $(command -v duckdb)"
  else
    log_warn "duckdb installation step finished but binary is not on PATH"
  fi
}

# ---------------------------------------------------------------------------
# GitHub CLI (gh)
# ---------------------------------------------------------------------------
install_gh() {
  log_header "GitHub CLI"
  if gh_version_ok; then
    log_ok "gh $(gh --version 2>/dev/null | head -1 | awk '{print $3}') already installed (>= ${GH_MIN_VERSION})"
    return
  fi

  if [[ "$OS" == "macos" ]]; then
    log_info "Installing gh via Homebrew..."
    brew install gh
  else
    # Deliberately NOT apt: noble/universe pins 2.45.0, and adding
    # cli.github.com as a third-party apt source would make every future
    # `apt-get update` in the image depend on it. A pinned tarball into
    # ~/.local/bin needs no root and matches how duckdb is handled above.
    ensure_user_local_bin_on_path
    local url="https://github.com/cli/cli/releases/download/v${GH_VERSION}/gh_${GH_VERSION}_linux_${ARCH}.tar.gz"
    local tmp
    tmp="$(mktemp -d)"
    log_info "Downloading gh ${GH_VERSION} (linux/${ARCH})..."
    if ! curl -fsSL "$url" -o "${tmp}/gh.tar.gz"; then
      log_warn "Failed to download gh from ${url}. Install gh manually."
      rm -rf "$tmp"; return
    fi
    tar -xzf "${tmp}/gh.tar.gz" -C "$tmp"
    cp "${tmp}/gh_${GH_VERSION}_linux_${ARCH}/bin/gh" "$HOME/.local/bin/gh"
    chmod +x "$HOME/.local/bin/gh"
    rm -rf "$tmp"
  fi

  if gh_version_ok; then
    log_ok "gh installed at $(command -v gh)"
  else
    log_warn "gh installation step finished but a usable gh is not on PATH"
  fi
}

# ---------------------------------------------------------------------------
# context-mode CLI
# ---------------------------------------------------------------------------
install_context_mode() {
  log_header "context-mode CLI"
  ensure_user_local_bin_on_path

  if context_mode_ok; then
    log_ok "context-mode $(context_mode_installed_version) already installed at $(command -v context-mode)"
    return
  fi

  local cur_ver=""
  cur_ver="$(context_mode_installed_version)"
  if [[ -n "$cur_ver" && "$cur_ver" != 1.* ]]; then
    log_warn "context-mode ${cur_ver} found (Motoko requires 1.x) — installing pinned context-mode@${CONTEXT_MODE_VERSION}..."
  else
    log_info "Installing context-mode@${CONTEXT_MODE_VERSION} from npm into ~/.local/bin..."
  fi
  npm_config_prefix="$HOME/.local" npm install -g "context-mode@${CONTEXT_MODE_VERSION}"

  local probe_out=""
  if probe_out="$(context_mode_probe 2>&1)"; then
    log_ok "context-mode $(context_mode_installed_version) installed at $(command -v context-mode)"
  else
    echo "$probe_out" >&2
    die "context-mode@${CONTEXT_MODE_VERSION} install completed but the MCP health probe failed. Check output above."
  fi
}

# ---------------------------------------------------------------------------
# src/tui/ bun dependencies
# ---------------------------------------------------------------------------
install_bun_deps() {
  log_header "TypeScript frontend dependencies (src/tui/)"
  local tui_dir="${PROJECT_ROOT}/src/tui"

  if [[ ! -f "${tui_dir}/package.json" ]]; then
    die "src/tui/package.json not found. Run this script from the project root."
  fi

  log_info "Running bun install in src/tui/..."
  (cd "$tui_dir" && bun install)
  log_ok "bun dependencies installed"

  log_info "Building TypeScript frontend..."
  (cd "$tui_dir" && bun run build)
  log_ok "TypeScript build check completed"
}

# ---------------------------------------------------------------------------
# AILANG runtime — clone from public fork, build, install
# ---------------------------------------------------------------------------
ailang_version_ok() {
  if ! command -v ailang &>/dev/null; then return 1; fi
  local ver
  # The prerelease suffix counts: v1.0.0-rc.3 is older than AILANG_MIN_VERSION
  # 1.0.0-rc.4, and reading it as 1.0.0 would call it new enough.
  ver="$(ailang --version 2>/dev/null | grep -Eo '[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.]+)?' | head -n1 || true)"
  [[ -n "$ver" ]] && semver_ge "$ver" "$AILANG_MIN_VERSION"
}

install_ailang() {
  log_header "AILANG runtime"
  ensure_user_local_bin_on_path

  if ailang_version_ok; then
    log_ok "ailang $(ailang --version 2>/dev/null | head -1) already installed (>= ${AILANG_MIN_VERSION})"
    return
  fi

  local cur_ver=""
  if command -v ailang &>/dev/null; then
    cur_ver="$(ailang --version 2>/dev/null | grep -Eo '[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.]+)?' | head -n1 || echo "unknown")"
    log_warn "ailang ${cur_ver} found but < ${AILANG_MIN_VERSION} required — upgrading..."
  fi

  local ailang_src="$HOME/.local/share/ailang"
  log_info "Cloning AILANG ($AILANG_REF) from github.com/sunholo-data/ailang..."
  if [[ -d "$ailang_src/.git" ]]; then
    log_info "Updating existing clone at $ailang_src..."
    git -C "$ailang_src" fetch --tags --all
    git -C "$ailang_src" checkout "$AILANG_REF"
  else
    rm -rf "$ailang_src"
    git clone --branch "$AILANG_REF" https://github.com/sunholo-data/ailang "$ailang_src"
  fi

  log_info "Building ailang..."
  local _ver _commit _build_time _ldflags tmp_bin
  _ver="$(git -C "$ailang_src" describe --tags --always --dirty 2>/dev/null || echo "$AILANG_REF")"
  _commit="$(git -C "$ailang_src" rev-parse HEAD 2>/dev/null || echo "unknown")"
  _build_time="$(date -u '+%Y-%m-%d_%H:%M:%S')"
  _ldflags="-X github.com/sunholo-data/ailang/internal/version.Version=${_ver}"
  _ldflags="${_ldflags} -X github.com/sunholo-data/ailang/internal/version.Commit=${_commit}"
  _ldflags="${_ldflags} -X github.com/sunholo-data/ailang/internal/version.BuildTime=${_build_time}"
  # Build to a temp file beside the target and atomically rename into place so
  # we neither pollute $ailang_src nor hit ETXTBSY when replacing a running binary.
  tmp_bin="$(mktemp "$HOME/.local/bin/.ailang.XXXXXX")"
  if ! (cd "$ailang_src" && go build -ldflags "$_ldflags" -o "$tmp_bin" ./cmd/ailang); then
    rm -f "$tmp_bin"
    die "go build ./cmd/ailang failed"
  fi
  chmod +x "$tmp_bin"
  mv -f "$tmp_bin" "$HOME/.local/bin/ailang"

  if ailang_version_ok; then
    log_ok "ailang installed: $(ailang --version 2>/dev/null | head -1)"
    # The old build's compile caches stay behind, and the two builds' cached
    # interfaces can disagree: measured at the v0.54.14 -> v0.60.4 upgrade,
    # tools/ext_ambient_inventory/derive.py read both and failed four DST gates.
    if [[ -n "$cur_ver" ]]; then
      log_warn "Compile caches written by ailang ${cur_ver} can disagree with this build. Remove them before running the DST gates:"
      log_warn "  find \"$PROJECT_ROOT\" \"$ailang_src/std\" -name .ailang -type d -prune -exec rm -rf {} +"
    fi
  else
    die "ailang build completed but version check failed (need >= ${AILANG_MIN_VERSION})"
  fi
}

install_omnigraph() {
  log_header "Omnigraph (optional)"
  if [[ "$INSTALL_OMNIGRAPH" -ne 1 ]]; then
    log_info "Skipping Omnigraph build (pass --with-omnigraph to enable)"
    return
  fi

  if omnigraph_version_ok; then
    log_ok "omnigraph $(omnigraph version 2>/dev/null | tr '\n' ' ') already installed (>= ${OMNIGRAPH_MIN_VERSION})"
    return
  fi

  if [[ "$OS" == "debian" ]]; then
    local og_pkgs=(gcc protobuf-compiler)
    local og_missing=()
    for pkg in "${og_pkgs[@]}"; do
      dpkg -s "$pkg" &>/dev/null || og_missing+=("$pkg")
    done
    if [[ ${#og_missing[@]} -gt 0 ]]; then
      log_info "Installing Omnigraph apt prerequisites: ${og_missing[*]}"
      "${SUDO[@]}" env DEBIAN_FRONTEND=noninteractive TZ="${TZ:-Etc/UTC}" apt-get install -y -qq "${og_missing[@]}"
    fi
  else
    for pkg in protobuf; do
      if brew list "$pkg" &>/dev/null; then
        log_ok "$pkg already installed"
      else
        log_info "Installing $pkg..."
        brew install "$pkg"
      fi
    done
  fi

  if ! command -v rustup &>/dev/null; then
    log_info "Installing rustup (stable toolchain)..."
    curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh -s -- -y
  fi
  export PATH="$HOME/.cargo/bin:$PATH"
  persist_path_export '.cargo/bin' 'export PATH="$HOME/.cargo/bin:$PATH"'

  local src_dir="/opt/omnigraph-src"
  if [[ ! -d "$src_dir/.git" ]]; then
    log_info "Cloning Omnigraph source to $src_dir..."
    "${SUDO[@]}" rm -rf "$src_dir"
    "${SUDO[@]}" git clone https://github.com/ModernRelay/omnigraph "$src_dir"
  else
    log_info "Updating Omnigraph source at $src_dir..."
    "${SUDO[@]}" git -C "$src_dir" fetch --all --tags
    "${SUDO[@]}" git -C "$src_dir" pull --ff-only
  fi

  "${SUDO[@]}" chown -R "$USER":"$USER" "$src_dir"
  log_info "Building Omnigraph CLI/server (this may take several minutes on first run)..."
  (cd "$src_dir" && cargo build --release --locked -p omnigraph-cli -p omnigraph-server)

  ensure_user_local_bin_on_path
  cp "$src_dir/target/release/omnigraph" "$HOME/.local/bin/omnigraph"
  chmod +x "$HOME/.local/bin/omnigraph"

  if omnigraph_version_ok; then
    log_ok "omnigraph installed: $(omnigraph version 2>/dev/null | tr '\n' ' ')"
  else
    die "Omnigraph build completed but version check failed"
  fi
}

# ---------------------------------------------------------------------------
# Summary
# ---------------------------------------------------------------------------
print_summary() {
  echo ""
  echo -e "${BOLD}========================================${NC}"
  echo -e "${BOLD} Installation complete${NC}"
  echo -e "${BOLD}========================================${NC}"
  echo ""
  echo "  Go:      $(go version 2>/dev/null | awk '{print $3}' || echo 'not found')"
  echo "  Bun:     $(bun --version 2>/dev/null || echo 'not found')"
  echo "  Node.js: $(node --version 2>/dev/null || echo 'not found')"
  echo "  npm:     $(npm --version 2>/dev/null || echo 'not found')"
  echo "  ailang:  $(command -v ailang &>/dev/null && echo 'found' || echo 'not found')"
  echo "  duckdb:  $(command -v duckdb &>/dev/null && echo 'found' || echo 'not found')"
  echo "  gh:      $(command -v gh &>/dev/null && echo 'found' || echo 'not found')"
  echo "  context-mode: $(command -v context-mode &>/dev/null && echo 'found' || echo 'not found')"
  echo "  omnigraph: $(command -v omnigraph &>/dev/null && echo 'found' || echo 'not found')"
  echo "  lean:    $(command -v lean &>/dev/null && echo 'found' || echo 'not found')"
  echo ""
  echo "  Next steps:"
  echo "    1. Set your API key (OPENROUTER_API_KEY)"
  echo "    2. Run:"
  echo "         MOTOKO_CONFIG=default ./scripts/run-agent.sh \"your task here\""
  echo ""
}
main() {
  echo -e "${BOLD}Motoko — prerequisite installer${NC}"

  parse_args "$@"

  detect_os
  detect_arch
  configure_privilege
  log_info "Detected OS: $OS  arch: $ARCH"

  case "$OS" in
    debian) install_apt_packages ;;
    macos)  install_brew_packages ;;
  esac

  install_go
  install_bun
  install_node
  install_ailang
  install_bun_deps
  install_duckdb
  install_gh
  if [[ "$OS" == "debian" ]]; then
    install_python_data_science_packages
  fi
  install_chdb
  install_context_mode
  install_lean_scratchpad
  install_omnigraph
  print_summary
}

main "$@"
