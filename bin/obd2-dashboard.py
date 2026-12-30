#!/usr/bin/env python3
"""Read trouble codes and three standard OBD-II PIDs through an ELM327."""
import argparse
import json
import re
import time
from datetime import datetime, timezone
from pathlib import Path

PIDS = {
    "0106": ("Fuel trim bank 1", "%", lambda a: (a[0] - 128) * 100 / 128),
    "0114": ("O2 B1S1", "V", lambda a: a[0] / 200),
    "0105": ("Coolant", "°C", lambda a: a[0] - 40),
}
DEMO = {"03": "43 01 33 00 00", "0106": "41 06 80",
        "0114": "41 14 64 80", "0105": "41 05 7D"}


def payloads(reply, prefix):
    for line in reply.splitlines():
        raw = "".join(line.split())
        if raw.startswith(prefix) and re.fullmatch(r"(?:[0-9A-Fa-f]{2})+", raw):
            yield bytes.fromhex(raw[len(prefix):])


def codes(reply):
    found = []
    for payload in payloads(reply, "43"):
        if len(payload) % 2:
            count = payload[0]
            if count * 2 > len(payload) - 1:
                continue
            payload = payload[1:1 + 2 * count]
        for high, low in zip(payload[::2], payload[1::2]):
            if high or low:
                code = f"{'PCBU'[high >> 6]}{high & 63:02X}{low:02X}"
                if code not in found:
                    found.append(code)
    return found


def snapshot(query):
    response = query("03").upper()
    dtcs = codes(response)
    anomalies = ["Stored trouble code " + code for code in dtcs]
    if not list(payloads(response, "43")):
        anomalies.append("No trouble-code response")
    sensors = {}
    for pid, (name, unit, decode) in PIDS.items():
        values = list(payloads(query(pid).upper(), "41" + pid[2:]))
        if values and values[0]:
            sensors[name] = f"{decode(values[0]):.2f} {unit}"
        else:
            sensors[name] = "Unavailable"
            anomalies.append("No data for " + name)
    return {"time": datetime.now(timezone.utc).isoformat(), "codes": dtcs,
            "sensors": sensors, "anomalies": anomalies}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    target = parser.add_mutually_exclusive_group(required=True)
    target.add_argument("--port", help="serial device for the ELM327 adapter")
    target.add_argument("--frames", type=Path, help="decode a text capture, one OBD response per line")
    target.add_argument("--simulate", action="store_true", help="use built-in sample telemetry")
    parser.add_argument("--baud", type=int, default=38400)
    parser.add_argument("--once", action="store_true")
    parser.add_argument("--log", help="append anomaly records to this JSONL file")
    args = parser.parse_args()
    adapter = None
    if args.frames is not None:
        try:
            capture = args.frames.read_text(encoding="ascii")
        except (OSError, UnicodeError) as exc:
            parser.error(str(exc))
        # snapshot selects responses by service and PID, including multiple DTC lines.
        def query(command):
            return capture

        source = "recorded"
    elif args.simulate:
        query = DEMO.__getitem__
        source = "simulation"
    else:
        try:
            import serial
        except ImportError:
            parser.error("The hardware reader requires pyserial.")
        source = "serial"
        adapter = serial.Serial(args.port, args.baud, timeout=3, write_timeout=3)

        def query(command):
            adapter.write((command + "\r").encode("ascii"))
            data = adapter.read_until(b">", size=4096)
            if not data.endswith(b">"):
                raise TimeoutError("ELM327 response did not finish")
            return data[:-1].decode("ascii", errors="replace")

    try:
        if adapter:
            for cmd in ("ATE0", "ATL0", "ATH0"):
                if "OK" not in query(cmd):
                    raise RuntimeError("Adapter rejected " + cmd)
        while True:
            record = snapshot(query)
            record["source"] = source
            print(record["time"], record["source"], flush=True)
            for name, value in record["sensors"].items():
                print(" ", name, value)
            for warning in record["anomalies"]:
                print(" ", warning)
            if "P0133" in record["codes"]:
                print("  P0133: oxygen sensor circuit slow response, bank 1 sensor 1")
            if args.log and record["anomalies"]:
                with open(args.log, "a", encoding="utf-8") as log:
                    log.write(json.dumps(record) + "\n")
            if args.once or args.frames is not None:
                break
            time.sleep(1)
    finally:
        if adapter:
            adapter.close()


if __name__ == "__main__":
    try:
        main()
    except KeyboardInterrupt:
        pass
