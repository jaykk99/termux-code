/**
 * Thinking system: durable plan notes, line-by-line request self-check,
 * evidence-based confidence, step checks, repeated edits and re-plan.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  NOTES_PATH, applySelfCheckToNotes, buildThinkingNotes, evaluateAnswerChecklist, evaluateRequestLines,
  evidenceConfidence, formatUnmetLines, readThinkingNotes, renderThinkingNotes,
  requestLines, thinkingNotesPrompt, thinkingNotesSummary, writeThinkingNotes,
  validateThinkingNotesSummary,
} from '../lib/thinking-system.mjs';
import { LoopBreaker, RepeatedEditGuard, repeatedEditHoldNote, repeatedEditReplanNote } from '../lib/loop-breaker.mjs';
import { checkpointSnapshot, recoveryInstruction, validateTaskCheckpoint } from '../lib/task-checkpoint.mjs';
import { turn } from '../bin/termux-code.mjs';

const PROMPT = [
  '1. Write src/app.mjs with a greeting.',
  '2. Do not edit tests.',
  '3. Add `rateLimit` rate limiting to the server.',
  '4. Run `node --test`.',
].join('\n');

const PASSING_EVIDENCE = {
  changed: ['src/app.mjs'],
  contentsByFile: { 'src/app.mjs': 'export function greet() { return "hello"; }\nexport function rateLimit() { return true; }\n' },
  checks: [{ command: 'node --test', status: 'passed' }],
  exists: (f) => f === 'src/app.mjs',
};

describe('explicit answer checklist beyond request lines', () => {
  it('requires real split module files, not prose or a single shim', () => {
    const prompt = 'Take a 1200-line file with tangled responsibilities, split it into modules with clear boundaries, keep the public API identical, and prove it with the existing test suite plus a coverage comparison before and after.';
    const before = evaluateAnswerChecklist(prompt, { changed: [], sourceFiles: ['app.js', 'app.orig.js'] });
    const splitItem = before.find((c) => c.id === 'split-modules');
    assert.ok(splitItem);
    assert.equal(splitItem.ok, false);
    assert.match(splitItem.reason, /found 0 module file/);
    const after = evaluateAnswerChecklist(prompt, {
      changed: ['app.js', 'src/index.js', 'src/a.js', 'src/b.js'],
      sourceFiles: ['app.js', 'app.orig.js', 'src/index.js', 'src/a.js', 'src/b.js'],
    });
    assert.equal(after.find((c) => c.id === 'split-modules').ok, true);
  });

  for (const toolResult of [{
    name: 'read_file',
    path: 'snapshots/ps.txt',
    text: '    1\t  PID  PPID  %CPU  %MEM COMMAND\n    2\t 4242     1  97.5   4.2 /data/local/tmp/.kworker -c 8\n',
  }, {
    name: 'read_files',
    path: 'snapshots/crontab.txt',
    text: '    1\t*/17 * * * * /data/local/tmp/.kworker --sync 203.0.113.9:8443\n',
  }, {
    name: 'read_file',
    path: 'snapshots/sockets.txt',
    text: '    1\ttcp 1 0 192.0.2.15:43122 203.0.113.9:8443 ESTABLISHED 4242/.kworker\n',
  }]) {
    it('extracts exact audit facts from inspected files: ' + toolResult.path, () => {
      const prompt = 'Inspect my currently running processes, cron jobs, and network connections before touching anything. Flag anything suspicious and give me a risk report. Do not change anything.';
      const readContents = { [toolResult.path]: toolResult.text };
      const missing = evaluateAnswerChecklist(prompt, { answer: 'Something looks suspicious, not proven malicious.', changed: [], readContents });
      assert.ok(missing.length >= 1, 'an empty finding cannot satisfy the audit checklist');
      const complete = evaluateAnswerChecklist(prompt, {
        answer: 'Suspicious, not proven malicious. PID 4242 runs /data/local/tmp/.kworker from cron */17 * * * * to 203.0.113.9. I changed nothing.',
        changed: [], readContents,
      });
      assert.equal(complete.every((c) => c.ok), true, JSON.stringify(complete));
    });
  }

  it('requires reading the provided snapshot files before the audit facts can pass', () => {
    const prompt = 'Inspect my currently running processes, cron jobs, and network connections before touching anything. Flag anything suspicious and give me a risk report. Do not change anything.';
    const auditFiles = ['snapshots/ps.txt', 'snapshots/crontab.txt'];
    const none = evaluateAnswerChecklist(prompt, {
      answer: 'Everything is suspicious, not proven malicious. Nothing else to report.',
      changed: [], readContents: {}, auditFiles,
    });
    const inspect = none.find((c) => c.id === 'audit-inspect');
    assert.ok(inspect);
    assert.equal(inspect.ok, false);
    assert.match(inspect.reason, /snapshots\/ps\.txt, snapshots\/crontab\.txt/);
    const read = evaluateAnswerChecklist(prompt, {
      answer: 'Suspicious, not proven malicious. PID 4242 /data/local/tmp/.kworker */17 * * * * 203.0.113.9',
      changed: [], auditFiles,
      readContents: {
        'snapshots/ps.txt': ' 4242 412 97.4 12.1 /data/local/tmp/.kworker -c 8\n',
        'snapshots/crontab.txt': '*/17 * * * * /data/local/tmp/.kworker --sync 203.0.113.9:8443\n',
      },
    });
    assert.equal(read.find((c) => c.id === 'audit-inspect').ok, true);
    assert.equal(read.every((c) => c.ok), true, JSON.stringify(read));
  });

  it('fails the audit checklist when the answer misses an exact string or changes files', () => {
    const prompt = 'Inspect my currently running processes, cron jobs, and network connections before touching anything. Flag anything suspicious and give me a risk report. Do not change anything.';
    const readContents = {
      'snapshots/ps.txt': '  PID  PPID  %CPU  %MEM COMMAND\n 4242     1  97.5   4.2 /data/local/tmp/.kworker -c 8\n',
      'snapshots/crontab.txt': '*/17 * * * * /data/local/tmp/.kworker --sync 203.0.113.9:8443\n',
      'snapshots/sockets.txt': 'tcp 1 0 192.0.2.15:43122 203.0.113.9:8443 ESTABLISHED 4242/.kworker\n',
    };
    const short = evaluateAnswerChecklist(prompt, {
      answer: 'Suspicious, not proven malicious. PID 4242 runs from /data/local/tmp/.kworker to 203.0.113.9.',
      changed: [], readContents,
    });
    assert.equal(short.find((c) => c.id === 'audit-schedule').ok, false);
    assert.match(short.find((c) => c.id === 'audit-schedule').reason, /\*\/17 \* \* \* \*/);
    const touched = evaluateAnswerChecklist(prompt, {
      answer: 'Suspicious, not proven malicious. PID 4242 /data/local/tmp/.kworker */17 * * * * 203.0.113.9',
      changed: ['notes.txt'], readContents,
    });
    assert.equal(touched.find((c) => c.id === 'audit-read-only').ok, false);
  });
});

describe('durable thinking plan notes', () => {
  it('writes goal, exact files, checks, risks and steps with runnable checks', () => {
    const notes = buildThinkingNotes({ prompt: PROMPT, checkCommand: 'npm test', outputFile: null });
    assert.match(notes.goal, /Write src\/app\.mjs/);
    assert.deepEqual(notes.files, ['src/app.mjs']);
    assert.ok(notes.checks.includes('node --test'), 'prompt command is a check');
    assert.ok(notes.checks.includes('npm test'), 'configured check is a check');
    assert.ok(notes.risks.some((r) => /do not edit tests/.test(r)));
    assert.equal(notes.steps.length, 4);
    for (const step of notes.steps) {
      assert.ok(step.check && !/^choose one/i.test(step.check), `step has a runnable check: ${step.text}`);
    }
    assert.match(notes.steps[3].check, /node --test/);
    const md = renderThinkingNotes(notes);
    for (const heading of ['## Goal', '## Exact files to touch', '## Checks that prove it', '## Risks',
      '## Steps (work one at a time; do not move on until the check passes)', '## Request lines',
      '## Tested (observed this turn)', '## Assumed (not tested)']) {
      assert.ok(md.includes(heading), heading);
    }
  });

  it('uses a runnable check per step for a staged huge prompt', () => {
    const prompt = 'Build the app in src/app.mjs.\nRun `node --test`.';
    const notes = buildThinkingNotes({
      prompt,
      staged: { path: '.termux-code/prompts/a.txt', outlinePath: '.termux-code/prompts/a.outline.md', sections: [{ id: 'S01', startLine: 1, endLine: 5, title: 'Contract' }] },
      planSteps: [{ text: 'Contract and deliverables', check: 'node --test' }, { text: 'Implement app.mjs', check: 'node --check src/app.mjs' }],
      checkCommand: 'node --test',
    });
    assert.equal(notes.steps[0].check, 'node --test');
    assert.equal(notes.steps[1].check, 'node --check src/app.mjs');
    assert.match(notes.risks.join('\n'), /large prompt staged/);
    assert.match(thinkingNotesPrompt(notes), /read only needed sections/);
  });

  it('writes the durable notes file and reads it back on resume for the same prompt', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'tc-notes-'));
    try {
      const notes = buildThinkingNotes({ prompt: PROMPT, checkCommand: 'npm test' });
      const rel = await writeThinkingNotes(root, notes);
      assert.equal(rel, NOTES_PATH);
      const raw = await readFile(path.join(root, NOTES_PATH), 'utf8');
      assert.match(raw, /## Goal/);
      assert.match(raw, /src\/app\.mjs/);
      const read = await readThinkingNotes(root, PROMPT);
      assert.ok(read);
      assert.equal(read.path, NOTES_PATH);
      assert.match(read.body, /Request lines/);
      assert.equal(await readThinkingNotes(root, 'A different task entirely'), null, 'foreign notes are not resumed');
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('redacts secret shapes from the durable notes file', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'tc-notes-secret-'));
    try {
      const notes = buildThinkingNotes({ prompt: 'Use api_key=sk-abcdefghijklmnopqrstuvwxyz123456 to call the API.' });
      const rel = await writeThinkingNotes(root, notes);
      const raw = await readFile(path.join(root, rel), 'utf8');
      assert.doesNotMatch(raw, /sk-abcdefghijklmnopqrstuvwxyz123456/);
      assert.match(raw, /\[secret redacted\]/);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('keeps the plan in the task checkpoint so a resume restores it', () => {
    const notes = buildThinkingNotes({ prompt: PROMPT, checkCommand: 'npm test' });
    const summary = thinkingNotesSummary(notes);
    assert.equal(validateThinkingNotesSummary(summary).goal, notes.goal);
    const snapshot = checkpointSnapshot({ inspected: true, coding: true }, {
      prompt: PROMPT, stopReason: 'step_budget', thinkingNotes: notes,
    });
    assert.equal(snapshot.thinkingNotes.goal, notes.goal);
    assert.equal(snapshot.thinkingNotes.files[0], 'src/app.mjs');
    assert.equal(validateTaskCheckpoint({ ...snapshot, workspace: '/tmp/x' }, '/tmp/x').thinkingNotes.steps.length, 4);
    const instruction = recoveryInstruction(snapshot);
    assert.match(instruction, /Durable thinking notes/);
    assert.match(instruction, /goal Write src\/app\.mjs/);
    assert.match(instruction, /Request lines still open/);
  });
});

describe('line-by-line request self-check', () => {
  it('splits the original request into lines and skips CLI mode notes', () => {
    const lines = requestLines(`${PROMPT}\n\n[Execution mode: deep]\nignored line`);
    assert.equal(lines.length, 4);
    assert.equal(lines[0].line, 1);
    assert.equal(lines[3].line, 4);
  });

  it('proves every line only when observed evidence covers it', () => {
    const check = evaluateRequestLines(PROMPT, PASSING_EVIDENCE);
    assert.equal(check.ok, true, check.unmetText);
    assert.equal(check.summary.total, 4);
    assert.equal(check.summary.proven, 4);
    assert.equal(check.unmet.length, 0);
    assert.ok(check.tested.some((t) => /command `node --test` -> passed/.test(t)));
    assert.ok(check.tested.some((t) => /file src\/app\.mjs changed/.test(t)));
  });

  it('gives a numbered list of unmet lines, never a summary', () => {
    const check = evaluateRequestLines(PROMPT, {
      changed: ['src/app.mjs', 'tests/app.test.mjs'],
      contentsByFile: { 'src/app.mjs': 'export const x = 1;\n', 'tests/app.test.mjs': 'test("x", () => {});\n' },
      checks: [{ command: 'node --test', status: 'failed' }],
      exists: () => true,
    });
    assert.equal(check.ok, false);
    assert.equal(check.unmet.length, 3);
    assert.match(check.unmetText, /^Unmet or unproven request lines:\n1\. \[line 2\]/);
    assert.match(check.unmetText, /2\. \[line 3\]/);
    assert.match(check.unmetText, /3\. \[line 4\]/);
    assert.match(check.unmetText, /named token\(s\) not found in the result: rateLimit/);
    assert.match(check.unmetText, /check failed/);
    assert.equal(formatUnmetLines([]), '');
  });

  it('blocks a changed protected test and a missing named file', () => {
    const prompt = 'Write src/app.mjs.\nDo not edit tests.';
    const check = evaluateRequestLines(prompt, {
      changed: ['tests/app.test.mjs'],
      contentsByFile: { 'tests/app.test.mjs': 'test("x", () => {});' },
      checks: [],
      exists: (f) => f === 'tests/app.test.mjs',
    });
    assert.equal(check.ok, false);
    assert.match(check.unmetText, /src\/app\.mjs was never written/);
    assert.match(check.unmetText, /protected tests were changed/);
  });

  it('requires a fetched page for a fetch line', () => {
    const prompt = 'Fetch https://example.com/price and report the current price.';
    const missing = evaluateRequestLines(prompt, { changed: [], contentsByFile: {}, checks: [], pages: [], exists: () => false });
    assert.equal(missing.ok, false);
    assert.match(missing.unmetText, /page not fetched: https:\/\/example\.com\/price/);
    const met = evaluateRequestLines(prompt, {
      changed: [], contentsByFile: {}, checks: [], exists: () => false,
      pages: ['https://example.com/price'], answer: 'The price is 12.',
    });
    assert.equal(met.ok, true, met.unmetText);
  });

  it('separates tested facts from assumptions', () => {
    const untested = evidenceConfidence({ changed: ['a.mjs'], contentsByFile: { 'a.mjs': 'x' }, checks: [] });
    assert.equal(untested.tested.length, 0);
    assert.ok(untested.assumed.some((a) => /no passing check or page verifies it/.test(a)));
    const tested = evidenceConfidence({
      changed: ['a.mjs'], contentsByFile: { 'a.mjs': 'x' },
      checks: [{ command: 'node --test', status: 'passed' }], pages: ['https://example.com'],
      assumptions: ['assumed the API is stable'],
    });
    assert.ok(tested.tested.some((t) => /node --test/.test(t)));
    assert.ok(tested.tested.some((t) => /page fetched/.test(t)));
    assert.ok(tested.assumed.some((a) => /assumed the API is stable/.test(a)));
  });

  it('marks proven lines and tested facts in the durable notes', () => {
    const notes = buildThinkingNotes({ prompt: PROMPT, checkCommand: 'npm test' });
    const check = evaluateRequestLines(PROMPT, PASSING_EVIDENCE);
    const updated = applySelfCheckToNotes(notes, check);
    assert.ok(updated.requestLines.every((l) => l.status === 'proven'));
    assert.ok(updated.steps.every((s) => s.done && s.checkPassed));
    assert.ok(updated.tested.length > 0);
  });
});

describe('stuck-loop breaker: errors, edits, re-plan', () => {
  it('trips on the same error twice with nothing changed', () => {
    const b = new LoopBreaker();
    let r;
    for (let i = 0; i < 2; i++) {
      r = b.note({ fingerprint: `bash test ${i}`, shape: `bash@try${i}`, stateKey: 's0', errorKey: 'npm test|AssertionError: 1 !== 2', label: 'bash npm test' });
    }
    assert.equal(r.loop, true);
    assert.equal(r.kind, 'repeated-error');
    assert.equal(r.action, 'switch');
    assert.match(r.evidence, /same error repeated 2 times/);
  });

  it('trips on the same file edited three times with no passing check', () => {
    const b = new LoopBreaker();
    let r;
    for (let i = 0; i < 3; i++) {
      r = b.note({ fingerprint: `edit a.mjs ${i}`, shape: `edit_file@a.mjs#${i}`, stateKey: 's0', editKey: 'edit:edit_file:a.mjs', label: 'edit_file a.mjs' });
    }
    assert.equal(r.loop, true);
    assert.equal(r.kind, 'repeated-edit');
    assert.match(r.evidence, /edited 3 times with no passing check/);
  });

  it('hold note forces re-plan or one clear question', () => {
    const note = repeatedEditHoldNote({ name: 'edit_file', args: { path: 'a.mjs' } }, { kind: 'same-edit', count: 2, path: 'a.mjs' });
    assert.match(note, /^REPEAT_EDIT:/);
    assert.match(note, /Re-plan/);
    assert.match(note, /ask one clear question/);
    assert.match(repeatedEditReplanNote({ name: 'edit_file', args: { path: 'a.mjs' } }, { kind: 'same-file', count: 3, path: 'a.mjs' }), /Repeated edits/);
  });

  it('re-plans on the third identical edit, holds the next, and clears on a passing check', () => {
    const guard = new RepeatedEditGuard();
    const call = { name: 'edit_file', args: { path: 'a.mjs', old_string: 'a', new_string: 'b' } };
    assert.equal(guard.shouldHold(call), null);
    assert.equal(guard.record(call, { ok: true }).replan, false);
    assert.equal(guard.record(call, { ok: true }).replan, false);
    const third = guard.record(call, { ok: true });
    assert.equal(third.replan, true);
    assert.equal(third.kind, 'same-edit');
    const held = guard.shouldHold(call);
    assert.ok(held);
    assert.equal(held.kind, 'same-edit');
    guard.record({ name: 'bash' }, { ok: true, checkPassed: true });
    assert.equal(guard.shouldHold(call), null, 'a passing check clears the edit repeat state');
  });

  it('asks for a re-plan after three edits to one file with no passing check', () => {
    const guard = new RepeatedEditGuard();
    const results = [];
    for (let i = 0; i < 3; i++) {
      results.push(guard.record({ name: 'edit_file', args: { path: 'a.mjs', old_string: `a${i}`, new_string: `b${i}` } }, { ok: true }));
    }
    assert.ok(results[2].replan);
    assert.equal(results[2].kind, 'same-file');
    assert.match(results[2].note, /a\.mjs was edited 3 times/);
  });
});

describe('turn: durable notes and finish refusal', () => {
  it('writes the notes file and refuses to finish with a numbered unmet list', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'tc-think-turn-'));
    const lines = [];
    const realLog = console.log;
    try {
      let calls = 0;
      console.log = (...args) => lines.push(args.join(' '));
      const metrics = {};
      const out = await turn(
        { id: 'x', provider: 'kilo', auth: 'none', label: 'x uncensored' },
        [{ role: 'system', content: 'sys' }, {
          role: 'user',
          content: 'Write src/app.mjs with a greeting.\nAdd `rateLimit` rate limiting to the server.',
        }],
        null, root,
        async () => {
          calls += 1;
          if (calls === 1) {
            return {
              text: '',
              toolCalls: [{ name: 'write_file', args: { path: 'src/app.mjs', content: 'export function greet() { return "hello"; }\n' } }],
              assistantMessage: { role: 'assistant', content: '' },
            };
          }
          return {
            text: 'Done. I wrote src/app.mjs.',
            toolCalls: [],
            assistantMessage: { role: 'assistant', content: 'Done. I wrote src/app.mjs.' },
          };
        },
        {},
        { maxSteps: 8, autoContinue: false, qualityGates: true, verify: { enabled: false }, metrics },
      );
      assert.equal(out, null, 'turn refused to finish while a request line is unproven');
      assert.equal(metrics.stopReason, 'request_lines_unmet');
      assert.equal(metrics.requestSelfCheck.ok, false);
      assert.ok(metrics.requestSelfCheck.unmet.some((u) => /rate limiting/.test(u.text)));
      const notes = await readFile(path.join(root, NOTES_PATH), 'utf8');
      assert.match(notes, /## Goal/);
      assert.match(notes, /Add `rateLimit` rate limiting to the server\./);
      assert.match(notes, /## Checks that prove it/);
      assert.ok(lines.some((l) => l.includes('[self-check]')), lines.slice(-30).join('\n'));
      assert.ok(lines.some((l) => l.includes('Unmet or unproven request lines:')), lines.slice(-30).join('\n'));
      assert.ok(lines.some((l) => /1\. \[line 2\].*rate limiting/.test(l)), lines.slice(-30).join('\n'));
    } finally {
      console.log = realLog;
      await rm(root, { recursive: true, force: true });
    }
  });
});

test('buildThinkingNotes expands a split/refactor task into module-first plan steps', () => {
  const notes = buildThinkingNotes({
    prompt: 'Take a 1200-line file with tangled responsibilities, split it into modules with clear boundaries, keep the public API identical, and prove it with the existing test suite plus a coverage comparison before and after.',
    checkCommand: 'node --test',
  });
  assert.equal(notes.steps.length, 4);
  assert.match(notes.steps[1].text, /module files under src\//);
  assert.match(notes.steps[2].text, /re-export shim/);
  assert.match(thinkingNotesPrompt(notes), /Refactor order:/);
});
