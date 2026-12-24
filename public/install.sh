#!/data/data/com.termux/files/usr/bin/env bash
# termux-code installer
#
#   curl -fsSL https://<your-deployment>/install.sh | bash
#
# Atomic install: the new copy is downloaded into a staging directory,
# verified (required files present, --version and --help smoke-run from
# staging), and only then swapped into ~/.termux-code/app. A failed or
# interrupted download/update never touches the working install. The
# launcher self-heals: if a required file is missing or truncated it
# says so plainly and reinstalls instead of dying with a raw Node stack.
# No npm install: the CLI has no dependencies.
#
# Truncation guard: everything lives in main() and main is called
# on the last line, so a curl download cut off mid-script runs
# nothing at all instead of executing a partial installer.
main() {

set -uo pipefail

REPO="${TERMUX_CODE_REPO:-https://github.com/jaykk99/termux-code.git}"
# Repo override is a supply-chain surface: reject transport-command
# and option injection shapes always; pinned mode requires the
# canonical repo (local-repo tests run unpinned).
case "$REPO" in
  -*|ext::*|fd::*) echo "Refusing unsafe TERMUX_CODE_REPO." >&2; exit 1 ;;
esac
if [ -n "${TERMUX_CODE_REF:-}" ] && [ "$REPO" != "https://github.com/jaykk99/termux-code.git" ]; then
  echo "Pinned update requires the canonical repo." >&2; exit 1
fi
HOME_DIR="${HOME:?HOME is not set}"
BASE="$HOME_DIR/.termux-code"
DEST="$BASE/app"
CONFIG="$BASE/config.json"
BIN_DIR="${PREFIX:-/usr/local}/bin"
STAGE="$BASE/.app-staging.$$"
OLD="$BASE/.app-old.$$"
SWAPPED=0
LOCK="$BASE/.update-lock"
LOCK_HELD=0

say()  { printf '\033[38;5;179m ›\033[0m %s\n' "$1"; }
warn() { printf '\033[38;5;174m›\033[0m %s\n' "$1" >&2; }

cleanup() {
  # Never leave staging behind; if the swap died halfway and the old
  # install is parked with nothing in its place, put it back.
  rm -rf "$STAGE"
  if [ "$LOCK_HELD" = "1" ]; then rm -rf "$LOCK"; fi
  if [ "$SWAPPED" != "1" ] && [ -d "$OLD" ] && [ ! -d "$DEST" ]; then
    mv "$OLD" "$DEST" 2>/dev/null || true
  fi
}
trap cleanup EXIT

fail_keep_old() {
  warn "$1"
  if [ -d "$DEST" ]; then
    warn "Your existing install was not touched and should still run: termux-code"
  else
    warn "Nothing was installed. Check your connection and run the install command again."
  fi
  exit 1
}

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

# --- fetch into staging ------------------------------------------------------
# Always a fresh shallow clone into staging, never a pull into the live
# tree: an interrupted pull or clone used to leave a half-written app
# behind (missing lib files, raw ERR_MODULE_NOT_FOUND on launch).

mkdir -p "$BASE"
# One update at a time: two /update sessions used to delete each
# other's staging (glob rm) and race the swap. mkdir is atomic;
# a lock older than 10 minutes is stale (killed phone) and broken.
if ! mkdir "$LOCK" 2>/dev/null; then
  lock_age=$(( $(date +%s) - $(stat -c %Y "$LOCK" 2>/dev/null || stat -f %m "$LOCK" 2>/dev/null || echo 0) ))
  if [ "$lock_age" -gt 600 ]; then
    rm -rf "$LOCK"
    mkdir "$LOCK" 2>/dev/null || fail_keep_old "Another update is already running. Wait for it, then try /update again."
  else
    fail_keep_old "Another update is already running. Wait for it, then try /update again."
  fi
fi
LOCK_HELD=1
printf '%s\n' "$$" > "$LOCK/pid" 2>/dev/null || true
# Recover from a previous run killed mid-swap (phone died, process
# killed): if the live app is gone but a parked old copy remains, put
# it back before doing anything else. Stale staging dirs are junk.
if [ ! -d "$DEST" ]; then
  for parked in "$BASE"/.app-old.*; do
    if [ -d "$parked" ]; then
      mv "$parked" "$DEST" && say "Restored the previous install from an interrupted update."
      break
    fi
  done
fi
rm -rf "$STAGE" "$OLD" "$BASE"/.app-staging.*

if [ -d "$DEST" ]; then
  say "Downloading the update (your current install stays live until it checks out)."
else
  say "Downloading termux-code."
fi

clone_once() {
  if command -v timeout >/dev/null 2>&1; then
    timeout 180 git clone --depth 1 --quiet "$REPO" "$STAGE"
  else
    git clone --depth 1 --quiet "$REPO" "$STAGE"
  fi
}
if ! clone_once; then
  rm -rf "$STAGE"
  say "Download stalled or failed; retrying once."
  if ! clone_once; then
    fail_keep_old "Download failed or was interrupted."
  fi
fi

# Pinned ref (/update): script and code must be the same commit.
# A moving main between ls-remote and clone must not swap in a
# different build than the installer that was verified.
REF="${TERMUX_CODE_REF:-}"
if [ -n "$REF" ]; then
  case "$REF" in
    *[!a-f0-9]*|'') fail_keep_old "Pinned update ref is not a commit sha." ;;
  esac
  if [ "${#REF}" -ne 40 ]; then fail_keep_old "Pinned update ref is not a commit sha."; fi
  if ! git -C "$STAGE" fetch --depth 1 --quiet origin "$REF" 2>/dev/null; then
    fail_keep_old "Could not fetch the pinned update commit."
  fi
  git -C "$STAGE" checkout --quiet --detach FETCH_HEAD 2>/dev/null || fail_keep_old "Could not check out the pinned update commit."
  HEAD_NOW="$(git -C "$STAGE" rev-parse HEAD 2>/dev/null || true)"
  if [ "$HEAD_NOW" != "$REF" ]; then
    fail_keep_old "Downloaded copy does not match the pinned update commit."
  fi
fi

# --- verify staging ----------------------------------------------------------

for required in bin/termux-code.mjs lib/tools.mjs package.json; do
  if [ ! -s "$STAGE/$required" ]; then
    fail_keep_old "Downloaded copy is incomplete (missing $required)."
  fi
done

# Manifest of every runtime file with size + sha256. Size alone
# passed same-size corruption (bit flip, wrong file swapped in);
# the launcher hashes before each start, so a missing, truncated
# or altered module is caught and repaired instead of surfacing
# as a Node stack trace or silently running wrong code.
if ! STAGE_DIR="$STAGE" node -e '
  const fs = require("node:fs");
  const path = require("node:path");
  const crypto = require("node:crypto");
  const root = process.env.STAGE_DIR;
  const files = [];
  const walk = (rel) => {
    for (const e of fs.readdirSync(path.join(root, rel), { withFileTypes: true })) {
      const child = rel + "/" + e.name;
      if (e.isDirectory()) walk(child);
      else if (e.isFile() && child.endsWith(".mjs")) files.push(child);
    }
  };
  walk("bin"); walk("lib");
  files.sort();
  const lines = files.map((rel) => {
    const body = fs.readFileSync(path.join(root, rel));
    const hash = crypto.createHash("sha256").update(body).digest("hex");
    return body.length + " " + hash + " " + rel;
  });
  fs.writeFileSync(path.join(root, ".install-manifest"), lines.join("\n") + "\n");
'; then
  fail_keep_old "Could not verify the downloaded copy."
fi
if [ ! -s "$STAGE/.install-manifest" ]; then
  fail_keep_old "Downloaded copy is incomplete (no runtime files found)."
fi

# Build stamp: commit + install date, shown at startup, --version
# and /doctor so a stale install is visible instead of silent.
BUILD_COMMIT="$(git -C "$STAGE" rev-parse HEAD 2>/dev/null || true)"
BUILD_DATE="$(date -u +%Y-%m-%dT%H:%M:%SZ 2>/dev/null || true)"
printf '{"commit":"%s","installedAt":"%s"}\n' "$BUILD_COMMIT" "$BUILD_DATE" > "$STAGE/.build-info.json"

# Smoke-run from staging with an isolated HOME so a broken copy fails
# here, before the swap, and never touches real config or sessions.
SMOKE_HOME="$STAGE/.smoke-home"
mkdir -p "$SMOKE_HOME"
smoke() {
  if command -v timeout >/dev/null 2>&1; then
    HOME="$SMOKE_HOME" timeout 60 node "$STAGE/bin/termux-code.mjs" "$1" </dev/null 2>&1
  else
    HOME="$SMOKE_HOME" node "$STAGE/bin/termux-code.mjs" "$1" </dev/null 2>&1
  fi
}
VERSION_OUT="$(smoke --version)" || fail_keep_old "Downloaded copy failed its startup check (--version)."
case "$VERSION_OUT" in
  *termux-code*) ;;
  *) fail_keep_old "Downloaded copy failed its startup check (--version)." ;;
esac
smoke --help >/dev/null || fail_keep_old "Downloaded copy failed its startup check (--help)."
rm -rf "$SMOKE_HOME"

# --- atomic swap -------------------------------------------------------------
# Same filesystem, so each mv is a rename. Old install is parked until
# the new one is in place; cleanup restores it if anything dies between.

if [ -d "$DEST" ]; then
  mv "$DEST" "$OLD" || fail_keep_old "Could not set the old install aside."
fi
if ! mv "$STAGE" "$DEST"; then
  fail_keep_old "Could not move the new install into place."
fi
SWAPPED=1
# Keep the previous build for hot-update rollback: if the new build
# crashes on start in a running session, it swaps app-prev back and
# resumes instead of closing the session.
if [ -d "$OLD" ]; then
  rm -rf "$BASE/app-prev"
  mv "$OLD" "$BASE/app-prev" 2>/dev/null || rm -rf "$OLD"
fi
say "Installed $VERSION_OUT."

# --- launcher (self-healing) -------------------------------------------------
# Written to a temp name and renamed, so an interrupted write cannot
# leave a half-written launcher. Before every start it verifies the
# manifest; a missing/truncated file triggers one plain-language
# auto-repair reinstall, never a raw Node stack.

mkdir -p "$BIN_DIR"
launcher_bash="$(type -P bash)"
LAUNCHER_TMP="$BIN_DIR/.termux-code-launcher.$$"
cat > "$LAUNCHER_TMP" <<LAUNCHER
#!$launcher_bash
# termux-code launcher. Verifies the install before starting; repairs
# itself once if a required file is missing or incomplete.
APP="$DEST"
INSTALL_URL="\${TERMUX_CODE_INSTALL_URL:-https://termux-code.pages.dev/install.sh}"

if ! command -v node >/dev/null 2>&1; then
  echo "termux-code needs Node. Run: pkg install nodejs git" >&2
  exit 1
fi

broken=""
if [ ! -f "\$APP/.install-manifest" ]; then
  broken=".install-manifest"
else
  broken="\$(APP="\$APP" node -e '
    const fs = require("node:fs");
    const path = require("node:path");
    const cp = require("node:child_process");
    const app = process.env.APP;
    const manifestPath = path.join(app, ".install-manifest");
    const crypto = require("node:crypto");
    const sizeBroken = () => {
      let lines = [];
      try { lines = fs.readFileSync(manifestPath, "utf8").split("\n"); }
      catch { return ".install-manifest"; }
      for (const line of lines) {
        // New format: "<size> <sha256> <rel>". Old size-only
        // manifests from earlier installs still verify by size.
        const hashed = line.match(/^(\d+) ([0-9a-f]{64}) (.+)$/);
        const m = hashed || line.match(/^(\d+) (.+)$/);
        if (!m) continue;
        const rel = hashed ? m[3] : m[2];
        try {
          const body = fs.readFileSync(path.join(app, rel));
          if (body.length !== Number(m[1])) return rel;
          if (hashed && crypto.createHash("sha256").update(body).digest("hex") !== m[2]) return rel;
        } catch { return rel; }
      }
      return "";
    };
    let broken = sizeBroken();
    if (broken) {
      // A git pull in the app dir leaves the old manifest behind. When the
      // working tree matches git HEAD, refresh the manifest and start normally.
      let clean = false;
      try {
        const head = cp.execFileSync("git", ["-C", app, "rev-parse", "HEAD"], { stdio: ["ignore", "pipe", "ignore"] }).toString().trim();
        const status = cp.execFileSync("git", ["-C", app, "status", "--porcelain", "--", "bin", "lib"], { stdio: ["ignore", "pipe", "ignore"] }).toString().trim();
        clean = Boolean(head) && status === "";
      } catch { clean = false; }
      if (clean) {
        const files = [];
        const walk = (rel) => {
          let entries = [];
          try { entries = fs.readdirSync(path.join(app, rel), { withFileTypes: true }); } catch { return; }
          for (const e of entries) {
            const child = rel + "/" + e.name;
            if (e.isDirectory()) walk(child);
            else if (e.isFile() && child.endsWith(".mjs")) files.push(child);
          }
        };
        walk("bin"); walk("lib");
        files.sort();
        const lines = files.map((rel) => {
          const body = fs.readFileSync(path.join(app, rel));
          return body.length + " " + crypto.createHash("sha256").update(body).digest("hex") + " " + rel;
        });
        if (lines.length) {
          try { fs.writeFileSync(manifestPath, lines.join("\n") + "\n"); broken = ""; } catch {}
        }
      }
    }
    if (broken) console.log(broken);
  ' 2>/dev/null)"
fi

if [ -n "\$broken" ]; then
  if [ -n "\${TERMUX_CODE_REPAIR_TRIED:-}" ] || ! command -v curl >/dev/null 2>&1; then
    echo "termux-code install is damaged (missing or incomplete: \$broken)." >&2
    echo "Fix: run the installer again: curl -fsSL \$INSTALL_URL | bash" >&2
    echo "Repair it with: curl -fsSL \$INSTALL_URL | bash" >&2
    exit 1
  fi
  echo "termux-code install is damaged (missing or incomplete: \$broken). Repairing..." >&2
  REPAIR_TMP="\$(mktemp 2>/dev/null || echo /tmp/tc-repair-\$\$.sh)"
  if curl -fsSL "\$INSTALL_URL" -o "\$REPAIR_TMP" && [ -s "\$REPAIR_TMP" ] && head -1 "\$REPAIR_TMP" | grep -q bash && tail -2 "\$REPAIR_TMP" | grep -q '^main ' && TERMUX_CODE_REPAIR_TRIED=1 bash "\$REPAIR_TMP" && [ -f "\$APP/bin/termux-code.mjs" ] && [ -f "\$APP/lib/tools.mjs" ]; then
    rm -f "\$REPAIR_TMP"
    exec node "\$APP/bin/termux-code.mjs" "\$@"
  fi
  rm -f "\$REPAIR_TMP"
  echo "Repair did not finish. Run it manually: curl -fsSL \$INSTALL_URL | bash" >&2
  exit 1
fi

# Supervisor: a crash-shaped exit (SIGHUP/SIGTERM/OOM/abort) restarts
# the session a bounded number of times and queues "continue" so the
# task resumes without reprompting. Clean exits and plain errors pass
# straight through. TERMUX_CODE_NO_SUPERVISOR=1 disables.
if [ -n "\${TERMUX_CODE_NO_SUPERVISOR:-}" ]; then
  exec node "\$APP/bin/termux-code.mjs" "\$@"
fi
restarts=0
while :; do
  node "\$APP/bin/termux-code.mjs" "\$@"
  status=\$?
  case "\$status" in
    129|134|137|139|143) ;;
    *) exit "\$status" ;;
  esac
  restarts=\$((restarts + 1))
  if [ "\$restarts" -gt 3 ]; then
    echo "termux-code crashed repeatedly (exit \$status); stopping instead of looping. Checkpoint kept; relaunch resumes your task." >&2
    exit "\$status"
  fi
  echo "termux-code session closed (exit \$status); restarting and resuming your task (\$restarts/3)..." >&2
  TERMUX_CODE_RESUME=1
  export TERMUX_CODE_RESUME
  sleep 1
done
LAUNCHER
chmod +x "$LAUNCHER_TMP"
mv "$LAUNCHER_TMP" "$BIN_DIR/termux-code"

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
# Auto-run the missing phone pieces now (chromium, android-tools adb wireless); one short
# line per action. A failure never fails the install and never loops.
if [ -f "$DEST/lib/phone-auto-setup.mjs" ] && command -v node >/dev/null 2>&1; then
  PHONE_AUTO="$DEST/lib/phone-auto-setup.mjs" node --input-type=module -e '
    try {
      const { autoSetupPhone } = await import(process.env.PHONE_AUTO);
      await autoSetupPhone({ onLine: (line) => console.log("  " + line) });
    } catch {}
  ' || true
fi
if command -v termux-battery-status >/dev/null 2>&1; then
  say "termux-api package found (device/phone tools can run)."
else
  warn "termux-api package missing: install the Termux:API app from the same source as Termux, then run pkg install -y termux-api."
fi
if [ -d "$HOME_DIR/storage" ]; then
  say "Shared storage linked (~/storage)."
else
  warn "Shared storage not linked; run termux-setup-storage and tap Allow."
fi
if command -v adb >/dev/null 2>&1; then
  say "adb found (phone_control uses wireless debugging; no extra app needed)."
else
  say "android-tools/adb setup runs automatically when termux-code starts (or run /doctor)."
fi
command -v chromium >/dev/null 2>&1 || say "Chromium setup runs automatically when termux-code starts (or run /doctor)."

say "Installed. cd into a project and run: termux-code"
say "Run /doctor inside it to check phone setup with exact fix lines."
}
main "$@"
