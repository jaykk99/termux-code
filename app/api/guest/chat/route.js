import { complete } from '../../../../lib/agent.mjs';
import { PROVIDERS } from '../../../../lib/models.mjs';
import { readJSON, bad, logRequest } from '../../../../lib/http.mjs';
import {
  guestChain,
  guestChat,
  createGuestRateLimiter,
  cleanSessionId,
  newSessionId,
  veniceGuestEnabled,
  GUEST_VENICE_MODEL_ID,
  GUEST_MAX_REPLY_CHARS,
} from '../../../../lib/guest.mjs';
import { sanitizeMessages } from '../../chat/route.js';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

/**
 * Public guest chat — the uncensored model with no sign-in and no account.
 *
 *   POST /api/guest/chat  { messages, session? } -> { ok, text, backend, ... }
 *   GET  /api/guest/chat  -> { ok, backends: [{ provider, reachable, ... }] }
 *
 * No gateway token, no cookie, no account: anyone can use it as a guest.
 * It routes through the free keyless backend chain (AI Horde uncensored
 * workers first, then Kilo's live free list, then the Hugging Face pool)
 * and rotates to a new backend every 5 user turns inside a session, so no
 * single backend's free limit takes the whole load. Failover walks the
 * rotated chain on errors, rate limits, blank generations and refusals.
 *
 * The server keeps no session store: rotation is derived from the session
 * id the client sends back plus the user-turn count in the message
 * history. A first request without `session` gets one issued in the
 * reply; send it back on later turns to keep rotating in the same lane.
 *
 * Abuse caps (best-effort, per isolate): 30 requests per IP per 10 min,
 * message caps from sanitizeMessages, guest replies clamped to
 * GUEST_MAX_REPLY_CHARS. Completions run with an empty env, so no API
 * key is ever sent even if one is set in the deployment environment —
 * except Venice, which is opt-in only: GUEST_VENICE_ENABLED=1 plus a
 * VENICE_API_KEY puts venice-uncensored-1-2 first in the chain, and
 * guests then spend that funded Venice balance (pay-per-use, $0.20 in /
 * $0.90 out per 1M tokens). Venice is NOT keyless — keyless completions
 * return HTTP 402 — so it is never in the default chain. The venice.ai
 * web app itself allows guest chat with no account (10 text prompts/day
 * on Free), but that is a browser session, not an API other servers can
 * call. No tools are executed server-side: this is chat, not the CLI.
 *
 * Full documentation: docs/guest-endpoint.md
 */

const limiter = createGuestRateLimiter();

function clientIp(req) {
  const cf = req.headers.get('cf-connecting-ip');
  if (cf) return cf.trim();
  const forwarded = req.headers.get('x-forwarded-for');
  if (forwarded) return forwarded.split(',')[0].trim();
  return 'unknown';
}

function clampText(text) {
  const s = typeof text === 'string' ? text : '';
  if (s.length <= GUEST_MAX_REPLY_CHARS) return s;
  return s.slice(0, GUEST_MAX_REPLY_CHARS) + '\n\n… [output truncated at ' + GUEST_MAX_REPLY_CHARS + ' chars]';
}

function publicAttempts(attempts) {
  return (attempts || []).map((a) => ({
    provider: a.provider,
    model: a.model,
    ok: a.ok,
    latencyMs: a.latencyMs,
    ...(a.error ? { error: a.error } : {}),
  }));
}

export async function POST(req) {
  const started = Date.now();
  const ip = clientIp(req);
  const limit = limiter.check(ip);
  if (!limit.allowed) {
    const res = Response.json(
      { ok: false, error: { code: 'RATE_LIMIT', message: `Guest rate limit: try again in ${limit.retryAfterSeconds}s.` } },
      { status: 429, headers: { 'Retry-After': String(limit.retryAfterSeconds) } }
    );
    logRequest(req, 429, Date.now() - started);
    return res;
  }

  let body;
  try {
    body = await readJSON(req);
  } catch (res) {
    if (res instanceof Response) {
      logRequest(req, res.status || 400, Date.now() - started);
      return res;
    }
    throw res;
  }

  let messages;
  try {
    messages = sanitizeMessages(body.messages);
  } catch (res) {
    if (res instanceof Response) {
      logRequest(req, res.status || 400, Date.now() - started);
      return res;
    }
    throw res;
  }

  const session = cleanSessionId(body.session) || newSessionId();
  try {
    // Venice is opt-in only (see lib/guest.mjs): the key is handed to
    // guestChat only when GUEST_VENICE_ENABLED=1 AND a key is set, and
    // guestChat passes it to the Venice attempt alone. By default the
    // guest chain is keyless and env stays {}.
    const veniceKey = veniceGuestEnabled(process.env) ? process.env.VENICE_API_KEY : null;
    const chain = await guestChain();
    const reply = await guestChat({
      messages,
      sessionId: session,
      chain,
      // Empty env on purpose: the guest chain is keyless-only by default,
      // and no key from the deployment environment may ever be spent on a
      // guest turn unless Venice was explicitly opted in above.
      // baseTools: false keeps every provider on plain chat — no tools are
      // offered or executed for a guest.
      completeFn: (model, msgs, env) => complete(model, msgs, env, [], { baseTools: false }),
      env: {},
      veniceKey,
    });
    const res = Response.json({
      ok: true,
      text: clampText(reply.text),
      backend: { provider: reply.model.provider, id: reply.model.id, label: reply.model.label || reply.model.id },
      rotation: reply.rotation,
      turns: reply.turns,
      session,
      backendsTried: reply.attempts.length,
      attempts: publicAttempts(reply.attempts),
    });
    logRequest(req, 200, Date.now() - started, `guest backend=${reply.model.provider}/${reply.model.id}`);
    return res;
  } catch (err) {
    const res = Response.json(
      {
        ok: false,
        error: { code: 'UPSTREAM', message: String(err?.message || 'Upstream request failed.').slice(0, 500) },
        attempts: publicAttempts(err?.attempts || []),
      },
      { status: 502 }
    );
    logRequest(req, 502, Date.now() - started, 'guest chain exhausted');
    return res;
  }
}

/**
 * Reachability probe, live from this runtime: which keyless backends answer
 * from the Pages Functions egress right now. A GET hits each backend's
 * lightest read-only endpoint with a 6s timeout, in parallel. This is the
 * honest answer to "can the guest endpoint reach Horde from here" — run it
 * on the deployed site, not from a laptop, because Workers egress IPs are
 * treated differently by some backends.
 */
async function probe(url, timeoutMs = 6000) {
  const started = Date.now();
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
    const latencyMs = Date.now() - started;
    if (!res.ok) return { reachable: false, latencyMs, error: `HTTP ${res.status}` };
    return { reachable: true, latencyMs, error: null };
  } catch (err) {
    return { reachable: false, latencyMs: Date.now() - started, error: String(err?.message || err).slice(0, 200) };
  }
}

export async function GET(req) {
  const started = Date.now();
  const hfFirst = PROVIDERS.hf.models[0]?.id || '';
  const [horde, kilo, hf, veniceList] = await Promise.all([
    probe('https://aihorde.net/api/v2/status/models?type=text'),
    probe('https://api.kilo.ai/api/gateway/v1/models'),
    hfFirst ? probe(`https://api-inference.huggingface.co/models/${hfFirst}`) : Promise.resolve({ reachable: false, latencyMs: 0, error: 'no HF model configured' }),
    // Venice's models list answers keyless; completions do not (HTTP 402
    // without a key). Probing the list only confirms the catalogue — and
    // the uncensored model id — is reachable from this runtime.
    probe('https://api.venice.ai/api/v1/models'),
  ]);
  const payload = {
    ok: true,
    service: 'termux-code-guest',
    rotation: { every: 5, note: 'Backend switches every 5 user turns in a session; fresh sessions also start on different backends.' },
    backends: [
      { provider: 'horde', label: 'AI Horde (uncensored workers)', ...horde },
      { provider: 'kilo', label: 'Kilo (live free list)', ...kilo },
      { provider: 'hf', label: 'Hugging Face pool (last resort)', ...hf },
    ],
    venice: {
      model: GUEST_VENICE_MODEL_ID,
      modelsListReachable: veniceList.reachable,
      modelsListLatencyMs: veniceList.latencyMs,
      modelsListError: veniceList.error,
      completionsRequireKey: true,
      completionsAuth: 'API key (Venice account required) or x402 wallet payment; a keyless completion returns HTTP 402.',
      rates: 'venice-uncensored-1-2: $0.20 in / $0.90 out per 1M tokens, pay-per-use; free accounts get no bundled API allowance.',
      webGuest: 'venice.ai/chat allows guest use with no account, 10 text prompts/day on Free.',
      enabled: veniceGuestEnabled(process.env),
      note: 'Venice is NOT in the default guest chain. Enable with GUEST_VENICE_ENABLED=1 + VENICE_API_KEY; guests then spend that funded balance.',
    },
    limits: { ratePerIp: '30 requests / 10 min (best-effort, per isolate)', maxReplyChars: GUEST_MAX_REPLY_CHARS },
  };
  logRequest(req, 200, Date.now() - started);
  return Response.json(payload);
}
