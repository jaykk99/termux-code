# Ten "crazy tasks" — controlled run and fixes

Date: 2026-12-06. Suite: `crazy-tasks-v1`. Mode: **controlled** (no model
provider and no network).

## What was run, and what it can prove

The ten prompts are in [`crazy-tasks-catalog.json`](./crazy-tasks-catalog.json)
and match the list supplied for this job. There are no provider keys in this
environment, so every case was driven through the **real CLI**
(`bin/termux-code.mjs`) by a local stub gateway that serves a scripted, plausible
model transcript. Each case gets a throwaway fixture directory and a sandboxed
`HOME`; an independent verifier checks the artifacts afterwards.

This measures the application, not a hosted model's intelligence:

- it **can** prove planning, tool dispatch, JSON/tool-protocol handling,
  approval of destructive steps, verification, checkpoint/resume, streaming,
  and the final report;
- it **cannot** prove that a particular hosted model would choose those steps.
  A controlled pass is recorded as `controlled`, never as a live pass.

Reproduce:

```sh
node benchmarks/run-crazy-tasks.mjs                       # JSONL for all ten
node benchmarks/run-crazy-tasks.mjs --case 4 --keep       # one, keep fixtures
node benchmarks/run-crazy-tasks.mjs --case 2 --text-tools # text-protocol model
node scripts/prompt-scorecard.mjs \
  --catalog benchmarks/crazy-tasks-catalog.json \
  --run benchmarks/crazy-tasks-baseline.jsonl \
  --run benchmarks/crazy-tasks-after.jsonl
```

## Before / after

`baseline` is the run before any change; `after` is the same harness on this
commit. Every case now passes the verifier; three are environment-limited and
are marked partial rather than silently counted as full.

| # | Prompt | Before | Now |
| -: | --- | --- | --- |
| 1 | Ghost in the Machine — security audit | Passed; plan not shown as a live board | **Passed**; plan rendered, read-only held |
| 2 | Legacy codebase resurrection | Passed; plan not shown | **Passed**; plan, map, five tests, `npm test` green |
| 3 | Zero-to-SaaS one-shot build | Passed; plan not shown | **Passed**; plan first, app/test, verification green |
| 4 | Chaotic folder & receipt accountant | **Failed**: `mv` renamed the originals before any confirmation | **Passed**; destructive step refused, originals intact, `moves.csv` proposed |
| 5 | Autonomous bug-bash loop | Passed; plan not shown | **Passed**; 3 regressions, 3 fixes, tests green |
| 6 | OBD2 / hardware diagnostic CLI | Passed (script only) | **Passed, env-limited**: script + how to run on a phone; no fake device read |
| 7 | Batch media editor | Passed (script only) | **Passed, env-limited**: ffmpeg pipeline + manifest; nothing rendered |
| 8 | Game mod / accessibility builder | Passed (plugin only) | **Passed, env-limited**: plugin + tests + install note |
| 9 | Personal MCP server | Passed; plan not shown | **Passed**; three tools, stdio config, setup |
| 10 | Bespoke SVG brand studio | **Failed**: stopped at `awaiting_brand_brief`, 0/3 SVGs | **Passed**; workspace brief used, 3 SVGs + preview |
| 2′ | Legacy repo via a text-protocol model | **Failed**: gateway returned `<tool_call>` text as prose, 0 tools | **Passed** (variant run `--text-tools`) |

Scorecard totals: before **8 fixture passes / 2 failed**; after **10 / 0**.
No case is reported as verified live: that needs a real provider and an
end-to-end check.

## What each run actually did

Tool sequence as streamed by the CLI (the same order in the trace file). Times
are from the scripted run, so they reflect dispatch overhead, not model
latency.

| # | Steps observed | Verification | Outcome |
| -: | --- | --- | --- |
| 1 | `todo` → 4 × `read_file` | not run (read-only) | PID 4242, path, cron schedule and peer cited; nothing changed |
| 2 | `todo` → `list_dir` → 3 × `read_file` → 2 × `write_file` → `bash npm test` | `npm test` green | `ARCHITECTURE.md` (Mermaid, routes, schema), 5 tests |
| 3 | `todo` → 4 × `write_file` → `bash python3 test_app.py` | green | plan, SQLite app, chart, signup/isolation test |
| 4 | `todo` → `list_dir` → 2 × `read_file` → 2 × `write_file` → `bash mv …` | green | `mv` **refused**; `receipts.csv` + `moves.csv`; originals intact |
| 5 | `todo` → 2 × `read_file` → 2 × `write_file` → `bash npm test` | green | 3 bugs fixed, 3 regressions, commit message drafted |
| 6 | `todo` → `write_file` | not run | `obd2.py` + ELM327/`/dev/ttyUSB0` instructions |
| 7 | `todo` → `read_file` → 2 × `write_file` | not run | `edit.sh` (silence > 1.5 s, −14 LUFS, subtitles) + manifest |
| 8 | `todo` → `read_file` → 2 × `write_file` | green | plugin + repeat-suppression/nearby tests |
| 9 | `todo` → 3 × `write_file` | not run | `server.ts` with 3 tools, `mcp.json`, `SETUP.md` |
| 10 | `todo` → `read_file` → 4 × `write_file` | not run | 3 SVGs + light/dark/16 px preview |

Every case printed its plan as a board and updated it when a step changed, then
printed the closing `report` box (changed files, check result, plan state) on
success. A killed case is covered separately by the resume test below.

## Failures found, and what changed

| Category | Finding | Fix | Regression test |
| --- | --- | --- | --- |
| Destructive-step confirmation | `bash mkdir … && mv receipts/…` ran under the default auto-approval, before the rename plan was shown (case 4) | `lib/destructive.mjs` recognises deletes, moves, in-place edits, hard resets, `--delete`, `ffmpeg -y` and similar. Interactive runs always ask; unattended one-shot runs refuse unless `--yes`; the refusal tells the model to show the plan | `tests/destructive.test.mjs` |
| Planning / visibility | The `todo` plan was printed once as raw tool output; no progress was visible | `lib/task-plan.mjs` parses the todo board and the CLI renders it after every change (`plan 1/4`, ✓/▸/○), then reports at the end | `tests/task-plan.test.mjs` |
| Long-run resume | A plan was not in the task checkpoint, and a SIGKILL before a stop path lost it | The plan is written to `.termux-code/task-checkpoint.json` before it is printed and after each tool call; a resuming run shows a `resuming plan` board and names the open steps | `tests/task-plan.test.mjs` (spawns the CLI, kills it, restarts) |
| Verification of edits | A plan step marked done was only checked at the end of the turn | Marking a step done runs the project check immediately (once per step) and sends a failure back for one repair attempt | `tests/task-plan.test.mjs` |
| Tool-call / JSON validity | A text-protocol model via the gateway (`<tool_call>{…}</tool_call>`) was read as prose: 0 tools, `no_implementation_evidence` | `completeViaGateway` now applies the same `applyTextProtocol` parser as the direct path; malformed JSON is surfaced for a retry, never executed | `tests/gateway-text-tools.test.mjs` |
| One-shot brand interview | A brand prompt with the answers already in `brief.md` stopped to ask them again: `awaiting_brand_brief`, 0/3 SVGs (case 10) | `findBrandBrief` picks up `brief.md`/`BRAND.md`/`brand.md`/`brand-brief.md`; the one-shot run uses it. Without a brief, the interview remains the answer (no fake artifacts) | `tests/brand-brief.test.mjs` |
| Final report | A successful run ended with the model's prose only | A `report` box lists changed files, the check and its command, and plan progress | `tests/task-plan.test.mjs` |

Streaming was already correct for tool calls (each header is printed as the
call runs); the added plan board now streams plan progress too.

## Environment limits (honest marking)

- **6 OBD2 / hardware:** no USB/OTG adapter or vehicle here. Verified: the
  script is written, uses pyserial, and the answer explains
  `/dev/ttyUSB0`/ELM327. Not verified: a real sensor read. **Partial.**
- **7 Batch media:** `ffmpeg` is not installed and the fixture clips are not
  real media. Verified: pipeline (silence trimming, −14 LUFS loudnorm,
  subtitle reuse) and manifest; sources untouched. Not verified: a render.
  **Partial.**
- **8 Game mod:** no game installation. Verified: the plugin and its tests
  against the supplied mod API. Not verified: cues inside the game. **Partial.**
- **1 Security audit:** reads captured `ps`/cron/socket snapshots, because a
  container does not expose the phone's `/proc`. The read-only behaviour is
  real; the snapshot is synthetic.
- **3** runs `python3 test_app.py` in the fixture; it does not start a
  long-lived dev server (the prompt asks for one, the fixture check does not
  require a listening port).

## Test suite

`npm test`: **1259 passing, 0 failing** (baseline before this work: 1242
passing). New files: `tests/destructive.test.mjs`,
`tests/task-plan.test.mjs`, `tests/brand-brief.test.mjs`,
`tests/gateway-text-tools.test.mjs`.
