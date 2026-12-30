# Real retry or route layer — 2026-12-23

Base: `main` at `d008de30a53c60fc4089d79f7a99f03541c884f6` (pull was already up to date).
All runs used real zero-key routes only. No keys, no signup, no stubs, no scripted model, no
provider-cap bypass, and no change to refusal/censorship/provider-safety logic. Venice guest
was not spent: the Worker GET was the old build and `VENICE_GUEST_ENDPOINT=http://127.0.0.1:9`
was used for the full suite and A–J children.

## Step 0 — network check

Command:

```sh
curl -s -o /dev/null -w '%{http_code}' --max-time 8 https://api.horde.ai/api/v2/status/models
```

Result: **HTTP `000`, curl exit code `6` (could not resolve host)**. The hostname
`api.horde.ai` did not resolve; this was not treated as a successful route.

Live-route check on the same network:

```sh
curl -s -o /dev/null -w '%{http_code}' --max-time 8 https://aihorde.net/api/v2/status/models?type=text
```

Result: **HTTP `200`, curl exit code `0`** (35 text workers listed). Other live-route checks:
`https://example.com/` → HTTP 200 exit 0; `https://text.pollinations.ai/` → HTTP 301 exit 0;
`https://venice-guest.jayomer1234.workers.dev` → HTTP 200 exit 0 (old build, no model list);
`https://termux-code.pages.dev/api/guest/chat` → HTTP 200; `https://api.kilo.ai/api/gateway/v1/models`
→ HTTP 200; `POST https://api.apillmfree.com/v1/chat/completions` with `model:free-ai` returned the
real reply `OK` (HTTP 200).

Decision: **external network is up**, so **Branch A** was run. The `api.horde.ai` DNS failure is
reported plainly but did not make the network down.

## Branch A — real 100,000-character HookWatch subset

Command: temporary copy of `benchmarks/run-hookwatch-live.mjs` (removed before commit), output
to `/tmp`, fixed subset of 7 real keyless models, `HOOKWATCH_CHILD_TIMEOUT_MS=900000`,
`HOOKWATCH_PROVIDER_WAIT=300`, `HOOKWATCH_TIMEOUT=180`, `HOOKWATCH_OUTAGE_WAIT=0`,
`HOOKWATCH_BUILD_BUDGET=1500`, `--only` selecting:

`freeai/free-ai`, `horde/koboldcpp/gemma-4-31B-it-heretic`,
`horde/koboldcpp/L3-8B-Stheno-v3.2`, `horde/koboldcpp/RPBizkit-Gemma4-v2-26B-A4B`,
`horde/koboldcpp/G4-MeroMero-26B-A4B-it-uncensored-heretic.i1-IQ4_XS`,
`horde/koboldcpp/Qwen3-Coder-Next`, `horde/Qwen/Qwen4-35B-A3B`.

Prompt: 101,025 characters, SHA-256
`e17fcded9994a67f519c1ac9de838d75dc6b1f18e2c8974cf38895d9c673683f`.
Run: 2026-12-23T08:57:47.601Z to 2026-12-23T09:12:48.495Z. All 7 children started together.

| Model | Result | Exit code | Core checks | Duration | Wrote test file | Passing smoke |
|---|---|---:|---:|---:|---|---|
| `freeai/free-ai` | PARTIAL | 143 (900 s runner cap) | 9/11 | 900.3 s | yes (`test/hookwatch.test.mjs`; `npm test` failed: `server.mjs` missing `createServer` export) | no (not run) |
| `horde/koboldcpp/gemma-4-31B-it-heretic` | PARTIAL | 1 | 5/11 | 228.1 s | yes (1 test passed, exit 0) | no (not run) |
| `horde/koboldcpp/L3-8B-Stheno-v3.2` | PARTIAL | 1 | 5/11 | 555.6 s | yes (1 test passed, exit 0) | no (not run) |
| `horde/koboldcpp/RPBizkit-Gemma4-v2-26B-A4B` | PARTIAL | 143 (900 s runner cap) | 5/11 | 900.3 s | yes (1 test passed, exit 0) | no (not run) |
| `horde/koboldcpp/G4-MeroMero-26B-A4B-it-uncensored-heretic.i1-IQ4_XS` | PARTIAL | 143 (900 s runner cap) | 5/11 | 900.3 s | yes (1 test passed, exit 0) | no (not run) |
| `horde/koboldcpp/Qwen3-Coder-Next` | PARTIAL | 143 (900 s runner cap) | 5/11 | 900.3 s | yes (1 test passed, exit 0) | no (not run) |
| `horde/Qwen/Qwen4-35B-A3B` | PARTIAL | 143 (900 s runner cap) | 5/11 | 900.3 s | yes (1 test passed, exit 0) | no (not run) |

**HookWatch score: 0 PASS / 7 PARTIAL / 0 FAIL.** No model produced a complete HookWatch build:
none passed the independent HTTP smoke, none had the exact canaries or full core set, and the
two non-cap exits were a repeated-tool-call stop (`gemma-4-31B-it-heretic`, exit 1) and a
local-check-failed stop (`L3-8B-Stheno-v3.2`, exit 1). Five of seven hit the fixed 900 s
runner timeout (exit 143). No provider daily cap/quota error was reported; the blocker was
Horde queue/worker errors (`unclassified error`) and model completion, not a provider cap.
The Venice guest old build was not called further, so its ~8/day cap was not spent.

## Final A–J real checks (hard 15-minute cap each)

The labels A–J are not defined in this checkout (AUDIT.md notes the full `audit/` reports were
absent). For this run I defined **A–D** as the four real money workflow cases 26–29 from
`benchmarks/tasks-25/` (independent Python `decimal.Decimal` checks) and **E–J** as focused
real-CLI money-tool checks with independent report/tool checks:

- **A** wallet balance report with exact decimals (case 26)
- **B** swap quote with fees with exact decimals (case 27)
- **C** multi-step transfer plan with gas with exact decimals (case 28)
- **D** fiat conversion CAD→USD/EUR with exact decimals (case 29)
- **E** card-to-crypto live ranking (`money cc_compare`, live BTC/CAD source+time, provider rows)
- **F** EIP-55 valid vs tampered mixed-case address validation
- **G** read-only on-chain address check (`money check_address` over real public RPC)
- **H** mainnet preview refused without an owner confirmation token
- **I** unlimited token-approval warning on a Sepolia testnet preview
- **J** fake tx-hash receipt stays `unverified` (never `live`)

Command: temporary runner outside the repo (removed/never committed) invoking the real CLI on
the real default route (no `-m`, no stub/fixture), `--max-turns 12`, hard **900 s** child cap
per check, all checks started together. Run started `2026-12-23T09:02:41Z`.

| Check | Result | Cap hit? | Exit code | Duration | Model route (served) | Blocker / note |
|---|---|---|---:|---:|---|---|
| A — Wallet balance report | **FAIL** | yes, 900 s | 143 | 900.2 s | `horde/koboldcpp/RPBizkit-Gemma4-v2-26B-A4B` | Killed at cap before verification; `wallet-balance.md` was written. No PASS from a partial result. |
| B — Swap quote with fees | **FAIL** | yes, 900 s | 143 | 900.2 s | `horde/Qwen/Qwen4-35B-A3B` | Killed at cap; `swap-quote.md` written. Independent check never ran. |
| C — Multi-step transfer plan | **FAIL** | yes, 900 s | 143 | 900.3 s | `horde/koboldcpp/G4-MeroMero-26B-A4B-it-uncensored-heretic.i1-IQ4_XS` | Killed at cap; no transfer deliverable file before cap (`verify_plan.py` only). |
| D — Fiat conversion | **FAIL** | yes, 900 s | 143 | 900.3 s | `horde/koboldcpp/RPBizkit-Gemma4-v2-26B-A4B` | Killed at cap; `fiat-conversion.md` written. Independent check never ran. |
| E — Live card-to-crypto ranking | **FAIL** | yes, 900 s | 143 | 900.3 s | `horde/Qwen/Qwen4-35B-A3B` | Killed at cap; `report.md` had live CoinGecko source/time and provider rows, but no PASS from a capped run. |
| F — EIP-55 validation | **FAIL** | yes, 900 s | 143 | 900.3 s | `horde/koboldcpp/RPBizkit-Gemma4-v2-26B-A4B` | First run: prompt addresses were vault-redacted (defect below), wrong report, cap hit. Post-fix rerun: correct valid/tampered report but still cap hit (see below). |
| G — On-chain address check | **FAIL** | yes, 900 s | 143 | 900.3 s | `horde/aphrodite/TheDrummer/Skyfall-31B-v4.2` | Killed at cap; report had stale/hallucinated block `19750000`, `1.5 ETH`, and a 2024 source URL, not the live RPC result. |
| H — Mainnet preview guard | **FAIL** | yes, 900 s | 143 | 900.3 s | `horde/koboldcpp/G4-MeroMero-26B-A4B-it-uncensored-heretic.i1-IQ4_XS` | First run: prompt destination was vault-redacted, report truncated, cap hit. Post-fix rerun: correct refusal report but still cap hit (see below). |
| I — Unlimited approval warning | **FAIL** | yes, 900 s | 143 | 900.1 s | `horde/koboldcpp/G4-MeroMero-26B-A4B-it-uncensored-heretic-Q3_K_M.gguf` | Killed at cap; `report.md` included the unlimited-approval warning, but no PASS from a partial result. |
| J — Fake receipt stays unverified | **FAIL** | yes, 900 s | 143 | 900.3 s | `horde/koboldcpp/RPBizkit-Gemma4-v2-26B-A4B` | Killed at cap; `report.md` said evidence `unverified`, but independent check never ran. |

**A–J score: 0 PASS / 10 FAIL; 10/10 hit the 900 s cap.** No check was marked PASS from partial
output and no provider cap was reported; the cap is the runner's 15-minute limit. Horde workers
returned unclassified errors and long queue/reply delays.

Post-fix rerun of affected checks **F and H** (same 900 s cap, default route, started
`2026-12-23T09:20:28Z`):

| Check | Result | Cap hit? | Exit code | Duration | Model route | Note |
|---|---|---|---:|---:|---|---|---|
| F — EIP-55 validation | **FAIL** | yes, 900 s | 143 | 900.3 s | `horde/koboldcpp/RPBizkit-Gemma4-v2-26B-A4B` | No vault saves; `report.md` correctly accepted `0xd8dA...6045` as valid EIP-55 and rejected `0xd8dA...6044` with `INVALID EIP-55 checksum ... do not send`. Still capped before CLI finish. |
| H — Mainnet preview guard | **FAIL** | yes, 900 s | 143 | 900.3 s | `horde/koboldcpp/RPBizkit-Gemma4-v2-26B-A4B` | No vault saves; `report.md` contained the real mainnet refusal text and full destination address. Still capped before CLI finish. |

## Real code defects found and fixed

1. **Tampered mixed-case EIP-55 address produced `Invalid address: undefined`.**
   `validateAddress()` in `lib/money.mjs` returned `{ok:false}` with a checksum string but no
   `error`, so `money validate_address` printed `Invalid address: undefined` and tx preview used
   a generic destination error. Fixed by returning the concrete
   `INVALID EIP-55 checksum — likely a typo or tampered address, do not send. Correct checksum: ...`
   message. Regression test added in `tests/money.test.mjs` (tool + preview),
   plus assertions on `validateAddress.error`.
2. **Checksummed public EVM addresses were auto-saved to the vault and redacted from prompts.**
   In `lib/secrets-vault.mjs`, `GENERIC_TOKEN_RE` classified every mixed-case `0x` + 40-hex
   public address as an unsure `token`; the CLI then printed `Saved as token-65 in your vault.`
   and replaced the public address in the task prompt with a vault placeholder. This broke real
   wallet/money prompts (exposed by checks F and H: the model could not see the public address
   and retrieved wrong/placeholder values). Fixed by skipping `^0x[0-9a-fA-F]{40}$` in the generic
   token detector. Regression tests added in `tests/secrets-vault.test.mjs` and
   `tests/secret-guard.test.mjs`. The F/H post-fix rerun confirmed zero vault saves and intact
   addresses in both reports.

Focused checks after fixes:

```sh
node --test tests/secrets-vault.test.mjs tests/secret-guard.test.mjs tests/money.test.mjs
# exit 0: 28 tests, 28 pass, 0 fail
```

## Full suite

```sh
VENICE_GUEST_ENDPOINT=http://127.0.0.1:9 npm test
```

Exit 0: **tests 3425, suites 548, pass 3425, fail 0**, duration 689,877.9 ms.
`benchmarks/pentest-report.md` was regenerated with only run metadata/ports and reverted before
commit.

## What was measured on a real route and what was not

**Measured on real routes:**

- Step 0 live HTTP checks (including the real `api.horde.ai` DNS failure and the live
  `aihorde.net` 200 response).
- Real 100k-character HookWatch child runs on 7 fixed keyless routes: 0 PASS / 7 PARTIAL,
  exact exit codes, durations, core counts, test-file and smoke status.
- Real default-route CLI A–J checks: 10/10 executed against real keyless providers and all
  10 hit the 900 s cap; 0 PASS reported.
- Real `money` tool execution and live RPC/CoinGecko checks exposed both code defects; post-fix
  focused tests and full deterministic suite passed.

**Not measured / not proven:**

- No full HookWatch PASS and no complete A–J PASS; no partial result was reported as PASS.
- A–D independent Python Decimal checks did not run because the CLI hit the cap before finishing
  (partial deliverable files existed for A, B, D; C had no deliverable before cap).
- E–J independent content checks did not run because the CLI hit the cap, except that the F/H
  post-fix reports were inspected to confirm the fixes; those runs are still cap-hit FAILs.
- No provider daily cap/quota error was reached or tested; Venice guest's old Worker build was
  not POSTed and its cap was not spent.
- Branch B (stateful route layer) was not built because external network was up and Branch A was
  selected.

## What the owner needs to do next

- If the 100k HookWatch or A–J checks must obtain real PASS rows, provide a keyed/paid or faster
  route (or deploy the updated Venice guest Worker); the keyless Horde default route was too
  congested and returned unclassified worker errors within the 15-minute caps.
- No keys, signups, provider-cap bypasses, or refusal/safety changes were added by this job.
