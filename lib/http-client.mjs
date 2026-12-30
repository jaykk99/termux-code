/**
 * One HTTP client for every model call: separate header, first-token,
 * stream-idle and body-idle deadlines, bounded retries with jitter, and an
 * SSE reader that cannot mistake a slow generation for a dead connection.
 *
 * The rules this encodes:
 *   - Headers must arrive within connectMs.
 *   - The first content event must arrive within firstTokenMs of the request.
 *   - After that, only a silence longer than idleMs is fatal. There is no
 *     total-response cap, so a long answer is never cut off mid-stream.
 *   - A 429/5xx/timeout/connection reset is retried a bounded number of
 *     times, with exponential backoff + jitter, honouring Retry-After.
 *   - A caller abort (Ctrl-C, autopilot budget) is terminal: no retry, and
 *     the body reader is cancelled immediately.
 *
 * No dependencies: Node's global fetch/TextDecoder only, so this runs
 * unchanged on a phone.
 */

import { retryLine } from './timeouts.mjs';

const RETRY_STATUSES = new Set([408, 425, 429, 500, 502, 503, 504, 520, 521, 522, 523, 524, 529]);

/**
 * The fetch requestWithRetry uses. The CLI replaces it with the proxy
 * runtime's fetch when a proxy is active; everything else (gateway,
 * tests that stub global fetch) keeps the default, which reads
 * globalThis.fetch fresh at call time.
 */
let defaultFetchFn = null;
export function setDefaultFetch(fn) {
  defaultFetchFn = typeof fn === 'function' ? fn : null;
}
export function getDefaultFetch() {
  return defaultFetchFn || globalThis.fetch;
}

/** An error carrying what the retry layer and the UI need to decide. */
export function httpError(message, { kind = 'network', status = null, retryable = true, cause = null } = {}) {
  const err = new Error(message);
  err.kind = kind;
  err.status = status;
  err.retryable = retryable;
  if (cause) err.cause = cause;
  return err;
}

export function abortError(label = 'request') {
  const err = new Error(`Aborted: ${label} was stopped.`);
  err.name = 'AbortError';
  err.kind = 'aborted';
  err.aborted = true;
  err.terminal = true;
  err.retryable = false;
  return err;
}

function timeoutError(kind, ms, label = 'the provider') {
  const secs = Math.max(1, Math.round(ms / 1000));
  const text = kind === 'first-token'
    ? `No first token from ${label} within ${secs}s (timeout).`
    : kind === 'stream-idle'
      ? `Stream from ${label} went quiet for ${secs}s (timeout).`
      : kind === 'body-idle'
        ? `Response body from ${label} went quiet for ${secs}s (timeout).`
        : `No response headers from ${label} within ${secs}s (timeout).`;
  return httpError(text, { kind: 'timeout', retryable: true });
}

/** True for a dropped connection / DNS / TLS failure worth retrying. */
export function isNetworkError(err) {
  if (!err) return false;
  if (err.kind === 'network' || err.kind === 'timeout') return true;
  if (err.name === 'AbortError') return false;
  const code = err.code || err.cause?.code || '';
  if (/^(ECONNRESET|ECONNREFUSED|ENOTFOUND|EAI_AGAIN|ETIMEDOUT|EPIPE|EHOSTUNREACH|ENETUNREACH|UND_ERR_)/.test(code)) return true;
  return /fetch failed|socket hang up|network|other side closed|terminated/i.test(String(err.message || ''));
}

/** Seconds from a Retry-After header, or milliseconds (0 when absent). */
export function retryAfterMs(headers, now = Date.now()) {
  const raw = headers?.get?.('retry-after') ?? headers?.['retry-after'];
  if (raw === undefined || raw === null || raw === '') return 0;
  const text = String(raw).trim();
  if (/^\d+(?:\.\d+)?$/.test(text)) return Math.max(0, Math.round(Number(text) * 1000));
  const at = Date.parse(text);
  return Number.isFinite(at) ? Math.max(0, at - now) : 0;
}

/** Exponential backoff with +/-25% jitter. */
export function backoffMs(attempt, policy, random = Math.random) {
  const base = Math.max(1, policy.retryBaseMs || 1000);
  const cap = Math.max(base, policy.retryMaxMs || 20_000);
  const raw = Math.min(cap, base * 2 ** Math.max(0, attempt - 1));
  const jitter = 0.75 + random() * 0.5;
  return Math.max(1, Math.round(raw * jitter));
}

/** Sleep that wakes early (with the abort error) when the caller cancels. */
export function sleepAbortable(ms, signal, label = 'request') {
  if (signal?.aborted) return Promise.reject(abortError(label));
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(abortError(label));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/** A human reason for the retry line. */
export function retryReason(err, status) {
  if (status === 429) return 'rate limited';
  if (status === 402) return 'provider limit';
  if (status && status >= 500) return `provider ${status}`;
  if (err?.kind === 'timeout') return 'timed out';
  if (err?.kind === 'network' || isNetworkError(err)) return 'connection dropped';
  return 'transient failure';
}

/**
 * Fetch with a header deadline and bounded retries.
 *
 * @param {string} url
 * @param {RequestInit} init
 * @param {object} opts
 * @param {object} opts.policy resolved timeouts
 * @param {AbortSignal} [opts.signal] caller abort (Ctrl-C / budget)
 * @param {(info:{attempt:number,maxAttempts:number,delayMs:number,reason:string,status:number|null})=>void} [opts.onRetry]
 * @param {string} [opts.label] provider name for messages
 * @param {number} [opts.headerTimeoutMs] override (streams pass firstTokenMs)
 * @param {number} [opts.maxAttempts]
 * @param {number} [opts.timeoutAttempts] attempts allowed for a header timeout
 * @param {Function} [opts.sleep] test seam
 * @param {Function} [opts.random] test seam
 * @returns {Promise<Response>}
 */
export async function requestWithRetry(url, init = {}, opts = {}) {
  const policy = opts.policy || {};
  const maxAttempts = Math.max(1, Math.min(10, opts.maxAttempts ?? policy.maxAttempts ?? 4));
  // A hung provider is different from a burst of 429s: retrying the same dead
  // route several times just multiplies the wait before the chain can move to
  // the next uncensored route.
  const timeoutAttempts = Math.max(1, Math.min(maxAttempts, opts.timeoutAttempts ?? 2));
  const headerMs = opts.headerTimeoutMs ?? policy.connectMs ?? 90_000;
  // Some callers (the gateway) own their retry/error mapping and need the
  // Response object even for a 429/5xx.
  const retryStatuses = opts.retryStatuses !== false;
  const skipRetryStatuses = new Set(Array.isArray(opts.skipRetryStatuses)
    ? opts.skipRetryStatuses.map(Number)
    : opts.skipRetryStatuses instanceof Set ? [...opts.skipRetryStatuses].map(Number) : []);
  const label = opts.label || 'the provider';
  const sleep = opts.sleep || sleepAbortable;
  const random = opts.random || Math.random;
  const parent = opts.signal;

  let lastError = null;
  let timeouts = 0;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    if (parent?.aborted) throw abortError(label);
    const ctl = new AbortController();
    const onAbort = () => ctl.abort();
    parent?.addEventListener('abort', onAbort, { once: true });
    let headerTimer = null;
    let timedOut = false;
    headerTimer = setTimeout(() => {
      timedOut = true;
      ctl.abort();
    }, headerMs);

    let response = null;
    try {
      response = await getDefaultFetch()(url, { ...init, signal: ctl.signal });
      clearTimeout(headerTimer);
      headerTimer = null;
      parent?.removeEventListener('abort', onAbort);

      if (retryStatuses && RETRY_STATUSES.has(response.status) && !skipRetryStatuses.has(response.status)) {
        const status = response.status;
        const delayHint = retryAfterMs(response.headers);
        const maxDelay = Math.max(policy.retryMaxMs || 20_000, 1_000);
        // Retry-After is a minimum, including on an overloaded 503.
        // Surface the delay rather than sending another request too soon.
        const canRetry = attempt < maxAttempts && delayHint <= maxDelay;
        try { void response.body?.cancel?.().catch?.(() => {}); } catch { /* ignore */ }
        if (!canRetry) {
          // Keep the provider's own words: "Anthropic 529: overloaded" is
          // actionable, "Anthropic HTTP 529" is not.
          let detail = '';
          try { detail = (await response.text()).slice(0, 300); } catch { /* body already gone */ }
          const err = httpError(detail ? `${label} ${status}: ${detail}` : `${label} HTTP ${status}`, {
            kind: 'http', status, retryable: false,
          });
          err.retryAfterMs = delayHint;
          throw err;
        }
        const delayMs = delayHint > 0
          ? delayHint
          : backoffMs(attempt, policy, random);
        opts.onRetry?.({ attempt: Math.min(maxAttempts, attempt + 1), maxAttempts, delayMs, reason: retryReason(null, status), status });
        await sleep(delayMs, parent, label);
        continue;
      }
      // Some callers need the SAME abort signal to still bound the body (the
      // gateway's JSON body used to have its own deadline). Unref'd: a
      // completed body must never keep the process alive.
      if (opts.bodyMs > 0) {
        const bodyTimer = setTimeout(() => ctl.abort(), opts.bodyMs);
        bodyTimer.unref?.();
      }
      return response;
    } catch (err) {
      if (headerTimer) clearTimeout(headerTimer);
      parent?.removeEventListener('abort', onAbort);
      if (parent?.aborted) throw abortError(label);
      const failure = timedOut
        ? timeoutError('headers', headerMs, label)
        : err;
      lastError = failure;
      if (failure?.kind === 'aborted') throw failure;
      const retryable = failure?.retryable !== false &&
        (failure?.kind === 'timeout' || isNetworkError(failure));
      const exhaustedTimeouts = failure?.kind === 'timeout' && ++timeouts >= timeoutAttempts;
      if (!retryable || attempt >= maxAttempts || exhaustedTimeouts) throw failure;
      const delayMs = backoffMs(attempt, policy, random);
      opts.onRetry?.({ attempt: Math.min(maxAttempts, attempt + 1), maxAttempts, delayMs, reason: retryReason(failure, failure?.status ?? null), status: failure?.status ?? null });
      await sleep(delayMs, parent, label);
    }
  }
  throw lastError || httpError(`${label} failed`, { kind: 'network' });
}

/**
 * Read a response body with an inactivity deadline. Bytes flowing resets the
 * timer, so a long download is fine; a dead socket is not.
 */
export async function readBodyText(response, { idleMs = 600_000, signal, limit = 8 * 1024 * 1024, label = 'the provider' } = {}) {
  if (!response.body) return '';
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let text = '';
  let bytes = 0;
  try {
    for (;;) {
      const { done, value } = await readChunk(reader, idleMs, signal, label, 'body-idle');
      if (done) break;
      bytes += value?.byteLength || 0;
      if (bytes > limit) {
        await reader.cancel().catch(() => {});
        throw httpError(`Response from ${label} exceeded ${Math.round(limit / 1024 / 1024)} MiB.`, { kind: 'too-large', retryable: false });
      }
      text += decoder.decode(value, { stream: true });
    }
    text += decoder.decode();
    return text;
  } finally {
    reader.releaseLock?.();
  }
}

async function readChunk(reader, ms, signal, label, kind) {
  if (signal?.aborted) {
    await reader.cancel().catch(() => {});
    throw abortError(label);
  }
  let settled = false;
  return new Promise((resolve, reject) => {
    const finish = (fn, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      fn(value);
    };
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      signal?.removeEventListener('abort', onAbort);
      void reader.cancel().catch(() => {});
      reject(timeoutError(kind, ms, label));
    }, ms);
    const onAbort = () => {
      void reader.cancel().catch(() => {});
      finish(reject, abortError(label));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
    reader.read().then(
      (chunk) => finish(resolve, chunk),
      (err) => finish(reject, err?.name === 'AbortError' ? abortError(label) : err),
    );
  });
}

/** True when the response is an SSE stream rather than one JSON body. */
export function isEventStream(response) {
  const type = response?.headers?.get?.('content-type') || '';
  return /text\/event-stream/i.test(type);
}

function drainBlock(block, onEvent) {
  let data = '';
  for (const line of block.split(/\r?\n/)) {
    if (!line || line.startsWith(':')) continue; // comment / keep-alive
    if (line.startsWith('data:')) data += (data ? '\n' : '') + line.slice(5).trimStart();
  }
  if (!data) return { keepAlive: true, done: false };
  if (data.trim() === '[DONE]') return { done: true };
  try {
    onEvent?.(JSON.parse(data));
  } catch {
    /* a malformed event is skipped; the stream is still alive */
  }
  return { done: false };
}

/**
 * Read a Server-Sent Events stream.
 *
 * firstTokenMs runs from the request start until the first data event; after
 * that only idleMs of silence is fatal. Comment lines (`: keep-alive`) count
 * as life for the idle deadline but do not satisfy the first-token deadline.
 *
 * @returns {Promise<{raw:string, events:number, firstEventMs:number|null}>}
 */
export async function readSse(response, { firstTokenMs = 180_000, idleMs = 60_000, signal, onEvent, label = 'the provider' } = {}) {
  if (!response.body) throw httpError(`No stream body from ${label}.`, { kind: 'network', retryable: false });
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  const started = Date.now();
  let buffer = '';
  let raw = '';
  let totalBytes = 0;
  let events = 0;
  let firstEventMs = null;
  try {
    for (;;) {
      const waitingForFirst = events === 0;
      const budget = waitingForFirst ? Math.max(1, firstTokenMs - (Date.now() - started)) : idleMs;
      const { done, value } = await readChunk(reader, budget, signal, label, waitingForFirst ? 'first-token' : 'stream-idle');
      if (done) break;
      const chunk = decoder.decode(value, { stream: true });
      // Hard caps (phone OOM class): a provider ignoring max_tokens
      // used to stream unbounded into raw+buffer double copies until
      // Android killed the whole session. raw keeps only a tail.
      totalBytes += value.byteLength;
      if (totalBytes > 4 * 1024 * 1024 || buffer.length + chunk.length > 1024 * 1024) {
        await reader.cancel().catch(() => {});
        throw httpError(`Stream from ${label} exceeded the size cap and was stopped; retrying another route.`, { kind: 'network', retryable: true });
      }
      raw = (raw + chunk).slice(-65536);
      buffer += chunk;
      // SSE blocks end on a blank line. Keep the partial tail for the next read.
      let cut;
      while ((cut = buffer.search(/\r?\n\r?\n/)) !== -1) {
        const match = /\r?\n\r?\n/.exec(buffer.slice(cut));
        const block = buffer.slice(0, cut);
        buffer = buffer.slice(cut + (match ? match[0].length : 2));
        const result = drainBlock(block, (event) => {
          events += 1;
          if (firstEventMs === null) firstEventMs = Date.now() - started;
          onEvent?.(event);
        });
        if (result.done) {
          await reader.cancel().catch(() => {});
          return { raw, events, firstEventMs };
        }
      }
    }
    if (buffer.trim()) {
      drainBlock(buffer, (event) => {
        events += 1;
        if (firstEventMs === null) firstEventMs = Date.now() - started;
        onEvent?.(event);
      });
    }
    return { raw, events, firstEventMs };
  } finally {
    reader.releaseLock?.();
  }
}

/** Convenience line for a retry, used by the CLI and tests. */
export function describeRetry(info) {
  return retryLine(info);
}
