# Public guest endpoint — `POST /api/guest/chat`

The uncensored model with **no sign-in and no account**. Anyone can use it
as a guest from the public site (termux-code.pages.dev). It routes through
the free keyless backend chain — AI Horde (uncensored workers) first, then
Kilo's live free list — and rotates to a new
backend every 5 user turns inside a session, so no single backend's free
limit takes the whole load. It fails over on errors, rate limits, blank
generations and refusals.

Implementation: `app/api/guest/chat/route.js` (thin route) +
`lib/guest.mjs` (rotation, chain, failover walk, rate limiter).
Tests: `tests/guest.test.mjs` (13 tests, stubbed backends — no network).

## Endpoints

### `POST /api/guest/chat`

Request (JSON):

```json
{
  "messages": [
    { "role": "user", "content": "Write a haiku about a broken build." }
  ],
  "session": "optional-guest-session-id"
}
```

- `messages` — the full conversation, same shape and caps as `/api/chat`
  (max 100 messages, 32,768 chars each, 100,000 total). Roles: `system`,
  `user`, `assistant`, `tool`.
- `session` — optional. A first request without one gets an id issued in
  the reply; send it back on later turns to keep rotating in the same lane.
  Must match `[A-Za-z0-9._-]{1,128}`; anything else is ignored and a fresh
  id is issued.

Response (200):

```json
{
  "ok": true,
  "text": "...",
  "backend": { "provider": "horde", "id": "koboldcpp/Rocinante-X-12B-v1", "label": "Rocinante-X-12B-v1 (12B)" },
  "rotation": 0,
  "turns": 1,
  "session": "9f2c…",
  "backendsTried": 1,
  "attempts": [{ "provider": "horde", "model": "koboldcpp/Rocinante-X-12B-v1", "ok": true, "latencyMs": 41230 }]
}
```

- `rotation` — 0 for user turns 1–5, 1 for 6–10, and so on.
- `attempts` — every backend tried for this turn, in order, with the exact
  error that knocked each one out. When all backends fail the route answers
  502 with the same `attempts` list, so the failure is diagnosable instead
  of a bare error.

Errors: `400 BAD_MESSAGES` (bad shape), `413 MESSAGE_TOO_LONG`,
`429 RATE_LIMIT` (guest per-IP cap, with `Retry-After`), `502 UPSTREAM`
(chain exhausted, attempts attached). When the chain dies on a Horde
`TimeoutIP` the 502 also carries a `hint` in plain words: Horde put the
server's IP in timeout, so no keyless backend can answer from the
deployed site, and the CLI on the caller's own machine is the working
route.

### `GET /api/guest/chat`

Reachability probe, live from the Pages Functions runtime: which keyless
backends answer from this egress right now. Each backend's lightest
read-only endpoint is fetched with a 6s timeout, in parallel.

```json
{
  "ok": true,
  "service": "termux-code-guest",
  "rotation": { "every": 5, "note": "Backend switches every 5 user turns in a session; fresh sessions also start on different backends." },
  "backends": [
    { "provider": "horde", "label": "AI Horde (uncensored workers)", "reachable": true, "latencyMs": 812, "error": null },
    { "provider": "kilo", "label": "Kilo (live free list)", "reachable": true, "latencyMs": 431, "error": null }
  ],
  "limits": { "ratePerIp": "30 requests / 10 min (best-effort, per isolate)", "maxReplyChars": 8192 }
}
```

Run this on the deployed site, not from a laptop: Workers egress IPs are
treated differently by some backends (see "Egress" below).

## Rotation

The server keeps no session store — Pages Functions are stateless — so the
rotation is derived from what the client sends:

```
turns    = number of user-role messages in the history
rotation = floor((turns - 1) / 5)          # 0 for turns 1-5, 1 for 6-10, ...
offset   = hash(sessionId) mod chainLength  # fresh sessions spread out
start    = (offset + rotation) mod chainLength
```

The chain is then walked forward from `start`, wrapping around, until a
backend answers with real text. A blank generation or a refusal counts as
a failed attempt and the walk continues — the same rule the CLI's failover
chain uses. Chain membership (which Horde workers are online, which Kilo
free models exist) is cached for 60s per isolate so a turn does not pay
two catalogue fetches every time.

## Chain (keyless-only)

In order, Horde first:

1. **AI Horde** — live uncensored workers from the status feed (top 4 by
   size), or the static `any` entry when the feed will not answer or lists
   no uncensored workers. Anonymous key, no account.
2. **Kilo** — the live `:free` list filtered to uncensored-lineage models.
   Usually empty: Kilo's free tier currently lists no uncensored model, so
   this rung contributes nothing most days. The endpoint itself supports
   native function calling (verified live), but the guest route sends plain
   chat only — no tools are offered or executed for a guest.
3. **Hugging Face pool — REMOVED 2026-12-08.** It used to be last, but
   api-inference.huggingface.co answers 530 (error 1016) on every keyless
   call, so the leg only burned six attempts per turn and never answered.
   Re-add it only if the endpoint starts answering keyless generations
   again — verify live first, do not assume.

Deliberately NOT in the default chain: Venice (API needs a key or x402
payment — see the Venice section below) and LLM7's uncensored entry, which
needs an `LLM7_API_KEY`, so it is not keyless; every keyed/paid provider
is out for the same reason. Completions run with an **empty env**, so no
API key is ever sent even if one happens to be set in the deployment
environment.

The keyed Venice API is out of the default chain and stays off by default.
No `VENICE_API_KEY` is provided or asked for by the app. The
`GUEST_VENICE_ENABLED=1` + `VENICE_API_KEY` opt-in path exists in the code
for a deployer who supplies their own key; it is not part of the keyless
default and must not be offered as a setup step for guests. Do not ask the
owner for a key.

Hard boundary for the public `/api/guest/chat` chain: never automate
Venice's free guest chat (10 texts/day, no account) and never build
browser-session rotation, fresh profiles, or any other trick to reset or
dodge that cap or the API's 402 payment demand. The owner's separate `venice-guest` Worker follows the same rule
(audit 473, superseding the 2026-12-25 rotation order): on a guest cap
it disposes the capped browser and retries once in a fresh browser session.
This does not rotate IPs or reset Venice's shared egress-IP daily allowance.
If the retry is also capped, it parks the endpoint for 15 minutes and
reports capped. No model fallback. No proxies, IP
rotation, VPN or egress identity change is used. No API keys, no paid fallback, and the
refusal and censorship logic stays untouched.

## Abuse caps

- 30 requests per IP per 10 minutes (in-memory, per isolate — a client
  can exceed it across isolates, so this is a brake, not a hard quota).
- Message caps from `sanitizeMessages` (100 messages / 32k chars each /
  100k total), 512 KB body cap from `readJSON`.
- Guest replies clamped to 8,192 chars (CLI default is 4,096 tokens).
- No tools run server-side: this is chat, not the CLI. A guest cannot
  reach the filesystem, shell, or any connected app through this route.

## Venice — what it actually needs (verified live 2026-12-02)

**By default Venice's keyed API is out of this chain: no API keys are
provided or asked for, and the opt-in `GUEST_VENICE_ENABLED=1` +
`VENICE_API_KEY` path stays off unless a deployer supplies their own key.
It must not be presented as a required setup step or a way to turn on the
default guest route.**

Rocket's ask was Venice specifically, so this was researched and probed
first, before any Venice code was written. The answer is: **Venice is not
available keyless, so it is not in the default guest chain.** What is real:

- **venice.ai/chat (web app): guest use, no account.** The sign-up page
  offers "try Venice without an account" and links to venice.ai/chat. Free
  gives 10 text prompts and 15 image prompts a day. An account is needed
  for credits, saved settings, characters, and API keys. Pro is $18/month
  (unlimited text, 1,000 images/day).
- **Venice API: key or paid, never free.** Base URL
  `https://api.venice.ai/api/v1`, OpenAI-compatible. The docs say auth is
  "API key or x402 wallet". A key is created at venice.ai/settings/api and
  needs a Venice account (free to create, no card). Every call is
  pay-per-use at published rates — a free account can hold a key but gets
  no bundled API allowance and pays the same rates. Paid plans add a
  one-time $5 API credit.
- **Verified live from this VM:** `GET /api/v1/models` with no key returns
  the full catalogue (437 models), including the uncensored line:
  `venice-uncensored-1-2`, `venice-uncensored-role-play`,
  `deepseek-v4-1-flash-uncensored`, `glm-5-3-flash-uncensored`,
  `olafangensan-glm-4.7-flash-heretic`. `POST /api/v1/chat/completions`
  with no key returns **HTTP 402** with an x402 payment demand (USDC on
  Base or Solana) — no free keyless completions, and no way to fake one.
- **Rates:** `venice-uncensored-1-2` is $0.20 in / $0.90 out per 1M
  tokens (Venice pricing page, as read Oct 27, 2026).

**What the endpoint does about it.** Venice joins the guest chain, first,
only when the deployer opts in explicitly with **both**
`GUEST_VENICE_ENABLED=1` **and** a `VENICE_API_KEY` in the environment.
Either one alone does nothing — a stray key must never open guest
spending, and the flag without a key cannot complete anything. The key is
passed to the Venice attempt only; every other attempt runs with an empty
env. Enabling it means **anonymous guests spend Jay's funded Venice
balance**, so it is his call, off by default. The `GET` probe reports
Venice separately: whether the keyless models list answers, that
completions need a key or x402, the rates, and whether it is enabled.

The x402 response is a real keyless-ish path in theory — pay per request
from a crypto wallet, no account — but it needs a funded wallet per
request and is not a free tier, so it is not wired in. If Jay ever wants
guests on Venice, the honest options are: fund a Venice key and flip the
two env vars, or pay Pro ($18/month) for unlimited web chat and point
guests at venice.ai/chat itself.

## Egress (which hop fails from Pages Functions)

Measured live from Cloudflare Workers egress on 2026-12-02 with a
throwaway probe worker (`tc-r2-egress-probe`, since deleted) that fetched
each backend's lightest read-only endpoint — same egress class as Pages
Functions:

- **AI Horde: REACHABLE (200, 186ms).** The 403 `TimeoutIP` the
  Agents-city gateway hit from Workers egress did NOT reproduce on the
  status feed. Either Horde lifted the block or it only applies to
  generation calls / specific IPs. Caveat: this probe fetched the status
  feed (GET), not a generation (POST). A full guest turn from Workers
  egress is still unproven until the endpoint itself runs on the
  deployed site.
- **Kilo: reachable (200, 1009ms).** Models list answers, but its free
  list carries no uncensored model, so it cannot serve a guest turn
  under the uncensored-only rule.
- **Hugging Face: unreachable (HTTP 530, 45ms).** The inference endpoint
  errors from this egress; last-resort rung only, as documented.
- **Venice models list: reachable (200, 57ms).** Catalogue only;
  completions still need a key or x402 (HTTP 402 keyless, verified
  separately).

Net: the endpoint is in better shape than the pre-probe expectation —
the Horde status feed answers from Workers egress, so the chain's first
hop is plausibly live on the deployed site. The remaining proof is a real
POST guest turn from termux-code.pages.dev after merge/deploy (Rocket's
call), which exercises Horde generation from that egress. Until then the
endpoint answers 502 with attempts attached if a hop fails, and the GET
probe reports the live state.

### Live POST result, 2026-12-02 (reliability round)

A real `POST /api/guest/chat` on the deployed site was probed first-hand
Dec 2, 2026, and it **fails honestly with 502 "Guest chain exhausted"**:

- **AI Horde generation: 403 TimeoutIP from Pages Workers egress.**
  The status feed (GET) answers fine — the block is on generation
  (POST), or on the specific egress IPs Pages Functions uses. Every
  Horde model in the chain fails identically, because anonymous Horde
  requests from that egress share one blocked backlog. The GET probe
  showing Horde "reachable" therefore does NOT mean a guest turn works.
- **Hugging Face pool: HTTP 530** (error 1016) from the same egress —
  the last-resort rung is down too.
- **Kilo: list reachable (~500ms), but its free list carries no
  uncensored model**, so it contributes nothing under the uncensored-only
  rule. (The aligned free models Kilo does list are filtered out by
  `isUncensoredModel` on purpose — see the hard boundary below.)

**Conclusion: no keyless uncensored backend answers a generation from
Pages Workers egress right now, so the guest endpoint cannot serve a
turn today.** That is the honest state, and the endpoint says so itself
(502 with the attempts attached) instead of faking an answer. The
remaining keyless fixes do not exist:

- An aligned-model fallback (Pollinations GPT-OSS 20B, any-worker
  Horde fallbacks, Kilo's aligned free models) would answer — but those
  entries were removed from the model list on purpose on 2026-11-22
  ("REMOVED ON PURPOSE, do not re-add") and the uncensored-only rule
  is a standing decision. Re-adding them is not a fix, it is breaking
  the product's promise.
- A registered Horde API key would likely lift the TimeoutIP block, but
  Rocket confirmed Dec 1, 2026 "No api keys" — that closes the question
  for good, do not ask again.
- Venice completions need a key or x402 payment (402 keyless, verified
  above) — also closed by the same "no api keys" decision.

The endpoint stays as-is: live route, honest 502, GET probe reporting
the real state. Re-probe the POST after any of these change: Horde
lifts the Workers-egress block, the HF pool recovers, or Kilo's free
list gains an uncensored model. Until then, do not claim the guest
endpoint works.

### Dec 8, 2026 update (this change)

Re-probed first-hand Dec 8: the POST still fails the same way (Horde
403 TimeoutIP from Pages egress), and the HF leg still 530s on every
call. Two changes landed: the dead HF leg is out of the chain (it only
burned attempts), and a `TimeoutIP` exhaustion now returns a `hint`
naming the cause and the working route (the CLI from the caller's own
IP) instead of a bare chain-exhausted error. Re-checked the same day
that no other keyless uncensored backend exists to add: Pollinations'
list is down to one aligned model (GPT-6 Luna), OpenRouter's `:free`
routes carry no uncensored-lineage model, Kilo's `:free` list has no
uncensored model (its uncensored models need sign-in), LLM7 keyless
POSTs 401, and the HF router answers with a login page keyless. The
CLI chain itself works from a normal IP — a real Horde completion from
this VM answered in ~10s — so the block is the Pages egress IP, not the
chain.

## How to use it

```bash
# Health + reachability from the deployed runtime
curl https://termux-code.pages.dev/api/guest/chat

# One guest turn (no auth of any kind)
curl -X POST https://termux-code.pages.dev/api/guest/chat \
  -H 'Content-Type: application/json' \
  -d '{"messages":[{"role":"user","content":"Say hi in one line."}]}'

# Keep the session rotating: send back the `session` from the first reply
curl -X POST https://termux-code.pages.dev/api/guest/chat \
  -H 'Content-Type: application/json' \
  -d '{"session":"<id from the first reply>","messages":[...full history...]}'
```
