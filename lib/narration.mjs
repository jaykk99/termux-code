/**
 * Live narration for a working turn.
 *
 * The screen shows the work, not the provider plumbing (J, 2026-12-17:
 * "I want to see what it's doing, not what's passing and failing and
 * skipping"). The default surface is the goal, the step against the
 * plan, what is happening now in plain words, files changed and check
 * results. Which model was tried, passed, failed, skipped or parked,
 * queue positions and route budgets are recorded for the end report
 * and shown live only under --verbose / /verbose.
 *
 * The live status block (lib/work-status.mjs) redraws in place once
 * a second on a TTY: step, doing now, step/total elapsed, last real
 * progress, waiting reason, stall countdown, queued follow-ups.
 * In place only — no clear-screen, no alternate screen, nothing
 * appended per tick — so scrollback above it stays put (J,
 * 2026-12-17) while the elapsed visibly ticks (J, 2026-12-18:
 * working vs waiting vs stalled vs failing must be tellable at a
 * glance). Off a TTY the same block appends sparsely. Lines go to
 * stderr, so stdout stays parseable in one-shot and JSON modes.
 *
 * Every string that reaches the screen passes through
 * sanitizeNarrationText(). Status lines name the work, never the payload:
 * no keys, no bearer tokens, no raw malformed model output, no URL query
 * strings.
 */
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
    // Label with words before the colon (case 9: "test api key for
    // later: <value>" leaked in the Remembered narration line).
    .replace(/\b((?:[A-Za-z][\w-]*\s+)?(?:api[-_ ]?key|secret key|access token|auth token|private key|credential|token|password)\b[^:\n=]{0,48}[:=]\s*)\S+/gi, '$1[redacted]')
    .replace(/\b([A-Za-z][\w-]*_(?:api[_-]?key|secret|token|password|credential)\s*[:=]\s*)\S+/gi, '$1[redacted]')
    .replace(/\b(?:sk|pk|rk)-[A-Za-z0-9_-]{12,}\b/g, '[redacted]')
    .replace(/\bgh[pousr]_[A-Za-z0-9_]{20,}\b/g, '[redacted]')
    .replace(/\bgithub_pat_[A-Za-z0-9_]{20,}\b/g, '[redacted]')
    .replace(/\bxox[baprs]-[A-Za-z0-9-]{10,}\b/g, '[redacted]')
    .replace(/\bAKIA[0-9A-Z]{16}\b/g, '[redacted]')
    .replace(/\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g, '[redacted]')
    .replace(/\b(?:sk|rk)_live_[A-Za-z0-9]{12,}\b/g, '[redacted]')
    .replace(/\bAIza[A-Za-z0-9_-]{20,}\b/g, '[redacted]')
    .replace(/\bglpat-[A-Za-z0-9_-]{12,}\b/g, '[redacted]')
    .replace(/\bnpm_[A-Za-z0-9]{20,}\b/g, '[redacted]')
    .replace(/\b(?:\d[ -]?){15}\d\b/g, '[redacted]')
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
    case 'append_file':
      return `Appending to ${safePath(path || 'a file')}`;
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
 * The current task goal as one plain line: the first real line of the
 * request, with the mode/skill notes the CLI appends stripped off.
 */
export function workGoalText(request, { max = 90 } = {}) {
  const raw = String(request ?? '').split(/\n\n\[(?:Execution mode:|Skills|Skill:)/)[0];
  const first = raw.split('\n').map((line) => line.trim()).find(Boolean) || '';
  return sanitizeNarrationText(first, { max });
}

/**
 * Where the work stands against the plan: "step 3 of 5: writing the
 * CLI". Accepts todo_write items and older plan steps, like
 * planProgressText(). Empty when there is no plan.
 */
export function shortPlanLabel(item, { max = 70 } = {}) {
  const raw = typeof item === 'string' ? item : (item?.content || item?.text || item?.label || '');
  return sanitizeNarrationText(raw, { max }).replace(/[.!?;:]+$/, '').trim();
}

/**
 * One plain sentence for the whole plan, printed before the first tool call:
 * "I'll start by reading the files, then build the server, then run the tests."
 */
export function planSentenceText(items = []) {
  const list = Array.isArray(items) ? items.filter(Boolean) : [];
  const labels = list.slice(0, 5).map((item) => shortPlanLabel(item)).filter(Boolean);
  if (!labels.length) return '';
  if (labels.length === 1) return `I'll start by ${labels[0]}.`;
  return `I'll start by ${labels[0]}, then ${labels.slice(1).join(', then ')}.`;
}

/** A 2-4 step plain display plan used before the model records its own. */
export function defaultTaskPlan({ coding = false, research = false, simple = false, run = false } = {}) {
  const steps = simple && !research
    ? (run
      ? ['writing the file', 'running it and reporting the output']
      : ['writing the file', 'checking the result and reporting the output'])
    : research && !coding
      ? ['researching the topic', 'checking the sources', 'writing the answer', 'reporting the result']
      : coding
        ? ['reading the project files', 'building the solution', 'running the tests', 'reporting the result']
        : ['reading the request and files', 'doing the work', 'checking the result', 'reporting the result'];
  return steps.map((content, i) => ({ content, status: i === 0 ? 'in_progress' : 'pending' }));
}

/**
 * One progress label per model step. The plan step is named only when it
 * actually changes; repeat steps say "continuing" instead of restating an
 * unchanged "step 1 of 4".
 */
export function stepProgressLabel({ planLabel = '', lastPlanLabel = '', firstLabel = '', activity = '' } = {}) {
  const plan = sanitizeNarrationText(planLabel, { max: 100 });
  if (plan && plan !== 'finishing up' && plan !== lastPlanLabel) {
    return { label: plan, planLabel: plan };
  }
  if (!lastPlanLabel && !plan) {
    const first = sanitizeNarrationText(firstLabel, { max: 100 });
    return { label: first || 'working', planLabel: '' };
  }
  const act = sanitizeNarrationText(activity, { max: 100 });
  if (act && !/waiting (?:on|for) (?:a )?(?:free )?model/i.test(act)) {
    return { label: act, planLabel: lastPlanLabel || plan || '' };
  }
  return { label: 'continuing', planLabel: lastPlanLabel || plan || '' };
}

export function planStepText(items = [], { activity = '' } = {}) {
  const list = Array.isArray(items) ? items.filter(Boolean) : [];
  if (!list.length) return '';
  const done = (item) => item.done === true || item.status === 'completed';
  const index = list.findIndex((item) => item.status === 'in_progress')
    >= 0 ? list.findIndex((item) => item.status === 'in_progress')
    : list.findIndex((item) => !done(item) && item.status !== 'blocked');
  if (index === -1) return 'finishing up';
  const label = shortPlanLabel(list[index])
    || sanitizeNarrationText(activity, { max: 70 })
    || 'working on this step';
  return `step ${index + 1} of ${list.length}: ${label}`;
}

/**
 * The one quiet line shown while a model reply is on its way. It names
 * the work (goal, step against the plan) and the wait, never the
 * model, the queue or a countdown. `activity` is a plain-words phase
 * the caller already knows ("writing src/store.mjs"); without one the
 * plan step carries the line, and without a plan the goal does.
 */
export function workWaitText({ goal = '', planItems = [], activity = '', switchAfterMs = 0 } = {}) {
  const step = planStepText(planItems, { activity });
  const goalText = workGoalText(goal);
  const doing = sanitizeNarrationText(activity, { max: 90 });
  let label;
  if (doing) label = `${doing} · waiting on a model reply`;
  else if (step === 'finishing up') label = 'All plan steps done · finishing and verifying · waiting on a model reply';
  else if (step) label = `Still on ${step} · waiting on a model reply`;
  else if (goalText) label = `Working on: ${goalText} · waiting on a model reply`;
  else label = 'Working · waiting on a model reply';
  // Heartbeat contract: goal + (elapsed, added by the controller) +
  // when the route switches if nothing progresses. A wait line that
  // only says "waiting" reads identical stuck or working.
  const bits = [];
  if (step && goalText) bits.push(`goal: ${goalText}`);
  if (switchAfterMs > 0) bits.push(`switches route if no progress for ${Math.round(switchAfterMs / 1000)}s`);
  return { label, detail: bits.join(' · ') };
}

/** "Changed: src/store.mjs, cli.mjs" — landed files, capped for a phone. */
export function changedFilesText(paths = []) {
  const list = [...new Set((Array.isArray(paths) ? paths : [])
    .map((p) => sanitizeNarrationText(p, { max: 80 }))
    .filter((p) => p && p !== '(project files)'))];
  if (!list.length) return '';
  const shown = list.slice(0, 3).join(', ');
  const more = list.length > 3 ? ` (+${list.length - 3} more)` : '';
  return `Changed: ${shown}${more}`;
}

/** "Check passed: npm test" / "Check failed: npm test", when a check ran. */
export function checkResultText(command, passed) {
  const cmd = sanitizeNarrationText(command || 'project check', { max: 90 });
  return `Check ${passed ? 'passed' : 'failed'}: ${cmd}`;
}

/**
 * Earlier chat, reprinted on demand (/history): the backup for when
 * scrollback was lost. User and assistant text only — system prompt,
 * tool calls and tool results never reprint. Each message is capped
 * so one huge reply cannot flood the phone.
 */
export function chatHistoryText(messages = [], { limit = 20, maxChars = 600 } = {}) {
  const rows = [];
  for (const message of Array.isArray(messages) ? messages : []) {
    if (!message || (message.role !== 'user' && message.role !== 'assistant')) continue;
    let text = typeof message.content === 'string'
      ? message.content
      : Array.isArray(message.content)
        ? message.content.filter((part) => part?.type === 'text').map((part) => part.text || '').join('\n')
        : '';
    if (message.role === 'user') {
      text = text.split(/\n\n\[(?:Execution mode:|Skills|Skill:)/)[0];
    }
    text = text.trim();
    if (!text) continue;
    if (text.length > maxChars) text = text.slice(0, maxChars - 1).trimEnd() + '…';
    rows.push(`${message.role === 'user' ? 'You' : 'Agent'}: ${text}`);
  }
  const shown = limit > 0 ? rows.slice(-limit) : rows;
  return shown.join('\n\n');
}

/**
 * The live status controller. Append-only, on TTY and off alike.
 *
 * start/update set the current phase. note() appends a phase-change
 * line at once. A waiting phase appends its first status line after a
 * short beat (fast phases stay quiet, the tool header already named
 * them) and then repeats on a sparse heartbeat while it is still
 * running, so a long wait reads as work state plus elapsed time
 * instead of a repainting spinner. Nothing here ever redraws in
 * place, clears a line or screen, or writes to stdout: a reader
 * scrolled up in the terminal keeps their place between lines, and
 * every line stays in scrollback.
 */
export function createNarration({
  enabled = true,
  clean = false,
  stream = process.stderr,
  isTTY = stream?.isTTY === true,
  heartbeatMs = 15_000,
  initialDelayMs = null,
  now = Date.now,
  setTimeoutFn = setTimeout,
  clearTimeoutFn = clearTimeout,
  setIntervalFn = setInterval,
  clearIntervalFn = clearInterval,
} = {}) {
  let on = enabled !== false;
  let cleanMode = clean === true;
  let active = false;
  let label = '';
  let detail = '';
  let startedAt = 0;
  let initialTimer = null;
  let heartbeatTimer = null;
  let lastNote = '';
  let lastNoteAt = 0;
  // Canonical note budget: narration.note bypassed the snag
  // deduper — identical only deduped within 2s, so varying
  // attempt/error/elapsed numbers printed the same snag forever
  // (J's 25-line loop shape via provider/verify notes). Failure/
  // retry/continuing notes cap at 2 prints per canonical key for
  // the controller's life (per task; resetNoteBudget on a new
  // task). Did/pass lines do NOT re-arm a key: snag,snag,Did
  // farming printed the same snag once per Did, defeating cap 2
  // exactly as forget() farming did in the clean-screen deduper,
  // whose printCounts survive forget for the same reason. A
  // genuinely new failure key still prints (distinct cap below).
  const notePrints = new Map();
  const canonicalNoteKey = (text) => {
    // Repeat-shape notes cap: Back-to-task/Tools-available/Looping/
    // Module lines bypassed the failure-keyword budget and printed
    // A-B-A forever. Did/plain distinct notes stay uncapped.
    if (!/^(snag|continuing|still|back to|tools are|looping|module\b|compacting|restoring)\b/i.test(text)
      && !/\b(failed|failure|retrying|rejected|unavailable|blocked|guarded|switching away|moving on|nothing answered|could not|did not land)\b/i.test(text)) return null;
    return text.toLowerCase()
      .replace(/\b(attempt|error|exit|after|retry|re-walk|count)\s+\d+(?:\/\d+)?/gi, '$1 #')
      .replace(/\b\d+(?:\.\d+)?\s*(?:s|seconds?|minutes?|mins?|ms)\b/g, '#t')
      .replace(/\b(?:pid|port)\s+\d+/gi, 'pid #')
      .replace(/\b[0-9a-f]{8}-[0-9a-f-]{27,}\b/gi, '#uuid')
      .replace(/\b[0-9a-f]{12,}\b/gi, '#hex')
      .replace(/\b\d{4}-\d{2}-\d{2}[t ]\d{2}:\d{2}(:\d{2})?\b/gi, '#time')
      .replace(/\d+/g, '#')
      .replace(/\s+/g, ' ').trim().slice(0, 160);
  };
  let liveLines = 0;
  let printedOnce = false;
  let longWaitNoted = false;
  let lastPrintedAt = 0;
  let statusProvider = null;

  const write = (text) => {
    try { stream?.write?.(text); } catch { /* narration never breaks work */ }
  };
  const clearTimers = () => {
    if (initialTimer !== null) clearTimeoutFn(initialTimer);
    if (heartbeatTimer !== null) clearIntervalFn(heartbeatTimer);
    initialTimer = null;
    heartbeatTimer = null;
  };
  const clearLiveLine = () => {
    if (!liveLines) return;
    const rows = liveLines;
    liveLines = 0;
    // Cursor sits on the last status row; walk up clearing each row,
    // ending at the block's top-left. Scrollback above is untouched.
    let seq = '';
    for (let i = 0; i < rows; i++) {
      seq += '\r\x1b[2K';
      if (i < rows - 1) seq += '\x1b[1A';
    }
    write(seq);
  };
  const statusLinesNow = (elapsed) => {
    if (statusProvider) {
      try {
        const lines = statusProvider();
        if (Array.isArray(lines) && lines.length) {
          return lines.map((l) => '  ' + sanitizeNarrationText(l, { max: 220 }));
        }
      } catch { /* status must never break work */ }
    }
    const longWait = elapsed >= 120_000
      ? ' · taking a while; if this model does not answer soon it switches to another one on its own'
      : '';
    const head = cleanMode ? `  Working on it... (${formatElapsed(elapsed)})` : `  [wait] ${formatElapsed(elapsed)} · ${label}${longWait}`;
    return [[head, detail, 'ctrl-c to stop'].filter(Boolean).join(' · ')];
  };
  const printWaitLine = ({ force = false } = {}) => {
    if (!active) return;
    const elapsed = now() - startedAt;
    // Non-TTY (logs, pipes): appends are scrollback, so sparse — the
    // first block, then at most one a minute, plus the long-wait
    // line past two minutes. On a TTY the block redraws in place
    // every second and appends nothing.
    if (!isTTY && !force && printedOnce
      && now() - lastPrintedAt < Math.min(30_000, (Number(heartbeatMs)||15_000) < 1_000 ? Math.max(250, Number(heartbeatMs)) : Math.max(15_000, Number(heartbeatMs)||15_000))
      && !(elapsed >= 120_000 && !longWaitNoted)) return;
    let lines = statusLinesNow(elapsed);
    if (isTTY) {
      const cols = Math.max(24, Number(stream?.columns) || 80);
      // Wrap, never clip: on a phone-width terminal the last-progress
      // and countdown words must survive, just on extra rows.
      lines = statusProvider ? lines.flatMap((line) => {
        if (line.length <= cols - 1) return [line];
        const rows = [];
        let rest = line;
        while (rest.length > cols - 1) {
          let cut = rest.lastIndexOf(' ', cols - 1);
          if (cut < 12) cut = cols - 1;
          rows.push(rest.slice(0, cut));
          rest = '  ' + rest.slice(cut).trimStart();
        }
        rows.push(rest);
        return rows;
      }) : lines.map((line) => (line.length > cols - 1
        ? line.slice(0, cols - 2) + '…' : line));
      // Redraw the whole block in place. The queue-capture gate in
      // lib/line-editor.mjs recognises this exact shape and pins it
      // as footer rows above the queue prompt.
      let seq = '';
      if (liveLines > 1) seq += `\x1b[${liveLines - 1}A`;
      seq += lines.map((line) => '\r\x1b[2K' + line).join('\n');
      if (liveLines > lines.length) {
        for (let i = lines.length; i < liveLines; i++) seq += '\n\r\x1b[2K';
        seq += `\x1b[${liveLines - lines.length}A`;
      }
      write(seq);
      liveLines = lines.length;
    } else {
      write(lines.join('\n') + '\n');
    }
    printedOnce = true;
    lastPrintedAt = now();
    if (elapsed >= 120_000) longWaitNoted = true;
  };
  const schedule = () => {
    clearTimers();
    if (!on || !active) return;
    const requested = Number(heartbeatMs) > 0 ? Number(heartbeatMs) : 0;
    if (!requested) return;
    // TTY: the block redraws in place, so a 1s tick costs no
    // scrollback and the elapsed visibly counts. Non-TTY appends
    // stay sparse (printWaitLine also gates them to one a minute).
    const beat = isTTY ? 1_000 : Math.min(30_000, requested < 1_000 ? Math.max(250, requested) : Math.max(15_000, requested));
    const initial = initialDelayMs === null || initialDelayMs === undefined
      ? Math.min(1_500, requested)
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
    /** Clean screen: plain Did/Continuing only, plumbing dropped. */
    setClean(next) { cleanMode = next === true; return controller; },
    /** New task: failure-note budget resets with the snag deduper. */
    resetNoteBudget() { notePrints.clear(); lastNote = ''; return controller; },
    isClean: () => cleanMode,
    start(nextLabel, nextDetail = '', { keepElapsed = false, startedAt: elapsedFrom = null, immediate = false } = {}) {
      if (!on) return controller;
      const cleanLabel = sanitizeNarrationText(nextLabel, { max: 140 }) || 'Working';
      const cleanDetail = sanitizeNarrationText(nextDetail, { max: 140 });
      // keepElapsed: the phase is the same wait wearing new words
      // (the plan step moved, a route changed under the hood); the
      // elapsed clock keeps counting from when the wait began.
      if (!active || (cleanLabel !== label && !keepElapsed)) startedAt = now();
      // Turn-level elapsed: stop() between steps used to reset the
      // clock, so every step's wait line read "[wait] 1s" however
      // long the turn had actually been running (2026-12-17 log).
      if (Number.isFinite(elapsedFrom) && elapsedFrom > 0 && elapsedFrom < startedAt) startedAt = elapsedFrom;
      active = true;
      label = cleanLabel;
      detail = cleanDetail;
      // Never re-arm on a label change: a stream of provider events
      // renaming the phase every few seconds used to print a wait
      // line on every rename (dozens of queue/eta lines in one run).
      // The pending first line / heartbeat carries the new label.
      if (initialTimer === null && heartbeatTimer === null) schedule();
      // First plain progress line: print it now, before the first model call,
      // instead of waiting for the heartbeat timer.
      if (immediate) printWaitLine({ force: true });
      return controller;
    },
    hasPrinted() { return printedOnce; },
    update(nextLabel, nextDetail = '', opts = {}) {
      return controller.start(nextLabel, nextDetail, opts);
    },
    setDetail(nextDetail = '') {
      if (!on || !active) return controller;
      // No repaint: the next heartbeat line carries the new detail.
      detail = sanitizeNarrationText(nextDetail, { max: 140 });
      return controller;
    },
    /**
     * The live work-status block (lib/work-status.mjs): a function
     * returning the snapshot lines, rendered on every heartbeat tick
     * instead of the generic wait line. Null restores the wait line.
     */
    setStatusProvider(provider) {
      statusProvider = typeof provider === 'function' ? provider : null;
      return controller;
    },
    /** Current snapshot lines, for /status on demand. */
    statusLines() {
      return statusLinesNow(active ? now() - startedAt : 0)
        .map((line) => line.trim());
    },
    /** Repaint now (a state change should show at once on a TTY). */
    refresh() {
      if (on && active && isTTY) printWaitLine({ force: true });
      return controller;
    },
    note(message) {
      if (!on) return controller;
      let clean = sanitizeNarrationText(message, { max: 180 });
      if (!clean) return controller;
      if (cleanMode) {
        // Drop plumbing and present-tense duplicates: the Did line
        // lands when a call finishes, Continuing covers retries.
        if (/^(reading|writing|editing|appending|running|looking|searching|finding|mapping|researching|using|delegating|updating the plan|goal:|task:|plan:|changed:|check (passed|failed):)/i.test(clean)) return controller;
        if (!/^(did|continuing|snag|done|not done yet|next)\b/i.test(clean)
          && /(horde|venice-guest|gateway|provider|queue|\beta\b|route|worker|waiting (on|for)|job_id=|attempt \d+\/\d+)/i.test(clean)) return controller;
      }
      // Wait/queue/eta chatter never appends, any wording: the one
      // live wait line already says goal, step and elapsed.
      if (/^\s*(please\s+)?(wait|waiting)(\s+for\s+(a\s+)?(response|reply|answer))?[.!…]*$/i.test(clean)) return controller;
      const at = now();
      if (clean === lastNote && at - lastNoteAt < 2_000) return controller;
      const noteKey = canonicalNoteKey(clean);
      if (noteKey) {
        const prints = notePrints.get(noteKey) || 0;
        if (prints >= 2) return controller;
        // Distinct cap: varying one word farmed 12 prints.
        if (!prints && notePrints.size >= 8) return controller;
        notePrints.set(noteKey, prints + 1);
      }
      // No Did/pass re-arm (audit 443): lifetime per-key cap.
      // Regression of the same failure after a pass stays capped
      // at 2 prints this task; a new failure key prints normally.
      lastNote = clean;
      lastNoteAt = at;
      clearLiveLine();
      write(cleanMode ? `  ${clean}\n` : `  [work] ${clean}\n`);
      return controller;
    },
    stop() {
      clearLiveLine();
      printedOnce = false;
      longWaitNoted = false;
      active = false;
      label = '';
      detail = '';
      clearTimers();
      return controller;
    },
  };
  return controller;
}
