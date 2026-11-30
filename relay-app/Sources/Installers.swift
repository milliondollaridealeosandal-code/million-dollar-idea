import Foundation

/// Installers for the free command-line agents, for Macs without Homebrew or Node.
/// They download only from the official sources (GitHub releases of openai/codex, nodejs.org with its checksums,
/// and the npm registry for @google/gemini-cli), install into ~/.local (no admin password), then start the
/// provider's own sign-in. Relay writes them to its setup folder and runs them in Terminal so every step is visible.
enum Installers {
    /// Codex CLI: the full codex-package from github.com/openai/codex releases → ~/.local/share/codex-package, launcher in ~/.local/bin/codex.
    static let codex = #"""
    set -e
    LOGIN=1; [ "$1" = "--no-login" ] && LOGIN=0
    case "$(uname -m)" in arm64) T=aarch64-apple-darwin ;; *) T=x86_64-apple-darwin ;; esac
    BIN="$HOME/.local/bin"; PKG="$HOME/.local/share/codex-package"; mkdir -p "$BIN"
    TMP="$(mktemp -d)"; trap 'rm -rf "$TMP"' EXIT
    # The full package, not the bare binary: Codex needs codex-code-mode-host, codex-exec-server and rg next to it
    # to run commands. Without them every command fails with "codex-code-mode-host not found".
    echo "▸ Downloading the Codex CLI package from github.com/openai/codex (latest release, $T)…"
    curl -fL --progress-bar "https://github.com/openai/codex/releases/latest/download/codex-package-$T.tar.gz" -o "$TMP/codex.tar.gz"
    mkdir -p "$TMP/pkg"; tar -xzf "$TMP/codex.tar.gz" -C "$TMP/pkg"
    [ -x "$TMP/pkg/bin/codex" ] && [ -x "$TMP/pkg/bin/codex-code-mode-host" ] || { echo "The download isn't a complete Codex package."; exit 1; }
    rm -rf "$PKG"; mv "$TMP/pkg" "$PKG"
    xattr -dr com.apple.quarantine "$PKG" 2>/dev/null || true
    # A small launcher, so Codex always starts from its package folder and finds its helpers.
    rm -f "$BIN/codex"
    printf '#!/bin/sh\nPATH="%s/bin:%s/codex-path:$PATH" exec "%s/bin/codex" "$@"\n' "$PKG" "$PKG" "$PKG" > "$BIN/codex"
    chmod 755 "$BIN/codex"
    echo "▸ Installed: $("$BIN/codex" --version) with its command helpers"
    if [ $LOGIN = 1 ]; then
      echo; echo "▸ Sign in with your ChatGPT account (a browser window opens)…"
      "$BIN/codex" login
    fi
    """#

    /// Gemini CLI: Node.js 22 LTS from nodejs.org (checksum verified) if no Node 20+ is present, then
    /// `npm install -g @google/gemini-cli` into ~/.local.
    static let gemini = #"""
    set -e
    LOGIN=1; [ "$1" = "--no-login" ] && LOGIN=0
    BIN="$HOME/.local/bin"; NODE_DIR="$HOME/.local/share/relay-node"; mkdir -p "$BIN"
    export PATH="$BIN:$NODE_DIR/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"
    NEED_NODE=1
    if command -v node >/dev/null 2>&1; then
      MAJOR="$(node -p 'process.versions.node.split(".")[0]' 2>/dev/null || echo 0)"
      [ "$MAJOR" -ge 20 ] 2>/dev/null && NEED_NODE=0
    fi
    if [ $NEED_NODE = 1 ]; then
      case "$(uname -m)" in arm64) A=darwin-arm64 ;; *) A=darwin-x64 ;; esac
      TMP="$(mktemp -d)"; trap 'rm -rf "$TMP"' EXIT
      echo "▸ Gemini CLI needs Node.js 20 or later. Downloading Node.js 22 LTS from nodejs.org…"
      curl -fsSL https://nodejs.org/dist/latest-v22.x/SHASUMS256.txt -o "$TMP/SHASUMS256.txt"
      FILE="$(awk -v a="$A.tar.gz" '$2 ~ a"$" {print $2; exit}' "$TMP/SHASUMS256.txt")"
      [ -n "$FILE" ] || { echo "Couldn't find Node.js for $A."; exit 1; }
      curl -fL --progress-bar "https://nodejs.org/dist/latest-v22.x/$FILE" -o "$TMP/$FILE"
      (cd "$TMP" && grep " $FILE\$" SHASUMS256.txt | shasum -a 256 -c -)
      rm -rf "$NODE_DIR"; mkdir -p "$NODE_DIR"
      tar -xzf "$TMP/$FILE" -C "$NODE_DIR" --strip-components 1
      ln -sf "$NODE_DIR/bin/node" "$BIN/node"
      echo "▸ Node.js $("$NODE_DIR/bin/node" --version) installed in ~/.local/share/relay-node"
    fi
    echo "▸ Installing Gemini CLI from the npm registry (@google/gemini-cli)…"
    npm install -g @google/gemini-cli --prefix "$HOME/.local" --no-fund --no-audit
    echo "▸ Installed: Gemini CLI $("$BIN/gemini" --version)"
    if [ $LOGIN = 1 ]; then
      echo; echo "▸ Sign in: choose “Sign in with Google” and finish in your browser. Type /quit when it says you're signed in."
      "$BIN/gemini"
    fi
    """#
}
