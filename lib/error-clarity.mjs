/**
 * Clear, separate user-facing failure categories.
 *
 * Route health, route configured, inference success and task complete are
 * different facts. A provider being busy or down is not an app bug. A config
 * or catalogue line is not an inference run or a task success. App failures
 * get their own category and a stable APP_* code.
 *
 * Every formatter puts the plain user line first and the detail (category,
 * code, module, route) after it. Secrets are redacted here. Full detail is
 * written once, with one stack trace, by lib/run-errors.mjs and
 * lib/user-surface.mjs.
 */
import { redactAllSecrets } from './secret-guard.mjs';
import { errorCode, explainError } from './errors.mjs';

export const FAILURE_CATEGORIES = Object.freeze({
  route_health: 'route health',
  route_configured: 'route configured',
  inference_success: 'inference success',
  task_complete: 'task complete',
  provider_busy: 'provider busy',
  provider_unavailable: 'provider unavailable',
  app_error: 'app error',
});

export const APP_ERROR_CODES = Object.freeze({
  INTERNAL: 'APP_INTERNAL_ERROR',
  TOOL_CALL: 'APP_TOOL_CALL_ERROR',
  PATH: 'APP_PATH_ERROR',
  PARSE: 'APP_PARSE_ERROR',
  MODULE: 'APP_MODULE_ERROR',
});

function oneLine(value, max = 240) {
  return redactAllSecrets(String(value ?? ''))
    // Strip terminal escape sequences before control bytes; removing only
    // ESC leaves ugly " ]0;title [2J " fragments on narrow screens.
    .replace(/\x1b\][^\x07]*(?:\x07|\x1b\\)/g, ' ')
    .replace(/\x1b\[[0-9;?]*[A-Za-z]/g, ' ')
    .replace(/\x1b\S*/g, ' ')
    .replace(/[\u0000-\u001f\u007f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max);
}

function firstMessageLine(err) {
  const raw = err && typeof err === 'object' ? (err.message || err.name || String(err)) : String(err ?? '');
  const redacted = redactAllSecrets(raw);
  const line = redacted.split(/\r?\n/).find((l) => l.trim() && !/^\s*at\s+/.test(l)) || redacted;
  return oneLine(line, 240);
}

/** Safe route label from an internal provider/model value. Never raw input text. */
export function safeRouteLabel(route, fallback = 'provider route') {
  const raw = route && typeof route === 'object'
    ? [route.provider, route.id || route.modelId || route.model].filter(Boolean).join('/')
    : String(route ?? '');
  const cleaned = raw
    .replace(/https?:\/\/\S+/gi, '')
    .replace(/[^A-Za-z0-9._/-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80);
  return cleaned || fallback;
}

export function routeFromFailure(err = {}, fallback = 'provider route') {
  if (typeof err === 'string') return safeRouteLabel(err, fallback);
  const candidates = [
    err?.route, err?.provider,
    ...(Array.isArray(err?.providerFailures) ? err.providerFailures : []),
    ...(Array.isArray(err?.attempts) ? err.attempts.filter((a) => a && !a.ok && !a.skipped).map((a) => a.provider) : []),
    ...(Array.isArray(err?.providerAttemptDetails) ? err.providerAttemptDetails : []),
  ].filter(Boolean).map(String);
  const first = candidates.find((v) => /^[A-Za-z0-9._/-]{1,80}$/.test(v));
  return safeRouteLabel(first || fallback, fallback);
}

function seconds(value, fallback = 0) {
  const ms = Number(value);
  if (Number.isFinite(ms) && ms > 0) return Math.max(1, Math.round(ms / 1000));
  return Math.max(0, Math.round(Number(fallback) || 0));
}

/** "provider busy, waiting on <route>" — congestion, never a code defect. */
export function formatProviderBusy(route, { waitedMs = 0, detail = '' } = {}) {
  const r = safeRouteLabel(route);
  const sec = seconds(waitedMs);
  const plain = `provider busy, waiting on ${r}${sec ? ` (${sec}s so far)` : ''} — the provider is busy; this is not a code defect.`;
  const tail = oneLine(detail, 180);
  return {
    category: 'provider_busy',
    code: 'PROVIDER_BUSY',
    route: r,
    plain,
    line: `${plain} Detail: category=provider_busy code=PROVIDER_BUSY route=${r}${tail ? ` · ${tail}` : ''}`,
  };
}

/** A 403 trial gate / daily cap resting a route: cooldown, not a code defect. */
export function formatRouteCooldown(route, { reason = '', until = '00:00 UTC', detail = '' } = {}) {
  const r = safeRouteLabel(route);
  const why = oneLine(reason, 180).replace(/^capped\s*(?::|—|-)?\s*/i, '') || 'daily cap or verification required';
  // A cap reason usually already names its reset time (e.g. "route rests
  // until 00:00 UTC"); do not print the same deadline twice in one line.
  const hasReset = new RegExp(`(?:rests|resets|until)\\s+${String(until).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`, 'i').test(why);
  // A prompt-size gate is per request, not a day cooldown; never invent
  // a 00:00 UTC rest for it. Other real caps keep the local cooldown line.
  const promptGate = /refuses prompts longer than|prompt[- ]size gate/i.test(why);
  const plain = `route cooling down (${r}): ${why}${hasReset || promptGate ? '' : `; on cooldown until ${until}`}.`;
  const tail = oneLine(detail, 180);
  return {
    category: 'provider_unavailable',
    code: 'PROVIDER_COOLDOWN',
    route: r,
    plain,
    line: `${plain} Detail: category=provider_unavailable code=PROVIDER_COOLDOWN route=${r}${tail ? ` · ${tail}` : ''}`,
  };
}

/** "provider unavailable (<route>): no answer after Ns" — provider-side only. */
export function formatProviderUnavailable(route, { elapsedMs = 0, detail = '' } = {}) {
  const r = safeRouteLabel(route);
  const sec = Math.max(1, seconds(elapsedMs, 0));
  const plain = `provider unavailable (${r}): no answer after ${sec}s — this is a provider or route problem, not a code defect.`;
  const tail = oneLine(detail, 180);
  return {
    category: 'provider_unavailable',
    code: 'PROVIDER_UNAVAILABLE',
    route: r,
    plain,
    line: `${plain} Detail: category=provider_unavailable code=PROVIDER_UNAVAILABLE route=${r}${tail ? ` · ${tail}` : ''}`,
  };
}

function moduleFromStack(stack, fallback = 'termux-code') {
  const text = String(stack ?? '');
  const patterns = [
    /(?:^|[\s(])(?:file:\/\/)?[^\s()]*\/(?:lib|bin)\/([a-z0-9._-]+\.mjs):\d+:\d+/i,
    /(?:^|[\s(])[^\s()]*\/(?:app|src)\/api\/[^\s()]*\/(route\.js):\d+:\d+/i,
  ];
  for (const re of patterns) {
    const m = re.exec(text);
    if (m?.[1]) return m[1].replace(/^.*\//, '').slice(0, 60);
  }
  return fallback;
}

/** Stable APP_* code for an app-side failure. */
export function appErrorCode(err, { kind = '', module = '' } = {}) {
  const explicit = typeof err?.appCode === 'string' ? err.appCode : '';
  if (/^APP_[A-Z_]+$/.test(explicit)) return explicit;
  const k = String(kind || '').toLowerCase();
  if (/malformed_tool|tool_call|unknown_tool|invalid_args/.test(k)) return APP_ERROR_CODES.TOOL_CALL;
  if (/module_not_found/.test(k)) return APP_ERROR_CODES.MODULE;
  if (/not_found|path|enoent|eacces|eperm|write_failed/.test(k)) return APP_ERROR_CODES.PATH;
  if (/syntax|parse|json_parse/.test(k)) return APP_ERROR_CODES.PARSE;
  const code = errorCode(err);
  if (code === 'JSON_PARSE') return APP_ERROR_CODES.PARSE;
  if (['ENOENT', 'ENOTDIR', 'EISDIR', 'EACCES', 'EPERM', 'EINVAL'].includes(code)) return APP_ERROR_CODES.PATH;
  if (code === 'ERR_MODULE_NOT_FOUND') return APP_ERROR_CODES.MODULE;
  const msg = String(err?.message ?? err ?? '');
  if (/invalid tool call|unknown tool|INVALID_ARGS|REPEAT_ERROR/i.test(msg)) return APP_ERROR_CODES.TOOL_CALL;
  if (/unexpected token|unexpected end of json|parse error|invalid json/i.test(msg) || err?.name === 'SyntaxError') return APP_ERROR_CODES.PARSE;
  if (/cannot find module|module not found/i.test(msg)) return APP_ERROR_CODES.MODULE;
  if (/no such file|not found|permission denied|EACCES|EPERM|ENOENT|outside the workspace|invalid path/i.test(msg)) return APP_ERROR_CODES.PATH;
  return APP_ERROR_CODES.INTERNAL;
}

function appPlainMessage(err, code) {
  let message = firstMessageLine(err);
  if (code === APP_ERROR_CODES.PATH || code === APP_ERROR_CODES.PARSE) {
    const explained = explainError(err);
    if (explained && !/^Something went wrong/i.test(explained) && !/^Unknown error/i.test(explained)) {
      message = oneLine(explained, 240);
    }
  }
  return message || 'unexpected internal failure';
}

/**
 * "app error in <module>: <message>" with stable code, plain line first.
 */
export function formatAppError(err, { module = '', code = '', kind = '', fallbackModule = 'termux-code' } = {}) {
  const mod = safeRouteLabel(module || moduleFromStack(err?.stack, fallbackModule), fallbackModule);
  const resolvedCode = code || appErrorCode(err, { kind, module: mod });
  const message = appPlainMessage(err, resolvedCode);
  const plain = `app error in ${mod}: ${message}`;
  return {
    category: 'app_error',
    code: resolvedCode,
    module: mod,
    route: null,
    plain,
    line: `${plain} Detail: category=app_error code=${resolvedCode} module=${mod}`,
  };
}

/** Configuration/catalogue lines stay configuration lines. */
export function formatRouteConfigured(text = '') {
  const body = oneLine(text, 300);
  const plain = `route configured: ${body || 'route entry is present'} — configuration only, not an inference run or a task success.`;
  return {
    category: 'route_configured',
    code: 'ROUTE_CONFIGURED',
    plain,
    line: `${plain} Detail: category=route_configured code=ROUTE_CONFIGURED`,
  };
}

/** Health lines stay route-health lines, never a task result. */
export function formatRouteHealth(route, status = 'unknown', { detail = '' } = {}) {
  const r = safeRouteLabel(route);
  const state = oneLine(status, 80) || 'unknown';
  const plain = `route health (${r}): ${state} — this tests the route endpoint only, not inference success or task completion.`;
  const tail = oneLine(detail, 160);
  return {
    category: 'route_health',
    code: 'ROUTE_HEALTH',
    route: r,
    plain,
    line: `${plain} Detail: category=route_health code=ROUTE_HEALTH route=${r}${tail ? ` · ${tail}` : ''}`,
  };
}

/** Inference success is separate from task completion. */
export function formatInferenceSuccess(route, { detail = '' } = {}) {
  const r = safeRouteLabel(route);
  const plain = `inference success (${r}): usable reply received — this does not mean the task is complete.`;
  const tail = oneLine(detail, 160);
  return {
    category: 'inference_success',
    code: 'INFERENCE_OK',
    route: r,
    plain,
    line: `${plain} Detail: category=inference_success code=INFERENCE_OK route=${r}${tail ? ` · ${tail}` : ''}`,
  };
}

/** Task completion line stays the completion state (verified/partial/etc.). */
export function formatTaskComplete(state, detail = '') {
  const s = oneLine(state, 40) || 'partial';
  const body = oneLine(detail, 200);
  const plain = `task complete: ${s}${body ? ` — ${body}` : ''}`;
  return { category: 'task_complete', code: `TASK_${s.toUpperCase()}`, plain, line: `${plain} Detail: category=task_complete code=TASK_${s.toUpperCase()}` };
}

/** Remove repeated stack-trace blocks from one message. One trace per failure. */
export function collapseDuplicateStacks(text) {
  let out = String(text ?? '');
  const marker = /\n\s+at\s+/;
  const first = marker.exec(out);
  if (!first) return out;
  const start = first.index;
  const trace = out.slice(start);
  const second = out.indexOf(trace, start + first[0].length);
  if (second !== -1) out = out.slice(0, second).trimEnd();
  // Also collapse an immediately repeated frame sequence and its repeated
  // error header (so one failure never shows two stack traces).
  const lines = out.split('\n');
  const headerKey = (lines.find((l) => l.trim()) || '').trim();
  const seenFrames = new Set();
  const kept = [];
  let inFrames = false;
  let dropped = 0;
  for (const line of lines) {
    if (/^\s+at\s+/.test(line)) {
      inFrames = true;
      const key = line.replace(/^\s+/, '');
      if (seenFrames.has(key)) { dropped += 1; continue; }
      seenFrames.add(key);
      kept.push(line);
      continue;
    }
    if (inFrames && line.trim() === '' && dropped > 0) continue;
    if (inFrames && headerKey && line.trim() === headerKey) { dropped += 1; continue; }
    kept.push(line);
  }
  return kept.join('\n').replace(/\n{3,}/g, '\n\n').trimEnd();
}

/** Redacted detail with exactly one stack trace for one failure. */
export function safeErrorDetail(err, { max = 8000 } = {}) {
  let raw;
  if (err && typeof err === 'object') {
    const message = redactAllSecrets(String(err.message ?? ''));
    const stack = typeof err.stack === 'string' ? redactAllSecrets(err.stack) : '';
    const first = message.split(/\r?\n/)[0];
    raw = stack && (stack.includes(first) || !message) ? stack : (message ? `${message}\n${stack}` : stack);
  } else {
    raw = redactAllSecrets(String(err ?? ''));
  }
  return collapseDuplicateStacks(raw).slice(0, max);
}

/** One plain run-error line with its own category and stable code. */
export function formatRunErrorEntry(entry = {}) {
  if (entry.plain) return oneLine(entry.plain, 700);
  if (entry.category === 'app_error') {
    const mod = safeRouteLabel(entry.module || entry.source || 'termux-code', 'termux-code');
    const code = entry.code || APP_ERROR_CODES.INTERNAL;
    return `app error in ${mod}: ${oneLine(entry.message || 'unexpected failure', 600)} (code ${code})`;
  }
  if (entry.category === 'provider_busy') {
    const r = safeRouteLabel(entry.route, 'provider route');
    return `provider busy, waiting on ${r} (code PROVIDER_BUSY)`;
  }
  if (entry.category === 'provider_unavailable') {
    const r = safeRouteLabel(entry.route, 'provider route');
    return `provider unavailable (${r}): no answer (code PROVIDER_UNAVAILABLE)`;
  }
  return oneLine(entry.message || entry.kind || 'failed', 600);
}

/** The real hint a failed tool call sent back (closest path / folder listing). */
function pathHintFromEntry(entry = {}) {
  const text = oneLine(entry.detail || entry.message || '', 1600);
  const patterns = [
    /Did you mean:[^.]*\.?/i,
    /[^.]*\bcontains:[^.]*\.?/i,
    /[^.]*\bdoes not exist either[^.]*\.?/i,
    /[^.]*\bis a file, not a folder[^.]*\.?/i,
  ];
  for (const re of patterns) {
    const hit = re.exec(text);
    if (hit) return oneLine(hit[0], 320);
  }
  return '';
}

/**
 * One plain user-facing problem for one open run error. A missing path names
 * the exact path it looked for, where it looked, and where a real path should
 * be; no truncated code/detail suffix, no raw stack.
 */
export function formatOpenProblem(entry = {}) {
  const e = typeof entry === 'string' ? { message: entry } : (entry || {});
  const tool = safeRouteLabel(e.tool || e.source || 'tool', 'tool');
  const msg = oneLine(e.message || '', 600);
  const target = oneLine(e.target || '', 320);
  const isPath = e.category === 'app_error' && (
    e.code === APP_ERROR_CODES.PATH ||
    /path not found|does not exist|no such file|not found|ENOENT|not a directory|is a directory/i.test(msg)
  );
  if (isPath) {
    const fromMsg = /\b(?:path|file|folder|directory)\s+"?([^"\s,;:]+)"?/i.exec(msg)?.[1] || '';
    const label = target || fromMsg;
    if (label) {
      const driveLike = /^[A-Za-z]\/[^/]/.test(label) || /^[A-Za-z]:[\\/]/.test(label);
      let line = `${tool} looked for path "${label}" inside the project folder, but it does not exist there`;
      line += driveLike
        ? ` — "${label}" looks like a drive-letter path; this project has no drive letters. Use a path relative to the project root instead, for example "bin/...", or run list_dir "." to see the real names`
        : ' — use a path relative to the project root, or run list_dir "." to see the real names';
      const hint = pathHintFromEntry(e);
      if (hint) line += `; ${hint}`;
      return oneLine(line, 900);
    }
  }
  if (e.category === 'app_error') return oneLine(`${tool} failed: ${msg || 'unknown error'}`, 800);
  // Provider identity is stable: route/elapsed seconds in the plain
  // text minted a new open error every slice, growing remaining and
  // rotating the fingerprint forever (phone loop 2026-12-24).
  if (e.category === 'provider_unavailable') return 'provider unavailable: no answer — a provider or route problem, not a code defect';
  if (e.category === 'provider_busy') return 'provider busy — the provider is busy; this is not a code defect';
  return oneLine(msg || `${tool} failed`, 800);
}

/** Collapse repeated unresolved errors into one distinct problem row with a count. */
export function collapseOpenProblems(entries = []) {
  const map = new Map();
  for (const raw of Array.isArray(entries) ? entries : []) {
    const entry = typeof raw === 'string' ? { message: raw } : (raw || {});
    const count = Math.max(1, Number(entry.count) || 1);
    const problem = entry.problem ? oneLine(entry.problem, 900) : formatOpenProblem(entry);
    const provider = /^provider_/.test(entry.category || '');
    const key = provider
      ? `provider|${entry.category}|${entry.code || ''}`
      : [
        entry.category || '', entry.kind || '', entry.code || '',
        entry.tool || entry.source || '', oneLine(entry.target || '', 320),
        problem.toLowerCase().replace(/\d+(?:\.\d+)?s?\b/g, '#'),
      ].join('|');
    const hit = map.get(key);
    if (hit) hit.count += count;
    else map.set(key, { ...entry, problem, count });
  }
  return [...map.values()];
}
