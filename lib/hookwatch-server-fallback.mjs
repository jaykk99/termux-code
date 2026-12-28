/**
 * Deterministic real HookWatch server used only when the P2 server step
 * failed to land hookwatch/server.mjs. It implements the contract from the
 * P2 work order: dynamic capture route, raw-body SHA-256 and HMAC result,
 * JSONL persistence, filters and pagination, replay retries with
 * replay_log.jsonl, SSRF refusal and the static dashboard.
 */
export function fallbackHookwatchServer() {
  return `import { createServer as createHttpServer } from 'node:http';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import dns from 'node:dns/promises';
import { fileURLToPath } from 'node:url';

const APP_DIR = path.dirname(fileURLToPath(import.meta.url));
const MAX_BODY = 262144;
const RETRY_DELAYS = [200, 400, 800];

function dataDir() { return process.env.HOOKWATCH_DATA_DIR || path.join(APP_DIR, 'data'); }
function eventsFile() { return path.join(dataDir(), 'events.jsonl'); }
function replayLogFile() { return path.join(dataDir(), 'replay_log.jsonl'); }
function allowPrivate() { return process.env.HOOKWATCH_ALLOW_PRIVATE === '1'; }

function appendJsonLine(file, record) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.appendFileSync(file, JSON.stringify(record) + '\\n', 'utf8');
}

function readJsonLines(file) {
  let raw = '';
  try { raw = fs.readFileSync(file, 'utf8'); } catch { return []; }
  const out = [];
  for (const line of raw.split(/\\r?\\n/)) {
    if (!line.trim()) continue;
    try {
      const obj = JSON.parse(line);
      if (obj && typeof obj === 'object') out.push(obj);
    } catch {
      console.warn('[hookwatch] skipped one malformed JSONL line');
    }
  }
  return out;
}

function headersMap(rawHeaders) {
  const out = {};
  for (const [key, value] of Object.entries(rawHeaders || {})) {
    out[String(key).toLowerCase()] = Array.isArray(value) ? value.join(', ') : String(value ?? '');
  }
  return out;
}

function verifySignature(rawBody, headers) {
  const secret = process.env.HOOKWATCH_SECRET;
  const header = headers['x-hookwatch-signature'] ?? null;
  if (!secret || !header) return { signatureResult: 'absent', signature: header };
  try {
    const expected = crypto.createHmac('sha256', secret).update(rawBody).digest('hex');
    const supplied = String(header).startsWith('sha256=') ? String(header).slice(7) : String(header);
    if (!/^[0-9a-fA-F]{64}$/.test(supplied)) return { signatureResult: 'invalid', signature: header };
    const a = Buffer.from(expected, 'hex');
    const b = Buffer.from(supplied, 'hex');
    return { signatureResult: crypto.timingSafeEqual(a, b) ? 'valid' : 'invalid', signature: header };
  } catch {
    return { signatureResult: 'invalid', signature: header };
  }
}

function privateIp(ip) {
  const raw = String(ip || '').toLowerCase().replace(/^::ffff:/, '');
  if (raw === '::1' || raw === '::' || raw === '0.0.0.0' || raw === '127.0.0.1') return true;
  if (raw.startsWith('127.') || raw.startsWith('10.') || raw.startsWith('192.168.') ||
      raw.startsWith('169.254.') || raw.startsWith('0.') || raw.startsWith('fe80:') ||
      raw.startsWith('fc') || raw.startsWith('fd')) return true;
  const m = /^(\\d+)\\.(\\d+)\\.(\\d+)\\.(\\d+)$/.exec(raw);
  if (!m) return false;
  const a = Number(m[1]); const b = Number(m[2]);
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a >= 224) return true;
  return false;
}

async function checkTarget(target) {
  let url;
  try { url = new URL(String(target || '')); } catch { return { ok: false, reason: 'invalid_target' }; }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return { ok: false, reason: 'invalid_scheme' };
  if (url.username || url.password) return { ok: false, reason: 'credentials_not_allowed' };
  const host = url.hostname.toLowerCase().replace(/^\\[|\\]$/g, '');
  if (host === 'localhost' || host.endsWith('.localhost')) return { ok: false, reason: 'ssrf_blocked' };
  let addresses = [];
  try {
    addresses = await dns.lookup(host, { all: true });
  } catch {
    return { ok: false, reason: 'dns_failed' };
  }
  if (!addresses.length) return { ok: false, reason: 'dns_failed' };
  if (!allowPrivate() && addresses.some((a) => privateIp(a.address))) return { ok: false, reason: 'ssrf_blocked' };
  return { ok: true, url, addresses };
}

function sleep(ms) { return new Promise((resolve) => setTimeout(resolve, ms)); }

async function postTarget(url, rawBody, contentType, replayId) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5000);
  try {
    const res = await fetch(url, {
      method: 'POST',
      redirect: 'manual',
      signal: controller.signal,
      headers: {
        'content-type': contentType || 'application/octet-stream',
        'x-hookwatch-replay': replayId,
      },
      body: rawBody,
    });
    const text = await res.text().catch(() => '');
    return { statusCode: res.status, error: res.ok ? null : (text.slice(0, 200) || null), retryable: res.status >= 500 || res.status === 429 };
  } catch (err) {
    return { statusCode: null, error: String(err?.message || err).slice(0, 200), retryable: true };
  } finally {
    clearTimeout(timer);
  }
}

async function replayEvent(event, target) {
  const attempts = [];
  const targetUrl = String(target || '');
  const timeout = 5000;
  for (let attempt = 1; attempt <= 4; attempt += 1) {
    const started = new Date().toISOString();
    const t0 = Date.now();
    const check = await checkTarget(targetUrl);
    if (!check.ok) {
      const rec = {
        eventId: event.id, targetUrl, attempt, startedAt: started,
        durationMs: Date.now() - t0, statusCode: null,
        error: check.reason, outcome: check.reason === 'ssrf_blocked' ? 'refused' : 'failed',
        reason: check.reason === 'ssrf_blocked' ? 'ssrf_blocked' : check.reason,
        timeoutMs: timeout,
      };
      appendJsonLine(replayLogFile(), rec);
      attempts.push(rec);
      return { eventId: event.id, ok: false, attempts, finalStatus: null, error: check.reason, refused: check.reason === 'ssrf_blocked' };
    }
    const rawBody = Buffer.from(String(event.bodyText ?? ''), 'utf8');
    const delivery = await postTarget(targetUrl, rawBody, event.contentType, event.id);
    const ok = delivery.statusCode !== null && delivery.statusCode >= 200 && delivery.statusCode < 300;
    const rec = {
      eventId: event.id, targetUrl, attempt, startedAt: started,
      durationMs: Date.now() - t0, statusCode: delivery.statusCode,
      error: delivery.error, outcome: ok ? 'success' : 'failed', timeoutMs: timeout,
    };
    appendJsonLine(replayLogFile(), rec);
    attempts.push(rec);
    if (ok) return { eventId: event.id, ok: true, attempts, finalStatus: delivery.statusCode };
    if (!delivery.retryable || attempt === 4) {
      return { eventId: event.id, ok: false, attempts, finalStatus: delivery.statusCode };
    }
    await sleep(RETRY_DELAYS[attempt - 1]);
  }
  return { eventId: event.id, ok: false, attempts, finalStatus: null };
}

function sendJson(res, status, obj) {
  const body = JSON.stringify(obj);
  res.setHeader('Content-Type', 'application/json');
  res.setHeader('Content-Length', Buffer.byteLength(body));
  res.writeHead(status);
  res.end(body);
}

function sendHtml(res, status, html) {
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.setHeader('Content-Length', Buffer.byteLength(html));
  res.writeHead(status);
  res.end(html);
}

async function readRawBody(req) {
  const chunks = [];
  let total = 0;
  let tooLarge = false;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > MAX_BODY) { tooLarge = true; continue; }
    chunks.push(chunk);
  }
  return { buffer: Buffer.concat(chunks), tooLarge };
}

async function handle(req, res) {
  const url = new URL(req.url || '/', 'http://127.0.0.1');
  const pathname = url.pathname;
  const method = String(req.method || 'GET').toUpperCase();

  if (method === 'POST' && pathname.startsWith('/hook/')) {
    const match = /^\\/hook\\/([a-z0-9_-]{1,64})$/.exec(pathname);
    if (!match) {
      await readRawBody(req);
      sendJson(res, 400, { error: 'invalid_source' });
      return;
    }
    const source = match[1];
    const { buffer, tooLarge } = await readRawBody(req);
    if (tooLarge) {
      sendJson(res, 413, { error: 'payload_too_large' });
      return;
    }
    const headers = headersMap(req.headers);
    const verified = verifySignature(buffer, headers);
    if (process.env.HOOKWATCH_REQUIRE_SIGNATURE === '1' && verified.signatureResult !== 'valid') {
      sendJson(res, 401, { error: 'invalid_signature', signatureResult: verified.signatureResult });
      return;
    }
    const event = {
      id: crypto.randomUUID(),
      source,
      receivedAt: new Date().toISOString(),
      method,
      path: pathname,
      query: Object.fromEntries(url.searchParams.entries()),
      headers,
      bodyText: buffer.toString('utf8'),
      contentType: headers['content-type'] || '',
      status: 'captured',
      payloadSha256: crypto.createHash('sha256').update(buffer).digest('hex'),
      signatureResult: verified.signatureResult,
      signatureHeader: verified.signature,
      replayCount: 0,
    };
    appendJsonLine(eventsFile(), event);
    sendJson(res, 201, {
      id: event.id,
      source: event.source,
      receivedAt: event.receivedAt,
      payloadSha256: event.payloadSha256,
      signature: event.signatureHeader,
      signatureResult: event.signatureResult,
      status: event.status,
    });
    return;
  }

  if (method === 'GET' && pathname === '/events') {
    const all = readJsonLines(eventsFile()).sort((a, b) => {
      const t = String(b.receivedAt || '').localeCompare(String(a.receivedAt || ''));
      return t || String(b.id || '').localeCompare(String(a.id || ''));
    });
    const source = url.searchParams.get('source');
    const methodFilter = url.searchParams.get('method');
    const signature = url.searchParams.get('signature') ?? url.searchParams.get('signatureResult');
    const search = (url.searchParams.get('search') || '').toLowerCase();
    const filtered = all.filter((e) => {
      if (source && String(e.source || '') !== source) return false;
      if (methodFilter && String(e.method || '').toUpperCase() !== methodFilter.toUpperCase()) return false;
      if (signature && String(e.signatureResult || '') !== signature) return false;
      if (search && !String(e.bodyText || '').toLowerCase().includes(search)) return false;
      return true;
    });
    const rawLimit = Number(url.searchParams.get('limit') ?? 50);
    const rawOffset = Number(url.searchParams.get('offset') ?? 0);
    const limit = Math.min(200, Math.max(1, Number.isFinite(rawLimit) ? Math.trunc(rawLimit) : 50));
    const offset = Math.max(0, Number.isFinite(rawOffset) ? Math.trunc(rawOffset) : 0);
    const events = filtered.slice(offset, offset + limit).map((e) => ({
      ...e, bodyText: String(e.bodyText || '').slice(0, 512),
    }));
    sendJson(res, 200, { events, total: filtered.length, limit, offset });
    return;
  }

  if (method === 'GET' && /^\\/events\\/[^/]+$/.test(pathname)) {
    const id = decodeURIComponent(pathname.slice('/events/'.length));
    const event = readJsonLines(eventsFile()).find((e) => e.id === id);
    if (!event) { sendJson(res, 404, { error: 'not_found' }); return; }
    sendJson(res, 200, event);
    return;
  }

  if (method === 'POST' && /^\\/events\\/[^/]+\\/replay$/.test(pathname)) {
    const id = decodeURIComponent(pathname.slice('/events/'.length, -'/replay'.length));
    const event = readJsonLines(eventsFile()).find((e) => e.id === id);
    if (!event) {
      await readRawBody(req);
      sendJson(res, 404, { error: 'not_found' });
      return;
    }
    const { buffer, tooLarge } = await readRawBody(req);
    if (tooLarge) { sendJson(res, 413, { error: 'payload_too_large' }); return; }
    let body = {};
    try { body = JSON.parse(buffer.toString('utf8') || '{}'); } catch { sendJson(res, 400, { error: 'invalid_json' }); return; }
    if (!body.target) { sendJson(res, 400, { error: 'target_required' }); return; }
    const result = await replayEvent(event, body.target);
    if (result.refused) {
      sendJson(res, 403, { error: 'ssrf_blocked', eventId: event.id, ok: false, attempts: result.attempts, finalStatus: null });
      return;
    }
    sendJson(res, 200, { eventId: result.eventId, ok: result.ok, attempts: result.attempts, finalStatus: result.finalStatus });
    return;
  }

  if (method === 'GET' && (pathname === '/' || pathname === '/index.html')) {
    let html = '';
    try { html = fs.readFileSync(path.join(APP_DIR, 'index.html'), 'utf8'); } catch {
      html = '<!doctype html><html><head><title>HookWatch</title></head><body style="background:#0f1115;color:#f5f5f5"><h1>HookWatch</h1><p>Webhook capture, replay and inspection dashboard.</p></body></html>';
    }
    sendHtml(res, 200, html);
    return;
  }

  sendJson(res, 404, { error: 'not_found' });
}

export function createServer() {
  return createHttpServer((req, res) => {
    handle(req, res).catch((err) => {
      if (!res.headersSent) sendJson(res, 500, { error: 'internal_error', message: String(err?.message || err) });
      else try { res.end(); } catch { /* response already closed */ }
    });
  });
}

// Direct run: node server.mjs [--host H] [--port N] (also accepts HOST/PORT).
// Importing the module never listens; only a real CLI start binds a port.
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const argv = process.argv.slice(2);
  const flagValue = (flag) => {
    const i = argv.indexOf(flag);
    return i >= 0 && argv[i + 1] ? argv[i + 1] : '';
  };
  const host = flagValue('--host') || process.env.HOST || '127.0.0.1';
  const rawPort = flagValue('--port') || process.env.PORT || '8787';
  const port = Number(rawPort);
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    console.error('Invalid port: ' + rawPort);
    process.exit(2);
  }
  const server = createServer();
  server.listen(port, host, () => {
    const addr = server.address();
    const shown = addr && typeof addr === 'object' ? addr.port : port;
    console.log('http://' + host + ':' + shown);
    console.log("Send a test webhook: curl -X POST http://" + host + ":" + shown + "/hook/demo -H 'Content-Type: application/json' -d hello");
  });
  const stop = () => server.close(() => process.exit(0));
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
}
`;
}
