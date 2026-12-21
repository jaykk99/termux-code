# Venice guest chat as an endpoint

Venice's public guest chat as a server-side endpoint. A real browser is the
only thing that gets through: there is no keyless server-side route (Clerk's
anonymous sign-up is Turnstile-gated, and the inference leg over plain HTTP
gets Cloudflare's bot page), so this Worker mints the guest in Cloudflare
Browser Rendering and chats on the page.

## Models (verified live on Venice's guest page, 2026-12-21)

These are the uncensored models a guest can actually pick and get a reply
from. Each answered `PONG` live in a real browser:

| id | label | page flow |
| --- | --- | --- |
| `deepseek-v4-1-flash-uncensored` (default) | DeepSeek V4.1 Flash Uncensored | agent page `venice.ai/chat/agent/IsRbU9G` |
| `olafangensan-glm-4.7-flash-heretic` | GLM 4.7 Flash Heretic | classic page `venice.ai/chat/classic` model picker |
| `venice-uncensored-1-2` | Venice Uncensored 1.2 | classic page `venice.ai/chat/classic` model picker |

The other uncensored/heretic models on the classic page are not listed:
they ask for login ("Please Login or Create an account in order to access
this text model") or require Pro. All models here share one guest budget on
the Worker egress IP.

## Use

```
GET  /   -> { ok, service: "venice-guest", model, default, models: [{ id, label, default? }] }
POST /   { "prompt": "...", "model": "optional id/label/alias" }
         -> { ok, text, model } or { ok: false, error, capped }
```

Omitting `model` (or sending an empty value) uses
`deepseek-v4-1-flash-uncensored`, so existing callers keep working. An
unsupported model returns 400 with the supported ids.

## Deploy

```
cd workers/venice-guest
npm install
npx wrangler deploy
```

Needs the Cloudflare account that owns the `venice-guest` Worker (same account
as termux-code Pages). The CLI has the deployed Worker URL baked in as the
default; `VENICE_GUEST_ENDPOINT` overrides it. Worker changes only go live
on `wrangler deploy` — merging the repo does not deploy this Worker.

Optional access gate: `npx wrangler secret put VENICE_GUEST_ACCESS_CODE`, then the
caller must send `Authorization: Bearer <code>`. The CLI sends
`VENICE_GUEST_ACCESS_CODE` when it is set. With no secret the endpoint is open.

## Limits (verified live 2026-12-09)

- About **8 text prompts/day** on the Worker's egress IP, shared by all
  models. When spent the endpoint answers `{ ok: false, capped: true }` so
  the caller fails over. No identity rotation: one egress IP, one budget, a
  cap is a cap. The CLI parks the route until the next UTC day on a cap
  (state in `~/.termux-code/venice-guest.json`, timestamps only) and other
  routes carry on; `/doctor` and `/failover` show ready/capped/broken
  without probing.
- Browser launches are rate-limited (429 if too frequent); space calls at
  least a minute apart.
- One call takes roughly a minute (page boot + reply). Last-resort route,
  not a fast path.
