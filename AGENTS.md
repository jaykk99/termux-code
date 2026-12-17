# AGENTS.md — termux-code, for any AI or dev entering cold

Node ESM, no build step. Tests: `npm test` (node --test). Entry: `bin/termux-code.mjs`.
Merge to main on green CI (Vercel fail = known account pause, ignore it).

## Map
- `lib/failover.mjs` provider chain: ordering, parks, cooldowns, error taxonomy, outage waiting.
- `lib/agent.mjs` provider calls (Horde submit/poll, venice-guest, gateway), prompts, tool protocol brief.
- `lib/models.mjs` provider/model registry + live Horde catalogue. Adding a model = one registry entry here.
- `lib/uncensored.mjs` uncensored allowlist. Intent untouched: uncensored routes only.
- `lib/task-routing.mjs` heavy/fast route choice. `lib/doctor.mjs` /doctor checks incl. provider pool.
- Turn loop, finish gates, narration: `bin/termux-code.mjs`. Phone: `lib/device.mjs`, `lib/phone-control.mjs`, docs/ANDROID-DEVICE.md.
- Provider architecture: docs/PROVIDER.md. Read it before touching the pool.

## Invariants (do not break)
- Uncensored keyless pool only. venice-guest last resort, ~8/day cap, never burn it in tests
  (`VENICE_GUEST_ENDPOINT=http://127.0.0.1:9`).
- No IP/session rotation to dodge caps. No signups, no invented keys. NoRefuse is dead keyless.
- Refusal/empty/placeholder reply = failed attempt, chain walks on, never the final answer.
- Auto-approve all tool calls is the ONLY mode (no ask/acceptEdits/plan); explicit deny rules the owner set still win. Narration stays.
- No simulated work presented as real. A green suite is not a live pass; say what was proven live.
- Never run `keylogger_demo/logger.py` or `payload.txt`.
- Revert `benchmarks/pentest-report.md` if tests regenerate it with only run metadata.
