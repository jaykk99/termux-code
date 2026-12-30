/**
 * A small raw-mode line editor for the interactive prompt.
 *
 * readline is fine for one line, but it submits pasted text line by line, has
 * no multi-line box, and redraws nothing on resize. This editor owns only the
 * prompt while it is active: every other caller still uses the same
 * question()/history/close shape, so permission prompts and the rest of the
 * CLI do not need a second input system.
 *
 * While a task runs the editor stays active in queue mode (startQueueCapture):
 * typed messages submit to a callback instead of a question, so they can be
 * queued for after the task without interrupting it. An output gate keeps
 * the queue prompt pinned below whatever the task prints: ordinary output
 * goes above the prompt, and a narration status redraw (\r + clear-line, no
 * newline) becomes the status row of the prompt footer instead of fighting
 * it for the same line. A permission question suspends queue mode and
 * restores it, draft included, when answered.
 */

import process from 'node:process';
import { StringDecoder } from 'node:string_decoder';
import { completeFileMention } from './prompt-input.mjs';
import { visible, wrap } from './tui.mjs';

const ESC = '\x1b';
const PASTE_START = '\x1b[200~';
const PASTE_END = '\x1b[201~';
const PLAIN_CONTROL = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/;
const segmenter = typeof Intl !== 'undefined' && typeof Intl.Segmenter === 'function'
  ? new Intl.Segmenter(undefined, { granularity: 'grapheme' })
  : null;

/** Index of the whole character (grapheme/codepoint) before `cursor`. */
export function previousCharIndex(text, cursor) {
  const end = Math.max(0, Math.min(String(text).length, Number(cursor) || 0));
  if (end <= 0) return 0;
  const s = String(text);
  if (segmenter) {
    const windowStart = Math.max(0, end - 64);
    let last = null;
    for (const seg of segmenter.segment(s.slice(windowStart, end))) last = seg;
    if (last && last.index + last.segment.length === end - windowStart) {
      return windowStart + last.index;
    }
  }
  let i = end - 1;
  const low = s.charCodeAt(i);
  if (low >= 0xdc00 && low <= 0xdfff && i > 0) {
    const high = s.charCodeAt(i - 1);
    if (high >= 0xd800 && high <= 0xdbff) i -= 1;
  }
  // Combining marks attach to the base character before them.
  while (i > 0 && /\p{M}/u.test(s[i])) i -= 1;
  return i;
}

/** Index after the whole character at `cursor`. */
export function nextCharIndex(text, cursor) {
  const s = String(text);
  const start = Math.max(0, Math.min(s.length, Number(cursor) || 0));
  if (start >= s.length) return s.length;
  if (segmenter) {
    const windowEnd = Math.min(s.length, start + 64);
    for (const seg of segmenter.segment(s.slice(start, windowEnd))) {
      if (seg.index === 0) return start + seg.segment.length;
    }
  }
  const cp = s.codePointAt(start);
  return start + (cp !== undefined && cp > 0xffff ? 2 : 1);
}

export class LineEditor {
  constructor({
    input = process.stdin,
    output = process.stdout,
    root = process.cwd(),
    maxLines = 8,
    history = [],
    gateStreams = [],
  } = {}) {
    this.input = input;
    this.output = output;
    this.root = root;
    this.maxLines = maxLines;
    this.history = history;
    this.closed = false;
    this.active = false;
    this.text = '';
    this.cursor = 0;
    this.prompt = '';
    this.painted = 0;
    this.paintedCursorRow = 0;
    this.historyIndex = -1;
    this.draft = '';
    this.pasting = false;
    this.pasteBuffer = '';
    this.pendingEscape = '';
    this.decoder = new StringDecoder('utf8');
    this.resolve = null;
    // 'idle' | 'question' | 'queue' (capturing messages during a task).
    this.mode = 'idle';
    this.queueCallbacks = null;
    this.suspendedQueue = null;
    this.savedDraft = '';
    this.statusLines = [];
    this.partialCol = null;
    this.gateStreams = gateStreams;
    this.gateRestores = [];
    this.streamStates = [];
    this.streamPreview = '';
    this.ownWrite = false;
    this.onData = (chunk) => this.handle(chunk);
    this.onResize = () => {
      if (this.active) this.render();
    };
    input.on('data', this.onData);
    output.on?.('resize', this.onResize);
  }

  question(prompt, callback, { restoreDraft = false } = {}) {
    if (this.closed) {
      callback(null);
      return;
    }
    if (this.mode === 'queue') {
      // A permission prompt inside the running task: park the queue draft
      // and callbacks, ask the question, then put queue mode back.
      this.suspendedQueue = {
        text: this.text, cursor: this.cursor, prompt: this.prompt,
        callbacks: this.queueCallbacks,
      };
      this.queueCallbacks = null;
      this.clearPainted();
      this.partialCol = null;
      this.statusLines = [];
    }
    this.mode = 'question';
    this.prompt = String(prompt ?? '');
    this.text = restoreDraft ? this.savedDraft : '';
    if (restoreDraft) this.savedDraft = '';
    this.cursor = this.text.length;
    this.painted = 0;
    this.paintedCursorRow = 0;
    this.historyIndex = -1;
    this.draft = '';
    this.pasting = false;
    this.pasteBuffer = '';
    this.decoder = new StringDecoder('utf8');
    this.active = true;
    this.setInputMode(true);
    this.input.resume();
    this.resolve = callback;
    this.render();
  }

  get queueCapturing() {
    return this.mode === 'queue';
  }

  /**
   * Capture messages while a task runs. Each Enter hands the typed text to
   * onSubmit and reopens an empty queue prompt; Ctrl-C calls onInterrupt
   * (the draft survives). stopQueueCapture parks any half-typed draft so
   * the next idle prompt — or the next task's queue prompt — restores it.
   */
  startQueueCapture({ onSubmit, onInterrupt, prompt = '❯ ' } = {}) {
    if (this.closed || this.mode === 'queue') return false;
    this.mode = 'queue';
    this.queueCallbacks = { onSubmit, onInterrupt };
    this.prompt = String(prompt ?? '');
    this.text = this.savedDraft;
    this.savedDraft = '';
    this.cursor = this.text.length;
    this.painted = 0;
    this.paintedCursorRow = 0;
    this.historyIndex = -1;
    this.draft = '';
    this.pasting = false;
    this.pasteBuffer = '';
    this.statusLines = [];
    this.partialCol = null;
    this.active = true;
    this.installGate();
    this.setInputMode(true);
    this.input.resume();
    this.render();
    return true;
  }

  stopQueueCapture() {
    if (this.mode !== 'queue') return false;
    this.savedDraft = this.text;
    this.clearPainted();
    this.mode = 'idle';
    this.active = false;
    this.queueCallbacks = null;
    this.statusLines = [];
    this.partialCol = null;
    this.streamPreview = '';
    this.restoreGate();
    this.text = '';
    this.cursor = 0;
    this.setInputMode(false);
    return true;
  }

  /** Update the queue prompt label (e.g. with the queued count). */
  setQueuePrompt(prompt) {
    if (this.mode !== 'queue') return;
    this.prompt = String(prompt ?? '');
    this.render();
  }

  setInputMode(active) {
    this.pendingEscape = '';
    this.input.setRawMode?.(active);
    if (this.output.isTTY) this.writeOwn(active ? '\x1b[?2004h' : '\x1b[?2004l');
  }

  writeOwn(text) {
    this.ownWrite = true;
    try {
      this.output.write(text);
    } finally {
      this.ownWrite = false;
    }
  }

  /** Erase the painted prompt/footer; cursor ends at its top-left. */
  clearPainted() {
    if (!this.painted) return;
    let seq = '';
    if (this.paintedCursorRow > 0) seq += `\x1b[${this.paintedCursorRow}A`;
    seq += '\r\x1b[2K';
    for (let i = 1; i < this.painted; i++) seq += '\x1b[1B\x1b[2K';
    if (this.painted > 1) seq += `\x1b[${this.painted - 1}A`;
    seq += '\r';
    this.writeOwn(seq);
    this.painted = 0;
    this.paintedCursorRow = 0;
  }

  installGate() {
    if (this.gateRestores.length) return;
    this.streamStates = [];
    for (const stream of new Set(this.gateStreams)) {
      if (!stream || typeof stream.write !== 'function') continue;
      const original = stream.write.bind(stream);
      const state = { stream, original, tail: '' };
      this.streamStates.push(state);
      stream.write = (chunk, encoding, callback) =>
        this.gateWrite(state, chunk, encoding, callback);
      this.gateRestores.push(() => {
        if (state.tail) {
          original(state.tail.endsWith('\n') ? state.tail : state.tail + '\n');
          state.tail = '';
        }
        stream.write = original;
      });
    }
  }

  restoreGate() {
    for (const restore of this.gateRestores.splice(0)) restore();
    this.streamStates = [];
    this.streamPreview = '';
  }

  /** Flush any buffered partial output line as a real line before repainting. */
  flushStreamPreview({ newline = true } = {}) {
    let changed = false;
    for (const state of this.streamStates) {
      if (!state.tail) continue;
      const tail = state.tail;
      state.tail = '';
      changed = true;
      state.original(tail + (newline && !tail.endsWith('\n') ? '\n' : ''));
    }
    if (this.streamPreview) { this.streamPreview = ''; changed = true; }
    return changed;
  }

  /**
   * While queue capture is on, task output must not land on the queue
   * prompt. Clear the footer, write the output above it, repaint below.
   * A bare status redraw (\r, clear line, no newline — narration and the
   * spinner) is kept as the footer's status row instead of being written.
   */
  gateWrite(state, chunk, encoding, callback) {
    const original = state.original;
    if (this.ownWrite || this.mode !== 'queue' || chunk == null || chunk === '') {
      return original(chunk, encoding, callback);
    }
    const text = Buffer.isBuffer(chunk) ? chunk.toString('utf8') : String(chunk);
    // Status-block clear: one clear-line per row, walking up.
    if (/^(\r\x1b\[2K(\x1b\[1A)?)+$/.test(text)) {
      this.statusLines = [];
      this.render();
      const done = typeof encoding === 'function' ? encoding : callback;
      if (typeof done === 'function') done();
      return true;
    }
    // Narration writes every status row as "\r\x1b[2K<row>" and joins
    // them with "\n", so the real multi-row shape is
    // "\r\x1b[2Krow1\n\r\x1b[2Krow2" (some callers omit the inner \r).
    // Missing that shape sent wrapped status rows into the stream tail,
    // which left the last wrapped row as debris on the screen.
    const status = /^(?:\x1b\[\d+A)?((?:\r\x1b\[2K[^\r\n]*)(?:\n\r?\x1b\[2K[^\r\n]*)*)(?:\x1b\[\d+A)?$/.exec(text);
    if (status) {
      // One row, or the multi-row work-status block: rows joined by
      // newline + clear-line, no trailing newline. Pinned as footer
      // rows above the queue prompt, redrawn in place each tick.
      this.statusLines = status[1]
        .split(/\n\r?\x1b\[2K/)
        .map((row) => row.replace(/^\r\x1b\[2K/, ''))
        .filter((row) => row.length > 0);
      this.render();
      const done = typeof encoding === 'function' ? encoding : callback;
      if (typeof done === 'function') done();
      return true;
    }
    // Buffer incomplete streamed lines instead of writing a partial line,
    // forcing a newline and cursor-rewinding on every token. Rewinding one
    // row broke as soon as the tail wrapped or a status row moved, which
    // garled live replies at 100 cols. Complete lines print normally; the
    // unfinished tail is shown (wrapped) as a read-only preview row above
    // the prompt and is flushed when its newline arrives or capture stops.
    const combined = state.tail + text;
    const lastNl = combined.lastIndexOf('\n');
    let complete = '';
    if (lastNl >= 0) {
      complete = combined.slice(0, lastNl + 1);
      state.tail = combined.slice(lastNl + 1);
    } else {
      state.tail = combined;
    }
    if (complete) {
      this.streamPreview = '';
      this.clearPainted();
      this.painted = 0;
      this.paintedCursorRow = 0;
      const result = original(complete, typeof encoding === 'function' ? undefined : encoding,
        typeof encoding === 'function' ? encoding : callback);
      this.render();
      return result;
    }
    const preview = state.tail.split(/\r/).pop();
    this.streamPreview = preview;
    this.render();
    const done = typeof encoding === 'function' ? encoding : callback;
    if (typeof done === 'function') done();
    return true;
  }

  restoreQueueAfterQuestion() {
    const suspended = this.suspendedQueue;
    this.suspendedQueue = null;
    if (!suspended) return false;
    this.mode = 'queue';
    this.queueCallbacks = suspended.callbacks;
    this.prompt = suspended.prompt;
    this.text = suspended.text;
    this.cursor = suspended.cursor;
    this.painted = 0;
    this.paintedCursorRow = 0;
    this.statusLines = [];
    this.partialCol = null;
    this.active = true;
    this.setInputMode(true);
    this.input.resume();
    this.render();
    return true;
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    this.active = false;
    this.mode = 'idle';
    this.queueCallbacks = null;
    this.suspendedQueue = null;
    this.restoreGate();
    this.setInputMode(false);
    this.input.pause?.();
    this.input.removeListener('data', this.onData);
    this.output.removeListener?.('resize', this.onResize);
    if (this.resolve) {
      const resolve = this.resolve;
      this.resolve = null;
      resolve(null);
    }
  }

  lines() {
    return this.text.split('\n');
  }

  cursorLineCol() {
    const before = this.text.slice(0, this.cursor);
    const lines = before.split('\n');
    return { line: lines.length - 1, col: lines[lines.length - 1].length };
  }

  insert(value) {
    this.text = this.text.slice(0, this.cursor) + value + this.text.slice(this.cursor);
    this.cursor += value.length;
  }

  deleteRange(from, to) {
    this.text = this.text.slice(0, from) + this.text.slice(to);
    this.cursor = Math.min(this.cursor, from);
  }

  lineStart() {
    const i = this.text.lastIndexOf('\n', Math.max(0, this.cursor - 1));
    return i < 0 ? 0 : i + 1;
  }

  lineEnd() {
    const i = this.text.indexOf('\n', this.cursor);
    return i < 0 ? this.text.length : i;
  }

  moveToLastPaintedRow() {
    const down = this.painted - 1 - this.paintedCursorRow;
    if (down > 0) this.writeOwn(`\x1b[${down}B`);
  }

  submit() {
    const value = this.text;
    if (value.trim()) {
      this.history.unshift(value);
      if (this.history.length > 100) this.history.length = 100;
    }
    if (this.mode === 'queue') {
      // Hand the message to the queue and reopen an empty prompt. The
      // callback prints the queued line where the footer was; the gate
      // repaints the footer under it.
      this.clearPainted();
      this.partialCol = null;
      this.statusLines = [];
      this.text = '';
      this.cursor = 0;
      this.historyIndex = -1;
      this.draft = '';
      try { this.queueCallbacks?.onSubmit?.(value); } catch { /* queueing never breaks the editor */ }
      if (this.mode === 'queue') this.render();
      return;
    }
    this.moveToLastPaintedRow();
    this.painted = 0;
    this.paintedCursorRow = 0;
    this.writeOwn('\n');
    const resolve = this.resolve;
    this.resolve = null;
    if (!this.restoreQueueAfterQuestion()) {
      this.active = false;
      this.mode = 'idle';
      this.setInputMode(false);
    }
    if (resolve) resolve(value);
  }

  cancel() {
    if (this.mode === 'queue') {
      // Ctrl-C during a task interrupts the task, not the editor: the
      // draft and anything already queued survive, and capture stays on
      // until the task has actually unwound.
      this.clearPainted();
      this.partialCol = null;
      this.statusLines = [];
      try { this.queueCallbacks?.onInterrupt?.(); } catch { /* interrupt never breaks the editor */ }
      if (this.mode === 'queue') this.render();
      return;
    }
    this.moveToLastPaintedRow();
    this.writeOwn('^C\n');
    this.painted = 0;
    this.paintedCursorRow = 0;
    const resolve = this.resolve;
    this.resolve = null;
    if (!this.restoreQueueAfterQuestion()) {
      this.active = false;
      this.mode = 'idle';
      this.setInputMode(false);
    }
    if (resolve) resolve(null);
  }

  historyMove(delta) {
    if (!this.history.length) return;
    if (this.historyIndex === -1 && delta > 0) this.draft = this.text;
    const next = Math.max(-1, Math.min(this.history.length - 1, this.historyIndex + delta));
    this.historyIndex = next;
    this.text = next === -1 ? this.draft : this.history[next];
    this.cursor = this.text.length;
  }

  handlePasteStart(rest) {
    const end = rest.indexOf(PASTE_END);
    if (end < 0) {
      // Hold the partial paste until the end marker arrives; inserting it now
      // and again when the rest of the buffer lands would duplicate text.
      this.pasting = true;
      this.pasteBuffer = rest;
      return '';
    }
    const body = rest.slice(0, end);
    this.insert(body.replace(/\r\n?/g, '\n'));
    return rest.slice(end + PASTE_END.length);
  }

  handle(chunk) {
    if (!this.active) return;
    let s = typeof chunk === 'string' ? chunk : this.decoder.write(chunk);
    if (!s) return;
    s = this.pendingEscape + s;
    this.pendingEscape = '';
    if (this.pasting) {
      this.pasteBuffer += s;
      const end = this.pasteBuffer.indexOf(PASTE_END);
      // Keep partial chunks buffered and insert only after the end marker.
      // This also allows the marker itself to span two reads.
      if (end < 0) return;
      const body = this.pasteBuffer.slice(0, end);
      this.insert(body.replace(/\r\n?/g, '\n'));
      this.pasting = false;
      const rest = this.pasteBuffer.slice(end + PASTE_END.length);
      this.pasteBuffer = '';
      s = rest;
      this.render();
    }
    // A pasted chunk with newlines is context, not a series of submissions.
    // Bracket-paste-aware terminals already wrap it; this catches the rest.
    // Large plain chunks (phones deliver long pastes in one read) skip the
    // per-character loop so a 100k paste arrives whole and fast.
    const lineBreaks = (s.match(/\r\n?|\n/g) || []).length;
    // A terminal may coalesce typed text and its Enter key in one read.
    const typedReturn = lineBreaks === 1 && s.endsWith('\r');
    const plainBulk = !typedReturn && !s.includes(ESC) && !PLAIN_CONTROL.test(s) &&
      (s.length > 64 || (s.length > 1 && (lineBreaks >= 2 || (lineBreaks === 1 && (s.length > 32 || /[\r\n][^\r\n]/.test(s))))));
    if (plainBulk) {
      this.insert(s.replace(/\r\n?/g, '\n'));
      this.render();
      return;
    }
    while (s) {
      if (s.length < PASTE_START.length && PASTE_START.startsWith(s)) {
        this.pendingEscape = s;
        break;
      }
      if (s.startsWith(PASTE_START)) {
        s = this.handlePasteStart(s.slice(PASTE_START.length));
        this.render();
        continue;
      }
      // Shift+Enter forms seen from terminals: CSI-u and ESC CR.
      const shiftEnter = ['\x1b[13;2u', '\x1b[13;2~', '\x1b\r'].find((q) => s.startsWith(q));
      if (shiftEnter) {
        this.insert('\n');
        s = s.slice(shiftEnter.length);
        this.render();
        continue;
      }
      const seq = ['\x1b[A', '\x1b[B', '\x1b[C', '\x1b[D', '\x1b[H', '\x1b[F', '\x1bOH', '\x1bOF'].find((q) => s.startsWith(q));
      if (seq) {
        const { line, col } = this.cursorLineCol();
        if (seq === '\x1b[A') {
          if (line === 0) this.historyMove(1);
          else {
            const currentStart = this.lineStart();
            const prevEnd = currentStart - 1;
            const prevStart = this.text.lastIndexOf('\n', Math.max(0, prevEnd - 1)) + 1;
            this.cursor = Math.min(prevStart + col, prevEnd);
          }
        } else if (seq === '\x1b[B') {
          if (line === this.lines().length - 1) this.historyMove(-1);
          else {
            const nextStart = this.lineEnd() + 1;
            const nextEnd = this.text.indexOf('\n', nextStart);
            this.cursor = Math.min(nextStart + col, nextEnd < 0 ? this.text.length : nextEnd);
          }
        } else if (seq === '\x1b[C') this.cursor = nextCharIndex(this.text, this.cursor);
        else if (seq === '\x1b[D') this.cursor = previousCharIndex(this.text, this.cursor);
        else if (seq === '\x1b[H' || seq === '\x1bOH') this.cursor = this.lineStart();
        else if (seq === '\x1b[F' || seq === '\x1bOF') this.cursor = this.lineEnd();
        s = s.slice(seq.length);
        this.render();
        continue;
      }
      const ch = s[0];
      s = s.slice(1);
      if (ch === '\x1b') {
        // An unrecognized escape (a lone Esc, a mouse report) is ignored.
        if (s.startsWith('[')) {
          const stop = s.search(/[A-Za-z~]/);
          s = stop < 0 ? '' : s.slice(stop + 1);
        }
        continue;
      }
      if (ch === '\r' || ch === '\n') {
        const before = this.text.slice(0, this.cursor);
        if (before.endsWith('\\')) {
          this.text = this.text.slice(0, this.cursor - 1) + '\n' + this.text.slice(this.cursor);
          // The cursor stays after the newline.
        } else {
          this.submit();
          return;
        }
      } else if (ch === '\x7f' || ch === '\b') {
        if (this.cursor > 0) {
          const from = previousCharIndex(this.text, this.cursor);
          this.deleteRange(from, this.cursor);
        }
      } else if (ch === '\x01') this.cursor = this.lineStart();
      else if (ch === '\x05') this.cursor = this.lineEnd();
      else if (ch === '\x0b') this.deleteRange(this.cursor, this.lineEnd());
      else if (ch === '\x15') this.deleteRange(this.lineStart(), this.cursor);
      else if (ch === '\x03') {
        this.cancel();
        return;
      } else if (ch === '\x04') {
        // Ctrl-D must not end the session from inside a running task.
        if (!this.text && this.mode !== 'queue') {
          this.cancel();
          return;
        }
      } else if (ch === '\t') {
        const completion = completeFileMention(this.text, this.cursor, this.root);
        if (completion && !completion.unchanged) {
          this.text = completion.text;
          this.cursor = completion.cursor;
        }
      } else if (ch >= ' ') this.insert(ch);
    }
    this.render();
  }

  /** Split one logical input line into word-aware chunks that fit `room`.
   *  Prefers a whitespace boundary; only a single overlong word is split. */
  chunkLine(value, room) {
    const s = String(value);
    const units = [];
    let at = 0;
    for (const cp of Array.from(s)) {
      units.push({ cp, start: at, width: Math.max(1, visible(cp)) });
      at += cp.length;
    }
    if (!units.length) return [{ text: '', start: 0 }];
    const chunks = [];
    let i = 0;
    while (i < units.length) {
      let width = 0;
      let end = i;
      while (end < units.length && width + units[end].width <= room) {
        width += units[end].width;
        end += 1;
      }
      if (end === i) end = i + 1; // one wide character is wider than room
      if (end < units.length) {
        let br = -1;
        for (let k = end - 1; k > i; k--) {
          if (/\s/.test(units[k].cp)) { br = k; break; }
        }
        if (br > i) end = br;
      }
      chunks.push({ text: units.slice(i, end).map((u) => u.cp).join(''), start: units[i].start });
      i = end;
      while (i < units.length && /\s/.test(units[i].cp) && chunks.at(-1).text) i += 1;
    }
    return chunks;
  }

  render() {
    if (!this.active) return;
    const cols = Math.max(10, Number(this.output.columns) || 80);
    const lines = this.lines();
    const { line, col } = this.cursorLineCol();
    const firstPrefix = this.prompt;
    const cont = '  ';
    // Soft-wrap logical input lines into visual rows instead of scrolling
    // them sideways with a ‹ marker. A typed prompt at 40 or 100 cols keeps
    // its first letters visible, and the cursor maps to the right row.
    const visual = [];
    for (let row = 0; row < lines.length; row++) {
      const chunks = (() => {
        const firstPrefixCols = visible(firstPrefix);
        const firstRoom = Math.max(1, cols - firstPrefixCols - 1);
        const contCols = visible(cont);
        const contRoom = Math.max(1, cols - contCols - 1);
        if (row !== 0) return this.chunkLine(lines[row], contRoom);
        // First visual row has the prompt prefix; wrapped rows use the indent.
        const first = this.chunkLine(lines[row], firstRoom);
        if (first.length <= 1) return first;
        return [first[0], ...this.chunkLine(lines[row].slice(first[0].text.length), contRoom)
          .map((chunk) => ({ text: chunk.text, start: chunk.start + first[0].text.length }))];
      })();
      for (let i = 0; i < chunks.length; i++) {
        const prefix = row === 0 && i === 0 ? firstPrefix : cont;
        const prefixCols = visible(prefix);
        visual.push({
          row, chunkIndex: i, prefix, prefixCols, room: Math.max(1, cols - prefixCols - 1),
          text: chunks[i].text, start: chunks[i].start,
          end: chunks[i].start + chunks[i].text.length,
        });
      }
    }
    let cursorVisual = visual.length - 1;
    for (let i = 0; i < visual.length; i++) {
      const item = visual[i];
      if (item.row !== line) continue;
      const isLastChunk = i === visual.length - 1 || visual[i + 1].row !== line;
      if (col >= item.start && (col < item.end || (isLastChunk && col <= item.end))) {
        cursorVisual = i;
        if (col < item.end || isLastChunk) break;
      }
    }
    // Cap the box: show a window of visual rows around the cursor.
    const start = Math.max(0, Math.min(visual.length - this.maxLines, cursorVisual - this.maxLines + 2));
    const shown = visual.slice(start, start + this.maxLines);
    const active = visual[cursorVisual];
    const cursorCol = active
      ? Math.max(0, Math.min(cols - 1, active.prefixCols + Math.max(0, Math.min(active.end - active.start, col - active.start))))
      : 0;
    const previewRows = [];
    if (this.mode === 'queue' && this.streamPreview) {
      const previewPrefix = '  ';
      const room = Math.max(1, cols - visible(previewPrefix) - 1);
      for (const chunk of this.chunkLine(this.streamPreview, room).slice(-3)) {
        previewRows.push(previewPrefix + chunk.text);
      }
    }
    // Wrap status rows to the terminal width so the footer's row count
    // matches what the terminal paints. A status row wider than the screen
    // soft-wraps outside the editor's bookkeeping and leaves fragments behind
    // (100-col live greeting left "em…..." after the finish summary).
    const statusRows = this.mode === 'queue'
      ? this.statusLines.flatMap((line) => wrap(line, cols))
      : [];
    const rows = [...previewRows, ...statusRows, ...shown.map((item) => item.prefix + item.text)];
    let frame = '';
    // The cursor is already inside the previous prompt, not beneath it.
    // Move back from that row and clear only the rows the editor owns.
    if (this.painted > 0) {
      if (this.paintedCursorRow > 0) frame += `\x1b[${this.paintedCursorRow}A`;
      frame += '\r\x1b[2K';
      for (let i = 1; i < this.painted; i++) frame += '\x1b[1B\x1b[2K';
      if (this.painted > 1) frame += `\x1b[${this.painted - 1}A`;
    }
    frame += rows.join('\r\n');
    const cursorRow = previewRows.length + statusRows.length + Math.max(0, cursorVisual - start);
    const up = rows.length - 1 - cursorRow;
    if (up > 0) frame += `\x1b[${up}A`;
    frame += `\r${cursorCol ? `\x1b[${cursorCol}C` : ''}`;
    this.writeOwn(frame);
    this.painted = rows.length;
    this.paintedCursorRow = cursorRow;
  }
}

export function createLineEditor(options = {}) {
  return new LineEditor(options);
}
