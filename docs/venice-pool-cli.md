# Termux-code (Venice guest pool CLI)

A fast, zero-dependency Node.js coding agent for **Android Termux** (works on desktop Node 18+).
Inference runs **only through the Venice guest pool** — no API keys, no sign-in, no other model providers.

## How the Venice guest pool works

Venice guest usage is tied to a browser identity, not a key. Termux-code fronts the guest endpoint with a pool of up to **12 Cloudflare Worker slots** behind one endpoint, and rotates automatically when a slot runs out.

```bash
# Termux — one endpoint, many worker slots, no keys:
export VENICE_WORKER_URLS="https://w1.workers.dev,https://w2.workers.dev,https://w3.workers.dev,https://w4.workers.dev,https://w5.workers.dev"
```

- Each slot is a Worker (`cloudflare/venice-relay.js`) holding **its own** guest identity (`GUEST_COOKIE` from a separate private browser session, or `GUEST_TOKEN`), so slots never share one guest quota.
- When a slot answers `401`/`402`/`403`/`429` (guest used up), Termux-code **parks it for 6 hours** (`TERMUX_CODE_QUOTA_COOLDOWN_MS`) and rotates to the next available slot — no manual switching.
- Transient `5xx`/timeouts/network errors get **one quick retry** on the same slot, then an **exponential backoff circuit breaker** (25s → 400s, capped at 10 min, `TERMUX_CODE_QUOTA_COOLDOWN_MS` unrelated).
- Cooldowns, failure counts, and measured latency are **persisted** in `.termux-code/provider-state.json`, so a used-up slot stays parked across restarts.
- Slots are tried fastest-first by measured latency; `VENICE_MODEL` overrides the model id (default `deepseek-v4-1-flash-uncensored`).

> Honest limits: guest quotas are finite and guests expire on their own — a pool makes usage stretch further and fail over cleanly, but nothing here is truly unlimited. Re-copy a worker's guest cookie when `/pool` shows it used up, and respect Venice's terms.

## Quick start (Termux)

```bash
bash install.sh
node bin/termux-code.js --doctor
node bin/termux-code.js
```

Run directly with Node 18+:

```bash
node bin/termux-code.js
node bin/termux-code.js --model deepseek-v4-1-flash-uncensored -p "Explain this repo"
node --test tests/smoke.test.js
```

## Deploy a worker slot (Cloudflare)

1. Cloudflare dashboard → Workers & Pages → Create → Worker → paste `cloudflare/venice-relay.js` → Deploy.
2. Worker **Settings → Variables**:
   - `ALLOWED_PATHS=/chat/completions` (required)
   - `GUEST_COOKIE` (from a *separate* private browser session per worker), or `GUEST_TOKEN`
   - `RELAY_ACCESS_CODE` (optional shared secret; client sends it as `VENICE_WORKER_N_TOKEN`)
3. Repeat for each worker (up to 12 slots), then list their URLs in `VENICE_WORKER_URLS`.

## Slash commands

| Command | What it does |
| --- | --- |
| `/models` | Show Venice guest slots, availability, and rotation state |
| `/model <id>` | Switch active model (default `deepseek-v4-1-flash-uncensored`) |
| `/pool` | Show each worker slot: available or used up (rotates back in N min) |
| `/usage` | Probe every slot with a 1-token request; parks exhausted slots automatically and prints available count |
| `/stats` | Per-slot latency (EWMA), failure counts, cooldowns |
| `/map` | Show the compact workspace map given to the model |
| `/git [status|diff|staged|log|branches]` | Local git helpers (no key needed) |
| `/composio`, `/prs <owner/repo> [merge <#>: ]` | Optional Composio GitHub PR tools (needs `COMPOSIO_API_KEY`) |
| `/resume`, `/fork [title]`, `/cost`, `/clear` | Sessions and usage ledger |
| `/tools [filter]`, `/doctor`, `/help`, `/exit` | Tools, diagnostics, help, quit |

## Environment variables

```bash
export VENICE_WORKER_URLS="https://w1.workers.dev,https://w2.workers.dev,..."  # up to 12 slots
export VENICE_BASE_URL="https://api.venice.ai/api/v1"  # only used if VENICE_WORKER_URLS is unset
export VENICE_MODEL="deepseek-v4-1-flash-uncensored"
export VENICE_WORKER_1_TOKEN="..."                     # optional per-slot relay secret
export TERMUX_CODE_QUOTA_COOLDOWN_MS=21600000          # used-up slot park time (default 6h)
export TERMUX_CODE_MAX_STEPS=12                        # per-turn tool-call budget
export TERMUX_CODE_STATUS_FILE="..."                   # provider-state.json override
export COMPOSIO_API_KEY="..."                          # optional, GitHub PR tools only
```

## What else is built in

- **Cached workspace map** (paths, line counts, symbols) in the system prompt; refreshes on edits.
- **Parallel read-only tools** (`read_file`, `list_files`, `search_text`, `git_*`); mutating tools run sequentially.
- **Self-healing edits**: trailing-whitespace/CRLF-tolerant matching + immediate `node --check` on JS edits.
- **Model-agnostic tool calls**: native `tool_calls` or fenced/bare JSON in many shapes; plain-chat retry if a gateway rejects `tools`.
- **Tool-pair-safe context trimming**, steering loop-guard, and a verification reminder when edits aren't followed by a shell/test run.
