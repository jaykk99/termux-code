/**
 * Full total report on every ending (J 2026-12-18): errors showed
 * just a file it made, no total. Provider death before any tool,
 * abort, and success all print Total/Done/Not done/Next/Errors.
 * Build identity visible so a stale phone install is plain.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { hasTaskReport, taskReportText, reportErrors } from '../lib/task-report.mjs';
import { parseBuildStamp, formatBuildLine, staleInstallLine, INSTALLER_LINE } from '../lib/build-info.mjs';
import { checkForUpdate, formatUpdateLine } from '../lib/update-check.mjs';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const SECTIONS = ['## Total', '## Done', '## Not done yet', '## Next',
  '## Your prompt (verbatim)', '## Every step the AI took',
  '## Files created / changed / deleted', '## Checks run (exact command + result)',
  '## Provider routes', '## Errors (plain words)', '## Verified vs remains'];

test('error ending before any tool still gets full total report', () => {
  const metrics = {
    reportPrompt: 'build the tracker with tests',
    stopReason: 'provider_error',
    providerFailures: ['horde/model-a: timeout'],
    summaryFiles: [{ path: 'src/store.mjs', action: 'created', lines: 120 }],
    summaryChecks: [], summaryPlan: [], reportSteps: [], reportRoutes: [],
    completionCalls: 4,
  };
  assert.equal(hasTaskReport(metrics), true);
  const text = taskReportText(metrics);
  for (const section of SECTIONS) assert.ok(text.includes(section), section);
  assert.match(text, /Files: 1 changed, 120 lines/);
  assert.match(text, /- horde\/model-a: timeout/);
  assert.match(text, /Next step: wait for a free route to answer, then type \/resume to pick it up/);
  assert.doesNotMatch(text, /say "continue"/i);
});

test('abort ending and success ending both carry every section', () => {
  const aborted = taskReportText({
    reportPrompt: 'fix it', stopReason: 'cancelled',
    reportError: 'stopped before finishing (interrupt or stall cancel); checkpoint kept; resume from it when ready',
    summaryFiles: [], summaryChecks: [], summaryPlan: [], reportSteps: [], reportRoutes: [],
  });
  for (const section of SECTIONS) assert.ok(aborted.includes(section), `abort ${section}`);
  const ok = taskReportText({
    reportPrompt: 'fix it', stopReason: 'verified_answer', verification: 'passed',
    summaryFiles: [{ path: 'a.mjs', action: 'edited', lines: 9 }],
    summaryChecks: [{ command: 'node --test', status: 'passed' }],
    summaryPlan: [{ text: 'fix', done: true }],
    reportSteps: [{ tool: 'edit_file', target: 'a.mjs', ok: true, result: 'ok' }],
    reportRoutes: [{ route: 'horde/x', status: 'used', reason: '', count: 1 }],
  });
  for (const section of SECTIONS) assert.ok(ok.includes(section), `ok ${section}`);
  assert.match(ok, /Errors: 0/);
  assert.match(ok, /None recorded\./);
});

test('plain chat answer still gets no report', () => {
  assert.equal(hasTaskReport({ reportPrompt: 'hi', stopReason: 'model_answer' }), false);
});

test('reportErrors dedupes and caps', () => {
  assert.deepEqual(reportErrors({ providerFailures: ['a', 'a', 'b'], reportError: 'b' }), ['a', 'b']);
});

test('build stamp, line, stale warning with installer line', () => {
  const stamp = parseBuildStamp('{"commit":"0e3532e1234567890abcdef1234567890abcdef","installedAt":"2026-12-18T11:00:00Z"}');
  assert.equal(stamp.commit.slice(0, 7), '0e3532e');
  assert.equal(parseBuildStamp('nope'), null);
  assert.match(formatBuildLine({ version: '0.2.0', ...stamp }),
    /termux-code 0\.2\.0 · build 0e3532e \(installed 2026-12-18\)/);
  assert.match(formatBuildLine({ version: '0.2.0', commit: null }), /build unknown/);
  const stale = staleInstallLine({ commit: stamp.commit },
    { latestCommit: 'a'.repeat(40) });
  assert.match(stale, /Stale install: build 0e3532e, main is aaaaaaa/);
  assert.ok(stale.includes(INSTALLER_LINE));
  assert.equal(staleInstallLine({ commit: stamp.commit }, { latestCommit: stamp.commit }), '');
});

test('update check records latest main commit and installer line', async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'tc-build-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const sha = 'b'.repeat(40);
  const result = await checkForUpdate({
    currentVersion: '0.2.0', cachePath: path.join(dir, 'u.json'), now: 5_000,
    fetchImpl: async (url) => url.includes('api.github.com')
      ? { ok: true, json: async () => ({ sha }) }
      : { ok: true, json: async () => ({ version: '0.3.0' }) },
  });
  assert.equal(result.latestCommit, sha);
  assert.ok(formatUpdateLine(result).includes(INSTALLER_LINE));
});

test('error turn prints and saves full total report', async () => {
  const { turn } = await import('../bin/termux-code.mjs');
  const { readFile } = await import('node:fs/promises');
  const root = await mkdtemp(path.join(os.tmpdir(), 'tc-abort-report-'));
  const lines = [];
  const realLog = console.log;
  console.log = (...args) => lines.push(args.join(' '));
  try {
    await turn(
      { id: 'x', provider: 'kilo', auth: 'none', label: 'x uncensored' },
      [{ role: 'system', content: 'sys' }, { role: 'user', content: 'build the whole tracker' }],
      null, root,
      async () => { const e = new Error('aborted'); e.aborted = true; throw e; },
      {}, { metrics: {}, maxSteps: 4, autoContinue: false, compactProgress: true },
    );
  } finally {
    console.log = realLog;
  }
  const text = lines.join('\n');
  // Clean screen (2026-12-23): screen stays plain Done/Not done/Next,
  // full total report is saved and shown via /details, not dumped.
  assert.match(text, /Not done yet|Done:/);
  assert.ok(!text.includes('## Every step the AI took'), 'screen does not dump full report');
  const saved = await readFile(path.join(root, '.termux-code', 'last-report.md'), 'utf8');
  for (const section of SECTIONS) assert.ok(saved.includes(section), `saved report ${section}`);
  await rm(root, { recursive: true, force: true });
});
