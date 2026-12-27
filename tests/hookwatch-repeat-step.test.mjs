/**
 * Regression tests for the repeated section-read loop, per-step failure,
 * and the P2 server fallback. Stubbed model/tools only; no provider calls.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { stageBigPrompt } from '../lib/prompt-input.mjs';
import { readPhaseCheckpoint, verifyPhase } from '../lib/phase-checkpoint.mjs';
import { PromptPathGuard, sectionNextAction } from '../lib/prompt-path-guard.mjs';
import { fallbackHookwatchServer } from '../lib/hookwatch-server-fallback.mjs';
import { runTool } from '../lib/tools.mjs';
import { turn } from '../bin/termux-code.mjs';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const PROMPT = path.join(ROOT, 'benchmarks', 'hookwatch-prompt-100k.txt');
const model = { id: 'x', provider: 'kilo', auth: 'none', label: 'x uncensored' };
const plain = (text) => ({ text, toolCalls: [], assistantMessage: { role: 'assistant', content: text } });
const toolReply = (name, args) => ({
  text: '', toolCalls: [{ name, args }],
  assistantMessage: { role: 'assistant', content: '' },
});

async function captureLog(fn) {
  const lines = [];
  const realLog = console.log;
  console.log = (...args) => lines.push(args.join(' '));
  try { return { out: await fn(), lines }; } finally { console.log = realLog; }
}

test('asking S03 four times returns the full text again with a note, then a refusal with the exact next action', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'tc-repeat-s03-'));
  try {
    const text = await fs.readFile(PROMPT, 'utf8');
    const staged = await stageBigPrompt(text, root);
    const ctx = {
      ...staged,
      entireCorpus: true,
      currentPhase: 'P2 Server — hookwatch/server.mjs',
      focusDeliverable: 'hookwatch/server.mjs',
      nextVerify: 'node --check hookwatch/server.mjs',
      deliverables: ['hookwatch/server.mjs'],
    };
    const guard = new PromptPathGuard();
    const seen = [];
    for (let i = 0; i < 4; i += 1) {
      const hit = guard.check({ name: 'read_spec_section', args: { section: 'S03' } }, ctx);
      if (hit && !hit.allowWithNote) {
        seen.push({ held: true, note: hit.note });
        continue;
      }
      const out = await runTool('read_spec_section', { section: 'S03' }, {
        root,
        promptContext: ctx,
        onSectionRead: (id) => guard.readSections.add(id),
      });
      assert.match(out, /^\[SECTION S03 of /);
      seen.push({ held: false, out, note: hit?.note || '' });
    }
    assert.ok(seen[0].out.length > 500, 'first read has the section content');
    assert.equal(seen[1].held, false, 'second read is returned in full once more');
    assert.equal(seen[1].out, seen[0].out, 'second read returns the same full section text');
    assert.match(seen[1].note, /^NOTE: section S03 was already read; returning the full text once more\./);
    assert.match(seen[1].note, /NEXT ACTION: call write_file/);
    for (const r of seen.slice(2)) {
      assert.equal(r.held, true, 'third and fourth reads are refused');
      assert.match(r.note, /^SECTION_ALREADY_READ:/);
      assert.match(r.note, /NEXT ACTION: call write_file/);
      assert.match(r.note, /\{"name":"write_file","args":\{"path":"hookwatch\/server\.mjs"/);
      assert.match(r.note, /node --check hookwatch\/server\.mjs/);
    }
    assert.match(sectionNextAction(ctx, 'S03'), /hookwatch\/server\.mjs/);
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});

test('repeated_failures marks the current step failed, records tool results, and moves to the next step', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'tc-step-fail-'));
  try {
    const text = await fs.readFile(PROMPT, 'utf8');
    const ctx = await stageBigPrompt(text, root);
    ctx.phases = [
      {
        id: 'P1', title: 'Alpha', deliverables: ['hookwatch/alpha.txt'], sections: [],
        do: 'Write hookwatch/alpha.txt', firstAction: 'call write_file for hookwatch/alpha.txt now',
        verify: 'hookwatch/alpha.txt exists',
      },
      {
        id: 'P2', title: 'Beta', deliverables: ['hookwatch/beta.txt'], sections: [],
        do: 'Write hookwatch/beta.txt', firstAction: 'call write_file for hookwatch/beta.txt now',
        verify: 'hookwatch/beta.txt exists',
      },
    ];
    const metrics = {};
    let calls = 0;
    let focusOnBetaWrite = '';
    const bad = [
      { name: 'todo', args: { action: 'bogus', text: 'alpha' } },
      { name: 'task', args: { prompt: 'count lines' } },
      { name: 'nosuchtool', args: { n: 1 } },
    ];
    const { lines } = await captureLog(() => turn(
      model,
      [{ role: 'system', content: 'sys' }, { role: 'user', content: text }],
      null, root,
      async () => {
        calls += 1;
        if (calls <= 6) return toolReply(bad[(calls - 1) % bad.length].name, bad[(calls - 1) % bad.length].args);
        if (calls === 7) {
          focusOnBetaWrite = ctx.focusPhaseId;
          return toolReply('write_file', {
            path: 'hookwatch/beta.txt',
            content: 'HookWatch beta deliverable written on the second step.\n',
          });
        }
        return plain('Done.');
      },
      {}, {
        metrics, qualityGates: false, verify: { enabled: false }, autoContinue: false,
        maxSteps: 10, promptContext: ctx,
        toolRunner: (name, args, c) => runTool(name, args, { ...c, approve: async () => true }),
      },
    ));
    assert.equal(focusOnBetaWrite, 'P2', 'the next step starts after P1 fails');
    assert.equal(existsSync(path.join(root, 'hookwatch', 'alpha.txt')), false);
    assert.match(await fs.readFile(path.join(root, 'hookwatch', 'beta.txt'), 'utf8'), /beta deliverable/);
    assert.ok(calls >= 8, `later step got a model step (calls=${calls})`);
    const failure = metrics.phaseFailures?.[0];
    assert.ok(failure, 'the failed step is recorded');
    assert.equal(failure.id, 'P1');
    assert.ok(failure.toolResults.length >= 1, 'exact tool results are recorded with the failure');
    assert.ok(failure.reason.length > 10);
    const cp = await readPhaseCheckpoint(root, 'hookwatch');
    assert.deepEqual(cp.failedPhases.map((f) => f.id), ['P1']);
    assert.ok(cp.phasesCompleted.includes('P2'), 'the later step passed and was recorded');
    assert.ok(lines.some((l) => l.includes('marked failed')), 'the step failure is logged');
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});

test('P2 writes the last full server text when a section is refused, and fallback text passes the P2 gate', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'tc-p2-fallback-'));
  try {
    const text = await fs.readFile(PROMPT, 'utf8');
    const ctx = await stageBigPrompt(text, root);
    const p2 = ctx.phases.find((p) => p.id === 'P2');
    const p3 = ctx.phases.find((p) => p.id === 'P3');
    ctx.phases = [p2, p3];
    const ownServer = fallbackHookwatchServer().replace(
      'const MAX_BODY = 262144;',
      "const MAX_BODY = 262144;\n// LAST_FULL_SERVER_TEXT_MARKER\nexport const LAST_FULL_SERVER_TEXT_MARKER = 'kept-from-model-text';",
    );
    const metrics = {};
    let calls = 0;
    let focusAfterFailure = '';
    let serverAtP3 = '';
    let seenRefusal = '';
    let seenRepeatContent = false;
    const { lines } = await captureLog(() => turn(
      model,
      [{ role: 'system', content: 'sys' }, { role: 'user', content: text }],
      null, root,
      async () => {
        calls += 1;
        if (calls === 1) return toolReply('write_file', { path: 'hookwatch/server.mjs', content: ownServer });
        if (calls <= 5) return toolReply('read_spec_section', { section: 'S03' });
        if (!focusAfterFailure) {
          focusAfterFailure = ctx.focusPhaseId;
          serverAtP3 = existsSync(path.join(root, 'hookwatch', 'server.mjs'))
            ? await fs.readFile(path.join(root, 'hookwatch', 'server.mjs'), 'utf8') : '';
          return plain('Done.');
        }
        return plain('Done.');
      },
      {}, {
        metrics, qualityGates: false, verify: { enabled: false }, autoContinue: false,
        maxSteps: 12, promptContext: ctx,
        stream: {
          toolResult: ({ result }) => {
            const text = String(result || '');
            if (text.includes('SECTION_ALREADY_READ')) seenRefusal = text;
            if (text.includes('NOTE: section S03 was already read')) seenRepeatContent = true;
          },
        },
        toolRunner: async (name, args, c) => {
          if (name === 'write_file' && /server\.mjs$/.test(String(args?.path || ''))) {
            return 'Error: simulated write refusal; nothing was written.';
          }
          return runTool(name, args, { ...c, approve: async () => true });
        },
      },
    ));
    assert.ok(calls >= 6, `model asked S03 four times, then the build moved on (calls=${calls})`);
    assert.equal(seenRepeatContent, true, 'the first repeat got full text again with a note');
    assert.match(seenRefusal, /SECTION_ALREADY_READ/, 'a repeat was refused with a forward action');
    assert.equal(focusAfterFailure, 'P3', 'P2 failed and the build moved to P3');
    assert.equal(serverAtP3, ownServer, 'P2 wrote the last full server text it had');
    const failure = metrics.phaseFailures?.find((f) => f.id === 'P2');
    assert.ok(failure, 'P2 failure is recorded');
    assert.equal(failure.p2Fallback?.ok, true);
    assert.equal(failure.p2Fallback?.source, 'model-last-full-text');
    const recorded = JSON.stringify(failure.toolResults);
    assert.match(recorded, /SECTION_ALREADY_READ/);
    assert.match(recorded, /simulated write refusal/);
    assert.ok(lines.some((l) => l.includes('wrote it from model-last-full-text')));

    // The deterministic fallback text is real and passes the HookWatch P2 gate.
    const gateRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'tc-p2-gate-'));
    try {
      await fs.mkdir(path.join(gateRoot, 'hookwatch'), { recursive: true });
      await fs.writeFile(path.join(gateRoot, 'hookwatch', 'server.mjs'), fallbackHookwatchServer());
      const verdict = await verifyPhase(gateRoot, p2, { commands: [], canaries: ctx.canaries });
      assert.equal(verdict.ok, true, verdict.reason);
    } finally { await fs.rm(gateRoot, { recursive: true, force: true }); }
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});
