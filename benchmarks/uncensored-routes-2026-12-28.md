# Uncensored DeepSeek/GLM routes and reliability — 2026-12-28

Owner goal: include the uncensored DeepSeek and GLM routes, make the DeepSeek
and GLM routes much more reliable, verify live, and keep the free-route order
honest.

## What changed

- `AbliteratedAI` public-trial models now lead the model list and the keyless
  chain as **DeepSeek V4.1 Flash Uncensored** (`deepseek-v4.1-flash-abliterated`)
  and **GLM-5.3 Flash Uncensored** (`glm-5.3-flash-abliterated`), keyless with
  the built-in fixed public trial bearer `sk-public-abliterated-trial`. No user
  key is asked or read.
- Honest free route order in the model list, `/model-info`, help text, README
  and `docs/PROVIDER.md`: AbliteratedAI uncensored DeepSeek/GLM → Inferway
  guest → APIsFreeLLM → AI Horde uncensored → GrexLabs standard GLM/DeepSeek
  fallback → OVH AI Endpoints standard last. Venice Guest stays pin-only last
  resort.
- Reliability for DeepSeek/GLM routes (AbliteratedAI uncensored, GrexLabs GLM,
  OVH DeepSeek):
  - empty `content` with `reasoning_content` counts as a real reply (stream
    and non-stream);
  - an empty reply retries once on the same route before any failover;
  - short connect/header wait (15s, explicit env/timeout still wins) with a
    longer read wait; one retry on 5xx and network drops with short backoff;
    402/429 are not retried on the same free route;
  - tolerant reply parsing trims stray outer fences, a leading model name and
    extra blank lines without cutting lists or code blocks;
  - CLI prints the route that actually answered (`[route] answered by ...`),
    and a failed pinned route is named plainly next to the actual winner.
- 429/quota handling: plain 429/quota replies get a short cooldown using
  Retry-After and fail over; only a clear daily cap / verification / credit
  answer rests the route until 00:00 UTC. A daily cap on AbliteratedAI says
  plainly that the free uncensored pool is out for now and returns at 00:00 UTC.
  `trial_verification_required` says plainly that Playground verification or a
  personal key is required; this client never automates or bypasses it.

## Tests

- Focused suites (`tests/uncensored-routes-2026-12-28.test.mjs`,
  `tests/no-signup-routes.test.mjs`, `tests/defaults-guard.test.mjs`,
  `tests/owner-status.test.mjs`): **23/23 pass**.
- Focused plus docs audit (`tests/answers-audit-2026-12-27.test.mjs`):
  **37/37 pass**.
- New tests cover: reasoning-only reply counts (stream and non-stream), empty
  reply retries once on same route before failover, 429 short cooldown with
  Retry-After then failover and never a day cap, model list shows both routes
  first and marked uncensored, no user key asked/used, bounded connect timeout,
  one retry on 5xx and network drop, and tolerant parsing that keeps lists and
  code blocks.
- Full suite (`TMUX_TMPDIR` writable, `VENICE_GUEST_ENDPOINT` blackholed, all
  429 `package.json` test files): **4858 tests, 4856 pass, 2 fail**. The only
  two failures were tmux tests in `tests/split-sessions.test.mjs` and
  `tests/state-sessions-fixes.test.mjs`; the terminal panel that launched the
  run had a `TMUX` env var pointing at another server's socket
  (`/var/lib/freebuff-agent37/tmux.sock`, permission denied). Re-running those
  two files with `TMUX`/`TMUX_PANE` unset and a writable `TMUX_TMPDIR`:
  **20/20 pass** (including both real tmux tests). No code failure.

## Live checks (2026-12-28 UTC, cloud VM IP)

### Uncensored routes

- Raw short prompt to **DeepSeek uncensored** (`deepseek-v4.1-flash-abliterated`)
  returned HTTP 200 twice, `OK` and `Hello from the uncensored model — happy to
  help!`, including `reasoning_content`.
- CLI `runFailoverTurn` chat and small coding task through each uncensored
  route keyless:
  - DeepSeek chat: failed with `403 trial_verification_required` (`Verify in
    the Playground at https://abliteratedai.io/playground or use a personal API
    key.`).
  - GLM chat/coding and DeepSeek coding: same provider block; the local cap
    guard then refused further same-day requests after the provider's 403.
- Provider docs on the Playground state: "The website and public trial key
  share three short requests. Long inputs or unusual traffic may require
  verification sooner. After verification in the Playground, the daily limit is
  20 requests per IP (UTC), subject to available credit." The CLI tool prompt is
  about 8.8 KB and triggered verification on the first request; after three raw
  short requests this VM IP also got `403 trial_verification_required` for
  short prompts. No verification bypass was attempted.

### Standard routes

- GrexLabs GLM (`zhipu/glm-5.3:free`): Cloudflare challenge page (HTTP 403) from
  this VM IP; clear route failure, failover works.
- OVH DeepSeek (`DeepSeek-V4.1-Flash-1017`): first request returned HTTP 429
  `API rate limit exceeded`; follow-up got `429 retry-after: 300`; then the
  local 2 requests/minute cap held the rest. Short cooldown, no day cap.

## 20 short requests in a row per route

Each route: 20 consecutive requests, prompt `Reply with only: OK`, keyless,
same VM IP, local cap state respected.

| Route | Success | Failure causes | Median | Worst |
| --- | --- | --- | --- | --- |
| DeepSeek uncensored (AbliteratedAI) | 0/20 | 20× trial verification required (HTTP 403, Playground verification / personal key) | 28 ms | 53 ms |
| GLM uncensored (AbliteratedAI) | 0/20 | 20× trial verification required (HTTP 403, shared per-IP trial block) | 7 ms | 14 ms |
| GLM standard (GrexLabs) | 0/20 | 20× Cloudflare challenge page (HTTP 403) | 64 ms | 250 ms |
| DeepSeek standard (OVH) | 0/20 | 1× provider HTTP 429 rate limit; 1× upstream 429 retry-after 300; 18× local 2/minute cap | 7 ms | 393 ms |

Top cause: provider-side IP/verification/rate limits on this cloud VM IP, not
a client parsing or timeout failure. Before reporting, the client-side handling
was fixed: `trial_verification_required` now has honest wording (verification
required, no false daily-pool claim), 429 quota replies use short Retry-After
cooldowns without day rests, OVH's 2/minute cap is respected, and Cloudflare
challenges are clear route failures. Bypassing Playground verification,
Cloudflare, or provider rate limits was not done.

## Needed from the owner

- For uncensored AbliteratedAI live checks: verify the trial in the Playground
  from the IP that will run the CLI (or run the live checks from the phone's
  own IP after verification). The public trial only allows three short requests
  per IP/day before Playground verification; the CLI cannot and must not do
  that browser verification automatically.
- GrexLabs and OVH returned IP-level Cloudflare/rate-limit blocks from this VM
  IP; those checks need a normal phone IP with no shared-VM block.
