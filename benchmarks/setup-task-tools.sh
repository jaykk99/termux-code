#!/bin/sh
# Install the real toolchain the crazy-task cases 6-8 exercise:
#   - ffmpeg + ffprobe (static build, x86_64 Linux) for real renders and probes
#   - pyserial in a venv for the OBD2 CLI's serial transport
#   - a font + fontconfig file so the subtitle burn actually draws pixels
#
# The harness looks for it in $TERMUX_CODE_BENCH_TOOLS (default
# /tmp/termux-code-bench-tools) and puts the venv on the CLI's PATH.
#
# On Termux use the platform packages instead:
#   pkg install ffmpeg python && pip install pyserial
# and point TERMUX_CODE_BENCH_TOOLS at a directory containing `ffmpeg`,
# `ffprobe`, `venv/bin/python3` and `fonts.conf` (or set BENCH_FFMPEG,
# BENCH_FFPROBE and BENCH_PYTHON individually).
set -eu

DIR="${TERMUX_CODE_BENCH_TOOLS:-/tmp/termux-code-bench-tools}"
mkdir -p "$DIR/fonts" "$DIR/fontcache"

if [ ! -x "$DIR/ffmpeg" ] || [ ! -x "$DIR/ffprobe" ]; then
  case "$(uname -m)" in
    x86_64|amd64) ;;
    *) echo "setup-task-tools: no static ffmpeg bundle for $(uname -m); use pkg/apt ffmpeg and set BENCH_FFMPEG/BENCH_FFPROBE" >&2; exit 1 ;;
  esac
  tmp="$(mktemp -d)"
  trap 'rm -rf "$tmp"' EXIT
  curl -fsSL https://johnvansickle.com/ffmpeg/releases/ffmpeg-release-amd64-static.tar.xz -o "$tmp/ffmpeg.tar.xz"
  tar -xf "$tmp/ffmpeg.tar.xz" -C "$tmp"
  src="$(find "$tmp" -maxdepth 1 -type d -name 'ffmpeg-*-static' | head -1)"
  cp "$src/ffmpeg" "$src/ffprobe" "$DIR/"
fi

if [ ! -s "$DIR/fonts/Roboto-Regular.ttf" ]; then
  curl -fsSL https://raw.githubusercontent.com/googlefonts/roboto/main/src/hinted/Roboto-Regular.ttf \
    -o "$DIR/fonts/Roboto-Regular.ttf"
fi

cat > "$DIR/fonts.conf" <<EOF
<?xml version="1.0"?>
<!DOCTYPE fontconfig SYSTEM "fonts.dtd">
<fontconfig>
  <dir>$DIR/fonts</dir>
  <cachedir>$DIR/fontcache</cachedir>
</fontconfig>
EOF

if [ ! -x "$DIR/venv/bin/python3" ]; then
  python3 -m venv "$DIR/venv"
fi
# pyserial for the OBD2 PTY case, Pillow for the image pipeline (EXIF, ICC).
"$DIR/venv/bin/pip" -q install pyserial pillow

# A real zsh, statically built, so generated zsh completions can be parsed
# with `zsh -n` instead of being taken on trust. The completion-generator
# case uses it; the tarball is self-contained.
if [ ! -x "$DIR/bin/zsh" ]; then
  ztmp="$(mktemp -d)"
  if curl -fsSL https://github.com/romkatv/zsh-bin/releases/download/v6.1.1/zsh-5.8-linux-x86_64.tar.gz -o "$ztmp/zsh.tar.gz"; then
    tar -xzf "$ztmp/zsh.tar.gz" -C "$ztmp"
    mkdir -p "$DIR/bin"
    cp "$ztmp/bin/zsh" "$DIR/bin/zsh"
    [ -d "$ztmp/share/zsh" ] && cp -r "$ztmp/share/zsh" "$DIR/share-zsh"
  else
    echo "setup-task-tools: could not fetch zsh; the completion case will report zsh as unavailable" >&2
  fi
  rm -rf "$ztmp"
fi

"$DIR/ffmpeg" -version | head -1
"$DIR/venv/bin/python3" -c "import serial, PIL; print('pyserial', serial.__version__, 'pillow', PIL.__version__)"
[ -x "$DIR/bin/zsh" ] && "$DIR/bin/zsh" -fc 'echo "zsh $ZSH_VERSION"'
echo "bench toolchain ready in $DIR"
