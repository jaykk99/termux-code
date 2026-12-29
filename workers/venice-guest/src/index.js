import puppeteer from '@cloudflare/puppeteer';
import { createVeniceGuestCore } from './core.js';

async function browserLimits(env) {
  if (typeof puppeteer.limits !== 'function') return null;
  return await puppeteer.limits(env.BROWSER);
}

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
    },
  });
}

const core = createVeniceGuestCore({
  launchBrowser: async (env, opts) => {
    let limits = null;
    try { limits = await browserLimits(env); } catch { /* launch below returns the authoritative error */ }
    if (limits && Number(limits.allowedBrowserAcquisitions) <= 0) {
      const error = new Error('Browser acquisition rate limited');
      error.code = 429;
      error.retryAfterMs = Math.max(1000, Number(limits.timeUntilNextAllowedBrowserAcquisition) || 20_000);
      error.browserLimits = limits;
      throw error;
    }
    return puppeteer.launch(env.BROWSER, opts);
  },
});

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (request.method === 'GET' && url.pathname === '/limits') {
      try {
        const limits = await browserLimits(env);
        if (!limits) return json({ ok: false, error: 'Browser limits API is unavailable' }, 501);
        return json({ ok: true, service: 'venice-guest', browserLimits: limits });
      } catch (error) {
        return json({ ok: false, error: String(error?.message || error).slice(0, 300) }, 503);
      }
    }
    return core.fetch(request, env, ctx);
  },
};
