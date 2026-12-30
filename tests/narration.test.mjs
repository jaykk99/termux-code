/**
 * Tests for lib/narration.mjs: live status while the CLI works.
 * The point is sign of life without spam, and never a secret on screen.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  changedFilesText,
  chatHistoryText,
  checkResultText,
  createNarration,
  describeToolCall,
  formatElapsed,
  narrationEnabled,
  planProgressText,
  planSentenceText,
  planStepText,
  safeUrlLabel,
  sanitizeNarrationText,
  workGoalText,
  workWaitText,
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
  it('waits a beat, prints one wait line, no 15s pile', () => {
    const stream = fakeStream();
    const clock = fakeClock();
    const narration = createNarration({
      stream, isTTY: false, heartbeatMs: 5_000, ...clock,
    });
    narration.start('Thinking · waiting on horde/model-a', 'route 1 of 6');
    assert.equal(stream.text(), '', 'fast phases do not flood scrollback');
    clock.advance(1_500);
    clock.fireTimeouts();
    assert.match(stream.text(), /\[wait\] 1s · Thinking · waiting on horde\/model-a · route 1 of 6 · ctrl-c to stop/);
    assert.ok(clock.intervals[0].ms >= 15_000,
      'heartbeat repeats are sparse: each appended line pulls a scrolled-up reader to the bottom');
    clock.advance(5_000);
    clock.fireIntervals();
    assert.equal(stream.text().split('\n').filter((l) => l.includes('[wait]')).length, 1,
      'no appended wait pile (J phone 2026-12-17)');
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

describe('createNarration() TTY live wait line (scrollback)', () => {
  it('wait line updates in place on one line, earlier chat untouched', () => {
    const stream = fakeStream({ isTTY: true, columns: 44 });
    const clock = fakeClock();
    const narration = createNarration({ stream, isTTY: true, heartbeatMs: 5_000, ...clock });
    // Earlier chat longer than a phone screen, then status updates.
    for (let i = 0; i < 40; i++) narration.note(`earlier chat line ${i}`);
    narration.start('Still on step 3 of 5: writing the CLI · waiting on a model reply', 'goal: build the store');
    assert.doesNotMatch(stream.text(), /\[wait\]/, 'first wait line waits a beat');
    clock.advance(1_500);
    clock.fireTimeouts();
    clock.advance(15_000);
    clock.fireIntervals();
    narration.setDetail('goal: build the store');
    narration.note('Writing src/store.mjs');
    narration.stop();
    const text = stream.text();
    assert.doesNotMatch(text, /\x1b\[2J|\x1b\[3J|\x1b\[H|\x1b\[\?1049/,
      'no clear-screen, cursor-home or alternate-screen');
    // J phone 2026-12-17: [wait] appended every 15s. Now one live
    // line rewritten in place; no newline-terminated wait pile.
    assert.equal(text.split('\n').filter((l) => l.includes('[wait]')).length, 1,
      'wait updates share one physical line');
    assert.match(text, /\[wait\] \d+s · Still on step 3 of 5/);
    assert.match(text, /\[work\] Writing src\/store\.mjs\n$/);
    // Scrollback intact: every earlier line is still there, in order,
    // with the wait lines appended after them.
    const lines = text.split('\n').filter(Boolean);
    assert.equal(lines.filter((l) => l.includes('earlier chat line')).length, 40);
    assert.ok(lines.findIndex((l) => l.includes('[wait]')) > lines.findIndex((l) => l.includes('earlier chat line 39')));
    for (const line of text.split(/[\n\r]/)) assert.ok(line.replace(/\x1b\[[0-9;]*[A-Za-z]/g, '').length <= 44, `phone width: ${line}`);
  });

  it('label churn every few seconds does not print a wait line per rename', () => {
    // Live shape 2026-12-17: dozens of [wait] queue/eta/budget lines
    // as provider events renamed the phase. One quiet line, then the
    // sparse heartbeat, however often the label changes.
    const stream = fakeStream({ isTTY: false, columns: 44 });
    const clock = fakeClock();
    const narration = createNarration({ stream, isTTY: false, heartbeatMs: 5_000, ...clock });
    const labels = [
      'Waiting on horde/model-a', 'Waiting in Horde queue for horde/model-a',
      'Worker is generating on horde/model-a', 'Waiting to retry the provider chain',
      'Checking queued job on horde/model-b', 'Asking horde/model-b again',
    ];
    for (let i = 0; i < 30; i++) {
      narration.start(labels[i % labels.length], `queue position ${i} · Horde eta about 90s · queue budget 2m00s`);
      clock.advance(2_000);
      clock.fireTimeouts();
    }
    clock.fireIntervals();
    const waits = stream.text().split('\n').filter((l) => l.includes('[wait]'));
    assert.ok(waits.length <= 2, `expected one quiet line plus heartbeat, got ${waits.length}: ${waits.join(' | ')}`);
    narration.stop();
  });

  it('keepElapsed keeps the wait clock across label changes', () => {
    const stream = fakeStream({ isTTY: true, columns: 80 });
    const clock = fakeClock();
    const narration = createNarration({ stream, isTTY: true, heartbeatMs: 5_000, ...clock });
    narration.start('Working on: build it · waiting on a model reply');
    clock.advance(40_000);
    narration.start('Still on step 2 of 3: writing the CLI · waiting on a model reply', '', { keepElapsed: true });
    clock.fireTimeouts();
    assert.match(stream.text(), /\[wait\] 40s · Still on step 2 of 3/);
    narration.stop();
  });
});

describe('work narration helpers', () => {
  it('goal is one plain line without appended CLI notes', () => {
    assert.equal(workGoalText('Build the store\nmore detail\n\n[Execution mode: x]'), 'Build the store');
    assert.equal(workGoalText(''), '');
  });

  it('plan step names the current step against the plan', () => {
    assert.equal(planStepText([
      { content: 'read code', status: 'completed' },
      { content: 'write fix', status: 'completed' },
      { content: 'writing the CLI', status: 'in_progress' },
      { content: 'run check', status: 'pending' },
      { content: 'report', status: 'pending' },
    ]), 'step 3 of 5: writing the CLI');
    assert.equal(planStepText([{ text: 'a', done: true }]), 'finishing up');
    assert.equal(planStepText([]), '');
  });

  it('a plan step with no label shows the tool activity, never a bare step', () => {
    const unlabeled = [{ status: 'in_progress' }, { status: 'pending' }];
    assert.equal(planStepText(unlabeled, { activity: 'running the tests' }),
      'step 1 of 2: running the tests');
    assert.equal(planStepText(unlabeled), 'step 1 of 2: working on this step');
    assert.doesNotMatch(planStepText(unlabeled, { activity: '' }), /^step \d+ of \d+$/);
  });

  it('plan sentence reads as one plain-words plan of 3 to 5 steps', () => {
    assert.equal(planSentenceText([
      { content: 'reading the project files' },
      { content: 'building the solution' },
      { content: 'running the tests' },
    ]), "I'll start by reading the project files, then building the solution, then running the tests.");
  });

  it('wait line shows work, never a model, queue or countdown', () => {
    const withPlan = workWaitText({
      goal: 'Build the store',
      planItems: [
        { content: 'read', status: 'completed' },
        { content: 'writing the CLI', status: 'in_progress' },
      ],
    });
    assert.equal(withPlan.label, 'Still on step 2 of 2: writing the CLI · waiting on a model reply');
    assert.equal(withPlan.detail, 'goal: Build the store');
    assert.equal(workWaitText({ goal: 'Build the store' }).label,
      'Working on: Build the store · waiting on a model reply');
    assert.equal(workWaitText({ activity: 'Writing src/store.mjs' }).label,
      'Writing src/store.mjs · waiting on a model reply');
    assert.doesNotMatch(JSON.stringify(withPlan), /horde|queue|route|parked|skipping|trying/i);
    // Plan 4/4 done reads finishing/verifying, never still on step.
    const done = workWaitText({ goal: 'x', planItems: [
      { content: 'a', status: 'completed' }, { content: 'b', status: 'completed' },
      { content: 'c', status: 'completed' }, { content: 'd', status: 'completed' },
    ] });
    assert.match(done.label, /All plan steps done · finishing and verifying/);
    assert.doesNotMatch(done.label, /Still on step/);
  });

  it('exactly one live wait line in a long run, zero appended repeats', () => {
    const stream = fakeStream({ isTTY: true, columns: 100 });
    const clock = fakeClock();
    const narration = createNarration({ stream, isTTY: true, heartbeatMs: 5_000, ...clock });
    narration.start('Still on step 2 of 3: writing the CLI · waiting on a model reply', 'goal: build it');
    for (let i = 0; i < 40; i++) {
      clock.advance(15_000); clock.fireTimeouts(); clock.fireIntervals();
      narration.note('wait for response');
      narration.note('waiting for a response');
      narration.start('Still on step 2 of 3: writing the CLI · waiting on a model reply', 'goal: build it', { keepElapsed: true });
    }
    narration.stop();
    const text = stream.text();
    assert.equal(text.split('\n').filter((l) => /wait|queue|eta/i.test(l)).length, 1,
      'one physical live line, no appended repeats');
    assert.doesNotMatch(text, /wait for response/);
  });

  it('long wait says what happens next once, not a wait pile', () => {
    const stream = fakeStream({ isTTY: false, columns: 120 });
    const clock = fakeClock();
    const narration = createNarration({ stream, isTTY: false, heartbeatMs: 5_000, ...clock });
    narration.start('Still on step 2 of 3: writing the CLI · waiting on a model reply');
    clock.advance(1_500); clock.fireTimeouts();
    for (let i = 0; i < 10; i++) { clock.advance(15_000); clock.fireIntervals(); }
    const waits = stream.text().split('\n').filter((l) => l.includes('[wait]'));
    // Non-TTY appends are sparse: first line, then at most one a
    // minute, including the long-wait line past two minutes.
    assert.ok(waits.length >= 3 && waits.length <= 11, waits.join(' | ')); // heartbeat every 15-30s, no silent >60s
    assert.match(waits.at(-1), /switches to another one on its own/);
    narration.stop();
  });

  it('changed files and check results are plain work lines', () => {
    assert.equal(changedFilesText(['src/store.mjs', 'cli.mjs']), 'Changed: src/store.mjs, cli.mjs');
    assert.equal(changedFilesText(['a', 'b', 'c', 'd']), 'Changed: a, b, c (+1 more)');
    assert.equal(changedFilesText(['(project files)']), '');
    assert.equal(checkResultText('npm test', true), 'Check passed: npm test');
    assert.equal(checkResultText('npm test', false), 'Check failed: npm test');
  });

  it('chat history reprints user and agent text only', () => {
    const text = chatHistoryText([
      { role: 'system', content: 'secret system prompt' },
      { role: 'user', content: 'build it\n\n[Skills: x]' },
      { role: 'assistant', content: 'on it' },
      { role: 'tool', content: 'tool output' },
      { role: 'user', content: 'and check it' },
    ]);
    assert.equal(text, 'You: build it\n\nAgent: on it\n\nYou: and check it');
    assert.doesNotMatch(text, /secret|tool output/);
    assert.equal(chatHistoryText([{ role: 'user', content: 'a' }, { role: 'user', content: 'b' }], { limit: 1 }), 'You: b');
  });
});
