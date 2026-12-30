import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { LineEditor } from '../lib/line-editor.mjs';

function harness() {
  const input = new EventEmitter();
  input.isTTY = true;
  input.setRawMode = () => {};
  input.resume = () => {};
  input.pause = () => {};
  const output = new EventEmitter();
  output.isTTY = true;
  output.columns = 80;
  output.rows = 24;
  output.chunks = [];
  output.write = (s) => { output.chunks.push(String(s)); return true; };
  return { input, output };
}

function question(editor, prompt = '> ') {
  return new Promise((resolve) => editor.question(prompt, resolve));
}

function type(input, text) {
  input.emit('data', Buffer.from(text));
}

test('submits a line and stores it in history', async () => {
  const { input, output } = harness();
  const editor = new LineEditor({ input, output });
  try {
    const answer = question(editor);
    type(input, 'hello');
    type(input, '\r');
    assert.equal(await answer, 'hello');
    assert.deepEqual(editor.history, ['hello']);
  } finally {
    editor.close();
  }
});

test('a trailing backslash and Shift+Enter insert a newline', async () => {
  const { input, output } = harness();
  const editor = new LineEditor({ input, output });
  try {
    const answer = question(editor);
    type(input, 'first\\');
    type(input, '\r');
    type(input, 'second');
    type(input, '\x1b[13;2u');
    type(input, 'third\r');
    assert.equal(await answer, 'first\nsecond\nthird');
  } finally {
    editor.close();
  }
});

test('bracketed and plain pastes never submit per line', async () => {
  const { input, output } = harness();
  const editor = new LineEditor({ input, output });
  try {
    const answer = question(editor);
    type(input, '\x1b[200~alpha\nbeta\r\ngamma\x1b[201~');
    type(input, '\r');
    assert.equal(await answer, 'alpha\nbeta\ngamma');

    const split = question(editor);
    type(input, '\x1b[200~alpha\n');
    type(input, 'beta\x1b[201~');
    type(input, '\r');
    assert.equal(await split, 'alpha\nbeta');

    const plain = question(editor);
    type(input, 'one\ntwo\nthree');
    type(input, '\r');
    assert.equal(await plain, 'one\ntwo\nthree');
  } finally {
    editor.close();
  }
});

test('history walks only from the first/last visual line', async () => {
  const { input, output } = harness();
  const editor = new LineEditor({ input, output, history: ['older'] });
  try {
    const first = question(editor);
    type(input, '\x1b[A');
    type(input, '\r');
    assert.equal(await first, 'older');

    const multiline = question(editor);
    type(input, 'a\x1b[13;2ub');
    type(input, '\x1b[A'); // moves to the first visual line, not history
    assert.equal(editor.text, 'a\nb');
    type(input, '\x1b[A'); // now history
    assert.equal(editor.text, 'older');
    type(input, '\r');
    await multiline;
  } finally {
    editor.close();
  }
});

test('Ctrl-A / Ctrl-E / Ctrl-K / Ctrl-U edit the current line', async () => {
  const { input, output } = harness();
  const editor = new LineEditor({ input, output });
  try {
    const answer = question(editor);
    type(input, 'abc');
    type(input, '\x01'); // start
    type(input, 'X');
    type(input, '\x05'); // end
    type(input, 'Y');
    assert.equal(editor.text, 'XabcY');
    type(input, '\x15'); // kill to start: XabcY -> ''
    type(input, 'ok');
    type(input, '\x01');
    type(input, '\x0b'); // kill to end
    assert.equal(editor.text, '');
    type(input, 'done\r');
    assert.equal(await answer, 'done');
  } finally {
    editor.close();
  }
});

test('backspace repaints the prompt without touching earlier terminal output', async () => {
  const { input, output } = harness();
  const editor = new LineEditor({ input, output });
  try {
    const answer = question(editor);
    type(input, 'hello');
    output.chunks.length = 0;
    type(input, '\x7f');
    const redraw = output.chunks.join('');
    assert.equal(editor.text, 'hell');
    assert.match(redraw, /> hell/);
    assert.doesNotMatch(redraw, /\x1b\[\d*A|\x1b\[\d*J/);
    type(input, '\b\r');
    assert.equal(await answer, 'hel');
  } finally {
    editor.close();
  }
});

test('multiline redraw starts from the previous cursor row and clears only editor rows', async () => {
  const { input, output } = harness();
  const editor = new LineEditor({ input, output });
  try {
    const answer = question(editor);
    type(input, 'one\x1b[13;2utwo');
    type(input, '\x1b[A'); // move cursor to row one of the prompt
    output.chunks.length = 0;
    type(input, '\x7f');
    const redraw = output.chunks.join('');
    assert.match(redraw, /^\r\x1b\[2K/);
    assert.equal((redraw.match(/\x1b\[2K/g) || []).length, 2);
    assert.doesNotMatch(redraw, /\x1b\[0A|\x1b\[\d*J/);
    assert.equal(editor.text, 'on\ntwo');
    output.chunks.length = 0;
    type(input, '\r');
    assert.match(output.chunks.join(''), /\x1b\[1B/);
    assert.equal(await answer, 'on\ntwo');
  } finally {
    editor.close();
  }
});

test('a paste delivered in several pieces inserts each character exactly once', async () => {
  const { input, output } = harness();
  const editor = new LineEditor({ input, output });
  try {
    const answer = question(editor);
    type(input, '\x1b[200~alpha\n');
    type(input, 'beta\n');
    type(input, 'gamma\x1b[20');
    type(input, '1~!\r');
    assert.equal(await answer, 'alpha\nbeta\ngamma!');
  } finally {
    editor.close();
  }
});

test('a narrow prompt follows the end of a long line and returns to its start', async () => {
  const { input, output } = harness();
  output.columns = 24;
  const editor = new LineEditor({ input, output });
  try {
    const answer = question(editor);
    const text = 'start of a long draft with editable tail';
    type(input, text);
    const frame = output.chunks.at(-1).replace(/\x1b\[[0-9;]*[A-Za-z]/g, '');
    assert.match(frame, /editable/);
    assert.match(frame, /tail/);
    assert.doesNotMatch(frame, /‹/);
    type(input, '\x01');
    assert.match(output.chunks.at(-1), /start of a long/);
    type(input, '\x05\x7f\r');
    assert.equal(await answer, text.slice(0, -1));
  } finally {
    editor.close();
  }
});

test('UTF-8 from a phone keyboard is preserved across byte chunks', async () => {
  const { input, output } = harness();
  const editor = new LineEditor({ input, output });
  try {
    const answer = question(editor);
    const bytes = Buffer.from('café');
    input.emit('data', bytes.subarray(0, 4));
    input.emit('data', bytes.subarray(4));
    type(input, '\r');
    assert.equal(await answer, 'café');
  } finally {
    editor.close();
  }
});

for (const mode of ['question', 'queue']) {
  test('a fragmented terminal paste waits for Enter in ' + mode + ' mode', () => {
    const { input, output } = harness();
    const editor = new LineEditor({ input, output });
    const submissions = [];
    const collect = value => submissions.push(value);
    try {
      if (mode === 'question') editor.question('> ', collect);
      else editor.startQueueCapture({ onSubmit: collect });
      assert.ok(output.chunks.includes('\x1b[?2004h'));
      const body = 'first\r\n' + 'long line 😀 '.repeat(9000) + '\r\nlast\r\n';
      for (const byte of Buffer.from('\x1b[200~')) input.emit('data', Buffer.from([byte]));
      const bytes = Buffer.from(body);
      for (let i = 0; i < bytes.length; i += 997) input.emit('data', bytes.subarray(i, i + 997));
      for (const byte of Buffer.from('\x1b[201~')) input.emit('data', Buffer.from([byte]));
      assert.deepEqual(submissions, []);
      type(input, '\r');
      assert.deepEqual(submissions, [body.replaceAll('\r\n', '\n')]);
    } finally {
      editor.close();
    }
    assert.ok(output.chunks.includes('\x1b[?2004l'));
  });
}

test('typed input soft-wraps at 40 cols and keeps its first letters', async () => {
  const { input, output } = harness();
  output.columns = 40;
  const editor = new LineEditor({ input, output });
  try {
    const answer = question(editor, '❯ ');
    const text = 'Create greeting.txt in this folder with the single line: hello from termux-code.';
    output.chunks.length = 0;
    type(input, text);
    const plain = output.chunks.join('').replace(/\x1b\[[0-9;]*[A-Za-z]/g, '').replace(/\r/g, '\n');
    assert.ok(!plain.includes('‹'), 'no horizontal-scroll marker overwrites the prompt start');
    assert.ok(plain.includes('Create greeting.txt'), 'the first letters stay visible');
    assert.match(plain.replace(/\s+/g, ' '), /hello from termux-code\./, 'the tail stays visible on wrapped rows');
    type(input, '\r');
    assert.equal(await answer, text);
  } finally {
    editor.close();
  }
});

test('long status rows wrap into footer rows the editor can erase at 40 cols', async () => {
  const { input, output } = harness();
  output.columns = 40;
  const editor = new LineEditor({ input, output, gateStreams: [output] });
  try {
    editor.startQueueCapture({ onSubmit: () => {} });
    output.chunks.length = 0;
    output.write('\r\x1b[2K  Working on running check: test -s greeting.txt && echo "exists and non-empty" || echo "missing or empty"...');
    const plain = output.chunks.join('').replace(/\x1b\[[0-9;]*[A-Za-z]/g, '');
    assert.ok(plain.includes('Working on running check:'), 'status head is shown');
    assert.ok(plain.includes('missing or empty'), 'status tail is wrapped, not left as an unaccounted screen row');
    assert.ok(editor.painted >= 4, 'two wrapped status rows plus the prompt are all tracked');
    // Real narration wraps at cols-1 and sends multiple rows in one block.
    output.chunks.length = 0;
    output.write('\r\x1b[2K  Working on running check: test -s\n\r\x1b[2K  greeting.txt && echo "exists and\n\r\x1b[2K  non-empty" || echo "missing…');
    const multi = output.chunks.join('').replace(/\x1b\[[0-9;]*[A-Za-z]/g, '');
    assert.ok(multi.includes('greeting.txt && echo') && multi.includes('non-empty'), 'all real narration rows pin above the prompt');
    assert.ok(editor.painted >= 4, 'three status rows plus the prompt are tracked');
    output.chunks.length = 0;
    editor.stopQueueCapture();
    const erase = output.chunks.join('');
    assert.ok(erase.includes('\x1b[2K'), 'stop clears every wrapped footer row');
  } finally {
    editor.close();
  }
});

test('streamed output buffers partial lines, previews them, and flushes on stop', () => {
  const { input, output } = harness();
  output.columns = 40;
  const editor = new LineEditor({ input, output, gateStreams: [output] });
  try {
    editor.startQueueCapture({ onSubmit: () => {} });
    output.chunks.length = 0;
    output.write('The quick brown fox ');
    const partial = output.chunks.join('');
    assert.ok(partial.includes('The quick brown fox'), 'partial tail is previewed above the prompt');
    assert.ok(!partial.includes('The quick brown fox \n'), 'partial tail is not forced onto a new line');
    output.write('jumps over the lazy dog.\n');
    const done = output.chunks.join('');
    assert.ok(done.includes('The quick brown fox jumps over the lazy dog.\n'), 'complete line lands whole, not in rewound fragments');
    output.chunks.length = 0;
    output.write('tail without newline');
    editor.stopQueueCapture();
    assert.ok(output.chunks.join('').includes('tail without newline\n'), 'leftover tail flushes when capture stops');
  } finally {
    editor.close();
  }
});
