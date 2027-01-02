import puppeteer from "@cloudflare/puppeteer";
import { createVeniceGuestCore } from "./core.js";

function json(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  });
}

async function forwardToRunner(request, env) {
  const base = String(env.VENICE_RUNNER_URL || "").trim();
  const token = String(env.VENICE_RUNNER_TOKEN || "");
  if (!base || !token) {
    return json({ ok: false, error: "Self-hosted runner is configured incompletely: set VENICE_RUNNER_URL and VENICE_RUNNER_TOKEN." }, 503);
  }
  let target;
  try {
    target = new URL(request.url);
    const runner = new URL(base);
    runner.pathname = target.pathname;
    runner.search = target.search;
    target = runner;
  } catch {
    return json({ ok: false, error: "VENICE_RUNNER_URL must be a valid HTTPS URL." }, 503);
  }
  if (target.protocol !== "https:" && target.hostname !== "localhost" && target.hostname !== "127.0.0.1") {
    return json({ ok: false, error: "The self-hosted runner URL must use HTTPS." }, 503);
  }
  const headers = new Headers(request.headers);
  headers.delete("host");
  headers.set("authorization", `Bearer ${token}`);
  headers.set("x-venice-forwarded-by", "venice-guest-worker");
  try {
    const response = await fetch(target.toString(), {
      method: request.method,
      headers,
      body: request.method === "GET" || request.method === "HEAD" ? undefined : request.body,
      redirect: "manual",
    });
    const outHeaders = new Headers(response.headers);
    outHeaders.set("cache-control", "no-store");
    outHeaders.set("x-venice-runner", "self-hosted");
    return new Response(response.body, { status: response.status, statusText: response.statusText, headers: outHeaders });
  } catch (error) {
    return json({ ok: false, error: `Self-hosted runner unavailable: ${String(error?.message || error)}`, retryable: true }, 502);
  }
}

export default {
  async fetch(request, env) {
    if (env.VENICE_RUNNER_URL) return forwardToRunner(request, env);
    const core = createVeniceGuestCore({
      launchBrowser: (workerEnv, opts) => puppeteer.launch(workerEnv.BROWSER, opts),
      browserLimits: (workerEnv) => puppeteer.limits(workerEnv.BROWSER),
    });
    return core.fetch(request, env);
  },
};
