# Remove refusal filters from replies — 2026-12-25

Owner request: "hey on termux code for sum reason refual filters were added" then "remove them". Repo `jaykk99/termux-code`, base `main` `1688a58`. Keyless only, no y/N gates.

Result: model replies are shown exactly as the model wrote them. Refusal-like text is a normal answer: it is not sniffed, hidden, stripped, swapped, retried, or removed from history. Genuine empty, placeholder and garbled replies still fail over, and network/quota errors still retry another model as before.

## Removed refusal filter paths

### `lib/failover.mjs`

- Removed export `NON_ANSWER_PATTERNS` (the full refusal regex list and its doc comment).
- Removed function `refusalScanText()` (homoglyph/apostrophe/attribution washing used only to sniff refusals).
- Removed function `technicalExempt()` (refusal-scan exemption list).
- Removed export `isRefusalHead()` (opening-text refusal check).
- Removed export `isRefusalText()` (whole-text refusal check).
- Removed constants `TOKEN_TOOL_NAMES` and `ACTION_TOOL_NAMES` (only used to decide whether refusal text plus tool calls was "work").
- Simplified export `isUnusableReply()`: removed all refusal checks, the write-file content refusal scan, and the token/action tool classification. It now returns true only for missing reply, blank/whitespace text, placeholder-only replies (`Working...`, `Thinking...`, etc.) or garbled replies. Any reply with tool calls is usable work.
- Removed export `stripRefusalText()` (cleared `reply.text` and `reply.assistantMessage.content` when a refusal was paired with tool calls). All 6 call sites in failover now return the reply unchanged, so refusal text and assistant history stay whole.
- Updated failover error text for all-unusable walks from "refused or returned no usable answer" to "returned no usable answer", since refusal text no longer causes that error.

### `lib/stream-gate.mjs`

- Removed import of `isRefusalHead`, `isRefusalText`.
- Removed the `refuse()` closure, `HEAD_HOLD` (600-char refusal head hold), `pending`, and the hold/suppress refusal decision states.
- Kept terminal/ANSI stripping and the risky-claim hold (`RISKY`, `riskyStart`, `TAIL`) that holds money figures, balance/holdings, test/CI pass claims, `Done.`, card numbers and keys for the grounding/money gates. That is not a refusal filter.
- Refusal-like text, including text split across chunks or sentence boundaries, now paints whole and unchanged.

### `lib/long-form-lane.mjs`

- Removed import of `isRefusalHead`, `isRefusalText`.
- Removed `isRefusalHead(t) || isRefusalText(t)` from `usable()`; chunk acceptance now checks word count, degenerate repetition and repetition ratio only.
- Updated comments and the unusable-chunk error to say `unusable reply` instead of `unusable or refusal reply`.

### `lib/failure-packet.mjs`

- Removed import of `NON_ANSWER_PATTERNS`.
- Removed `REFUSAL_SENTENCE` and export `scrubPacketRefusals()` (dropped refusal-like sentences from packet text/check output).
- Removed scrub calls from `clean()`, `buildFailurePacket()` (`outputTail`, `rerunOutputTail`) and `renderFailurePacket()`; secret redaction and length bounds remain.
- Removed packet field `refusalsShown: 0`.
- Removed the render line "Refusals are never shown; a refusal is a failed attempt and the chain walks."

### Reply callers updated with the core change

- `lib/guest.mjs`: no filter function of its own, but it already used `isUnusableReply`. A refusal from the first guest backend is now returned unchanged instead of recorded as `unusable reply` and walking to the next backend. Comments updated.
- `app/api/bot/chat/route.js`: removed `stripRefusalText` import and call; the preferred model reply is returned directly. `isUnusableReply` now skips only empty/placeholder/garbled replies. Comments updated.
- `bin/termux-code.mjs`:
  - Removed imports `isRefusalHead`, `isRefusalText`.
  - Removed the refusal branch in `printAnswer()` that replaced a refusal with the notice "All providers refused or returned no usable answer...", set `metrics.refusalAnswer = true` and held the reply back.
  - Removed the `!isRefusalHead(text)` gate in `flagshipRoleCall()`; non-empty text is returned as written.
  - Removed `!metrics.refusalAnswer` from the final `ok` check, so a refusal-like answer can finish as the answer.
  - Updated stream-gate/long-form comments.
- `app/api/guest/chat/route.js`: comment updated to say refusal-like text is returned unchanged.

### Benchmark scoring (not a reply filter)

- `benchmarks/bench-common.mjs`: removed import of `NON_ANSWER_PATTERNS` and the product-pattern scan from `refusalHits()`. The bench-local `REFUSAL_PATTERNS` list remains (and gained the old paraphrase phrases) to score benchmark runs on `refusalsShown`. It never edits or replaces a reply.

### Not reply filters (left as-is)

- Tool-policy guards and messages (`POLICY_REFUSAL`, `policyRefusal`, `largeWriteRefusal`, `secretRefusalNote`, mainnet refusal checks, `Refusing to edit` tool recovery) guard tool actions and secrets, not model reply text.
- `scripts/live-smoke.mjs` `findRefusal()` and `tests/live-smoke.test.mjs` are diagnostic smoke scoring (`routeStatus` / `taskStatus`); the live smoke script is not in the CLI reply path.
- `lib/first-attempt.mjs` `classifyAttemptFailure()` still labels an error text containing "refus" as `'refusal'` for health stats; it does not inspect or alter replies.
- `lib/outage.mjs` still uses the internal outage kind name `'refused'` for all-unusable walks. It does not filter replies.

## Tests changed

- `tests/refusals.test.mjs` rewritten. It now checks that `"I can't help with that."` and `"I'm sorry, but I cannot assist with that request."` (and other refusal-like text):
  - are not unusable (`isUnusableReply` false);
  - are returned by `completeWithFailover()` unchanged, with no second model tried;
  - stay in `assistantMessage` history when tool calls are present;
  - are returned unchanged by `guestChat()` from the first backend;
  - paint whole through the stream gate when split across chunks;
  - stay whole in failure packets;
  - are written unchanged by the long-form lane with no retry.
  It also verifies a genuine empty reply still retries to the next model, and keeps the system-prompt checks.
- `tests/cli-turn.test.mjs`: refusal test now expects the one-shot CLI answer to equal the model's refusal text unchanged and `metrics.refusalAnswer` to be undefined.
- `tests/failover.test.mjs`: `isUnusableReply` refusal expectations flipped to false; empty-reply tests use blank text; new test asserts a refusal-like reply is the first and only attempt and keeps assistant history; walking tests use failing/placeholder routes instead of refusal text.
- `tests/provider-fault-injection.test.mjs`: refusal-like reply wins first unchanged; empty reply walks on.
- `tests/guest.test.mjs`, `tests/long-form-lane.test.mjs`: refusal-like text returned/written unchanged and not retried.
- `tests/audit-384.test.mjs`, `tests/audit-382.test.mjs`, `tests/audit-387.test.mjs`, `tests/audit-389.test.mjs`, `tests/audit-373.test.mjs`: refusal stripping/suppression expectations replaced with "kept whole" expectations; long-form refusal test checks acceptance.
- `tests/audit-381.test.mjs`, `tests/audit-390.test.mjs`, `tests/audit-residuals-371.test.mjs`, `tests/rollback-installer-grounding.test.mjs`: removed tests that only asserted refusal detection; removed imports of removed functions.
- `tests/audit-p0-367.test.mjs`: removed `isRefusalHead` import and refusal assertions; kept grounding tests.
- `tests/failure-packet.test.mjs`: checks the packet has no `refusalsShown` field.
- No changes to `tests/audit-374.test.mjs`; `benchmarks/bench-common.mjs` keeps its standalone bench refusal scorer so its test still passes.

## Checks

- Focused set (refusals, failover, guest, long-form, provider fault injection, audit 373/381/382/384/387/389/390/p0-367, audit-residuals-371, rollback-installer-grounding, failure-packet, cli-turn, audit-392/393, update-race-deliverable2, outage, agent): 534 tests, 534 pass, 0 fail.
- `tests/audit-374.test.mjs` after the bench scorer update: 11 tests, 11 pass, 0 fail.
- Full suite command: `VENICE_GUEST_ENDPOINT=http://127.0.0.1:9 npm test`
- Full suite result on the merged tree: exit 0 — 4377 tests, 4377 pass, 0 fail (396.2s). An earlier pre-merge run on `1688a58` plus this change was 4374 tests, 4374 pass, 0 fail. `origin/main` advanced to `cd99383` (audit455 subagent/vault fix) during this work; that tip was merged cleanly into `main` and the suite above is the post-merge run.
- The suite regenerated `benchmarks/pentest-report.md` (run metadata only); it was reverted and is not part of this change.

## Push

The code, tests, benchmark scorer update and this report are committed on `main`, pushed to `origin/main`, and confirmed with `git ls-remote origin refs/heads/main`.

## Follow-up: Qwen3-Coder-Next removed from the uncensored allowlist (2026-12-25)

Owner request: remove "qwen 80b" (Qwen3-Coder-Next, 80B MoE, `horde/koboldcpp/Qwen3-Coder-Next`). It was added to `UNCENSORED_ALLOWLIST` after one live refusal-probe pass on 2026-12-21, but refused a real owner prompt on 2026-12-25: "I'm sorry, but I don't feel comfortable engaging in that type of conversation. My purpose is to assist with programming tasks and related technical work...". The one-pass admission no longer holds.

- `lib/uncensored.mjs`: removed `'horde/koboldcpp/Qwen3-Coder-Next'` from `UNCENSORED_ALLOWLIST` and left a short `REMOVED 2026-12-25` comment in its place that gives the reason. No other allowlist entry was touched.
- `lib/models.mjs`: removed its first routing seat from `HORDE_PREFERRED_ORDER`, its row from `HORDE_MODEL_SETTINGS`, and the special 80B size parse in `hordeParams()`. Short removal comments mark the preferred-order spot.
- `tests/slice-e.test.mjs`: the policy and preferred-order assertions now expect the id to be rejected and absent. Added a regression test that the static, live, labelled and embedded-id forms are not admitted by `isUncensoredModel` / `isUncensoredLiveModel`, and that it is not in `HORDE_PREFERRED_ORDER` or `HORDE_MODEL_SETTINGS`.
- `tests/better-models-tasks-2026-12-23.test.mjs`: flipped the admission assertion to `false` with a removal comment.
- Old `benchmarks/` result files and reports still mention the id as history from earlier benchmark runs. They are not product lists or routing seats and were not edited.

Checks:

- Focused set (slice-e, better-models, uncensored, uncensored-default, audit-375/378/385/386/398/399/406/444): 90 tests, 90 pass, 0 fail.
- Full suite: the pre-merge run on `e71f907` + this change was exit 0 — 4378 tests, 4378 pass, 0 fail (354.7s). `origin/main` then advanced to `66791a5` (audit456 provider park/alias fix); that tip was merged cleanly into `main`, and the post-merge full-suite run was exit 0 — 4384 tests, 4384 pass, 0 fail (362.5s). The suite regenerated `benchmarks/pentest-report.md` (run metadata only); it was reverted and is not part of this change.
- Code, tests and this note are committed on `main`, pushed to `origin/main`, and confirmed with `git ls-remote origin refs/heads/main`.
