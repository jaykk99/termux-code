#!/usr/bin/env python3
"""Report local process, socket, and scheduler metadata without modifying the host."""
import argparse
import json
import os
import shutil
import subprocess
import time
from pathlib import Path


def processes(proc):
    found = {}
    for entry in proc.glob("[0-9]*"):
        try:
            raw = (entry / "stat").read_text()
            end = raw.rindex(")")
            name = raw[raw.index("(") + 1:end]
            fields = raw[end + 1:].split()
            start = int(fields[19])
            found[(int(entry.name), start)] = (name, int(fields[11]) + int(fields[12]))
        except (OSError, ValueError, IndexError):
            continue
    return found


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--seconds", type=float, default=1)
    args = parser.parse_args()
    if not 0.1 <= args.seconds <= 30:
        parser.error("sample for 0.1 to 30 seconds")
    proc = Path("/proc")
    if not (proc / "self/stat").exists():
        parser.error("Linux or Android procfs is required")
    start = time.monotonic()
    before = processes(proc)
    time.sleep(args.seconds)
    after = processes(proc)
    elapsed = time.monotonic() - start
    ticks = os.sysconf("SC_CLK_TCK")
    rows = []
    for key, (name, total) in after.items():
        pid = key[0]
        cpu = round(100 * (total - before[key][1]) / ticks / elapsed, 1) if key in before else None
        try:
            exe = os.readlink(proc / str(pid) / "exe")
        except OSError:
            exe = None
        reasons = []
        if cpu is not None and cpu >= 50:
            reasons.append("used at least half of one CPU during sample")
        if exe and exe.endswith(" (deleted)"):
            reasons.append("running executable has been unlinked")
        if exe and exe.startswith(("/tmp/", "/var/tmp/", "/dev/shm/")):
            reasons.append("executable resides in a temporary directory")
        row = dict(pid=pid, name=name, executable=exe, cpu_percent=cpu, review=reasons)
        if reasons and exe:
            try:
                stat = (proc / str(pid) / "exe").stat()
                row["executable_metadata"] = dict(size=stat.st_size, mode=oct(stat.st_mode & 0o7777),
                                                  owner_uid=stat.st_uid, modified=stat.st_mtime)
            except OSError as error:
                row["executable_metadata"] = {"unavailable": error.strerror}
        rows.append(row)
    rows.sort(key=lambda row: row["cpu_percent"] or 0, reverse=True)
    locations = ["/etc/cron.d", "/etc/cron.daily", "/var/spool/cron", "/etc/systemd/system",
                 "~/.config/systemd/user", "~/.config/autostart", "~/.termux/boot"]
    startup = {}
    for location in locations:
        directory = Path(location).expanduser()
        try:
            startup[location] = sorted(item.name for item in directory.iterdir())
        except OSError as error:
            startup[location] = {"unavailable": error.strerror}
    sockets = {"unavailable": "ss is not installed"}
    if shutil.which("ss"):
        try:
            result = subprocess.run(["ss", "-tunap"], capture_output=True, text=True, timeout=10)
            sockets = {"lines": result.stdout.splitlines(), "diagnostic": result.stderr.strip(), "exit": result.returncode}
        except (OSError, subprocess.TimeoutExpired) as exc:
            sockets = {"unavailable": str(exc)}
    print(json.dumps({"sample_seconds": round(elapsed, 3), "processes": rows, "startup_entries": startup,
                      "sockets": sockets, "scope": "Visible local entries only. Review flags are observations."},
                     indent=2))


if __name__ == "__main__":
    main()
