#!/data/data/com.termux/files/usr/bin/bash
# Termux setup for the local Venice guest runner (no API key).
# Usage: bash scripts/setup-venice-local.sh
set -euo pipefail

echo "Setting up Venice local runner for Termux..."

if ! command -v pkg >/dev/null 2>&1; then
  echo "Not in Termux. Install Chromium and Node yourself, then:"
  echo "  export PUPPETEER_SKIP_DOWNLOAD=1 PUPPETEER_EXECUTABLE_PATH=\$(command -v chromium)"
  echo "  npm i puppeteer"
  echo "  node runner/venice-local.mjs"
  exit 0
fi

pkg update -y
pkg install -y nodejs-lts chromium git

cd "$(dirname "$0")/.." || exit 1

export PUPPETEER_SKIP_DOWNLOAD=1
export PUPPETEER_EXECUTABLE_PATH="$(command -v chromium)"

if [ ! -d node_modules/puppeteer ]; then
  npm i puppeteer
fi

echo ""
echo "Ready. Start the runner:"
echo "  export PUPPETEER_SKIP_DOWNLOAD=1 PUPPETEER_EXECUTABLE_PATH=\$(command -v chromium)"
echo "  node runner/venice-local.mjs"
echo ""
echo "Then in another session:"
echo "  curl -s http://127.0.0.1:8787/v1/chat/completions \\"
echo "    -H 'content-type: application/json' \\"
echo "    -d '{\"model\":\"deepseek-v4-1-flash-uncensored\",\"messages\":[{\"role\":\"user\",\"content\":\"Reply with only PONG\"}]}'"
