/**
 * Terminal UI primitives, in the style Claude Code popularised: a rounded
 * banner box, a bordered input line, tool calls rendered as a ⏺ / ⎿ tree, and
 * a braille spinner with elapsed time.
 *
 * Zero dependencies — no ink, no blessed, no chalk. Those pull a React
 * reconciler or native deps onto a phone for what is ultimately a handful of
 * escape codes. Everything here is raw ANSI and box-drawing characters.
 *
 * Width follows the real terminal, floored at 24 and capped at 240 so a
 * very wide terminal still keeps boxes readable. Never draw wider than the
 * screen that is actually there.
 */

import process from 'node:process';

export const width = () => {
  // Termux split-screen and a rotated phone can be narrower than the old
  // 44-column floor. Stay usable at 24+, and never draw wider than the
  // terminal that is actually there.
  const cols = Number(process.stdout.columns) || 50;
  return Math.max(24, Math.min(240, cols));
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

const colorOn = () => process.env.FORCE_COLOR ? true : (!process.env.NO_COLOR && Boolean(process.stdout?.isTTY || process.stderr?.isTTY));
const code = (n) => (s) => colorOn() ? `\x1b[${n}m${s}\x1b[0m` : String(s);

export const C = {
  dim: code(2),
  bold: code(1),
  italic: code(3),
  amber: (s) => colorOn() ? `\x1b[38;5;179m${s}\x1b[0m` : String(s),
  sky: (s) => colorOn() ? `\x1b[38;5;110m${s}\x1b[0m` : String(s),
  green: (s) => colorOn() ? `\x1b[38;5;108m${s}\x1b[0m` : String(s),
  red: (s) => colorOn() ? `\x1b[38;5;174m${s}\x1b[0m` : String(s),
  grey: (s) => colorOn() ? `\x1b[38;5;245m${s}\x1b[0m` : String(s),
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
  // Park kept SGR escapes on a private sentinel while control bytes are
  // removed: the control range includes ESC (0x1b), and stripping it after
  // the SGR filter left literal "[2m" / "[0m" text in wrapped boxes.
  const SGR = '\uE000';
  return String(text ?? '')
    .replace(/\x1b\][^\x07]*(?:\x07|\x1b\\)/g, '')
    .replace(/\x1b\[[0-9;?]*[A-Za-z]/g, (seq) => (/^\x1b\[[0-9;]*m$/.test(seq) ? SGR + seq.slice(1) : ''))
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, ' ')
    .replaceAll(SGR, '\x1b');
}

/** Only URL/path-like tokens are broken; plain words and <arg> tokens stay whole. */
const breakableToken = (word) => /[\/?&=]/.test(word) &&
  !/^<[^>]*>$/.test(word) && !/^\[[^\]]*\]$/.test(word);

function splitWordToWidth(word, cols) {
  const units = [];
  const re = /(\x1b\[[0-9;]*m)|([\s\S])/g;
  let m;
  while ((m = re.exec(word))) {
    if (m[1]) units.push({ text: m[1], vis: false });
    else units.push({ text: m[2], vis: true, ch: m[2] });
  }
  const join = (from, to) => units.slice(from, to).map((u) => u.text).join('');
  const pieces = [];
  let i = 0;
  while (i < units.length) {
    let j = i;
    let width = 0;
    while (j < units.length) {
      const u = units[j];
      if (u.vis && width >= cols) break;
      if (u.vis) width++;
      j++;
    }
    if (j >= units.length) {
      pieces.push(join(i, j));
      break;
    }
    // Prefer a path/query delimiter boundary so a long path does not lose
    // its shape mid-segment; fall back to a hard split when none fits.
    let cut = j;
    for (let k = j - 1; k > i; k--) {
      const u = units[k];
      if (u.vis && /[\/?&=]/.test(u.ch)) { cut = k + 1; break; }
    }
    if (cut <= i) cut = j;
    pieces.push(join(i, cut));
    i = cut;
  }
  return pieces.length ? pieces : [''];
}

/** Split on visible whitespace without cutting SGR colour codes or turning a
 *  code between words into a zero-width word. */
function ansiWords(para) {
  const words = [];
  let cur = '';
  const re = /(\x1b\[[0-9;]*m)|(\s+)|([\s\S])/g;
  let m;
  while ((m = re.exec(para))) {
    if (m[1]) cur += m[1];
    else if (m[2]) {
      if (cur && visible(cur) > 0) {
        words.push(cur);
        cur = '';
      }
    } else cur += m[3];
  }
  if (cur && visible(cur) > 0) words.push(cur);
  return words;
}

/** Close any open SGR style at line end and reopen it on the next line. */
function balanceAnsiLines(lines) {
  let carried = '';
  return lines.map((raw) => {
    let line = (carried || '') + raw;
    let active = carried;
    const re = /\x1b\[[0-9;]*m/g;
    let m;
    while ((m = re.exec(line))) {
      active = m[0] === '\x1b[0m' ? '' : active + m[0];
    }
    carried = active;
    return active ? line + '\x1b[0m' : line;
  });
}

/** Wrap to a column count, preserving existing newlines and SGR colour. */
export function wrap(text, cols) {
  const limit = Math.max(1, Math.floor(Number(cols) || 1));
  const out = [];
  for (const para of wrapSafeText(text).split('\n')) {
    if (!para.trim()) {
      out.push('');
      continue;
    }
    const paraOut = [];
    let line = '';
    for (const word of ansiWords(para)) {
      if (!line) {
        if (visible(word) <= limit || !breakableToken(word)) {
          line = word;
        } else {
          const parts = splitWordToWidth(word, limit);
          paraOut.push(...parts.slice(0, -1));
          line = parts.at(-1) || '';
        }
        continue;
      }
      if (visible(line) + 1 + visible(word) <= limit) {
        line += ' ' + word;
        continue;
      }
      paraOut.push(line);
      if (visible(word) <= limit || !breakableToken(word)) {
        line = word;
      } else {
        const parts = splitWordToWidth(word, limit);
        paraOut.push(...parts.slice(0, -1));
        line = parts.at(-1) || '';
      }
    }
    if (line) paraOut.push(line);
    out.push(...balanceAnsiLines(paraOut));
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
    for (const l of fence) {
      for (const row of wrapCodeLine(l.replace(/\t/g, '  '), cols)) out.push('  ' + C.grey(row));
    }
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

/** Wrap one fenced code line to the phone width. Continuation rows keep a
 * clear 4-space indent so wrapped code reads as a continuation, not new code. */
function wrapCodeLine(text, cols) {
  const maxCols = Math.max(8, Math.floor(Number(cols) || 40));
  const firstRoom = Math.max(1, maxCols - 2);
  const contPrefix = '    ';
  const contRoom = Math.max(1, maxCols - 2 - contPrefix.length);
  const take = (value, room) => {
    const chars = Array.from(value);
    let width = 0;
    let end = 0;
    for (; end < chars.length; end++) {
      const w = Math.max(1, visible(chars[end]));
      if (end > 0 && width + w > room) break;
      width += w;
    }
    return [chars.slice(0, end).join(''), chars.slice(end).join('')];
  };
  const rows = [];
  let [first, rest] = take(String(text ?? ''), firstRoom);
  rows.push(first);
  while (rest.length) {
    const [chunk, next] = take(rest, contRoom);
    rows.push(contPrefix + chunk);
    rest = next;
  }
  return rows;
}

/* ---------- boxes ---------- */

const B = { tl: '╭', tr: '╮', bl: '╰', br: '╯', h: '─', v: '│' };

/**
 * A rounded box. `title` sits in the top border; `lines` may contain ANSI.
 * colour is applied to the border only, so content keeps its own styling.
 */
export function box(lines, { title = '', colour = C.grey, w = width() } = {}) {
  const boxW = Math.max(24, Math.floor(Number(w) || width()));
  const inner = boxW - 4;
  const safeTitle = clip(String(title ?? ''), Math.max(1, inner - 2));
  const head = title
    ? `${B.tl}${B.h} ${safeTitle} ${B.h.repeat(Math.max(0, inner - visible(safeTitle) - 1))}${B.tr}`
    : `${B.tl}${B.h.repeat(boxW - 2)}${B.tr}`;

  // Wrap every row inside the border so long text (doctor hints, paths,
  // model names) stays readable instead of being cut with an ellipsis.
  const body = [];
  for (const raw of lines) {
    for (const part of String(raw ?? '').split('\n')) {
      const lead = /^\s*/.exec(part)[0];
      const bodyText = part.slice(lead.length);
      const rows = visible(part) <= inner
        ? [part]
        : (bodyText
            ? wrap(bodyText, Math.max(4, inner - visible(lead)))
            : ['']).map((row, i) => (i === 0 ? lead : ' '.repeat(visible(lead))) + row);
      for (const row of rows) {
        const pieces = visible(row) <= inner ? [row] : splitWordToWidth(row, inner);
        for (const piece of pieces) body.push(`${colour(B.v)} ${pad(clip(piece, inner), inner)} ${colour(B.v)}`);
      }
    }
  }
  const foot = `${B.bl}${B.h.repeat(boxW - 2)}${B.br}`;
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
  if (autoApprove) lines.push(C.amber('auto-approve on') + C.dim(' · only mode, all tools'));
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
  const colLimit = Math.max(24, Math.floor(Number(cols) || width()));
  for (const group of groups || []) {
    if (!group?.items?.length) continue;
    if (out.length) out.push('');
    out.push(C.bold(C.amber(group.title)));
    const maxCmd = Math.max(0, ...group.items.map(([cmd]) => visible(String(cmd))));
    // Wide: aligned two columns with a guaranteed gap (at least two spaces).
    // Narrow: command on its own line, wrapped on token boundaries.
    const cmdCol = Math.min(Math.max(26, maxCmd + 3), Math.max(26, colLimit - 18));
    for (const [cmd, desc] of group.items) {
      const cmdText = String(cmd);
      if (colLimit >= 64 && 2 + visible(cmdText) + 2 + 16 <= colLimit) {
        const gap = ' '.repeat(Math.max(2, cmdCol - 2 - visible(cmdText)));
        const descCols = Math.max(16, colLimit - cmdCol);
        const body = wrap(desc, descCols);
        out.push('  ' + C.amber(cmdText) + gap + C.dim(body[0] || ''));
        for (const extra of body.slice(1)) out.push(' '.repeat(cmdCol) + C.dim(extra));
      } else if (colLimit >= 64) {
        // Very long command: keep it whole on its own line(s), then describe.
        for (const part of wrap(cmdText, Math.max(16, colLimit - 2))) out.push('  ' + C.amber(part));
        for (const line of wrap(desc, Math.max(16, colLimit - 4))) out.push('    ' + C.dim(line));
      } else {
        for (const part of wrap(cmdText, Math.max(12, colLimit - 2))) out.push('  ' + C.amber(part));
        for (const line of wrap(desc, Math.max(12, colLimit - 4))) out.push('    ' + C.dim(line));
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

  // Successes keep line numbers/code lines clipped to one row. Failures are
  // wrapped so the actual cause stays readable on a phone instead of ending
  // in an ellipsis before the reason.
  const source = ok ? all.slice(0, max) : all;
  const rows = [];
  for (const l of source) {
    const flat = l.replace(/\t/g, '  ');
    if (ok) {
      rows.push(flat.length > cols ? flat.slice(0, cols - 1) + '…' : flat);
    } else {
      rows.push(...(visible(flat) <= cols ? [flat] : wrap(flat, cols)));
    }
    if (rows.length >= max) break;
  }
  const limited = rows.slice(0, max);
  const out = limited.map((l, i) => `  ${C.grey(i === 0 ? '⎿' : ' ')}  ${tint(l)}`);
  const remaining = ok ? all.length - source.length : 0;
  if (remaining > 0) {
    out.push(`  ${C.grey(' ')}  ${C.dim(`… +${remaining} more lines`)}`);
  } else if (!ok && all.length > max) {
    out.push(`  ${C.grey(' ')}  ${C.dim(`… +${all.length - max} more lines`)}`);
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
      const safeTitle = clip(String(title ?? ''), Math.max(1, w - 6));
      out.push(C.grey(`╭─ ${safeTitle} ${'─'.repeat(Math.max(0, w - visible(safeTitle) - 5))}╮`));

      const slice = list.slice(top, top + rows);
      if (!slice.length) out.push(`${C.grey('│')} ${pad(C.dim('no match'), w - 4)} ${C.grey('│')}`);

      slice.forEach((it, n) => {
        const idx = top + n;
        const on = idx === cursor;
        const mark = on ? C.amber('❯') : ' ';
        const dot = it.i === current ? C.amber('●') : C.grey('○');
        let label = it.disabled ? C.dim(it.label) : on ? C.bold(it.label) : it.label;
        if (it.badge) label += ' ' + C.green(it.badge);
        const rowText = clip(`${mark} ${dot} ${label}`, Math.max(1, w - 4));
        out.push(`${C.grey('│')} ${pad(rowText, w - 4)} ${C.grey('│')}`);
        if (it.meta) {
          const metaText = clip('    ' + C.dim(it.meta), Math.max(1, w - 4));
          out.push(`${C.grey('│')} ${pad(metaText, w - 4)} ${C.grey('│')}`);
        }
      });

      const pos = list.length ? `${cursor + 1}/${list.length}` : '0/0';
      out.push(C.grey(`╰${'─'.repeat(w - 2)}╯`));
      out.push(clip(
        `${C.dim('filter')} ${filter || C.dim('(type to search)')}   ${C.dim(pos)}`, w
      ));
      out.push(clip(C.dim('↑↓ move · enter select · esc cancel'), w));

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
  const cols = Math.max(24, width());
  console.log('\n' + [...wrap(String(title), cols)].map(C.bold).join('\n'));
  items.slice(0, 60).forEach((it, i) => {
    const dot = i === current ? C.amber('●') : ' ';
    const rowText = `${dot} ${String(i + 1).padStart(2)}  ${it.label}${it.badge ? C.green(' ' + it.badge) : ''}`;
    for (const line of wrap(rowText, cols)) console.log(line);
    if (it.meta) for (const line of wrap(`       ${C.dim(it.meta)}`, cols)) console.log(line);
  });
  const answer = ((await ask('\nnumber, or enter to keep current: ')) ?? '').trim();
  if (!answer) return null;
  const n = Number(answer) - 1;
  return Number.isInteger(n) && items[n] ? n : null;
}
