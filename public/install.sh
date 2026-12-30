#!/data/data/com.termux/files/usr/bin/env bash
# termux-code installer
#
#   curl -fsSL https://<your-deployment>/install.sh | bash
#
# Atomic install: updates fetch only the delta into a cached bare
# repo (~/.termux-code/.repo-cache.git, depth 1, pruned, size-capped;
# missing/corrupt cache falls back to a fresh clone that reseeds it),
# the new copy is checked out into a staging directory,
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
CACHE="$BASE/.repo-cache.git"
CACHE_TMP="$BASE/.repo-cache.tmp.$$"
FAILED_MARKER="$BASE/.update-failed"
REF="${TERMUX_CODE_REF:-}"
SWAPPED=0
LOCK="$BASE/.update-lock"
LOCK_HELD=0
LOCK_NONCE="$$-$(date +%s 2>/dev/null || echo 0)-$RANDOM"

say()  { printf '\033[38;5;179m ›\033[0m %s\n' "$1"; }
warn() { printf '\033[38;5;174m›\033[0m %s\n' "$1" >&2; }

release_lock() {
  if [ "$LOCK_HELD" = "1" ]; then
    # Rename aside, verify nonce there, delete only that path:
    # check-then-rm could delete a replacement holder lock.
    if mv "$LOCK" "$LOCK.release.$$" 2>/dev/null; then
      if [ "$(cat "$LOCK.release.$$/nonce" 2>/dev/null || true)" = "$LOCK_NONCE" ]; then
        rm -rf "$LOCK.release.$$"
      else
        mv "$LOCK.release.$$" "$LOCK" 2>/dev/null || true
      fi
    fi
  fi
  LOCK_HELD=0
}
cleanup() {
  rm -rf "$STAGE"
  release_lock
  if [ "$SWAPPED" != "1" ] && [ -d "$OLD" ] && [ ! -d "$DEST" ]; then
    mv "$OLD" "$DEST" 2>/dev/null || true
  fi
}
trap cleanup EXIT

mark_failed() {
  mkdir -p "$BASE" 2>/dev/null || return 0
  printf '%s %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ 2>/dev/null || echo unknown-time)" "$1" > "$FAILED_MARKER.tmp.$$" 2>/dev/null \
    && mv "$FAILED_MARKER.tmp.$$" "$FAILED_MARKER" 2>/dev/null || rm -f "$FAILED_MARKER.tmp.$$"
}
fail_post_swap() {
  mark_failed "$1"
  warn "$1"
  warn "The new build is already on disk at $DEST and the previous build is at $BASE/app-prev."
  warn "Recovery: run the installer again, or move app-prev back over app."
  exit 1
}
fail_keep_old() {
  mark_failed "$1"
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
lock_write_owner() {
  printf '%s\n' "$$" > "$LOCK/pid" 2>/dev/null || return 1
  printf '%s\n' "$LOCK_NONCE" > "$LOCK/nonce" 2>/dev/null || return 1
  printf '{"pid":%s,"nonce":"%s"}\n' "$$" "$LOCK_NONCE" > "$LOCK/owner.json" 2>/dev/null || return 1
  [ "$(cat "$LOCK/nonce" 2>/dev/null || true)" = "$LOCK_NONCE" ] || return 1
  LOCK_HELD=1
  return 0
}
acquire_lock() {
  if mkdir "$LOCK" 2>/dev/null; then
    if lock_write_owner; then return 0; fi
    rm -rf "$LOCK"
    return 1
  fi
  waited=0
  while [ "$waited" -lt 50 ]; do
    lock_pid="$(cat "$LOCK/pid" 2>/dev/null || true)"
    case "$lock_pid" in ''|*[!0-9]*) lock_pid="" ;; esac
    if [ -n "$lock_pid" ]; then break; fi
    if [ ! -d "$LOCK" ]; then
      if mkdir "$LOCK" 2>/dev/null; then
        if lock_write_owner; then return 0; fi
        rm -rf "$LOCK"
      fi
      return 1
    fi
    lock_mtime="$(stat -c %Y "$LOCK" 2>/dev/null || stat -f %m "$LOCK" 2>/dev/null || echo 0)"
    now_s="$(date +%s 2>/dev/null || echo 0)"
    if [ "$lock_mtime" -gt 0 ] && [ "$now_s" -gt 0 ] && [ $((now_s - lock_mtime)) -gt 5 ]; then break; fi
    sleep 0.1 2>/dev/null || sleep 1
    waited=$((waited + 1))
  done
  lock_pid="$(cat "$LOCK/pid" 2>/dev/null || true)"
  case "$lock_pid" in ''|*[!0-9]*) lock_pid="" ;; esac
  if [ -n "$lock_pid" ] && kill -0 "$lock_pid" 2>/dev/null; then
    return 1
  fi
  if mv "$LOCK" "$LOCK.dead.$$" 2>/dev/null; then
    stolen_pid="$(cat "$LOCK.dead.$$/pid" 2>/dev/null || true)"
    case "$stolen_pid" in ''|*[!0-9]*) stolen_pid="" ;; esac
    if [ -n "$stolen_pid" ] && [ "$stolen_pid" != "$$" ] && kill -0 "$stolen_pid" 2>/dev/null; then
      mv "$LOCK.dead.$$" "$LOCK" 2>/dev/null || true
      return 1
    fi
    rm -rf "$LOCK.dead.$$"
    if mkdir "$LOCK" 2>/dev/null; then
      if lock_write_owner; then return 0; fi
      rm -rf "$LOCK"
    fi
  fi
  return 1
}
if ! acquire_lock; then
  fail_keep_old "Another update is already running. Wait for it, then try /update again."
fi
# Recover from a previous run killed mid-swap (phone died, process
# killed): if the live app is gone but a parked old copy remains, put
# it back before doing anything else. Stale staging dirs are junk.
if [ ! -d "$DEST" ]; then
  for parked in "$BASE"/.app-old.* "$BASE/app-prev"; do
    if [ -d "$parked" ]; then
      mv "$parked" "$DEST" && say "Restored the previous install from an interrupted update."
      break
    fi
  done
fi
if [ -d "$DEST" ] && [ ! -d "$BASE/app-prev" ]; then
  for parked in "$BASE"/.app-old.*; do
    if [ -d "$parked" ]; then mv "$parked" "$BASE/app-prev" 2>/dev/null || true; break; fi
  done
fi
rm -rf "$STAGE" "$OLD" "$BASE"/.app-staging.*

if [ -d "$DEST" ]; then
  say "Downloading the update (your current install stays live until it checks out)."
else
  say "Downloading termux-code."
fi

# Pinned ref (/update): script and code must be the same commit.
# Validate shape before any download so a bad ref costs no data.
if [ -n "$REF" ]; then
  case "$REF" in
    *[!a-f0-9]*|'') fail_keep_old "Pinned update ref is not a commit sha." ;;
  esac
  if [ "${#REF}" -ne 40 ]; then fail_keep_old "Pinned update ref is not a commit sha."; fi
fi

# Cached bare repo: a fresh depth-1 clone of the whole tree on every
# update (plus a second pinned fetch, and a from-zero reclone on
# retry) doubled phone data and stall time. Instead fetch --depth 1
# into $CACHE: git negotiates against objects already cached, so
# only the delta crosses the network, and a retry resumes against
# the same cache instead of starting over. Staging is then a local
# file:// clone of the cache (objects copied, no alternates, so the
# swapped-in app is self-contained for offline rollback). Missing or
# corrupt cache falls back to the old fresh clone, which reseeds
# the cache after it verifies. Pinned mode fetches the pinned sha
# into the cache once; there is no clone-then-fetch-again.
NEED_SEED=0
EXPECTED_SHA="$REF"
cache_git() { git -c core.hooksPath=/dev/null -c protocol.file.allow=always --git-dir="$CACHE" "$@"; }
cache_branch() { cache_git symbolic-ref --short -q HEAD 2>/dev/null || true; }
cache_valid() {
  [ -d "$CACHE/objects" ] && [ -f "$CACHE/HEAD" ] || return 1
  [ "$(cache_git rev-parse --is-bare-repository 2>/dev/null || true)" = "true" ] || return 1
  [ "$(cache_git remote get-url origin 2>/dev/null || true)" = "$REPO" ] || return 1
  branch="$(cache_branch)"
  [ -n "$branch" ] || return 1
  cache_git rev-parse --verify -q "refs/heads/$branch^{commit}" >/dev/null 2>&1 || return 1
  cache_git fsck --connectivity-only --no-progress >/dev/null 2>&1 || return 1
  return 0
}
timed() {
  secs="$1"; shift
  if command -v timeout >/dev/null 2>&1; then timeout "$secs" "$@"; else "$@"; fi
}
cache_fetch_once() {
  if [ -n "$REF" ]; then
    timed 120 git -c core.hooksPath=/dev/null --git-dir="$CACHE" fetch --depth 1 --quiet origin "$REF" 2>/dev/null || return 1
    cache_git update-ref refs/termux-code/current "$REF" 2>/dev/null || return 1
  else
    timed 120 git -c core.hooksPath=/dev/null --git-dir="$CACHE" fetch --depth 1 --quiet origin "+refs/heads/$CACHE_BRANCH:refs/heads/$CACHE_BRANCH" 2>/dev/null || return 1
    EXPECTED_SHA="$(cache_git rev-parse "refs/heads/$CACHE_BRANCH" 2>/dev/null || true)"
    [ -n "$EXPECTED_SHA" ] || return 1
    cache_git update-ref refs/termux-code/current "$EXPECTED_SHA" 2>/dev/null || return 1
  fi
  return 0
}
staging_from_cache() {
  rm -rf "$STAGE"
  timed 60 git -c core.hooksPath=/dev/null -c protocol.file.allow=always clone --depth 1 --quiet "file://$CACHE" "$STAGE" 2>/dev/null || return 1
  git -C "$STAGE" remote set-url origin "$REPO" 2>/dev/null || return 1
  if [ -n "$REF" ]; then
    timed 60 git -c protocol.file.allow=always -C "$STAGE" fetch --depth 1 --quiet "file://$CACHE" "$REF" 2>/dev/null || return 1
    git -C "$STAGE" checkout --quiet --detach FETCH_HEAD 2>/dev/null || return 1
  fi
  return 0
}
fresh_clone_staging() {
  clone_once() { timed 120 git clone --depth 1 --quiet "$REPO" "$STAGE"; }
  if ! clone_once; then
    rm -rf "$STAGE"
    say "Download stalled or failed; retrying once."
    if ! clone_once; then
      fail_keep_old "Download failed or was interrupted."
    fi
  fi
  if [ -n "$REF" ]; then
    pinned_fetch() { timed 60 git -C "$STAGE" fetch --depth 1 --quiet origin "$REF" 2>/dev/null; }
    if ! pinned_fetch && ! pinned_fetch; then
      fail_keep_old "Could not fetch the pinned update commit."
    fi
    git -C "$STAGE" checkout --quiet --detach FETCH_HEAD 2>/dev/null || fail_keep_old "Could not check out the pinned update commit."
  else
    EXPECTED_SHA="$(git -C "$STAGE" rev-parse HEAD 2>/dev/null || true)"
  fi
  NEED_SEED=1
}
# Seed/repair the cache from a verified fresh clone. Local copy only,
# swapped in by rename; any failure just leaves the next update to
# fresh-clone again, it never fails this install.
seed_cache() {
  head_sha="$(git -C "$STAGE" rev-parse HEAD 2>/dev/null || true)"
  [ -n "$head_sha" ] || return 1
  git -C "$STAGE" update-ref refs/termux-code/current "$head_sha" 2>/dev/null || return 1
  rm -rf "$CACHE_TMP"
  timed 60 git -c core.hooksPath=/dev/null -c protocol.file.allow=always clone --bare --depth 1 --quiet "file://$STAGE" "$CACHE_TMP" 2>/dev/null || { rm -rf "$CACHE_TMP"; return 1; }
  git --git-dir="$CACHE_TMP" remote set-url origin "$REPO" 2>/dev/null || { rm -rf "$CACHE_TMP"; return 1; }
  branch="$(git -C "$STAGE" symbolic-ref --short -q refs/remotes/origin/HEAD 2>/dev/null || true)"
  branch="${branch#origin/}"
  if [ -z "$branch" ]; then branch="$(git -C "$STAGE" symbolic-ref --short -q HEAD 2>/dev/null || true)"; fi
  if [ -n "$branch" ] && git --git-dir="$CACHE_TMP" rev-parse --verify -q "refs/heads/$branch^{commit}" >/dev/null 2>&1; then
    git --git-dir="$CACHE_TMP" symbolic-ref HEAD "refs/heads/$branch" 2>/dev/null || { rm -rf "$CACHE_TMP"; return 1; }
  fi
  git --git-dir="$CACHE_TMP" update-ref refs/termux-code/current "$head_sha" 2>/dev/null || { rm -rf "$CACHE_TMP"; return 1; }
  rm -rf "$BASE/.repo-cache.old.$$"
  if [ -d "$CACHE" ]; then mv "$CACHE" "$BASE/.repo-cache.old.$$" 2>/dev/null || { rm -rf "$CACHE_TMP"; return 1; }; fi
  if ! mv "$CACHE_TMP" "$CACHE" 2>/dev/null; then
    if [ -d "$BASE/.repo-cache.old.$$" ]; then mv "$BASE/.repo-cache.old.$$" "$CACHE" 2>/dev/null || true; fi
    rm -rf "$CACHE_TMP"
    return 1
  fi
  rm -rf "$BASE/.repo-cache.old.$$"
  return 0
}
# Bounded cache: depth-1 tips only (branch + current), reflogs
# expired, unreachable objects pruned, stale tmp/old dirs dropped,
# and a hard size cap past which the cache is dropped and reseeded
# by the next update's fresh clone.
prune_cache() {
  rm -rf "$BASE"/.repo-cache.tmp.* "$BASE"/.repo-cache.old.* 2>/dev/null || true
  [ -d "$CACHE" ] || return 0
  for stale_ref in $(cache_git for-each-ref --format='%(refname)' refs/termux-code/ 2>/dev/null); do
    if [ "$stale_ref" != "refs/termux-code/current" ]; then
      cache_git update-ref -d "$stale_ref" 2>/dev/null || true
    fi
  done
  cache_git reflog expire --expire=now --all 2>/dev/null || true
  cache_git gc --prune=now --quiet 2>/dev/null || true
  cache_kb="$(du -sk "$CACHE" 2>/dev/null | awk '{print $1}')"
  case "$cache_kb" in ''|*[!0-9]*) cache_kb=0 ;; esac
  if [ "$cache_kb" -gt 524288 ]; then
    rm -rf "$CACHE"
    warn "Update cache grew past its size cap and was cleared; the next update downloads fresh once."
  fi
  return 0
}

if cache_valid; then
  CACHE_BRANCH="$(cache_branch)"
  if ! cache_fetch_once; then
    say "Download stalled or failed; retrying once (resuming from the update cache)."
    if ! cache_fetch_once; then
      if cache_valid; then
        fail_keep_old "Download failed or was interrupted."
      fi
      say "Update cache is damaged; downloading a fresh copy."
      fresh_clone_staging
    fi
  fi
  if [ "$NEED_SEED" != "1" ] && ! staging_from_cache; then
    say "Update cache is damaged; downloading a fresh copy."
    rm -rf "$STAGE"
    fresh_clone_staging
  fi
else
  fresh_clone_staging
fi
if [ -n "$EXPECTED_SHA" ]; then
  HEAD_NOW="$(git -C "$STAGE" rev-parse HEAD 2>/dev/null || true)"
  if [ "$HEAD_NOW" != "$EXPECTED_SHA" ]; then
    fail_keep_old "Downloaded copy does not match the pinned update commit."
  fi
fi

# --- verify staging ----------------------------------------------------------

for required in bin/termux-code.mjs lib/tools.mjs package.json; do
  if [ ! -s "$STAGE/$required" ]; then
    fail_keep_old "Downloaded copy is incomplete (missing $required)."
  fi
done

# Build stamp first so the manifest can hash it too.
BUILD_COMMIT="$(git -C "$STAGE" rev-parse HEAD 2>/dev/null || true)"
BUILD_DATE="$(date -u +%Y-%m-%dT%H:%M:%SZ 2>/dev/null || true)"
printf '{"commit":"%s","installedAt":"%s"}\n' "$BUILD_COMMIT" "$BUILD_DATE" > "$STAGE/.build-info.json" || fail_keep_old "Could not stamp the downloaded copy."

# Manifest v2: every runtime file (bin/lib all types + package.json
# + stamp), size + sha256, header count + digest of the body.
# Strict: empty/truncated/malformed/duplicate/extra all fail in the
# launcher instead of passing silently. Symlinks are refused.
if ! STAGE_DIR="$STAGE" node -e '
  const fs = require("node:fs");
  const path = require("node:path");
  const crypto = require("node:crypto");
  const root = process.env.STAGE_DIR;
  const files = ["package.json", ".build-info.json"];
  const walk = (rel) => {
    for (const e of fs.readdirSync(path.join(root, rel), { withFileTypes: true })) {
      const child = rel + "/" + e.name;
      if (e.isSymbolicLink()) { console.error("symlink in staging: " + child); process.exit(1); }
      if (e.isDirectory()) { if (e.name !== "__pycache__") walk(child); }
      else if (e.isFile() && !child.endsWith(".pyc")) files.push(child);
    }
  };
  walk("bin"); walk("lib");
  files.sort();
  const lines = files.map((rel) => {
    const body = fs.readFileSync(path.join(root, rel));
    const hash = crypto.createHash("sha256").update(body).digest("hex");
    return body.length + " " + hash + " " + rel;
  });
  const bodyText = lines.join("\n") + "\n";
  const digest = crypto.createHash("sha256").update(bodyText).digest("hex");
  const fd = fs.openSync(path.join(root, ".install-manifest"), "w", 0o600);
  try { fs.writeFileSync(fd, "# termux-code-manifest v2 count=" + lines.length + " sha256=" + digest + "\n" + bodyText); fs.fsyncSync(fd); }
  finally { fs.closeSync(fd); }
'; then
  fail_keep_old "Could not verify the downloaded copy."
fi
if [ ! -s "$STAGE/.install-manifest" ]; then
  fail_keep_old "Downloaded copy is incomplete (no runtime files found)."
fi

# Build stamp: commit + install date, shown at startup, --version
# and /doctor so a stale install is visible instead of silent.

# Smoke-run from staging with an isolated HOME so a broken copy fails
# here, before the swap, and never touches real config or sessions.
SMOKE_HOME="$STAGE/.smoke-home"
mkdir -p "$SMOKE_HOME"
smoke() {
  if command -v timeout >/dev/null 2>&1; then
    HOME="$SMOKE_HOME" timeout 30 node "$STAGE/bin/termux-code.mjs" "$1" </dev/null 2>&1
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
# Only a copy that passed shape, manifest sha256 and smoke seeds the
# cache, so a bad download never poisons the delta base.
if [ "$NEED_SEED" = "1" ]; then
  seed_cache || warn "Could not save the update cache; the next update downloads fresh once."
fi

# --- atomic swap -------------------------------------------------------------
# Same filesystem, so each mv is a rename. Old install is parked until
# the new one is in place; cleanup restores it if anything dies between.

if [ -d "$DEST" ]; then
  mv "$DEST" "$OLD" || fail_keep_old "Could not set the old install aside."
fi
if [ -e "$DEST" ]; then
  fail_keep_old "Install directory reappeared during update; refusing to nest the new build inside it."
fi
if ! mv "$STAGE" "$DEST"; then
  fail_keep_old "Could not move the new install into place."
fi
SWAPPED=1
# Keep the previous build for hot-update rollback: if the new build
# crashes on start in a running session, it swaps app-prev back and
# resumes instead of closing the session.
if [ -d "$OLD" ]; then
  rm -rf "$BASE/.app-prev-trash.$$"
  if [ -d "$BASE/app-prev" ]; then mv "$BASE/app-prev" "$BASE/.app-prev-trash.$$" 2>/dev/null || true; fi
  if mv "$OLD" "$BASE/app-prev" 2>/dev/null; then
    rm -rf "$BASE/.app-prev-trash.$$"
  else
    warn "Previous build kept at $OLD (could not rotate it to app-prev)."
    if [ ! -d "$BASE/app-prev" ] && [ -d "$BASE/.app-prev-trash.$$" ]; then mv "$BASE/.app-prev-trash.$$" "$BASE/app-prev" 2>/dev/null || true; fi
  fi
fi
BASE_DIR="$BASE" node -e 'try{const fs=require("node:fs");const fd=fs.openSync(process.env.BASE_DIR,"r");fs.fsyncSync(fd);fs.closeSync(fd);}catch{}' 2>/dev/null || true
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

verify_app() {
  APP_DIR="\$1" REFRESH="\${2:-0}" node -e '
    const fs = require("node:fs");
    const path = require("node:path");
    const cp = require("node:child_process");
    const crypto = require("node:crypto");
    const app = process.env.APP_DIR;
    const manifestPath = path.join(app, ".install-manifest");
    const runtimeFiles = () => {
      const files = [];
      for (const extra of ["package.json", ".build-info.json"]) if (fs.existsSync(path.join(app, extra))) files.push(extra);
      const walk = (rel) => {
        let entries = [];
        try { entries = fs.readdirSync(path.join(app, rel), { withFileTypes: true }); } catch { return; }
        for (const e of entries) {
          const child = rel + "/" + e.name;
          if (e.isSymbolicLink()) { files.push(child + " (symlink)"); continue; }
          if (e.isDirectory()) { if (e.name !== "__pycache__") walk(child); }
          else if (e.isFile() && !child.endsWith(".pyc")) files.push(child);
        }
      };
      walk("bin"); walk("lib");
      return files.sort();
    };
    const writeManifest = () => {
      const files = runtimeFiles().filter((f) => !f.endsWith(" (symlink)"));
      const lines = files.map((rel) => {
        const body = fs.readFileSync(path.join(app, rel));
        return body.length + " " + crypto.createHash("sha256").update(body).digest("hex") + " " + rel;
      });
      const bodyText = lines.join("\n") + "\n";
      const digest = crypto.createHash("sha256").update(bodyText).digest("hex");
      const tmp = manifestPath + ".tmp-" + process.pid;
      const fd = fs.openSync(tmp, "w", 0o600);
      try { fs.writeFileSync(fd, "# termux-code-manifest v2 count=" + lines.length + " sha256=" + digest + "\n" + bodyText); fs.fsyncSync(fd); }
      finally { fs.closeSync(fd); }
      fs.renameSync(tmp, manifestPath);
    };
    const verify = () => {
      let text;
      try { text = fs.readFileSync(manifestPath, "utf8"); } catch { return ".install-manifest"; }
      const lines = text.split("\n").filter((l) => l.length);
      if (!lines.length) return ".install-manifest";
      const head = lines[0].match(/^# termux-code-manifest v2 count=(\d+) sha256=([0-9a-f]{64})\$/);
      if (!head) return ".install-manifest";
      const body = lines.slice(1);
      if (body.length !== Number(head[1])) return ".install-manifest";
      if (crypto.createHash("sha256").update(body.join("\n") + "\n").digest("hex") !== head[2]) return ".install-manifest";
      const seen = new Set();
      for (const line of body) {
        const m = line.match(/^(\d+) ([0-9a-f]{64}) (.+)\$/);
        if (!m) return ".install-manifest";
        const rel = m[3];
        if (rel.startsWith("/") || rel.split("/").includes("..") || seen.has(rel)) return ".install-manifest";
        seen.add(rel);
        try {
          const data = fs.readFileSync(path.join(app, rel));
          if (data.length !== Number(m[1])) return rel;
          if (crypto.createHash("sha256").update(data).digest("hex") !== m[2]) return rel;
        } catch { return rel; }
      }
      for (const rel of runtimeFiles()) if (!seen.has(rel)) return rel;
      return "";
    };
    let broken = verify();
    if (broken && process.env.REFRESH === "1") {
      // Git pull left old manifest: refresh only when tree is clean.
      let clean = false;
      try {
        const head = cp.execFileSync("git", ["-C", app, "rev-parse", "HEAD"], { stdio: ["ignore", "pipe", "ignore"] }).toString().trim();
        const status = cp.execFileSync("git", ["-C", app, "status", "--porcelain", "--", "bin", "lib", "package.json"], { stdio: ["ignore", "pipe", "ignore"] }).toString().trim();
        clean = Boolean(head) && status === "";
      } catch { clean = false; }
      if (clean) { try { writeManifest(); broken = verify(); } catch {} }
    }
    console.log(broken ? broken : "OK");
  ' 2>/dev/null
}
BASE_DIR="\$(dirname "\$APP")"
update_lock_live() {
  lock_pid="\$(cat "\$BASE_DIR/.update-lock/pid" 2>/dev/null || true)"
  case "\$lock_pid" in ''|*[!0-9]*) return 1 ;; esac
  kill -0 "\$lock_pid" 2>/dev/null
}
newest_parked_old() {
  newest=""
  for parked in "\$BASE_DIR"/.app-old.*; do
    [ -d "\$parked/bin" ] || continue
    if [ -z "\$newest" ] || [ "\$parked" -nt "\$newest" ]; then newest="\$parked"; fi
  done
  printf '%s' "\$newest"
}
recover_mid_swap() {
  update_lock_live && return 0
  parked="\$(newest_parked_old)"
  [ -n "\$parked" ] || return 0
  [ "\$(verify_app "\$parked" 0)" = "OK" ] || return 0
  if [ ! -d "\$APP" ]; then
    if mv "\$parked" "\$APP" 2>/dev/null; then
      echo "termux-code restored the previous install from an interrupted update." >&2
    fi
    return 0
  fi
  if [ "\$(verify_app "\$APP" 1)" = "OK" ]; then
    rm -rf "\$BASE_DIR/.app-prev-trash.launcher"
    if [ -d "\$BASE_DIR/app-prev" ]; then mv "\$BASE_DIR/app-prev" "\$BASE_DIR/.app-prev-trash.launcher" 2>/dev/null || return 0; fi
    if mv "\$parked" "\$BASE_DIR/app-prev" 2>/dev/null; then
      rm -rf "\$BASE_DIR/.app-prev-trash.launcher"
    elif [ -d "\$BASE_DIR/.app-prev-trash.launcher" ]; then
      mv "\$BASE_DIR/.app-prev-trash.launcher" "\$BASE_DIR/app-prev" 2>/dev/null || true
    fi
  fi
}
fallback_prev() {
  update_lock_live && return 1
  candidate="\$(newest_parked_old)"
  if [ -z "\$candidate" ] || [ "\$(verify_app "\$candidate" 0)" != "OK" ]; then
    candidate="\$BASE_DIR/app-prev"
  fi
  [ -d "\$candidate/bin" ] || return 1
  [ "\$(verify_app "\$candidate" 0)" = "OK" ] || return 1
  rm -rf "\$BASE_DIR/app-broken"
  if [ -d "\$APP" ]; then mv "\$APP" "\$BASE_DIR/app-broken" || return 1; fi
  if ! mv "\$candidate" "\$APP"; then
    if [ -d "\$BASE_DIR/app-broken" ]; then mv "\$BASE_DIR/app-broken" "\$APP" 2>/dev/null || true; fi
    return 1
  fi
  echo "termux-code went back to the previous build so it can start offline." >&2
  return 0
}
waited_lock=0
while update_lock_live && [ "\$waited_lock" -lt 180 ]; do
  if [ "\$waited_lock" = "0" ]; then echo "termux-code update in progress; waiting for it to finish..." >&2; fi
  sleep 1
  waited_lock=\$((waited_lock + 1))
done
recover_mid_swap
broken="\$(verify_app "\$APP" 1)"
if [ -z "\$broken" ]; then broken="install manifest (verify failed)"; fi
if [ "\$broken" != "OK" ]; then
  if fallback_prev; then exec node "\$APP/bin/termux-code.mjs" "\$@"; fi
  if [ -n "\${TERMUX_CODE_REPAIR_TRIED:-}" ] || ! command -v curl >/dev/null 2>&1; then
    echo "termux-code install is damaged (missing or incomplete: \$broken)." >&2
    echo "Fix: run the installer again: curl -fsSL \$INSTALL_URL | bash" >&2
    echo "Repair it with: curl -fsSL \$INSTALL_URL | bash" >&2
    exit 1
  fi
  echo "termux-code install is damaged (missing or incomplete: \$broken). Repairing..." >&2
  REPAIR_TMP="\$(mktemp 2>/dev/null || echo /tmp/tc-repair-\$\$.sh)"
  if curl -fsSL "\$INSTALL_URL" -o "\$REPAIR_TMP" && [ -s "\$REPAIR_TMP" ] && head -1 "\$REPAIR_TMP" | grep -q bash && tail -2 "\$REPAIR_TMP" | grep -q '^main ' && TERMUX_CODE_REPAIR_TRIED=1 bash "\$REPAIR_TMP" && [ "\$(verify_app "\$APP" 0)" = "OK" ]; then
    rm -f "\$REPAIR_TMP"
    exec node "\$APP/bin/termux-code.mjs" "\$@"
  fi
  rm -f "\$REPAIR_TMP"
  if fallback_prev; then exec node "\$APP/bin/termux-code.mjs" "\$@"; fi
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
  started=\$(date +%s 2>/dev/null || echo 0)
  boot_ok_before="\$(cat "\$BASE_DIR/.boot-ok.json" 2>/dev/null || true)"
  app_commit_before="\$(sed -n 's/.*"commit"[[:space:]]*:[[:space:]]*"\([a-f0-9]*\)".*/\1/p' "\$APP/.build-info.json" 2>/dev/null | head -1)"
  node "\$APP/bin/termux-code.mjs" "\$@"
  status=\$?
  elapsed=\$(( \$(date +%s 2>/dev/null || echo 0) - started ))
  boot_ok_after="\$(cat "\$BASE_DIR/.boot-ok.json" 2>/dev/null || true)"
  booted=0
  if [ -n "\$boot_ok_after" ] && [ "\$boot_ok_after" != "\$boot_ok_before" ]; then
    case "\$boot_ok_after" in *"\"commit\":\"\$app_commit_before\""*) booted=1 ;; esac
    if [ -z "\$app_commit_before" ]; then booted=1; fi
  fi
  case "\$status" in
    129|134|137|139|143) ;;
    1|2)
      if [ "\$booted" = "0" ] && [ "\$elapsed" -lt 600 ] && [ -z "\${TERMUX_CODE_PREV_TRIED:-}" ] && grep -q "boot-ok" "\$APP/bin/termux-code.mjs" 2>/dev/null && fallback_prev; then
        TERMUX_CODE_PREV_TRIED=1; export TERMUX_CODE_PREV_TRIED
        continue
      fi
      exit "\$status" ;;
    *) exit "\$status" ;;
  esac
  if [ "\$booted" = "0" ] && [ "\$elapsed" -lt 600 ] && [ -z "\${TERMUX_CODE_PREV_TRIED:-}" ] && fallback_prev; then
    TERMUX_CODE_PREV_TRIED=1; export TERMUX_CODE_PREV_TRIED
    continue
  fi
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
chmod +x "$LAUNCHER_TMP" || fail_post_swap "Updated on disk, but the launcher could not be made executable."
mv "$LAUNCHER_TMP" "$BIN_DIR/termux-code" || fail_post_swap "Updated on disk, but the launcher could not be installed."
[ -x "$BIN_DIR/termux-code" ] || fail_post_swap "Updated on disk, but the launcher is not executable."
rm -f "$FAILED_MARKER"
prune_cache
release_lock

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
if [ -z "${TERMUX_CODE_REF:-}" ] && [ -f "$DEST/lib/phone-auto-setup.mjs" ] && command -v node >/dev/null 2>&1; then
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
