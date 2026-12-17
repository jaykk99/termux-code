# Venice guest chat as an endpoint

Venice's public agent at `venice.ai/chat/agent/IsRbU9G` serves DeepSeek V4.1
Flash Uncensored to guests with no account. There is no keyless server-side
route to it: Clerk's anonymous sign-up is Turnstile-gated, and the inference
leg over plain HTTP gets Cloudflare's bot page. A real browser is the only
thing that gets through, so this Worker mints the guest in Cloudflare
Browser Rendering and chats on the page.

## Use

```
GET  /   -> { ok, service: "venice-guest", model }
POST /   { "prompt": "..." } -> { ok, text, model } or { ok: false, error, capped }
```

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

- About **8 text prompts/day** on the Worker's egress IP. When spent the
  endpoint answers `{ ok: false, capped: true }` so the caller fails over.
  No identity rotation: one egress IP, one budget, a cap is a cap. The CLI
  parks the route until the next UTC day on a cap (state in
  `~/.termux-code/venice-guest.json`, timestamps only) and Horde carries on;
  `/doctor` and `/failover` show ready/capped/broken without probing.
- Browser launches are rate-limited (429 if too frequent); space calls at
  least a minute apart.
- One call takes roughly a minute (page boot + reply). Last-resort route,
  not a fast path.
