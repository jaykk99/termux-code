# Termux Code elevation tasks

Evidence in `BASELINE.md` and `AUDIT.md`. Work is on `main`; real keyless routes only; no Worker deploy.

## Done

- [x] **Phase 0 docs:** `BASELINE.md`, `AUDIT.md`, `TASKS.md` written with test evidence and 100k numbers.
- [x] **Big-prompt leftovers:** hard `--build-budget` stop prints final JSON before runner kill;
  regenerated the 18-model HookWatch results (`0 PASS / 8 PARTIAL / 10 FAIL`, 0 runner timeouts,
  prompt preserved true for all 18, missing list is `hookwatch/*`).
- [x] **P0 1:** owner MAINNET action token for preview and withdraw; model string/token args refused.
- [x] **P0 2:** verified on-chain landing proof + strict withdraw settlement + verified-only live receipt.
- [x] **P0 3/4:** regression checks confirmed syntax-only is unverified and finish gate uses
  `promptContext.deliverables`.
- [x] **P0 5 (core):** safe failover verbose/default categories, safe `UNKNOWN` error text, safe
  provider wait-limit/preflight lines; raw HTML regression test.
- [x] **P0 6:** money report computed figures must derive from inputs; non-source tool output ignored.
- [x] **P0 7:** model `priceCad`/prompt “live” cannot unlock live CC run; owner token required.
- [x] **P1 10:** oversize checkpoint preserves full prompt path/file.
- [x] **P1 18:** money docs match code.
- [x] **P2 19:** mainnet zero address/no checksum/zero gas/unlabelled gas refused.

## Next slices

1. **P0 #5 finish:** route every remaining raw `err.message`/debug print through a safe presenter;
   write technical detail to `.termux-code/logs/` only; add CLI fault-injection test.
2. **B1/B2:** finish the zero-model-error surface and measure wall-time gains; wire the local
   deterministic lane and scheduler only with before/after numbers.
3. **P1 8, 9, 11–17:** per-gate repair budget; non-multiplying wall budget; money gates on money
   actions; `cc_run` per-step resume; verify inside budget; non-numeric claims; planning latency cap.
4. **C1–C4:** money lane exact arithmetic, keyless route fit, secret guard, live evidence receipts.
5. **D1–D10:** Claude Code parity; cut order D10, D9, D8 last.
6. **Final A–J real-model checks:** cap each at 15 minutes on the default Horde route; report PASS/FAIL
   honestly. No PASS from a partial result.
