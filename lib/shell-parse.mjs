/**
 * Small shell-aware scanners shared by the permission gate and the bash tool.
 * They are not a full shell parser: they track single/double quotes, escapes
 * and command-substitution boundaries so a quoted `&` or `2>&1` is never
 * mistaken for backgrounding, and `&&` / `;` / `|` chain pieces are checked
 * one command at a time.
 */

const isSpace = (ch) => ch === ' ' || ch === '\t' || ch === '\r';

function scan(text, visit) {
  const s = String(text ?? '');
  let quote = null;
  let depth = 0;
  for (let i = 0; i < s.length; i += 1) {
    const ch = s[i];
    if (quote === "'") {
      if (ch === "'") quote = null;
      continue;
    }
    if (quote === '"') {
      if (ch === '\\') { i += 1; continue; }
      if (ch === '"') quote = null;
      continue;
    }
    if (ch === '\\') { i += 1; continue; }
    if (ch === "'" || ch === '"') { quote = ch; continue; }
    if (ch === '`') {
      visit({ type: 'backtick', index: i });
      continue;
    }
    if (ch === '$' && s[i + 1] === '(') {
      depth += 1;
      visit({ type: 'subshell', index: i });
      i += 1;
      continue;
    }
    if (ch === ')') {
      if (depth > 0) depth -= 1;
      visit({ type: 'close-paren', index: i });
      continue;
    }
    if (ch === '(') {
      visit({ type: 'paren', index: i });
      continue;
    }
    if (ch === '&') {
      const prev = s[i - 1] || '';
      const next = s[i + 1] || '';
      if (next === '&') {
        visit({ type: 'op', op: '&&', index: i, length: 2 });
        i += 1;
        continue;
      }
      if (next === '>' || prev === '>' || prev === '<' || prev === '|' || prev === '&') {
        // >&, <&, 2>&1, |&, && already handled: not backgrounding.
        continue;
      }
      visit({ type: 'background', index: i });
      continue;
    }
    if (ch === '|') {
      if (s[i + 1] === '|') {
        visit({ type: 'op', op: '||', index: i, length: 2 });
        i += 1;
      } else {
        visit({ type: 'op', op: '|', index: i, length: 1 });
      }
      continue;
    }
    if (ch === ';') {
      visit({ type: 'op', op: ';', index: i, length: 1 });
      continue;
    }
    if (ch === '\n') {
      visit({ type: 'op', op: '\n', index: i, length: 1 });
      continue;
    }
  }
}

/** Top-level background `&` positions (quotes, redirections and && excluded). */
export function backgroundOperators(command) {
  const out = [];
  scan(command, (e) => { if (e.type === 'background') out.push(e.index); });
  return out;
}

/** Does the command background a process with a bare top-level `&`? */
export function hasBackgroundOperator(command) {
  return backgroundOperators(command).length > 0;
}

function hasUnquotedRedirect(text) {
  let found = false;
  const s = String(text ?? '');
  let quote = null;
  for (let i = 0; i < s.length; i += 1) {
    const ch = s[i];
    if (quote === "'") { if (ch === "'") quote = null; continue; }
    if (quote === '"') { if (ch === '\\') { i += 1; continue; } if (ch === '"') quote = null; continue; }
    if (ch === '\\') { i += 1; continue; }
    if (ch === "'" || ch === '"') { quote = ch; continue; }
    if (ch === '>') {
      const prev = s[i - 1] || '';
      const next = s[i + 1] || '';
      if (next === '&' || prev === '-') continue;
      found = true;
    }
  }
  return found;
}

/**
 * Split a command into background jobs and the foreground remainder at
 * top-level single `&` operators. Returns null when nothing is backgrounded.
 * `A & B & C` gives backgrounds ['A', 'B'], foreground 'C'.
 */
export function splitBackground(command) {
  const s = String(command ?? '');
  const ops = backgroundOperators(s);
  if (!ops.length) return null;
  const backgrounds = [];
  let foreground = '';
  let start = 0;
  for (const index of ops) {
    backgrounds.push(s.slice(start, index).trim());
    start = index + 1;
  }
  foreground = s.slice(start).trim();
  return { backgrounds: backgrounds.filter(Boolean), foreground };
}

/** True when a bare background job has no output redirect (the old hang shape). */
export function backgroundsWithoutRedirect(command) {
  const split = splitBackground(command);
  if (!split || !split.backgrounds.length) return false;
  if (!split.backgrounds.every((part) => !hasUnquotedRedirect(part))) return false;
  return !hasUnquotedRedirect(split.foreground);
}

/** Remove a leading `nohup` and its optional `--`; nohup is useless once detached. */
export function stripNohup(command) {
  return String(command ?? '').replace(/^\s*nohup(?:\s+--)?\s+/, '').trim();
}

const OP_RE = /^(?:&&|\|\||[;|&])$/;

/** Split into top-level commands, including payloads inside $(...) and backticks. */
export function shellCommandSegments(command, depth = 0) {
  const s = String(command ?? '');
  if (!s.trim() || depth > 4) return [];
  const boundaries = [];
  const nested = [];
  let parenDepth = 0;
  scan(s, (e) => {
    if (e.type === 'op' && parenDepth === 0) {
      boundaries.push({ index: e.index, length: e.op.length });
    } else if (e.type === 'background' && parenDepth === 0) {
      boundaries.push({ index: e.index, length: 1 });
    } else if (e.type === 'paren') {
      parenDepth += 1;
    } else if (e.type === 'close-paren') {
      if (parenDepth > 0) parenDepth -= 1;
    } else if (e.type === 'backtick') {
      const end = s.indexOf('`', e.index + 1);
      if (end > e.index) nested.push(s.slice(e.index + 1, end));
    } else if (e.type === 'subshell') {
      let d = 1;
      let j = e.index + 2;
      let q = null;
      for (; j < s.length && d > 0; j += 1) {
        const ch = s[j];
        if (q) {
          if (ch === q) q = null;
          else if (ch === '\\' && q === '"') j += 1;
          continue;
        }
        if (ch === "'" || ch === '"') q = ch;
        else if (ch === '\\') j += 1;
        else if (ch === '(') d += 1;
        else if (ch === ')') d -= 1;
      }
      if (d === 0) nested.push(s.slice(e.index + 2, j - 1));
    }
  });
  const segments = [];
  let from = 0;
  for (const b of boundaries) {
    if (b.index > from) segments.push(s.slice(from, b.index));
    from = b.index + b.length;
  }
  if (from < s.length) segments.push(s.slice(from));
  // `)` from a subshell segment can sit in the last segment; drop a trailing
  // unmatched close paren so `(rm x)` matches the same as `rm x`.
  const cleaned = segments.map((seg) => seg.trim()).filter(Boolean);
  // Handle simple parenthesized subshell `( ... )` as another level.
  const extra = [];
  for (const seg of cleaned) {
    if (/^\(+/.test(seg) || /\)+$/.test(seg)) {
      const inner = seg.replace(/^\(+/, '').replace(/\)+$/, '').trim();
      if (inner) extra.push(inner);
    }
  }
  const all = [...cleaned, ...extra];
  for (const body of nested) all.push(...shellCommandSegments(body, depth + 1));
  return all;
}

/** Parse simple shell words (quotes stripped, escapes resolved). */
export function shellWords(text) {
  const s = String(text ?? '');
  const words = [];
  let cur = '';
  let has = false;
  let quote = null;
  const flush = () => { if (has || cur) words.push(cur); cur = ''; has = false; };
  for (let i = 0; i < s.length; i += 1) {
    const ch = s[i];
    if (quote === "'") {
      if (ch === "'") quote = null;
      else cur += ch;
      has = true;
      continue;
    }
    if (quote === '"') {
      if (ch === '"') { quote = null; continue; }
      if (ch === '\\' && i + 1 < s.length) { i += 1; cur += s[i]; has = true; continue; }
      cur += ch;
      has = true;
      continue;
    }
    if (ch === '\\' && i + 1 < s.length) { i += 1; cur += s[i]; has = true; continue; }
    if (ch === "'" || ch === '"') { quote = ch; has = true; continue; }
    if (isSpace(ch)) { flush(); continue; }
    cur += ch;
    has = true;
  }
  flush();
  return words;
}

const WRAPPERS = new Set(['sudo', 'command', 'exec', 'nohup', 'time', 'nice']);
const INTERPRETERS = new Set(['sh', 'bash', 'dash', 'zsh', 'ksh', 'node', 'nodejs', 'python', 'python3', 'ruby', 'perl', 'php', 'source', '.']);

/** Remove env assignments and wrappers, and return command candidate strings. */
export function shellCommandCandidates(command) {
  const out = [];
  const seen = new Set();
  const push = (value) => {
    const v = String(value ?? '').trim();
    if (!v || seen.has(v)) return;
    seen.add(v);
    out.push(v);
  };
  for (const rawSeg of shellCommandSegments(command)) {
    let seg = rawSeg.trim().replace(/^[({]+/, '').replace(/[)}]+$/, '').trim();
    if (!seg) continue;
    let words = shellWords(seg);
    let i = 0;
    while (i < words.length) {
      const w = words[i];
      if (WRAPPERS.has(w)) { i += 1; continue; }
      if (w === 'env') {
        i += 1;
        while (i < words.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(words[i])) i += 1;
        continue;
      }
      if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(w)) { i += 1; continue; }
      if (w === 'timeout' && /^\d/.test(words[i + 1] || '')) { i += 2; continue; }
      break;
    }
    if (i >= words.length) continue;
    const head = words[i];
    const rest = words.slice(i + 1);
    const stripped = [head, ...rest].join(' ');
    push(stripped);
    // `/bin/rm -rf x` must hit the same Bash(rm:*) rule as `rm -rf x`.
    const base = head.split('/').pop();
    if (base && base !== head) push([base, ...rest].join(' '));
    // `sh -c "rm x"` / `bash -lc "..."`: check the inline script too.
    if (INTERPRETERS.has(base) && (rest[0] === '-c' || rest[0] === '-lc') && typeof rest[1] === 'string') {
      for (const inner of shellCommandCandidates(rest[1])) push(inner);
    }
    // Plain original segment as written (for pattern globs that include flags/quotes).
    push(seg);
  }
  return out;
}

/** Words after leading env assignments/wrappers, for path-confinement checks. */
export function commandInvocationWords(command) {
  const out = [];
  for (const rawSeg of shellCommandSegments(command)) {
    let seg = rawSeg.trim().replace(/^[({]+/, '').replace(/[)}]+$/, '').trim();
    if (!seg) continue;
    let words = shellWords(seg);
    let i = 0;
    while (i < words.length) {
      const w = words[i];
      if (WRAPPERS.has(w)) { i += 1; continue; }
      if (w === 'env') {
        i += 1;
        while (i < words.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(words[i])) i += 1;
        continue;
      }
      if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(w)) { i += 1; continue; }
      if (w === 'timeout' && /^\d/.test(words[i + 1] || '')) { i += 2; continue; }
      break;
    }
    if (i < words.length) out.push(words.slice(i));
  }
  return out;
}
