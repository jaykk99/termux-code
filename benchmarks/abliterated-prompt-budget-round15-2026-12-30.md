# termux-code round 15: AbliteratedAI prompt budget and pinned-route recovery — 2026-12-30

Starting main: `2b34f8c`. Feature commit: `876839a`. Owner main `b1bcdf4` was merged in `87fc148`; owner PR #523 (`aea49b0`) was merged in `007576e` before the final push.

Scope: termux-code app code, tests, and reports under `benchmarks/` only. No files under `workers/` were changed. No refusal or censorship instruction was added, changed, or removed. No provider cap, IP, key, or signup rule was bypassed. The user message is never truncated.

## What changed

- **Smaller compact system and step prompt** — `lib/abliterated-prompt.mjs` now builds a 1,556-char system with all 51 tools (1,358 chars with the 22 tools offered on the failing ask and its task context). It keeps every tool name, keeps the text tool call protocol (`<tool_call>…</tool_call>` and `<tool_result …>`), keeps the auto-approve and direct-engineer rules, and adds no refusal/censorship text. Base rules are shorter, core tool hints use fixed short signatures, and the task anchor is capped at 200 chars. `prepareAbliteratedMessages` still keeps the last message whole and trims only old history.
- **Strict-pin reply alias accepted** — `lib/agent.mjs`'s direct strict-pin check now uses the shared `servedAliasExempt` table, just like the failover wrapper. Before this, AbliteratedAI's real reply model `deepseek-v4.1-flash-uncensored` was rejected for a request to `deepseek-v4.1-flash-abliterated`; the failover then added a repair message and retried GLM with a taller prompt. This was the hidden reason the owner's first step reported 3,681 chars.
- **Long-prompt 403 never marks the route unusable** — `lib/failover.mjs` now treats a prompt-length gate as a per-request refusal in `recordAttempt`: no provider/model park, no run failure, no model-recent-failure mark, no scope failure, no health/swarm failure record, and no 403 auth park. The route stays in the plan for the next step.
- **Fallback winner does not displace an eligible strict pin** — when the user pinned a route and that route is still in the plan, a fallback that answered the current step no longer jumps ahead of the pin on the next step. If the pin itself really failed the run (timeout, cap, outage), it is absent from the plan and the previous winner behaviour is unchanged.
- **Tests** — new `tests/abliterated-prompt-budget-round15-2026-12-30.test.mjs`: the failing ask's whole user message fits in at most 3,300 chars with all 51 tools and max task context; all tool names stay; no refusal/censor words; strict-pin alias is accepted through `complete()` and failover; one long-prompt 403 followed by three steps makes three real requests at the pinned route with no park/cap/bad/quota/run-failure mark.

## Prompt-size breakdown (same failing ask)

Command shape measured with a local fake-fetch capture of the real CLI (no provider request spent):

`node bin/termux-code.mjs -p "Write a short node script to a file named t.js that prints the sum of 1..100. Then run it and tell me the output." --model deepseek-v4.1-flash-abliterated --outage-wait 0 --provider-wait 5 --timeout 8 --max-turns 1`

| Part | Before (`2b34f8c`) | After (`876839a`) |
| --- | ---: | ---: |
| System: role + core rules | 770 | 535 |
| System: text tool protocol | 255 | 231 |
| System: available tools line (22 offered) | 415 | 375 |
| System: task context (deliverable/step anchor) | 337 | 217 |
| **System total** | **1,777** | **1,358** |
| User ask (kept intact) | 113 | 113 |
| App workflow scaffolding (`[Research how first]…`, kept intact) | 1,298 | 1,298 |
| Separator between ask and scaffold | 2 | 2 |
| **User message total** | **1,413** | **1,413** |
| History | 0 | 0 |
| **First-step total** | **3,190** | **2,771** |

- With all 51 tools, max 200-char task context, and the same whole user message, the after prompt is **3,184 chars**, under the requested 3,300 target.
- In the captured six-step flow after the fixes, every request stayed between **2,449 and 2,989 chars**, all under 3,300.
- Before the fixes, the real owner run's Step 1 was **3,681 chars**. The fresh first request was 3,190; rejecting DeepSeek's `-uncensored` reply alias made failover retry with a 399-char `[swarm repair]` user message added to the same user turn. My capture of that pre-fix retry was **3,591 chars** (3,190 + 399 + 2 separator); the owner's project context/tools added the other 90 chars. After the alias fix this retry no longer happens.

## Checks run

| Check | Command | Result |
| --- | --- | --- |
| Focused round 15 + round 14 + round 11/audit3 | `env -u TMUX -u TMUX_PANE TMUX_TMPDIR=/tmp/tmux-hw VENICE_GUEST_ENDPOINT=http://127.0.0.1:9 node scripts/run-tests.mjs tests/abliterated-prompt-budget-round15-2026-12-30.test.mjs tests/abliterated-length-gate-round14-2026-12-30.test.mjs tests/audit3-core.test.mjs tests/provider-timeout-failover-2026-12-29.test.mjs` | Pass: 23/23. |
| Full suite, pre-merge | `env -u TMUX -u TMUX_PANE TMUX_TMPDIR=/tmp/tmux-hw VENICE_GUEST_ENDPOINT=http://127.0.0.1:9 npm test` | **Exit 0: 5100 tests, 635 suites, 5100 pass, 0 fail.** Log: `/tmp/round15-full1.log`. |
| Full suite, after merging owner main `b1bcdf4` | same command | **Exit 0: 5101 tests, 635 suites, 5101 pass, 0 fail.** Log: `/tmp/round15-full2.log`. Focused round15 + Venice guest test after merge: 8/8 pass. |
| Focused, after merging owner PR #523 (`aea49b0`) | `env -u TMUX -u TMUX_PANE TMUX_TMPDIR=/tmp/tmux-hw VENICE_GUEST_ENDPOINT=http://127.0.0.1:9 node scripts/run-tests.mjs tests/abliterated-prompt-budget-round15-2026-12-30.test.mjs tests/abliterated-length-gate-round14-2026-12-30.test.mjs tests/auto-uncensored-round13-2026-12-29.test.mjs tests/venice-two-2026-12-29.test.mjs tests/gateway-routes.test.mjs tests/only-two-models-2026-12-29.test.mjs tests/audit3-core.test.mjs tests/provider-timeout-failover-2026-12-29.test.mjs` | **Pass: 78/78.** The full suite was not rerun after the final owner merge; the 5101-test run above was on the previous main. |
| Real HOME isolation | `find "$HOME/.termux-code" -type f -print0 \| sort -z \| xargs -0 sha256sum \| sha256sum` | Matches baseline: `590c6942f4d4fe1053b237b592eaa63d1845294d066e0513b9de654672bb437e`. |
| Workers untouched | `git diff --stat -- workers/` | Empty; every `workers/` file unchanged. |

## Live proofs (2026-12-30 UTC)

**Not obtained live: the provider's keyless trial returned HTTP 403 `trial_verification_required` even for tiny short prompts from this VM IP during this work.** The short-body 403 is the normal verification cap, not a prompt-size gate, so the app correctly capped it and fell back. No bypass was attempted.

| Time (UTC) | Probe | Result |
| --- | --- | --- |
| 02:34 | Real app, temp HOME/project, exact owner DeepSeek command + `--outage-wait 0` | Step 1 `[route] pinned route abliteratedai/deepseek-v4.1-flash-abliterated failed (capped: AbliteratedAI trial verification required (HTTP 403); verify in the Playground at https://abliteratedai.io/playground or use a personal key); answered by vireonix/auto.` No `t.js` was produced. Temp caps file: `abliteratedai` requests 1, answers 0, capped true at 02:34:16 UTC, cooldown null. Log: `.tmp-round15/live-evidence/deepseek/run.log`. |
| 02:36:54 | Direct POST DS, body `Reply with exactly: ok`, 16 max tokens | HTTP 403 `trial_verification_required`. |
| 02:38:18 | Direct POST GLM, body `Reply with exactly: ok`, 16 max tokens | HTTP 403 `trial_verification_required`; no `retry-after` or reset header. |
| 03:00:04 | Direct POST DS, same tiny body | HTTP 403 `trial_verification_required`. |
| 03:02:30 | Direct POST DS, same tiny body | HTTP 403 `trial_verification_required`. |
| 03:13:35 | Direct POST DS, same tiny body | HTTP 403 `trial_verification_required`. |
| 03:00 | Real app, `--model auto`, ask `Reply with exactly: ok` | Local exact-reply shortcut answered `ok` via `local/exact-reply`; this is **not** a model-route proof. |
| ~03:01 | Real app, `--model auto`, ask `What is 2 + 2? Give the number.` | Exit 1, honest all-out block: AbliteratedAI DeepSeek `trial verification required (HTTP 403)`; GLM `same AbliteratedAI daily cap reached; not tried`; Horde GLM Steam `timed out`; `Auto (uncensored only) did not use any normal route.` Temp caps: `abliteratedai` requests 1, `horde-glm-steam` requests 0, `vireonix` requests 0, `grexlabs` requests 0. Log: `.tmp-round15/live-evidence/auto2/run.log`. |

What the live commands did show:
- The app now sends a **2,771-char** first-step prompt for the exact failing ask (not 3,681).
- `--model auto` names all three canonical uncensored routes and why each failed, and calls no normal route.

What is **not live-proven**:
- Pinned DeepSeek or GLM answering the exact ask for steps 1 and 2: blocked by the provider's short-body 403 on this IP at the times above, not by a prompt-size gate.
- `--model auto` answering from an uncensored route: AbliteratedAI was at 403 and Horde GLM Steam timed out.

Local non-live check (fake fetch, no provider calls): the exact CLI command after the fixes made six requests (2,449–2,989 chars), each answered by `abliteratedai/deepseek-v4.1-flash-abliterated`, wrote `t.js` through the text tool protocol, and ran it. This proves the app-side flow, but it does not replace the blocked live proof.

## First thing still broken

The AbliteratedAI public trial from this VM IP is refusing every prompt, even a tiny `Reply with exactly: ok` direct body, with HTTP 403 `trial_verification_required` (02:36, 02:38, 03:00, 03:02, 03:13 UTC). There is no reset-time header. This is outside the app code and cannot be fixed without waiting for the shared allowance/verification window to reopen or using a personal key (both outside the rules).

After that, the remaining code limit is intentional: a user ask longer than about 2,000 chars plus the app scaffold can still exceed the ~3,500-char total gate. The app keeps that user message whole, reports the measured size, does not park the route, and lets the next smaller step hit the pinned route again.

## Need from the owner

- Rerun the three live proofs when the shared AbliteratedAI trial allows short requests again (or with a personal key under the owner's control). The code and temp-HOME commands are ready; no probe files were pushed.
- If the trial stays at 403 after reset, confirm whether the shared trial is now gated per IP for the rest of the day; the app will report that honestly as a short-body verification cap and keep failing over.
