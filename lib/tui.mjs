/**
 * Terminal UI primitives, in the style Claude Code popularised: a rounded
 * banner box, a bordered input line, tool calls rendered as a ⏺ / ⎿ tree, and
 * a braille spinner with elapsed time.
 *
 * Zero dependencies — no ink, no blessed, no chalk. Those pull a React
 * reconciler or native deps onto a phone for what is ultimately a handful of
 * escape codes. Everything here is raw ANSI and box-drawing characters.
 *
 * Width is clamped to the terminal, floored at 44 and capped at 72: Termux on
 * a phone is usually 50-something columns, and a box wider than the screen
 * wraps into garbage.
 */

import process from 'node:process';

export const width = () => {
  // Termux split-screen and a rotated phone can be narrower than the old
  // 44-column floor. Stay usable at 24+, and never draw wider than the
  // terminal that is actually there.
  const cols = Number(process.stdout.columns) || 50;
  return Math.max(24, Math.min(72, cols));
};

/** A compact context gauge: [████░░░░░░] 42%. */
export function contextBar(ratio, cols = 10) {
  const pct = Math.max(0, Math.min(1, Number(ratio) || 0));
  const size = Math.max(4, Math.min(30, Number(cols) || 10));
  const filled = Math.round(pct * size);
  return `[${'█'.repeat(filled)}${'░'.repeat(size - filled)}] ${Math.round(pct * 100)}%`;
}

/**
 * Write rendered answer lines without repainting earlier ones. The provider
 * layer is request/response for some routes, so the caller may hand us the
 * whole reply; this still has the append-only, no-flicker property of a live
 * stream and never duplicates a line on resize.
 */
export function streamRendered(text, { write = (s) => process.stdout.write(s), cols = width() } = {}) {
  const rendered = renderMarkdown(text, cols);
  if (!rendered) return 0;
  let count = 0;
  for (const line of rendered.split('\n')) {
    write(line + '\n');
    count += 1;
  }
  return count;
}

/* ---------- colour ---------- */

const code = (n) => (s) => `\x1b[${n}m${s}\x1b[0m`;

export const C = {
  dim: code(2),
  bold: code(1),
  italic: code(3),
  amber: (s) => `\x1b[38;5;179m${s}\x1b[0m`,
  sky: (s) => `\x1b[38;5;110m${s}\x1b[0m`,
  green: (s) => `\x1b[38;5;108m${s}\x1b[0m`,
  red: (s) => `\x1b[38;5;174m${s}\x1b[0m`,
  grey: (s) => `\x1b[38;5;245m${s}\x1b[0m`,
  inverse: code(7),
};

/** Visible length, ignoring ANSI escapes — needed for padding inside boxes. */
export const visible = (s) => s.replace(/\x1b\[[0-9;]*m/g, '').length;

export function pad(s, n) {
  const gap = n - visible(s);
  return gap > 0 ? s + ' '.repeat(gap) : s;
}

/**
 * Truncate to n visible columns, keeping ANSI codes intact — a naive slice
 * would cut a colour escape in half and bleed styling into the rest of the
 * line. Reset is appended if any styling was still open at the cut.
 */
export function clip(s, n) {
  if (visible(s) <= n) return s;
  let out = '';
  let seen = 0;
  let styled = false;
  const re = /(\x1b\[[0-9;]*m)|([\s\S])/g;
  let m;
  while ((m = re.exec(s))) {
    if (m[1]) {
      out += m[1];
      styled = m[1] !== '\x1b[0m';
    } else {
      if (seen >= n - 1) break;
      out += m[2];
      seen++;
    }
  }
  return out + '…' + (styled ? '\x1b[0m' : '');
}

/**
 * Clean control bytes and non-SGR escape sequences; keep SGR colour codes.
 * Error text from a provider or shell can include raw terminal control, and
 * wrapping that into a box makes unreadable garbage on a phone.
 */
function wrapSafeText(text) {
  return String(text ?? '')
    .replace(/\x1b\][^\x07]*(?:\x07|\x1b\\)/g, '')
    .replace(/\x1b\[[0-9;?]*[A-Za-z]/g, (seq) => (/^\x1b\[[0-9;]*m$/.test(seq) ? seq : ''))
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, ' ');
}

/** Only URL/path-like tokens are broken mid-word; plain words stay whole. */
const breakableToken = (word) => /[\/?&=]/.test(word);

function splitWordToWidth(word, cols) {
  const pieces = [];
  let piece = '';
  let count = 0;
  const re = /(\x1b\[[0-9;]*m)|([\s\S])/g;
  let m;
  while ((m = re.exec(word))) {
    if (m[1]) {
      piece += m[1];
      continue;
    }
    if (count >= cols) {
      pieces.push(piece);
      piece = '';
      count = 0;
    }
    piece += m[2];
    count++;
  }
  if (piece) pieces.push(piece);
  return pieces.length ? pieces : [''];
}

/** Wrap to a column count, preserving existing newlines. */
export function wrap(text, cols) {
  const limit = Math.max(1, Math.floor(Number(cols) || 1));
  const out = [];
  for (const para of wrapSafeText(text).split('\n')) {
    if (!para.trim()) {
      out.push('');
      continue;
    }
    let line = '';
    for (const word of para.trim().split(/\s+/)) {
      if (!line) {
        if (visible(word) <= limit || !breakableToken(word)) {
          line = word;
        } else {
          const parts = splitWordToWidth(word, limit);
          out.push(...parts.slice(0, -1));
          line = parts.at(-1) || '';
        }
        continue;
      }
      if (visible(line) + 1 + visible(word) <= limit) {
        line += ' ' + word;
        continue;
      }
      out.push(line);
      if (visible(word) <= limit || !breakableToken(word)) {
        line = word;
      } else {
        const parts = splitWordToWidth(word, limit);
        out.push(...parts.slice(0, -1));
        line = parts.at(-1) || '';
      }
    }
    if (line) out.push(line);
  }
  return out;
}

/* ---------- assistant answers ---------- */

/** Split one prose line into {text, style} pieces, dropping ** and ` markers. */
export function inlineSegments(line) {
  const segs = [];
  const re = /(\*\*[^*]+\*\*|`[^`\n]+`)/g;
  let last = 0;
  let m;
  while ((m = re.exec(line))) {
    if (m.index > last) segs.push({ text: line.slice(last, m.index), style: null });
    const tok = m[1];
    segs.push(
      tok.startsWith('**')
        ? { text: tok.slice(2, -2), style: C.bold }
        : { text: tok.slice(1, -1), style: C.sky }
    );
    last = m.index + tok.length;
  }
  if (last < line.length) segs.push({ text: line.slice(last), style: null });
  return segs;
}

const paint = (seg) => (seg.style ? seg.style(seg.text) : seg.text);

/** Wrap styled segments, breaking inside a segment (a bold phrase, say). */
function wrapSegments(segs, cols) {
  const lines = [];
  let line = [];
  let used = 0;
  const flush = () => {
    if (line.length) lines.push(line);
    line = [];
    used = 0;
  };
  for (const seg of segs) {
    for (const word of seg.text.split(/(\s+)/)) {
      if (!word) continue;
      if (/^\s+$/.test(word)) {
        if (used && used < cols) {
          line.push({ text: ' ', style: seg.style });
          used++;
        }
        continue;
      }
      if (used && used + word.length > cols) flush();
      line.push({ text: word, style: seg.style });
      used += word.length;
    }
  }
  flush();
  return lines.length ? lines : [[]];
}

/**
 * An assistant answer, rendered for a phone screen instead of dumped.
 *
 * Models answer in Markdown whether or not anyone asked: **bold**, `code`,
 * bullets, headings, fenced blocks. wrap() flattened all of it into a wall of
 * plain text, which made a good answer read like a log line. This styles the
 * inline bits, keeps fenced code exactly as written (no wrapping — indentation
 * carries meaning), and keeps every styled line closed with a reset so colour
 * never bleeds into the next line. No parser, no dependencies.
 */
export function renderMarkdown(text, cols = width()) {
  const src = String(text ?? '');
  if (!src.trim()) return '';
  const out = [];
  const fence = [];
  let inFence = false;

  const flushFence = () => {
    if (!fence.length) return;
    if (out.length && out[out.length - 1] !== '') out.push('');
    for (const l of fence) out.push('  ' + C.grey(l.replace(/\t/g, '  ')));
    out.push('');
    fence.length = 0;
  };

  for (const raw of src.split('\n')) {
    const line = raw.replace(/\s+$/, '');
    if (/^\s*```/.test(line)) {
      if (inFence) {
        flushFence();
        inFence = false;
      } else inFence = true;
      continue;
    }
    if (inFence) {
      fence.push(raw);
      continue;
    }
    if (!line.trim()) {
      if (out.length && out[out.length - 1] !== '') out.push('');
      continue;
    }
    if (/^\s*(?:-{3,}|\*{3,}|_{3,})\s*$/.test(line)) {
      out.push(C.grey('─'.repeat(Math.max(8, Math.min(cols, 32)))));
      continue;
    }
    const heading = line.match(/^\s*#{1,6}\s+(.*)$/);
    if (heading) {
      if (out.length && out[out.length - 1] !== '') out.push('');
      for (const ln of wrapSegments(inlineSegments(heading[1]), cols)) {
        out.push(ln.map((s) => C.bold(C.amber(s.text))).join(''));
      }
      continue;
    }
    const bullet = line.match(/^(\s*)([-*+]|\d+[.)])\s+(.*)$/);
    if (bullet) {
      const indent = Math.min(6, bullet[1].length);
      const marker = /^\d/.test(bullet[2]) ? bullet[2] : '•';
      const body = wrapSegments(inlineSegments(bullet[3]), Math.max(10, cols - indent - 2));
      body.forEach((ln, i) => out.push(' '.repeat(indent) + (i === 0 ? marker + ' ' : '  ') + ln.map(paint).join('')));
      continue;
    }
    const quote = line.match(/^\s*>\s?(.*)$/);
    if (quote) {
      for (const ln of wrapSegments(inlineSegments(quote[1]), Math.max(10, cols - 2))) {
        out.push(C.grey('│ ') + ln.map(paint).join(''));
      }
      continue;
    }
    out.push(...wrapSegments(inlineSegments(line), cols).map((ln) => ln.map(paint).join('')));
  }
  if (inFence) flushFence();
  // One blank line at most, and none at the edges (trim() would eat the
  // indentation of a first-line code fence, so only newlines go).
  return out.join('\n').replace(/\n{3,}/g, '\n\n').replace(/^\n+|\n+$/g, '');
}

/* ---------- boxes ---------- */

const B = { tl: '╭', tr: '╮', bl: '╰', br: '╯', h: '─', v: '│' };

/**
 * A rounded box. `title` sits in the top border; `lines` may contain ANSI.
 * colour is applied to the border only, so content keeps its own styling.
 */
export function box(lines, { title = '', colour = C.grey, w = width() } = {}) {
  const inner = w - 4;
  const head = title
    ? `${B.tl}${B.h} ${title} ${B.h.repeat(Math.max(0, inner - visible(title) - 1))}${B.tr}`
    : `${B.tl}${B.h.repeat(w - 2)}${B.tr}`;

  // Clip anything longer than the box rather than letting it push the right
  // border out of alignment. Callers should wrap() first; this is the backstop.
  const body = lines.map((l) => `${colour(B.v)} ${pad(clip(l, inner), inner)} ${colour(B.v)}`);
  const foot = `${B.bl}${B.h.repeat(w - 2)}${B.br}`;
  return [colour(head), ...body, colour(foot)].join('\n');
}

/** The startup banner. */
export function banner({ cwd, model, source, free, autoApprove = false }) {
  const w = width();
  const tag = free ? C.green(' free') : '';
  // Compact: title and model share a line, place and route share the next.
  // The old 7-line box plus three hint lines pushed the prompt off a phone
  // screen before any work started.
  const lines = [
    `${C.amber('✻')} ${C.bold('termux-code')}  ${model}${tag}`,
    `${C.dim(cwd)}${source ? C.dim(' · ' + source) : ''}`,
  ];
  if (autoApprove) lines.push(C.amber('auto-approve on') + C.dim(' · only mode, all tools available'));
  return box(lines, { colour: C.grey, w });
}

/**
 * Grouped slash-command help that fits the screen it is on.
 * Narrow: command on its own line, description wrapped under it.
 * Wide: two columns. Nothing is clipped, unlike the old boxed list
 * where a 44-column phone cut every description mid-sentence.
 */
export function helpLines(groups, cols = width()) {
  const out = [];
  for (const group of groups || []) {
    if (!group?.items?.length) continue;
    if (out.length) out.push('');
    out.push(C.bold(C.amber(group.title)));
    for (const [cmd, desc] of group.items) {
      if (cols >= 64) {
        const head = '  ' + cmd.padEnd(24);
        const body = wrap(desc, Math.max(20, cols - 26));
        out.push(C.amber(head) + C.dim(body[0] || ''));
        for (const extra of body.slice(1)) out.push(' '.repeat(26) + C.dim(extra));
      } else {
        out.push('  ' + C.amber(cmd));
        for (const line of wrap(desc, Math.max(16, cols - 4))) out.push('    ' + C.dim(line));
      }
    }
  }
  return out;
}

/* ---------- the tool-call tree ---------- */

/** ⏺ a tool about to run, with its most identifying argument. */
export function toolHeader(name, arg) {
  const line = `${C.amber('⏺')} ${C.bold(name)}${arg ? C.dim('(' + arg + ')') : ''}`;
  return clip(line, width());
}

/**
 * ⎿ the result underneath it. Long output is collapsed to a line count the
 * way Claude Code does — the full text still goes to the model, this is only
 * what the human sees, and a 400-line file dump would bury the conversation.
 */
export function toolResult(text, { ok = true, max = ok ? 4 : 8 } = {}) {
  const cols = width() - 6;
  const all = String(text).split('\n').filter((l) => l.length);
  const tint = ok ? C.dim : C.red;

  // Truncated, never wrapped. Tool output is mostly code and directory
  // listings, where leading whitespace carries meaning — reflowing it turns
  // an indented block into misleading flat text, and splitting one source
  // line across two rows breaks the line numbers read_file just added.
  const rows = all.slice(0, max).map((l) => {
    const flat = l.replace(/\t/g, '  ');
    return flat.length > cols ? flat.slice(0, cols - 1) + '…' : flat;
  });

  const out = rows.map((l, i) => `  ${C.grey(i === 0 ? '⎿' : ' ')}  ${tint(l)}`);
  if (all.length > rows.length) {
    out.push(`  ${C.grey(' ')}  ${C.dim(`… +${all.length - rows.length} more lines`)}`);
  }
  return out.join('\n');
}

/* ---------- wait line ---------- */

/**
 * A wait indicator that reports elapsed seconds, so a slow free-tier
 * model doesn't look like a hang. Append-only: one line after a short
 * beat, then a sparse heartbeat. The old spinner repainted its line
 * every 90ms, and every repaint yanked a reader who had scrolled up
 * back to the bottom of the screen (J, 2026-12-17). Writes to stderr,
 * so piping stdout stays clean.
 */
export function spinner(label = 'Thinking') {
  if (!process.stderr.isTTY) return { stop() {}, setLabel() {} };
  let current = label;
  const started = Date.now();
  const tick = () => {
    const secs = Math.floor((Date.now() - started) / 1000);
    // No escape handler exists while a completion is in flight — ctrl-c is
    // what actually stops it — so the hint says that, not a key that does
    // nothing.
    const hint = width() >= 56 ? '  ' + C.dim('ctrl-c to stop') : '';
    process.stderr.write(`  [wait] ${C.dim(clip(current, Math.max(16, width() - 12)))} ${C.grey(secs + 's')}${hint}\n`);
  };
  const first = setTimeout(tick, 1_500);
  first.unref?.();
  const id = setInterval(tick, 15_000);
  id.unref?.();
  return {
    // The label follows the work; the next heartbeat line carries it.
    setLabel(next) {
      if (typeof next === 'string' && next) current = next;
    },
    stop() {
      clearTimeout(first);
      clearInterval(id);
    },
  };
}

/* ---------- interactive list picker ---------- */

/**
 * A scrolling, filterable picker. Arrow keys or j/k move, typing filters,
 * enter selects, escape cancels. Falls back to a plain numbered prompt when
 * stdin isn't a TTY (piped input, some Termux setups).
 *
 * @param {Array<{label:string, meta?:string, badge?:string, disabled?:boolean}>} items
 */
export function pick(items, { title = 'Select', current = -1, ask } = {}) {
  if (!process.stdin.isTTY) return pickFallback(items, { title, current, ask });

  return new Promise((resolve) => {
    const w = width();
    const rows = Math.max(5, Math.min(10, (process.stdout.rows || 24) - 10));
    let filter = '';
    let cursor = current >= 0 ? current : 0;
    let top = 0;
    let painted = 0;

    const matching = () => {
      const n = filter.toLowerCase();
      return items
        .map((it, i) => ({ ...it, i }))
        .filter((it) => !n || (it.label + ' ' + (it.meta || '')).toLowerCase().includes(n));
    };

    function paint() {
      if (painted) process.stdout.write(`\x1b[${painted}A\x1b[0J`);
      const list = matching();
      if (cursor >= list.length) cursor = Math.max(0, list.length - 1);
      if (cursor < top) top = cursor;
      if (cursor >= top + rows) top = cursor - rows + 1;

      const out = [];
      out.push(C.grey(`╭${'─'} ${title} ${'─'.repeat(Math.max(0, w - visible(title) - 5))}╮`));

      const slice = list.slice(top, top + rows);
      if (!slice.length) out.push(`${C.grey('│')} ${pad(C.dim('no match'), w - 4)} ${C.grey('│')}`);

      slice.forEach((it, n) => {
        const idx = top + n;
        const on = idx === cursor;
        const mark = on ? C.amber('❯') : ' ';
        const dot = it.i === current ? C.amber('●') : C.grey('○');
        let label = it.disabled ? C.dim(it.label) : on ? C.bold(it.label) : it.label;
        if (it.badge) label += ' ' + C.green(it.badge);
        out.push(`${C.grey('│')} ${pad(`${mark} ${dot} ${label}`, w - 4)} ${C.grey('│')}`);
        if (it.meta) out.push(`${C.grey('│')} ${pad('    ' + C.dim(it.meta), w - 4)} ${C.grey('│')}`);
      });

      const pos = list.length ? `${cursor + 1}/${list.length}` : '0/0';
      out.push(C.grey(`╰${'─'.repeat(w - 2)}╯`));
      out.push(
        `${C.dim('filter')} ${filter || C.dim('(type to search)')}   ${C.dim(pos)}`
      );
      out.push(C.dim('↑↓ move · enter select · esc cancel'));

      const text = out.join('\n');
      process.stdout.write(text + '\n');
      painted = text.split('\n').length;
    }

    const onKey = (chunk) => {
      const s = chunk.toString();
      const list = matching();

      if (s === '\u0003' || s === '\u001b') return done(null); // ctrl-c / esc
      if (s === '\r' || s === '\n') return done(list[cursor] ? list[cursor].i : null);
      if (s === '\u001b[A' || s === 'k') cursor = Math.max(0, cursor - 1);
      else if (s === '\u001b[B' || s === 'j') cursor = Math.min(list.length - 1, cursor + 1);
      else if (s === '\u007f') filter = filter.slice(0, -1);
      else if (s >= ' ' && s.length === 1) {
        filter += s;
        cursor = 0;
        top = 0;
      }
      paint();
    };

    function done(value) {
      process.stdin.setRawMode(false);
      process.stdin.pause();
      process.stdin.removeListener('data', onKey);
      if (painted) process.stdout.write(`\x1b[${painted}A\x1b[0J`);
      resolve(value);
    }

    process.stdin.setRawMode(true);
    process.stdin.resume();
    process.stdin.on('data', onKey);
    paint();
  });
}

/** Numbered prompt for non-TTY stdin. `ask` comes from the caller's readline. */
async function pickFallback(items, { title, current, ask }) {
  if (!ask) return null;
  console.log('\n' + C.bold(title));
  items.slice(0, 60).forEach((it, i) => {
    const dot = i === current ? C.amber('●') : ' ';
    console.log(`${dot} ${String(i + 1).padStart(2)}  ${it.label}${it.badge ? C.green(' ' + it.badge) : ''}`);
    if (it.meta) console.log(`       ${C.dim(it.meta)}`);
  });
  const answer = ((await ask('\nnumber, or enter to keep current: ')) ?? '').trim();
  if (!answer) return null;
  const n = Number(answer) - 1;
  return Number.isInteger(n) && items[n] ? n : null;
}
