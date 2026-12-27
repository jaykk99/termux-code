# No-signup hosted routes — 2026-12-27

Brief: `termux-code-no-signup-routes.md` (three hosted routes live-probed 2026-12-27).

## What changed

- Added `lib/no-signup-routes.mjs`: route limits, a simple persisted UTC-day
  counter (`~/.termux-code/no-signup-caps.json`, lock-protected), UTC reset at
  00:00, provider-429/verification rest, Cloudflare challenge detection and
  plain all-out lines naming every route tried and why.
- Added three keyless providers in `lib/models.mjs` (no key asked, no signup):
  - `apiaifree` — `https://api.apiaifree.com/v1` (alt `api.apisfreellm.com`),
    model `free-ai`, no auth. Main daily route; 10,000 requests + 10M tokens
    per UTC day, 2 parallel, 32k ctx, 16k output. Alternate host retried once
    on a network failure.
  - `abliteratedai` — `https://api.abliteratedai.io/v1`, fixed public trial
    bearer `sk-public-abliterated-trial` (sent only from the registry, never a
    user secret/env key), models `deepseek-v4.1-flash-abliterated` and
    `glm-5.3-flash-abliterated`. Small daily bonus; 20 requests/UTC day.
  - `grexlabs` — `https://www.grexlabs.in/api/v1`, models
    `zhipu/glm-5.3:free`, `deepseek/deepseek-v4:free`, `auto:free`; 100
    requests/UTC day, 60/min. Fallback only; exact allowlist entries added in
    `lib/uncensored.mjs` for the standard builds (not labelled uncensored).
- Failover ordering inside keyless chat: existing Inferway front rung, then
  APIsFreeLLM (main), AbliteratedAI (bonus), Horde, GrexLabs (fallback last).
- `completeWithFailover` reserves one request before each attempt, skips a
  capped route without calling it and moves on, and rests a route until
  00:00 UTC on a provider 429/verification/credits answer. No transient retry
  burns the small daily caps; direct `complete()` calls also reserve.
- Cloudflare challenge pages (403 or 200 HTML) become a clear
  `CLOUDFLARE_CHALLENGE` route failure, not a JSON parse crash.
- Plain all-out status: "All free routes are out right now: <route> (<model>)
  — <reason>; ..." with the daily reset note.
- No refusal, censorship or provider safety logic was changed. Only the exact
  owner-requested Grex allowlist entries were added in `lib/uncensored.mjs`.

## Checks

- `tests/no-signup-routes.test.mjs`: 9 pass (registry, fixed bearer/no-auth
  headers, Cloudflare 403+200, 20/day cap + UTC reset + failover, Grex
  100/day and 60/min caps, 429 rest, Cloudflare failover, plain all-out line,
  all-capped no-provider-call line).
- Full suite on the change: 4787 tests, 4785 pass, 2 fail — both stale
  expectations in `tests/audit-377.test.mjs` (substring `glm-5.3` matched a
  new route id) and `tests/defaults-guard.test.mjs` (hardcoded provider list).
  Updated those two expectations and re-ran both plus owner-status and the new
  suite: 18 pass, 0 fail.
