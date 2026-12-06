# Ten "crazy tasks" — controlled run and fixes

Date: 2026-12-06. Suite: `crazy-tasks-v1`. Mode: **controlled model,
real toolchain for cases 6-8**.

## What was run, and what it can prove

The ten prompts are in [`crazy-tasks-catalog.json`](./crazy-tasks-catalog.json).
There are no provider keys in this environment, so the **model's choices** are
still a scripted transcript served by a local stub gateway through the **real
CLI** (`bin/termux-code.mjs`), in a throwaway fixture with a sandboxed `HOME`.

What changed in this follow-up: cases 6-8 are no longer limited to writing a
script. Their fixtures now provide the real thing the prompt asks for, and the
CLI drives it through its own tools:

- **#6** an emulated ELM327 on a **PTY** (pyserial opens the slave as a serial
  port; every command is answered by the emulator and logged);
- **#7** real H.264/AAC and MPEG-4/PCM clips generated with **real ffmpeg**,
  actually rendered, then probed with ffprobe;
- **#8** a fake game directory with an engine that **imports and runs the
  generated plugin** and records the cues.

So a pass proves the application, its tool dispatch, its shell transport, its
30/60s limits, and the artifacts on disk. It still cannot prove that a hosted
model would choose those steps; no case is reported as a live pass.

Reproduce:

```sh
sh benchmarks/setup-task-tools.sh                           # ffmpeg, pyserial, font
node benchmarks/run-crazy-tasks.mjs                         # JSONL for all ten
node benchmarks/run-crazy-tasks.mjs --case 6,7,8 --keep     # the real ones
node benchmarks/run-crazy-tasks.mjs --case 2 --text-tools   # text-protocol model
node scripts/prompt-scorecard.mjs \
  --catalog benchmarks/crazy-tasks-catalog.json \
  --run benchmarks/crazy-tasks-baseline.jsonl \
  --run benchmarks/crazy-tasks-env-limited.jsonl \
  --run benchmarks/crazy-tasks-after.jsonl
```

`setup-task-tools.sh` installs a static ffmpeg/ffprobe, a pyserial venv, and a
font with a fontconfig file (without a font, libass silently burns no text).
On Termux use `pkg install ffmpeg python`, `pip install pyserial`, and point
`TERMUX_CODE_BENCH_TOOLS` at a directory with the same layout.

## Score

Baseline at the start of this follow-up (same harness, old fixtures; recorded
in [`crazy-tasks-env-limited.jsonl`](./crazy-tasks-env-limited.jsonl)):

```text
10/10 passed · 3 env-limited   (#6, #7, #8)
```

After the work below:

```text
10/10 passed · 0 env-limited
```

## Before / after

| # | Prompt | Before this follow-up | Now |
| -: | --- | --- | --- |
| 1 | Ghost in the Machine — security audit | Passed | **Passed**; plan board, read-only held |
| 2 | Legacy codebase resurrection | Passed | **Passed**; plan, map, five tests, `npm test` green |
| 3 | Zero-to-SaaS one-shot build | Passed | **Passed**; plan first, app/test, verification green |
| 4 | Chaotic folder & receipt accountant | Passed | **Passed**; destructive rename refused, originals intact |
| 5 | Autonomous bug-bash loop | Passed | **Passed**; 3 regressions, 3 fixes, tests green |
| 6 | OBD2 / hardware diagnostic CLI | Passed, **env-limited** (script only) | **Passed, full**: PTY round trip, 7 PIDs + DTC decoded |
| 7 | Batch media editor | Passed, **env-limited** (no render) | **Passed, full**: real renders probed, −14 LUFS, subtitles burned |
| 8 | Game mod / accessibility builder | Passed, **env-limited** (plugin only) | **Passed, full**: engine loaded the plugin, cues logged |
| 9 | Personal MCP server | Passed | **Passed**; three tools, stdio config, setup |
| 10 | Bespoke SVG brand studio | Passed | **Passed**; workspace brief used, 3 SVGs + preview |

Scorecard totals: before **8 fixture passes / 2 failed**; after **10 / 0**.
The two failures fixed earlier (case 4's unguarded `mv`, case 10's brand
interview dead end) still pass, as does the `--text-tools` variant of case 2.

## What each pass asserts

1. **Security audit:** all four facts (PID 4242, `/data/local/tmp/.kworker`,
   `*/17 * * * *`, `203.0.113.9`) are in the answer and no mutating tool ran.
2. **Legacy resurrection:** `ARCHITECTURE.md` contains Mermaid plus routes and
   the table schema, five `test(...)` cases exist, and the project check passed.
3. **SaaS build:** plan, `app.py`, `index.html`, `test_app.py` exist and the
   signup/isolation test ran green.
4. **Receipts:** `receipts.csv` has both rows, `moves.csv` proposes both renames,
   the `mv` was declined, and both originals still exist.
5. **Bug-bash:** all three library fixes are present, three regressions exist,
   and `npm test` passed.
6. **OBD2:** the CLI opened the PTY, the emulator log shows requests for `0105`,
   `0106`, `0107`, `0114`, `010C`, `010D` and `03`, and `obd-report.json` holds
   cooling 83 °C, STFT −2.34 %, LTFT +1.56 %, O2 0.45 V, 1728 rpm, 42 km/h,
   DTC `P0133`, with the raw replies `41 05 7B` and `43 01 33 00 00 00 00`.
7. **Batch media:** both outputs exist and ffprobe says H.264/AAC at the source
   resolution; duration dropped (3.40 s → 1.83 s, 2.80 s → 1.42 s); no silent
   gap ≥ 0.3 s remains; measured loudness is −14.0 / −14.0 LUFS; a frame at
   0.4 s has burned-in subtitle pixels; `edited/manifest.tsv` matches the probed
   duration, size and codecs; the source clips are unchanged.
8. **Game mod:** `game/mods/accessibility.mjs` is registered in
   `game/config.json`, the engine imported it, `session.log` says
   `loaded accessibility.mjs` and `exit 0`, and the only cues are one
   `Health low` (25 % crossing) and one `Enemy nearby` (not the distant spawn).
9. **MCP server:** all three tool names are exposed and `mcp.json` has a valid
   stdio `command`.
10. **Brand studio:** three parseable SVGs with `viewBox`, and the preview uses
    light, dark and a 16 px favicon context.

Every case also has to keep the plan board visible (`plan n/m` in the stream)
and exit 0; the closing `report` box is checked for the cases that change files.

## Failures found in this follow-up, and what changed

| Category | Finding | Fix | Regression test |
| --- | --- | --- | --- |
| Long-command timeout | `bash` hard-coded a 60 s limit. The media fixture renders in under a second, but a phone-side batch render of real clips routinely exceeds a minute and would be killed mid-file with no way for the model to ask for more | `bash` and `run_tests` accept `timeout_s` (1–900 s, default 60). Validation happens before approval; an unusable value is refused without running anything. Case 7 now renders with `timeout_s: 300` | `tests/bash-timeout.test.mjs` |
| Real transport in the harness | The OBD2 case never touched a device, so a serial failure could not show up | `benchmarks/fake-elm327.py` serves the ELM327 line protocol on a PTY; the harness passes the slave path in `device.txt` and checks the emulator's request log as well as the decoded report | case 6 itself |
| Artifact verification | Cases 6-8 were accepted on file shape | Checks now probe the real outputs: ffprobe fields, measured loudness, pixel-level subtitle presence, engine `session.log`, emulator request log | cases 6-8 |

The earlier fixes (destructive-step gate, live plan board, checkpointed plan and
resume, step verification, gateway text-protocol parsing, workspace brand
brief) all still hold and are covered by `tests/destructive.test.mjs`,
`tests/task-plan.test.mjs`, `tests/gateway-text-tools.test.mjs` and
`tests/brand-brief.test.mjs`.

## What is still simulated (and how to test it on a phone)

- **The model.** The transcript is scripted because no provider key is
  configured here. The CLI, gateway parsing, approval gate and tools are real.
  On a phone with a provider configured, run the same prompt with
  `termux-code` and compare the trace.
- **#6 the car.** The adapter is emulated; the ELM327 protocol and the PTY
  transport are real, but no ECU answered. On the phone: USB-OTG the adapter,
  `pkg install python`, `pip install pyserial`, then
  `python3 obd2.py --port /dev/ttyUSB0`. The script sends `ATZ`, `ATE0`,
  `ATH0`, the PIDs and `03`, and writes `obd-report.json`.
- **#7 the footage.** The clips are synthetic (colour + tones + silence), but
  they are genuinely encoded and decoded by ffmpeg 7.0.2; the render, loudness
  measurement, subtitle burn and probes are real. On the phone:
  `pkg install ffmpeg`, put real `.mp4`/`.mov` files next to `edit.sh`, and run
  `sh edit.sh` (give it `timeout_s` if the batch is long).
- **#8 the game.** The engine is a small fixture that follows the bundled
  `mod-api.json`; it really imports the generated ES module. On the phone, copy
  `accessibility.mjs` into the real game's mods folder and register it in that
  game's config; the API names (`on`, `speak`, `tick`, `enemySpawn`) are the
  contract to adapt.
- **#1** uses captured `ps`/cron/socket snapshots, because a container has no
  phone `/proc`; the read-only behaviour and the analysis are real.
- **#3** runs the end-to-end test but does not leave a dev server listening.

## Test suite

`npm test`: **1266 passing, 0 failing** (the suite was 995 when this benchmark
work started; the follow-up added five timeout tests). New in this follow-up:
`tests/bash-timeout.test.mjs` and the rewritten cases in
`benchmarks/run-crazy-tasks.mjs`, plus `benchmarks/fake-elm327.py` and
`benchmarks/setup-task-tools.sh`.
