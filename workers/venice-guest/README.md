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
             capStrategy: "park-on-cap", capParkMs, parked, retryAfterMs }
POST /   { "prompt": "...", "model": "optional id/label/alias", "pinned"?: true, "stream"?: true }
         -> { ok, text, model, ttftMs, elapsedMs }
            or { ok: false, error, capped, cappedUntil?, parked? }
            or, with stream:true, SSE `data:` frames: { delta }... then
            { ok, done, text, model, ttftMs, elapsedMs } or an error frame
```

Omitting `model` (or sending an empty value) uses
`deepseek-v4-1-flash-uncensored`, so existing callers keep working. An
unsupported model returns 400 with the supported ids.

## Automatic model rotation

Normal (unpinned) POSTs automatically use eight successful replies on
DeepSeek, then eight successful replies on GLM, then cycle back to DeepSeek.
Failed, capped, and prewarm calls do not consume a batch. The response and
health GET expose the active model, batch progress, per-model successful
reply totals, and switch count. Send `"pinned": true` to request exactly the
supplied model and bypass the automatic rotation counter.

The rotation counter is currently in Worker-isolate memory. It resets when
Cloudflare starts a fresh isolate or redeploys the Worker; it is not a durable
daily quota ledger. Also, model rotation does **not** manufacture provider
credits: the Worker still parks on a Venice daily guest cap because current
live evidence indicates that cap is shared by the Worker egress IP. The
eight-plus-eight behavior is available only if Venice accepts the second
model's requests under its actual quota rules. If Venice returns the shared
daily-cap message after the DeepSeek batch, GLM will not be able to bypass it.

POSTs are serialized: one shared browser/page and one shared guest
budget, so a second call queues instead of navigating the page out
from under a live reply (the venice-two hedge bug, 2026-12-29).
The park is rechecked inside the queue: if the first of two queued
calls hits the cap, the sibling answers capped/parked without
launching a browser or counting as a call. GET and health report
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
  caps, the Worker disposes the warm browser, parks the endpoint 15 min
  (`capParkMs`), and returns `{ ok: false, capped: true, parked: true }`;
  requests inside the park answer capped without launching a browser.
  No rotation to a fresh session or another model, pinned or not. The CLI
  parks the whole guest provider the same span and shows one plain park
  line. The warm browser is reused for the fast path while it works.
  `/doctor` and `/failover` show ready/capped/broken without probing.
  Worker changes go live only on `wrangler deploy` (owner tap).
- Browser launches are rate-limited (429 if too frequent); space calls at
  least a minute apart.
- One call takes roughly a minute (page boot + reply). Last-resort route,
  not a fast path.
