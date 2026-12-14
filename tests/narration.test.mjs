/**
 * Tests for lib/narration.mjs: live status while the CLI works.
 * The point is sign of life without spam, and never a secret on screen.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  createNarration,
  describeToolCall,
  formatElapsed,
  narrationEnabled,
  planProgressText,
  safeUrlLabel,
  sanitizeNarrationText,
} from '../lib/narration.mjs';

function fakeStream({ isTTY = false, columns = 80 } = {}) {
  const chunks = [];
  return {
    isTTY,
    columns,
    chunks,
    write(text) { chunks.push(String(text)); return true; },
    text() { return chunks.join(''); },
  };
}

function fakeClock(start = 1_000_000) {
  let at = start;
  const timeouts = [];
  const intervals = [];
  return {
    now: () => at,
    advance(ms) { at += ms; },
    setTimeoutFn(fn, ms) { const t = { fn, ms, cleared: false, unref() {} }; timeouts.push(t); return t; },
    clearTimeoutFn(t) { if (t) t.cleared = true; },
    setIntervalFn(fn, ms) { const t = { fn, ms, cleared: false, unref() {} }; intervals.push(t); return t; },
    clearIntervalFn(t) { if (t) t.cleared = true; },
    timeouts,
    intervals,
    fireTimeouts() { for (const t of timeouts.splice(0)) if (!t.cleared) t.fn(); },
    fireIntervals() { for (const t of intervals) if (!t.cleared) t.fn(); },
  };
}

describe('sanitizeNarrationText()', () => {
  it('redacts bearer tokens, key assignments and flag values', () => {
    const out = sanitizeNarrationText(
      'curl -H "Authorization: Bearer abcdefghijklmnop" --api-key sk-1234567890abcdef API_KEY=supersecretvalue',
    );
    assert.doesNotMatch(out, /abcdefghijklmnop|sk-1234567890abcdef|supersecretvalue/);
    assert.match(out, /\[redacted\]/);
  });

  it('strips ansi and control characters and truncates', () => {
    const out = sanitizeNarrationText('\x1b[31mred\x1b[0m\nline\t' + 'x'.repeat(200), { max: 40 });
    assert.doesNotMatch(out, /\x1b|\n|\t/);
    assert.ok(out.length <= 40);
    assert.match(out, /…$/);
  });

  it('safeUrlLabel keeps host and path, drops query and userinfo', () => {
    assert.equal(
      safeUrlLabel('https://user:pass@example.com/docs/page?token=secret#frag'),
      'example.com/docs/page',
    );
    assert.equal(safeUrlLabel('https://example.com/?q=secret'), 'example.com');
  });
});

describe('describeToolCall()', () => {
  it('names research, writes and checks in plain words', () => {
    assert.equal(
      describeToolCall({ name: 'web_search', args: { query: 'node test runner docs' } }),
      'Researching: node test runner docs',
    );
    assert.equal(
      describeToolCall({ name: 'write_file', args: { path: 'src/app.mjs', content: 'secret body' } }),
      'Writing src/app.mjs',
    );
    assert.equal(
      describeToolCall({ name: 'run_tests', args: { command: 'npm test' } }),
      'Running check: npm test',
    );
    assert.equal(
      describeToolCall({ name: 'fetch_url', args: { url: 'https://example.com/a?token=secret' } }),
      'Reading example.com/a',
    );
  });

  it('never includes prompts or file contents', () => {
    const task = describeToolCall({ name: 'task', args: { prompt: 'private prompt text' } });
    assert.equal(task, 'Delegating a side task');
    assert.doesNotMatch(task, /private prompt/);
    const edit = describeToolCall({ name: 'edit_file', args: { path: 'a.txt', old: 'x', new: 'y' } });
    assert.equal(edit, 'Editing a.txt');
  });

  it('redacts secrets inside commands', () => {
    const out = describeToolCall({ name: 'bash', args: { command: 'API_KEY=supersecretvalue npm test' } });
    assert.doesNotMatch(out, /supersecretvalue/);
    assert.match(out, /Running check:/);
  });
});

describe('planProgressText()', () => {
  it('reads todo_write items', () => {
    assert.equal(
      planProgressText([
        { content: 'read code', status: 'completed' },
        { content: 'write fix', status: 'in_progress' },
        { content: 'run check', status: 'pending' },
        { content: 'report', status: 'pending' },
      ]),
      'Plan: 1 of 4 done · now: write fix',
    );
  });

  it('reads older plan steps and blocked parts', () => {
    assert.equal(
      planProgressText([{ text: 'a', done: true }, { text: 'b', done: false }]),
      'Plan: 1 of 2 done · now: b',
    );
    assert.match(
      planProgressText([{ content: 'a', status: 'blocked' }]),
      /0 of 1 done · 1 blocked/,
    );
    assert.equal(planProgressText([]), '');
  });
});

describe('narrationEnabled()', () => {
  it('is on by default', () => {
    assert.equal(narrationEnabled({ env: {}, config: {} }), true);
  });

  it('honours flag, config and env quiet controls', () => {
    assert.equal(narrationEnabled({ quiet: true, env: {} }), false);
    assert.equal(narrationEnabled({ config: { quiet: true }, env: {} }), false);
    assert.equal(narrationEnabled({ config: { narration: false }, env: {} }), false);
    assert.equal(narrationEnabled({ env: { TERMUX_CODE_NARRATION: 'off' } }), false);
    assert.equal(narrationEnabled({ env: { TERMUX_CODE_QUIET: '1' } }), false);
    assert.equal(narrationEnabled({ env: { TERMUX_CODE_NARRATION: 'on' }, config: { quiet: true } }), true);
  });

  it('keeps sub-agent and autopilot turns quiet', () => {
    assert.equal(narrationEnabled({ env: {}, isSubagent: true }), false);
    assert.equal(narrationEnabled({ env: {}, suppressSummary: true }), false);
    assert.equal(narrationEnabled({ env: {}, autopilot: true }), false);
  });
});

describe('formatElapsed()', () => {
  it('formats seconds, minutes and hours short', () => {
    assert.equal(formatElapsed(7_000), '7s');
    assert.equal(formatElapsed(65_000), '1m05s');
    assert.equal(formatElapsed(3_720_000), '1h02m');
  });
});

describe('createNarration() non-TTY', () => {
  it('waits a beat, then heartbeats plain wait lines', () => {
    const stream = fakeStream();
    const clock = fakeClock();
    const narration = createNarration({
      stream, isTTY: false, heartbeatMs: 5_000, ...clock,
    });
    narration.start('Thinking · waiting on horde/model-a', 'route 1 of 6');
    assert.equal(stream.text(), '', 'fast phases do not flood scrollback');
    clock.advance(1_500);
    clock.fireTimeouts();
    assert.match(stream.text(), /\[wait\] Thinking · waiting on horde\/model-a · 1s · route 1 of 6 · ctrl-c to stop/);
    clock.advance(5_000);
    clock.fireIntervals();
    assert.match(stream.text(), /· 6s ·/);
    narration.stop();
    const before = stream.text();
    clock.fireIntervals();
    assert.equal(stream.text(), before, 'stop ends the heartbeat');
  });

  it('notes phase changes at once and dedupes repeats', () => {
    const stream = fakeStream();
    const clock = fakeClock();
    const narration = createNarration({ stream, isTTY: false, heartbeatMs: 5_000, ...clock });
    narration.note('Writing src/app.mjs');
    narration.note('Writing src/app.mjs');
    clock.advance(2_500);
    narration.note('Writing src/app.mjs');
    assert.equal(stream.text().match(/\[work\] Writing src\/app\.mjs/g).length, 2);
  });

  it('disabled narration writes nothing', () => {
    const stream = fakeStream();
    const clock = fakeClock();
    const narration = createNarration({ enabled: false, stream, isTTY: false, ...clock });
    narration.start('Thinking');
    narration.note('Writing a.txt');
    clock.fireTimeouts();
    clock.fireIntervals();
    narration.stop();
    assert.equal(stream.text(), '');
    assert.equal(narration.isEnabled(), false);
  });

  it('setEnabled flips narration live for /quiet', () => {
    const stream = fakeStream();
    const clock = fakeClock();
    const narration = createNarration({ stream, isTTY: false, ...clock });
    narration.note('one');
    narration.setEnabled(false);
    narration.note('two');
    narration.setEnabled(true);
    narration.note('three');
    assert.match(stream.text(), /one/);
    assert.doesNotMatch(stream.text(), /two/);
    assert.match(stream.text(), /three/);
  });
});

describe('createNarration() TTY', () => {
  it('redraws in place, updates detail, notes clear and redraw, stop clears', () => {
    const stream = fakeStream({ isTTY: true, columns: 100 });
    const clock = fakeClock();
    const narration = createNarration({ stream, isTTY: true, heartbeatMs: 5_000, ...clock });
    narration.start('Thinking · waiting on horde/model-a', 'route 1 of 6');
    assert.match(stream.text(), /\r\x1b\[2K/);
    assert.match(stream.text(), /Thinking · waiting on horde\/model-a · 0s · route 1 of 6 · ctrl-c to stop/);
    clock.advance(3_000);
    narration.setDetail('queued · position 4 · eta about 40s');
    assert.match(stream.text(), /· 3s · queued · position 4/);
    narration.note('horde/model-a timed out after 30s; trying the next route');
    assert.match(stream.text(), /\[work\] horde\/model-a timed out/);
    assert.match(stream.text(), /queued · position 4/, 'status redraws after the note');
    narration.stop();
    assert.ok(stream.text().endsWith('\r\x1b[2K'));
    assert.equal(narration.isActive(), false);
  });

  it('clips the status to terminal width', () => {
    const stream = fakeStream({ isTTY: true, columns: 40 });
    const clock = fakeClock();
    const narration = createNarration({ stream, isTTY: true, ...clock });
    narration.start('Thinking · waiting on a-very-long-provider/model-name-here', 'route 1 of 12 · queue eta about 90s');
    const plain = stream.text().replace(/\x1b\[[0-9;]*[A-Za-z]/g, '').replace(/\r/g, '');
    assert.ok(plain.length <= 40, `status clipped, got ${plain.length}: ${plain}`);
  });
});
