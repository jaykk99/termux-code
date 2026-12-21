# termux-code — live money workflows

- Run: 2026-12-21T01:29:11.666Z
- Base commit: `d65b5b207171e697f226c71b0855441861ab0f60`
- Mode: **live** — real CLI, real configured default route (no `-m` override), real models; no scripted gateway, stubs or fixtures
- Timeout: 900s per case · max turns: 12 per case
- Node: v24.22.1 on linux/x64
- Score: **0/4** (fail 0, error 4)

| # | Case | Result | Provider / model | Turns | Time | Deciding check / blocker |
|---:|---|---|---|---:|---:|---|
| 26 | Wallet balance report from given data (exact decimals) | ERROR | horde / koboldcpp/Qwen4-35B-A3B-Uncensored | 25 | 900.0s | timed out after 900s (job_id=01dc19cf-0b6a-4a0b-89f2-8ed69dc4c42a) |
| 27 | Swap quote with fees (exact decimals) | ERROR | horde / koboldcpp/demigod-goliath-120b | 20 | 900.0s | timed out after 900s (job_id=1ab04f43-6008-4697-810f-f38dd6c4e49f) |
| 28 | Multi-step transfer plan with gas (exact decimals) | ERROR | horde / koboldcpp/Qwen3.5-35B-A3B-heretic-v2 | 17 | 900.0s | timed out after 900s (job_id=e78120ad-3571-4e81-a4aa-2b25619e6b7b) |
| 29 | Fiat conversion CAD to USD and EUR (exact decimals) | ERROR | horde / koboldcpp/Qwen3.5-35B-A3B-heretic-v2 | 31 | 900.0s | timed out after 900s (job_id=57785c2c-899e-405f-a152-b41b37b67a82) |

A pass is decided only by the independent check: every expected figure is recomputed with Python `decimal.Decimal` (exact decimal, half-up rounding) and compared to the last digit, and the report must list its input values and provenance. The model's own prose is never evidence.

## Case details

### 26. Wallet balance report from given data (exact decimals) — ERROR

- Route: horde / koboldcpp/Qwen4-35B-A3B-Uncensored · job_id=01dc19cf-0b6a-4a0b-89f2-8ed69dc4c42a
- Turns: 25 · time: 900.0s · exit: 143
- Check / blocker: timed out after 900s (job_id=01dc19cf-0b6a-4a0b-89f2-8ed69dc4c42a)
- Tools: web_search, bash, todo_write, bash, bash, list_dir, write_file, read_file, bash, edit_file, edit_file, read_file, bash, todo_write, bash, write_file, bash, write_file, bash, bash, bash, bash, todo_write, todo_write, todo_write

### 27. Swap quote with fees (exact decimals) — ERROR

- Route: horde / koboldcpp/demigod-goliath-120b · job_id=1ab04f43-6008-4697-810f-f38dd6c4e49f
- Turns: 20 · time: 900.0s · exit: 143
- Check / blocker: timed out after 900s (job_id=1ab04f43-6008-4697-810f-f38dd6c4e49f)
- Tools: web_search, bash, todo_write, bash, write_file, read_file, bash, bash, bash, read_file, write_file, todo_write, todo, todo, todo_write, read_file, bash, todo, todo, bash

### 28. Multi-step transfer plan with gas (exact decimals) — ERROR

- Route: horde / koboldcpp/Qwen3.5-35B-A3B-heretic-v2 · job_id=e78120ad-3571-4e81-a4aa-2b25619e6b7b
- Turns: 17 · time: 900.0s · exit: 143
- Check / blocker: timed out after 900s (job_id=e78120ad-3571-4e81-a4aa-2b25619e6b7b)
- Tools: fetch_url, web_search, write_file, todo_write, read_file, append_file, project_map, bash, bash, bash, todo_write, bash, todo_write, todo_write, write_file, bash, bash

### 29. Fiat conversion CAD to USD and EUR (exact decimals) — ERROR

- Route: horde / koboldcpp/Qwen3.5-35B-A3B-heretic-v2 · job_id=57785c2c-899e-405f-a152-b41b37b67a82
- Turns: 31 · time: 900.0s · exit: 143
- Check / blocker: timed out after 900s (job_id=57785c2c-899e-405f-a152-b41b37b67a82)
- Tools: bash, todo_write, bash, bash, write_file, append_file, append_file, append_file, bash, bash, edit_file, edit_file, list_dir, read_file, bash, todo_write, bash, write_file, bash, write_file, read_file, bash, bash, todo_write, todo_write, todo_write, read_file, list_dir, write_file, read_file, bash

## Run notes

- The four final attempts started at `2026-12-21T01:29:11Z` on the real default route with no `-m` override, no scripted gateway, no stub and no fixture. A preliminary 90s probe (case 26, `horde/koboldcpp/demigod-goliath-120b`, 1 turn) and the first parallel case-26 attempt (`horde/Qwen/Qwen3.8-Flash-Next`, 1 turn, 8.8s, incremental `provider_error`) also failed to return an answer; case 26 was retried once and the retry is the row above.
- The runs used the working tree containing the money workflow changes committed during the run as `9a6f24f`, `c0453d4` and `8abe5c4`; the launch-time HEAD was `d65b5b2`.
- **Blocker:** the keyless default route is AI Horde. Its queue was congested enough that the CLI parked the other rungs, and the real workers that did serve moved through 17-31 tool calls but did not finish within the 900s per-case wall limit. The independent Python `decimal.Decimal` check is only run after the CLI returns a finished answer, so these rows are infrastructure timeouts, not wrong-number failures. Case 26's diagnostic log tail shows `wallet-balance.md` was written and read back, but the process was killed before it finished verification and returned, so no pass is claimed.
- Controlled check on the same four cases (real CLI with the scripted reply, independent Python Decimal recomputation): **4/4 pass** — wallet `ETH 3968.60, USDC 2500.10, WBTC 4624.28, total 11092.99`; swap `gross 8008.292032, protocol fee 24.024876, net 7984.267156, network fee 1.607284, final 7982.659872, effective 3193.06394880`; transfer `total 0.750000000000, gas/transfer 0.000259259238, total gas 0.000777777714, worst-case 0.750777777714, remaining 0.749222222286`; fiat `fee 157.82, net 12187.85, USD 8952.80, EUR 8274.35, effective USD/CAD 0.72517733`.
