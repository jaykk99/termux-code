#!/data/data/com.termux/files/usr/bin/env bash
# termux-code installer
#
#   curl -fsSL https://<your-deployment>/install.sh | bash
#
# Clones the CLI, drops a launcher on your PATH, and asks which deployment
# should hold your model keys. No npm install: the CLI has no dependencies.

set -euo pipefail

REPO="${TERMUX_CODE_REPO:-https://github.com/jaykk99/termux-code.git}"
HOME_DIR="${HOME:?HOME is not set}"
DEST="$HOME_DIR/.termux-code/app"
CONFIG="$HOME_DIR/.termux-code/config.json"
BIN_DIR="${PREFIX:-/usr/local}/bin"

say()  { printf '\033[38;5;179m ›\033[0m %s\n' "$1"; }
warn() { printf '\033[38;5;174m›\033[0m %s\n' "$1" >&2; }

# --- prerequisites -----------------------------------------------------------

if ! command -v node >/dev/null 2>&1; then
  warn "Node isn't installed. Run: pkg install nodejs git"
  exit 1
fi

NODE_MAJOR="$(node -p 'process.versions.node.split(".")[0]')"
if [ "$NODE_MAJOR" -lt 18 ]; then
  warn "Node $NODE_MAJOR is too old. termux-code needs 18 or newer."
  exit 1
fi

if ! command -v git >/dev/null 2>&1; then
  warn "git isn't installed. Run: pkg install git"
  exit 1
fi

# --- fetch -------------------------------------------------------------------

mkdir -p "$HOME_DIR/.termux-code"

if [ -d "$DEST/.git" ]; then
  say "Updating an existing install."
  git -C "$DEST" pull --ff-only --quiet
else
  say "Cloning into $DEST"
  rm -rf "$DEST"
  git clone --depth 1 --quiet "$REPO" "$DEST"
fi

# --- launcher ----------------------------------------------------------------

mkdir -p "$BIN_DIR"
launcher_bash="$(type -P bash)"
cat > "$BIN_DIR/termux-code" <<LAUNCHER
#!$launcher_bash
exec node "$DEST/bin/termux-code.mjs" "\$@"
LAUNCHER
chmod +x "$BIN_DIR/termux-code"

# --- gateway ----------------------------------------------------------------

# A re-run must refresh a stale gateway token: since stateless tokens
# replaced the old stored ones, a config written by an older install holds
# a token that can never validate again, and re-running the install used
# to leave it untouched. When the installer carries a gateway and/or token
# (the site's command always carries both), merge them into the config,
# keeping everything else (model choice, inbox key) intact. The same
# merge carries Bro: TERMUX_CODE_BRO_URL points the phone at Jay's own
# uncensored gateway (tunnel URL or Render URL) and TERMUX_CODE_BRO_CODE
# saves its access code when one is set. Neither is ever printed.
if [ -n "${TERMUX_CODE_GATEWAY:-}" ] || [ -n "${TERMUX_CODE_TOKEN:-}" ] || [ -n "${TERMUX_CODE_BRO_URL:-}" ] || [ -n "${TERMUX_CODE_BRO_CODE:-}" ]; then
  CONFIG_FILE="$CONFIG" node -e '
    const fs = require("node:fs");
    const path = require("node:path");
    const file = process.env.CONFIG_FILE;
    let cfg = {};
    try { cfg = JSON.parse(fs.readFileSync(file, "utf8")); } catch {}
    if (process.env.TERMUX_CODE_GATEWAY) cfg.gateway = process.env.TERMUX_CODE_GATEWAY;
    if (process.env.TERMUX_CODE_TOKEN) cfg.gatewayToken = process.env.TERMUX_CODE_TOKEN;
    if (process.env.TERMUX_CODE_BRO_URL) cfg.broBaseUrl = process.env.TERMUX_CODE_BRO_URL;
    if (process.env.TERMUX_CODE_BRO_CODE) cfg.broAccessCode = process.env.TERMUX_CODE_BRO_CODE;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(cfg, null, 2) + "\n");
    fs.chmodSync(file, 0o600);
  '
  say "Saved gateway to $CONFIG"
elif [ ! -f "$CONFIG" ]; then
  DEFAULT_GATEWAY="${TERMUX_CODE_GATEWAY:-}"
  DEFAULT_TOKEN="${TERMUX_CODE_TOKEN:-}"
  if [ -t 0 ] && [ -z "$DEFAULT_GATEWAY" ]; then
    printf '\033[38;5;179m›\033[0m Deployment URL that holds your keys (enter to skip): '
    read -r DEFAULT_GATEWAY </dev/tty || DEFAULT_GATEWAY=""
  fi
  if [ -n "$DEFAULT_GATEWAY" ]; then
    # The deployment is owner-gated: the gateway token (minted on its
    # landing page after GitHub sign-in) is what lets this phone in as the owner.
    # Built with node, not printf: a quote or backslash in the URL or token
    # used to produce invalid JSON, and loadConfig then silently fell back
    # to no gateway at all.
    CONFIG_FILE="$CONFIG" DEFAULT_GATEWAY="$DEFAULT_GATEWAY" DEFAULT_TOKEN="$DEFAULT_TOKEN" node -e '
      const fs = require("node:fs");
      const file = process.env.CONFIG_FILE;
      let cfg = {};
      try { cfg = JSON.parse(fs.readFileSync(file, "utf8")); } catch {}
      if (process.env.DEFAULT_GATEWAY) cfg.gateway = process.env.DEFAULT_GATEWAY;
      if (process.env.DEFAULT_TOKEN) cfg.gatewayToken = process.env.DEFAULT_TOKEN;
      fs.mkdirSync(require("node:path").dirname(file), { recursive: true });
      fs.writeFileSync(file, JSON.stringify(cfg, null, 2) + "\n");
      fs.chmodSync(file, 0o600);
    '
    say "Saved gateway to $CONFIG"
  else
    printf '{}\n' > "$CONFIG"
    chmod 600 "$CONFIG"
    say "No gateway set. Add one later with /gateway inside the CLI."
  fi
fi

# --- phone capabilities ------------------------------------------------------
# The CLI alone cannot touch Android features. Report exactly what is
# missing with the exact fix; never fail the install over an optional
# phone piece, and never install packages without saying so.
if command -v termux-battery-status >/dev/null 2>&1; then
  say "termux-api package found (device/phone tools can run)."
else
  warn "termux-api package missing: device/phone tools will not work yet."
  warn "Fix 1: install the Termux:API app from the SAME source as Termux (F-Droid or Play, they must match), open it once."
  warn "Fix 2: run: pkg install -y termux-api"
  warn "Then grant permissions: Android Settings > Apps > Termux:API > Permissions."
fi
if [ -d "$HOME_DIR/storage" ]; then
  say "Shared storage linked (~/storage)."
else
  warn "Shared storage not linked. Fix: run termux-setup-storage and tap Allow."
fi
if command -v rish >/dev/null 2>&1 || [ -x "$HOME_DIR/rish" ]; then
  say "rish found (phone_control can see/tap other apps once Shizuku is started)."
else
  warn "Shizuku/rish not set up: phone_control (see/tap other apps) is unavailable."
  warn "Fix: install Shizuku, pair via Wireless debugging, tap Start, export rish"
  warn "  (Shizuku > Use Shizuku in terminal apps > Export files), then run /doctor"
  warn "  inside termux-code for the exact step-by-step."
fi
command -v adb >/dev/null 2>&1 || warn "Optional fallback: pkg install -y android-tools (self-ADB instead of Shizuku)."
command -v chromium >/dev/null 2>&1 || warn "Optional: pkg install -y chromium (lets the browser tool click/type)."

say "Installed. cd into a project and run: termux-code"
say "Run /doctor inside it to check phone setup with exact fix lines."
