/**
 * Clean screen by default (J, 2026-12-23): "I just want to see what
 * it's doing like hey I did this I did this continuing on this.
 * Instead it's showing that and a bunch of other shit and a bunch of
 * files and a bunch of errors and a bunch of waiting on model and a
 * bunch of weird shit that I don't need to see."
 *
 * Default surface: workflow diagram, "Did X", "Continuing on Y",
 * one plain snag line when something fails, Done / Not done yet /
 * Next at the end. Everything else (tool headers, result dumps,
 * file lists, raw errors, provider/model/queue plumbing, full
 * report) is opt-in via /verbose, /details or /report.
 */
import { sanitizeNarrationText } from './narration.mjs';

/** Clean unless the owner explicitly asked for detail. */
export function cleanScreenEnabled(agent = {}) {
  if (agent.verbose === true || agent.debugTools === true) return false;
  return agent.compactProgress === true || agent.cleanScreen === true;
}

const NOISE = [
  /^\[(work|wait|waiting|working|checking|workflow|provider|horde|stall|guard|switch|retrying|checkpoint|fallback|verify|progress|test|models|auto-continue|recovery|interrupt|error|real-tx|artifact|quality|parallel|context|preflight|research|tools|update|permission|proxy|reasoning|autopilot|mcp|startup|session|cost|net)\]/i,
  /\b(horde|venice-guest|gateway|provider|queue|eta|route|worker|model)\b/i,
  /waiting (on|for) (a )?(model|reply|response)/i,
  /^(goal|task|plan|changed|check (passed|failed)):/i,
  /⏺|⎿/,
  /job_id=|attempt \d+\/\d+|chars returned|more lines/i,
];

/** True when a line is plumbing the default screen must not show. */
export function isNoiseLine(line) {
  const text = String(line ?? '').trim();
  if (!text) return true;
  // Work words J asked for always pass.
  if (/^(did|continuing|working on|done|not done yet|next|snag|plan\b.*[→>-]|reading |writing |editing |adding to |test passed|test failed|looking through|ran a command|researched it|finished |more steps are failing|still working|that edit|could not read|that step failed)/i.test(text)) return false;
  return NOISE.some((re) => re.test(text));
}

/**
 * Translate any internal narration note into the clean surface, or
 * null to drop it. Keeps plain work, drops plumbing and duplicates
 * of lines the Did/Continuing surface already covers.
 */
export function cleanNote(message) {
  const text = sanitizeNarrationText(message, { max: 160 }).trim();
  if (!text) return null;
  if (/^(did|continuing|snag)\b/i.test(text)) return text;
  // Present-tense tool narration becomes Continuing; the Did line
  // lands when the call finishes, so showing both is the duplicate
  // J complained about. Drop it here.
  if (/^(reading|writing|editing|appending|running|looking|searching|finding|mapping|researching|using|delegating|updating the plan)\b/i.test(text)) return null;
  if (isNoiseLine(text)) return null;
  return text;
}

function base(path) {
  const p = sanitizeNarrationText(path || '', { max: 80 });
  return p || 'a file';
}

/** A real check command, not a keyword: `echo test` passing is
 *  not a passing check and must not re-arm snags or claim one. */
export function isRealCheckCommand(cmd) {
  const raw = String(cmd ?? '').trim();
  // Fake pass: `npm test || true` exits 0 whatever tests do; it
  // re-armed snags and claimed a passing check forever.
  // Any mask/pipe/semicolon tail: exit status is not the check's.
  // `npm test || /bin/true`, `npm test; echo done`, `npm test | tee`
  // all re-armed snags as fake passes.
  if (/\|\||\||;/.test(raw)) return false;
  if (/^cd\s+\S*\.\./.test(raw)) return false; // check in another tree
  const segments = raw.split(/\s*&&\s*/).filter(Boolean);
  if (segments.length > 1) return isRealCheckCommand(segments[segments.length - 1]);
  const c = raw.replace(/^(?:cd\s+\S+\s*&&\s*)/, '');
  return /^(?:npm|yarn|pnpm|bun)\s+(?:run\s+)?(?:test|check|lint|build|verify)\b/i.test(c)
    || /^node\s+--test\b/i.test(c)
    || /^(?:npx\s+)?(?:jest|vitest|mocha|ava|tap|eslint|tsc|biome)\b/i.test(c)
    // test -f existence is not a real check: it re-armed snags and milestones forever
    || /^(?:pytest|python3?\s+-m\s+pytest|cargo\s+(?:test|check|clippy)|go\s+(?:test|vet)|make\s+(?:test|check|lint|build)|gradle\s+test|mvn\s+test|dotnet\s+test|phpunit|rspec|rake\s+test)\b/i.test(c);
}

/** One plain line for a finished tool call, like a person texting. */
export function didLine(call = {}, { ok = true, result = '' } = {}) {
  const name = String(call.name || 'tool');
  const args = call.args && typeof call.args === 'object' ? call.args : {};
  const path = base(args.path || args.file || args.filename || '');
  const failed = !ok || /^exit [1-9]/.test(String(result ?? ''));
  if (failed) return snagLine(call, { result });
  switch (name) {
    case 'read_file': case 'read_range': return `reading ${path}`;
    case 'read_files': return `reading ${Array.isArray(args.paths) ? args.paths.length : 1} files`;
    case 'list_dir': case 'glob': case 'grep': case 'outline':
    case 'project_map': case 'repo_map': return 'looking through the project';
    case 'write_file': return `writing ${path}`;
    case 'append_file': return `adding to ${path}`;
    case 'edit_file': case 'multi_edit': case 'apply_patch': return `editing ${path}`;
    case 'run_tests': return 'test passed';
    case 'bash': {
      const cmd = String(args.command || '');
      return isRealCheckCommand(cmd)
        ? 'test passed' : 'ran a command';
    }
    case 'web_search': return 'researched it';
    case 'fetch_url': return 'read a web page';
    case 'todo': case 'todo_write': return null; // plan diagram covers it
    case 'task': return 'finished a side task';
    default: return 'finished a step';
  }
}

/** One plain line for a failure, plus what happens next. No raw error. */
export function firstErrorLine(result = '') {
  const lines = String(result ?? '').split('\n').map((l) => l.trim()).filter(Boolean)
    .filter((l) => !/^exit [1-9]\d*$/.test(l) && !/^command (?:failed|timed out)/i.test(l));
  const hit = lines.find((l) => /error|fail|assert|expected|not ok|✖|×/i.test(l)) || lines[0] || '';
  return sanitizeNarrationText(hit.replace(/^(?:NODE_TEST|TESTS_PROTECTED|INVALID_ARGS|REPEAT_ERROR|UNKNOWN_TOOL|RESEARCH_REPEAT|INVENTED_PROMPT_PATH|EXTRA_TOOL_DROPPED):\s*/, ''), { max: 110 });
}
/** Canonical error class: AssertionError/Error line, headers,
 * paths, test names, quoted values and case letters stripped, so
 * the same root failure keys identically across test files. */
function canonicalErrorLine(line, fine = false) {
  let out = String(line).toLowerCase()
    .replace(/^(?:fail|not ok \d+|✖)\s*[-:]?\s*/, '');
  // Keep identity-bearing quoted values: module/path specifiers by
  // basename (src/auth.js == /abs/auth.js != billing.js) and
  // assertion operands. Other quoted text is volatile detail.
  out = out.replace(/'([^']*)'|"([^"]*)"|`([^`]*)`/g, (m, a, b, c, offset, whole) => {
    const v = a ?? b ?? c ?? '';
    if (/[/\\]/.test(v) || /\.[a-z0-9]{1,8}$/i.test(v)) return v.split(/[/\\]/).pop();
    if (fine && /\b(?:expected|actual|got|equal|equals|received)\b[^'"]*$/.test(whole.slice(0, offset))) return `'${v}'`;
    return "''";
  });
  // Unquoted paths normalize to basename, same as quoted.
  out = out.replace(/(?:\/?[\w.-]+\/)+([\w.-]+\.[a-z0-9]+)/g, '$1')
    .replace(/[\w.-]+\.(?:test|spec)\.[a-z]+/g, 'test');
  // Volatile numbers first, in both modes: timestamps, durations,
  // pid/port, long hex/uuid, path line:col. These vary run to run
  // for the same failure and must not mint a new snag key.
  out = out
    .replace(/\b\d{4}-\d{2}-\d{2}[t ]\d{2}:\d{2}(?::\d{2})?\b/g, '#time')
    .replace(/\b[0-9a-f]{8}-[0-9a-f-]{27,}\b/g, '#uuid')
    .replace(/\b[0-9a-f]{12,}\b/g, '#hex')
    .replace(/\b(?:pid|port)\s+\d+/g, 'pid #')
    .replace(/\b\d+(?:\.\d+)?\s*(?:ms|seconds?|minutes?|mins?|s)\b/g, '#t')
    .replace(/(\.[a-z0-9]+):\d+(?::\d+)?\b/g, '$1:#');
  // Keep assertion operand numbers in fine mode, strip the rest.
  // Coarse mode (error fingerprint) keeps collapsing operand
  // rotation so escalation still sees one failure class; the
  // snag key is fine, so total 100 !== 200 and total 5 !== 9,
  // expected 1 and expected 2, are distinct failures on screen
  // (bounded by the deduper distinct cap, not by silence).
  out = out.replace(/(?<![\w.])-?\d+(?:\.\d+)?/g, (m, offset, whole) => {
    const before = whole.slice(Math.max(0, offset - 40), offset);
    const after = whole.slice(offset + m.length, offset + m.length + 12);
    if (/\bstatus\b[^\d]*$/.test(before)) return m;
    if (!fine) return '#';
    // expected/actual/got/received/equal/status operand.
    if (/\b(?:expected|actual|got|received|equals?|to equal|status)\b[^\d]*$/.test(before)) return m;
    // Comparison operand on either side: 100 !== 200, x >= 5.
    if (/(?:!==|===|!=|==|>=|<=|>|<)\s*$/.test(before)) return m;
    if (/^\s*(?:!==|===|!=|==|>=|<=|>|<)/.test(after)) return m;
    // assert.equal(100, 200) / assert(100 === 200) arguments.
    if (/\bassert(?:ionerror)?\b[^(]*\([^)]*$/.test(whole.slice(0, offset))) return m;
    return '#';
  });
  return out.replace(/\bcase [a-z]\b/g, 'case #').replace(/\s+/g, ' ').trim().slice(0, 200);
}
export function canonicalErrorClass(result = '', { fine = false } = {}) {
  const lines = String(result ?? '').split('\n').map((l) => l.trim()).filter(Boolean);
  const specific = lines.filter((l) => /assertionerror|typeerror|referenceerror|syntaxerror|rangeerror|cannot find module|enoent/i.test(l));
  const generic = lines.filter((l) => /error|fail|assert|expected|not ok|✖|×/i.test(l)
    && !/^error:\s*(?:test run failed|command failed|check failed)/i.test(l));
  const picked = (specific.length ? specific : (generic.length ? generic : lines.slice(0, 1)));
  // Failure-set identity: up to 3 distinct error lines, sorted, so
  // a second distinct failure is not invisible and reordering the
  // same set keys identically. Wrapper lines never win.
  return [...new Set(picked.map((l) => canonicalErrorLine(l, fine)).filter(Boolean))].sort().slice(0, 3).join(' ;; ');
}

export function canonicalCheckCommand(command = '') {
  let cmd = String(command).trim().toLowerCase().replace(/\s+/g, ' ');
  cmd = cmd.replace(/^(?:[a-z_][a-z0-9_]*=\S+\s+)+/, ''); // env prefix
  cmd = cmd.replace(/^bash\s+-c\s+["']?/, '').replace(/["']$/, '');
  // Keep cd target: packages/auth and packages/billing are
  // different checks. Keep name-pattern flags for the same reason.
  let cd = '';
  const cdM = /^cd\s+(\S+)\s*&&\s*/.exec(cmd);
  if (cdM) { cd = (cdM[1] === '.' || cdM[1] === './') ? '' : `cd ${cdM[1].replace(/^\.\//, '')} && `; cmd = cmd.slice(cdM[0].length); }
  cmd = cmd.replace(/\s*\|\s*(?:tail|head|tee|cat)\b.*$/, '');
  // Name pattern is identity: --test-name-pattern=foo and =bar run
  // different tests, so their failures are different snags.
  // Normalize =/space spelling once, remove it from the body so it
  // is not duplicated, and append it back exactly once.
  let pattern = '';
  const patternM = /\s--test-name-pattern(?:=|\s+)(\S+)|\s-t\s+(\S+)/.exec(cmd);
  if (patternM) {
    pattern = patternM[1] !== undefined
      ? `--test-name-pattern=${patternM[1].replace(/^["']|["']$/g, '')}`
      : `-t ${patternM[2].replace(/^["']|["']$/g, '')}`;
    cmd = (cmd.slice(0, patternM.index) + cmd.slice(patternM.index + patternM[0].length))
      .replace(/\s+--\s*$/, '').replace(/\s+/g, ' ').trim();
  }
  cmd = cmd.replace(/^(?:npm|yarn|pnpm|bun)\s+(?:run\s+)?test\b/, 'node --test');
  // Strip file-positional args only; keep script suffix test:unit.
  cmd = cmd.replace(/^(node --test(?::[\w-]+)?)(?:\s+(?!--)[^\s|]+)+$/, '$1');
  return `${cd}${cmd}${pattern ? ` ${pattern}` : ''}`;
}
function checkKeyPrefix(command) {
  // Keep the pattern in the key (audit 443): stripping it here
  // collapsed pattern-scoped failures into one silent snag.
  return `${canonicalCheckCommand(command)}|`;
}

export function checkFailureKey(command = '', result = '', visibleLine = '') {
  const visible = String(visibleLine || '').toLowerCase()
    .replace(/\(attempt \d+(?:\/\d+)?\)/g, '').replace(/\d+/g, '#').trim();
  // Generic snag lines key on tool + error identity too: one edit
  // snag must not silence every later distinct edit failure.
  if (visible && !visible.includes('the check failed')) {
    return `${visible}|${String(command).toLowerCase()}|${canonicalErrorClass(result, { fine: true })}`;
  }
  return checkKeyPrefix(command) + canonicalErrorClass(result, { fine: true });
}
/** One snag/continuing line per distinct failure, count collapsed.
 *  Distinct prints capped so operand-varying loops cannot pile. */
export function createNarrationDeduper({ maxDistinct = 8 } = {}) {
  const seen = new Map();
  const printCounts = new Map(); // survives forget(): re-arm cannot farm prints
  let printed = 0;
  let printedContinuing = 0;
  let overflowShown = false;
  let overflowContinuingShown = false;
  return {
    note(key, line) {
      // Continuing target text varies by attempt/error numbers:
      // canonicalize so the same open error prints once.
      // Canonicalize volatile numbers only (open error N, exit N,
      // attempt N, after Ns); distinct targets fp0/file1 stay distinct.
      const k = String(key || line).startsWith('continuing|')
        ? String(key)
          .replace(/(open error:?\s*)\d+/gi, '$1#')
          .replace(/\b(exit|attempt|error|after)\s+\d+/gi, '$1 #')
          .replace(/\b\d+(?:\.\d+)?\s*(?:s|seconds?|minutes?|mins?)\b/g, '#t')
          .replace(/\b(?:pid|port)\s+\d+/gi, 'pid #')
          .replace(/\b[0-9a-f]{8}-[0-9a-f-]{27,}\b/gi, '#uuid')
          .replace(/\b[0-9a-f]{12,}\b/gi, '#hex')
          .replace(/\b\d{4}-\d{2}-\d{2}[t ]\d{2}:\d{2}(:\d{2})?\b/gi, '#time')
          .slice(0, 160)
        : String(key || line);
      if ((printCounts.get(k) || 0) >= 2) return null; // max 2 prints/key/task
      const n = (seen.get(k) || 0) + 1;
      seen.set(k, n);
      if (n > 1) return null;
      // Continuing lines have their own budget: they must not eat
      // the snag budget (8 continuations silenced the first real
      // snag), and snags must not silence Continuing either.
      if (k.startsWith('continuing|')) {
        if (printedContinuing >= maxDistinct) {
          if (overflowContinuingShown) return null;
          overflowContinuingShown = true; printCounts.set(k, (printCounts.get(k)||0)+1);
          return 'still working on the remaining steps. /details shows them.';
        }
        printedContinuing += 1; printCounts.set(k, (printCounts.get(k)||0)+1);
        return line;
      }
      if (printed >= maxDistinct) {
        // Never silent: one collapsed overflow line, then quiet.
        if (overflowShown) return null;
        overflowShown = true; printCounts.set(k, (printCounts.get(k)||0)+1);
        return 'more steps are failing; still working. /details shows them.';
      }
      printed += 1; printCounts.set(k, (printCounts.get(k)||0)+1);
      return line;
    },
    forgetCheck(command) {
      if (!String(command ?? '').trim()) return;
      const canon = canonicalCheckCommand(command);
      const prefix = `${canon}|`;
      // A pattern-scoped pass forgets only that pattern's snags;
      // an unscoped pass ran every pattern, so it forgets the
      // pattern variants of this check too (printCounts survive
      // either way, so re-arm farming stays capped at 2/key).
      const scoped = /--test-name-pattern=|\s-t\s/.test(canon);
      for (const key of [...seen.keys()]) {
        if (key.startsWith(prefix)
          || (!scoped && (key.startsWith(`${canon} --test-name-pattern=`)
            || key.startsWith(`${canon} -t `)))) seen.delete(key);
      }
    },
    count(key) { return seen.get(String(key)) || 0; },
    // Re-arm after success: fail -> fix -> pass -> same failure
    // regresses must print again, not stay suppressed. With no
    // argument, forget every snag key (a passing check re-arms
    // check snags); Continuing keys keep their own lifecycle.
    forget(match = null) {
      let deleted = 0;
      for (const k of [...seen.keys()]) {
        if (k.startsWith('continuing|') || k.startsWith('provider-')) continue;
        const esc = String(match ?? '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        if (match === null || new RegExp(`(?<![\\w./-])${esc}(?![\\w.-])`).test(k)) { seen.delete(k); deleted += 1; }
      }
      // Budgets never reset on forget: pass/fail alternation farmed
      // unlimited prints. Per-key printCounts cap re-prints at 2.
      void deleted;
    },
    reset() { seen.clear(); printCounts.clear(); printed = 0; printedContinuing = 0; overflowShown = false; overflowContinuingShown = false; },
  };
}
export function snagLine(call = {}, { result = '', attempt = null, cap = null } = {}) {
  const name = String(call.name || '');
  if (name === 'run_tests' || name === 'bash') {
    const rawCmd = String(call.args?.command || call.command || '');
    const cmd = /npm\s+install|jest/i.test(rawCmd) ? 'install attempt' : sanitizeNarrationText(rawCmd, { max: 60 });
    const held = /^(?:NODE_TEST|TESTS_PROTECTED|INVALID_ARGS|REPEAT_ERROR|UNKNOWN_TOOL|RESEARCH_REPEAT|INVENTED_PROMPT_PATH|EXTRA_TOOL_DROPPED):/.test(String(result ?? '').trim());
    const err = held ? '' : firstErrorLine(result);
    if (!cmd && !err) return 'test failed, fixing it.';
    const detail = err ? ` (${err})` : '';
    const att = attempt ? ` Trying a different fix (attempt ${attempt}${cap ? `/${cap}` : ''}).` : '';
    return `test failed, fixing it${cmd ? ` (${cmd})` : ''}${detail}.${att}`;
  }
  if (['write_file', 'append_file', 'edit_file', 'multi_edit', 'apply_patch'].includes(name)) {
    return 'that edit did not save, trying another way.';
  }
  if (['read_file', 'read_range', 'read_files', 'list_dir', 'grep', 'glob'].includes(name)) {
    return 'could not read that, trying another way.';
  }
  return 'that step failed, trying another way.';
}

/** The only waiting line the default screen shows. */
export function plainWaitLine(activity = '') {
  const doing = sanitizeNarrationText(activity, { max: 90 })
    .replace(/\b(waiting (on|for).*)?$/i, '').trim();
  if (!doing || /^(working|preparing|starting|asking|checking the queued|a free model)/i.test(doing)) {
    return 'Working on it...';
  }
  return `Working on ${doing.charAt(0).toLowerCase()}${doing.slice(1)}...`;
}

/** Plain reason a route gave nothing: queue full, timeout, no reply. */
export function plainRouteReason(kind = '', message = '') {
  const s = `${String(kind ?? '')} ${String(message ?? '')}`.toLowerCase();
  if (/trial[_ ]verification|verification required/.test(s)) return 'trial verification required (403)';
  if (/\bcapped\b|\bcap reached\b|daily (?:limit|cap)/.test(s)) return 'cap reached';
  if (/no models available|no route was eligible|not eligible|no route|pinned model/.test(s)) return 'route not eligible';
  if (/auth|access|forbidden|unauthorized|http 40[13]|\b40[13]\b|ip.?block/.test(s)) return 'access blocked';
  if (/quota|rate.?limit|http 429|\b429\b/.test(s)) return 'rate limited';
  if (/queue[^.;\n]{0,40}(?:full|too long|congest|reject)|horde-queue-too-long|no eligible workers|queue rejected/.test(s)) return 'queue full';
  if (/timeout|timed out|time-out|stalled|deadline|eta/.test(s)) return 'timeout';
  if (/empty|no usable reply|no reply|nothing usable|blank|refus|garbled|unusable|no answer|promise/.test(s)) return 'no reply';
  if (/invalid tool|broken tool/.test(s)) return 'bad tool call';
  if (/network|dns|connect|socket|fetch failed/.test(s)) return 'network error';
  if (/service|http 5\d\d|\b5\d\d\b|upstream/.test(s)) return 'service error';
  if (/queue/.test(s)) return 'queue full';
  return 'no reply';
}

/** Short plain route name for the phone: known long model ids get a short
 *  label; short routes (horde/slow) stay as they are. */
export function shortRouteLabel(route, max = 28) {
  const raw = String(route ?? '').replace(/\s+/g, ' ').trim();
  if (!raw) return '';
  const limit = Math.max(8, Number(max) || 28);
  const slash = raw.indexOf('/');
  if (slash < 0) return raw.length > limit ? `${raw.slice(0, limit - 1)}…` : raw;
  const provider = raw.slice(0, slash);
  const model = raw.slice(slash + 1);
  const aliases = [
    [/^glm[- ]steam/i, 'GLM Steam'],
    [/^glm[- ]?5/i, 'GLM Flash'],
    [/^deepseek[- ]?v/i, 'DeepSeek Flash'],
    [/^kobold.*judas/i, 'Judas'],
    [/^llama[- ]?3/i, 'Llama 3'],
  ];
  let short = model.replace(/-abliterated.*$/i, '');
  for (const [re, label] of aliases) if (re.test(model)) { short = label; break; }
  if (short.length > 16) short = `${short.slice(0, 15)}…`;
  const label = provider ? `${provider}/${short}` : short;
  return label.length > limit ? `${label.slice(0, limit - 1)}…` : label;
}

function wrapPlainLine(text, cols) {
  const limit = Math.max(8, Number(cols) || 40);
  const words = String(text).split(/\s+/).filter(Boolean);
  const rows = [];
  let row = '';
  const pushToken = (token) => {
    if (!row) {
      let rest = token;
      while (rest.length > limit) { rows.push(rest.slice(0, limit)); rest = rest.slice(limit); }
      row = rest;
      return;
    }
    if (row.length + 1 + token.length <= limit) { row += ' ' + token; return; }
    rows.push(row);
    row = '';
    pushToken(token);
  };
  for (const word of words) pushToken(word);
  if (row || !rows.length) rows.push(row);
  return rows;
}

/** One plain no-answer line for the clean screen: routes tried and why
 *  each gave nothing, the step and file being worked on, and what next.
 *  Pass `cols` to wrap it to the phone width. */
export function noAnswerProgressLine({ routes = [], step = '', file = '', next = 'stop', cols = 0 } = {}) {
  const rows = [];
  for (const entry of Array.isArray(routes) ? routes : []) {
    if (!entry) continue;
    let row;
    if (typeof entry === 'string') {
      row = sanitizeNarrationText(shortRouteLabel(entry, 100), { max: 100 });
    } else {
      const rawRoute = entry.route || entry.label || 'route';
      const route = shortRouteLabel(sanitizeNarrationText(rawRoute, { max: 70 }) || 'route', 28) || 'route';
      const why = sanitizeNarrationText(entry.reason || plainRouteReason(entry.kind, entry.message), { max: 40 }) || 'no reply';
      row = `${route} (${why})`;
    }
    if (row && !rows.includes(row)) rows.push(row);
  }
  const tried = rows.length ? rows.slice(0, 6).join(', ') : 'no route answered (no reply)';
  const rawStep = sanitizeNarrationText(step || 'step 1', { max: 100 }) || 'step 1';
  const stepText = /^step\b/i.test(rawStep) ? rawStep : `step ${rawStep}`;
  const fileText = sanitizeNarrationText(file || 'no file yet', { max: 90 }) || 'no file yet';
  const nextText = sanitizeNarrationText(next || 'stop', { max: 100 }) || 'stop';
  const line = `No answer: tried ${tried} · ${stepText} · file ${fileText} · next: ${nextText}`;
  return Number(cols) > 0 ? wrapPlainLine(line, cols).join('\n') : line;
}

/** Plain version of a verdict/reason line: plumbing words out. */
export function plainReason(text, fallback = 'the rest of the task.') {
  const value = String(text ?? '')
    .replace(/\b(?:escalation ladder exhausted|escalation ladder)\b/gi, 'several tries')
    .replace(/\bhonest partial,?\s*/gi, '')
    .replace(/\bcheckpoint kept\b/gi, 'I saved the work')
    .replace(/\bphase blocked\b/gi, 'the build stopped')
    .replace(/\bgate on disk\b/gi, 'the check')
    .replace(/\bstub\/placeholder\b/gi, 'an empty file')
    .replace(/\bSIGTERM\b/g, 'a stop request')
    .replace(/\bsignal\b/gi, 'stop request')
    .replace(/\s+/g, ' ').trim();
  if (!value) return fallback;
  if (/\b(horde|venice|gateway|provider|queue|eta|route|worker|model|job_id)\b|TOOL_CALL|Valid tool names|unknown-tool/i.test(value)) {
    return /check|test|verify/i.test(value)
      ? 'the check still needs to run.'
      : 'it stopped before finishing.';
  }
  return value.length > 140 ? `${value.slice(0, 137)}...` : value;
}
