#!/usr/bin/env bash
# Secret-redaction PostToolUse hook. Exit 2 with the scrubbed body on stderr
# replaces the tool result in the model's context.
set -u

SCRIPT_DIR=$(CDPATH= cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
ROOT="${CLAUDE_PROJECT_DIR:-${TERMUX_CODE_PROJECT_DIR:-}}"
if [ -z "$ROOT" ]; then
  if [ -f "$PWD/.termux-code/redact.json" ]; then
    ROOT="$PWD"
  else
    ROOT=$(CDPATH= cd -- "$SCRIPT_DIR/../.." && pwd)
  fi
fi

CONFIG="$ROOT/.termux-code/redact.json"
[ -f "$CONFIG" ] || exit 0
command -v jq >/dev/null 2>&1 || exit 0
jq -e . "$CONFIG" >/dev/null 2>&1 || exit 0

payload=$(cat) || exit 0
[ -n "$payload" ] || exit 0

tmp=$(mktemp -d 2>/dev/null) || exit 0
trap 'rm -rf "$tmp"' EXIT

orig="$tmp/orig"
cur="$tmp/cur"
if ! printf '%s' "$payload" | jq -j '.tool_response | if type == "string" then . elif . == null then "" else tostring end' > "$orig" 2>/dev/null; then
  exit 0
fi
cp "$orig" "$cur" || exit 0

count=$(jq 'length' "$CONFIG" 2>/dev/null || echo 0)
i=0
while [ "$i" -lt "$count" ]; do
  pattern=$(jq -r ".[$i].pattern // empty" "$CONFIG" 2>/dev/null)
  replace=$(jq -r ".[$i].replace // empty" "$CONFIG" 2>/dev/null)
  if [ -n "$pattern" ]; then
    p=${pattern//|/\\|}
    r=${replace//|/\\|}
    if ! sed -E "s|$p|$r|g" "$cur" > "$tmp/next" 2>/dev/null; then
      exit 0
    fi
    mv "$tmp/next" "$cur" || exit 0
  fi
  i=$((i + 1))
done

if cmp -s "$orig" "$cur"; then
  exit 0
fi
cat "$cur" >&2
exit 2
