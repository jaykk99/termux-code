/**
 * Live work visibility (J, 2026-12-18): at any moment the screen
 * must say step x/y, doing now, step/total elapsed, last real
 * progress, waiting vs stalled vs retrying, stall countdown and
 * queued follow-ups — plain work words, no model plumbing.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { compactWorkStatusLines, createWorkStatus, plainFailureText, workStatusLines } from '../lib/work-status.mjs';
import { createNarration } from '../lib/narration.mjs';
import { LineEditor } from '../lib/line-editor.mjs';
import { EventEmitter } from 'node:events';

function clock(start = 1_000_000) {
  let at = start;
  return { now: () => at, advance: (ms) => { at += ms; } };
}

describe('createWorkStatus()', () => {
  it('waiting in queue reads waiting, with step, elapsed, last progress, countdown, queued', () => {
    const c = clock();
    const ws = createWorkStatus({ goal: 'build it', stallMs: 105_000, queuedCount: () => 2, now: c.now });
    ws.beginStep({ step: 3, budget: 12, plan: [
      { content: 'read', status: 'completed' },
      { content: 'writing the CLI', status: 'in_progress' },
      { content: 'check', status: 'pending' },
    ] });
    ws.waiting('queued for a free model');
    c.advance(20_000);
    const lines = ws.lines();
    assert.match(lines[0], /^\[waiting\] step 3\/12 · plan step 2 of 3: writing the CLI · step 20s · total 20s$/);
    assert.match(lines[1], /^now: queued for a free model · last progress 20s ago: task started$/);
    assert.match(lines[2], /switches route if no progress for 105s · queued follow-ups 2 · \/status anytime/);
    assert.doesNotMatch(lines.join('\n'), /horde|skyfall|route \d|queue position/i);
  });

  it('no progress past half the stall budget reads stalled with a live countdown', () => {
    const c = clock();
    const ws = createWorkStatus({ stallMs: 100_000, now: c.now });
    ws.beginStep({ step: 1, budget: 80 });
    ws.waiting('queued for a free model');
    c.advance(49_000);
    assert.equal(ws.snapshot().state, 'waiting');
    c.advance(21_000);
    const snap = ws.snapshot();
    assert.equal(snap.state, 'stalled');
    assert.match(ws.lines()[0], /^\[stalled\] step 1\/80/);
    assert.match(ws.lines()[2], /no progress: switches route in 30s if nothing lands/);
    c.advance(10_000);
    assert.match(ws.lines()[2], /switches route in 20s/, 'countdown ticks down');
  });

  it('progress resets the countdown and names what landed', () => {
    const c = clock();
    const ws = createWorkStatus({ stallMs: 100_000, now: c.now });
    ws.beginStep({ step: 2, budget: 12 });
    c.advance(70_000);
    assert.equal(ws.snapshot().state, 'stalled');
    ws.progress('wrote src/store.mjs (120 lines)');
    c.advance(5_000);
    const snap = ws.snapshot();
    assert.notEqual(snap.state, 'stalled');
    assert.match(ws.lines()[1], /last progress 5s ago: wrote src\/store\.mjs \(120 lines\)/);
  });

  it('a failed attempt reads retrying with attempt and plain reason', () => {
    const c = clock();
    const ws = createWorkStatus({ stallMs: 105_000, now: c.now });
    ws.beginStep({ step: 4, budget: 12 });
    ws.failed(`that attempt ${plainFailureText('queue timeout')}`, { attempt: 2 });
    c.advance(3_000);
    assert.match(ws.lines()[0], /^\[retrying\] step 4\/12/);
    assert.match(ws.lines()[1], /now: retrying the same step: that attempt sat in queue too long \(attempt 2\)/);
  });

  it('working, checking and step done are distinct states', () => {
    const c = clock();
    const ws = createWorkStatus({ now: c.now });
    ws.beginStep({ step: 1, budget: 5 });
    ws.working('Writing src/app.mjs');
    assert.match(ws.lines()[0], /^\[working\]/);
    ws.working('Running check: npm test', { checking: true });
    assert.match(ws.lines()[0], /^\[checking\]/);
    ws.stepDone('step check passed: npm test');
    assert.match(ws.lines()[0], /^\[step done\]/);
    assert.match(ws.lines()[1], /last progress 0s ago: step check passed: npm test/);
  });

  it('step elapsed resets per step, total keeps counting', () => {
    const c = clock();
    const ws = createWorkStatus({ now: c.now });
    ws.beginStep({ step: 1, budget: 5 });
    c.advance(90_000);
    ws.beginStep({ step: 2, budget: 5 });
    c.advance(10_000);
    assert.match(ws.lines()[0], /step 10s · total 1m40s/);
  });

  it('workStatusLines renders a bare snapshot', () => {
    const lines = workStatusLines({
      state: 'working', step: 1, stepBudget: 2, activity: 'Writing a.mjs',
      stepElapsedMs: 1000, totalElapsedMs: 2000, lastProgress: 'task started',
      lastProgressAgoMs: 2000, switchInMs: 103_000, queued: 0,
    });
    assert.equal(lines.length, 3);
    assert.match(lines[2], /queued follow-ups 0/);
  });
});

describe('narration status block', () => {
  function fakeStream(isTTY = true, columns = 100) {
    const chunks = [];
    return { isTTY, columns, chunks, write(t) { chunks.push(String(t)); return true; },
      text() { return chunks.join(''); } };
  }
  function fakeClock() {
    let at = 1_000_000;
    const timeouts = []; const intervals = [];
    return {
      now: () => at, advance: (ms) => { at += ms; },
      setTimeoutFn(fn, ms) { const t = { fn, ms, cleared: false, unref() {} }; timeouts.push(t); return t; },
      clearTimeoutFn(t) { if (t) t.cleared = true; },
      setIntervalFn(fn, ms) { const t = { fn, ms, cleared: false, unref() {} }; intervals.push(t); return t; },
      clearIntervalFn(t) { if (t) t.cleared = true; },
      timeouts, intervals,
      fireTimeouts() { for (const t of timeouts.splice(0)) if (!t.cleared) t.fn(); },
      fireIntervals() { for (const t of intervals) if (!t.cleared) t.fn(); },
    };
  }

  it('TTY block ticks every second in place, elapsed counting, nothing appended', () => {
    const stream = fakeStream();
    const c = fakeClock();
    const ws = createWorkStatus({ stallMs: 105_000, now: c.now });
    ws.beginStep({ step: 1, budget: 12 });
    ws.waiting('queued for a free model');
    const narration = createNarration({ stream, isTTY: true, heartbeatMs: 15_000, ...c });
    narration.setStatusProvider(() => ws.lines());
    narration.start('waiting');
    c.advance(1_500); c.fireTimeouts();
    assert.equal(c.intervals[0].ms, 1_000, 'TTY heartbeat is 1s');
    for (let i = 0; i < 5; i++) { c.advance(1_000); c.fireIntervals(); }
    const text = stream.text();
    assert.match(text, /\[waiting\] step 1\/12/);
    assert.match(text, /step 6s · total 6s/, 'elapsed ticked to 6s');
    assert.equal(text.split('\n').filter((l) => l.includes('[waiting]')).length, 6,
      'six redraws of the block, each sharing the same physical rows');
    assert.doesNotMatch(text, /\x1b\[2J|\x1b\[3J|\x1b\[\?1049/, 'no clear-screen or alternate screen');
    narration.note('Writing src/app.mjs');
    assert.match(stream.text(), /\[work\] Writing src\/app\.mjs\n$/);
    narration.stop();
  });

  it('refresh repaints at once on a state change', () => {
    const stream = fakeStream();
    const c = fakeClock();
    const ws = createWorkStatus({ now: c.now });
    ws.beginStep({ step: 1, budget: 5 });
    const narration = createNarration({ stream, isTTY: true, ...c });
    narration.setStatusProvider(() => ws.lines());
    narration.start('waiting');
    c.advance(1_500); c.fireTimeouts();
    ws.failed('that attempt timed out', { attempt: 2 });
    narration.refresh();
    assert.match(stream.text(), /\[retrying\] step 1\/5/);
    narration.stop();
  });
});

describe('line editor status block footer', () => {
  it('multi-row status block pins above the queue prompt and clears clean', () => {
    const input = new EventEmitter();
    input.isTTY = true; input.setRawMode = () => {}; input.resume = () => {}; input.pause = () => {};
    const output = new EventEmitter();
    output.isTTY = true; output.columns = 100; output.rows = 24; output.chunks = [];
    output.write = (s) => { output.chunks.push(String(s)); return true; };
    const err = new EventEmitter();
    err.isTTY = true; err.columns = 100; err.chunks = [];
    err.write = (s) => { err.chunks.push(String(s)); return true; };
    const editor = new LineEditor({ input, output, gateStreams: [output, err] });
    try {
      editor.startQueueCapture({ onSubmit: () => {}, prompt: 'queue ❯ ' });
      output.chunks.length = 0;
      // Exact narration shape: every row starts with \r\x1b[2K and rows are
      // joined by \n, so the separator is \n\r\x1b[2K.
      err.write('\r\x1b[2K  [waiting] step 1/12 · step 5s · total 5s\n\r\x1b[2K  now: queued for a free model\n\r\x1b[2K  queued follow-ups 1');
      const printed = output.chunks.join('');
      assert.equal(err.chunks.length, 0, 'block is not written raw');
      assert.match(printed, /\[waiting\] step 1\/12[\s\S]*now: queued[\s\S]*queued follow-ups 1\r\nqueue ❯ /);
      // Redraw with move-up prefix replaces the block.
      output.chunks.length = 0;
      err.write('\x1b[2A\r\x1b[2K  [stalled] step 1/12 · step 70s · total 70s\n\r\x1b[2K  now: queued for a free model\n\r\x1b[2K  switches route in 35s');
      assert.match(output.chunks.join(''), /\[stalled\] step 1\/12/);
      // Clear removes every row.
      output.chunks.length = 0;
      err.write('\r\x1b[2K\x1b[1A\r\x1b[2K\x1b[1A\r\x1b[2K');
      assert.doesNotMatch(output.chunks.join(''), /stalled|queued for/);
      editor.stopQueueCapture();
    } finally {
      editor.close();
    }
  });
});

it('phone width: 44-column rows still carry state, step and elapsed', () => {
  const ws = createWorkStatus({ goal: 'x', stallMs: 105_000, queuedCount: () => 1, now: () => 0 });
  ws.beginStep({ step: 3, budget: 12 });
  ws.waiting('queued for a free model');
  let written = '';
  const stream = { isTTY: true, columns: 44, write: (t) => { written += t; } };
  const n = createNarration({ stream, isTTY: true, initialDelayMs: 0,
    setTimeoutFn: (fn) => { fn(); return 1; }, clearTimeoutFn: () => {},
    setIntervalFn: () => 1, clearIntervalFn: () => {} });
  n.setStatusProvider(() => ws.lines());
  n.start('x');
  const rows = written.split('\n').map((r) => r.replace(/^\r\x1b\[2K/, ''));
  for (const row of rows) assert.ok(row.length <= 43, row);
  assert.match(rows[0], /^  \[waiting\] step 3\/12 · step 0s · total 0s$/);
  assert.match(rows.join(' ').replace(/\s+/g, ' '), /last progress 0s ago: task started/);
  assert.match(rows.join(' ').replace(/\s+/g, ' '), /queued follow-ups 1/);
});

it('compact live lines are one plain Working/Continuing line, no model or provider words', () => {
  const ws = createWorkStatus({ stallMs: 100, now: () => 0 });
  ws.beginStep({ step: 3, budget: 200, plan: [{ content: 'reading project files', status: 'in_progress' }] });
  ws.waiting('skipping model because its queue is too long');
  assert.deepEqual(compactWorkStatusLines(ws.snapshot()), ['Working on it... (0s)']);
  ws.working('Reading src/app.mjs');
  assert.deepEqual(compactWorkStatusLines(ws.snapshot()), ['Working on reading src/app.mjs... (0s)']);
  ws.failed('command failed (exit 1)');
  assert.deepEqual(compactWorkStatusLines(ws.snapshot()), ['Continuing... (0s) · switching route']);
  assert.match(ws.lines()[0], /step 3\/200/, 'explicit status retains detailed snapshot');
      assert.deepEqual(compactWorkStatusLines({ state: 'stalled', activity: 'queued' }), ['Stalled... (0s)']);
    const longLine = compactWorkStatusLines({ state: 'working', activity: `running check: ${'x'.repeat(140)}` })[0];
    assert.ok(longLine.length <= 100, 'compact status fits 100 columns without terminal soft-wrap');
    assert.ok(!longLine.includes('…...'), 'truncated activity does not double the ellipsis');
});
