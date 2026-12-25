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
GET  /   -> { ok, service: "venice-guest", model, default, models: [{ id, label, default? }],
             capStrategy: "fresh-browser-session", pinnedCapRetries }
POST /   { "prompt": "...", "model": "optional id/label/alias", "fresh"?: true, "pinned"?: true }
         -> { ok, text, model, switches? } or { ok: false, error, capped, switches? }
```

Omitting `model` (or sending an empty value) uses
`deepseek-v4-1-flash-uncensored`, so existing callers keep working. An
unsupported model returns 400 with the supported ids.

`pinned: true` asks for that one model only. On a cap notice the Worker closes
the browser, opens a fresh session, and retries the same model up to
`pinnedCapRetries` times (default 2 retries = 3 fresh sessions), then reports
`capped`. The default (no `pinned`) still rotates through the three models.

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

- About **8-15 text prompts per browser session** (observed live 2026-12-25).
  When a session caps, the Worker closes that browser/page (fresh session),
  rotates to the next listed model, and serves the same prompt without a
  capped stop or a wait until UTC midnight. After `capSwitches` (2) switches
  in one request it returns `{ ok: false, capped: true }` with the switch list
  and leaves no warm browser; the next request starts fresh. `POST { fresh:
  true }` forces a new browser. With `pinned: true` a cap closes the browser
  and retries the same model on a fresh session up to `pinnedCapRetries` (2)
  times, then reports capped; it never switches to another model. The CLI
  sends `pinned: true` when the user picked a guest model, keeps asking for
  that model, shows one short retry line per fresh retry, and never rotates a
  pinned pick to GLM/Venice Uncensored. The warm browser is still reused for
  the fast path while a session works. `/doctor` and `/failover` show
  ready/capped/broken without probing.
- Browser launches are rate-limited (429 if too frequent); space calls at
  least a minute apart.
- One call takes roughly a minute (page boot + reply). Last-resort route,
  not a fast path.
