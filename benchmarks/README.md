# Prompt benchmark tracker

Start with the [benchmark summary](./summary.md) for the last measured live
and controlled score per suite, with dates, models/routes and blockers. View
the [December 6 baseline](./BASELINE.md) and the [ten prompts](./prompt-catalog.json). These are disposable local benchmark scenarios, not tests run on someone’s device or private files.

## Crazy tasks (ten long, terminal-heavy prompts)

The second suite is [`crazy-tasks-v1`](./crazy-tasks-catalog.json): the ten long
prompts used to check that termux-code can finish multi-step terminal work.
[`crazy-tasks-report.md`](./crazy-tasks-report.md) has the before/after table,
the step-by-step trace and the fixes.

```sh
node benchmarks/run-crazy-tasks.mjs                        # JSONL, all ten
node benchmarks/run-crazy-tasks.mjs --case 4 --keep        # one case
node benchmarks/run-crazy-tasks.mjs --case 2 --text-tools  # text-protocol model
node scripts/prompt-scorecard.mjs \
  --catalog benchmarks/crazy-tasks-catalog.json \
  --run benchmarks/crazy-tasks-baseline.jsonl \
  --run benchmarks/crazy-tasks-after.jsonl
```

The runner starts the real CLI against a local stub gateway in a throwaway
fixture. It needs no key, but a pass is **controlled**, not live: it proves the
application's planning, tools, approval, verification and resume behaviour, not
a hosted model's choices.

## 25 complex prompts (round 2) + money workflows

[`run-25-tasks.mjs`](./run-25-tasks.mjs) runs the 25 longer, artifact-heavy
prompts plus 4 exact-decimal money workflow cases (wallet balance report, swap
quote with fees, multi-step transfer plan with gas, and fiat conversion)
through the same real CLI + scripted-gateway setup, one at a time. Every task
has an independent check — the model's final prose is never evidence. The money
cases recompute every expected figure with Python `decimal.Decimal` and compare
to the last digit; their scripted reports use `lib/exact-decimal.mjs`. Cases live
in [`tasks-25/`](./tasks-25/).

Run the four money cases live on the real default route (no model override, no
stub, no fixture) and write the per-case score/model/turns/time report:

```sh
node benchmarks/run-money-live.mjs --report benchmarks/money-workflows-report.md
```

The live money report is [`money-workflows-report.md`](./money-workflows-report.md).

```sh
node benchmarks/run-25-tasks.mjs --report benchmarks/tasks-25-report.md
node benchmarks/run-25-tasks.mjs --case 7,12 --keep
```

The current [report](./tasks-25-report.md) has per-task time, tool calls, the
deciding check and any failure reason. Case 7 streams a real 1 GiB log and case
12 hashes a real 200 MB tree, so those two are the slow ones.

Cases 6–8 now run against real machinery instead of being environment-limited:
an emulated ELM327 on a PTY (pyserial talks to it over a real serial path), real
ffmpeg renders on real encoded clips (probed for duration, resolution, codecs
and loudness, with burned-in subtitles checked at the pixel level), and a fake
game whose engine imports and runs the generated plugin. Install the toolchain
first:

```sh
sh benchmarks/setup-task-tools.sh
```

It puts static ffmpeg/ffprobe, a pyserial venv and a subtitle font under
`$TERMUX_CODE_BENCH_TOOLS` (default `/tmp/termux-code-bench-tools`). On Termux,
use `pkg install ffmpeg python` and `pip install pyserial`, then point that
variable at a directory with the same layout (or set `BENCH_FFMPEG`,
`BENCH_FFPROBE`, `BENCH_PYTHON`). The car, the footage and the game are still
simulations; the transport, encoder and plugin loader are real.

From a repository checkout:

```sh
node scripts/prompt-scorecard.mjs
node scripts/prompt-scorecard.mjs --json
node scripts/prompt-scorecard.mjs --run benchmarks/advanced-baseline.jsonl --run ./next-run.jsonl
```

Pass runs oldest to newest. The scorecard compares each case with its latest recorded outcome in the same mode and comparison profile. A focused or interrupted run does not overwrite results for cases it did not finish. Set an optional `profile` (a lowercase identifier such as `linux-horde-95s`) in the suite header. Change it when the time budget, available tools, or another benchmark condition changes so the tracker does not mistake the new setup for an improvement. Older unprofiled runs still compare with other unprofiled runs. Use `--catalog path.json` with a different suite. Change the suite ID when changing the prompts or acceptance criteria. The tracker is offline: it never calls a model, executes a test payload, or reads chat history.

## Recording a run

Use one JSON object per line and preserve the planned case IDs. Keep prompt text in the catalog, not in the run. A run may be truncated; missing results and cases never submitted stay visible.

```jsonl
{"stage":"suite","suite":"advanced-local-v1","mode":"live","source":"Linux follow-up","revision":"exact-commit-sha"}
{"stage":"start","id":1}
{"stage":"result","id":1,"exit":null,"deadline":true,"reason":"no_final_result","tools":null,"elapsedMs":75000,"signals":["empty_reply"],"pass":false,"checked":false}
{"stage":"complete"}
```

Modes: `live` for hosted-model attempts, `controlled` for scripted-gateway checks, and `offline` for deterministic tools. Accepted signals are `empty_reply`, `tool_protocol`, `approval_denied`, and `provider_queue`. Use `toolTrace` for observed tool **requests**, not successful executions; `tools` is the runtime’s recorded tool-result count. Omit unavailable values instead of guessing. Use coarse reason codes, not raw provider diagnostics or customer data.

Record `pass:true` and `checked:true` only after checking the requested output with an independent test. To call a live case **verified end to end**, also require exit code 0, a positive tool-result count, and `verification:"end_to_end"` from the benchmark verifier. Use that marker only after verifying the complete task, not just static artifact shape or the model’s final prose. Controlled and offline passes never count as verified live prompts.

`BASELINE.md` is generated with `node scripts/prompt-scorecard.mjs > benchmarks/BASELINE.md`. The existing baseline spanned more than one checkout state and should not be used for single-commit attribution.

To replay the recorded OBD-II case using the CLI and two synthetic captures:

```sh
node benchmarks/check-obd-frames.mjs > /tmp/obd-run.jsonl
node scripts/prompt-scorecard.mjs --run benchmarks/advanced-baseline.jsonl --run /tmp/obd-run.jsonl
```

The verifier checks sensor values, units and trouble codes in the CLI output. An independently checked offline command may record `verification:"local_cli"` with zero model tool results. This counts as an offline fixture pass.
