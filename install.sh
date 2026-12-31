#!/data/data/com.termux/files/usr/bin/bash
set -euo pipefail

echo "Installing Termux-code..."

if command -v pkg >/dev/null 2>&1; then
  pkg update -y
  pkg install -y nodejs-lts git ripgrep
fi

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$SCRIPT_DIR"

chmod +x "$SCRIPT_DIR/bin/termux-code.js"

if command -v npm >/dev/null 2>&1; then
  npm link || echo "Tip: run 'node $SCRIPT_DIR/bin/termux-code.js' directly if global link isn't permitted."
fi

echo ""
echo "Done! Run 'termux-code --doctor' to check your environment and Venice guest pool."
echo "Set VENICE_WORKER_URLS to rotate across worker slots, then use /usage inside termux-code."
