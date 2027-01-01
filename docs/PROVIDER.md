# Provider pool: how it works, how to edit it

One chain of free, keyless, uncensored routes. A task step walks the chain
until a route answers with usable content. J should see narration and an
answer, or an honest waiting state — never a raw error dump or a dead stop
while a route might recover.

## Routes, in order

No-signup hosted routes added 2026-12-27 and 2026-12-28 (no keys, no signup;
local UTC-day caps in `lib/no-signup-routes.mjs`, state in
`~/.termux-code/no-signup-caps.json`). Limits below are reported by each
provider; the client does not invent quotas.
- **AbliteratedAI public trial** (high priority uncensored DeepSeek/GLM):
  `https://api.abliteratedai.io/v1`, fixed public public-trial bearer
  `sk-public-abliterated-trial` (not a user secret, never asked from the user),
  models `deepseek-v4.1-flash-abliterated` (also answers as
  `deepseek-v4.1-flash-uncensored`) + `glm-5.3-flash-abliterated`; ~20
  requests/day/IP, ~$1/day shared pool. The website and public trial key share
  three short requests per IP/day; long inputs or unusual traffic can require
  Playground verification sooner, and the daily 20-request limit applies after
  verification in the Playground (subject to shared credit). This client never
  automates or bypasses that verification: a `trial_verification_required`
  reply says plainly that verification is required and rests the route until
  00:00 UTC, then fails over. A clear daily-cap/credit answer says plainly that
  the free uncensored pool is out for now and returns at 00:00 UTC; a plain
  transient 429 or quota reply gets a short cooldown (Retry-After respected)
  and fails over. Never evade its limit.
- **Inferway guest** (keyless front fallback): `https://api.inferway.ai/v1`,
  models `qwen/qwen4-35b-a3b-uncensored` + `inferway/qwen3.8-27b-uncensored`,
  text tool protocol only; 429 parks, never rotates.
- **FLM** (keyless, model `auto` only): `https://flm.stonech.at/v1`, no auth
  (`Authorization: Bearer flm_anonymous` is accepted by the host for SDKs).
  Provider-reported limits: 60 requests/min, 20,000 requests and 10M tokens
  per day per IP, resets 00:00 UTC; max input 65,536; max output 8,192.
  `max_tokens` is always set up to 8,192 (omitted replies cap at 2,048) and
  temperature is nonzero to avoid the host's identical-reply cache. The host
  chooses the served model and answered as NVIDIA Nemotron; the route is
  labelled `flm/auto`, never DeepSeek or GLM.
- **APIsFreeLLM** (keyless uncensored fallback): two separate services and
  allowances. `api.apiaifree.com` (`apiaifree/free-ai`) is the main route:
  provider-reported 10,000 requests + 10M tokens per UTC day per IP, 2
  parallel, 32k ctx, 16k output, resets 00:00 UTC. `api.apisfreellm.com`
  (`apisfreellm/free-ai`) names itself Semalt FreeAI and is a separate
  provider/allowance: provider-reported 10,000 requests or 10M tokens/day,
  32k context.
- **Kilo Gateway free ids** (keyless): `https://ai-gateway.kilo.ai/api/v1`,
  no auth for free ids; provider-reported 200 requests/hour per IP shared
  across free models. Registered free ids only: `kilo-auto/free`,
  `nvidia/nemotron-3.5-lightning:free`,
  `nvidia/nemotron-3-ultra-550b-a55b:free`, `particle-ai/particle-1:free`,
  `recursive/flint-v1.1:free`. Paid DeepSeek/GLM ids (they return
  `401 PAID_MODEL_AUTH_REQUIRED` keyless) are never registered or called.
- **BlockRun free ids** (keyless): `https://blockrun.ai/api/v1`, no auth;
  provider-reported about 10 requests/min and 100 requests/hour per IP.
  Registered free ids only: `nvidia/nemotron-3-super-120b`,
  `nvidia/nemotron-3.5-lightning`, `nvidia/nemotron-3-ultra-550b`,
  `poolside/laguna-xs-2.1`, `stepfun/step-5-preview`,
  `thinkingmachines/inkling-2-small`, `nvidia/minimax-m3.1-flash`. Paid
  DeepSeek/GLM ids are never registered or called. Replies may put the
  answer in `reasoning` or `reasoning_content` with empty `content`; both
  fields count as a real reply.
- **AI Horde** (keyless uncensored fallback): GLM Steam
  (`GLM-Steam-320B-A18B-v2-3.14bpw-h6-sc-exl3`) is kept as a low-priority
  GLM rung with its real long queue; the short queue budget skips it rather
  than stalling a step.
- **GrexLabs** (fallback only, standard GLM/DeepSeek builds, not uncensored
  builds): `https://www.grexlabs.in/api/v1`, models `zhipu/glm-5.3:free`,
  `deepseek/deepseek-v4:free`, `auto:free`; 100 requests/UTC day per IP,
  60/min. A Cloudflare challenge page is a clear route failure (no crash).
  When a route is capped or down the walk moves on; an all-out line names
  every route tried and why.
- **OVH AI Endpoints** (last fallback, standard models, not uncensored
  builds): base `https://oai.endpoints.kepler.ai.cloud.ovh.net/v1`, no auth
  header, models `DeepSeek-V4.1-Flash-1017`, `Qwen3.5-397B-A17B`, `Qwen3.5-9B`,
  `gpt-oss-120b`, `Meta-Llama-3_3-70B-Instruct`; 2 requests/minute per IP per
  model, no signup, no key, 2 MB payload. A 429 is normal: short cooldown and
  fail over, never a day rest. All no-signup routes use a short cooldown for
  plain HTTP 429/quota replies; only a clear daily cap or verification answer
  rests until 00:00 UTC.

The reliable DeepSeek/GLM routes (AbliteratedAI uncensored, GrexLabs GLM, OVH
DeepSeek) and free routes treat reasoning-only replies as real (both
`reasoning_content` and `reasoning`), retry one empty reply on the same route,
use a short connect wait and longer read wait, retry one 5xx or network drop
with short backoff, and parse tolerant text without cutting lists or code
blocks. `/model-info` and help show this same route order: uncensored
AbliteratedAI first, existing keyless fallbacks next, GrexLabs fallback, OVH
standard last, Venice Guest pin-only last resort.

Full no-signup chain order inside the keyless chat band: AbliteratedAI (when
the IP is verified) → Inferway guest → FLM → APIsFreeLLM (`apisfreellm.com`,
then `api.apiaifree.com`) → Kilo free ids → BlockRun free ids → AI Horde
uncensored (GLM Steam low priority, long queue) → GrexLabs standard fallback →
OVH AI Endpoints standard last.

1. Inferway guest (front rung): keyless, `qwen/qwen4-35b-a3b-uncensored`
   + `inferway/qwen3.8-27b-uncensored`, text tool protocol only, 429 parks
   (never rotate). Other Inferway uncensored listings are 401 key-gated.
2. AI Horde (main leg): anonymous, uncensored allowlist only (`lib/uncensored.mjs`).
   Live catalogue from `https://aihorde.net/api/v2/status/models?type=text`,
   refreshed with TTL; a flaky fetch never shrinks the chain. A preferred
   pin absent from the live catalogue demotes below present exact-pass
   rungs (pin kept, restores when present; /doctor warns on top-pin
   absence) instead of seating from a stale snapshot. Queue-aware
   (one ETA table, `lib/eta-policy.mjs`): the sequential walk skips only
   an extreme/stalled queue before submit (`queued` > 25,000 or
   `eta` > 1,800s), with a plain work-status line; the race preflight is
   stricter (`eta` > 120s is too long for a racer, same queued cap) and
   idle is `eta` <= 30s. Cold race ordering seeds the proven direct/no-eta
   front route (Inferway only) at ~3s and cold Horde generation at ~15s on top of
   queue eta, so the cold pair is Inferway lead + Horde hedge instead of
   Horde+Horde; a warm latency EMA replaces both seeds. The seed is floored
   by observed p50 latency samples persisted in route health (audit 461:
   live 27.1s vs idle Horde 15.4-16.5s must not re-seed at 3s next process;
   EMA alone flatters [3s, 27s] to ~10s). One fresh sample >15s provisionally demotes the Inferway backend
   (both alias ids) behind an eta-0 idle Horde rung only; two
   consecutive samples >15s demote it behind the first idle Horde
   rung (eta <=30s) in race AND sequential order (race unavailable
   still pays idle Horde first) until a fresh fast sample or 30-min
   expiry; no idle Horde, warm-fast, and exact pins keep the front. When Inferway leads
   an idle Horde hedge, the learned hedge window is clamped to 6-8s of
   no first token (learned windows can widen to 45s; no t0 duplicate). The 429 race-park
   check covers only the chosen racers, not every candidate. If every Horde
   route is parked or too long, the walk goes straight to direct/browser
   routes. Idle rungs first, early-abandon queues nobody picks up, resume
   polling a submitted job instead of resubmitting. A generating job gets its
   deadline extended once; poll socket hang-ups retry the same job.
3. Bro gateway (local, when configured): OpenAI-compatible `POST /v1/chat/completions`.
3b. Cloudflare Workers AI (Jay's own accounts): OpenAI-compatible
   `POST /v1/chat/completions` under
   `https://api.cloudflare.com/client/v4/accounts/{account_id}/ai/v1/`, two
   models — GLM 4.7 Flash (`@cf/zai-org/glm-4.7-flash`, uncensored probe
   2026-12-28, Workers Free neurons) and stock DeepSeek V4.1 Flash 1017
   (`@cf/deepseek-ai/deepseek-v4.1-flash-1017`, `stock: true`, Workers Paid
   only). Keys live in `CLOUDFLARE_API_TOKENS` / `CLOUDFLARE_ACCOUNT_IDS`
   (one id may cover every token, `accountId:token` entries allowed).
   `lib/cloudflare-keys.mjs` owns the switch: the route spends one key per
   `CLOUDFLARE_KEY_SWITCH_EVERY` prompts (default 8), then steps to the next
   account, and a 401/403/402/429 steps on at once instead of burning the
   rest of that key's allowance. One credential per attempt: the token and
   the account id in the URL are the same key, and the internal retries
   (text mode, stream, compaction) reuse it, so a retry never spends a
   second prompt. The counter is `~/.termux-code/cloudflare-rotation.json`
   (counters only, never a token, mode 0600, atomic tmp+rename). It counts
   Cloudflare REQUESTS, not user prompts — a re-dispatch to this route spends
   another. With every key spent the route fails and the chain walks on; no
   key is invented and no account is created. `/keys` shows the live key
   index and prompts left before the switch.
4. venice-guest (last resort only): Cloudflare Worker, two guest-usable
   uncensored models (DeepSeek V4.1 Flash Uncensored default, GLM 4.7 Flash
   Heretic), ~8 replies/day guest budget, ~1 min
   per reply, text tool protocol only (`tools: false`). Never first, never
   burned by tests or doctor probes. Normal unpinned replies rotate DeepSeek/GLM
   every 8 successful replies; failures and prewarm do not advance the batch.
   On a shared daily cap the Worker parks until Venice's UTC-day reset; a fresh
   browser/session does not change the Worker's egress IP or create more guest
   allowance. The client parks the route locally and fails over to another
   authorized provider. No identity, session, or IP rotation is used to evade
   the provider's daily cap.
   No proxies or visitor-identity changes are used. Audit 475: guest
   identity is provider OR auth (gateway alias rows count), one guest
   call per turn across gateway + direct walks and re-walks (shared
   `guestAttempted` mark), and a gateway timeout/rate-limit parks the
   guest route too — only a failure proving Venice was never reached
   (gateway BAD_MODEL/NO_KEY/host) leaves the direct walk its one call.
   Audit 476: the guest mark is turn-scoped in the bin (one object
   shared by every step and subagent of the user turn; success does
   not park, the mark is the guard), and guest identity is
   trim/case-normalized provider-or-auth in every selector
   (routing, flagship/workhorse, provider swarm, module swarm,
   long-form, catalogue refresh, planning panel) — an auth-alias
   row never seats first or internal.

Task routing (`lib/task-routing.mjs`) orders within the pool: heavy tasks
strongest first, fast tasks smallest first, manual `--model` pin wins.
Warm-rung stickiness: the route that just answered goes first next step
(same path only; weak rungs do not stick over stronger ones on heavy tasks).

## Error taxonomy: every class is handled inside the pool
| Class | Handling |
|---|---|
| Queue timeout / unpicked | Early abandon by eta/position, resume job later, next rung |
| Socket hang-up / network flap | Poll retry same job; family skip only on proven dead route |
| IP block (TimeoutIP) | Park that path only (`gateway:horde` vs `direct:horde`), 15 min cap |
| Quota / 429 | Park route, honour retry-after, cap 5 min (venice 15 min) |
| BAD_MODEL | Session-skip that route on that path, refund attempt slot |
| NoEligibleWorker / KudosUpfront | Park rung 3 min; KudosUpfront shrinks max_length and resubmits once |
| Refusal / empty / placeholder | Failed attempt, chain walks on, never shown as final |
| Truncated / malformed tool call | Repair ladder, then next model |
| 5xx / transient | Retry with backoff, then next rung |
| All routes down | Outage cycles: checkpoint, wait for soonest reopening, re-walk (30 min budget) |

Health: `FailureTracker` in `lib/failover.mjs` — per-route failures,
cooldown 10 min after 3 trips, parks with expiry, last-success memory.
Quota/429 parks and cooldown trips persist beside route-health
(`~/.termux-code/provider-parks.json`, provider -> expiry only, no
secrets; atomic tmp+rename under a lockfile, latest expiry wins,
corrupt file = cold start) and load on start plus refresh before
race selection, so a restart or parallel process honours the wait
instead of re-burning the front rung on the same 429. Persisting a
park is anti-burn, never rotation/cap evasion; expired parks prune
and the route resumes. The two Inferway ids are one backend
(`backendKeyOf` in `lib/models.mjs`): a provider park covers both,
depth counts distinct backends, and a race hedge is a distinct
backend, never the alias. Exact-tool verdicts persist the same way
(audit 466): invalid tool calls in a production turn record an
exact fail in route health (6h expiry, atomic lockfile write-through,
route names + timestamps only), seating the rung below exact-pass
siblings in the walk and race preflight across restart/parallel
processes (refresh before selection); a reply carrying a valid tool
call records an exact pass and restores it, expiry also restores,
and an exact pin still wins. Idle score carries a params term
(<12B: one pin place per B below 12) so a weak idle rung no longer
seats ahead of idle 24-26B exact-pass depth on pin+eta alone;
static demotions (`HORDE_DEMOTED_ORDER`) and exact-pass pins are
unchanged. Audit 475: idle score also carries queued-per-worker
and persisted latency-p50 terms plus a hard congestion penalty
(eta>10 and queued>100 never seats ahead of an eta0 proven 26B
rung), and eta past the idle cap keeps worsening on a log tail
(eta31 is not eta900). A manual pin present in the catalogue
keeps the seat exact; an absent/returning demotion clears the
manual flag and surfaces the swap instead of locking the
substitute as a strict pin. Audit 476: a manual/strict Horde pin
dispatches with restriction exactly [pin] (pin always included
past the top-16 cut), never switches worker on
NoEligibleWorker/fault/unusable/queue-timeout, and a substitute
serve surfaces as a mismatch instead of returning as the pin;
health and exact-tool verdicts credit the served worker
(`hordeWorker`), never the requested pin, and a Horde reply with
no served proof strikes/demotes nobody. Warm-bucket (31-300s)
ordering scores like idle, congestion is queued-per-worker at
any eta, and duplicate catalogue rows merge worst
(eta/queued) in catalogue, picker and submit paths. Audit 477:
identity is normalized at catalogue, plan and dispatch entry
(padded/cased provider/auth or a provider/auth mismatch never
falls through to the OpenAI shape or ignores a strict pin;
a known provider's registry auth wins, guest/horde aliases are
preserved). Every reply shape carries `servedModel` (OpenAI
stream chunks included, Anthropic/Gemini/Cohere/HF/Venice/Horde
likewise); failover rejects a served mismatch only under a
strict pin, and a non-strict alias serve credits the requested
route, never a phantom served route. Duplicate rows merge
safest everywhere: guest/disabled if any row says so, auth/url
mismatch drops the route, params unknown-or-min,
performance/workers/jobs min (never summed), eta worst,
queued max.

## Add a model or provider
Model on an existing provider: one entry in the registry in
`lib/models.mjs` (id, label, provider). It must pass the uncensored
allowlist in `lib/uncensored.mjs` or it is filtered out of the chain.
New provider: add a `PROVIDERS` entry in `lib/models.mjs` (url, envKey if
keyed) and a call path in `lib/agent.mjs` `complete()` returning
`{ text, toolCalls, assistantMessage }`. OpenAI-compatible endpoints need
no custom shape work. Then add fault-injection tests (below).

## Test offline with mock routes
`completeWithFailover(models, messages, completeFn, tracker, opts)` takes
the completion function as an argument, so tests script failures with no
network. Pattern from `tests/failover.test.mjs`:

```js
const models = [
  { id: 'a', provider: 'horde', label: 'A uncensored' },
  { id: 'b', provider: 'horde', label: 'B uncensored' },
];
const { reply } = await completeWithFailover(models, [], async (m) => {
  if (m.id === 'a') throw new Error('socket hang up');
  return { text: 'ok', toolCalls: [], assistantMessage: { role: 'assistant', content: 'ok' } };
});
```

Labels need an uncensored marker or allowlist entry, or the plan filters
the fixture out. Run: `node --test tests/failover.test.mjs`.

## Doctor
`/doctor` probes the pool: Horde alive/dead with model+worker counts,
venice-guest deliberately unprobed to save its cap, exact fix lines.

## OpenUncensored (paid, opt-in)
Set `OPENUNCENSORED_API_KEY` to enable the paid OpenAI-compatible route.
The explicit `deepseek-v4.1-flash-1214-uncensored` and
`deepseek-v4.1-flash-1214-uncensored-thinking` IDs are registered at
$0.33 / million uncached input tokens and $1.32 / million output tokens.
Cached input pricing is provider-side and is not used for local estimates.
The route is opt-in: it does not silently replace free routes. On 402/429,
the existing failover policy parks the route and walks other configured
routes; it does not rotate identities, evade provider quotas, or top up
credits. Never commit the API key.

## Env overrides
`VENICE_GUEST_ENDPOINT` (Worker URL; dead-local `http://127.0.0.1:9` in
tests), `AIHORDE_API_KEY` (optional, raises Horde priority),
`TERMUX_CODE_OUTAGE_WAIT_MS` (0 disables outage waiting),
`TERMUX_CODE_STALL_MS` (no token/tool/queue progress before a route is
cancelled as stuck and the same step resumes on the next route; default
90s, venice-guest exempt), `TERMUX_CODE_STEP_CEILING_MS` (hard cap for
one model step even while output trickles; default 360s),
`TERMUX_MAX_TOKENS` (reply ceiling).
