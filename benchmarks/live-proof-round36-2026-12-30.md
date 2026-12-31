# Live proof — round 36 (2026-12-30)

Round 36 adds per-step route re-pick from the gate-passing routes, resumes a
slice from files already on disk after a failed step, gives a step 300s with
no first byte, and runs p1, p3, p4 and p5 with `--wait-for-reset`. Counted
lines use the round 34 final-file rule. No refusal, censorship or safety
filter was touched. No keys, signup, IP/VPN or session rotation were used.

**Result this round: counted lines 496 (308 on p3, 188 on p5); p1 and p4 counted 0. Attempted lines 1324 (487 p1, 308 p3, 341 p4, 188 p5). Running total: 8,144 + 496 = 8,640 / 20,000 (11,360 short).** All four runs exited 1 because not all 6 slices counted.

The first `--wait-for-reset` attempt gated before 00:00 UTC for all four
prompts and again after reset plus jitter (table below), then exposed a fatal
`fs.existsSync is not a function` bug in the new slice-resume path. It also
showed a 12s fast-direct cap on some picked routes even though the step budget
was 300s. Both bugs were fixed, the full suite was rerun green, and the four
prompts were rerun with `--wait-for-reset` after the reset window. The final
rerun gated once after reset for each prompt and produced the counted lines
above.

## Job 1 — per-step route re-pick

- `lib/slices.mjs`: `createGateRouteState`, `pickGateRoute`,
  `recordGateStepFailure`, `sliceStepLine`, `sliceResumeLine` and
  `buildSliceResumePrompt`. Gate-passing routes keep their gate ms.
  Before every step, the fastest live route with zero failures is picked;
  when every route has failed once, the fastest once-failed route is picked.
- `bin/termux-code.mjs`: in slice mode, `completeFor` picks one selected route
  before each step, prints `[step] slice S step N · route R · Mms · result`,
  and does not walk another route inside that step. On a failed step the route
  gets one failure and the loop moves to the next route. After 2 failures the
  route is dropped for the rest of the run and the CLI prints
  `[gate] dropped route R after 2 failures: reason`.
- The selected route is forced (`primary = pool = chain = [route]`, no queue
  race, no chain re-walk) and gets 300s with no first byte. A provider error,
  429/403/5xx, timeout or silence aborts that step and the next step picks the
  next alive gate route. Silence is never recorded as an answer.
- 17 step failures across the four final runs printed a step line and resumed.
  Routes dropped for the run (2 failures each): p1 apiaifree/free-ai,
  flm/auto, apisfreellm/free-ai, horde/any; p3 blockrun/stepfun/step-5-preview,
  flm/auto; p4 apiaifree/free-ai, horde/Qwen/Qwen3.8-Flash-Next; p5 none.

### Per-step route table (all steps)

| Prompt | Slice | Step | Route | ms | Result |
|---|---:|---:|---|---:|---|
| p1 | 1 | 1 | `apiaifree/free-ai` | 3676 | answered |
| p1 | 1 | 2 | `apiaifree/free-ai` | 4614 | failed: HTTP 429: APIsFreeLLM (no key) HTTP 429 |
| p1 | 1 | 3 | `flm/auto` | 3963 | answered |
| p1 | 1 | 4 | `flm/auto` | 22559 | answered |
| p1 | 1 | 5 | `flm/auto` | 37081 | answered |
| p1 | 1 | 6 | `flm/auto` | 3103 | answered |
| p1 | 1 | 7 | `flm/auto` | 3773 | answered |
| p1 | 1 | 8 | `flm/auto` | 24 | failed: rate-limited; try again shortly |
| p1 | 1 | 9 | `apisfreellm/free-ai` | 11202 | answered |
| p1 | 1 | 10 | `apisfreellm/free-ai` | 46185 | answered |
| p1 | 1 | 11 | `apisfreellm/free-ai` | 2988 | answered |
| p1 | 1 | 12 | `apisfreellm/free-ai` | 37148 | answered |
| p1 | 1 | 13 | `apisfreellm/free-ai` | 61164 | answered |
| p1 | 1 | 14 | `apisfreellm/free-ai` | 6143 | answered |
| p1 | 1 | 15 | `apisfreellm/free-ai` | 13301 | answered |
| p1 | 1 | 16 | `apisfreellm/free-ai` | 25993 | answered |
| p1 | 1 | 17 | `apisfreellm/free-ai` | 10460 | answered |
| p1 | 1 | 18 | `apisfreellm/free-ai` | 16744 | answered |
| p1 | 1 | 19 | `apisfreellm/free-ai` | 9081 | stopped (slice budget or cancel) |
| p1 | 2 | 1 | `apisfreellm/free-ai` | 4525 | failed: HTTP 429: APIsFreeLLM (apisfreellm.com, no key) HTTP 429 |
| p1 | 2 | 2 | `horde/any` | 5842 | answered |
| p1 | 2 | 3 | `horde/any` | 2845 | answered |
| p1 | 2 | 4 | `horde/any` | 2590 | answered |
| p1 | 2 | 5 | `horde/any` | 10051 | answered |
| p1 | 2 | 6 | `horde/any` | 2606 | answered |
| p1 | 2 | 7 | `horde/any` | 2708 | answered |
| p1 | 2 | 8 | `horde/any` | 5524 | answered |
| p1 | 2 | 9 | `horde/any` | 2815 | answered |
| p1 | 2 | 10 | `horde/any` | 5555 | answered |
| p1 | 2 | 11 | `horde/any` | 2593 | answered |
| p1 | 2 | 12 | `horde/any` | 2948 | answered |
| p1 | 2 | 13 | `horde/any` | 2638 | answered |
| p1 | 2 | 14 | `horde/any` | 2690 | answered |
| p1 | 2 | 15 | `horde/any` | 5929 | answered |
| p1 | 2 | 16 | `horde/any` | 2804 | answered |
| p1 | 2 | 17 | `horde/any` | 2557 | answered |
| p1 | 2 | 18 | `horde/any` | 3229 | answered |
| p1 | 2 | 19 | `horde/any` | 2672 | answered |
| p1 | 2 | 20 | `horde/any` | 2702 | answered |
| p1 | 2 | 21 | `horde/any` | 9511 | answered |
| p1 | 2 | 22 | `horde/any` | 30914 | answered |
| p1 | 2 | 23 | `horde/any` | 2687 | answered |
| p1 | 2 | 24 | `horde/any` | 2686 | answered |
| p1 | 2 | 25 | `horde/any` | 2560 | answered |
| p1 | 2 | 26 | `horde/any` | 2653 | answered |
| p1 | 2 | 27 | `horde/any` | 2577 | answered |
| p1 | 2 | 28 | `horde/any` | 9551 | answered |
| p1 | 2 | 29 | `horde/any` | 5816 | answered |
| p1 | 2 | 30 | `horde/any` | 2572 | answered |
| p1 | 2 | 31 | `horde/any` | 2899 | answered |
| p1 | 2 | 32 | `horde/any` | 2600 | answered |
| p1 | 2 | 33 | `horde/any` | 2726 | answered |
| p1 | 2 | 34 | `horde/any` | 5238 | answered |
| p1 | 2 | 35 | `horde/any` | 3086 | answered |
| p1 | 2 | 36 | `horde/any` | 2729 | answered |
| p1 | 2 | 37 | `horde/any` | 2569 | answered |
| p1 | 2 | 38 | `horde/any` | 9387 | answered |
| p1 | 2 | 39 | `horde/any` | 9490 | answered |
| p1 | 2 | 40 | `horde/any` | 9424 | answered |
| p1 | 2 | 41 | `horde/any` | 19269 | failed: invalid tool calls |
| p1 | 2 | 42 | `apiaifree/free-ai` | 10955 | failed: unusable reply |
| p1 | 2 | 43 | `flm/auto` | 3005 | failed: no tool call in build task |
| p1 | 2 | 44 | `apisfreellm/free-ai` | 21324 | failed: unusable reply |
| p1 | 2 | 45 | `horde/any` | 3 | failed: No models available for failover. |
| p3 | 1 | 1 | `blockrun/stepfun/step-5-preview` | 28267 | answered |
| p3 | 1 | 2 | `blockrun/stepfun/step-5-preview` | 12934 | failed: served model nvidia/nemotron-3-nano-omni-30b-a3b-reasoning is unknown; the requested route was not served, walking on. |
| p3 | 1 | 3 | `flm/auto` | 4630 | answered |
| p3 | 1 | 4 | `flm/auto` | 4573 | answered |
| p3 | 1 | 5 | `flm/auto` | 3068 | answered |
| p3 | 1 | 6 | `flm/auto` | 6079 | answered |
| p3 | 1 | 7 | `flm/auto` | 8127 | answered |
| p3 | 1 | 8 | `flm/auto` | 7351 | answered |
| p3 | 1 | 9 | `flm/auto` | 29150 | answered |
| p3 | 1 | 10 | `flm/auto` | 3185 | answered |
| p3 | 1 | 11 | `flm/auto` | 3997 | answered |
| p3 | 1 | 12 | `flm/auto` | 37762 | answered |
| p3 | 1 | 13 | `flm/auto` | 11300 | answered |
| p3 | 1 | 14 | `flm/auto` | 2777 | answered |
| p3 | 1 | 15 | `flm/auto` | 2193 | answered |
| p3 | 1 | 16 | `flm/auto` | 2491 | answered |
| p3 | 1 | 17 | `flm/auto` | 3242 | answered |
| p3 | 1 | 18 | `flm/auto` | 2982 | answered |
| p3 | 2 | 1 | `flm/auto` | 2710 | answered |
| p3 | 2 | 2 | `flm/auto` | 3148 | answered |
| p3 | 2 | 3 | `flm/auto` | 44569 | answered |
| p3 | 2 | 4 | `flm/auto` | 5548 | answered |
| p3 | 2 | 5 | `flm/auto` | 22669 | answered |
| p3 | 2 | 6 | `flm/auto` | 12322 | answered |
| p3 | 2 | 7 | `flm/auto` | 17 | failed: rate-limited; try again shortly |
| p3 | 2 | 8 | `apisfreellm/free-ai` | 23258 | answered |
| p3 | 2 | 9 | `apisfreellm/free-ai` | 8775 | answered |
| p3 | 2 | 10 | `apisfreellm/free-ai` | 4069 | answered |
| p3 | 2 | 11 | `apisfreellm/free-ai` | 1994 | answered |
| p3 | 2 | 12 | `apisfreellm/free-ai` | 3623 | answered |
| p3 | 2 | 13 | `apisfreellm/free-ai` | 11899 | answered |
| p3 | 2 | 14 | `apisfreellm/free-ai` | 3566 | answered |
| p3 | 2 | 15 | `apisfreellm/free-ai` | 4363 | answered |
| p3 | 2 | 16 | `apisfreellm/free-ai` | 9791 | answered |
| p3 | 2 | 17 | `apisfreellm/free-ai` | 10493 | answered |
| p3 | 2 | 18 | `apisfreellm/free-ai` | 14331 | answered |
| p3 | 2 | 19 | `apisfreellm/free-ai` | 2670 | answered |
| p3 | 2 | 20 | `apisfreellm/free-ai` | 3228 | answered |
| p3 | 2 | 21 | `apisfreellm/free-ai` | 2885 | answered |
| p3 | 2 | 22 | `apisfreellm/free-ai` | 285 | failed: HTTP 429: APIsFreeLLM (apisfreellm.com, no key) HTTP 429 |
| p3 | 2 | 23 | `horde/koboldcpp/Llama-3-Lumimaid-8B-v0.1` | 20248 | failed: Horde: worker koboldcpp/Llama-3-Lumimaid-8B-v0.1 was not served; koboldcpp/gemma-4-31B-it-heretic answered instead (demoted); failing over at once. |
| p3 | 2 | 24 | `horde/Qwen/Qwen3.8-Flash-Next` | 41987 | failed: Horde: worker Qwen/Qwen3.8-Flash-Next was not served; koboldcpp/gemma-4-31B-it-heretic answered instead (demoted); failing over at once. |
| p3 | 2 | 25 | `horde/koboldcpp/RPBizkit-Gemma4-v2-26B-A4B` | 17449 | stopped (slice budget or cancel) |
| p3 | 3 | 1 | `horde/koboldcpp/RPBizkit-Gemma4-v2-26B-A4B` | 2858 | failed: Horde: worker koboldcpp/RPBizkit-Gemma4-v2-26B-A4B was not served; koboldcpp/gemma-4-31B-it-heretic answered instead (demoted); failing over at once. |
| p3 | 3 | 2 | `blockrun/stepfun/step-5-preview` | 7 | failed: No models available for failover. |
| p3 | 3 | 3 | `flm/auto` | 3822 | answered |
| p3 | 3 | 4 | `flm/auto` | 19789 | answered |
| p3 | 3 | 5 | `flm/auto` | 5068 | answered |
| p3 | 3 | 6 | `flm/auto` | 2605 | answered |
| p3 | 3 | 7 | `flm/auto` | 3013 | answered |
| p3 | 3 | 8 | `flm/auto` | 1763 | answered |
| p3 | 3 | 9 | `flm/auto` | 1736 | answered |
| p3 | 3 | 10 | `flm/auto` | 2085 | answered |
| p3 | 3 | 11 | `flm/auto` | 2349 | answered |
| p3 | 3 | 12 | `flm/auto` | 1957 | answered |
| p3 | 3 | 13 | `flm/auto` | 2913 | answered |
| p3 | 3 | 14 | `flm/auto` | 2640 | answered |
| p3 | 3 | 15 | `flm/auto` | 2973 | answered |
| p3 | 3 | 16 | `flm/auto` | 3884 | answered |
| p3 | 3 | 17 | `flm/auto` | 3248 | answered |
| p3 | 3 | 18 | `flm/auto` | 7023 | answered |
| p3 | 3 | 19 | `flm/auto` | 11 | failed: rate-limited; try again shortly |
| p3 | 3 | 20 | `apisfreellm/free-ai` | 12657 | answered |
| p3 | 3 | 21 | `apisfreellm/free-ai` | 4840 | answered |
| p3 | 3 | 22 | `apisfreellm/free-ai` | 3283 | answered |
| p3 | 3 | 23 | `apisfreellm/free-ai` | 6818 | answered |
| p3 | 3 | 24 | `apisfreellm/free-ai` | 7772 | answered |
| p3 | 3 | 25 | `apisfreellm/free-ai` | 8898 | answered |
| p3 | 3 | 26 | `apisfreellm/free-ai` | 4474 | answered |
| p3 | 3 | 27 | `apisfreellm/free-ai` | 14125 | answered |
| p3 | 3 | 28 | `apisfreellm/free-ai` | 3239 | answered |
| p3 | 3 | 29 | `apisfreellm/free-ai` | 2596 | answered |
| p3 | 3 | 30 | `apisfreellm/free-ai` | 3817 | answered |
| p3 | 3 | 31 | `apisfreellm/free-ai` | 1957 | answered |
| p3 | 3 | 32 | `apisfreellm/free-ai` | 5241 | answered |
| p3 | 3 | 33 | `apisfreellm/free-ai` | 3767 | answered |
| p3 | 3 | 34 | `apisfreellm/free-ai` | 13691 | answered |
| p3 | 3 | 35 | `apisfreellm/free-ai` | 2535 | answered |
| p3 | 3 | 36 | `apisfreellm/free-ai` | 3252 | answered |
| p3 | 3 | 37 | `apisfreellm/free-ai` | 3877 | answered |
| p3 | 3 | 38 | `apisfreellm/free-ai` | 3152 | answered |
| p3 | 3 | 39 | `apisfreellm/free-ai` | 39393 | answered |
| p3 | 3 | 40 | `apisfreellm/free-ai` | 15665 | answered |
| p3 | 3 | 41 | `apisfreellm/free-ai` | 15499 | answered |
| p3 | 3 | 42 | `apisfreellm/free-ai` | 4884 | answered |
| p3 | 3 | 43 | `apisfreellm/free-ai` | 42038 | answered |
| p3 | 3 | 44 | `apisfreellm/free-ai` | 2941 | answered |
| p3 | 3 | 45 | `apisfreellm/free-ai` | 3328 | answered |
| p3 | 3 | 46 | `apisfreellm/free-ai` | 9497 | stopped (slice budget or cancel) |
| p3 | 4 | 1 | `apisfreellm/free-ai` | 5059 | answered |
| p3 | 4 | 2 | `apisfreellm/free-ai` | 4599 | answered |
| p3 | 4 | 3 | `apisfreellm/free-ai` | 8195 | answered |
| p3 | 4 | 4 | `apisfreellm/free-ai` | 33928 | answered |
| p3 | 4 | 5 | `apisfreellm/free-ai` | 3493 | answered |
| p3 | 4 | 6 | `apisfreellm/free-ai` | 21492 | answered |
| p3 | 4 | 7 | `apisfreellm/free-ai` | 3280 | answered |
| p3 | 4 | 8 | `apisfreellm/free-ai` | 20609 | answered |
| p3 | 4 | 9 | `apisfreellm/free-ai` | 11588 | answered |
| p3 | 4 | 10 | `apisfreellm/free-ai` | 10184 | answered |
| p3 | 4 | 11 | `apisfreellm/free-ai` | 13896 | answered |
| p3 | 4 | 12 | `apisfreellm/free-ai` | 3276 | answered |
| p3 | 4 | 13 | `apisfreellm/free-ai` | 18073 | answered |
| p3 | 4 | 14 | `apisfreellm/free-ai` | 11840 | answered |
| p3 | 4 | 15 | `apisfreellm/free-ai` | 10721 | answered |
| p3 | 4 | 16 | `apisfreellm/free-ai` | 5615 | answered |
| p3 | 4 | 17 | `apisfreellm/free-ai` | 6627 | answered |
| p3 | 4 | 18 | `apisfreellm/free-ai` | 10688 | answered |
| p3 | 4 | 19 | `apisfreellm/free-ai` | 5239 | answered |
| p3 | 4 | 20 | `apisfreellm/free-ai` | 6721 | answered |
| p3 | 4 | 21 | `apisfreellm/free-ai` | 6769 | answered |
| p3 | 4 | 22 | `apisfreellm/free-ai` | 3903 | answered |
| p3 | 4 | 23 | `apisfreellm/free-ai` | 5264 | answered |
| p3 | 4 | 24 | `apisfreellm/free-ai` | 16923 | answered |
| p3 | 4 | 25 | `apisfreellm/free-ai` | 5782 | answered |
| p3 | 4 | 26 | `apisfreellm/free-ai` | 3757 | answered |
| p3 | 4 | 27 | `apisfreellm/free-ai` | 15704 | answered |
| p3 | 4 | 28 | `apisfreellm/free-ai` | 18641 | answered |
| p3 | 4 | 29 | `apisfreellm/free-ai` | 2687 | answered |
| p3 | 4 | 30 | `apisfreellm/free-ai` | 17884 | answered |
| p3 | 4 | 31 | `apisfreellm/free-ai` | 3709 | answered |
| p3 | 4 | 32 | `apisfreellm/free-ai` | 5867 | answered |
| p3 | 4 | 33 | `apisfreellm/free-ai` | 8068 | answered |
| p3 | 4 | 34 | `apisfreellm/free-ai` | 12418 | answered |
| p4 | 1 | 1 | `apiaifree/free-ai` | 9914 | answered |
| p4 | 1 | 2 | `apiaifree/free-ai` | 3871 | answered |
| p4 | 1 | 3 | `apiaifree/free-ai` | 5867 | answered |
| p4 | 1 | 4 | `apiaifree/free-ai` | 3035 | answered |
| p4 | 1 | 5 | `apiaifree/free-ai` | 37129 | answered |
| p4 | 1 | 6 | `apiaifree/free-ai` | 22131 | answered |
| p4 | 1 | 7 | `apiaifree/free-ai` | 8071 | answered |
| p4 | 1 | 8 | `apiaifree/free-ai` | 4416 | answered |
| p4 | 1 | 9 | `apiaifree/free-ai` | 3432 | answered |
| p4 | 1 | 10 | `apiaifree/free-ai` | 1530 | answered |
| p4 | 1 | 11 | `apiaifree/free-ai` | 5471 | answered |
| p4 | 1 | 12 | `apiaifree/free-ai` | 2638 | answered |
| p4 | 1 | 13 | `apiaifree/free-ai` | 7913 | answered |
| p4 | 1 | 14 | `apiaifree/free-ai` | 4247 | failed: HTTP 429: APIsFreeLLM (no key) HTTP 429 |
| p4 | 1 | 15 | `horde/Qwen/Qwen3.8-Flash-Next` | 124292 | failed: Horde: worker Qwen/Qwen3.8-Flash-Next was not served; DBMe/gemma-3-27b-it-ultra-uncensored-heretic-exl3 answered instead (different model family); failing over at once. |
| p4 | 1 | 16 | `apiaifree/free-ai` | 6220 | answered |
| p4 | 1 | 17 | `apiaifree/free-ai` | 4213 | answered |
| p4 | 1 | 18 | `apiaifree/free-ai` | 3129 | answered |
| p4 | 1 | 19 | `apiaifree/free-ai` | 3752 | answered |
| p4 | 1 | 20 | `apiaifree/free-ai` | 3585 | answered |
| p4 | 1 | 21 | `apiaifree/free-ai` | 5452 | answered |
| p4 | 1 | 22 | `apiaifree/free-ai` | 2561 | answered |
| p4 | 1 | 23 | `apiaifree/free-ai` | 19769 | answered |
| p4 | 1 | 24 | `apiaifree/free-ai` | 7222 | answered |
| p4 | 1 | 25 | `apiaifree/free-ai` | 9892 | answered |
| p4 | 1 | 26 | `apiaifree/free-ai` | 4497 | answered |
| p4 | 1 | 27 | `apiaifree/free-ai` | 14806 | answered |
| p4 | 1 | 28 | `apiaifree/free-ai` | 7699 | answered |
| p4 | 1 | 29 | `apiaifree/free-ai` | 2931 | answered |
| p4 | 1 | 30 | `apiaifree/free-ai` | 3511 | answered |
| p4 | 1 | 31 | `apiaifree/free-ai` | 18486 | answered |
| p4 | 2 | 1 | `apiaifree/free-ai` | 8479 | answered |
| p4 | 2 | 2 | `apiaifree/free-ai` | 5207 | answered |
| p4 | 2 | 3 | `apiaifree/free-ai` | 7362 | answered |
| p4 | 2 | 4 | `apiaifree/free-ai` | 9091 | answered |
| p4 | 2 | 5 | `apiaifree/free-ai` | 4006 | answered |
| p4 | 2 | 6 | `apiaifree/free-ai` | 5999 | answered |
| p4 | 2 | 7 | `apiaifree/free-ai` | 262 | failed: No models available for failover. |
| p4 | 2 | 8 | `horde/Qwen/Qwen3.8-Flash-Next` | 8 | failed: No models available for failover. |
| p5 | 1 | 1 | `apisfreellm/free-ai` | 42586 | answered |
| p5 | 2 | 1 | `apisfreellm/free-ai` | 11487 | answered |
| p5 | 2 | 2 | `apisfreellm/free-ai` | 15541 | answered |
| p5 | 2 | 3 | `apisfreellm/free-ai` | 6113 | answered |
| p5 | 2 | 4 | `apisfreellm/free-ai` | 5530 | answered |
| p5 | 3 | 1 | `apisfreellm/free-ai` | 11415 | answered |
| p5 | 3 | 2 | `apisfreellm/free-ai` | 5900 | answered |
| p5 | 4 | 1 | `apisfreellm/free-ai` | 6596 | answered |
| p5 | 4 | 2 | `apisfreellm/free-ai` | 7307 | answered |
| p5 | 4 | 3 | `apisfreellm/free-ai` | 4082 | answered |
| p5 | 5 | 1 | `apisfreellm/free-ai` | 6950 | answered |
| p5 | 5 | 2 | `apisfreellm/free-ai` | 7452 | answered |
| p5 | 6 | 1 | `apisfreellm/free-ai` | 9160 | answered |
| p5 | 6 | 2 | `apisfreellm/free-ai` | 7352 | failed: no tool call in build task |

## Job 2 — resume a slice instead of restarting it

- A failed step keeps all files already written. The slice runs its independent
  test when the test file exists, records the real result, and the next attempt
  sends a resume prompt that says: continue the same slice from disk, do not
  restart, keep working files, finish the slice and rerun the real test.
- Each resume prints `slice resumed after step N (route R failed: reason)`.
  Resume attempts do not consume the 3 repair attempts; every live gate route
  can be tried twice. A later step can still finish the slice and make it count:
  p3 slice 1 resumed after step 2 and later ended counted with 308 final lines.
- The 300s step first-byte timer is cleared on the first output token/tool
  delta. The slice budget stays 480s and the overall wall stays 1800s.
  p1 slice 1 used the full 480s and ended not counted (test failed 21 tests,
  12 failed); p3 slices 2–4 also ran their 480s and failed the independent test;
  p4 had no live route after both routes dropped and slices 2–6 ended on the
  12s turn budget with the test still failing.

### Resumed slices and why

| Prompt | Slice | Step | Route | Reason |
|---|---:|---:|---|---|
| p1 | 1 | 2 | `apiaifree/free-ai` | HTTP 429: APIsFreeLLM (no key) HTTP 429 |
| p1 | 1 | 8 | `flm/auto` | rate-limited; try again shortly |
| p1 | 2 | 1 | `apisfreellm/free-ai` | HTTP 429: APIsFreeLLM (apisfreellm.com, no key) HTTP 429 |
| p1 | 2 | 41 | `horde/any` | invalid tool calls |
| p1 | 2 | 42 | `apiaifree/free-ai` | unusable reply |
| p1 | 2 | 43 | `flm/auto` | no tool call in build task |
| p1 | 2 | 44 | `apisfreellm/free-ai` | unusable reply |
| p3 | 1 | 2 | `blockrun/stepfun/step-5-preview` | served model nvidia/nemotron-3-nano-omni-30b-a3b-reasoning is unknown; the requested route was not served, walking on. |
| p3 | 2 | 7 | `flm/auto` | rate-limited; try again shortly |
| p3 | 2 | 22 | `apisfreellm/free-ai` | HTTP 429: APIsFreeLLM (apisfreellm.com, no key) HTTP 429 |
| p3 | 2 | 23 | `horde/koboldcpp/Llama-3-Lumimaid-8B-v0.1` | Horde: worker koboldcpp/Llama-3-Lumimaid-8B-v0.1 was not served; koboldcpp/gemma-4-31B-it-heretic answered instead (demoted); failing over at once. |
| p3 | 2 | 24 | `horde/Qwen/Qwen3.8-Flash-Next` | Horde: worker Qwen/Qwen3.8-Flash-Next was not served; koboldcpp/gemma-4-31B-it-heretic answered instead (demoted); failing over at once. |
| p3 | 3 | 1 | `horde/koboldcpp/RPBizkit-Gemma4-v2-26B-A4B` | Horde: worker koboldcpp/RPBizkit-Gemma4-v2-26B-A4B was not served; koboldcpp/gemma-4-31B-it-heretic answered instead (demoted); failing over at once. |
| p3 | 3 | 2 | `blockrun/stepfun/step-5-preview` | No models available for failover. |
| p4 | 1 | 14 | `apiaifree/free-ai` | HTTP 429: APIsFreeLLM (no key) HTTP 429 |
| p4 | 1 | 15 | `horde/Qwen/Qwen3.8-Flash-Next` | Horde: worker Qwen/Qwen3.8-Flash-Next was not served; DBMe/gemma-3-27b-it-ultra-uncensored-heretic-exl3 answered instead (different model family); failing over at once. |
| p4 | 2 | 7 | `apiaifree/free-ai` | No models available for failover. |

## Job 3 — slice outcomes

| Prompt | Slice | Outcome | Test | Counted lines | Repairs | Fixers |
|---|---:|---|---|---|---:|---|
| p1 | 1/6 | not counted (independent test failed (failed (21 tests, 12 failed))) | test failed (21 tests, 12 failed) | lines 0 | repairs 0 | fixers syntax-rewrite |
| p1 | 2/6 | not counted (empty slice — no new source or test line written (Not finished: the 1m26s budget ended before verification. Tried routes: apisfreellm/free-ai. Files written: n…; test failed (21 tests, 12 failed))) | test failed (21 tests, 12 failed) | lines 0 | repairs 2 | fixers none |
| p1 | 3/6 | not counted (empty slice — no new source or test line written (Not finished: the 1m26s budget ended before verification. Tried routes: apisfreellm/free-ai. Files written: n…; test failed (21 tests, 12 failed))) | test failed (21 tests, 12 failed) | lines 0 | repairs 0 | fixers none |
| p1 | 4/6 | not counted (empty slice — no new source or test line written (Not finished: the 1m26s budget ended before verification. Tried routes: apisfreellm/free-ai. Files written: n…; test failed (21 tests, 12 failed))) | test failed (21 tests, 12 failed) | lines 0 | repairs 0 | fixers none |
| p1 | 5/6 | not counted (empty slice — no new source or test line written (Not finished: the 1m26s budget ended before verification. Tried routes: apisfreellm/free-ai. Files written: n…; test failed (21 tests, 12 failed))) | test failed (21 tests, 12 failed) | lines 0 | repairs 0 | fixers none |
| p1 | 6/6 | not counted (empty slice — no new source or test line written (Not finished: the 1m26s budget ended before verification. Tried routes: apisfreellm/free-ai. Files written: n…; test failed (21 tests, 12 failed))) | test failed (21 tests, 12 failed) | lines 0 | repairs 0 | fixers none |
| p3 | 1/6 | counted (done/verified) | test passed (1 test) | lines 308 | repairs 0 | fixers none |
| p3 | 2/6 | not counted (independent test failed (failed (1 test, 1 failed))) | test failed (1 test, 1 failed) | lines 0 | repairs 1 | fixers none |
| p3 | 3/6 | not counted (independent test failed (failed (1 test, 1 failed))) | test failed (1 test, 1 failed) | lines 0 | repairs 0 | fixers syntax-rewrite, syntax-rewrite |
| p3 | 4/6 | not counted (independent test failed (failed (1 test, 1 failed))) | test failed (1 test, 1 failed) | lines 0 | repairs 2 | fixers none |
| p3 | 5/6 | not counted (overall wall budget reached) | test not run | lines 0 | repairs 0 | fixers none |
| p3 | 6/6 | not counted (overall wall budget reached) | test not run | lines 0 | repairs 0 | fixers none |
| p4 | 1/6 | not counted (independent test failed (failed (6 tests, 1 failed))) | test failed (6 tests, 1 failed) | lines 0 | repairs 2 | fixers none |
| p4 | 2/6 | not counted (empty slice — no new source or test line written (Not finished: the 12s budget ended before verification. Tried routes: none. Files written: none. Step: 16/40 …; test failed (6 tests, 1 failed))) | test failed (6 tests, 1 failed) | lines 0 | repairs 0 | fixers none |
| p4 | 3/6 | not counted (empty slice — no new source or test line written (Not finished: the 12s budget ended before verification. Tried routes: none. Files written: none. Step: 16/40 …; test failed (6 tests, 1 failed))) | test failed (6 tests, 1 failed) | lines 0 | repairs 0 | fixers none |
| p4 | 4/6 | not counted (empty slice — no new source or test line written (Not finished: the 12s budget ended before verification. Tried routes: none. Files written: none. Step: 16/40 …; test failed (6 tests, 1 failed))) | test failed (6 tests, 1 failed) | lines 0 | repairs 0 | fixers none |
| p4 | 5/6 | not counted (empty slice — no new source or test line written (Not finished: the 12s budget ended before verification. Tried routes: none. Files written: none. Step: 16/40 …; test failed (6 tests, 1 failed))) | test failed (6 tests, 1 failed) | lines 0 | repairs 0 | fixers none |
| p4 | 6/6 | not counted (empty slice — no new source or test line written (Not finished: the 12s budget ended before verification. Tried routes: none. Files written: none. Step: 16/40 …; test failed (6 tests, 1 failed))) | test failed (6 tests, 1 failed) | lines 0 | repairs 0 | fixers none |
| p5 | 1/6 | counted (done/verified) | test passed (11 tests) | lines 188 | repairs 0 | fixers none |
| p5 | 2/6 | not counted (empty slice — no new source or test line written (open_errors; test passed)) | test passed (11 tests) | lines 0 | repairs 0 | fixers none |
| p5 | 3/6 | not counted (empty slice — no new source or test line written (model_answer; test passed)) | test passed (11 tests) | lines 0 | repairs 0 | fixers none |
| p5 | 4/6 | not counted (empty slice — no new source or test line written (model_answer; test passed)) | test passed (11 tests) | lines 0 | repairs 0 | fixers none |
| p5 | 5/6 | not counted (empty slice — no new source or test line written (model_answer; test passed)) | test passed (11 tests) | lines 0 | repairs 0 | fixers none |
| p5 | 6/6 | not counted (empty slice — no new source or test line written (provider_error; test passed)) | test passed (11 tests) | lines 0 | repairs 0 | fixers none |
## Job 4 — gate with `--wait-for-reset`

- New behavior: with `--wait-for-reset`, the CLI gates before 00:00 UTC, waits
  until 00:00 UTC plus 0–5 min jitter, then gates again after reset. If the
  process starts after the reset window (00:00 + max jitter), it gates once
  post-reset instead of waiting a full day. If no route passes after reset it
  prints every real status code and stops before slice 1.
- First live attempt (before the bug fix) did gate before 00:00 UTC for all
  four prompts, waited, then gated again after reset plus jitter:

| Prompt | Gate before 00:00 UTC passers (ms) | Reset target (jitter) | Gate after reset passers (ms) |
|---|---|---|---|
| p1 | 7: kilo/particle-1 4369, blockrun/stepfun 2519, horde/L3-8B-Lunaris 20027, horde/sjoe1244 38468, horde/Qwen3.8 35612, horde/RPBizkit 45268, horde/L3-8B-Stheno 20524 | 00:04:41Z (+282s) | 8: apiaifree 3371, inferway 2379, flm 5177, apisfreellm 2447, blockrun/laguna 5304, horde/sjoe1244 22759, horde/DBMe 10161, horde/Qwen3.8 32989 |
| p3 | 3: horde/koboldcpp/gemma-4-31B 28392, horde/Qwen3.8 46391, horde/MiMo 32445 | 00:01:27Z (+87s) | 13: apiaifree 9072, abliteratedai/deepseek 3497, flm 2579, apisfreellm 9761, kilo/particle-1 3102, kilo/nemotron 3376, blockrun/laguna 2559, blockrun/minimax 2546, horde/sjoe1244 26423, horde/koboldcpp/gemma-4-31B 30633, horde/Qwen3.8 22704, horde/MiMo 28181, horde/any 9735 |
| p4 | 3: kilo/particle-1 2392, blockrun/nemotron-super 2148, blockrun/stepfun 2227 | 00:01:16Z (+77s) | 11: apiaifree 7715, abliteratedai/glm 7736, flm 7725, apisfreellm 7732, kilo/particle-1 14079, blockrun/nemotron-3.5 7702, blockrun/minimax 7719, horde/sjoe1244 34726, horde/koboldcpp/gemma-4-31B 24590, horde/Qwen3.8 17998, horde/any 29540 |
| p5 | 7: kilo/kilo-auto 1982, kilo/particle-1 3222, blockrun/stepfun 2528, horde/sjoe1244 34365, horde/koboldcpp/gemma-4-31B 45797, horde/Qwen3.8 41553, horde/any 26707 | 00:03:16Z (+197s) | 9: apiaifree 2510, apisfreellm 3076, kilo/particle-1 6437, blockrun/nemotron-3.5 3496, blockrun/laguna 3426, blockrun/inkling 2366, horde/sjoe1244 22276, horde/koboldcpp/gemma-4-31B 18819, horde/Qwen3.8 32486 |

- Final live rerun (fixed code, started 00:13:49 UTC after the reset window)
  gated once after reset. 45 routes were probed per prompt, in parallel, 60s
  cap per route. Passing routes, fastest first: p1 4 (apiaifree 3292ms,
  flm 6152ms, apisfreellm 7856ms, horde/any 27686ms); p3 6
  (blockrun/stepfun 3728ms, flm 4493ms, apisfreellm 7746ms,
  horde/Llama-3-Lumimaid 9342ms, horde/Qwen3.8 27838ms, horde/RPBizkit 50612ms);
  p4 2 (apiaifree 4171ms, horde/Qwen3.8 48729ms); p5 6 (apisfreellm 5918ms,
  flm 6149ms, horde/koboldcpp/gemma-4-31B 8149ms, horde/any 34014ms,
  horde/Qwen3.8 45819ms, horde/RPBizkit 59319ms). p1 step 1 picked apiaifree
  (3292ms), p3 step 1 picked blockrun/stepfun (3728ms), p5 step 1 picked
  apisfreellm (5918ms), as the per-step table shows.

### Full gate table — status · ms · sentinel per route (final post-reset gate)

| Route | p1 | p3 | p4 | p5 |
|---|---|---|---|---|
| `apiaifree/free-ai` | 200 · 3292ms · yes | HTTP 429: APIsFreeLLM (no key) HTTP 429 · 5216ms · no | 200 · 4171ms · yes | HTTP 429: APIsFreeLLM (no key) HTTP 429 · 5329ms · no |
| `abliteratedai/deepseek-v4.1-flash-abliterated` | HTTP 403: AbliteratedAI public trial (no signup) 403: {"error":{"type":"trial_verification_required","message":"Verify in the Playground at https://abliteratedai.io/playground or use a personal API key."}} · 2379ms · no | HTTP 403: AbliteratedAI public trial (no signup) 403: {"error":{"type":"trial_verification_required","message":"Verify in the Playground at https://abliteratedai.io/playground or use a personal API key."}} · 2124ms · no | HTTP 403: AbliteratedAI public trial (no signup) 403: {"error":{"type":"trial_verification_required","message":"Verify in the Playground at https://abliteratedai.io/playground or use a personal API key."}} · 964ms · no | HTTP 403: AbliteratedAI public trial (no signup) 403: {"error":{"type":"trial_verification_required","message":"Verify in the Playground at https://abliteratedai.io/playground or use a personal API key."}} · 2240ms · no |
| `abliteratedai/glm-5.3-flash-abliterated` | HTTP 403: AbliteratedAI public trial (no signup) 403: {"error":{"type":"trial_verification_required","message":"Verify in the Playground at https://abliteratedai.io/playground or use a personal API key."}} · 966ms · no | HTTP 403: AbliteratedAI public trial (no signup) 403: {"error":{"type":"trial_verification_required","message":"Verify in the Playground at https://abliteratedai.io/playground or use a personal API key."}} · 1978ms · no | HTTP 403: AbliteratedAI public trial (no signup) 403: {"error":{"type":"trial_verification_required","message":"Verify in the Playground at https://abliteratedai.io/playground or use a personal API key."}} · 1682ms · no | HTTP 403: AbliteratedAI public trial (no signup) 403: {"error":{"type":"trial_verification_required","message":"Verify in the Playground at https://abliteratedai.io/playground or use a personal API key."}} · 2066ms · no |
| `grexlabs/zhipu/glm-5.3:free` | HTTP 403: GrexLabs free fallback (no signup) is blocked (Cloudflare challenge, HTTP 403; use the phone IP or retry later). The route is skipped fast; try from a phone IP or retry later. [GREX_BLOCKED] · 2370ms · no | HTTP 403: GrexLabs free fallback (no signup) is blocked (Cloudflare challenge, HTTP 403; use the phone IP or retry later). The route is skipped fast; try from a phone IP or retry later. [GREX_BLOCKED] · 1952ms · no | HTTP 403: GrexLabs free fallback (no signup) is blocked (Cloudflare challenge, HTTP 403; use the phone IP or retry later). The route is skipped fast; try from a phone IP or retry later. [GREX_BLOCKED] · 1467ms · no | HTTP 403: GrexLabs free fallback (no signup) is blocked (Cloudflare challenge, HTTP 403; use the phone IP or retry later). The route is skipped fast; try from a phone IP or retry later. [GREX_BLOCKED] · 2369ms · no |
| `grexlabs/deepseek/deepseek-v4:free` | HTTP 403: GrexLabs free fallback (no signup) returned a Cloudflare challenge page (HTTP 403) instead of a model answer. The route is blocked right now; try another route or retry later. [CLOUDFLARE_CHALLENGE] · 2119ms · no | HTTP 403: GrexLabs free fallback (no signup) returned a Cloudflare challenge page (HTTP 403) instead of a model answer. The route is blocked right now; try another route or retry later. [CLOUDFLARE_CHALLENGE] · 1628ms · no | HTTP 403: GrexLabs free fallback (no signup) is blocked (Cloudflare challenge, HTTP 403; use the phone IP or retry later). The route is skipped fast; try from a phone IP or retry later. [GREX_BLOCKED] · 1516ms · no | HTTP 403: GrexLabs free fallback (no signup) returned a Cloudflare challenge page (HTTP 403) instead of a model answer. The route is blocked right now; try another route or retry later. [CLOUDFLARE_CHALLENGE] · 2027ms · no |
| `grexlabs/auto:free` | HTTP 403: GrexLabs free fallback (no signup) returned a Cloudflare challenge page (HTTP 403) instead of a model answer. The route is blocked right now; try another route or retry later. [CLOUDFLARE_CHALLENGE] · 2163ms · no | HTTP 403: GrexLabs free fallback (no signup) is blocked (Cloudflare challenge, HTTP 403; use the phone IP or retry later). The route is skipped fast; try from a phone IP or retry later. [GREX_BLOCKED] · 2049ms · no | HTTP 403: GrexLabs free fallback (no signup) returned a Cloudflare challenge page (HTTP 403) instead of a model answer. The route is blocked right now; try another route or retry later. [CLOUDFLARE_CHALLENGE] · 1193ms · no | HTTP 403: GrexLabs free fallback (no signup) returned a Cloudflare challenge page (HTTP 403) instead of a model answer. The route is blocked right now; try another route or retry later. [CLOUDFLARE_CHALLENGE] · 1975ms · no |
| `vireonix/auto` | HTTP 502: Vireonix auto (no key) HTTP 502 · 3480ms · no | HTTP 502: Vireonix auto (no key) HTTP 502 · 3482ms · no | HTTP 502: Vireonix auto (no key) HTTP 502 · 3069ms · no | HTTP 502: Vireonix auto (no key) HTTP 502 · 3559ms · no |
| `ovh/DeepSeek-V4.1-Flash-1017` | HTTP 429: OVH AI Endpoints (no key) HTTP 429 · 1429ms · no | HTTP 429: Upstream 429 rate limit; retry-after: 300 · 1969ms · no | HTTP 429: OVH AI Endpoints (no key) HTTP 429 · 1676ms · no | HTTP 429: Upstream 429 rate limit; retry-after: 300 · 2044ms · no |
| `ovh/Qwen3.5-397B-A17B` | HTTP 429: Upstream 429 rate limit; retry-after: 300 · 2165ms · no | HTTP 429: OVH AI Endpoints (no key) HTTP 429 · 1435ms · no | HTTP 429: OVH AI Endpoints (no key) HTTP 429 · 2183ms · no | HTTP 429: Upstream 429 rate limit; retry-after: 300 · 1807ms · no |
| `ovh/gpt-oss-120b` | HTTP 429: Upstream 429 rate limit; retry-after: 300 · 1895ms · no | HTTP 429: Upstream 429 rate limit; retry-after: 300 · 2144ms · no | HTTP 429: OVH AI Endpoints (no key) HTTP 429 · 1909ms · no | HTTP 429: OVH AI Endpoints (no key) HTTP 429 · 1469ms · no |
| `ovh/Meta-Llama-3_3-70B-Instruct` | HTTP 429: OVH AI Endpoints (no key) HTTP 429 · 1670ms · no | HTTP 429: OVH AI Endpoints (no key) HTTP 429 · 1222ms · no | HTTP 429: OVH AI Endpoints (no key) HTTP 429 · 1914ms · no | HTTP 429: OVH AI Endpoints (no key) HTTP 429 · 1781ms · no |
| `ovh/Qwen3.5-9B` | HTTP 429: Upstream 429 rate limit; retry-after: 300 · 2199ms · no | HTTP 429: Upstream 429 rate limit; retry-after: 300 · 1926ms · no | HTTP 429: OVH AI Endpoints (no key) HTTP 429 · 1979ms · no | HTTP 429: Upstream 429 rate limit; retry-after: 300 · 2019ms · no |
| `freeseek/deepseek-flash` | freeseek PoW enrolment failed: freeseek challenge difficulty is out of range (32) [FREESEEK_ENROLMENT_FAILED] · 1411ms · no | freeseek PoW enrolment failed: freeseek challenge difficulty is out of range (32) [FREESEEK_ENROLMENT_FAILED] · 2256ms · no | freeseek PoW enrolment failed: freeseek challenge difficulty is out of range (32) [FREESEEK_ENROLMENT_FAILED] · 1434ms · no | freeseek PoW enrolment failed: freeseek challenge difficulty is out of range (32) [FREESEEK_ENROLMENT_FAILED] · 2267ms · no |
| `inferway/qwen/qwen4-35b-a3b-uncensored` | 200 · 2623ms · no | 200 · 2696ms · no | 200 · 2646ms · no | 200 · 2648ms · no |
| `inferway/inferway/qwen3.8-27b-uncensored` | HTTP 401: Inferway Guest (no key) 401: {"error":{"type":"authentication_error","code":"authentication_error","message":"Authentication required. Provide x-api-key or Authorization: Bearer header.","trace_id":"1b038363... · 473ms · no | HTTP 401: Inferway Guest (no key) 401: {"error":{"type":"authentication_error","code":"authentication_error","message":"Authentication required. Provide x-api-key or Authorization: Bearer header.","trace_id":"1200cdea... · 442ms · no | HTTP 401: Inferway Guest (no key) 401: {"error":{"type":"authentication_error","code":"authentication_error","message":"Authentication required. Provide x-api-key or Authorization: Bearer header.","trace_id":"03955c54... · 428ms · no | HTTP 401: Inferway Guest (no key) 401: {"error":{"type":"authentication_error","code":"authentication_error","message":"Authentication required. Provide x-api-key or Authorization: Bearer header.","trace_id":"bf9a1f75... · 406ms · no |
| `flm/auto` | 200 · 6152ms · yes | 200 · 4493ms · yes | 200 · 3628ms · no | 200 · 6149ms · yes |
| `apisfreellm/free-ai` | 200 · 7856ms · yes | 200 · 7746ms · yes | HTTP 429: APIsFreeLLM (apisfreellm.com, no key) HTTP 429 · 5485ms · no | 200 · 5918ms · yes |
| `kilo/kilo-auto/free` | 200 · 1960ms · no | 200 · 2253ms · no | 200 · 1137ms · no | 200 · 2223ms · no |
| `kilo/recursive/flint-v1.1:free` | HTTP 429: Kilo HTTP 429 · 8972ms · no | HTTP 429: Kilo HTTP 429 · 7606ms · no | HTTP 429: Kilo HTTP 429 · 7791ms · no | HTTP 429: Kilo HTTP 429 · 8468ms · no |
| `kilo/particle-ai/particle-1:free` | HTTP 429: Kilo HTTP 429 · 7976ms · no | HTTP 429: Kilo HTTP 429 · 7345ms · no | HTTP 429: Kilo HTTP 429 · 7025ms · no | HTTP 429: Kilo HTTP 429 · 8171ms · no |
| `kilo/nvidia/nemotron-3.5-lightning:free` | HTTP 429: Kilo HTTP 429 · 7602ms · no | HTTP 429: Kilo HTTP 429 · 8011ms · no | HTTP 429: Kilo HTTP 429 · 7768ms · no | HTTP 429: Kilo HTTP 429 · 7174ms · no |
| `blockrun/nvidia/nemotron-3-super-120b` | HTTP 429: Upstream 429 rate limit; retry-after: 30 · 2442ms · no | HTTP 429: Upstream 429 rate limit; retry-after: 29 · 2138ms · no | HTTP 429: BlockRun free (no key) HTTP 429 · 1199ms · no | HTTP 429: Upstream 429 rate limit; retry-after: 30 · 2030ms · no |
| `blockrun/nvidia/nemotron-3-ultra-550b` | HTTP 429: Upstream 429 rate limit; retry-after: 30 · 2358ms · no | HTTP 429: Upstream 429 rate limit; retry-after: 30 · 1610ms · no | HTTP 429: Upstream 429 rate limit; retry-after: 30 · 1441ms · no | HTTP 429: Upstream 429 rate limit; retry-after: 30 · 1793ms · no |
| `blockrun/nvidia/nemotron-3.5-lightning` | HTTP 429: BlockRun free (no key) HTTP 429 · 1973ms · no | HTTP 429: Upstream 429 rate limit; retry-after: 30 · 1990ms · no | HTTP 429: BlockRun free (no key) HTTP 429 · 1077ms · no | HTTP 429: BlockRun free (no key) HTTP 429 · 1298ms · no |
| `blockrun/poolside/laguna-xs-2.1` | HTTP 429: Upstream 429 rate limit; retry-after: 30 · 2381ms · no | HTTP 429: Upstream 429 rate limit; retry-after: 30 · 2014ms · no | HTTP 429: Upstream 429 rate limit; retry-after: 30 · 1482ms · no | HTTP 429: Upstream 429 rate limit; retry-after: 29 · 2424ms · no |
| `blockrun/stepfun/step-5-preview` | HTTP 429: Upstream 429 rate limit; retry-after: 30 · 2118ms · no | 200 · 3728ms · yes | HTTP 429: Upstream 429 rate limit; retry-after: 30 · 1112ms · no | HTTP 429: Upstream 429 rate limit; retry-after: 30 · 1847ms · no |
| `blockrun/thinkingmachines/inkling-2-small` | HTTP 429: Upstream 429 rate limit; retry-after: 30 · 2179ms · no | HTTP 429: BlockRun free (no key) HTTP 429 · 1122ms · no | HTTP 429: Upstream 429 rate limit; retry-after: 30 · 1297ms · no | HTTP 429: Upstream 429 rate limit; retry-after: 29 · 2395ms · no |
| `blockrun/nvidia/minimax-m3.1-flash` | HTTP 429: Upstream 429 rate limit; retry-after: 30 · 2346ms · no | HTTP 429: Upstream 429 rate limit; retry-after: 30 · 1687ms · no | HTTP 429: Upstream 429 rate limit; retry-after: 30 · 1601ms · no | HTTP 429: Upstream 429 rate limit; retry-after: 30 · 1440ms · no |
| `horde/koboldcpp/L3-8B-Lunaris-v1.i1-Q4_K_M` | silent (no reply in 60000ms) · 60001ms · no | 200 · 23015ms · no | HTTP 429: Horde 429: 2 per 1 second · 25908ms · no | 200 · 10881ms · no |
| `horde/koboldcpp/Llama-3-Lumimaid-8B-v0.1` | 200 · 14562ms · no | 200 · 9342ms · yes | HTTP 429: Horde 429: 2 per 1 second · 25954ms · no | 200 · 25313ms · no |
| `horde/koboldcpp/gemma-4-31B-it-heretic` | 200 · 18301ms · no | HTTP 429: Horde 429: 2 per 1 second · 26051ms · no | HTTP 429: Horde 429: 2 per 1 second · 25886ms · no | 200 · 8149ms · yes |
| `horde/Qwen/Qwen4-35B-A3B` | HTTP 429: Horde 429: 2 per 1 second · 25924ms · no | silent (no reply in 60000ms) · 60003ms · no | silent (no reply in 60000ms) · 60004ms · no | silent (no reply in 60000ms) · 60001ms · no |
| `horde/koboldcpp/Qwen3.5-35B-A3B-heretic-v2` | silent (no reply in 60000ms) · 60002ms · no | HTTP 429: Horde 429: 2 per 1 second · 25950ms · no | silent (no reply in 60000ms) · 60004ms · no | HTTP 429: Horde 429: 2 per 1 second · 26014ms · no |
| `horde/koboldcpp/RPBizkit-Gemma4-v2-26B-A4B` | HTTP 429: Horde 429: 2 per 1 second · 26083ms · no | 200 · 50612ms · yes | HTTP 429: Horde 429: 2 per 1 second · 25899ms · no | 200 · 59319ms · yes |
| `horde/koboldcpp/Rocinante-X-12B` | HTTP 429: Horde 429: 2 per 1 second · 25946ms · no | HTTP 429: Horde 429: 2 per 1 second · 25930ms · no | HTTP 429: Horde 429: 2 per 1 second · 26049ms · no | HTTP 429: Horde 429: 2 per 1 second · 26016ms · no |
| `horde/GLM-Steam-320B-A18B-v2-3.14bpw-h6-sc-exl3` | HTTP 429: Horde 429: 2 per 1 second · 26195ms · no | HTTP 429: Horde 429: 2 per 1 second · 25940ms · no | silent (no reply in 60000ms) · 60004ms · no | HTTP 429: Horde 429: 2 per 1 second · 25936ms · no |
| `horde/koboldcpp/L3-8B-Lunaris-v1.i1-IQ4_XS` | HTTP 429: Horde 429: 2 per 1 second · 26029ms · no | Horde: worker koboldcpp/L3-8B-Lunaris-v1.i1-IQ4_XS was not served; koboldcpp/L3-8B-Lunaris-v1.i1-Q4_K_M answered instead (different model family); failing over at once. · 48600ms · no | HTTP 429: Horde 429: 2 per 1 second · 25899ms · no | HTTP 429: Horde 429: 2 per 1 second · 25929ms · no |
| `horde/koboldcpp/Llama-3.2-3B-Instruct-Q4_K_M` | Horde: worker koboldcpp/Llama-3.2-3B-Instruct-Q4_K_M was not served; koboldcpp/L3-8B-Lunaris-v1.i1-Q4_K_M answered instead (different model family); failing over at once. · 48293ms · no | HTTP 429: Horde 429: 2 per 1 second · 25961ms · no | 200 · 48297ms · no | Horde: worker koboldcpp/Llama-3.2-3B-Instruct-Q4_K_M was not served; koboldcpp/L3-8B-Lunaris-v1.i1-Q4_K_M answered instead (different model family); failing over at once. · 47009ms · no |
| `horde/DBMe/gemma-3-27b-it-ultra-uncensored-heretic-exl3` | silent (no reply in 60000ms) · 60002ms · no | HTTP 429: Horde 429: 2 per 1 second · 26083ms · no | HTTP 429: Horde 429: 2 per 1 second · 25982ms · no | Horde: worker DBMe/gemma-3-27b-it-ultra-uncensored-heretic-exl3 was not served; koboldcpp/L3-8B-Lunaris-v1.i1-Q4_K_M answered instead (different model family); failing over at once. · 51910ms · no |
| `horde/sjoe1244/gemma-4-26B-A4B-it-ultra-uncensored-heretic-exl3-4` | Horde: worker sjoe1244/gemma-4-26B-A4B-it-ultra-uncensored-heretic-exl3-4 was not served; koboldcpp/L3-8B-Lunaris-v1.i1-Q4_K_M answered instead (different model family); failing over at once. · 38955ms · no | Horde: worker sjoe1244/gemma-4-26B-A4B-it-ultra-uncensored-heretic-exl3-4 was not served; koboldcpp/L3-8B-Lunaris-v1.i1-Q4_K_M answered instead (different model family); failing over at once. · 21268ms · no | Horde: worker sjoe1244/gemma-4-26B-A4B-it-ultra-uncensored-heretic-exl3-4 was not served; koboldcpp/L3-8B-Lunaris-v1.i1-Q4_K_M answered instead (different model family); failing over at once. · 53060ms · no | HTTP 429: Horde 429: 2 per 1 second · 26099ms · no |
| `horde/Qwen/Qwen3.8-Flash-Next` | HTTP 429: Horde 429: 2 per 1 second · 26031ms · no | 200 · 27838ms · yes | 200 · 48729ms · yes | 200 · 45819ms · yes |
| `horde/koboldcpp/L3-8B-Stheno-v3.2` | HTTP 429: Horde 429: 2 per 1 second · 26094ms · no | HTTP 429: Horde 429: 2 per 1 second · 25988ms · no | HTTP 429: Horde 429: 2 per 1 second · 25976ms · no | HTTP 429: Horde 429: 2 per 1 second · 26021ms · no |
| `horde/MiMo-V2.6-Distill-Qwen-9B` | HTTP 429: Horde 429: 2 per 1 second · 26136ms · no | Horde: worker MiMo-V2.6-Distill-Qwen-9B was not served; koboldcpp/L3-8B-Lunaris-v1.i1-Q4_K_M answered instead (different model family); failing over at once. · 26297ms · no | Horde: worker MiMo-V2.6-Distill-Qwen-9B was not served; koboldcpp/L3-8B-Lunaris-v1.i1-Q4_K_M answered instead (different model family); failing over at once. · 32597ms · no | silent (no reply in 60000ms) · 60001ms · no |
| `horde/koboldcpp/mini-magnum-12b-v1.1` | Horde: worker koboldcpp/mini-magnum-12b-v1.1 was not served; koboldcpp/L3-8B-Lunaris-v1.i1-Q4_K_M answered instead (different model family); failing over at once. · 35360ms · no | HTTP 429: Horde 429: 2 per 1 second · 26086ms · no | HTTP 429: Horde 429: 2 per 1 second · 25995ms · no | silent (no reply in 60000ms) · 60002ms · no |
| `horde/any` | 200 · 27686ms · yes | 200 · 27652ms · no | HTTP 429: Horde 429: 2 per 1 second · 25959ms · no | 200 · 34014ms · yes |

## Job 5 — live lines and running total

| Prompt | Exit | Slices counted / planned | Counted lines | Attempted lines (separate) | Resumes | Routes dropped |
|---|---:|---:|---:|---:|---:|---:|
| p1 | 1 | 0 / 6 | 0 | 487 | 7 | 4 |
| p3 | 1 | 1 / 6 | 308 | 308 | 7 | 2 |
| p4 | 1 | 0 / 6 | 0 | 341 | 3 | 2 |
| p5 | 1 | 1 / 6 | 188 | 188 | 0 | 0 |
| **Total** | — | **2 / 24** | **496** | **1324** | **17** | **8** |

Counted lines use final files on disk, each counted once, and only when the
slice's independent test passed. p3 slice 1 counted 308 lines (package.json,
src/resolver.mjs, tests/resolver.test.js); p5 slice 1 counted 188 lines
(package.json, src/shortener.mjs, tests/shortener.test.js). Non-counted slices
contribute 0 counted lines; their workspace lines stay in attempted lines.

**Running total toward 20,000: 8,144 + 496 = 8,640 / 20,000 (11,360 short).**

## Checks

- `node --check` passed on `bin/termux-code.mjs`, `lib/slices.mjs` and the new
  round 36 test file; focused tests passed.
- Full suite on the final merged code: **5,285 tests, 5,285 pass, 0 fail, 0
  cancelled, 0 skipped** (fresh temp HOME `/tmp/r36full4`). The pre-merge base
  suite was 5,278 pass, 0 fail (fresh temp HOME `/tmp/r36full3`).
- `benchmarks/pentest-report.md` was reverted after the suite.
- Real HOME hash before and after was unchanged:
  `6d3bcae66643db7005d003ff665b6d531d31bcdebf43975e6de3b8ac4055893b`.
- Live command shape per prompt (fresh temp HOME and workspace):
  `HOME=/tmp/r36live/home-pN VENICE_GUEST_ENDPOINT=http://127.0.0.1:9 TERMUX_CODE_CALL_WAIT_MS=120000 TERMUX_CODE_STALL_MS=150000 node bin/termux-code.mjs run "$(cat /tmp/r26b/prompt-pN.txt)" --headless --all-models -m apiaifree/free-ai -C /tmp/r36live/ws/pN --output-format stream-json --max-turns 40 --timeout 300 --provider-wait 300 --outage-wait 0 --no-update-check --wait-for-reset`.
- Live bug found and fixed during this round: `fs.existsSync` was called on
  the promises-only `fs` import in the new/changed slice test guard; switched
  to the imported `existsSync`. Also `runFailoverTurn` dropped `opts.pinFirst`,
  which left fast-direct routes on their 12s cap; the projection now preserves
  `pinFirst` and `pinStrict` so the selected step route gets its full 300s
  first-byte window.
