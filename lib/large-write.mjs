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
 * Content characters per chunk that survive the smallest live cap.
 * 512 tokens of JSON-escaped code is roughly 1,600-1,900 characters of
 * wire text including the <tool_call> framing; 1,400 content characters
 * (about 35-45 lines) leaves headroom for escaping and a short preamble.
 * Bigger routes could take more per chunk, but one safe size everywhere
 * beats a recipe the model must re-derive per provider.
 */
export const SAFE_CHUNK_CHARS = 1_400;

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
  `For a file longer than about 40 lines, write it in chunks: write_file the first chunk ` +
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
  `Big file (>~40 lines): write_file first ~${SAFE_CHUNK_CHARS} chars, then append_file chunks until complete; never one huge write or a stub.`;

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
export function truncatedResumeNudge(onDisk = []) {
  const known = (Array.isArray(onDisk) ? onDisk : [])
    .filter((f) => f && f.path)
    .slice(-4)
    .map((f) => `${f.path} (${f.lines} lines, ${f.chars} characters on disk)`)
    .join(', ');
  return (
    '[Output cut off] Your last reply hit the token limit before it finished, so that call ' +
    'did not run and nothing from it reached disk. Do not restart the file and do not shrink ' +
    'it to a stub. ' +
    (known ? `Already on disk: ${known}. Continue from there: ` : 'Continue in smaller pieces: ') +
    `send the next piece only, at most ~${SAFE_CHUNK_CHARS} characters, with append_file ` +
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
