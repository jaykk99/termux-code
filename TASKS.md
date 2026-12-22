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
- [x] **P0 5:** all CLI startup, autopilot, session and slash-command error prints use the safe
  presenter; detail only in `.termux-code/logs/errors.log`; HTML fault-injection test in default
  and verbose mode.
- [x] **P0 6:** money report computed figures must derive from inputs; non-source tool output ignored.
- [x] **P0 7:** model `priceCad`/prompt “live” cannot unlock live CC run; owner token required.
- [x] **P1 10:** oversize checkpoint preserves full prompt path/file.
- [x] **P1 18:** money docs match code.
- [x] **P1 8–9:** per-gate finish repair budget; wall budget never multiplied by auto-continue
  (one continuation max, budget stop keeps checkpoint).
- [x] **P1 11–17:** Horde prompt budget from context; read prefetch/cache; money action readiness;
  isolated CC checkpoints + per-step resume + no double submit; verification deadline budget;
  non-numeric completion-claim grounding; planning panel 6s cap + fast money/quote skip.
- [x] **C3:** secret guard + redaction wired through checkpoints, prompts, rewind, exports,
  receipts, audit, reports, stream-json and CLI surface.
- [x] **P2 19:** mainnet zero address/no checksum/zero gas/unlabelled gas refused.

## Next slices

1. **B1/B2:** finish the zero-model-error surface and measure wall-time gains; wire the local
   deterministic lane and scheduler only with before/after numbers.
2. **C1/C2/C4 depth:** dedicated one-call money lane for all task types, money-brief module,
   real-route money checks A–J.
3. **P2 20–22:** dedicated placeholder/stub tests for plain coding prompts, one-line failing
   assertion summary test, autopilot/session safe-mapping tests.
4. **D1–D10:** Claude Code parity; cut order D10, D9, D8 last.
5. **Final A–J real-model checks:** cap each at 15 minutes on the default Horde route; report PASS/FAIL
   honestly. No PASS from a partial result.
