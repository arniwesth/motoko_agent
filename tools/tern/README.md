# Tern Companion Extras for Motoko

Motoko speaks the **Tern Surface Protocol (TSP)** automatically via `@oh-my-pi/pi-tui` whenever launched in a Tern pane (`make run`). Set `MOTOKO_TERN_UI=0` (or `PI_TUI_NATIVE=0`) to force the ANSI terminal backend.

These optional files add native AILANG syntax highlighting and desktop launcher polish to Tern:

## 1. AILANG syntax highlighting (`.ail` diffs, code blocks, and file blocks)

Copy or symlink `syntaxes/ailang.sublime-syntax` into Tern's syntaxes folder (Settings › Advanced › Syntaxes folder; on macOS typically `~/Library/Application Support/Tern/syntaxes/` or `~/.config/tern/syntaxes/`):

```sh
# Check your Tern config dir, then install the syntax file and restart Tern:
mkdir -p "$(dirname "$(tern plugin dir)")/syntaxes"
ln -sf "$PWD/tools/tern/syntaxes/ailang.sublime-syntax" "$(dirname "$(tern plugin dir)")/syntaxes/ailang.sublime-syntax"
```

## 2. Motoko tab icon & Command Palette launcher (optional Luau plugin)

```sh
tern plugin link "$PWD/tools/tern/plugin"
```

Verify with `tern plugin list`. To remove later: `tern plugin unlink motoko`.
