/**
 * HTTP hook handler. Sends the same JSON payload as command hooks to an
 * owner-configured URL and maps the reply onto the hook exit contract:
 * 2xx without a block verdict -> exit 0; a JSON body with block/decision/
 * ok:false/continue:false -> exit 2 with its reason; HTTP errors and network
 * failures -> exit 1 warning. Never throws.
 */

function maxTimeout(hook, policy) {
  const raw = Number.isFinite(Number(hook?.timeoutMs)) ? Number(hook.timeoutMs) : Number(policy?.hookMs) || 10_000;
  const cap = Number(policy?.hookMaxMs) || 120_000;
  return Math.max(100, Math.min(Math.round(raw), cap));
}

export async function runHttpHook(hook, payload = {}, { cwd = process.cwd(), policy = null, fetchImpl = globalThis.fetch } = {}) {
  const url = String(hook?.url || hook?.command || '').trim();
  let parsed;
  try {
    parsed = new URL(url);
    if (!['http:', 'https:'].includes(parsed.protocol)) throw new Error('only http and https URLs are allowed');
  } catch (err) {
    return { code: 1, stdout: '', stderr: `malformed http hook URL: ${err?.message || url}`, timedOut: false, malformed: true };
  }
  if (typeof fetchImpl !== 'function') {
    return { code: 1, stdout: '', stderr: 'no fetch implementation for http hook', timedOut: false };
  }
  const timeoutMs = maxTimeout(hook, policy);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const headers = { 'Content-Type': 'application/json', ...(hook.headers && typeof hook.headers === 'object' ? hook.headers : {}) };
    const res = await fetchImpl(parsed.href, {
      method: String(hook.method || 'POST').toUpperCase(),
      headers,
      body: JSON.stringify(payload ?? {}),
      signal: controller.signal,
    });
    const text = (await res.text()).trim().slice(0, 8000);
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch { /* plain text is valid */ }
    const block = Boolean(data && (data.block === true || data.decision === 'block' || data.permissionDecision === 'deny' || data.ok === false || data.continue === false));
    if (!res.ok && !block) {
      return { code: 1, stdout: '', stderr: `http hook returned HTTP ${res.status}${text ? `: ${text.slice(0, 500)}` : ''}`, timedOut: false, httpStatus: res.status };
    }
    if (block) {
      const reason = String(data.reason || data.stderr || data.message || data.error || text || `blocked by http hook ${parsed.href}`).slice(0, 4000);
      return { code: 2, stdout: '', stderr: reason, timedOut: false, httpStatus: res.status };
    }
    const stdout = data ? String(data.stdout || data.message || data.output || '') : text;
    return { code: 0, stdout: stdout.slice(0, 4000), stderr: '', timedOut: false, httpStatus: res.status };
  } catch (err) {
    const timedOut = err?.name === 'AbortError';
    return {
      code: timedOut ? 124 : 1, stdout: '',
      stderr: timedOut ? `http hook timed out after ${timeoutMs}ms` : `http hook failed: ${err?.message || err}`,
      timedOut,
    };
  } finally {
    clearTimeout(timer);
  }
}
