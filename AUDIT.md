# Termux Code audit ledger

Reviewed 2026-12-22 UTC against the baseline commit in [BASELINE.md](BASELINE.md).
This is a scoped reliability and defensive audit, not a security sign-off.

| Severity | Finding | Evidence and disposition |
| --- | --- | --- |
| High for real-money use | Model-driven shell can run without interactive approval by default. Live testing with credentials or spendable assets is not an acceptable release test. | README “Auto-approve is the only mode”; confirm effective isolation and deny rules before using secrets, production accounts, or money. Scope for this slice: offline Node fixtures only, real-money rollout blocked. |
| Medium | A focused Node run with every test skipped was accepted as passing; the sole-file path can count that as project verification. | Real Node stdout and before/after checks are recorded in BASELINE. Slice 1 requires a successful exit and a positive passing summary, not just a nonzero discovered test count. |
| Medium | Benchmark artifact verdict and agent completion are not interchangeable. | Static review: `lib/bench-live.mjs` assigns row status from the independent check even when the CLI can return a partial answer. Do not infer a fully completed agent run from an artifact verdict. No live benchmark was executed here. |
| Low | CI's explicit JS test list and discovered test-file inventory differ. | 193 explicit paths vs 214 tracked JS test files; some omissions may be deliberate. Audit omissions individually; do not turn on every file blindly. |

## Boundaries

No remote attack probes, exploit reproduction, hosted provider requests, or
payment operations. Dependency advisories, production auth and web journeys
are not cleared by this audit. No claim of zero high/critical findings.
