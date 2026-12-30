"""Batch-edit speech videos using FFmpeg and a local whisper.cpp model."""
import argparse
import errno
import json
import math
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile


def ffmpeg(args, cwd=None):
    result = subprocess.run(["ffmpeg", "-hide_banner", "-nostdin", "-y", *args],
                            cwd=cwd, capture_output=True, text=True)
    if result.returncode:
        raise ValueError(result.stderr[-1800:])
    return result.stderr


def speech_spans(log, duration):
    keep = []
    start = 0
    for event, timestamp in re.findall(r"silence_(start|end):\s*([0-9.eE+-]+)", log):
        t = min(duration, max(0, float(timestamp)))
        if event == "start":
            if t > start:
                keep.append((start, t))
            start = duration
        else:
            start = t
    if start < duration:
        keep.append((start, duration))
    return keep


def timestamp(centiseconds):
    minutes, cs = divmod(int(centiseconds), 6000)
    hours, minutes = divmod(minutes, 60)
    return f"{hours:02}:{minutes:02}:{cs // 100:02},{cs % 100 * 10:03}"


def edit(source, work, model):
    duration = float(subprocess.check_output(
        ["ffprobe", "-v", "error", "-show_entries", "format=duration",
         "-of", "default=nw=1:nk=1", str(source)], text=True))
    log = ffmpeg(["-i", str(source), "-map", "0:a:0", "-af",
                  "silencedetect=n=-40dB:d=1.5", "-f", "null", "-"])
    spans = speech_spans(log, duration)
    if not spans:
        raise ValueError("entire clip is silent")
    filters = []
    for i, (start, end) in enumerate(spans):
        trim = f"start={start:.6f}:end={end:.6f}"
        filters.extend([f"[0:v:0]trim={trim},setpts=PTS-STARTPTS[v{i}]",
                        f"[0:a:0]atrim={trim},asetpts=PTS-STARTPTS[a{i}]"])
    pads = "".join(f"[v{i}][a{i}]" for i in range(len(spans)))
    filters.append(f"{pads}concat=n={len(spans)}:v=1:a=1[v][a]")
    (work / "cuts.txt").write_text(";".join(filters))
    ffmpeg(["-i", str(source), "-filter_complex_script", "cuts.txt",
            "-map", "[v]", "-map", "[a]", "-c:v", "libx264", "-crf", "14",
            "-preset", "ultrafast", "-c:a", "pcm_s16le", "cut.mkv"], work)
    ffmpeg(["-i", "cut.mkv", "-vn", "-ac", "1", "-ar", "16000", "speech.wav"], work)
    cues = []
    for segment in model.transcribe(str(work / "speech.wav")):
        if segment.t1 > segment.t0 and segment.text.strip():
            cues.append(f"{len(cues)+1}\n{timestamp(segment.t0)} --> {timestamp(segment.t1)}\n{segment.text.strip()}")
    if not cues:
        raise ValueError("Whisper returned no captions")
    (work / "captions.srt").write_text("\n\n".join(cues) + "\n", encoding="utf-8")
    norm = "loudnorm=I=-14:TP=-1.5:LRA=11"
    analysis = ffmpeg(["-i", "cut.mkv", "-vn", "-af", norm + ":print_format=json", "-f", "null", "-"], work)
    levels, _ = json.JSONDecoder().raw_decode(analysis[analysis.rindex("{"):])
    fields = {"measured_I": "input_i", "measured_TP": "input_tp", "measured_LRA": "input_lra",
              "measured_thresh": "input_thresh", "offset": "target_offset"}
    if not all(math.isfinite(float(levels[k])) for k in fields.values()):
        raise ValueError("insufficient audio to measure integrated loudness")
    norm += "".join(f":{param}={levels[k]}" for param, k in fields.items()) + ":linear=true"
    ffmpeg(["-i", "cut.mkv", "-vf", "subtitles=captions.srt:force_style='Outline=2,Shadow=1'",
            "-af", norm, "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac",
            "-ar", "48000", "-movflags", "+faststart", "final.mp4"], work)


def publish_video(staged, output):
    try:
        os.link(staged, output)
        return
    except OSError as exc:
        if exc.errno not in (errno.EPERM, errno.ENOTSUP, errno.ENOSYS, errno.EXDEV):
            raise
    # Some phone storage providers support exclusive file creation but not links.
    # Own the destination before copying, and remove our incomplete copy on error.
    with staged.open("rb") as source:
        dest = output.open("xb")
        try:
            with dest:
                shutil.copyfileobj(source, dest)
        except BaseException:
            output.unlink(missing_ok=True)
            raise


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("directory", type=Path)
    parser.add_argument("--model", required=True, type=Path, help="installed GGML Whisper model")
    args = parser.parse_args()
    folder = args.directory.resolve()
    if not folder.is_dir() or not args.model.is_file():
        parser.error("provide an input directory and a local GGML model file")
    try:
        from pywhispercpp.model import Model
    except ImportError:
        parser.error("install pywhispercpp for local transcription")
    clips = sorted(p for p in folder.iterdir() if p.is_file() and p.suffix.lower() in {".mp4", ".mov"})
    if not clips:
        parser.error("no MP4 or MOV files in the directory")
    model = Model(str(args.model.resolve()), n_threads=2, print_progress=False, print_realtime=False)
    dest = folder / "edited"
    dest.mkdir(exist_ok=True)
    failed = False
    for clip in clips:
        output = dest / (clip.name + ".mp4")
        try:
            if output.exists():
                raise FileExistsError(f"output already exists: {output}")
            with tempfile.TemporaryDirectory(dir=dest) as temporary:
                work = Path(temporary)
                edit(clip, work, model)
                publish_video(work / "final.mp4", output)
            print(output)
        except (OSError, ValueError, subprocess.SubprocessError, RuntimeError) as exc:
            print(f"{clip.name}: {exc}", file=sys.stderr)
            failed = True
    return int(failed)


if __name__ == "__main__":
    sys.exit(main())
