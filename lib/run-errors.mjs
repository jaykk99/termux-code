/**
 * Run error scanner.
 *
 * Every run collects its own failure signals (failed commands, Error: output,
 * stack traces, command not found, syntax errors, failed tests, provider or
 * route errors, malformed tool calls, guard repairs, failed writes), classifies
 * each as fixed by retry, unresolved, or harmless warning, writes
 * `.termux-code/runs/<runId>/errors.json`, appends plain lines to
 * `.termux-code/logs/errors.log`, and gives the report a short plain summary.
 *
 * Open errors block "complete and verified". Raw provider bodies and stack
 * traces stay in the model/log detail, never on stdout.
 */
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { redactAllSecrets } from './secret-guard.mjs';
import { APP_ERROR_CODES, appErrorCode, collapseDuplicateStacks, collapseOpenProblems, formatAppError, formatOpenProblem, formatProviderBusy, formatProviderUnavailable, formatRunErrorEntry, routeFromFailure, safeRouteLabel } from './error-clarity.mjs';

const ERROR_RE = /\b(?:Error:|TypeError:|ReferenceError:|SyntaxError:|AssertionError:|command not found|not found|no such file|ENOENT|EACCES|EPERM|permission denied|cannot find module|unexpected token|syntax check failed|parse error|invalid syntax|test failed|failing tests|not ok \d+|exit [1-9]\d*|timed out|invalid arguments|unknown tool)\b/i;
const WARNING_RE = /\b(?:warning|deprecated|experimentalwarning)\b/i;
const STACK_RE = /\n\s*at\s+(?:async\s+)?[^\n]+\s*\((?:[^)]+)\)/;
const PROVIDER_RE = /\b(?:provider|failover|upstream|rate limit|quota|429|502|503|504|ETIMEDOUT|ECONNRESET|socket hang up)\b/i;

const cleanLine = (v, max = 220) => String(v ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ')
  .replace(/\s+/g, ' ').trim().slice(0, max);

/** First meaningful, secret-redacted error line. Never a stack trace. */
export function plainErrorLine(text, fallback = 'tool failed') {
  const redacted = redactAllSecrets(String(text ?? ''));
  const lines = redacted.split(/\r?\n/).map((l) => l.trim())
    .filter((l) => l && !/^\s*at\s+/.test(l) && !/^Traceback\b/.test(l));
  const hit = lines.find((l) => ERROR_RE.test(l) || /\b(?:error|failed|invalid|denied|not found)\b/i.test(l)) || lines[0];
  return cleanLine(hit || fallback, 700) || fallback;
}

function targetOf(args = {}) {
  return String(args?.path ?? args?.file ?? args?.file_path ?? args?.command ?? args?.url ?? args?.query ?? args?.pattern ?? args?.action ?? '').slice(0, 200);
}

function keyFor(name, args, explicitKey = '') {
  return explicitKey || `${name || 'tool'}|${targetOf(args)}`;
}

/**
 * Pure scan of one tool result. Returns zero or more signals:
 * { kind, source, tool, target, key, message, detail, harmless }.
 */
export function scanErrorSignals({ name = 'tool', args = {}, result = '', ok = true, held = false, policyRefusal = false } = {}) {
  const text = String(result ?? '');
  if (!text.trim()) return [];
  // A background command handed to the process tool is a successful
  // handoff, not a failure. The started server's later output can contain
  // HTTP "Not Found" text that used to trip ERROR_RE and stay open,
  // blocking an otherwise verified finish (live round-7 c1).
  if (/^\[bash\] Background command rerouted to the process tool/.test(text) &&
      !/^exit [1-9]\d*\r?(?:\n|$)/m.test(text)) {
    return [{
      kind: 'guard_repair', source: name || 'tool', tool: name, target: targetOf(args), key: keyFor(name, args),
      category: 'task_failure', code: 'GUARD_REPAIR', module: null, route: null,
      plain: 'background command handed to the process tool',
      message: 'background command handed to the process tool',
      detail: text.slice(0, 4000),
      harmless: true, harmless_reason: 'process handoff, not a failure',
    }];
  }
  const target = targetOf(args);
  const key = keyFor(name, args);
  const make = (kind, extra = {}) => {
    const appKinds = new Set(['malformed_tool_call', 'not_found', 'syntax_error', 'write_failed']);
    const isApp = appKinds.has(kind);
    const appCode = isApp ? appErrorCode({ message: text }, { kind }) : null;
    const message = plainErrorLine(text, `${name || 'tool'} failed`);
    const mod = name || 'tools';
    const friendly = message
      .replace(/^REPEAT_ERROR:\s*/, 'repeated call was not run again: ')
      .replace(/^INVALID_ARGS:\s*/, 'invalid tool arguments: ')
      .replace(/^UNKNOWN_TOOL:\s*/, 'unknown tool: ')
      .replace(/^(?:list_dir|read_file|read_files|read_range|write_file|append_file|edit_file|multi_edit|apply_patch|grep|glob):\s*/i, '');
    const pathIssue = appCode === APP_ERROR_CODES.PATH
      && /ENOENT|no such file|not found|not a directory|is a directory|EACCES|EPERM|permission denied/i.test(message);
    // Keep the real cause and hint from the tool result; the old line threw
    // them away and printed only `path not found: <target>`, which lost the
    // "where it should be" part and the folder listing. Path errors are
    // reported as tool failures, not as internal app bugs.
    // Keep the plain path line free of raw tool jargon ("File not found
    // (ENOENT)") while preserving the real path, cause and next step.
    const friendlyPath = friendly
      .replace(/^File not found \(ENOENT\):\s*[^.]*\.\s*/i, '')
      .replace(/\b(?:ENOENT|EACCES|EPERM)\b:?\s*/gi, '')
      .trim();
    const plain = isApp
      ? pathIssue
        ? `path not found in ${mod}: ${target ? `"${target}" does not exist in the project folder` : 'the path does not exist'}${friendlyPath ? ` — ${friendlyPath}` : ''}`
        : `${mod} failed: ${friendly}`
      : undefined;
    return {
      kind,
      source: name || 'tool',
      tool: name,
      target,
      key,
      category: isApp ? 'app_error' : kind === 'provider_error' ? 'provider_unavailable' : 'task_failure',
      code: appCode || (kind === 'provider_error' ? 'PROVIDER_UNAVAILABLE' : kind.toUpperCase()),
      module: isApp ? mod : null,
      route: null,
      ...(plain ? { plain } : {}),
      message,
      detail: collapseDuplicateStacks(redactAllSecrets(text)).slice(0, 4000),
      harmless: false,
      ...extra,
    };
  };
  if (held) {
    // A durable-resume redirect is a guard, not a run error: the landed file
    // stays intact and the model is sent to the next unfinished module.
    if (/^BIG_BUILD_RESUME:/.test(text)) return [];
    if (/^(?:INVALID_ARGS|UNKNOWN_TOOL|REPEAT_ERROR)\b|invalid arguments|unknown tool/i.test(text)) {
      return [make(/^UNKNOWN_TOOL|unknown tool/i.test(text) ? 'malformed_tool_call' : 'malformed_tool_call')];
    }
    if (policyRefusal) return [make('guard_repair', { message: plainErrorLine(text, 'policy refusal'), harmless: true, harmless_reason: 'policy guard, not a tool failure' })];
    // A repeated-edit guard that held the call did its job; nothing failed.
    // Keeping it as an open error blocked verified finish on a task whose
    // deliverables were already complete and made auto-continue loop.
    // Extra-tool discipline held an unrequested call; the guard did
    // its job and the asked-for calls ran. Not an open error.
    if (/^EXTRA_TOOL_DROPPED:/.test(text)) {
      return [make('guard_repair', { message: 'extra unrequested tool call dropped; nothing ran', harmless: true, harmless_reason: 'tool-discipline guard, not a tool failure' })];
    }
    if (/^\[Repeated edits\]/.test(text)) {
      return [make('guard_repair', { message: 'repeated edit held; nothing ran', harmless: true, harmless_reason: 'repeated-edit guard, not a tool failure' })];
    }
    // A split batch queues the rest for the next step on purpose. The
    // placeholder is not a failure and must not become an open error that
    // blocks verified finish or triggers auto-continue (live round-11 t2).
    if (/^Queued: this batch was split for safety\b/.test(text)) {
      return [make('guard_repair', { message: 'split-batch call queued for the next step; nothing failed', harmless: true, harmless_reason: 'batch split guard, not a tool failure' })];
    }
    return [make('guard_repair')];
  }
  const writeTool = ['write_file', 'append_file', 'edit_file', 'multi_edit', 'apply_patch'].includes(name);
  if (writeTool && ok && /^(?:Wrote|Appended|Edited|Patched|Updated)\b/i.test(text.trim())) {
    // A successful write result includes a unified diff of the written code.
    // Code can legitimately contain "ENOENT", "not found" or "error:" in
    // catch blocks; scanning the diff turned successful writes into open
    // APP_PATH_ERROR entries and blocked verified finish.
    if (/Looks incomplete\b/i.test(text)) {
      return [make('warning', { message: plainErrorLine('Looks incomplete', 'written file looks incomplete'), harmless: true, harmless_reason: 'write warning; syntax check decides' })];
    }
    return [];
  }
  const shell = name === 'bash' || name === 'run_tests';
  const exitMatch = /^exit ([1-9]\d*)\r?(?:\n|$)/.exec(text);
  const looksError = !ok || Boolean(exitMatch) || ERROR_RE.test(text) || STACK_RE.test(text);
  if (looksError) {
    let kind = shell ? 'command_failed' : 'tool_failed';
    if (/^Command timed out|timed out/i.test(text)) kind = 'command_timeout';
    else if (/command not found|ENOENT|no such file or directory|not found/i.test(text)) kind = 'not_found';
    else if (/invalid arguments|unknown tool/i.test(text)) kind = 'malformed_tool_call';
    else if (/EACCES|EPERM|permission denied/i.test(text)) kind = kind === 'tool_failed' ? 'write_failed' : kind;
    else if (/syntaxerror|unexpected token|syntax check failed|parse error|invalid syntax/i.test(text)) kind = 'syntax_error';
    else if (/test failed|failing tests|not ok \d+|assertionerror/i.test(text)) kind = 'test_failed';
    else if (PROVIDER_RE.test(text) && !shell && name === 'provider') kind = 'provider_error';
    return [make(kind)];
  }
  if (WARNING_RE.test(text) && /(?:^|\n)\s*(?:warning|deprecat\w*)/i.test(text)) {
    return [make('warning', { harmless: true, harmless_reason: 'warning only' })];
  }
  return [];
}

/** Classify a final record; explicit status wins, open failures stay unresolved. */
export function classifyError(entry = {}) {
  if (entry.status) return entry.status;
  if (entry.harmless) return 'harmless_warning';
  if (entry.recovered) return 'fixed_by_retry';
  return 'unresolved';
}

export function createRunErrorLog({ runId = null, root = null, now = () => Date.now() } = {}) {
  const id = String(runId || `run-${new Date(now()).toISOString().replace(/[-:.TZ]/g, '').slice(0, 14)}-${randomUUID().slice(0, 8)}`);
  const entries = [];
  const byKey = new Map();
  let seq = 0;
  let written = null;

  const resolveEntry = (entry, status) => {
    if (!entry || entry.status === status) return entry;
    entry.status = status;
    entry.resolvedAt = new Date(now()).toISOString();
    return entry;
  };

  const record = (signal = {}) => {
    seq += 1;
    const kind = signal.kind || 'error';
    const isApp = signal.category === 'app_error' || kind === 'internal_error' || kind === 'malformed_tool_call'
      || kind === 'not_found' || kind === 'syntax_error' || kind === 'write_failed';
    const category = signal.category || (isApp ? 'app_error'
      : kind === 'provider_wait_limit' || kind === 'provider_error' ? 'provider_unavailable'
        : signal.harmless ? 'warning' : 'task_failure');
    const moduleName = signal.module || (isApp ? (signal.tool || signal.source || 'termux-code') : null);
    const code = signal.code || (isApp ? appErrorCode({ message: signal.message || signal.detail }, { kind })
      : category === 'provider_unavailable' ? 'PROVIDER_UNAVAILABLE' : kind.toUpperCase());
    const route = signal.route ? safeRouteLabel(signal.route) : null;
    const entry = {
      id: `e${seq}`,
      at: new Date(now()).toISOString(),
      kind,
      category,
      code,
      module: moduleName,
      route,
      source: signal.source || signal.tool || 'run',
      tool: signal.tool || null,
      target: cleanLine(signal.target || '', 320),
      key: signal.key || null,
      plain: cleanLine(signal.plain || '', 800),
      message: cleanLine(signal.message || 'error', 700),
      detail: collapseDuplicateStacks(redactAllSecrets(String(signal.detail ?? signal.message ?? ''))).slice(0, 4000),
      status: signal.harmless ? 'harmless_warning' : 'unresolved',
      recovered: false,
      harmless: signal.harmless === true,
      ...(signal.harmless_reason ? { harmless_reason: signal.harmless_reason } : {}),
    };
    if (!entry.plain && entry.category === 'app_error') entry.plain = cleanLine(formatAppError({ message: entry.message, stack: '' }, { module: entry.module, code: entry.code }).line, 700);
    entries.push(entry);
    if (entry.key && entry.status === 'unresolved') {
      if (!byKey.has(entry.key)) byKey.set(entry.key, []);
      byKey.get(entry.key).push(entry);
    }
    return entry;
  };

  /** A later successful call with the same tool/target fixes earlier failures. */
  const recoverKey = (key) => {
    if (!key) return 0;
    const list = byKey.get(key) || [];
    let n = 0;
    for (const entry of list) {
      if (entry.status === 'unresolved') { resolveEntry(entry, 'fixed_by_retry'); entry.recovered = true; n += 1; }
    }
    return n;
  };

  const recover = (match = 'provider') => {
    let n = 0;
    for (const entry of entries) {
      if (entry.status !== 'unresolved') continue;
      const hit = typeof match === 'function' ? match(entry)
        : match === 'provider' ? (entry.kind === 'provider_error' || entry.source === 'provider' || entry.kind === 'provider_wait_limit')
          : entry.kind === match || entry.source === match || entry.tool === match;
      if (hit) { resolveEntry(entry, 'fixed_by_retry'); entry.recovered = true; n += 1; }
    }
    return n;
  };

  const observeToolCall = ({ name = 'tool', args = {}, result = '', ok = true, held = false, policyRefusal = false } = {}) => {
    const signals = scanErrorSignals({ name, args, result, ok, held, policyRefusal });
    const key = keyFor(name, args);
    const recorded = signals.map(record);
    if (ok && !signals.length) {
      recoverKey(key);
      const shell = name === 'bash' || name === 'run_tests';
      const write = ['write_file', 'append_file', 'edit_file', 'multi_edit', 'apply_patch'].includes(name);
      const target = targetOf(args);
      // A later success means the model recovered from the earlier attempt.
      if (shell) recover((e) => e.tool === 'bash' || e.tool === 'run_tests' || ['command_failed', 'test_failed', 'syntax_error'].includes(e.kind));
      if (write) {
        recover((e) => ['read_file', 'read_files', 'read_range'].includes(e.tool) && ['not_found', 'tool_failed'].includes(e.kind));
        // A failed write/edit to the same path is fixed by a later successful
        // write/edit of any kind on that path (e.g. write_file failed "has not
        // been read", then read_files + multi_edit landed it).
        if (target) {
          recover((e) => e.tool !== name && ['write_file', 'append_file', 'edit_file', 'multi_edit', 'apply_patch'].includes(e.tool)
            && e.target === target && ['write_failed', 'tool_failed', 'not_found'].includes(e.kind));
        }
      }
      if (!held) recover((e) => e.kind === 'guard_repair' || e.kind === 'malformed_tool_call');
    }
    return recorded;
  };

  const observeProvider = (err, { source = 'provider', tool = null, key = 'provider', route = '', elapsedMs = 0, busy = false } = {}) => {
    const name = err?.name || 'ProviderError';
    const r = safeRouteLabel(route || routeFromFailure(err), 'provider route');
    const waitLimit = /ProviderWaitLimit/i.test(name);
    const isBusy = busy || /ProviderWaitLimit/i.test(name) || /busy|queue|rate.?limit|429/i.test(String(err?.message || ''));
    const formatted = isBusy
      ? formatProviderBusy(r, { waitedMs: elapsedMs })
      : formatProviderUnavailable(r, { elapsedMs: elapsedMs || err?.elapsedMs || 0 });
    const attemptText = Array.isArray(err?.attempts)
      ? err.attempts.map((a) => `${a.provider || '?'}/${a.modelId || a.model || '?'} status=${a.status ?? '?'} ${String(a.error || a.message || '').replace(/\s+/g, ' ').slice(0, 300)}`).join('; ')
      : '';
    const detail = [err?.stack || err?.message || String(err), attemptText ? `attempts: ${attemptText}` : ''].filter(Boolean).join(' | ');
    return record({
      kind: waitLimit ? 'provider_wait_limit' : 'provider_error',
      category: isBusy ? 'provider_busy' : 'provider_unavailable',
      code: isBusy ? 'PROVIDER_BUSY' : 'PROVIDER_UNAVAILABLE',
      module: null,
      route: r,
      source, tool, key,
      plain: formatted.line,
      message: formatted.plain,
      detail,
    });
  };

  const plainKind = (kind) => ({
    not_found: 'path not found', command_failed: 'command failed', command_timeout: 'command timed out',
    test_failed: 'test failed', syntax_error: 'syntax error', write_failed: 'write failed',
    tool_failed: 'tool call failed', malformed_tool_call: 'tool call needed repair',
    guard_repair: 'tool call was held and repaired', provider_error: 'provider request failed',
    provider_wait_limit: 'provider wait limit', warning: 'warning only',
  }[kind] || 'failed');
  const plainSubject = (e) => {
    const who = e.tool || e.source || 'run';
    return e.target ? `${who} (${e.target})` : who;
  };
  const plainEntry = (e) => {
    if (e.category === 'app_error') return formatRunErrorEntry(e);
    if (e.category === 'provider_busy' || e.category === 'provider_unavailable') {
      return formatRunErrorEntry(e);
    }
    return `${plainSubject(e)}: ${plainKind(e.kind)}`;
  };

  const summaryData = () => {
    for (const entry of entries) entry.status = classifyError(entry);
    const fixed = entries.filter((e) => e.status === 'fixed_by_retry');
    const open = entries.filter((e) => e.status === 'unresolved');
    const harmless = entries.filter((e) => e.status === 'harmless_warning');
    // One distinct row per real problem; repeated identical failures carry
    // their count instead of repeating the same line many times.
    const distinctOpen = collapseOpenProblems(open);
    const row = (e) => ({
      id: e.id, kind: e.kind, category: e.category, code: e.code, module: e.module,
      route: e.route, source: e.source, tool: e.tool, target: e.target,
      count: e.count || 1,
      problem: e.problem || formatOpenProblem(e),
      message: plainEntry(e) + ((e.count || 1) > 1 ? ` (×${e.count})` : ''),
    });
    return {
      total: entries.length,
      fixed: fixed.length,
      unresolved: open.length,
      distinctOpen: distinctOpen.length,
      harmless: harmless.length,
      // Plain labels only: raw tool/provider text and stack traces stay in
      // errors.json and errors.log, never on stdout.
      fixedMessages: fixed.map(plainEntry),
      openMessages: distinctOpen.map(row),
      open: distinctOpen.map(row),
    };
  };

  const write = async (targetRoot = root) => {
    const summary = summaryData();
    const data = {
      runId: id,
      startedAt: new Date(now()).toISOString(),
      finishedAt: new Date(now()).toISOString(),
      summary: { total: summary.total, fixedByRetry: summary.fixed, unresolved: summary.unresolved, harmlessWarnings: summary.harmless },
      errors: entries.map((e) => ({ ...e, status: classifyError(e) })),
    };
    if (targetRoot && !written) {
      try {
        const workspace = path.resolve(targetRoot);
        const runDir = path.join(workspace, '.termux-code', 'runs', id);
        const logDir = path.join(workspace, '.termux-code', 'logs');
        await fs.mkdir(runDir, { recursive: true, mode: 0o700 });
        await fs.mkdir(logDir, { recursive: true, mode: 0o700 });
        const file = path.join(runDir, 'errors.json');
        await fs.writeFile(file, JSON.stringify(data, null, 2) + '\n', { encoding: 'utf8', mode: 0o600 });
        const lines = entries.map((e) => {
          const detail = String(e.detail ?? '').replace(/\s+/g, ' ').slice(0, 500);
          const meta = `category=${e.category || 'error'} code=${e.code || 'ERROR'}${e.module ? ` module=${e.module}` : ''}${e.route ? ` route=${e.route}` : ''}`;
          return `${e.at} [run-errors ${id}] ${classifyError(e)} ${e.kind} ${e.source || ''}${e.tool ? `/${e.tool}` : ''}: ${e.message} [${meta}]${detail && detail !== e.message ? ` | ${detail}` : ''}`;
        });
        if (lines.length) await fs.appendFile(path.join(logDir, 'errors.log'), lines.join('\n') + '\n', 'utf8');
        written = { file, log: path.join(logDir, 'errors.log'), runId: id };
      } catch { /* error logging must never break the run */ }
    }
    return { ...summary, ...(written || {}) };
  };

  return {
    runId: id,
    get entries() { return entries; },
    record,
    recover,
    recoverKey,
    observeToolCall,
    observeProvider,
    summary: summaryData,
    write,
    get written() { return written; },
  };
}

/** Short plain summary for the final report. No raw stack or provider text. */
export function formatRunErrorSummary(summary = {}) {
  const total = Number(summary.total || 0);
  const fixed = Number(summary.fixed ?? summary.fixedByRetry ?? 0);
  const unresolved = Number(summary.unresolved ?? 0);
  const harmless = Number(summary.harmless ?? summary.harmlessWarnings ?? 0);
  const lines = [`Error scan: ${total} error${total === 1 ? '' : 's'} found · ${fixed} fixed by retry · ${unresolved} open · ${harmless} harmless warning${harmless === 1 ? '' : 's'}.`];
  if (fixed) lines.push(`Fixed by retry: ${(summary.fixedMessages || []).slice(0, 4).map((m) => cleanLine(m, 400)).join('; ') || `${fixed} recovered`}.`);
  if (unresolved) {
    const open = summary.open || summary.openMessages || [];
    const collapsed = collapseOpenProblems(open);
    lines.push(`Still open: ${collapsed.slice(0, 4).map((e) => cleanLine(e?.problem || e?.message || e, 700) + ((e?.count || 1) > 1 ? ` (×${e.count})` : '')).join('; ') || `${unresolved} unresolved`}.`);
  }
  return lines.join('\n');
}
