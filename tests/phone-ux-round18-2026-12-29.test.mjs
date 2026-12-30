/**
 * Round 18 phone-UX regression tests for the nine audit findings.
 * Local only: temp directories, fake TTY/input, no live provider calls.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { performance } from 'node:perf_hooks';
import { promises as fs, default as fsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as promptInput from '../lib/prompt-input.mjs';
import * as notDone from '../lib/not-done.mjs';
import * as split from '../lib/split.mjs';
import * as tui from '../lib/tui.mjs';
import * as workStatus from '../lib/work-status.mjs';
import * as rewind from '../lib/rewind.mjs';
import * as autopilot from '../lib/autopilot.mjs';
import * as cleanScreen from '../lib/clean-screen.mjs';
import { LineEditor } from '../lib/line-editor.mjs';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const stripAnsi = (s) => String(s).replace(/\x1b\[[0-9;]*[A-Za-z]/g, '');

test('round18 item1: interactive long paste is staged on disk with pinned path and outline', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'tc-r18-stage-'));
  try {
    const long = `Long paste header\n${'alpha beta gamma delta epsilon\n'.repeat(5000)}`;
    assert.ok(long.length > promptInput.BIG_PROMPT_THRESHOLD, 'fixture is over the staging threshold');
    assert.equal(typeof promptInput.stageChatPrompt, 'function', 'interactive staging helper exists');
    const staged = await promptInput.stageChatPrompt(long, root);
    assert.ok(staged, 'long interactive prompt was staged');
    assert.ok(fsSync.existsSync(path.join(root, staged.path)), 'staged file exists on disk');
    assert.equal(await fs.readFile(path.join(root, staged.path), 'utf8'), long, 'staged bytes match the paste');
    assert.ok(staged.outlinePath && fsSync.existsSync(path.join(root, staged.outlinePath)), 'outline file exists');
    assert.match(staged.notice, /saved/i);
    assert.ok(staged.notice.includes(staged.path), 'notice names the saved path');
    assert.ok(staged.reference.includes(staged.path), 'model reference carries the pinned path');
    assert.ok(staged.reference.includes(staged.outlinePath), 'model reference carries the outline');
    assert.ok(staged.workOrder.includes(staged.path), 'work order carries the pinned path');
    assert.ok(staged.workOrder.includes(staged.outlinePath), 'work order carries the outline');
    assert.equal(await promptInput.stageChatPrompt('short prompt', root), null, 'short prompt is not staged');
    const binSrc = fsSync.readFileSync(path.join(ROOT, 'bin', 'termux-code.mjs'), 'utf8');
    assert.match(binSrc, /activeBigPrompt = await stageChatPrompt\(input, root\)/, 'interactive loop stages before the turn');
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('round18 item2: unverified stop is honest, no Done claim and no type continue', () => {
  assert.equal(typeof notDone.cleanScreenNextText, 'function', 'plain next-step helper exists');
  const failed = notDone.cleanScreenNextText({ stopReason: 'verification_failed' });
  assert.match(failed, /check/i);
  assert.match(failed, /\/resume/);
  assert.doesNotMatch(failed, /continue/i);
  const line = notDone.cleanScreenNextLine({ stopReason: 'local_check_failed' });
  assert.match(line, /^Next: /);
  assert.match(line, /\/resume/);
  assert.doesNotMatch(line, /type continue/i);
  const binSrc = fsSync.readFileSync(path.join(ROOT, 'bin', 'termux-code.mjs'), 'utf8');
  assert.doesNotMatch(binSrc, /Done: what landed is saved/);
  assert.match(binSrc, /Not done yet: \$\{leftText\} · next: \$\{cleanScreenNextText\(metrics\)\}/);
});

test('round18 item3: /split keeps prompt verbatim and uses the full brief with its real size', async () => {
  const parsed = split.parseSplitCommand('/split together fix "team" separate\nsecond line');
  assert.equal(parsed.action, 'open');
  assert.equal(parsed.together, true);
  assert.equal(parsed.prompt, 'fix "team" separate\nsecond line', 'quotes and newline survive after leading option');
  const plain = split.parseSplitCommand('/split fix line one\nseparate "quoted" together');
  assert.equal(plain.together, null, 'words inside the prompt are not flags');
  assert.equal(plain.prompt, 'fix line one\nseparate "quoted" together');
  const pinned = split.parseSplitCommand('/split --model dolphin-4 build "the page"\ncarefully');
  assert.equal(pinned.modelPin, 'dolphin-4');
  assert.equal(pinned.prompt, 'build "the page"\ncarefully');

  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'tc-r18-team-'));
  try {
    const longBrief = `Keep every detail.\n${'line "quoted" and separate words\n'.repeat(79)}line "quoted" and separate words`;
    const team = await split.createTeam(root, { brief: longBrief, seats: [1, 2] });
    assert.equal(team.brief, longBrief, 'full brief is stored, not cut at 1000 chars');
    assert.equal(split.teamBriefSize(team), [...longBrief].length);
    const board = split.formatTeamBoard(team).join('\n');
    assert.match(board, new RegExp(`${[...longBrief].length} chars`), 'board shows the real brief size');
    assert.ok(!board.includes(longBrief), 'board does not dump the whole 2500+ char brief');
    const forModel = split.teamBriefFor(team, 1);
    assert.ok(forModel.includes(longBrief), 'model brief keeps the full text');
    assert.match(forModel, new RegExp(`${[...longBrief].length} chars`));
    assert.equal(typeof split.formatTeamBriefLine, 'function');
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('round18 item4: fenced code wraps at 40 columns and the model picker box stays aligned', async () => {
  const codeLine = 'const result = await processEverything(alpha, beta, gamma, delta, epsilon, zeta);';
  assert.ok(codeLine.length > 80);
  const rendered = tui.renderMarkdown(`before\n\`\`\`js\n${codeLine}\n  indented();\n\`\`\`\nafter`, 40);
  const plainLines = rendered.split('\n').map((l) => l.replace(/\x1b\[[0-9;]*m/g, ''));
  assert.ok(plainLines.length > 6, 'long code line produced wrapped continuation rows');
  for (const line of plainLines) assert.ok(tui.visible(line) <= 40, `line over 40 cols: ${JSON.stringify(line)}`);
  assert.ok(plainLines.some((l) => /^ {6}\S/.test(l)), 'continuation row keeps an indent');
  assert.ok(plainLines.some((l) => /indented\(\);/.test(l)), 'short code indentation is preserved');

  // TTY picker at 40 columns: every border/body row must stay exactly 40 wide.
  const stdin = process.stdin;
  const stdout = process.stdout;
  const saved = {
    isTTY: Object.getOwnPropertyDescriptor(stdin, 'isTTY'),
    stdinOn: stdin.on,
    stdinRemove: stdin.removeListener,
    stdinSetRaw: stdin.setRawMode,
    stdinResume: stdin.resume,
    stdinPause: stdin.pause,
    stdoutWrite: stdout.write,
    columns: stdout.columns,
  };
  const captured = [];
  let handler = null;
  try {
    Object.defineProperty(stdin, 'isTTY', { value: true, configurable: true });
    stdin.on = (event, fn) => { if (event === 'data') handler = fn; return stdin; };
    stdin.removeListener = () => stdin;
    stdin.setRawMode = () => {};
    stdin.resume = () => {};
    stdin.pause = () => {};
    stdout.columns = 40;
    stdout.write = (chunk) => { captured.push(String(chunk)); return true; };
    const picking = tui.pick([
      { label: 'GLM-Steam-320B-A18B-v2-3.14bpw-h6-sc-exl3', meta: 'horde · gateway · tools · reasoning · 128k ctx', badge: 'pinned · fast' },
    ], { title: 'models (1) — choose a route', current: 0 });
    assert.ok(handler, 'picker painted and attached a key handler');
    handler('\r');
    const chosen = await picking;
    assert.equal(chosen, 0);
    const frames = captured.join('').split(/\x1b\[[0-9]+A\x1b\[0J/).join('\n');
    const boxRows = stripAnsi(frames).split('\n').filter((l) => /^[╭│╰]/.test(l) && /[╮│╯]$/.test(l));
    assert.ok(boxRows.length >= 3, 'picker box painted');
    for (const row of boxRows) assert.equal(tui.visible(row), 40, `box row not 40 cols: ${JSON.stringify(row)}`);
  } finally {
    if (saved.isTTY) Object.defineProperty(stdin, 'isTTY', saved.isTTY);
    else delete stdin.isTTY;
    stdin.on = saved.stdinOn;
    stdin.removeListener = saved.stdinRemove;
    stdin.setRawMode = saved.stdinSetRaw;
    stdin.resume = saved.stdinResume;
    stdin.pause = saved.stdinPause;
    stdout.write = saved.stdoutWrite;
    stdout.columns = saved.columns;
  }
});

test('round18 item5: compact wait line shows elapsed and switch state and fits 40 columns', () => {
  let now = 0;
  const ws = workStatus.createWorkStatus({ stallMs: 90_000, now: () => now });
  ws.beginStep({ step: 1, budget: 3 });
  now = 12_000;
  ws.working('reading src/app.mjs');
  const working = workStatus.compactWorkStatusLines(ws.snapshot())[0];
  assert.match(working, /12s/);
  assert.ok(working.length <= 38, `compact line fits 38 cols + 2 indent: ${JSON.stringify(working)}`);
  assert.ok(('  ' + working).length <= 40);

  ws.switching('switching route');
  now = 13_000;
  const switched = workStatus.compactWorkStatusLines(ws.snapshot())[0];
  assert.match(switched, /13s/);
  assert.match(switched, /route switched/i);
  assert.ok(('  ' + switched).length <= 40, `switched line fits 40 cols: ${JSON.stringify(switched)}`);

  const stalled = workStatus.compactWorkStatusLines({ state: 'stalled', totalElapsedMs: 120_000, switchInMs: 45_000, activity: 'x' })[0];
  assert.match(stalled, /120s/);
  assert.match(stalled, /switch in 45s/);
  assert.match(stalled, /Stalled/i);
  assert.ok(('  ' + stalled).length <= 40);
});

test('round18 item6: /rewind picker is a short numbered list and wrong numbers do not fall back', () => {
  assert.equal(typeof rewind.formatRewindPicker, 'function');
  assert.equal(typeof rewind.resolveRewindPick, 'function');
  const manifests = [
    { id: 'cp-a', turn: 5, module: 'src/very/long/module/path/that/keeps/going.mjs', files: [{ path: 'a' }, { path: 'b' }] },
    { id: 'cp-b', turn: 9, module: 'src/b.mjs', files: [{ path: 'b' }] },
    { id: 'cp-c', turn: 2, module: 'notes.txt', files: [] },
  ];
  const picker = rewind.formatRewindPicker(manifests);
  assert.equal(picker.length, 3);
  for (const line of picker) {
    assert.match(line, /^\d+\) /);
    assert.ok(line.length <= 40, `picker line over 40 cols: ${JSON.stringify(line)}`);
  }
  assert.match(picker.join('\n'), /^5\)/m);
  assert.match(picker.join('\n'), /^9\)/m);
  assert.match(picker.join('\n'), /^2\)/m);
  assert.equal(rewind.resolveRewindPick(manifests, '9').id, 'cp-b', 'turn number resolves');
  assert.equal(rewind.resolveRewindPick(manifests, 'cp-a').id, 'cp-a', 'id resolves');
  assert.equal(rewind.resolveRewindPick(manifests, '1'), null, 'list index 1 is not silently used as a turn');
  assert.equal(rewind.resolveRewindPick(manifests, '0'), null);
  const binSrc = fsSync.readFileSync(path.join(ROOT, 'bin', 'termux-code.mjs'), 'utf8');
  assert.doesNotMatch(binSrc, /manifests\[n - 1\]/, 'no list-index fallback remains');
  assert.match(binSrc, /formatRewindPicker\(manifests/);
});

test('round18 item7: /loop accepts word and compact durations and keeps the goal verbatim', () => {
  assert.equal(autopilot.parseDuration('30 minutes'), 30 * 60_000);
  assert.equal(autopilot.parseDuration('30min'), 30 * 60_000);
  assert.equal(autopilot.parseDuration('1 hour'), 60 * 60_000);
  assert.equal(autopilot.parseDuration('1h'), 60 * 60_000);
  assert.equal(autopilot.parseDuration('90s'), 90_000);
  assert.equal(autopilot.parseDuration('1h30m'), 90 * 60_000);
  assert.equal(typeof autopilot.parseLoopCommand, 'function');
  const loop = autopilot.parseLoopCommand('30 minutes fix tests\nplus "quoted" words');
  assert.equal(loop.budgetMs, 30 * 60_000);
  assert.equal(loop.objective, 'fix tests\nplus "quoted" words', 'goal after duration is verbatim');
  const hourOnly = autopilot.parseLoopCommand('1 hour');
  assert.equal(hourOnly.budgetMs, 60 * 60_000, '1 hour is one hour, not one minute');
  assert.equal(hourOnly.objective, '', 'duration words are not left as the goal');
  const compact = autopilot.parseLoopCommand('1h fix build');
  assert.equal(compact.budgetMs, 3_600_000);
  assert.equal(compact.objective, 'fix build');
  const binSrc = fsSync.readFileSync(path.join(ROOT, 'bin', 'termux-code.mjs'), 'utf8');
  assert.match(binSrc, /parseLoopCommand\(input\.slice\('\/loop'\.length\)\)/);
});

test('round18 item8: no-answer line dedupes step, shortens routes and wraps to 40 columns', () => {
  assert.equal(typeof cleanScreen.shortRouteLabel, 'function');
  const line = cleanScreen.noAnswerProgressLine({
    routes: [
      { route: 'horde/GLM-Steam-320B-A18B-v2-3.14bpw-h6-sc-exl3', kind: 'timeout' },
      { route: 'abliteratedai/deepseek-v4.1-flash-abliterated', kind: 'empty reply' },
    ],
    step: 'step 2 of 5',
    file: 'src/app.mjs',
    next: 'trying the next route',
    cols: 40,
  });
  const rows = line.split('\n');
  assert.ok(rows.length > 1, 'line wraps at 40 columns');
  for (const row of rows) assert.ok(row.length <= 40, `row over 40 cols: ${JSON.stringify(row)}`);
  const joined = rows.join(' ');
  assert.doesNotMatch(joined, /step step/i);
  assert.match(joined, /step 2 of 5/);
  assert.doesNotMatch(joined, /GLM-Steam-320B-A18B/);
  assert.doesNotMatch(joined, /deepseek-v4\.1-flash-abliterated/);
  assert.match(joined, /GLM Steam/);
  assert.match(joined, /DeepSeek Flash/);
  assert.match(cleanScreen.shortRouteLabel('horde/slow'), /^horde\/slow$/);
});

test('round18 item9: typing after a 100k paste reuses chunks and stays fast', () => {
  const input = new EventEmitter();
  input.setRawMode = () => {};
  input.resume = () => {};
  input.pause = () => {};
  const output = { columns: 80, isTTY: false, write: () => {}, on: () => {}, removeListener: () => {} };
  const editor = new LineEditor({ input, output, maxLines: 8 });
  try {
    editor.question('> ', () => {});
    const paste = 'alpha beta gamma delta epsilon '.repeat(3500);
    assert.ok(paste.length > 100_000);
    editor.insert(paste);
    editor.render();
    assert.ok(Array.isArray(editor.chunkCache), 'line chunks are cached per logical line');
    const firstChunkBefore = editor.chunkCache[0].chunks[0];
    const chunksBefore = editor.chunkCache[0].chunks.length;
    assert.ok(chunksBefore > 100);
    editor.chunkCache[0].chunks[0] = { ...firstChunkBefore, marker: 'original' };
    const marker = editor.chunkCache[0].chunks[0];
    const started = performance.now();
    for (let i = 0; i < 20; i++) editor.handle('x');
    const elapsed = performance.now() - started;
    assert.equal(editor.text, paste + 'x'.repeat(20), 'every key landed at the end');
    assert.equal(editor.chunkCache[0].chunks[0], marker, 'typing at the end does not re-chunk the head');
    assert.ok(elapsed < 300, `20 keys after a 100k paste took ${elapsed.toFixed(1)}ms`);
  } finally {
    editor.close();
  }
});
