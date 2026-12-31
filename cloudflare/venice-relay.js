// Cloudflare Worker: one guest slot for Termux-code's Venice pool.
//
// Deploy this same file as up to TWELVE workers. Each worker holds its OWN
// guest identity (guest cookie/token) or its own API key, so each has its
// own independent usage — they never share one guest session.
//
// Worker variables (Settings -> Variables):
//   ALLOWED_PATHS      /chat/completions            (required)
//   RELAY_ACCESS_CODE  optional shared secret; Termux-code sends it as Bearer
//   GUEST_COOKIE       guest cookie from a private browser session (guest mode)
//   GUEST_TOKEN        optional guest bearer token instead of a cookie
//   VENICE_API_KEY     optional real API key (preferred when set)
//
// Guest identity notes:
//   - Use a separate private browsing session for each worker, and copy that
//     session's cookie value here. Never reuse one cookie across workers, or
//     they share the same quota.
//   - Guests expire on their own; re-copy the cookie when `/pool` reports a
//     slot as used up.
//
// Termux-code side (one endpoint, up to twelve slots):
//   export VENICE_WORKER_URLS="https://w1.workers.dev,https://w2.workers.dev,..."
//   export VENICE_WORKER_1_TOKEN="..."   # optional per-slot relay secret
//
// When a slot answers 401/402/403/429, Termux-code parks it and rotates to
// the next worker automatically.

const UPSTREAM_BASE = 'https://api.venice.ai/api/v1';

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    const allowed = (env.ALLOWED_PATHS || '/chat/completions')
      .split(',')
      .map((p) => p.trim())
      .filter(Boolean);
    if (!allowed.some((p) => url.pathname.endsWith(p))) {
      return json({ error: 'path not allowed by relay' }, 403);
    }
    if (request.method !== 'POST') return json({ error: 'POST only' }, 405);

    // Optional shared secret so a leaked worker URL alone is useless.
    if (env.RELAY_ACCESS_CODE) {
      const token = (request.headers.get('authorization') || '').replace(/^Bearer\s+/i, '');
      if (token !== env.RELAY_ACCESS_CODE) return json({ error: 'invalid relay access code' }, 401);
    }

    let body;
    try {
      body = await request.json();
    } catch {
      return json({ error: 'invalid JSON body' }, 400);
    }

    const headers = { 'Content-Type': 'application/json' };

    if (env.VENICE_API_KEY) {
      headers.Authorization = `Bearer ${env.VENICE_API_KEY}`;
    } else if (env.GUEST_TOKEN) {
      headers.Authorization = `Bearer ${env.GUEST_TOKEN}`;
    } else if (env.GUEST_COOKIE) {
      headers.Cookie = String(env.GUEST_COOKIE).trim();
    } else {
      return json(
        { error: 'this worker has no guest identity: set GUEST_COOKIE (or GUEST_TOKEN / VENICE_API_KEY)' },
        503
      );
    }

    // Venice's own model ids don't carry a pool prefix.
    const model = String(body.model || '').replace(/^(venice2|venice-w\d+)\//i, '');

    let res;
    try {
      res = await fetch(`${UPSTREAM_BASE}${url.pathname}${url.search}`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ ...body, model }),
      });
    } catch (err) {
      return json({ error: `upstream unreachable: ${err.message}` }, 502);
    }

    const text = await res.text();
    const outHeaders = {
      'Content-Type': res.headers.get('content-type') || 'application/json',
      'X-Termux-Slot': env.SLOT_NAME || 'guest',
    };
    const ra = res.headers?.get?.('retry-after');
    if (ra) outHeaders['Retry-After'] = ra;

    // If Venice signals the guest is exhausted, make that explicit so the
    // client parks this slot and rotates immediately.
    if (res.status === 401 || res.status === 402 || res.status === 429) {
      outHeaders['X-Termux-Slot-Exhausted'] = '1';
    }

    // Preserve the upstream status: Termux-code's pool logic keys off it.
    return new Response(text, { status: res.status, headers: outHeaders });
  },
};

function json(obj, status) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}
