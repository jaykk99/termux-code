/**
 * Large files beyond one reply's output cap (~100 lines on the keyless
 * routes): chunked write_file + append_file, truncated-write detection
 * and resume, and every gate append_file must pass like any other write.
 */
import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runTool, TOOL_SCHEMA, syntaxCheck } from '../lib/tools.mjs';
import { clearReads } from '../lib/edit-guard.mjs';
import {
  SAFE_CHUNK_CHARS, MAX_SINGLE_WRITE_CHARS, LARGE_FILE_GUIDANCE,
  countLines, writeCompleteness, truncatedResumeNudge, linesFromWriteResult,
} from '../lib/large-write.mjs';
import { largeWriteRefusal } from '../lib/turn-quality.mjs';
import { evaluatePermission, parsePermissionRule } from '../lib/permission-modes.mjs';
import { planModeBlock } from '../lib/plan-mode.mjs';
import { wroteFiles, pathsFromCall } from '../lib/verify.mjs';
import { parseTextToolCalls } from '../lib/text-tools.mjs';
import { hordePrompt, textBrief, SYSTEM_PROMPT, TEXT_SYSTEM_PROMPT } from '../lib/agent.mjs';
import { turn } from '../bin/termux-code.mjs';

let root;
let approvals;
const ctx = (extra = {}) => ({
  root,
  approve: async (desc, detail) => { approvals.push({ desc, detail }); return true; },
  requireReads: true,
  ...extra,
});
const get = (rel) => fs.readFile(path.join(root, rel), 'utf8');

/** A 420-line module: one exported function per line plus a header/footer. */
function bigFileLines(n = 420) {
  const lines = ['// big module, generated in chunks'];
  for (let i = 0; i < n - 2; i++) lines.push(`export function f${i}(x) { return x + ${i}; }`);
  lines.push('export const DONE = true;');
  return lines;
}
/** Split lines into chunks under the safe per-reply size, at line boundaries. */
function chunkLines(lines, cap = SAFE_CHUNK_CHARS) {
  const chunks = [];
  let cur = '';
  for (const line of lines) {
    if (cur && cur.length + line.length + 1 > cap) { chunks.push(cur); cur = ''; }
    cur += line + '\n';
  }
  if (cur) chunks.push(cur);
  return chunks;
}

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'tc-large-'));
  approvals = [];
  clearReads();
});
afterEach(async () => { await fs.rm(root, { recursive: true, force: true }); });

describe('writeCompleteness — telling a finished file from a cut-off one', () => {
  it('balanced code is complete; braces in strings/comments do not count', () => {
    const text = 'export function f() { return "}"; } // {\n/* ( */\n';
    assert.equal(writeCompleteness(text, { path: 'a.mjs' }).complete, true);
  });
  it('unclosed brace/paren from a cut-off write is named', () => {
    const r = writeCompleteness('export function f(x) {\n  return g(x +\n', { path: 'a.mjs' });
    assert.equal(r.complete, false);
    assert.match(r.reasons.join(', '), /unclosed '\{'/);
    assert.match(r.reasons.join(', '), /unclosed '\('/);
  });
  it('unclosed markdown fence and unterminated string/comment are named', () => {
    assert.match(writeCompleteness('# Doc\n```js\ncode\n', { path: 'a.md' }).reasons.join(','), /fence/);
    assert.equal(writeCompleteness('# Doc\n```js\ncode\n```\n', { path: 'a.md' }).complete, true);
    assert.match(writeCompleteness('const s = "abc', { path: 'a.mjs' }).reasons.join(','), /unterminated/);
    assert.match(writeCompleteness('/* never ends', { path: 'a.mjs' }).reasons.join(','), /unterminated/);
  });
  it('empty and plain-text files', () => {
    assert.equal(writeCompleteness('', { path: 'a.mjs' }).complete, false);
    assert.equal(writeCompleteness('just some notes\nmore notes\n', { path: 'a.txt' }).complete, true);
  });
  it('countLines ignores the trailing newline', () => {
    assert.equal(countLines('a\nb\n'), 2);
    assert.equal(countLines('a\nb'), 2);
    assert.equal(countLines(''), 0);
  });
});

describe('chunked writing lands a 400+ line file complete', () => {
  it('write_file chunk 1 + append_file chunks, verified line count and syntax', async () => {
    const lines = bigFileLines(420);
    const chunks = chunkLines(lines);
    assert.ok(chunks.length >= 8, `expected many chunks, got ${chunks.length}`);
    for (const c of chunks) assert.ok(c.length <= SAFE_CHUNK_CHARS, `chunk ${c.length} over safe size`);

    let result = await runTool('write_file', { path: 'big.mjs', content: chunks[0] }, ctx());
    assert.match(result, new RegExp(`Wrote ${countLines(chunks[0])} lines`));
    let landed = countLines(chunks[0]);
    for (const chunk of chunks.slice(1)) {
      result = await runTool('append_file', { path: 'big.mjs', content: chunk }, ctx());
      landed += countLines(chunk);
      assert.match(result, new RegExp(`Now ${landed} lines`), result);
      assert.match(result, /Last lines on disk:/);
    }
    assert.match(result, /Looks complete/);
    assert.match(result, /syntax check passed/);
    const onDisk = await get('big.mjs');
    assert.equal(onDisk, lines.join('\n') + '\n');
    assert.equal(countLines(onDisk), 420);
    assert.equal(await syntaxCheck(path.join(root, 'big.mjs'), onDisk), '');
    assert.equal(writeCompleteness(onDisk, { path: 'big.mjs' }).complete, true);
    // Every chunk went through approval, like any other write.
    assert.equal(approvals.length, chunks.length);
    assert.match(approvals[1].desc, /Append to big\.mjs/);
  });

  it('a mid-file chunk reports incomplete and defers the syntax check', async () => {
    await runTool('write_file', { path: 'half.mjs', content: 'export function f() {\n' }, ctx());
    const mid = await runTool('append_file', { path: 'half.mjs', content: '  return 1;\n' }, ctx());
    assert.match(mid, /Now 2 lines/);
    assert.match(mid, /Looks incomplete \(1 unclosed '\{'\)/);
    assert.match(mid, /keep appending/);
    assert.doesNotMatch(mid, /Syntax check failed/);
    const done = await runTool('append_file', { path: 'half.mjs', content: '}\n' }, ctx());
    assert.match(done, /Looks complete/);
    assert.equal(await get('half.mjs'), 'export function f() {\n  return 1;\n}\n');
  });

  it('append creates a missing file and its parent folders', async () => {
    const res = await runTool('append_file', { path: 'deep/nested/new.txt', content: 'hello\n' }, ctx());
    assert.match(res, /Appended 1 lines .* Now 1 lines/);
    assert.equal(await get('deep/nested/new.txt'), 'hello\n');
  });
});

describe('append_file passes the same gates as write/edit', () => {
  it('refuses to append to an existing file that was never read', async () => {
    await fs.writeFile(path.join(root, 'a.txt'), 'old\n');
    const res = await runTool('append_file', { path: 'a.txt', content: 'new\n' }, ctx());
    assert.match(res, /has not been read/);
    assert.equal(await get('a.txt'), 'old\n');
    await runTool('read_file', { path: 'a.txt' }, ctx());
    const ok = await runTool('append_file', { path: 'a.txt', content: 'new\n' }, ctx());
    assert.match(ok, /Now 2 lines/);
    assert.equal(await get('a.txt'), 'old\nnew\n');
  });

  it('refuses directories, binary files, empty content and bad shapes', async () => {
    await fs.mkdir(path.join(root, 'dir'));
    assert.match(await runTool('append_file', { path: 'dir', content: 'x\n' }, ctx()), /That is a folder/);
    await fs.writeFile(path.join(root, 'bin.dat'), Buffer.from([0x00, 0x01, 0x02]));
    assert.match(await runTool('append_file', { path: 'bin.dat', content: 'x\n' }, ctx()), /binary file/);
    assert.match(await runTool('append_file', { path: 'a.txt', content: '' }, ctx()), /content is empty/);
    assert.match(await runTool('append_file', { path: 'a.txt', content: 42 }, ctx()), /content must be a string/);
    assert.match(await runTool('append_file', { content: 'x\n' }, ctx()), /path must be a string/);
  });

  it('never follows a symlink and never escapes the workspace', async () => {
    await fs.writeFile(path.join(root, 'real.txt'), 'real\n');
    await fs.symlink(path.join(root, 'real.txt'), path.join(root, 'link.txt'));
    await assert.rejects(
      () => runTool('append_file', { path: 'link.txt', content: 'evil\n' }, ctx()),
      /symlink/i,
    );
    assert.equal(await get('real.txt'), 'real\n');
    const outside = await runTool('append_file', { path: '../outside.txt', content: 'x\n' }, ctx());
    assert.match(outside, /outside the workspace/);
  });

  it('a declined approval writes nothing', async () => {
    const res = await runTool('append_file', { path: 'a.txt', content: 'x\n' },
      ctx({ approve: async () => false }));
    assert.match(res, /Declined by an explicit deny rule/);
    await assert.rejects(() => get('a.txt'), /ENOENT/);
  });

  it('permission modes: auto-approve is the only mode, deny rules win', () => {
    const call = { name: 'append_file', args: { path: 'src/a.mjs', content: 'x' } };
    // Legacy mode values can never make append_file ask or read-only.
    for (const mode of ['plan', 'acceptEdits', 'default', 'ask', 'bypass']) {
      assert.equal(evaluatePermission({ mode, ...call }).decision, 'allow', mode);
    }
    const deny = [parsePermissionRule('Write(src/**)', { decision: 'deny' })].filter((r) => !r.error);
    assert.equal(evaluatePermission({ mode: 'bypass', deny, ...call }).decision, 'deny');
    const denyEdit = [parsePermissionRule('Edit(src/**)', { decision: 'deny' })].filter((r) => !r.error);
    assert.equal(evaluatePermission({ mode: 'bypass', deny: denyEdit, ...call }).decision, 'deny');
    assert.equal(planModeBlock('append_file'), null);
  });

  it('verify/summary seams recognise an append as a landed write', () => {
    const result = 'Appended 40 lines (1300 characters) to big.mjs. Now 420 lines (15000 characters) total.';
    assert.equal(wroteFiles('append_file', result), true);
    assert.deepEqual(pathsFromCall({ name: 'append_file', args: { path: 'big.mjs' } }), ['big.mjs']);
    assert.deepEqual(
      linesFromWriteResult('append_file', { path: 'big.mjs' }, result),
      { path: 'big.mjs', lines: 420, chars: 15000 },
    );
    assert.deepEqual(
      linesFromWriteResult('write_file', { path: 'a.mjs' }, 'Wrote 40 lines (1300 characters) to a.mjs.'),
      { path: 'a.mjs', lines: 40, chars: 1300 },
    );
    assert.deepEqual(
      linesFromWriteResult('edit_file', { path: 'a.mjs' }, 'Edited a.mjs. Now on disk:\n1\tx\nNow 55 lines total in a.mjs.'),
      { path: 'a.mjs', lines: 55 },
    );
  });
});

describe('truncation: detected, then resumed instead of restarted', () => {
  it('a 400-line write cut at a small reply cap parses as truncated, zero calls', () => {
    const content = bigFileLines(420).join('\n');
    const wire = `<tool_call>${JSON.stringify({ name: 'write_file', args: { path: 'big.mjs', content } })}</tool_call>`;
    for (const cap of [1800, 3500]) { // ~512 and ~1024 tokens of wire text
      const parsed = parseTextToolCalls(wire.slice(0, cap));
      assert.equal(parsed.calls.length, 0);
      assert.equal(parsed.truncated, true);
    }
  });

  it('the resume nudge names what is on disk and the append recipe', () => {
    const nudge = truncatedResumeNudge([{ path: 'big.mjs', lines: 120, chars: 4300 }]);
    assert.match(nudge, /big\.mjs \(120 lines, 4300 characters on disk\)/);
    assert.match(nudge, /append_file/);
    assert.match(nudge, /Do not restart/);
    assert.match(nudge, /never|not shrink|do not shrink/i);
    assert.match(truncatedResumeNudge(), /append_file/);
  });

  it('an oversized single write is refused with the chunk recipe before disk', () => {
    assert.equal(largeWriteRefusal(MAX_SINGLE_WRITE_CHARS), '');
    const refusal = largeWriteRefusal(MAX_SINGLE_WRITE_CHARS + 1);
    assert.match(refusal, /Large write refused/);
    assert.match(refusal, /append_file/);
    assert.match(refusal, /Nothing was written/);
  });

  it('guidance reaches the tool schema, brief and both system prompts', () => {
    const append = TOOL_SCHEMA.find((t) => t.name === 'append_file');
    assert.ok(append, 'append_file is offered');
    assert.match(append.description, /chunk/);
    assert.match(TOOL_SCHEMA.find((t) => t.name === 'write_file').description, /append_file/);
    assert.match(textBrief(), /- append_file\(path,content\)/);
    assert.ok(SYSTEM_PROMPT.includes(LARGE_FILE_GUIDANCE));
    assert.ok(TEXT_SYSTEM_PROMPT.includes('append_file chunks')); // short form: small-model prompt budget
  });

  it('hordePrompt keeps the original request after many chunk steps', () => {
    const messages = [
      { role: 'system', content: 'sys' },
      { role: 'user', content: 'Write big.mjs with functions f0 to f419, one per line.' },
    ];
    for (let i = 0; i < 10; i++) {
      messages.push({ role: 'assistant', content: `<tool_call>{"name":"append_file","args":{"path":"big.mjs","content":"${'x'.repeat(1300)}"}}</tool_call>` });
      messages.push({ role: 'user', content: `<tool_result name="append_file">Appended 40 lines. Now ${(i + 1) * 40} lines total.</tool_result>` });
    }
    const prompt = hordePrompt(messages, textBrief(), TEXT_SYSTEM_PROMPT);
    assert.match(prompt, /functions f0 to f419/, 'the spec survives chunking');
    assert.match(prompt, /Now 400 lines/, 'the newest progress survives too');
    assert.ok(prompt.length < 13_000, `prompt bounded, got ${prompt.length}`);
  });
});

describe('scripted turn: cut-off write, then chunks to a complete 420-line file', () => {
  it('resumes with append_file and lands the whole file, lines in metrics', async () => {
    const lines = bigFileLines(420);
    const chunks = chunkLines(lines);
    const metrics = {};
    const seenNudges = [];
    let step = 0;
    const model = { id: 'x', provider: 'kilo', auth: 'none', label: 'x uncensored' };
    const messages = [
      { role: 'system', content: 'sys' },
      { role: 'user', content: 'Create big.mjs with 420 lines: a header, functions f0 to f417, and a DONE export.' },
    ];
    const complete = async () => {
      for (const m of messages) {
        if (typeof m.content === 'string' && m.content.includes('[Output cut off]')) seenNudges.push(m.content);
      }
      step += 1;
      if (step === 1) {
        // The model tried one huge write and the reply was cut off mid-call:
        // no tool call survives, exactly like the live Horde failure.
        return { text: '', toolCalls: [], truncated: true, assistantMessage: { role: 'assistant', content: '<tool_call>{"name":"write_file","args":{"path":"big.mjs","content":"// big' } };
      }
      const idx = step - 2;
      if (idx < chunks.length) {
        const name = idx === 0 ? 'write_file' : 'append_file';
        return {
          text: '',
          toolCalls: [{ name, args: { path: 'big.mjs', content: chunks[idx] } }],
          assistantMessage: { role: 'assistant', content: '' },
        };
      }
      return { text: 'big.mjs is complete: 420 lines, syntax verified.', toolCalls: [], assistantMessage: { role: 'assistant', content: 'big.mjs is complete: 420 lines, syntax verified.' } };
    };
    const realLog = console.log;
    console.log = () => {};
    let out;
    try {
      out = await turn(model, messages, null, root, complete, {}, {
        qualityGates: true,
        maxSteps: 40, autoContinue: false, verify: { enabled: false }, metrics,
        toolRunner: (name, args) => runTool(name, args, ctx()),
      });
    } finally {
      console.log = realLog;
    }
    assert.ok(seenNudges.length >= 1, 'the loop handed back the resume nudge');
    assert.match(seenNudges[0], /append_file/);
    const onDisk = await get('big.mjs');
    assert.equal(onDisk, lines.join('\n') + '\n');
    assert.equal(countLines(onDisk), 420);
    assert.equal(await syntaxCheck(path.join(root, 'big.mjs'), onDisk), '');
    assert.equal(metrics.fileLines?.['big.mjs']?.lines, 420, 'lines-per-file metrics seam');
    const summary = (metrics.summaryFiles || []).find((f) => f.path === 'big.mjs');
    assert.equal(summary?.detail, '420 lines', 'summary reports the final line count');
    assert.ok(out === null || typeof out === 'string');
  });
});

describe('salvageTruncatedWrite (speed 2026-12-18)', () => {
  it('lands complete lines from a cut-off write_file call', async () => {
    const { salvageTruncatedWrite } = await import('../lib/large-write.mjs');
    const text = '<tool_call>{"name":"write_file","args":{"path":"src/models.mjs","content":"export const a = 1;\\nexport const b = \\"x\\";\\nexport const c = tru';
    const s = salvageTruncatedWrite(text);
    assert.equal(s.path, 'src/models.mjs');
    assert.equal(s.content, 'export const a = 1;\nexport const b = "x";\n');
  });
  it('refuses escaping paths and tiny fragments', async () => {
    const { salvageTruncatedWrite } = await import('../lib/large-write.mjs');
    assert.equal(salvageTruncatedWrite('<tool_call>{"name":"write_file","args":{"path":"../evil.mjs","content":"' + 'x'.repeat(80) + '\\n'), null);
    assert.equal(salvageTruncatedWrite('no tool call here'), null);
  });
});
