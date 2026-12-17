/**
 * Live narration for a working turn.
 *
 * The CLI used to go quiet in exactly the places a person most needs a
 * sign of life: a provider queue, a chain walk, a long tool, a check.
 * This module is the one place that turns those phases into short plain
 * lines. On a TTY the current status redraws in place; anywhere else it
 * becomes throttled plain lines on stderr, so stdout stays parseable in
 * one-shot and JSON modes.
 *
 * Every string that reaches the screen passes through
 * sanitizeNarrationText(). Status lines name the work, never the payload:
 * no keys, no bearer tokens, no raw malformed model output, no URL query
 * strings.
 */

const FRAMES = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏'];
const OFF_WORDS = /^(0|off|false|no|quiet)$/i;
const ON_WORDS = /^(1|on|true|yes)$/i;

/** Redact secrets and flatten a value into one safe status fragment. */
export function sanitizeNarrationText(value, { max = 140 } = {}) {
  let text = String(value ?? '')
    .replace(/\x1b\[[0-9;]*m/g, '')
    .replace(/[\u0000-\u001f\u007f]/g, ' ');
  text = text
    .replace(/\bAuthorization\s*:\s*(?:Bearer|Basic)\s+\S+/gi, 'Authorization: [redacted]')
    .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/g, 'Bearer [redacted]')
    .replace(/--(api[-_]?key|access[-_]?code|token|secret|password|passwd)\s+\S+/gi, '--$1 [redacted]')
    .replace(/\b(api[_-]?key|access[_-]?code|auth[_-]?token|token|secret|password|passwd|private[_-]?key)\s*[:=]\s*("[^"]*"|'[^']*'|\S+)/gi, '$1=[redacted]')
    .replace(/\b(?:sk|pk|rk)-[A-Za-z0-9_-]{12,}\b/g, '[redacted]')
    .replace(/\bgh[pousr]_[A-Za-z0-9_]{20,}\b/g, '[redacted]')
    .replace(/\bgithub_pat_[A-Za-z0-9_]{20,}\b/g, '[redacted]')
    .replace(/\bxox[baprs]-[A-Za-z0-9-]{10,}\b/g, '[redacted]')
    .replace(/\bAKIA[0-9A-Z]{16}\b/g, '[redacted]')
    .replace(/\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g, '[redacted]')
    .replace(/\b[0-9a-f]{40,}\b/gi, '[redacted]')
    .replace(/\s+/g, ' ')
    .trim();
  const limit = Math.max(8, Number(max) || 140);
  if (text.length > limit) text = text.slice(0, limit - 1).trimEnd() + '…';
  return text;
}

/** 7s, 1m05s, 1h02m — short enough for a phone status line. */
export function formatElapsed(ms) {
  const seconds = Math.max(0, Math.floor((Number(ms) || 0) / 1000));
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m${String(seconds % 60).padStart(2, '0')}s`;
  const hours = Math.floor(minutes / 60);
  return `${hours}h${String(minutes % 60).padStart(2, '0')}m`;
}

/**
 * Is narration on? Default yes: Rocket asked for more sign of life, not
 * less. --quiet / /quiet, config `quiet: true` or `narration: false`, and
 * TERMUX_CODE_NARRATION=off / TERMUX_CODE_QUIET=1 turn it down. Sub-agent
 * and autopilot-cycle turns stay quiet either way; the parent reports.
 */
export function narrationEnabled({
  quiet = false,
  config = {},
  env = process.env,
  isSubagent = false,
  suppressSummary = false,
  autopilot = false,
} = {}) {
  if (isSubagent || suppressSummary || autopilot) return false;
  if (quiet) return false;
  const envNarration = typeof env?.TERMUX_CODE_NARRATION === 'string'
    ? env.TERMUX_CODE_NARRATION.trim() : '';
  if (envNarration) {
    if (OFF_WORDS.test(envNarration)) return false;
    if (ON_WORDS.test(envNarration)) return true;
  }
  const envQuiet = typeof env?.TERMUX_CODE_QUIET === 'string'
    ? env.TERMUX_CODE_QUIET.trim() : '';
  if (envQuiet && ON_WORDS.test(envQuiet)) return false;
  if (config?.quiet === true || config?.narration === false) return false;
  return true;
}

/** Host and path only: query strings and userinfo never reach the screen. */
export function safeUrlLabel(value, { max = 100 } = {}) {
  const raw = String(value ?? '').trim();
  if (!raw) return '';
  try {
    const url = new URL(raw);
    const path = url.pathname && url.pathname !== '/' ? url.pathname : '';
    return sanitizeNarrationText(url.host + path, { max });
  } catch {
    return sanitizeNarrationText(raw.split(/[?#]/)[0], { max });
  }
}

function safePath(value, max = 100) {
  return sanitizeNarrationText(value, { max });
}

function safeCommand(value, max = 110) {
  return sanitizeNarrationText(value, { max });
}

const CHECK_COMMAND = /\b(?:test|tests|check|lint|typecheck|build|verify|ci)\b/i;

/**
 * One plain-words line for a tool call: what it is doing and the safe
 * target. Prompts, file contents and raw argument payloads are never
 * included.
 */
export function describeToolCall(call = {}) {
  const name = sanitizeNarrationText(call.name || 'tool', { max: 60 }) || 'tool';
  const args = call.args && typeof call.args === 'object' ? call.args : {};
  const path = args.path || args.file || args.filename || '';
  switch (name) {
    case 'web_search':
      return `Researching: ${sanitizeNarrationText(args.query || 'the web', { max: 90 })}`;
    case 'fetch_url':
      return `Reading ${safeUrlLabel(args.url) || 'a web page'}`;
    case 'read_file':
    case 'read_range':
      return `Reading ${safePath(path || 'a file')}`;
    case 'read_files': {
      const paths = Array.isArray(args.paths) ? args.paths : [];
      return paths.length > 1
        ? `Reading ${paths.length} files`
        : `Reading ${safePath(paths[0] || path || 'a file')}`;
    }
    case 'list_dir':
      return `Looking in ${safePath(path || '.')}`;
    case 'grep':
      return `Searching code for ${sanitizeNarrationText(args.pattern || 'a pattern', { max: 80 })}`;
    case 'glob':
      return `Finding files matching ${sanitizeNarrationText(args.pattern || 'a pattern', { max: 80 })}`;
    case 'outline':
    case 'project_map':
    case 'repo_map':
      return `Mapping ${safePath(path || 'the project')}`;
    case 'write_file':
      return `Writing ${safePath(path || 'a file')}`;
    case 'edit_file':
    case 'multi_edit':
    case 'apply_patch':
      return `Editing ${safePath(path || 'a file')}`;
    case 'bash': {
      const command = safeCommand(args.command || '');
      if (!command) return 'Running a shell command';
      return CHECK_COMMAND.test(command)
        ? `Running check: ${command}`
        : `Running command: ${command}`;
    }
    case 'run_tests':
      return `Running check: ${safeCommand(args.command || 'project check')}`;
    case 'process': {
      const action = sanitizeNarrationText(args.action || 'run', { max: 24 }).toLowerCase();
      if (action === 'start') return `Starting background process: ${safeCommand(args.command || 'command')}`;
      if (action === 'stop') return 'Stopping a background process';
      if (action === 'status' || action === 'list') return 'Checking background processes';
      return `Running process ${action}`;
    }
    case 'todo':
    case 'todo_write':
      return 'Updating the plan';
    case 'task':
      return 'Delegating a side task';
    case 'recon_anything': {
      const action = sanitizeNarrationText(args.action || 'scan', { max: 32 });
      const target = args.url ? safeUrlLabel(args.url) : sanitizeNarrationText(args.target || '', { max: 80 });
      return `Running recon ${action}${target ? `: ${target}` : ''}`;
    }
    case 'browser': {
      const action = sanitizeNarrationText(args.action || 'open', { max: 32 });
      const target = args.url ? safeUrlLabel(args.url) : '';
      return `Using the browser: ${action}${target ? ` ${target}` : ''}`;
    }
    default: {
      if (path) return `Running ${name}: ${safePath(path)}`;
      if (args.url) return `Running ${name}: ${safeUrlLabel(args.url)}`;
      if (args.query) return `Running ${name}: ${sanitizeNarrationText(args.query, { max: 80 })}`;
      if (args.command) return `Running ${name}: ${safeCommand(args.command, 90)}`;
      return `Running ${name}`;
    }
  }
}

/**
 * Plan progress in one line. Accepts todo_write items
 * ({content, status}) and the older plan steps ({text, done}).
 */
export function planProgressText(items = []) {
  const list = Array.isArray(items) ? items.filter(Boolean) : [];
  if (!list.length) return '';
  const done = list.filter((item) => item.done === true || item.status === 'completed').length;
  const blocked = list.filter((item) => item.status === 'blocked').length;
  const current = list.find((item) => item.status === 'in_progress')
    || list.find((item) => !(item.done === true || item.status === 'completed' || item.status === 'blocked'));
  const label = current
    ? sanitizeNarrationText(current.content || current.text || '', { max: 80 })
    : '';
  const bits = [`Plan: ${done} of ${list.length} done`];
  if (blocked) bits.push(`${blocked} blocked`);
  if (label) bits.push(`now: ${label}`);
  else if (done === list.length) bits.push('all parts done');
  return bits.join(' · ');
}

/**
 * The live status controller.
 *
 * start/update set the current phase. note() prints a phase-change line
 * at once. On a TTY the status redraws in place a few times a second;
 * off a TTY the first status line waits a beat (fast phases stay quiet,
 * the tool header already named them) and then repeats on the heartbeat
 * while the phase is still running. Nothing here writes to stdout.
 */
export function createNarration({
  enabled = true,
  stream = process.stderr,
  isTTY = stream?.isTTY === true,
  heartbeatMs = 5_000,
  initialDelayMs = null,
  now = Date.now,
  setTimeoutFn = setTimeout,
  clearTimeoutFn = clearTimeout,
  setIntervalFn = setInterval,
  clearIntervalFn = clearInterval,
} = {}) {
  let on = enabled !== false;
  let active = false;
  let label = '';
  let detail = '';
  let startedAt = 0;
  let frame = 0;
  let initialTimer = null;
  let heartbeatTimer = null;
  let redrawTimer = null;
  let lastNote = '';
  let lastNoteAt = 0;

  const write = (text) => {
    try { stream?.write?.(text); } catch { /* narration never breaks work */ }
  };
  const clearTimers = () => {
    if (initialTimer !== null) clearTimeoutFn(initialTimer);
    if (heartbeatTimer !== null) clearIntervalFn(heartbeatTimer);
    if (redrawTimer !== null) clearIntervalFn(redrawTimer);
    initialTimer = null;
    heartbeatTimer = null;
    redrawTimer = null;
  };
  const statusText = () => {
    const elapsed = formatElapsed(now() - startedAt);
    return [label, elapsed, detail].filter(Boolean).join(' · ');
  };
  const drawTty = () => {
    if (!active || !isTTY) return;
    const cols = Math.max(24, Number(stream?.columns) || 80);
    const hint = cols >= 56 ? ' · ctrl-c to stop' : '';
    const plain = `${FRAMES[frame++ % FRAMES.length]} ${statusText()}${hint}`;
    const clipped = plain.length > cols - 1 ? plain.slice(0, cols - 2) + '…' : plain;
    write(`\r\x1b[2K\x1b[2m${clipped}\x1b[0m`);
  };
  const printWaitLine = () => {
    if (!active || isTTY) return;
    write(`  [wait] ${statusText()} · ctrl-c to stop\n`);
  };
  const schedule = () => {
    clearTimers();
    if (!on || !active) return;
    if (isTTY) {
      drawTty();
      redrawTimer = setIntervalFn(drawTty, 250);
      redrawTimer?.unref?.();
      return;
    }
    const beat = Number(heartbeatMs) > 0 ? Number(heartbeatMs) : 0;
    if (!beat) return;
    const initial = initialDelayMs === null || initialDelayMs === undefined
      ? Math.min(1_500, beat)
      : Math.max(0, Number(initialDelayMs) || 0);
    initialTimer = setTimeoutFn(() => {
      initialTimer = null;
      printWaitLine();
      heartbeatTimer = setIntervalFn(printWaitLine, beat);
      heartbeatTimer?.unref?.();
    }, initial);
    initialTimer?.unref?.();
  };

  const controller = {
    isEnabled: () => on,
    isActive: () => active,
    current: () => (active ? { label, detail, startedAt } : null),
    setEnabled(next) {
      on = next !== false;
      if (!on) controller.stop();
    },
    start(nextLabel, nextDetail = '') {
      if (!on) return controller;
      const cleanLabel = sanitizeNarrationText(nextLabel, { max: 120 }) || 'Working';
      const cleanDetail = sanitizeNarrationText(nextDetail, { max: 140 });
      if (!active || cleanLabel !== label) startedAt = now();
      active = true;
      label = cleanLabel;
      detail = cleanDetail;
      schedule();
      return controller;
    },
    update(nextLabel, nextDetail = '') {
      return controller.start(nextLabel, nextDetail);
    },
    setDetail(nextDetail = '') {
      if (!on || !active) return controller;
      detail = sanitizeNarrationText(nextDetail, { max: 140 });
      if (isTTY) drawTty();
      return controller;
    },
    note(message) {
      if (!on) return controller;
      const clean = sanitizeNarrationText(message, { max: 180 });
      if (!clean) return controller;
      const at = now();
      if (clean === lastNote && at - lastNoteAt < 2_000) return controller;
      lastNote = clean;
      lastNoteAt = at;
      if (isTTY && active) write('\r\x1b[2K');
      write(`  [work] ${clean}\n`);
      if (isTTY && active) drawTty();
      return controller;
    },
    stop() {
      const wasActive = active;
      active = false;
      label = '';
      detail = '';
      clearTimers();
      if (wasActive && isTTY) write('\r\x1b[2K');
      return controller;
    },
  };
  return controller;
}
