/**
 * Large files on small output caps.
 *
 * Why "max coding capability is around 100 lines" (owner, 2026-12-17):
 * one reply is one generation, and the keyless routes cap that generation
 * hard — AI Horde asks for max_length 1024 and anonymous workers serve as
 * few as 512 tokens (lib/agent.mjs), Hugging Face max_new_tokens 1024,
 * native routes max_tokens 4096. A write_file call carries the whole file
 * inside that one reply, JSON-escaped, so ~512-1024 tokens is roughly
 * 40-100 lines of code and then the call is cut mid-content: nothing
 * parses, nothing reaches disk, and the retry asks for the same too-big
 * write again. The file-size limits in the tool layer were never the
 * wall (write_file itself is uncapped; the quality gate refused only
 * >24,000 chars, long after truncation); the wall is per-reply output.
 *
 * The fix is chunked writing as a first-class flow, not a workaround:
 * write_file the first chunk, append_file the rest, each chunk small
 * enough to survive the smallest cap, until the file is complete. This
 * module holds the shared numbers, the completeness check that tells a
 * finished file from a cut-off one, and the exact guidance wording every
 * surface (tool docs, system prompts, refusal and resume nudges) reuses,
 * so the model hears one consistent recipe.
 */

/**
 * Content characters per chunk. Was 1,400 (sized for a 512-token
 * worker), which made a 1,000-line build ~30 write steps minimum at
 * 20-50s of Horde queue per step: the chunk recipe itself was the
 * speed ceiling (owner, 2026-12-18: bigger tasks take very long).
 * Horde is asked for max_length 1024 and the live battery landed a
 * single 3,335-character / 117-line write cleanly, so 2,000 chars
 * (~50-65 lines) cuts write steps by a third while keeping headroom
 * under the 1024-token cap. A reply that still truncates falls back
 * to half-size pieces via truncatedResumeNudge, so the failure cost
 * is one step, not the build.
 */
export const SAFE_CHUNK_CHARS = 2_000;

/**
 * Adaptive per-reply content budget (AIMD, child-A audit 2026-12-19):
 * clean landings probe up x1.3 toward 3200 (a 3335-char write landed
 * live under the 1024-token cap), truncation halves toward 700 with a
 * cooldown, sick routes (low health / long eta) cap low. Pure: caller
 * keeps {chunk, cleanStreak, cooldown} state per route.
 */
export function adaptiveChunk(state = {}, event = {}) {
  let chunk = state.chunk || SAFE_CHUNK_CHARS;
  let cleanStreak = state.cleanStreak || 0;
  let cooldown = state.cooldown || 0;
  if (event.truncated) {
    chunk = Math.max(700, Math.floor(chunk / 2));
    cleanStreak = 0; cooldown = 3;
  } else if (event.landed) {
    cleanStreak += 1;
    if (cooldown > 0) cooldown -= 1;
    else if (cleanStreak >= 2) { chunk = Math.min(3200, Math.round(chunk * 1.3)); cleanStreak = 0; }
  }
  if (event.health !== undefined && event.health < 0.35) chunk = Math.min(chunk, 1400);
  else if (event.health !== undefined && event.health < 0.5) chunk = Math.min(chunk, 2200);
  if (event.etaSeconds !== undefined && event.etaSeconds > 120) chunk = Math.min(chunk, 1400);
  else if (event.etaSeconds !== undefined && event.etaSeconds > 60) chunk = Math.min(chunk, 2200);
  return { chunk, cleanStreak, cooldown };
}

/**
 * A single write/append bigger than this cannot fit even the native
 * 4,096-token reply cap once JSON escaping is counted (~12k chars of
 * code is already past it), so refusing it before disk and naming the
 * chunk recipe is strictly better than letting it truncate. The old
 * 24,000 limit never fired before truncation did.
 */
export const MAX_SINGLE_WRITE_CHARS = 12_000;

/** The one recipe, reused verbatim wherever the model is told how. */
export const LARGE_FILE_GUIDANCE =
  `For a file longer than about 80 lines, write it in chunks: write_file the first chunk ` +
  `(at most ~${SAFE_CHUNK_CHARS} characters), then append_file each next chunk of at most ` +
  `~${SAFE_CHUNK_CHARS} characters, ending every chunk at a line boundary, until the file is ` +
  'complete. One reply cannot carry a big file — it gets cut off mid-write and nothing lands. ' +
  'Never shrink the file to a stub or summary to make it fit; keep appending until every part ' +
  'is on disk, then verify the final line count and syntax.';

/**
 * The same recipe in one short line for the small-model brief, whose
 * prompt budget is guarded (a wall of text drowns the ask on Horde).
 * The full guidance rides the native prompt and injected task notes.
 */
export const LARGE_FILE_GUIDANCE_SHORT =
  `Big file: write_file ~${SAFE_CHUNK_CHARS} chars, append_file chunks, batch module+test writes in one reply; never a stub.`;

/** Count lines the way the write tools report them (trailing newline = no extra line). */
export function countLines(text) {
  const s = String(text ?? '');
  if (!s) return 0;
  const lines = s.split('\n').length;
  return s.endsWith('\n') ? lines - 1 : lines;
}

const CODE_EXTS = new Set([
  '.js', '.mjs', '.cjs', '.ts', '.tsx', '.jsx', '.py', '.sh', '.bash',
  '.c', '.h', '.cpp', '.hpp', '.java', '.go', '.rs', '.rb', '.php',
  '.css', '.scss', '.html', '.htm', '.json', '.yml', '.yaml', '.toml',
]);

function extOf(path) {
  const m = /\.([A-Za-z0-9]+)$/.exec(String(path ?? ''));
  return m ? '.' + m[1].toLowerCase() : '';
}

/**
 * Scan code-ish text for the marks of a cut-off write: brackets left
 * open, an unterminated string/template/block comment, or an unclosed
 * Markdown fence. Strings and comments are skipped so a brace inside
 * either does not count. This is a completeness signal, not a parser:
 * a deliberate first chunk of a function reports open brackets (that is
 * the point — it tells the loop "keep appending"), and exotic syntax
 * (regex literals with braces, Python f-string braces) can mislead it,
 * so callers word it as "looks incomplete", never as an error verdict.
 *
 * Returns { complete, reasons: string[], open: { '{': n, '(': n, '[': n } }.
 */
export function writeCompleteness(text, { path = '' } = {}) {
  const s = String(text ?? '');
  const ext = extOf(path);
  const reasons = [];
  const open = { '{': 0, '(': 0, '[': 0 };
  if (!s.trim()) return { complete: false, reasons: ['the file is empty'], open };

  // Markdown fence: an odd number of ``` fences means the last block
  // never closed — the classic cut-off README/doc write.
  if (ext === '.md' || ext === '.markdown' || ext === '') {
    const fences = (s.match(/^```/gm) || []).length;
    if (fences % 2 === 1) reasons.push('an unclosed ``` code fence');
  }
  if (ext && !CODE_EXTS.has(ext) && ext !== '.md' && ext !== '.markdown') {
    return { complete: reasons.length === 0, reasons, open };
  }

  const hashComments = ['.py', '.sh', '.bash', '.yml', '.yaml', '.toml', '.rb'].includes(ext);
  let i = 0;
  let unterminated = '';
  while (i < s.length) {
    const c = s[i];
    const next = s[i + 1] || '';
    // Comments.
    if (c === '/' && next === '/') { const e = s.indexOf('\n', i); i = e === -1 ? s.length : e; continue; }
    if (c === '/' && next === '*') {
      const e = s.indexOf('*/', i + 2);
      if (e === -1) { unterminated = 'an unterminated /* comment'; break; }
      i = e + 2; continue;
    }
    if (hashComments && c === '#') { const e = s.indexOf('\n', i); i = e === -1 ? s.length : e; continue; }
    if (c === '<' && s.startsWith('<!--', i)) {
      const e = s.indexOf('-->', i + 4);
      if (e === -1) { unterminated = 'an unterminated <!-- comment'; break; }
      i = e + 3; continue;
    }
    // Strings: ', ", ` (template literals may span lines; the others
    // ending at a newline is itself a cut-off sign only at EOF).
    if (c === "'" || c === '"' || c === '`') {
      const quote = c;
      i += 1;
      let closed = false;
      while (i < s.length) {
        if (s[i] === '\\') { i += 2; continue; }
        if (s[i] === quote) { closed = true; i += 1; break; }
        if (s[i] === '\n' && quote !== '`') break;
        i += 1;
      }
      if (!closed && i >= s.length) unterminated = `an unterminated ${quote} string`;
      continue;
    }
    if (c === '{' || c === '(' || c === '[') open[c] += 1;
    else if (c === '}') open['{'] = Math.max(0, open['{'] - 1);
    else if (c === ')') open['('] = Math.max(0, open['('] - 1);
    else if (c === ']') open['['] = Math.max(0, open['['] - 1);
    i += 1;
  }
  if (unterminated) reasons.push(unterminated);
  for (const [bracket, n] of Object.entries(open)) {
    if (n > 0) reasons.push(`${n} unclosed '${bracket}'`);
  }
  // Cut mid-line: the last line ends on an operator/continuation with
  // no trailing newline. Weak alone, so it only counts with company.
  const lastLine = s.slice(s.lastIndexOf('\n') + 1);
  if (reasons.length && !s.endsWith('\n') && /[=+\-*/%<>&|?:,.\\]$/.test(lastLine.trimEnd())) {
    reasons.push('the last line stops mid-expression');
  }
  return { complete: reasons.length === 0, reasons, open };
}

/**
 * The resume instruction after a reply was cut off, naming what is
 * already on disk so the model continues instead of restarting (a
 * restart re-truncates at the same place) or shrinking to a stub.
 * `onDisk` is [{ path, lines, chars }] for files written this turn.
 */
export function truncatedResumeNudge(onDisk = [], chunkChars = SAFE_CHUNK_CHARS) {
  const known = (Array.isArray(onDisk) ? onDisk : [])
    .filter((f) => f && f.path)
    .slice(-4)
    .map((f) => `${f.path} (${f.lines} lines, ${f.chars} characters on disk)`)
    .join(', ');
  return (
    '[Output cut off] Your last reply hit the token limit before it finished. ' +
    'Do not restart the file and do not shrink it to a stub. ' +
    (known ? `Part of it is already on disk: ${known}. Continue from there: ` : 'Nothing from it reached disk; continue in smaller pieces: ') +
    `send the next piece only, at most ~${Math.floor((Number(chunkChars) || SAFE_CHUNK_CHARS) / 2)} characters, with append_file ` +
    '(write_file only if the file does not exist yet), ending at a line boundary. Repeat ' +
    'append_file chunk by chunk until the file is complete, then verify its line count and syntax.'
  );
}

/**
 * Lines-per-file facts parsed from a write tool's own result, for the
 * summary/metrics seam: the report names how many lines each file ended
 * with, from observed tool output, never from the model's claim.
 * Returns { path, lines } or null.
 */
export function linesFromWriteResult(name, args, result) {
  const text = String(result ?? '');
  const path = typeof args?.path === 'string' ? args.path : '';
  if (!path) return null;
  let m = null;
  let chars = null;
  if (name === 'write_file') {
    m = /^Wrote (\d+) lines? \((\d+) characters\)/.exec(text);
    if (m) chars = Number(m[2]);
  } else if (name === 'append_file') {
    m = /\bNow (\d+) lines? \((\d+) characters\) total/.exec(text);
    if (m) chars = Number(m[2]);
  } else if (name === 'edit_file' || name === 'multi_edit') {
    m = /\bnow (\d+) lines?\b/i.exec(text);
  }
  if (!m) return null;
  return { path, lines: Number(m[1]), ...(chars === null ? {} : { chars }) };
}

/**
 * Salvage a truncated write_file/append_file call: the reply hit the
 * token limit mid-content, the JSON never closed, and the whole chunk
 * used to be discarded (live bench 2026-12-18: 3 truncations, 6
 * minutes, 0 lines). The partial content up to the last complete line
 * is real code the model already paid queue time for; land it and let
 * the next step append the rest. Returns { name, path, content } or
 * null. Path must be a plain relative path; content is JSON-unescaped
 * with an incomplete escape tail dropped.
 */
/** Decide what a salvaged truncated write may touch. A partial write_file
 *  never overwrites an existing non-empty file; an append keeps the existing
 *  content and returns the combined text for validation before an atomic
 *  replace. */
export function truncatedWriteTarget({ name = 'write_file', content = '' } = {}, before = '') {
  const existing = String(before ?? '');
  if (existing.trim() && name !== 'append_file') {
    return { ok: false, next: existing, reason: 'kept existing file; partial write_file not landed' };
  }
  const next = name === 'append_file' && existing ? existing + String(content ?? '') : String(content ?? '');
  return { ok: true, next, reason: '' };
}

export function salvageTruncatedWrite(text) {
  const s = String(text ?? '');
  const start = s.lastIndexOf('<tool_call>');
  const body = start === -1 ? s : s.slice(start);
  const nameM = /"(?:name)"\s*:\s*"(write_file|append_file)"/.exec(body) ||
    /<tool_call>\s*(write_file|append_file)\b/.exec(body);
  // Nameless native-args shape {"path":...,"content":...} truncated
  // mid-content is a write by construction; assume write_file.
  const assumedName = nameM ? nameM[1] : 'write_file';
  const pathM = /"path"\s*:\s*"([^"\\]+)"/.exec(body) ||
    /<arg_key>path<\/arg_key>\s*<arg_value>([^<]+)<\/arg_value>/.exec(body);
  if (!pathM) return null;
  const rel = pathM[1].trim();
  if (!rel || rel.startsWith('/') || rel.split('/').includes('..')) return null;
  let raw = null;
  const contentM = /"content"\s*:\s*"/.exec(body);
  if (contentM) raw = body.slice(contentM.index + contentM[0].length);
  else {
    const argM = /<arg_key>content<\/arg_key>\s*<arg_value>/.exec(body);
    if (argM) raw = body.slice(argM.index + argM[0].length).replace(/<\/arg_value>[\s\S]*$/, '');
  }
  if (raw === null) return null;
  let out = '';
  for (let i = 0; i < raw.length; i++) {
    const c = raw[i];
    if (c === '\\') {
      const n = raw[i + 1];
      if (n === undefined) break;
      if (n === 'n') { out += '\n'; i++; }
      else if (n === 't') { out += '\t'; i++; }
      else if (n === 'r') { out += '\r'; i++; }
      else if (n === 'u') {
        const hex = raw.slice(i + 2, i + 6);
        if (!/^[0-9a-fA-F]{4}$/.test(hex)) break;
        out += String.fromCharCode(parseInt(hex, 16)); i += 5;
      } else { out += n; i++; }
    } else if (c === '"' && contentM) break;
    else out += c;
  }
  const cut = out.lastIndexOf('\n');
  if (cut <= 0) return null;
  const content = out.slice(0, cut + 1);
  if (content.trim().length < 40) return null;
  return { name: assumedName, path: rel, content };
}
