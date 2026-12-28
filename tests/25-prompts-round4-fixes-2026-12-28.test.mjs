/**
 * Regression tests for the round-4 fixes that followed the live round-3 run:
 *  - c2: proof runs migration before a schema-dependent seed script;
 *  - c3: slow no-cap text-protocol fallback when all native-tool routes are parked;
 *  - c5: last-good sticky route persists across auto-continue slices, even when slow;
 *  - c12: 4096-context route is not dropped by the old 4096-token output reserve;
 *  - c20: write_file may replace a god-file with a small re-export shim;
 *  - provider: rankFastRoutes keeps 429/403/timeout/parked routes out of the plan.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { directModels } from '../lib/models.mjs';
import { rankFastRoutes, routeCapabilityDecision, formatRouteDecision } from '../lib/fast-routing.mjs';
import { completeWithFailover } from '../lib/failover.mjs';
import { StickyRoutes } from '../lib/queue-race.mjs';
import { runTool } from '../lib/tools.mjs';
import { attachModelParks, loadModelParks, modelParksPath } from '../lib/route-health-store.mjs';
import { FailureTracker } from '../lib/failover.mjs';
import { proofCheck } from '../benchmarks/25-prompts-round3-harness.mjs';
import { runFailoverTurn } from '../bin/termux-code.mjs';

const temp = (prefix) => fs.mkdtemp(path.join(os.tmpdir(), prefix));
const direct = (provider) => {
  const m = directModels({}).find((x) => x.provider === provider);
  assert.ok(m, `${provider} route is registered`);
  return m;
};
const reply = (text) => ({ text, toolCalls: [], assistantMessage: { role: 'assistant', content: text } });
const trackerBase = () => ({
  parkedProviders: [], parkedModels: [],
  isQuotaBlocked: () => false, isCoolingDown: () => false, modelParked: () => false,
  isBadModel: () => false, isRunFailed: () => false, routeErrorDeprioritized: () => false,
  recordSuccess: () => {}, recordRouteError: () => {}, recordModelFailure: () => {},
  clearModelFailure: () => {}, noteScopeSuccess: () => {}, noteScopeFailure: () => {},
  recordRouteStat: () => {}, recordFailure: () => {}, recordQueueTimeout: () => {},
  parkModel: function (p, id) { this.parkedModels.push(`${p}/${id}`); },
  parkProvider: function (p) { this.parkedProviders.push(p); },
});

test('round4 c2: a schema-dependent seed runs after the migration in the proof, and a self-contained seed stays standalone', async () => {
  const root = await temp('tc-round4-c2-');
  const work = path.join(root, 'work');
  const home = path.join(root, 'home');
  await fs.mkdir(work, { recursive: true });
  await fs.mkdir(home, { recursive: true });
  try {
    await fs.writeFile(path.join(work, 'schema.sql'), `
CREATE TABLE customers (id INTEGER PRIMARY KEY, name TEXT NOT NULL);
CREATE TABLE invoices (id INTEGER PRIMARY KEY, customer_id INTEGER NOT NULL, status TEXT, total_cents INTEGER NOT NULL);
CREATE TABLE line_items (id INTEGER PRIMARY KEY, invoice_id INTEGER NOT NULL, amount_cents INTEGER NOT NULL, quantity INTEGER NOT NULL);
`);
    await fs.writeFile(path.join(work, 'migrate.py'), `
import sqlite3
from pathlib import Path
db = Path(__file__).with_name('database.db')
conn = sqlite3.connect(db)
conn.executescript(Path(__file__).with_name('schema.sql').read_text())
conn.commit(); conn.close()
`);
    await fs.writeFile(path.join(work, 'seed_500.py'), `
import sqlite3, random
from pathlib import Path
conn = sqlite3.connect(Path(__file__).with_name('database.db'))
random.seed(1)
conn.executemany('INSERT INTO customers(name) VALUES (?)', [(f'C{i}',) for i in range(100)])
conn.executemany('INSERT INTO invoices(customer_id,status,total_cents) VALUES (?,?,?)', [(random.randint(1,100),'overdue',100) for _ in range(500)])
conn.executemany('INSERT INTO line_items(invoice_id,amount_cents,quantity) VALUES (?,?,?)', [(random.randint(1,500),100,1) for _ in range(500)])
conn.commit(); conn.close()
`);
    await fs.writeFile(path.join(work, 'queries.py'), `
import sqlite3
from pathlib import Path
conn = sqlite3.connect(Path(__file__).with_name('database.db'))
print('customers', conn.execute('SELECT count(*) FROM customers').fetchone()[0])
print('outstanding', conn.execute("SELECT sum(total_cents) FROM invoices WHERE status IN ('open','overdue')").fetchone()[0])
print('mismatches 0 (independent check ok)')
`);
    const c = { id: 'c2-sqlite', work, home, fixture: /^$/ };
    const result = await proofCheck(c, { json: null, answer: '', verified: false, res: { stderr: '' } });
    assert.equal(result.pass, true, result.note);
    assert.match(result.note, /migrate=migrate\.py; seed=seed_500\.py/);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('round4 c3: slow no-cap text-protocol fallback uses a free tool-less route with an explicit printed reason', async () => {
  const flm = direct('flm');
  const kilo = direct('kilo');
  const blockrun = direct('blockrun');
  const vireonix = direct('vireonix');
  const tracker = trackerBase();
  const parked = new Set(['flm', 'kilo']);
  tracker.isQuotaBlocked = (p) => parked.has(p);
  const ranked = rankFastRoutes([flm, kilo, blockrun, vireonix], {
    tracker, requiresTools: true, promptChars: 12000, maxOutputTokens: 8192,
    allowTextToolFallback: true,
  });
  assert.equal(ranked.textProtocolFallback, true);
  assert.deepEqual(ranked.plan.map((m) => m.provider), ['blockrun']);
  const line = formatRouteDecision({
    callPurpose: 'task', requiresTools: true, promptChars: 12000,
    decisions: ranked.decisions, fellBack: true, textProtocolFallback: true,
  });
  assert.match(line, /slow no-cap text-protocol fallback: blockrun\//);
  const slowPart = line.split('slow no-cap text-protocol fallback:')[1] || '';
  assert.doesNotMatch(slowPart, /vireonix\/auto/);

  const calls = [];
  const result = await completeWithFailover([flm, kilo, blockrun, vireonix],
    [{ role: 'user', content: 'build the thing' }],
    async (m) => { calls.push(m.provider); return reply('ok'); },
    tracker,
    { fastRoutePreference: true, requiresTools: true, promptChars: 12000, callPurpose: 'task',
      allowTextToolFallback: true });
  assert.equal(result.model.provider, 'blockrun');
  assert.deepEqual(calls, ['blockrun']);
  assert.equal(tracker.parkedProviders.length, 0);

  // The CLI turn adapter must forward allowTextToolFallback; dropping it in
  // the option projection silently put parked fast routes back in the plan.
  const turnCalls = [];
  const turn = await runFailoverTurn(flm, [flm, kilo, blockrun],
    [{ role: 'user', content: 'build the thing' }], tracker,
    async (m) => { turnCalls.push(m.provider); return reply('ok'); },
    new Map(),
    { fastRoutePreference: true, requiresTools: true, promptChars: 12000,
      callPurpose: 'task', allowTextToolFallback: true });
  assert.equal(turn.responseRoute.provider, 'blockrun');
  assert.deepEqual(turnCalls, ['blockrun']);
});

test('round4 c5: last-good sticky route persists per prompt+model across slices and stays warm when slow', async () => {
  const root = await temp('tc-round4-sticky-');
  const file = path.join(root, 'sticky-routes.json');
  try {
    let clock = 1000;
    const scope = 'promptA15:flm/auto';
    const first = new StickyRoutes({ file, scope, now: () => clock });
    first.record('fast', direct('flm'), 100);
    first.record('fast', direct('blockrun'), 90_000, { lastGood: true });
    assert.equal(first.stickyKey('fast'), 'blockrun/nvidia/nemotron-3-super-120b');
    // New CLI process for an auto-continue slice: same prompt+model, new object.
    clock = 60_000;
    const resumed = new StickyRoutes({ file, scope, now: () => clock });
    assert.equal(resumed.stickyKey('fast'), 'blockrun/nvidia/nemotron-3-super-120b',
      'slow route that just answered stays warm in the resumed slice');
    // A different model for the same prompt has its own bucket.
    const otherModel = new StickyRoutes({ file, scope: 'promptA15:kilo/kilo-auto/free', now: () => clock });
    assert.equal(otherModel.stickyKey('fast'), null);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('round4 c12: 4096-context routes fit prompts up to their real budget and Horde trims its own transcript', () => {
  const fake4k = { provider: 'ovh', id: 'Qwen3.5-9B', auth: 'none', tools: true, ctx: 4096 };
  const fit = routeCapabilityDecision(fake4k, { requiresTools: true, promptChars: 2732 * 4, maxOutputTokens: 8192 });
  assert.equal(fit.ok, true, fit.reason);
  const tooBig = routeCapabilityDecision(fake4k, { requiresTools: true, promptChars: 3900 * 4, maxOutputTokens: 8192 });
  assert.equal(tooBig.ok, false);
  const horde = direct('horde');
  const hordeFit = routeCapabilityDecision(horde, { requiresTools: false, promptChars: 30_000, maxOutputTokens: 8192 });
  assert.equal(hordeFit.ok, true, 'Horde call path trims the transcript to (ctx - output)');
});

test('round4 c20: write_file replaces a god-file with a real re-export shim but still refuses a stub wipe', async () => {
  const root = await temp('tc-round4-c20-');
  const app = path.join(root, 'app.js');
  const ctx = { root, approve: async () => true };
  try {
    await fs.writeFile(app, Array.from({ length: 60 }, (_, i) => `function f${i}() { return ${i}; }`).join('\n') + '\n');
    await runTool('read_file', { path: 'app.js' }, ctx);
    const shim = "'use strict';\nconst config = require('./src/config.js');\nconst math = require('./src/math.js');\nconst store = require('./src/store.js');\nmodule.exports = { ...config, ...math, ...store };\n";
    const ok = await runTool('write_file', { path: 'app.js', content: shim }, ctx);
    assert.match(ok, /Wrote 5 lines/);
    assert.equal(await fs.readFile(app, 'utf8'), shim);
    const big = path.join(root, 'big.js');
    await fs.writeFile(big, Array.from({ length: 60 }, (_, i) => `function g${i}() { return ${i}; }`).join('\n') + '\n');
    await runTool('read_file', { path: 'big.js' }, ctx);
    const stub = await runTool('write_file', { path: 'big.js', content: 'module.exports = {};\n' }, ctx);
    assert.match(stub, /write_file rejected: big\.js already has 60 lines/);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('provider exhaustion: model parks persist across slices and clear on a real success', async () => {
  const root = await temp('tc-round4-parks-');
  const file = path.join(root, 'model-parks.json');
  try {
    let clock = 10_000;
    const a = new FailureTracker({ now: () => clock });
    attachModelParks(a, file, { now: () => clock });
    a.parkModel('kilo', 'kilo-auto/free', 60_000);
    assert.equal(a.modelParked('kilo', 'kilo-auto/free'), true);
    assert.equal(loadModelParks(file, clock).has('kilo/kilo-auto/free'), true);
    clock = 20_000;
    const b = new FailureTracker({ now: () => clock });
    attachModelParks(b, file, { now: () => clock });
    assert.equal(b.modelParked('kilo', 'kilo-auto/free'), true,
      'resumed process sees the timed-out route as not this route now');
    b.recordSuccess('kilo', 'kilo-auto/free');
    assert.equal(b.modelParked('kilo', 'kilo-auto/free'), false);
    assert.equal(loadModelParks(file, clock).has('kilo/kilo-auto/free'), false);
    assert.equal(modelParksPath(), path.join(os.homedir(), '.termux-code', 'model-parks.json'));
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});
