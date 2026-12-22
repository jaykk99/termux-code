# Termux Code baseline

Measured 2026-12-22 UTC, clean `jaykk99/termux-code` checkout at
`23f8c03ca4f39a8e1ea5d85e06c04118b8acca0b`, before the focused-test change.

## Existing app and operating constraints

Termux Code 0.2.0 is an existing Android Termux coding CLI with an optional
Next.js web/gateway surface. Developers use it for projects that combine file
edits, local commands, model responses, and verification. User-reported pain:
a stall after partial progress, and a checklist saying done without a run
proving it. This audit changes neither providers, permissions, pricing, nor
deployment, and uses an isolated Linux checkout with no real customer data,
credentials, wallets, or financial operations.

| Surface | Checkout evidence |
| --- | --- |
| CLI and local state | `bin/termux-code.mjs`, `lib/`; project/chat files and checkpoint state; actual source runs on the phone or local Linux |
| Gateway/UI | `app/`, `app/api/`, `vercel.json`; optional Cloudflare deployment in `wrangler.jsonc` and `open-next.config.ts` |
| Upstream and trust boundaries | CLI tool calls cross from model response to local processes/files; gateway routes call upstream inference services; file contents sent to providers are not local once submitted |
| Config/integration | `.env.example`, `docs/PROVIDER.md` and README; no live config or keys read. Provider queue times are external. No database migration is part of this slice |
| Runtime | Manifest Node >=18; checked Linux x86-64, Node 24.24.0, npm 11.21.3, Git 2.56.1, Python 3.12.16; lockfile Next 15.5.28, React/React DOM 19.3.0 |
| CI | `.github/workflows/node-tests.yml`: locked `npm ci` then `npm test`, [baseline Node 20 and 22 jobs](https://github.com/jaykk99/termux-code/actions/runs/50934690629) successful |
| Size and churn | 652 tracked files; 208 under `lib/`; 4,060,132 tracked bytes under `bin/` and `lib/` (source, not bundle). Last 40 commits touched CLI 17 times, agent 11, models and failover 8 each |
| Test inventory | 214 tracked `tests/*.test.mjs`; 193 paths in the explicit npm test list; existence alone does not demonstrate coverage |

## Reproduce

From a clean checkout, dependency installation for the full project is
`npm ci` on one of the CI runtimes. The focused offline baseline needs no
npm dependencies; from the repo root run:

```sh
node --test tests/verify.test.mjs tests/local-verification.test.mjs tests/safe-path.test.mjs
```

This run used a temporary HOME/TMPDIR and credential-free environment. Actual
output excerpt:

```text
ℹ tests 72
ℹ pass 72
ℹ fail 0
ℹ skipped 0
ℹ duration_ms 1698.071647
wall_ms=1767 exit=0
```

A real single-file Node runner with one `test.skip` returned
`node_exit=0`, `ℹ tests 1`, `ℹ pass 0`, `ℹ skipped 1`.
Using that exact stdout with the shell driver's exit prefix gave
`focusedNodeCheckStatus="passed"` while `observedCheckStatus=null`.
A single-test-file project can therefore wrongly promote a skip-only run
to project verification.

One timing sample is not a performance claim. Bundle, browser/axe/Lighthouse,
production p95, live provider error rates, Android, and npm advisory status
were not measured in this CLI verification slice. No production deployment,
payment flow, data migration, or checkout mutation was exercised.

## Slice 1 comparison

The new characterization failed before the parser change (1 test, 1 failure,
exit 1). Afterwards it passed on real TAP and spec output from skip-only,
TODO-only, mixed pass/skip and failing Node runs. Same focused test command:

```text
ℹ tests 73
ℹ pass 73
ℹ fail 0
ℹ skipped 0
ℹ duration_ms 1911.360518
wall_ms=1956 exit=0
```

The suite added eight real child processes; this is a correctness comparison,
not a speedup. Coverage command:
`node --experimental-test-coverage --test-coverage-include='lib/verify.mjs' --test tests/verify.test.mjs`.
Coverage: 91.82% lines, 80.45% branches, 78.57% functions for the existing
module. None of these outputs validates live inference, Android, or the
gateway/UI release gates.
