# Public guest endpoint — `POST /api/guest/chat`

The uncensored model with **no sign-in and no account**. Anyone can use it
as a guest from the public site (termux-code.pages.dev). It routes through
the free keyless backend chain — AI Horde (uncensored workers) first, then
Kilo's live free list, then the Hugging Face pool — and rotates to a new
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
(chain exhausted, attempts attached).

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
    { "provider": "kilo", "label": "Kilo (live free list)", "reachable": true, "latencyMs": 431, "error": null },
    { "provider": "hf", "label": "Hugging Face pool (last resort)", "reachable": false, "latencyMs": 6000, "error": "..." }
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
3. **Hugging Face pool** — the curated uncensored pool, last. Keyless calls
   to the inference endpoint return empty replies today, so this rung is a
   last resort that usually fails over to nothing.

Deliberately NOT in the default chain: Venice (API needs a key or x402
payment — see the Venice section below; opt-in only via
`GUEST_VENICE_ENABLED=1` + `VENICE_API_KEY`, guests then spend Jay's
funded balance) and LLM7's uncensored entry, which needs an
`LLM7_API_KEY`, so it is not keyless; every keyed/paid provider is out
for the same reason. Completions run with an **empty env**, so no API key
is ever sent even if one happens to be set in the deployment environment
— except to the Venice attempt, and only when Venice was opted in.

## Abuse caps

- 30 requests per IP per 10 minutes (in-memory, per isolate — a client
  can exceed it across isolates, so this is a brake, not a hard quota).
- Message caps from `sanitizeMessages` (100 messages / 32k chars each /
  100k total), 512 KB body cap from `readJSON`.
- Guest replies clamped to 8,192 chars (CLI default is 4,096 tokens).
- No tools run server-side: this is chat, not the CLI. A guest cannot
  reach the filesystem, shell, or any connected app through this route.

## Venice — what it actually needs (verified live 2026-12-02)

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

Expected from the deployed runtime, to confirm via `GET /api/guest/chat`
on the live site (not yet measured for this endpoint — the Agents-city
gateway hit the same block from the same Workers egress, which is the
basis for the Horde line below):

- **AI Horde from Workers egress: 403 `TimeoutIP` (expected).** Horde
  rejects the shared Cloudflare Workers egress IPs, so the first hop —
  the uncensored one the whole chain is built around — cannot be reached
  directly from Pages Functions. From a laptop/VM the same feed answers
  fine, so the block is egress-specific, not Horde being down. Confirm
  on the deployed site; if it answers there, this line is wrong and the
  endpoint works as built.
- **Kilo from Workers egress: reachable** (models list answers), but its
  free list carries no uncensored model, so it cannot serve a guest turn
  under the uncensored-only rule.
- **Hugging Face from Workers egress: reachable**, but keyless text
  generation returns empty replies, so it cannot serve a guest turn either.

Net: **the guest endpoint as deployed on Pages Functions cannot currently
complete a guest turn** — every keyless hop is either egress-blocked or
empty. The route is still correct and fully tested (unit tests with stubbed
backends pass; the code path is verified locally), but until a reachable
uncensored backend exists it answers 502 with the attempts attached.

Closest working version, in order of preference:

1. **A reachable uncensored backend.** Any one of these unblocks it with
   no code change (the chain picks it up live): a Horde proxy that is not
   on Workers egress (e.g. route Horde through the existing Bro gateway,
   which runs off Workers and already reaches Horde), a Kilo free model
   with an uncensored marker, or an HF inference endpoint that answers
   keyless. The Bro-gateway route is the most direct: the guest route
   would point its Horde leg at `BRO_BASE_URL` the way the CLI does.
   That needs a deployment decision (the Bro gateway URL is an env var,
   not a code change) — it is not wired here because the guest endpoint
   must stay keyless and must not depend on a URL only Jay's phone knows.
2. **A keyed free tier, if Jay adds one.** A free `LLM7_API_KEY` (or any
   keyed uncensored provider) would add a working rung — but the key
   would then be spendable by anonymous guests, so that needs his call,
   not a silent default.
3. **As-is.** The endpoint stays live, honest about its state via `GET`,
   and starts answering the moment a backend becomes reachable — no
   redeploy needed.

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
