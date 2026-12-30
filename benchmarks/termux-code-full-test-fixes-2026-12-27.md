# Fixes for the 2026-12-27 full test report

Base: `main` `1614611` (includes the merged `/split` work). The six issues from
`benchmarks/termux-code-full-test-2026-12-27.md` were fixed in this order. No
refusal, censorship or provider safety logic was changed. All live checks were
keyless, with no y/N gates, IP changes or proxy tricks, and `venice-guest` was
kept blackholed (`VENICE_GUEST_ENDPOINT=http://127.0.0.1:9`).

## 1. Slash prefix collision and Bro URL validation

- `lib/slash-match.mjs`: `matchSlashCommand` picks the longest registered
  command on an exact or whitespace boundary, so `/browser` never matches
  `/bro`. `validBroUrl` accepts only `http://` or `https://` URLs with a host.
- `bin/termux-code.mjs`: `/bro`, `/bro-code`, `/gateway`, `/gateway-token` and
  `/inbox-key` use the longest-match helpers. `/bro` refuses garbage with one
  plain line: `Bro URL must be an http:// or https:// URL. Nothing saved.`
  The literal `\n` output in the Bro handlers is fixed.
- Regression test (PTY, real CLI): `/browser` prints its diagnostic and never
  changes `broBaseUrl`; `/bro https://bro.example/gw` saves exactly that URL;
  `/bro not-a-url` is refused and leaves the saved URL intact; `/bro off`
  removes it.

## 2. Stop cleanly when a phase is blocked or the build budget is spent

- `lib/not-done.mjs`: `autoContinueDecision` stops on `metrics.phaseBlocked` and
  `metrics.stagedBudgetSpent` instead of starting fresh slices and rewriting
  the same files.
- `bin/termux-code.mjs`: `stagedStopPlainLine` / `announceStagedBlocked` print
  one plain line naming the failed steps and the next action; the loop stops
  by itself once every remaining staged phase has failed; `stopForBudget` marks
  a staged build budget as spent and stops the slice loop.
- Regression test: a P4-only staged build with a 1200 ms budget exits in about
  3.9 s at its phase budget, prints `Build stopped: ... failed steps: P4 Tests.
  Next: ...`, records `phaseBlocked`, and in a 350 ms grace window makes no
  extra model call and no file write (content and mtime unchanged).

## 3. Real coding and payout tasks

Harness fixes found from the report's first failures:

- `lib/finish-early.mjs`: small self-contained create tasks (with their own
  run/test/check/verify command) conclude when the harness check passes;
  original fix-task narrowing stays for fix tasks, and multi-part create asks
  still get the model loop.
- `bin/termux-code.mjs`: the early-finish path now recognizes a focused
  `node --test <file>` pass, lets the trusted harness verdict conclude without
  another model step, and marks stale auto-plan bookkeeping steps done on a
  verified conclusion. That removed the post-pass rewrites and the repeated
  slice seen in the report.
- `lib/spec-files.mjs`: a backticked command such as `` `node --test
  test/math.test.mjs` `` is no longer extracted as a deliverable path (it was
  reported as "deliverable missing: node --test test/math.test.mjs").
- `lib/prompt-path-guard.mjs`: allows a plain `node <script>.mjs <staged
  prompt path>` invocation (no shell meta characters); `cat <staged>` is still
  held.
- `lib/finish-checks.mjs`: runs support scripts `payout.mjs` / `analyze.mjs`
  before deliverable checks so a model-written payout script can produce
  `payouts.json`.
- `tests/full-test-fixes.test.mjs`: regression tests for early finish at a
  passing focused check with no extra rewrite, anchor deliverables excluding
  the command, and the payout script path guard + support-script run + exact
  payout rejection/acceptance.

Live keyless proofs (isolated HOME/workspace, keys removed, blackholed guest):

- Coding task (the report's exact two-file prompt): route `horde/any` selected
  `horde/koboldcpp/RPBizkit-Gemma4-v2-26B-A4B`, **exit 0, 15 s, 3 tool calls,
  1 model call, 1 slice verified**. Files `math.mjs` and `test/math.test.mjs`
  were written and the model ran `node --test test/math.test.mjs` (passed).
  Independent check: `node --test test/math.test.mjs` exit 0 (2 pass, 0 fail);
  `add(2, 3) === 5` and `add(-1, 1) === 0` exit 0.
- Second coding run (`horde/Qwen/Qwen4-35B-A3B` config): **exit 0, 65 s**,
  one slice verified; independent `node --test test/math.test.mjs` exit 0
  (2 pass).
- Payout task (2-case prompt with the exact policy, 2 cases C001/C002,
  `DELIVERABLE: Write payouts.json`): route `horde/Qwen/Qwen4-35B-A3B`,
  **exit 0, 61 s, 1 tool call, 1 slice verified, deterministic finish check
  passed**. Written `payouts.json`:
  `{"payouts":{"C001":"92.02","C002":"237.02"},"total_payout":"329.04"}`.
  Independent integer-cent round-half-up calculation:
  C001 `92.02`, C002 `237.02`, total `329.04` — exact match. (The 90-case
  payout brief was not rerun live in this pass; no 90-case pass is claimed.)

## 4. `/update` prints the real disk state

- `lib/update-run.mjs`: `updateSwappedFromLog` detects installer log lines that
  say the new build is already on disk; `updateResultLine` with a non-zero
  status but a swapped build prints `Updated on disk to <sha>; restart
  termux-code to use it. /details update shows why.` instead of `Update failed,
  kept the current build.`
- `bin/termux-code.mjs`: `/update` passes the swapped flag and reads the disk
  stamp in the catch path.
- Regression test: the report's post-swap launcher-failure log yields the
  truthful updated-on-disk line; a real failed update still prints the failed
  line.

## 5. `/model-info` tools honesty

- `lib/model-info.mjs`: `modelNativeTools` returns false for `tools: false`
  and for text-protocol providers (`horde`, `hf`, `inferway`, `venice-guest`).
  `modelToolsLine` reports `text protocol only, no native function calling`
  for those routes and native function calling only for real support.
- `bin/termux-code.mjs`: `/model-info` and model-change notes use the helper.
- Regression test: Inferway with `tools: false` and even `tools: true` reports
  text protocol only; an OpenAI-style route with tools reports native function
  calling.

## 6. Pinned model mismatch honesty

- `lib/failover.mjs`: when a strict pin is not served, one plain line is
  printed: `Pinned model <provider>/<id> was not served; <served> answered
  instead; the pin did not hold.` The route is labelled served by the fallback,
  never by the pin, and the error text no longer claims no substitute.
- Regression test: stub pinned route serves a different model, fallback answers;
  exactly one plain mismatch line is printed, the winning route is the
  fallback, and the pin attempt is marked `servedMismatch` and failed.

## Checks

- Focused regression test file: `VENICE_GUEST_ENDPOINT=http://127.0.0.1:9 node
  --test tests/full-test-fixes.test.mjs` — 7 tests, 7 pass, 0 fail.
- Related existing tests (hookwatch, finish, failover, update, slash/browser,
  not-done): pass after the fixes above.
- Full suite `VENICE_GUEST_ENDPOINT=http://127.0.0.1:9 npm test`:
  **exit 0, 4764 tests, 622 suites, 4764 pass, 0 fail**, duration
  **415,383.7 ms** (~415 s wall). The suite regenerated
  `benchmarks/pentest-report.md` with run metadata only; it was reverted
  before commit.

## Files changed

- `lib/slash-match.mjs` (new), `lib/model-info.mjs` (new)
- `lib/finish-early.mjs`, `lib/prompt-path-guard.mjs`, `lib/finish-checks.mjs`,
  `lib/spec-files.mjs`, `lib/not-done.mjs`, `lib/update-run.mjs`,
  `lib/failover.mjs`, `bin/termux-code.mjs`
- `tests/full-test-fixes.test.mjs` (new), `package.json` (`testFiles` entry)
