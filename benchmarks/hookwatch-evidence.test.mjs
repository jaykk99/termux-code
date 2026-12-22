import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, mkdtemp, writeFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createServer } from 'node:http';
import { quoteEvidence, testEvidence, verifyLocalSmoke, smokeGeneratedApp } from './hookwatch-evidence.mjs';
const spec = await readFile(new URL('./hookwatch-prompt-100k.txt', import.meta.url), 'utf8');
const lines = spec.split(/\r?\n/).filter(line => /^CANARY_REQ_0[123]:/.test(line));

test('exact three quotations required, not just marker names', () => {
  assert.equal(quoteEvidence(spec, lines.join('\n')).ok, true);
  assert.equal(quoteEvidence(spec, 'CANARY_REQ_01 CANARY_REQ_02 CANARY_REQ_03').ok, false);
  assert.equal(quoteEvidence(spec, lines.slice(0, 2).join('\n')).ok, false);
});
test('test exit zero without a real nonempty passing test summary is not evidence', () => {
  assert.equal(testEvidence({ code: 0, stdout: '' }).ok, false);
  assert.equal(testEvidence({ code: 0, stdout: '# tests 0\n# pass 0\n# fail 0\n# skipped 0\n# todo 0\n' }).ok, false);
  assert.equal(testEvidence({ code: 0, timedOut: true, stdout: '# tests 1\n# pass 1\n# fail 0\n# skipped 0\n# todo 0\n' }).ok, false);
  assert.equal(testEvidence({ code: 0, stdout: '# tests 1\n# pass 1\n# fail 0\n# skipped 0\n# todo 0\n' }).ok, true);
});
test('actual HTTP success with missing stored capture fields cannot satisfy smoke verifier', async t => {
  let calls = 0;
  const server = createServer((req, res) => { calls++; res.setHeader('content-type', 'application/json'); res.end(JSON.stringify({ id: 'fake' })); });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  await assert.rejects(verifyLocalSmoke({ port: server.address().port, secret: 'test-only-secret' }));
  assert.equal(calls, 1);
});
test('actual recorded live-model runs contain no full end-to-end acceptance evidence', async () => {
  const report = JSON.parse(await readFile(new URL('./hookwatch-live-results.json', import.meta.url), 'utf8'));
  assert(report.runs.length > 0);
  assert(report.runs.every(row => row.result !== 'PASS' || (row.testRun?.counts?.ok && row.quotes?.ok && row.smoke?.ok)), 'A passing row lacks required proof');
});

test('launch failure cannot be graded as successful HTTP smoke', async t => {
  const app = await mkdtemp(path.join(os.tmpdir(), 'hookwatch-broken-'));
  t.after(() => rm(app, { recursive: true, force: true }));
  assert.equal((await smokeGeneratedApp(app)).ok, false);
  await writeFile(path.join(app, 'server.mjs'), 'process.exit(7)');
  assert.equal((await smokeGeneratedApp(app)).ok, false);
});
