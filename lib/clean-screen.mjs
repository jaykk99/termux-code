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
  if (/^(did|continuing|working on|done|not done yet|next|snag|plan\b.*[→>-])/i.test(text)) return false;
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

/** One plain past-tense line for a finished tool call. */
export function didLine(call = {}, { ok = true, result = '' } = {}) {
  const name = String(call.name || 'tool');
  const args = call.args && typeof call.args === 'object' ? call.args : {};
  const path = base(args.path || args.file || args.filename || '');
  const failed = !ok || /^exit [1-9]/.test(String(result ?? ''));
  if (failed) return snagLine(call, { result });
  switch (name) {
    case 'read_file': case 'read_range': return `Did: read ${path}`;
    case 'read_files': return `Did: read ${Array.isArray(args.paths) ? args.paths.length : 1} files`;
    case 'list_dir': case 'glob': case 'grep': case 'outline':
    case 'project_map': case 'repo_map': return 'Did: looked through the project';
    case 'write_file': return `Did: wrote ${path}`;
    case 'append_file': return `Did: added to ${path}`;
    case 'edit_file': case 'multi_edit': case 'apply_patch': return `Did: edited ${path}`;
    case 'run_tests': return 'Did: ran the tests, they passed';
    case 'bash': {
      const cmd = String(args.command || '');
      return /\b(test|check|lint|build|verify)\b/i.test(cmd)
        ? 'Did: ran the check, it passed' : 'Did: ran a command';
    }
    case 'web_search': return 'Did: researched it';
    case 'fetch_url': return 'Did: read a web page';
    case 'todo': case 'todo_write': return null; // plan diagram covers it
    case 'task': return 'Did: finished a side task';
    default: return 'Did: finished a step';
  }
}

/** One plain line for a failure, plus what happens next. No raw error. */
export function firstErrorLine(result = '') {
  const lines = String(result ?? '').split('\n').map((l) => l.trim()).filter(Boolean)
    .filter((l) => !/^exit [1-9]\d*$/.test(l) && !/^command (?:failed|timed out)/i.test(l));
  const hit = lines.find((l) => /error|fail|assert|expected|not ok|✖|×/i.test(l)) || lines[0] || '';
  return sanitizeNarrationText(hit.replace(/^(?:NODE_TEST|TESTS_PROTECTED|INVALID_ARGS|REPEAT_ERROR|UNKNOWN_TOOL|RESEARCH_REPEAT|INVENTED_PROMPT_PATH):\s*/, ''), { max: 110 });
}
/** Canonical error class: AssertionError/Error line, headers,
 * paths, test names, quoted values and case letters stripped, so
 * the same root failure keys identically across test files. */
export function canonicalErrorClass(result = '') {
  const lines = String(result ?? '').split('\n').map((l) => l.trim()).filter(Boolean);
  const line = lines.find((l) => /assertionerror|\berror:/i.test(l))
    || lines.find((l) => /error|fail|assert|expected|not ok|✖/i.test(l)) || lines[0] || '';
  return line.toLowerCase()
    .replace(/^(?:fail|not ok \d+|✖)\s*[-:]?\s*/, '')
    .replace(/\/[\w./-]+/g, '/path').replace(/[\w./-]+\.(?:test|spec)\.[a-z]+/g, 'test')
    .replace(/'[^']*'|"[^"]*"/g, "''")
    .replace(/\bcase [a-z]\b/g, 'case #').replace(/\d+/g, '#')
    .replace(/\s+/g, ' ').trim().slice(0, 200);
}

export function checkFailureKey(command = '', result = '', visibleLine = '') {
  // Key on what J sees: generic visible lines collapse regardless
  // of invisible error detail; check lines canonicalize command
  // spelling. Audit 2026-12-24: identical visible line printed 25x.
  const visible = String(visibleLine || '').toLowerCase()
    .replace(/\(attempt \d+(?:\/\d+)?\)/g, '').replace(/\d+/g, '#').trim();
  if (visible && !visible.includes('the check failed')) return visible;
  const cmd = String(command).trim().toLowerCase().replace(/\s+/g, ' ')
    .replace(/^(?:cd\s+\S+\s*&&\s*)?/, '').replace(/\s*\|.*$/, '')
    .replace(/^npm\s+(?:run\s+)?test\b/, 'node --test')
    // Varying test-file args are the same snag class to J: 25
    // checks on t{i}.test.mjs printed 25 snag lines.
    .replace(/^(node --test)(?:\s+\S+)+$/, '$1');
  const err = canonicalErrorClass(result);
  return `${cmd}|${err}`;
}
/** One snag/continuing line per distinct failure, count collapsed. */
export function createNarrationDeduper() {
  const seen = new Map();
  return {
    note(key, line) {
      const k = String(key || line);
      const n = (seen.get(k) || 0) + 1;
      seen.set(k, n);
      return n === 1 ? line : null;
    },
    count(key) { return seen.get(String(key)) || 0; },
    reset() { seen.clear(); },
  };
}
export function snagLine(call = {}, { result = '', attempt = null, cap = null } = {}) {
  const name = String(call.name || '');
  if (name === 'run_tests' || name === 'bash') {
    const rawCmd = String(call.args?.command || call.command || '');
    const cmd = /npm\s+install|jest/i.test(rawCmd) ? 'install attempt' : sanitizeNarrationText(rawCmd, { max: 60 });
    const held = /^(?:NODE_TEST|TESTS_PROTECTED|INVALID_ARGS|REPEAT_ERROR|UNKNOWN_TOOL|RESEARCH_REPEAT|INVENTED_PROMPT_PATH):/.test(String(result ?? '').trim());
    const err = held ? '' : firstErrorLine(result);
    if (!cmd && !err) return 'Snag: the check failed. Continuing on fixing it.';
    const att = attempt ? ` Trying a different fix (attempt ${attempt}${cap ? `/${cap}` : ''}).` : ' Trying a different fix.';
    return `Snag: the check failed${cmd ? ` (${cmd})` : ''}${err ? `: ${err}` : ''}.${att}`;
  }
  if (['write_file', 'append_file', 'edit_file', 'multi_edit', 'apply_patch'].includes(name)) {
    return 'Snag: that edit did not land. Continuing another way.';
  }
  if (['read_file', 'read_range', 'read_files', 'list_dir', 'grep', 'glob'].includes(name)) {
    return 'Snag: could not read that. Continuing another way.';
  }
  return 'Snag: a step failed. Continuing another way.';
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

/** Plain version of a verdict/reason line: plumbing words out. */
export function plainReason(text, fallback = 'the rest of the task.') {
  const value = String(text ?? '').replace(/\s+/g, ' ').trim();
  if (!value) return fallback;
  if (/\b(horde|venice|gateway|provider|queue|eta|route|worker|model|job_id)\b|TOOL_CALL|Valid tool names|unknown-tool/i.test(value)) {
    return /check|test|verify/i.test(value)
      ? 'the check still needs to run.'
      : 'it stopped before finishing.';
  }
  return value.length > 140 ? `${value.slice(0, 137)}...` : value;
}
