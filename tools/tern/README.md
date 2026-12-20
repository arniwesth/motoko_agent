# Tern Companion Extras for Motoko

Motoko speaks the **Tern Surface Protocol (TSP)** automatically via `@oh-my-pi/pi-tui` whenever launched in a Tern pane (`make run`). Set `MOTOKO_TERN_UI=0` (or `PI_TUI_NATIVE=0`) to force the ANSI terminal backend.

These optional files add native AILANG syntax highlighting and desktop launcher polish to Tern:

## 1. AILANG syntax highlighting (`.ail` diffs, code blocks, Markdown fences, and file blocks)

Motoko automatically installs/updates `ailang.sublime-syntax` into Tern's `<config>/syntaxes/` folder when launched natively in Tern (set `MOTOKO_TERN_INSTALL_SYNTAX=0` to disable), or you can install it explicitly:

```sh
cd src/tui && bun run tern:install-syntax
# Then restart Tern once so it loads the grammar (keeps all running tabs & panes alive):
tern restart
```

Or symlink manually into Tern's syntaxes folder:

```sh
mkdir -p "$(dirname "$(tern plugin dir)")/syntaxes"
ln -sf "$PWD/tools/tern/syntaxes/ailang.sublime-syntax" "$(dirname "$(tern plugin dir)")/syntaxes/ailang.sublime-syntax"
tern restart
```

## 2. Motoko tab icon & Command Palette launcher (optional Luau plugin)

```sh
tern plugin link "$PWD/tools/tern/plugin"
```

Verify with `tern plugin list`. To remove later: `tern plugin unlink motoko`.
