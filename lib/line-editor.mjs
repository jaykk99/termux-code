/**
 * A small raw-mode line editor for the interactive prompt.
 *
 * readline is fine for one line, but it submits pasted text line by line, has
 * no multi-line box, and redraws nothing on resize. This editor owns only the
 * prompt while it is active: every other caller still uses the same
 * question()/history/close shape, so permission prompts and the rest of the
 * CLI do not need a second input system.
 */

import process from 'node:process';
import { StringDecoder } from 'node:string_decoder';
import { completeFileMention } from './prompt-input.mjs';
import { visible } from './tui.mjs';

const ESC = '\x1b';
const PASTE_START = '\x1b[200~';
const PASTE_END = '\x1b[201~';

export class LineEditor {
  constructor({
    input = process.stdin,
    output = process.stdout,
    root = process.cwd(),
    maxLines = 8,
    history = [],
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
    this.decoder = new StringDecoder('utf8');
    this.resolve = null;
    this.onData = (chunk) => this.handle(chunk);
    this.onResize = () => {
      if (this.active) this.render();
    };
    input.on('data', this.onData);
    output.on?.('resize', this.onResize);
  }

  question(prompt, callback) {
    if (this.closed) {
      callback(null);
      return;
    }
    this.prompt = String(prompt ?? '');
    this.text = '';
    this.cursor = 0;
    this.painted = 0;
    this.paintedCursorRow = 0;
    this.historyIndex = -1;
    this.draft = '';
    this.pasting = false;
    this.pasteBuffer = '';
    this.decoder = new StringDecoder('utf8');
    this.active = true;
    if (typeof this.input.setRawMode === 'function') this.input.setRawMode(true);
    this.input.resume();
    this.resolve = callback;
    this.render();
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    this.active = false;
    if (typeof this.input.setRawMode === 'function') this.input.setRawMode(false);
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
    if (down > 0) this.output.write(`\x1b[${down}B`);
  }

  submit() {
    const value = this.text;
    if (value.trim()) {
      this.history.unshift(value);
      if (this.history.length > 100) this.history.length = 100;
    }
    this.moveToLastPaintedRow();
    this.active = false;
    this.painted = 0;
    this.paintedCursorRow = 0;
    if (typeof this.input.setRawMode === 'function') this.input.setRawMode(false);
    this.output.write('\n');
    const resolve = this.resolve;
    this.resolve = null;
    if (resolve) resolve(value);
  }

  cancel() {
    this.moveToLastPaintedRow();
    this.output.write('^C\n');
    this.active = false;
    this.painted = 0;
    this.paintedCursorRow = 0;
    if (typeof this.input.setRawMode === 'function') this.input.setRawMode(false);
    const resolve = this.resolve;
    this.resolve = null;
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
    const lineBreaks = (s.match(/\r\n?|\n/g) || []).length;
    if (s.length > 1 && (lineBreaks >= 2 || (lineBreaks === 1 && s.length > 32)) && !s.includes(ESC)) {
      this.insert(s.replace(/\r\n?/g, '\n'));
      this.render();
      return;
    }
    while (s) {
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
        } else if (seq === '\x1b[C') this.cursor = Math.min(this.text.length, this.cursor + 1);
        else if (seq === '\x1b[D') this.cursor = Math.max(0, this.cursor - 1);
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
          const from = this.cursor - 1;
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
        if (!this.text) {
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

  render() {
    if (!this.active) return;
    const cols = Math.max(10, Number(this.output.columns) || 80);
    const lines = this.lines();
    const { line, col } = this.cursorLineCol();
    const firstPrefix = this.prompt;
    const cont = '  ';
    // Cap the box: show a window around the cursor, not an unbounded wall.
    const start = Math.max(0, Math.min(lines.length - this.maxLines, line - this.maxLines + 2));
    const shown = lines.slice(start, start + this.maxLines);
    let cursorCol = 0;
    const display = shown.map((value, i) => {
      const row = start + i;
      const prefix = row === 0 ? firstPrefix : cont;
      const prefixCols = visible(prefix);
      const room = Math.max(1, cols - prefixCols - 1);
      // Scroll the active line just enough to keep its edit point visible.
      // Other lines still show their beginning, and the draft is untouched.
      const offset = row === line && col > room ? col - room + 1 : 0;
      const marker = offset ? '‹' : '';
      const end = offset + room - marker.length;
      if (row === line) cursorCol = Math.min(cols - 1, prefixCols + marker.length + col - offset);
      return prefix + marker + value.slice(offset, end);
    });
    let frame = '';
    // The cursor is already inside the previous prompt, not beneath it.
    // Move back from that row and clear only the rows the editor owns.
    if (this.painted > 0) {
      if (this.paintedCursorRow > 0) frame += `\x1b[${this.paintedCursorRow}A`;
      frame += '\r\x1b[2K';
      for (let i = 1; i < this.painted; i++) frame += '\x1b[1B\x1b[2K';
      if (this.painted > 1) frame += `\x1b[${this.painted - 1}A`;
    }
    frame += display.join('\r\n');
    const cursorRow = Math.max(0, Math.min(display.length - 1, line - start));
    const up = display.length - 1 - cursorRow;
    if (up > 0) frame += `\x1b[${up}A`;
    frame += `\r${cursorCol ? `\x1b[${cursorCol}C` : ''}`;
    this.output.write(frame);
    this.painted = display.length;
    this.paintedCursorRow = cursorRow;
  }
}

export function createLineEditor(options = {}) {
  return new LineEditor(options);
}
