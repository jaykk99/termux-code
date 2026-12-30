#!/usr/bin/env bash
# Acceptance gate Stop hook. A red gate exits 2 so the model keeps working.
# The cycle counter stops a broken gate from trapping a turn forever.
set -u

SCRIPT_DIR=$(CDPATH= cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
ROOT="${CLAUDE_PROJECT_DIR:-${TERMUX_CODE_PROJECT_DIR:-}}"
if [ -z "$ROOT" ]; then
  if [ -f "$PWD/.termux-code/acceptance.json" ]; then
    ROOT="$PWD"
  else
    ROOT=$(CDPATH= cd -- "$SCRIPT_DIR/../.." && pwd)
  fi
fi
cd "$ROOT" || exit 0

CONFIG="$ROOT/.termux-code/acceptance.json"
COUNTER="$ROOT/.termux-code/run/.accept-cycles"
[ -f "$CONFIG" ] || exit 0
command -v jq >/dev/null 2>&1 || exit 0
jq -e . "$CONFIG" >/dev/null 2>&1 || exit 0

tree=$(jq -r '.tree // empty' "$CONFIG")
expect=$(jq -r '.expect_count // empty' "$CONFIG")
isolate=$(jq -r 'if .isolate == true then "true" else "false" end' "$CONFIG")
max_cycles=$(jq -r '.max_cycles // 2' "$CONFIG")
case "$max_cycles" in ''|*[!0-9]*) max_cycles=2 ;; esac

failures=()

# Check the manifest tree when the manifest exists. A missing example manifest
# is skipped instead of leaving a new project red forever.
if [ -n "$tree" ] && [ -f "$tree" ]; then
  total=0
  missing=0
  first_missing=""
  while IFS= read -r line || [ -n "$line" ]; do
    line=${line%$'\r'}
    line=${line#"${line%%[![:space:]]*}"}
    line=${line%"${line##*[![:space:]]}"}
    [ -z "$line" ] && continue
    total=$((total + 1))
    if [ ! -e "$line" ]; then
      missing=$((missing + 1))
      if [ -z "$first_missing" ]; then first_missing="$line"; fi
    fi
  done < "$tree"
  if [ "$missing" -gt 0 ] || { [ -n "$expect" ] && [ "$total" -ne "$expect" ]; }; then
    if [ -n "$expect" ]; then
      failures+=("tree $tree: $missing missing (first missing: ${first_missing:-none}); total $total vs expect $expect")
    else
      failures+=("tree $tree: $missing missing (first missing: ${first_missing:-none}); total $total")
    fi
  fi
fi

# Optional isolation: park JSON run artifacts from the failed cycle.
if [ "$isolate" = "true" ]; then
  mkdir -p "$ROOT/.termux-code/run/prev"
  shopt -s nullglob
  for f in "$ROOT/.termux-code/run"/*.json; do
    mv -f -- "$f" "$ROOT/.termux-code/run/prev/"
  done
  shopt -u nullglob
fi

# A missing example verifier script is skipped. Existing scripts run as usual.
skip_missing_script() {
  local cmd="$1" trimmed target
  trimmed="${cmd#"${cmd%%[![:space:]]*}"}"
  [ -z "$trimmed" ] && return 2
  if [[ "$trimmed" =~ ^(bash|sh)[[:space:]]+([^[:space:]]+) ]]; then
    target="${BASH_REMATCH[2]}"
    if [[ "$target" != -* && "$target" =~ ^[A-Za-z0-9_./+@%-]+$ && ! -e "$target" ]]; then
      return 2
    fi
    return 0
  fi
  target="${trimmed%%[[:space:]]*}"
  if [[ "$target" == */* && "$target" =~ ^[A-Za-z0-9_./+@%-]+$ && ! -e "$target" ]]; then
    return 2
  fi
  return 0
}

run_cmds=()
while IFS= read -r command; do
  [ -n "${command//[[:space:]]/}" ] && run_cmds+=("$command")
done < <(jq -r '.run[]? // empty' "$CONFIG")

for command in "${run_cmds[@]}"; do
  skip_missing_script "$command"
  status=$?
  if [ "$status" -eq 2 ]; then
    continue
  fi
  output=$(bash -O nullglob -c "$command" 2>&1)
  code=$?
  if [ "$code" -ne 0 ]; then
    failures+=("run failed: $command")
    if [ -n "$output" ]; then
      failures+=("$(printf '%s\n' "$output" | tail -n 20)")
    fi
  fi
done

reset_counter() {
  mkdir -p "$ROOT/.termux-code/run"
  printf '0\n' > "$COUNTER"
}

if [ "${#failures[@]}" -eq 0 ]; then
  reset_counter
  exit 0
fi

current=0
if [ -f "$COUNTER" ]; then
  read -r current < "$COUNTER" || current=0
  case "$current" in ''|*[!0-9]*) current=0 ;; esac
fi
cycle=$((current + 1))

printf 'ACCEPTANCE RED (cycle %s/%s)\n' "$cycle" "$max_cycles" >&2
for line in "${failures[@]}"; do
  printf '%s\n' "$line" >&2
done

if [ "$cycle" -gt "$max_cycles" ]; then
  printf 'Acceptance cycle budget spent (%s/%s); releasing the turn.\n' "$max_cycles" "$max_cycles" >&2
  git diff --stat >&2 2>/dev/null || true
  reset_counter
  exit 0
fi

mkdir -p "$ROOT/.termux-code/run"
printf '%s\n' "$cycle" > "$COUNTER"
exit 2
