/**
 * Tests for lib/tui.mjs — the zero-dependency terminal UI primitives
 * (ANSI colours, boxes, the tool-call tree, spinner, list picker).
 * Run: node --test tests/tui.test.mjs
 */
process.env.FORCE_COLOR='1';
const strip = (s) => s.replace(/\x1b\[[0-9;]*m/g, '');

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  width,
  contextBar,
  streamRendered,
  C,
  visible,
  pad,
  clip,
  wrap,
  box,
  banner,
  toolHeader,
  toolResult,
  spinner,
  pick,
  renderMarkdown,
  inlineSegments,
  helpLines,
} from '../lib/tui.mjs';

describe('width', () => {
  it('is clamped to a usable phone range, including narrow terminals', () => {
    const saved = process.stdout.columns;
    try {
      process.stdout.columns = 30;
      assert.equal(width(), 30);
      process.stdout.columns = 10;
      assert.equal(width(), 24);
      process.stdout.columns = 200;
      assert.equal(width(), 200);
      process.stdout.columns = 300;
      assert.equal(width(), 240);
      const out = box(['x'.repeat(80)], { w: 30 });
      for (const line of out.split('\n')) assert.equal(visible(line), 30);
    } finally {
      process.stdout.columns = saved;
    }
  });
});

describe('context gauge and streaming render', () => {
  it('renders a compact bar at any percentage', () => {
    assert.match(contextBar(0, 10), /^\[░{10}\] 0%$/);
    assert.match(contextBar(1, 10), /^\[█{10}\] 100%$/);
    assert.match(contextBar(0.5, 10), /^\[█{5}░{5}\] 50%$/);
  });

  it('writes each rendered line once', () => {
    const writes = [];
    const count = streamRendered('one\n\ntwo **bold**', { write: (s) => writes.push(s), cols: 40 });
    assert.equal(count, writes.length);
    assert.equal(writes.join('').split('one').length - 1, 1);
    assert.equal(writes.join('').split('two').length - 1, 1);
    assert.equal(writes.join('').split('bold').length - 1, 1);
  });
});

describe('visible / pad / clip', () => {
  it('visible ignores ANSI escapes', () => {
    assert.equal(visible('plain'), 5);
    assert.equal(visible(C.bold('bold')), 4);
    assert.equal(visible(C.red('x') + C.green('yy')), 3);
    assert.equal(visible(''), 0);
  });

  it('pad pads to a visible width and never shrinks', () => {
    assert.equal(pad('ab', 5), 'ab   ');
    assert.equal(pad(C.bold('ab'), 5), `${C.bold('ab')}   `);
    assert.equal(visible(pad(C.bold('ab'), 5)), 5);
    assert.equal(pad('abcdef', 3), 'abcdef');
  });

  it('clip truncates plain text to n visible columns with an ellipsis', () => {
    assert.equal(clip('hello world', 5), 'hell…');
    assert.equal(visible(clip('hello world', 5)), 5);
    assert.equal(clip('hi', 5), 'hi');
    assert.equal(clip('hello', 5), 'hello');
  });

  it('clip keeps ANSI codes intact and closes open styling', () => {
    const styled = C.bold('hello world');
    const out = clip(styled, 5);
    assert.equal(visible(out), 5);
    assert.ok(out.startsWith('\x1b[1m'), 'keeps the bold open code');
    assert.ok(out.endsWith('\x1b[0m'), 'closes the styling it left open');
    assert.doesNotMatch(out, /world/);
  });

  it('clip does not append a reset when nothing was styled', () => {
    assert.equal(clip('hello world', 5), 'hell…');
  });
});

describe('wrap', () => {
  it('keeps SGR escapes intact instead of printing literal [2m codes', () => {
    const wrapped = wrap(C.dim('keep the dim style') + ' and wrap this sentence onto another line', 20);
    const joined = wrapped.join('\n');
    assert.ok(joined.includes('\x1b[2m'), 'dim SGR still has its ESC byte');
    assert.doesNotMatch(joined, /(^|[^\x1b])\[(?:[0-9;]+)m/, 'no literal SGR text is left on screen');
    assert.ok(wrapped.every((line) => !line.includes('\n')));
    const boxed = box([C.dim('  HF_TOKEN not set')], { title: 'doctor', w: 40 });
    assert.ok(boxed.includes('\x1b[2m'), 'box content keeps colour');
    assert.doesNotMatch(boxed, /(^|[^\x1b])\[(?:[0-9;]+)m/, 'box has no literal SGR codes');
  });
  it('wraps on word boundaries', () => {
    assert.deepEqual(wrap('one two three four', 7), ['one two', 'three', 'four']);
  });

  it('preserves blank lines and existing newlines', () => {
    assert.deepEqual(wrap('first para\n\nsecond para', 80), ['first para', '', 'second para']);
  });

  it('keeps an over-long single word whole', () => {
    assert.deepEqual(wrap('averyverylongword', 5), ['averyverylongword']);
  });

  it('handles empty input', () => {
    assert.deepEqual(wrap('', 10), ['']);
  });
});

describe('box / banner', () => {
  it('draws a rounded box with aligned borders', () => {
    const out = box(['hello', 'a longer line here'], { title: 'T', w: 44 });
    const lines = out.split('\n');
    assert.equal(lines.length, 4); // head, 2 body, foot
    for (const line of lines) assert.equal(visible(line), 44);
    assert.match(strip(lines[0]), /^╭─ T ─+╮$/);
    assert.match(strip(lines[3]), /^╰─+╯$/);
    assert.match(lines[1], /hello/);
  });

  it('draws a title-less box', () => {
    const out = box(['x'], { w: 44 });
    assert.match(strip(out.split('\n')[0]), /^╭─+╮$/);
  });

  it('clips a line longer than the box instead of breaking alignment', () => {
    const out = box(['x'.repeat(100)], { w: 44 });
    for (const line of out.split('\n')) assert.equal(visible(line), 44);
  });

  it('banner shows model, source, cwd, and the free tag', () => {
    const out = banner({ cwd: '/home/user/projects/app', model: 'horde/llama', source: 'gateway', free: true });
    assert.match(out, /termux-code/);
    assert.match(out, /horde\/llama/);
    assert.match(out, /gateway/);
    assert.match(out, /\/home\/user\/projects\/app/);
    assert.match(strip(out), /free/);
    const paid = banner({ cwd: '/x', model: 'm', source: 's', free: false });
    assert.doesNotMatch(strip(paid), /free/);
  });
});

describe('toolHeader / toolResult', () => {
  it('toolHeader shows the name and its identifying argument', () => {
    const h = toolHeader('read_file', 'src/app.js');
    assert.match(strip(h), /⏺ read_file\(src\/app\.js\)/);
    assert.match(strip(toolHeader('bash')), /⏺ bash$/);
  });

  it('toolResult shows the first rows under a ⎿ tree', () => {
    const out = toolResult('line one\nline two\nline three');
    const lines = out.split('\n');
    assert.equal(lines.length, 3);
    assert.match(strip(lines[0]), /⎿.*line one/);
    assert.match(strip(lines[1]), /line two/);
  });

  it('toolResult collapses long output to a line count', () => {
    const text = Array.from({ length: 20 }, (_, i) => `row ${i}`).join('\n');
    const out = toolResult(text);
    assert.match(out, /… \+16 more lines/);
    assert.equal(out.split('\n').length, 5); // 4 rows + the count line
  });

  it('toolResult honours a custom max', () => {
    const out = toolResult('a\nb\nc\nd', { max: 2 });
    assert.match(out, /… \+2 more lines/);
  });

  it('toolResult tints failures red and successes dim', () => {
    assert.match(toolResult('boom', { ok: false }), /\x1b\[38;5;174m/);
    assert.match(toolResult('ok', { ok: true }), /\x1b\[2m/);
  });

  it('toolResult skips blank lines and expands tabs', () => {
    const out = toolResult('a\n\n\tb');
    assert.match(out, /a/);
    assert.match(out, /  b/);
    assert.equal(out.split('\n').length, 2);
  });
});

describe('spinner', () => {
  it('is a no-op when stderr is not a TTY', () => {
    // In the test runner stderr is piped, so the spinner must not write.
    const s = spinner('Thinking');
    assert.equal(typeof s.stop, 'function');
    assert.doesNotThrow(() => s.stop());
  });
});

describe('pick (non-TTY fallback)', () => {
  const items = [
    { label: 'Model A', meta: 'fast, free' },
    { label: 'Model B', meta: 'slow, smart', badge: 'pinned' },
    { label: 'Model C' },
  ];

  it('returns the picked index for a valid number', async () => {
    const n = await pick(items, { title: 'Pick a model', ask: async () => '2' });
    assert.equal(n, 1);
  });

  it('returns null on an empty answer (keep current)', async () => {
    assert.equal(await pick(items, { ask: async () => '' }), null);
    assert.equal(await pick(items, { ask: async () => '   ' }), null);
  });

  it('returns null for out-of-range or non-numeric answers', async () => {
    assert.equal(await pick(items, { ask: async () => '99' }), null);
    assert.equal(await pick(items, { ask: async () => '0' }), null);
    assert.equal(await pick(items, { ask: async () => 'abc' }), null);
  });

  it('returns null with no ask function when stdin is not a TTY', async () => {
    assert.equal(await pick(items, {}), null);
  });

  it('honours the current marker without crashing', async () => {
    const n = await pick(items, { current: 1, ask: async () => '3' });
    assert.equal(n, 2);
  });
});

describe('renderMarkdown', () => {
  const plain = (s) => strip(s);

  it('drops ** and ` markers and keeps the words', () => {
    const out = renderMarkdown('Use `npm test` when **everything** is staged.', 60);
    assert.equal(plain(out), 'Use npm test when everything is staged.');
    assert.ok(out.includes('\x1b[38;5;110m'), 'inline code is styled');
    assert.ok(out.includes('\x1b[1m'), 'bold is styled');
  });

  it('keeps a fenced block exactly as written, fence lines gone', () => {
    const out = renderMarkdown('before\n```js\nconst a = 1;\n  indented();\n```\nafter', 40);
    assert.doesNotMatch(plain(out), /```/);
    assert.match(plain(out), /^ {4}indented\(\);$/m);
    assert.match(plain(out), /before/);
    assert.match(plain(out), /after/);
  });

  it('turns list markers into a phone-sized bullet, keeping numbers', () => {
    const out = plain(renderMarkdown('- one\n- two\n1. first\n2. second', 40));
    assert.match(out, /^• one$/m);
    assert.match(out, /^1\. first$/m);
  });

  it('styles headings and wraps prose inside the width', () => {
    const out = renderMarkdown('# Plan\n' + 'word '.repeat(30), 30);
    assert.match(plain(out), /^Plan$/m);
    for (const line of plain(out).split('\n')) assert.ok(line.length <= 30, line);
  });

  it('closes every style it opens, line by line, so colour cannot bleed', () => {
    const out = renderMarkdown('a **bold** line\n`code` next\n# heading', 40);
    for (const line of out.split('\n')) {
      let open = 0;
      for (const m of line.matchAll(/\x1b\[[0-9;]*m/g)) open += m[0] === '\x1b[0m' ? -1 : 1;
      assert.equal(open, 0, JSON.stringify(line));
    }
  });

  it('leaves an empty or blank answer empty', () => {
    assert.equal(renderMarkdown(''), '');
    assert.equal(renderMarkdown('   \n\n'), '');
  });

  it('splits inline markup into styled segments', () => {
    const segs = inlineSegments('a **b** c');
    assert.deepEqual(segs.map((s) => s.text), ['a ', 'b', ' c']);
    assert.equal(segs[1].style, C.bold);
  });
});

describe('colours', () => {
  it('every colour helper wraps in escapes and resets', () => {
    for (const [name, fn] of Object.entries(C)) {
      const out = fn('x');
      assert.ok(out.startsWith('\x1b['), name);
      assert.ok(out.endsWith('\x1b[0m'), name);
      assert.equal(visible(out), 1, name);
    }
  });
});

describe('compact phone UI', () => {
  it('banner is at most 5 lines and names auto-approve when on', () => {
    const out = banner({ cwd: 'app', model: 'm', source: 'direct', free: true, autoApprove: true });
    assert.ok(out.split('\n').length <= 5, out);
    assert.match(strip(out), /auto-approve on/);
    assert.doesNotMatch(strip(banner({ cwd: 'app', model: 'm', source: 's' })), /auto-approve/);
  });

  it('helpLines wraps descriptions instead of clipping at 44 columns', () => {
    const lines = helpLines(
      [{ title: 'Start', items: [['/diff [--stat]', 'show pending changes for this session and the working tree']] }],
      44,
    ).map(strip);
    assert.ok(lines.every((l) => l.length <= 44), lines.join('\n'));
    assert.match(lines.join(' '), /working tree/);
    assert.match(lines[0], /Start/);
  });

  it('toolResult keeps more rows for failures than successes', () => {
    const text = Array.from({ length: 20 }, (_, i) => `row ${i}`).join('\n');
    assert.equal(toolResult(text, { ok: true }).split('\n').length, 5);
    assert.equal(toolResult(text, { ok: false }).split('\n').length, 9);
  });

  it('boxes wrap long text instead of clipping it with an ellipsis', () => {
    const sentence = 'provider unavailable because the pinned route returned HTTP 403 from the edge and the cause is at the end';
    const out = box([sentence], { w: 40 });
    for (const line of out.split('\n')) assert.ok(visible(line) <= 40, line);
    const flat = strip(out).replace(/[│\s]+/g, ' ');
    assert.match(flat, /the cause is at the end/);
    assert.doesNotMatch(flat, /…/);
  });

  it('help never splits an argument token like <name> and keeps a gap in wide mode', () => {
    const groups = [{ title: 'Start', items: [
      ['/verify [on|off|status|<cmd>]', 'auto-check changes with the project tests'],
      ['/session <n|id>', 'resume a saved session by number or id'],
    ] }];
    for (const cols of [40, 100]) {
      const lines = helpLines(groups, cols).map(strip);
      assert.ok(lines.every((l) => l.length <= cols), lines.join('\n'));
      const joined = lines.join('\n');
      assert.match(joined, /<cmd>/);
      assert.match(joined, /<n\|id>/);
      for (const line of lines) {
        assert.equal((line.match(/</g) || []).length, (line.match(/>/g) || []).length, `split argument token: ${line}`);
      }
    }
    const wide = helpLines(groups, 100).map(strip);
    assert.ok(wide.some((l) => /\]\s{2,}auto-check changes/.test(l)), wide.join('\n'));
  });

  it('a failed tool result wraps its cause at 40 cols instead of hiding it', () => {
    const saved = process.stdout.columns;
    try {
      process.stdout.columns = 40;
      const cause = 'exit 1: Error: ENOENT no such file or directory opening src/missing/deep/file.mjs';
      const out = toolResult(cause, { ok: false, max: 8 });
      const lines = out.split('\n');
      for (const line of lines) assert.ok(visible(line) <= 40, line);
      assert.match(strip(out).replace(/\s+/g, ' '), /src\/missing\/deep\/file\.mjs/);
    } finally {
      process.stdout.columns = saved;
    }
  });
});
