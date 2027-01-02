# Venice guest endpoint

Venice's public guest chat exposed as a termux-code provider endpoint. The
existing shared core handles model selection, serialized requests, SSE,
verified prompt submission, and parking on Venice's guest daily cap.

## Models

| id | label | flow |
| --- | --- | --- |
| `deepseek-v4-1-flash-uncensored` (default) | DeepSeek V4.1 Flash Uncensored | classic |
| `olafangensan-glm-4.7-flash-heretic` | GLM 4.7 Flash Heretic | classic |

Only guest-accessible models verified by the project are exposed. Both models
share the same Venice guest allowance. The endpoint does not rotate identities
or attempt to bypass provider quotas.

## Runtime modes

- **Cloudflare Browser Rendering (default):** used when
  `VENICE_RUNNER_URL` is not configured.
- **Self-hosted Chromium runner:** when `VENICE_RUNNER_URL` is configured,
  the Worker proxies requests to a Node process on your own Linux machine.
  This avoids Cloudflare Browser Rendering acquisition limits. Venice's own
  guest allowance and anti-abuse limits still apply.

## Self-hosted Linux runner

Requirements: Node.js 20+, Chromium/Chrome, and a Linux machine that can stay
online. From this directory:

```bash
npm install
export VENICE_RUNNER_TOKEN="$(openssl rand -hex 32)"
export CHROME_EXECUTABLE_PATH="$(command -v chromium || command -v chromium-browser || command -v google-chrome)"
npm run runner
```

The runner binds to `127.0.0.1:8788`. Publish it through a Cloudflare Tunnel
(or another HTTPS reverse proxy) targeting `http://127.0.0.1:8788`; do not
expose the local port directly to the public internet.

Configure the Worker with the exact same secret and the HTTPS tunnel URL:

```bash
npx wrangler secret put VENICE_RUNNER_TOKEN
```

Set `VENICE_RUNNER_URL` as a Worker variable in `wrangler.toml` or the
Cloudflare dashboard, for example:

```toml
[vars]
VENICE_RUNNER_URL = "https://your-runner-host.example"
```

Then deploy:

```bash
npx wrangler deploy
```

The runner requires a bearer token of at least 32 characters and rejects
unauthenticated requests. Keep the token private. If the configured runner is
offline, the Worker returns a clear 502; it does not silently fall back to the
Cloudflare browser quota. Remove `VENICE_RUNNER_URL` to return to the default
Cloudflare Browser Rendering mode.

## API

```
GET  /  -> service health, model list, queue state
POST /  { "prompt": "...", "model": "optional id/label/alias", "pinned"?: true, "stream"?: true }
     -> JSON reply or Server-Sent Events when stream=true
```

Omitting `model` selects `deepseek-v4-1-flash-uncensored`. Unsupported model
IDs return 400. Requests are serialized against one shared browser/page.
Pre-submit failures may retry once; a submitted prompt is never retried
automatically. An empty scrape is an error, not a successful empty reply.
When Venice reports its shared daily guest cap, the endpoint parks instead of
trying session or IP rotation.

## Cloudflare deployment

```bash
npm install
npx wrangler deploy
```

Merging this repository does not deploy the Worker; deploy it explicitly.
