/**
 * Regression tests for the six 25-prompt round-2 fixes (2026-12-28):
 * 1. native-tool gate kept in the all-dropped fast fallback;
 * 2. every budget/signal path writes JSON and refreshes the report;
 * 3. "Still missing" replies are never verified;
 * 4. sticky last-good fast route, shorter re-walk and per-route timeouts;
 * 5. reserved proof slice, c1/c20 proof checks and one route identity;
 * 6. progress-preserving checkpoint resume.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { directModels } from '../lib/models.mjs';
import { rankFastRoutes } from '../lib/fast-routing.mjs';
import { completeWithFailover } from '../lib/failover.mjs';
import { StickyRoutes } from '../lib/queue-race.mjs';
import { proofReserveMsFor, PROOF_RESERVE_MS } from '../lib/build-budget.mjs';
import { completionState } from '../lib/completion-state.mjs';
import { replySaysStillMissing, formatFinalReply } from '../lib/reply-guard.mjs';
import { evaluateAnswerChecklist, buildThinkingNotes, thinkingNotesPrompt, writeThinkingNotes, readThinkingNotes } from '../lib/thinking-system.mjs';
import { checkpointSnapshot, recoveryInstruction } from '../lib/task-checkpoint.mjs';
import { turn } from '../bin/termux-code.mjs';

const temp = (prefix) => fs.mkdtemp(path.join(os.tmpdir(), prefix));
const direct = (provider) => {
  const m = directModels({}).find((x) => x.provider === provider);
  assert.ok(m, `${provider} route is registered`);
  return m;
};
const reply = (text, extra = {}) => ({
  text, toolCalls: [], assistantMessage: { role: 'assistant', content: text }, ...extra,
});
const trackerBase = () => ({
  parkedProviders: [], parkedModels: [], failures: [],
  isQuotaBlocked: () => false, isCoolingDown: () => false, modelParked: () => false,
  isBadModel: () => false, isRunFailed: () => false, routeErrorDeprioritized: () => false,
  recordSuccess: () => {}, recordRouteError: () => {}, recordModelFailure: () => {},
  clearModelFailure: () => {}, noteScopeSuccess: () => {}, noteScopeFailure: () => {},
  recordRouteStat: () => {}, recordFailure: () => {}, recordQueueTimeout: () => {},
  parkModel: function (p, id) { this.parkedModels.push(`${p}/${id}`); },
  parkProvider: function (p) { this.parkedProviders.push(p); },
});

test('fix 1: all-dropped fallback keeps the native-tool gate and never sends tools=required to tool-less routes', async () => {
  const vireonix = direct('vireonix');
  const blockrun = direct('blockrun');
  const flm = direct('flm');
  const allDropped = () => true;
  const tracker = {
    isQuotaBlocked: allDropped, isCoolingDown: () => false, modelParked: () => false,
    isBadModel: () => false, isRunFailed: () => false, routeErrorDeprioritized: () => false,
  };
  const ranked = rankFastRoutes([vireonix, blockrun, flm], { tracker, requiresTools: true, promptChars: 500 });
  assert.equal(ranked.fellBack, true);
  assert.equal(ranked.noToolCapableRoute, false);
  assert.deepEqual(ranked.plan.map((m) => m.provider), ['flm']);

  const none = rankFastRoutes([vireonix, blockrun], { tracker, requiresTools: true, promptChars: 500 });
  assert.equal(none.fellBack, true);
  assert.equal(none.noToolCapableRoute, true);
  assert.deepEqual(none.plan, []);
  assert.ok(none.decisions.every((d) => d.kept === false));

  // Operator-configured gateway routes forward native tools themselves and
  // must stay usable in the all-dropped fallback (CLI one-shot tests rely on it).
  const gatewayModel = { provider: 'kilo', id: 'lab/dolphin-3-test', source: 'gateway', auth: 'none' };
  const gw = rankFastRoutes([gatewayModel], { tracker, requiresTools: true, promptChars: 100 });
  assert.deepEqual(gw.plan.map((m) => m.id), ['lab/dolphin-3-test']);
  assert.equal(gw.noToolCapableRoute, false);

  const calls = [];
  await assert.rejects(
    completeWithFailover([vireonix, blockrun], [], async (m) => {
      calls.push(m.provider);
      return reply('tool-less answer');
    }, null, { fastRoutePreference: true, requiresTools: true, promptChars: 500, callPurpose: 'task' }),
    (err) => /tool-capable route/i.test(String(err.message)) && err.toolCapableRequired === true,
  );
  assert.deepEqual(calls, [], 'no tool-less request was sent');
});

test('fix 2: proof reserve stops model work early and signals a partial JSON payload', async () => {
  assert.equal(PROOF_RESERVE_MS, 180_000);
  assert.equal(proofReserveMsFor(20 * 60_000), 180_000);
  assert.equal(proofReserveMsFor(360_000), 54_000);
  assert.equal(proofReserveMsFor(5_000), 750);
  assert.equal(proofReserveMsFor(0), 0);

  const root = await temp('tc-round2-proof-');
  const metrics = {};
  let calls = 0;
  try {
    const out = await turn(
      direct('flm'),
      [{ role: 'system', content: 'sys' }, { role: 'user', content: 'build a thing' }],
      null, root,
      async () => { calls += 1; return reply('SHOULD NOT RUN'); },
      {},
      {
        metrics, maxSteps: 4, autoContinue: false, verify: { enabled: false },
        now: () => 85_000, deadlineMs: 100_000, buildBudgetMs: 100_000,
      },
    );
    assert.equal(calls, 0, 'model is not called once the proof slice starts');
    assert.equal(metrics.proofSlice?.reserveMs, 15_000);
    assert.match(String(out), /Not finished:/);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('fix 3: a reply containing "Still missing" is never verified and exits unfinished', () => {
  assert.equal(replySaysStillMissing('Still missing: checked file: app.js'), true);
  assert.equal(replySaysStillMissing('Done: all tests passed.'), false);
  const metrics = {
    stopReason: 'verified_answer', verification: 'passed',
    summaryChecks: [{ command: 'node --test', status: 'passed' }],
    summaryFiles: [{ path: 'app.js', action: 'modified', lines: 10 }],
    finalReply: 'Still missing: checked file: app.js; checked file: app.orig.js',
  };
  const cs = completionState(metrics);
  assert.notEqual(cs.state, 'verified');
  assert.equal(cs.state, 'partial');
  assert.ok(cs.unmet.some((u) => /final reply says work is still missing/i.test(u)));
  const shown = formatFinalReply(metrics.finalReply, { verified: false, missing: cs.unmet });
  assert.match(shown, /Still missing:/);

  // The formatted progress summary can overwrite finalReply with "Done...".
  // The original unfinished reply must still keep the run partial.
  const overwritten = { ...metrics, finalReply: 'Done: project checks passed.', sawUnfinishedReply: true };
  const cs2 = completionState(overwritten);
  assert.equal(cs2.state, 'partial');
  assert.ok(cs2.unmet.some((u) => /final reply says work is still missing/i.test(u)));
});

test('fix 3b: verify-stage success cannot verify a Still-missing reply', async () => {
  const root = await temp('tc-round2-verify-still-missing-');
  const metrics = {};
  const lines = [];
  const realLog = console.log;
  try {
    const replies = [
      reply('', { toolCalls: [{ name: 'write_file', args: { path: 'app.js', content: 'export const x = 1;\n' } }], assistantMessage: { role: 'assistant', content: '' } }),
      reply('Still missing: test proof'),
      reply('Still missing: test proof'),
      reply('Still missing: test proof'),
    ];
    console.log = (...args) => lines.push(args.join(' '));
    const out = await turn(
      direct('flm'),
      [{ role: 'system', content: 'sys' }, { role: 'user', content: 'Write app.js with a greeting.' }],
      null, root,
      async () => replies.shift() ?? reply('Still missing: test proof'),
      {},
      {
        metrics, maxSteps: 8, autoContinue: false, qualityGates: true,
        verify: { enabled: true, command: 'node --check app.js' },
        verifyRunner: async () => 'exit 0',
      },
    );
    assert.equal(out, null, 'the verify-stage ending refused the unfinished reply');
    assert.notEqual(metrics.stopReason, 'verified_answer');
    assert.notEqual(metrics.verification, 'passed');
    assert.equal(metrics.stopReason, 'request_lines_unmet');
    assert.equal(metrics.sawUnfinishedReply, true);
  } finally {
    console.log = realLog;
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('fix 6b: a bare continue restores the full original prompt from thinking notes', async () => {
  const root = await temp('tc-round2-continue-notes-');
  const c20 = 'Take a 1200-line file with tangled responsibilities, split it into modules with clear boundaries, keep the public API identical, and prove it with the existing test suite plus a coverage comparison before and after.';
  const metrics = {};
  let seen = '';
  const realLog = console.log;
  try {
    await writeThinkingNotes(root, buildThinkingNotes({ prompt: c20 }));
    console.log = () => {};
    const messages = [{ role: 'system', content: 'sys' }, { role: 'user', content: 'continue' }];
    const out = await turn(
      { id: 'x', provider: 'kilo', auth: 'none', label: 'x uncensored' },
      messages,
      null, root,
      async () => {
        seen = messages.map((m) => String(m?.content ?? '')).join('\n');
        return reply('Still missing: modules and coverage');
      },
      {},
      { maxSteps: 2, autoContinue: false, qualityGates: true, verify: { enabled: false }, metrics },
    );
    assert.equal(out, null);
    assert.match(seen, /1200-line file with tangled responsibilities/, `model saw the original task, not just "continue" (saw: ${seen.slice(0, 300)})`);
    const saved = await readThinkingNotes(root, null);
    assert.match(saved.body, /## Goal\nTake a 1200-line file/);
    assert.doesNotMatch(saved.body, /## Goal\ncontinue\b/);
    const b64 = /termux-code:prompt-b64 ([A-Za-z0-9+/=]+)/.exec(saved.body)?.[1];
    assert.ok(b64, 'full prompt is stored for recovery');
    assert.equal(Buffer.from(b64, 'base64').toString('utf8'), c20);
    assert.match(String(metrics.reportPrompt || ''), /1200-line file with tangled responsibilities/, 'task state keeps the original prompt');
  } finally {
    console.log = realLog;
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('fix 4: sticky last-good fast route leads, failed routes park per model, never per provider', async () => {
  const flm = direct('flm');
  const apiaifree = direct('apiaifree');
  const kilo = direct('kilo');
  let clock = 1000;
  const sticky = new StickyRoutes({ now: () => clock });
  sticky.record('scaffold', apiaifree, 500);
  const ranked = rankFastRoutes([flm, apiaifree, kilo], {
    requiresTools: true, promptChars: 500, sticky, taskKind: 'scaffold',
  });
  assert.equal(ranked.plan[0].provider, 'apiaifree', 'sticky route leads the fast plan');
  assert.equal(ranked.stickyKey, 'apiaifree/free-ai');

  const parkedRank = rankFastRoutes([flm, apiaifree, kilo], {
    requiresTools: true, promptChars: 500, sticky, taskKind: 'scaffold',
    tracker: {
      isQuotaBlocked: () => false, isCoolingDown: () => false,
      modelParked: (p) => p === 'apiaifree', isBadModel: () => false,
      isRunFailed: () => false, routeErrorDeprioritized: () => false,
    },
  });
  assert.notEqual(parkedRank.plan[0].provider, 'apiaifree', 'a parked sticky route is not forced');

  const tracker = trackerBase();
  const calls = [];
  const result = await completeWithFailover([flm, apiaifree], [{ role: 'user', content: 'hi' }], async (m) => {
    calls.push(m.provider);
    if (m.provider === 'flm') {
      const err = new Error('queue timeout');
      err.queueTimeout = true;
      throw err;
    }
    return reply('ok from apiaifree');
  }, tracker, {
    fastRoutePreference: true, requiresTools: true, promptChars: 500, callPurpose: 'task',
    queueRace: { sticky },
  });
  assert.equal(result.model.provider, 'apiaifree');
  assert.ok(tracker.parkedModels.some((k) => k.startsWith('flm/')), 'timed-out model is parked');
  assert.deepEqual(tracker.parkedProviders, [], 'provider bucket is not parked batch-wide');
  assert.ok(calls.includes('flm'));
});

test('fix 5: c1 scraper proof, c20 fuller split and coverage comparison are enforced', () => {
  const c1 = 'Build a Python scraper for a local fixture site (10 pages, served from a local http.server) that respects a token bucket of 2 req/s, retries 5xx with exponential backoff, resumes from a state file after interruption, and writes JSONL. Prove it: kill it mid-run, restart, and show no duplicate rows and no missing rows.';
  const goodScraper = `import argparse, json, os
p = argparse.ArgumentParser()
p.add_argument('--out')
def save(path, done):
    tmp = path + '.tmp'
    with open(tmp, 'w') as f: json.dump({'done': done}, f)
    os.replace(tmp, path)
try:
    with open('state.json') as f: state = json.load(f)
except (json.JSONDecodeError, OSError):
    state = {}
`;
  const pass1 = evaluateAnswerChecklist(c1, { changed: ['scraper.py'], contentsByFile: { 'scraper.py': goodScraper } });
  assert.equal(pass1.find((c) => c.id === 'scraper-state-proof').ok, true);
  const fail1 = evaluateAnswerChecklist(c1, { changed: ['scraper.py'], contentsByFile: { 'scraper.py': "print('hi')\n" } });
  assert.equal(fail1.find((c) => c.id === 'scraper-state-proof').ok, false);
  assert.match(thinkingNotesPrompt(buildThinkingNotes({ prompt: c1 })), /--help.*atomic.*corrupt|Scraper proof/);

  const c20 = 'Take a 1200-line file with tangled responsibilities, split it into modules with clear boundaries, keep the public API identical, and prove it with the existing test suite plus a coverage comparison before and after.';
  const sourceLines = { 'app.js': 8, 'app.orig.js': 1200 };
  const sourceFiles = ['app.js', 'app.orig.js'];
  for (let i = 1; i <= 7; i += 1) {
    const f = `src/mod${i}.js`;
    sourceFiles.push(f);
    sourceLines[f] = 175;
  }
  const covEvidence = {
    changed: ['app.js', ...sourceFiles.slice(2)],
    contentsByFile: { 'app.js': "module.exports = require('./src/index.js');\n" },
    sourceFiles, sourceLines,
    coverageFiles: ['coverage.txt'], coverageTexts: ['before: 42%\nafter: 86%\n'],
  };
  const pass20 = evaluateAnswerChecklist(c20, covEvidence);
  assert.equal(pass20.find((c) => c.id === 'full-split').ok, true);
  assert.equal(pass20.find((c) => c.id === 'coverage-comparison').ok, true);
  const thin20 = evaluateAnswerChecklist(c20, { ...covEvidence, sourceFiles: sourceFiles.slice(0, 5), sourceLines: { ...sourceLines, 'src/mod1.js': 175 }, coverageFiles: ['coverage.txt'], coverageTexts: ['before: 42%\nafter: 86%\n'] });
  assert.equal(thin20.find((c) => c.id === 'full-split').ok, false);
  const noCov20 = evaluateAnswerChecklist(c20, { ...covEvidence, coverageFiles: [], coverageTexts: [] });
  assert.equal(noCov20.find((c) => c.id === 'coverage-comparison').ok, false);
  assert.match(thinkingNotesPrompt(buildThinkingNotes({ prompt: c20 })), /at least 7 modules|coverage comparison/);
});

test('fix 5b: one answer has one route identity in the race result line and returned model', async () => {
  const asked = { provider: 'horde', id: 'any', auth: 'horde', label: 'Any Horde' };
  const superModel = { provider: 'horde', id: 'nemotron-3-super-120b', auth: 'horde', label: 'Super' };
  const events = [];
  const result = await completeWithFailover([asked, superModel], [{ role: 'user', content: 'hi' }], async (m) => {
    if (m.id === 'any') return reply('OK', { hordeWorker: superModel.id });
    await new Promise((r) => setTimeout(r, 250));
    return reply('slow');
  }, trackerBase(), {
    callPurpose: 'task', fastRoutePreference: true, requiresTools: false, promptChars: 10,
    queueRace: { maxConcurrent: 2, hedgeDelayMs: 0, sticky: new StickyRoutes() },
    onEvent: (e) => events.push(e),
  });
  const resultEvents = events.filter((e) => e.type === 'route-decision' && e.phase === 'result');
  assert.ok(resultEvents.length > 0, 'result line emitted');
  for (const e of resultEvents) assert.equal(e.modelId, 'nemotron-3-super-120b');
  assert.equal(result.model.id, 'nemotron-3-super-120b');
  assert.equal(result.reply.text, 'OK');
});

test('fix 6: recovered checkpoint tells the model to continue existing progress, not restart', () => {
  const snap = checkpointSnapshot({}, {
    prompt: 'build scraper.py',
    stopReason: 'budget',
    changedFiles: ['scraper.py'],
    plan: [{ text: 'write scraper.py', done: true }, { text: 'write test.sh', done: false }],
  });
  const note = recoveryInstruction(snap);
  assert.match(note, /Continue from these files; do NOT delete, rewrite from scratch, or restart completed files/);
  assert.match(note, /do not restart the task/i);
});
