# Venice guest chat as an endpoint

Venice's public guest chat as a server-side endpoint. A real browser is the
only thing that gets through: there is no keyless server-side route (Clerk's
anonymous sign-up is Turnstile-gated, and the inference leg over plain HTTP
gets Cloudflare's bot page), so this Worker mints the guest in Cloudflare
Browser Rendering and chats on the page.

## Models (verified live on Venice's guest page, 2026-12-21)

These are the two uncensored models the current Worker supports. Each answered
`PONG` live in a real browser:

| id | label | page flow |
| --- | --- | --- |
| `deepseek-v4-1-flash-uncensored` (default) | DeepSeek V4.1 Flash Uncensored | agent page `venice.ai/chat/agent/IsRbU9G` |
| `olafangensan-glm-4.7-flash-heretic` | GLM 4.7 Flash Heretic | classic page `venice.ai/chat/classic` model picker |

Other uncensored/heretic models on the classic page are not listed unless
they are verified as guest-accessible. Both models share one daily guest
budget on the Worker egress IP.

## Use

```
GET  /   -> { ok, service: "venice-guest", model, default, models: [{ id, label, default? }],
             capStrategy: "rotate-on-cap", rotations, capParkMs, parked, retryAfterMs }
POST /   { "prompt": "...", "model": "optional id/label/alias", "pinned"?: true, "stream"?: true }
         -> { ok, text, model, ttftMs, elapsedMs }
            or { ok: false, error, capped, cappedUntil?, parked? }
            or, with stream:true, SSE `data:` frames: { delta }... then
            { ok, done, text, model, ttftMs, elapsedMs } or an error frame
```

Omitting `model` (or sending an empty value) uses
`deepseek-v4-1-flash-uncensored`, so existing callers keep working. An
unsupported model returns 400 with the supported ids.

POSTs are serialized: one shared browser/page and one shared guest
budget, so a second call queues instead of navigating the page out
from under a live reply (the venice-two hedge bug, 2026-12-29).
The Worker disposes the capped browser, tries exactly one fresh browser session, and then parks for 15 minutes if the same guest cap persists. The park is rechecked inside the serialized queue, so queued siblings do not launch more browsers after a confirmed cap. GET and health report
`queueDepth` plus a `reliability` block (serialized queue, in-queue
park recheck, observer streaming, warm reuse, verified submit and
model select, empty-reply-is-error, 20s launch pacing).
Pre-submit failures (browser launch, page boot, model select,
prompt never submitted) retry once; after a submit there is never
a retry, that would spend a second guest credit. An empty scrape
at the reply deadline is `502 { ok:false, error:"no reply..." }`,
never `ok:true` with empty text.

`pinned: true` asks for that one model only. One truth (audit 473): on a cap
notice the Worker parks the endpoint for `capParkMs` (15 min) and reports
`capped` — no session/model rotation, no fresh-session retry, pinned or not.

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

- About **8 replies/day** guest budget on the Worker egress IP. When it
  caps, the Worker disposes the warm browser and retries once in a fresh
  browser session. This does not rotate the Worker egress IP or reset the
  shared Venice daily allowance. If the retry is also capped, the Worker
  parks for 15 min (`capParkMs`) and subsequent requests launch no browser.
  The CLI parks the whole guest provider after the final cap and shows one
  plain park line. The warm browser is reused for the fast path while it works.
  `/doctor` and `/failover` show ready/capped/broken without probing.
  Worker changes go live only on `wrangler deploy` (owner tap).
- Browser launches are rate-limited (429 if too frequent); space calls at
  least a minute apart.
- One call takes roughly a minute (page boot + reply). Last-resort route,
  not a fast path.
