/**
 * Round-7 regression tests (2026-12-28 live-proof job):
 * 1. Background Horde filler yields and cancels while a live task lock is held.
  * 2. A timed-out route or 429 provider is slice-parked, not called again.
 * 3. Vireonix (slow) sorts after fast routes; zero-delay re-walk has no idle sleep.
 * 4. Build prompt has a numbered re-entry idempotency requirement for stateful tasks.
 * 5. Deterministic finish gates cover c1 JSONL duplicates and c2 SQLite artifacts.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { directModels } from '../lib/models.mjs';
import { FailureTracker, completeWithFailover, retryChainWalk, rememberQuotaBackoff } from '../lib/failover.mjs';
import { rankFastRoutes, ROUTE_SPEED_MS } from '../lib/fast-routing.mjs';
import { runHordeGlmFillerCall } from '../lib/model-daily-plan.mjs';
import { acquireLiveTaskLock, liveTaskActive, liveTaskLockPath } from '../lib/live-task-priority.mjs';
import { buildThinkingNotes, thinkingNotesPrompt, persistenceIdempotencyRequired, PERSISTENCE_IDEMPOTENCY_REQUIREMENT } from '../lib/thinking-system.mjs';
import { checkFinishDeliverables, hasFinishContract, scraperPersistenceTaskRequested, sqliteInvoiceTaskRequested } from '../lib/finish-checks.mjs';
import { execSqliteScript } from '../lib/sqlite-verify.mjs';
import { turn } from '../bin/termux-code.mjs';
import { runTool } from '../lib/tools.mjs';

const C1 = 'Build a Python scraper for a local fixture site (10 pages, served from a local http.server) that respects a token bucket of 2 req/s, retries 5xx with exponential backoff, resumes from a state file after interruption, and writes JSONL. Prove it: kill it mid-run, restart, and show no duplicate rows and no missing rows.';
const C2 = 'Create a schema for customers/invoices/line-items with money stored as integer cents, write a migration script, seed 500 rows, and produce three queries: outstanding balance per customer, revenue by month, and the top 10 overdue invoices. Verify totals against an independently computed sum.';
const temp = (prefix) => fs.mkdtemp(path.join(os.tmpdir(), prefix));
const direct = (provider) => {
  const m = directModels({}).find((x) => x.provider === provider);
  assert.ok(m, `${provider} route is registered`);
  return m;
};

test('round7 filler yields before submit and cancels an in-flight Horde job when a live task starts', async () => {
  const root = await temp('tc-r7-fill-');
  const lockPath = path.join(root, 'live-task.lock');
  const env = { ...process.env, TERMUX_CODE_LIVE_TASK_LOCK: lockPath, HOME: root };
  try {
    // Already active: no submit at all.
    const held = acquireLiveTaskLock({ env, lockPath, reason: 'test live task' });
    let called = 0;
    const skipped = await runHordeGlmFillerCall({
      env,
      completeImpl: async () => { called += 1; return { text: 'OK' }; },
    });
    assert.equal(called, 0, 'no Horde call when a live task lock is active');
    assert.equal(skipped.yielded, true);
    assert.equal(skipped.counted, false);
    held.release();
    assert.equal(liveTaskActive({ env, lockPath }), null);

    // Mid-flight: the filler cancels the submitted job and returns yielded.
    const cancelled = [];
    const pending = runHordeGlmFillerCall({
      env,
      cancelJobImpl: async ({ jobId }) => { cancelled.push(jobId); return { cancelled: true }; },
      completeImpl: async (model, messages, e, tools, opts) => {
        opts.onJobId?.('job-live-priority-1');
        return await new Promise((resolve, reject) => {
          opts.signal?.addEventListener('abort', () => reject(new Error('aborted for live task')));
        });
      },
    });
    await new Promise((resolve) => setTimeout(resolve, 30));
    const lock = acquireLiveTaskLock({ env, lockPath, reason: 'test live task mid-flight' });
    const result = await pending;
    lock.release();
    assert.equal(result.yielded, true);
    assert.equal(result.counted, false);
    assert.deepEqual(cancelled, ['job-live-priority-1']);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('round7 timeout route and 429 provider are parked for the rest of the slice', async () => {
  const root = await temp('tc-r7-park-');
  const flm = direct('flm');
  const apiaifree = direct('apiaifree');
  const kiloAuto = directModels({}).find((m) => m.id === 'kilo-auto/free');
  assert.ok(kiloAuto);
  const noSignupEnv = { ...process.env, HOME: root, TERMUX_CODE_NO_SIGNUP_CAPS_FILE: path.join(root, 'caps.json') };
  try {
    const tracker = new FailureTracker();
    const calls = [];
    const first = await completeWithFailover([flm, apiaifree], [{ role: 'user', content: 'hi' }], async (m) => {
      calls.push(m.provider);
      if (m.provider === 'flm') {
        const err = new Error('route timed out');
        err.routeTimeout = true;
        throw err;
      }
      return { text: 'ok from apiaifree', model: m.id };
    }, tracker, { fastRoutePreference: true, requiresTools: false, promptChars: 50, callPurpose: 'task', noSignupEnv });
    assert.equal(first.model.provider, 'apiaifree');
    assert.deepEqual(calls, ['flm', 'apiaifree']);
    assert.equal(tracker.isSliceParked('flm', flm.id), true);
    const second = await completeWithFailover([flm, apiaifree], [{ role: 'user', content: 'hi again' }], async (m) => {
      calls.push(m.provider);
      return { text: 'ok from apiaifree', model: m.id };
    }, tracker, { fastRoutePreference: true, requiresTools: false, promptChars: 50, callPurpose: 'task', noSignupEnv });
    assert.equal(second.model.provider, 'apiaifree');
    assert.deepEqual(calls, ['flm', 'apiaifree', 'apiaifree'], 'timed-out flm is not called again in the slice');

    const tracker2 = new FailureTracker();
    const calls2 = [];
    const r429 = await completeWithFailover([flm, kiloAuto], [{ role: 'user', content: 'hi' }], async (m) => {
      calls2.push(m.provider);
      if (m.provider === 'flm') {
        const err = new Error('429 Too Many Requests');
        err.status = 429;
        throw err;
      }
      return { text: 'ok from kilo', model: m.id };
    }, tracker2, { fastRoutePreference: true, requiresTools: false, promptChars: 50, callPurpose: 'task', noSignupEnv });
    assert.equal(r429.model.provider, 'kilo');
    assert.equal(tracker2.isSliceParked('flm', flm.id), true);
    const again = await completeWithFailover([flm, kiloAuto], [{ role: 'user', content: 'hi again' }], async (m) => {
      calls2.push(m.provider);
      return { text: 'ok from kilo', model: m.id };
    }, tracker2, { fastRoutePreference: true, requiresTools: false, promptChars: 50, callPurpose: 'task', noSignupEnv });
    assert.equal(again.model.provider, 'kilo');
    assert.deepEqual(calls2, ['flm', 'kilo', 'kilo'], '429 provider is not called again in the slice');
    // Reset starts a fresh slice.
    tracker2.resetRunFailures();
    assert.equal(tracker2.isSliceParked('flm', flm.id), false);

    // rememberQuotaBackoff parks the provider for the slice too.
    const tracker3 = new FailureTracker();
    rememberQuotaBackoff(tracker3, 'flm', { status: 429, delayMs: 2500 });
    assert.equal(tracker3.isSliceParked('flm', flm.id), true);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('round7 slow vireonix is ranked after fast routes and zero-delay re-walk never sleeps', async () => {
  assert.ok(ROUTE_SPEED_MS.vireonix >= 60_000);
  const vireonix = direct('vireonix');
  const flm = direct('flm');
  const apiaifree = direct('apiaifree');
  const plain = rankFastRoutes([vireonix, apiaifree, flm], { requiresTools: false, promptChars: 100 });
  assert.equal(plain.plan[0].provider, 'flm', 'lowest-latency healthy fast route is first');
  assert.ok(plain.plan.findIndex((m) => m.provider === 'vireonix') >= 2, 'slow vireonix is after fast routes');
  const ranked = rankFastRoutes([vireonix, apiaifree, flm], {
    requiresTools: false, promptChars: 100,
    sticky: { stickyKey: () => `${apiaifree.provider}/${apiaifree.id}` },
  });
  assert.equal(ranked.plan[0].provider, 'apiaifree', 'sticky last-good healthy route is promoted first');
  assert.ok(ranked.plan.findIndex((m) => m.provider === 'vireonix') >= 2, 'slow vireonix stays after fast routes');

  let sleeps = 0;
  let tries = 0;
  const out = await retryChainWalk(async () => {
    tries += 1;
    if (tries === 1) { const err = new Error('transient walk failure'); err.retryable = true; throw err; }
    return 'ok';
  }, { baseDelayMs: 0, maxDelayMs: 0, maxRetries: 1, shouldRetry: () => true, sleep: async () => { sleeps += 1; } });
  assert.equal(out, 'ok');
  assert.equal(sleeps, 0, 'no idle sleep between calls when the fast route re-walk delay is zero');
});

test('round7 c1/c2 build prompts include a numbered re-entry idempotency requirement', () => {
  assert.equal(scraperPersistenceTaskRequested(C1), true);
  assert.equal(sqliteInvoiceTaskRequested(C2), true);
  assert.equal(persistenceIdempotencyRequired(C1), true);
  assert.equal(persistenceIdempotencyRequired(C2), true);
  assert.equal(persistenceIdempotencyRequired('Write a poem about the sea.'), false);
  for (const prompt of [C1, C2]) {
    const notes = buildThinkingNotes({ prompt });
    assert.ok(notes.steps.some((s) => s.text === PERSISTENCE_IDEMPOTENCY_REQUIREMENT), 'numbered step added');
    const block = thinkingNotesPrompt(notes);
    assert.match(block, /Numbered requirement \d+ \(finish gate\): On re-entry, read what already exists/);
    assert.match(block, /read the existing output rows and state file/);
  }
});

test('round7 c1 deterministic gate fails duplicate JSONL rows and passes unique rows', async () => {
  const root = await temp('tc-r7-c1-');
  try {
    assert.equal(hasFinishContract(C1), true);
    await fs.writeFile(path.join(root, 'scraper.py'), [
      'import argparse, json, os',
      'STATE = "state.json"',
      'OUT = "output.jsonl"',
      'def load_state():',
      '    try:',
      '        with open(STATE) as f:',
      '            return json.load(f)',
      '    except (FileNotFoundError, json.JSONDecodeError, ValueError):',
      '        return {"seen": []}',
      'def atomic_write(path, text):',
      '    tmp = path + ".tmp"',
      '    with open(tmp, "w") as f:',
      '        f.write(text)',
      '    os.replace(tmp, path)',
      'def save_state(state):',
      '    atomic_write(STATE, json.dumps(state))',
      'def write_rows(rows):',
      '    atomic_write(OUT, "".join(json.dumps(r) + "\\n" for r in rows.values()))',
      'def load_existing():',
      '    rows = {}',
      '    try:',
      '        with open(OUT) as f:',
      '            for line in f:',
      '                if line.strip():',
      '                    try:',
      '                        o = json.loads(line)',
      '                        rows[o["url"]] = o',
      '                    except (ValueError, json.JSONDecodeError):',
      '                        continue',
      '    except FileNotFoundError:',
      '        pass',
      '    return rows',
      'def main():',
      '    ap = argparse.ArgumentParser()',
      '    ap.parse_args()',
      'if __name__ == "__main__":',
      '    main()',
      '',
    ].join('\n'));
    await fs.writeFile(path.join(root, 'state.json'), '{"completed":[1,2]}\n');
    const row = (n) => JSON.stringify({ page: n, url: `http://127.0.0.1:8765/page-${n}.html` });
    await fs.writeFile(path.join(root, 'output.jsonl'), [row(1), row(2), row(1)].join('\n') + '\n');
    const bad = await checkFinishDeliverables(root, C1, { changed: ['scraper.py', 'output.jsonl', 'state.json'] });
    assert.equal(bad.ok, false);
    assert.ok(bad.issues.some((i) => i.code === 'duplicate-persisted-row' && /2 unique|duplicate key/.test(i.message)));
    assert.equal(bad.deterministicProves, false);

    await fs.writeFile(path.join(root, 'output.jsonl'), [row(1), row(2)].join('\n') + '\n');
    const good = await checkFinishDeliverables(root, C1, { changed: ['scraper.py', 'output.jsonl', 'state.json'] });
    assert.equal(good.ok, true, JSON.stringify(good.issues));
    assert.equal(good.deterministicProves, true);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('round7 c2 deterministic gate checks the real SQLite schema, rows and integer cents', async () => {
  const root = await temp('tc-r7-c2-');
  try {
    assert.equal(hasFinishContract(C2), true);
    const schema = `CREATE TABLE customers (id INTEGER PRIMARY KEY, name TEXT);\nCREATE TABLE invoices (id INTEGER PRIMARY KEY, customer_id INTEGER, amount_cents INTEGER NOT NULL, status TEXT, issued_date TEXT, due_date TEXT);\nCREATE TABLE line_items (id INTEGER PRIMARY KEY, invoice_id INTEGER, quantity INTEGER, unit_price_cents INTEGER NOT NULL);\n`;
    await fs.writeFile(path.join(root, 'migrate.sql'), schema);
    await fs.writeFile(path.join(root, 'seed.py'), 'import sqlite3\n# INSERT INTO rows\n');
    await fs.writeFile(path.join(root, 'run.py'), 'import sqlite3\n# SELECT outstanding balance per customer, revenue by month, overdue\n# Independent verification: recompute totals and mismatch check\n');
    // Build the fixture through execSqliteScript so this test also
    // runs on Node 20, where node:sqlite does not exist.
    const seedRows = [schema];
    for (let i = 1; i <= 500; i += 1) {
      seedRows.push(`INSERT INTO customers(id,name) VALUES (${i}, 'Customer ${i}');`);
      seedRows.push(`INSERT INTO invoices(id,customer_id,amount_cents,status,issued_date,due_date) VALUES (${i}, ${i}, ${1000 + i}, '${i % 3 === 0 ? 'overdue' : 'paid'}', '2026-01-15', '2026-02-15');`);
    }
    for (let i = 1; i <= 20; i += 1) seedRows.push(`INSERT INTO line_items(id,invoice_id,quantity,unit_price_cents) VALUES (${i}, ${i}, 2, 500);`);
    await execSqliteScript(path.join(root, 'billing.db'), seedRows.join('\n'));
    const good = await checkFinishDeliverables(root, C2, { changed: ['migrate.sql', 'seed.py', 'run.py', 'billing.db'] });
    assert.equal(good.ok, true, JSON.stringify(good.issues));
    assert.equal(good.deterministicProves, true);
    assert.ok(good.checkedFiles.includes('billing.db'));

    // Real (non-integer) money fails the integer-cent gate.
    await execSqliteScript(path.join(root, 'billing.db'),
      'UPDATE invoices SET amount_cents = 12.5 WHERE id = 1');
    const bad = await checkFinishDeliverables(root, C2, { changed: ['migrate.sql', 'seed.py', 'run.py', 'billing.db'] });
    assert.equal(bad.ok, false);
    assert.ok(bad.issues.some((i) => i.code === 'money-not-integer-cents'));

    // Scripts that disagree on the DB filename fail the gate: a fresh proof
    // loads migrate.sql into ledger.db, so report/verify must read ledger.db.
    await fs.writeFile(path.join(root, 'seed.py'), 'import sqlite3\nDB = "billing.db"\n# INSERT INTO rows\n');
    await fs.writeFile(path.join(root, 'run.py'), 'import sqlite3\nDB = "finance.db"\n# SELECT outstanding balance per customer, revenue by month, overdue\n# Independent verification: recompute totals and mismatch check\n');
    const split = await checkFinishDeliverables(root, C2, { changed: ['migrate.sql', 'seed.py', 'run.py', 'billing.db'] });
    assert.ok(split.issues.some((i) => i.code === 'sqlite-db-name-mismatch'), JSON.stringify(split.issues));
    await fs.writeFile(path.join(root, 'run.py'), 'import sqlite3\nDB = "billing.db"\n# SELECT outstanding balance per customer, revenue by month, overdue\n# Independent verification: recompute totals and mismatch check\n');
    const offLedger = await checkFinishDeliverables(root, C2, { changed: ['migrate.sql', 'seed.py', 'run.py', 'billing.db'] });
    assert.ok(offLedger.issues.some((i) => i.code === 'sqlite-db-name-mismatch'), JSON.stringify(offLedger.issues));
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('round7 resumed build with a changed checkpoint can read its existing deliverable (no WALK_READ_ORDER deadlock)', async () => {
  const root = await temp('tc-r7-walk-');
  try {
    await fs.writeFile(path.join(root, 'existing.txt'), 'fixture\n');
    await fs.writeFile(path.join(root, 'scraper.py'), 'print("already landed")\n');
    const prompt = 'Build a script scraper.py that reads a local page and prints a summary. Use write_file.';
    const model = { id: 'x', provider: 'kilo', auth: 'none', label: 'x uncensored' };
    const messages = [{ role: 'system', content: 'sys' }, { role: 'user', content: prompt }];
    const requests = [];
    const metrics = {};
    const readReply = () => ({ text: '', toolCalls: [{ name: 'read_file', args: { path: 'existing.txt' } }], assistantMessage: { role: 'assistant', content: '' } });
    const finalReply = { text: 'Done: verified existing scraper.py.', toolCalls: [], assistantMessage: { role: 'assistant', content: 'Done: verified existing scraper.py.' } };
    const replies = [readReply(), readReply(), finalReply];
    const realLog = console.log;
    console.log = () => {};
    try {
      await turn(model, messages, null, root, async () => {
        requests.push(JSON.stringify(messages));
        return replies.shift() || finalReply;
      }, {}, {
        maxSteps: 5, maxTurns: 5, autoContinue: false, verify: { enabled: false }, buildBudgetMs: 60_000, metrics,
        resumedCheckpoint: { prompt, changed: true, changedFiles: [], coding: true, checks: [{ command: 'deterministic finish check', status: 'passed' }] },
        toolRunner: (name, args, ctx) => runTool(name, args, { ...ctx, approve: async () => true }),
      });
    } finally { console.log = realLog; }
    assert.ok(requests.length >= 2);
    assert.ok(!requests.some((r) => r.includes('WALK_READ_ORDER')), 'resumed checkpoint with changed:true does not hold reads');
    assert.ok(requests[1].includes('fixture'), 'read really ran');
    assert.ok((metrics.reportSteps || []).filter((x) => x.tool === 'read_file').length >= 2, 'second read really ran');
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('round7 self-review research nudge does not loop when web search is unavailable', async () => {
  const root = await temp('tc-r7-selfrev-');
  try {
    const prompt = 'Build a script scraper.py that reads a local page and prints a summary. Use write_file.';
    const model = { id: 'x', provider: 'kilo', auth: 'none', label: 'x uncensored' };
    const messages = [{ role: 'system', content: 'sys' }, { role: 'user', content: prompt }];
    const requests = [];
    const metrics = { searchGap: { query: 'scraper best practice', tried: ['duckduckgo'] } };
    const writeReply = { text: '', toolCalls: [{ name: 'write_file', args: { path: 'scraper.py', content: 'print("real")\n' } }], assistantMessage: { role: 'assistant', content: '' } };
    const finalReply = { text: 'Done: wrote scraper.py.', toolCalls: [], assistantMessage: { role: 'assistant', content: 'Done: wrote scraper.py.' } };
    const replies = [writeReply, finalReply, finalReply, finalReply];
    const realLog = console.log;
    console.log = () => {};
    try {
      await turn(model, messages, null, root, async () => {
        requests.push(JSON.stringify(messages));
        return replies.shift() || finalReply;
      }, {}, {
        maxSteps: 6, maxTurns: 2, autoContinue: false, verify: { enabled: false }, buildBudgetMs: 60_000, metrics, qualityGates: true,
        toolRunner: (name, args, ctx) => runTool(name, args, { ...ctx, approve: async () => true }),
      });
    } finally { console.log = realLog; }
    assert.ok(requests.length >= 2);
    assert.ok(!requests.some((r) => r.includes('[Self-review]')), 'no research self-review nudge when search is already unavailable');
    assert.equal(metrics.selfReviewNudges || 0, 0);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('round7 filler yield poller keeps the event loop alive in a bare child process', async () => {
  // Regression for CI cancelledByParent ("Promise resolution still pending
  // but event loop resolved"): in-process, unrelated ref'd handles mask an
  // unref'd yield poller. In a bare child whose only pending work is the
  // filler awaiting a never-answering completeImpl, an unref'd poller lets
  // the loop resolve and the child exits silently without yielding.
  const root = await temp('tc-r7-bare-');
  try {
    const lockPath = path.join(root, 'live-task.lock');
    const libUrl = new URL('../lib/model-daily-plan.mjs', import.meta.url).href;
    const lockUrl = new URL('../lib/live-task-priority.mjs', import.meta.url).href;
    const childPath = path.join(root, 'child.mjs');
    await fs.writeFile(childPath, [
      `import { runHordeGlmFillerCall } from ${JSON.stringify(libUrl)};`,
      `import { acquireLiveTaskLock } from ${JSON.stringify(lockUrl)};`,
      `const lockPath = ${JSON.stringify(lockPath)};`,
      `const env = { ...process.env, TERMUX_CODE_LIVE_TASK_LOCK: lockPath, HOME: ${JSON.stringify(root)} };`,
      `const pending = runHordeGlmFillerCall({`,
      `  env,`,
      `  cancelJobImpl: async () => ({ cancelled: true }),`,
      `  completeImpl: async (model, messages, e, tools, opts) => {`,
      `    opts.onJobId?.('job-bare-1');`,
      `    return await new Promise((resolve, reject) => {`,
      `      opts.signal?.addEventListener('abort', () => reject(new Error('aborted for live task')));`,
      `    });`,
      `  },`,
      `});`,
      `setTimeout(() => acquireLiveTaskLock({ env, lockPath, reason: 'bare child live task' }), 30);`,
      `const result = await pending;`,
      `console.log('YIELDED=' + String(result.yielded === true));`,
      '',
    ].join('\n'));
    const { execFile } = await import('node:child_process');
    const { promisify } = await import('node:util');
    const { stdout } = await promisify(execFile)(process.execPath, [childPath], { timeout: 20_000 });
    assert.match(stdout, /YIELDED=true/, 'filler yielded instead of the event loop resolving under it');
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});
