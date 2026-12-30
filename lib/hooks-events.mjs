/**
 * Hooks v2 events and the `if` filter.
 *
 * All Claude Code hook events are recognized here. The `if` filter is a small
 * safe expression over the hook payload: equality/inequality, regex match
 * (=~ / !~), contains/startsWith/endsWith, boolean &&/||/!, and dotted fields
 * such as tool, tool_name, args.command, payload.cwd.
 */

export const ALL_HOOK_EVENTS = Object.freeze([
  'PreToolUse', 'PostToolUse', 'PostToolUseFailure', 'Stop', 'StopFailure',
  'SessionStart', 'SessionEnd', 'UserPromptSubmit', 'PreCompact', 'PostCompact',
  'SubagentStart', 'SubagentStop', 'Notification', 'ConfigChange', 'InstructionsLoaded',
]);

export function isHookEvent(name) {
  return ALL_HOOK_EVENTS.includes(String(name || ''));
}

const warned = new Set();
const MAX_WARNED = 256;

/** True only the first time this warning key is seen (bounded set). */
export function warnOnce(key, message = '') {
  const k = String(key ?? message).slice(0, 300);
  if (warned.has(k)) return false;
  if (warned.size >= MAX_WARNED) {
    const first = warned.values().next().value;
    warned.delete(first);
  }
  warned.add(k);
  return true;
}

export function resetHookWarnings() {
  warned.clear();
}

function tokenize(src) {
  const tokens = [];
  let i = 0;
  const text = String(src);
  while (i < text.length) {
    const ch = text[i];
    if (/\s/.test(ch)) { i += 1; continue; }
    const two = text.slice(i, i + 2);
    if (['&&', '||', '==', '!=', '=~', '!~', '>=', '<='].includes(two)) {
      tokens.push({ t: 'op', v: two });
      i += 2;
      continue;
    }
    if ('()!<>'.includes(ch)) {
      tokens.push({ t: ch === '(' || ch === ')' ? ch : 'op', v: ch });
      i += 1;
      continue;
    }
    if (ch === '"' || ch === "'") {
      let j = i + 1;
      let out = '';
      while (j < text.length && text[j] !== ch) {
        if (text[j] === '\\' && j + 1 < text.length) { out += text[j + 1]; j += 2; continue; }
        out += text[j];
        j += 1;
      }
      if (j >= text.length) throw new Error('unterminated string');
      tokens.push({ t: 'value', v: out });
      i = j + 1;
      continue;
    }
    const num = /^-?\d+(?:\.\d+)?/.exec(text.slice(i));
    if (num) { tokens.push({ t: 'value', v: Number(num[0]) }); i += num[0].length; continue; }
    const word = /^[A-Za-z_][A-Za-z0-9_.-]*/.exec(text.slice(i));
    if (word) {
      const w = word[0];
      const lower = w.toLowerCase();
      if (['true', 'false', 'null'].includes(lower)) tokens.push({ t: 'value', v: lower === 'true' ? true : lower === 'false' ? false : null });
      else if (['contains', 'startswith', 'endswith', 'matches', 'and', 'or', 'not'].includes(lower)) tokens.push({ t: 'op', v: lower });
      else tokens.push({ t: 'ident', v: w });
      i += w.length;
      continue;
    }
    throw new Error(`unexpected character ${JSON.stringify(ch)}`);
  }
  return tokens;
}

function fieldValue(ctx, name) {
  const root = ctx && typeof ctx === 'object' ? ctx : {};
  const payload = root.payload && typeof root.payload === 'object' ? root.payload : {};
  const paths = {
    tool: root.tool ?? payload.tool_name ?? null,
    tool_name: root.tool ?? payload.tool_name ?? null,
    event: root.event ?? payload.hook_event_name ?? null,
    hook_event_name: root.event ?? payload.hook_event_name ?? null,
    args: root.args ?? payload.tool_input ?? null,
    tool_input: root.args ?? payload.tool_input ?? null,
    result: root.result ?? payload.tool_response ?? null,
    tool_response: root.result ?? payload.tool_response ?? null,
    session: root.sessionId ?? payload.session_id ?? null,
    session_id: root.sessionId ?? payload.session_id ?? null,
    cwd: root.cwd ?? payload.cwd ?? null,
    error: root.error ?? payload.error ?? null,
    message: root.message ?? payload.message ?? null,
    agent: root.agent ?? payload.agent ?? null,
    task: root.task ?? payload.task ?? null,
    payload,
  };
  const parts = String(name).split('.');
  let cur = paths;
  for (const part of parts) {
    if (cur == null || typeof cur !== 'object' || !(part in cur)) return undefined;
    cur = cur[part];
  }
  return cur;
}

function compare(op, left, right) {
  const l = left ?? '';
  const r = right ?? '';
  switch (op) {
    case '==': return typeof left === 'number' || typeof right === 'number' ? Number(left) === Number(right) : String(l) === String(r);
    case '!=': return !compare('==', left, right);
    case '>=': return Number(left) >= Number(right);
    case '<=': return Number(left) <= Number(right);
    case '>': return Number(left) > Number(right);
    case '<': return Number(left) < Number(right);
    case '=~': return new RegExp(String(right)).test(String(left ?? ''));
    case '!~': return !new RegExp(String(right)).test(String(left ?? ''));
    case 'contains': return Array.isArray(left) ? left.some((x) => String(x) === String(right)) : String(l).includes(String(r));
    case 'startswith': return String(l).toLowerCase().startsWith(String(r).toLowerCase());
    case 'endswith': return String(l).toLowerCase().endsWith(String(r).toLowerCase());
    case 'matches': return new RegExp(String(right)).test(String(left ?? ''));
    default: throw new Error(`unknown operator ${op}`);
  }
}

/**
 * Evaluate an `if` filter against a hook context. Absent/empty filter matches.
 * A malformed expression returns {ok:false, match:false, error} — callers
 * warn once and never crash.
 */
export function evaluateHookIf(expr, ctx = {}) {
  if (expr === undefined || expr === null || String(expr).trim() === '') return { ok: true, match: true };
  try {
    const tokens = tokenize(String(expr));
    let pos = 0;
    const peek = () => tokens[pos];
    const eat = (v) => {
      const t = tokens[pos];
      if (!t || (v && t.v !== v)) throw new Error(`expected ${v || 'token'}`);
      pos += 1;
      return t;
    };
    let parseOr;
    const parsePrimary = () => {
      const t = peek();
      if (!t) throw new Error('unexpected end');
      if (t.t === '(') { eat('('); const v = parseOr(); eat(')'); return v; }
      if (t.t === 'op' && (t.v === '!' || t.v === 'not')) { eat(t.v); return !truthy(parsePrimary()); }
      if (t.t === 'op' && t.v === '!=') { eat('!='); return !truthy(parsePrimary()); }
      if (t.t === 'value') { pos += 1; return t.v; }
      if (t.t === 'ident') { pos += 1; return fieldValue(ctx, t.v); }
      throw new Error(`unexpected ${JSON.stringify(t.v)}`);
    };
    const parseCompare = () => {
      let left = parsePrimary();
      for (;;) {
        const t = peek();
        if (!t || t.t !== 'op' || !['==', '!=', '>', '<', '>=', '<=', '=~', '!~', 'contains', 'startswith', 'endswith', 'matches'].includes(t.v)) break;
        pos += 1;
        const right = parsePrimary();
        left = compare(t.v, left, right);
      }
      return left;
    };
    const parseAnd = () => {
      let left = parseCompare();
      for (;;) {
        const t = peek();
        if (!t || t.t !== 'op' || !['&&', 'and'].includes(t.v)) break;
        pos += 1;
        const right = parseCompare();
        left = truthy(left) && truthy(right);
      }
      return left;
    };
    parseOr = () => {
      let left = parseAnd();
      for (;;) {
        const t = peek();
        if (!t || t.t !== 'op' || !['||', 'or'].includes(t.v)) break;
        pos += 1;
        const right = parseAnd();
        left = truthy(left) || truthy(right);
      }
      return left;
    };
    const value = parseOr();
    if (pos < tokens.length) throw new Error('trailing tokens');
    return { ok: true, match: truthy(value) };
  } catch (err) {
    return { ok: false, match: false, error: String(err?.message || err) };
  }
}

function truthy(value) {
  if (Array.isArray(value)) return value.length > 0;
  if (typeof value === 'string') return value.length > 0;
  return Boolean(value);
}

/** Build the event payload for hooks that do not carry a tool call. */
export function eventPayload({ event, sessionId = null, cwd = '', message = '', text = '', reason = '', error = '', agent = null, task = null, extra = {} } = {}) {
  return {
    hook_event_name: event || null,
    session_id: sessionId ?? null,
    cwd: cwd || null,
    tool_name: null,
    tool_input: null,
    tool_response: null,
    message: message || null,
    text: text || null,
    reason: reason || null,
    error: error || null,
    agent: agent || null,
    task: task || null,
    ...extra,
  };
}
