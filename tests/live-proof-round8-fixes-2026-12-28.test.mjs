/**
 * Round-8 regression tests (2026-12-28 live-proof job):
 * 1. c1 finish gate checks atomic JSONL row writes and guarded JSON reads;
 *    task context gives the guarded loader + atomic temp/rename shape.
 * 2. A non-zero process exit is never a proof pass.
 * 3. Route timeout slice parks persist across resumed slices/processes (TTL).
 * 4. Fast direct routes do not sleep on another provider's Retry-After hint.
 * 5. A resumed process credits already-landed checked files (no repeat partial).
 * 6. Phase timing records queue/stream/tool/finish-gate/retry-sleep per route.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { FailureTracker, completeWithFailover } from '../lib/failover.mjs';
import { directModels } from '../lib/models.mjs';
import { checkFinishDeliverables } from '../lib/finish-checks.mjs';
import { buildThinkingNotes, thinkingNotesPrompt } from '../lib/thinking-system.mjs';
import { scraperAtomicRowsOk, scraperGuardedJsonOk, proofPassWithExit, SCRAPER_SHAPE_CONTEXT as SHAPE } from '../lib/scraper-shape.mjs';
import { attachSliceParks, loadSliceParks } from '../lib/route-health-store.mjs';
import { completionState } from '../lib/completion-state.mjs';
import { ProviderTiming } from '../lib/provider-swarm.mjs';
import { createOutageSurvivor, FAST_TASK_OUTAGE_BASE_DELAY_MS, FAST_TASK_OUTAGE_MAX_DELAY_MS } from '../lib/outage.mjs';

const C1 = 'Build a Python scraper for a local fixture site (10 pages, served from a local http.server) that respects a token bucket of 2 req/s, retries 5xx with exponential backoff, resumes from a state file after interruption, and writes JSONL. Prove it: kill it mid-run, restart, and show no duplicate rows and no missing rows.';
const temp = (prefix) => fs.mkdtemp(path.join(os.tmpdir(), prefix));
const direct = (provider) => {
  const m = directModels({}).find((x) => x.provider === provider);
  assert.ok(m, `${provider} route is registered`);
  return m;
};

const CANONICAL = `
import argparse, json, os
STATE = "state.json"
OUT = "output.jsonl"
def load_json_guarded(path, default):
    try:
        with open(path, encoding="utf-8") as f:
            return json.load(f)
    except (OSError, ValueError, json.JSONDecodeError):
        return default
def load_rows_guarded(path):
    rows = {}
    try:
        with open(path, encoding="utf-8") as f:
            for line in f:
                line = line.strip()
                if not line: continue
                try:
                    row = json.loads(line)
                except (ValueError, json.JSONDecodeError):
                    continue
                if isinstance(row, dict):
                    rows[row.get("url") or row.get("page") or row.get("id")] = row
    except OSError:
        pass
    return rows
def atomic_write(path, text):
    tmp = path + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        f.write(text); f.flush(); os.fsync(f.fileno())
    os.replace(tmp, path)
def main():
    ap = argparse.ArgumentParser()
    ap.parse_args()
    rows = load_rows_guarded(OUT)
    state = load_json_guarded(STATE, {})
    keys = set(rows) | set(state.get("seen", []))
    atomic_write(STATE, json.dumps({"seen": sorted(keys)}))
    atomic_write(OUT, "".join(json.dumps(r) + "\\n" for r in rows.values()))
if __name__ == "__main__":
    main()
`;

test('round8 c1 gate requires atomic JSONL rows and guarded JSON reads, and the task context gives that shape', async () => {
  assert.equal(scraperAtomicRowsOk(CANONICAL), true);
  assert.equal(scraperGuardedJsonOk(CANONICAL), true);
  const bareAppend = `import json, os\nOUT = "output.jsonl"\nSTATE = "state.json"\ndef save(rows):\n    with open(OUT, "a") as f:\n        for r in rows: f.write(json.dumps(r) + "\\n")\ndef load():\n    try:\n        with open(STATE) as f: return json.load(f)\n    except Exception: return {}\n`;
  assert.equal(scraperAtomicRowsOk(bareAppend), false, 'bare append is not atomic rows');
  const unguardedRead = CANONICAL.replace('    try:\n        with open(path, encoding="utf-8") as f:\n            return json.load(f)\n    except (OSError, ValueError, json.JSONDecodeError):\n        return default', '    with open(path, encoding="utf-8") as f:\n        return json.load(f)');
  assert.notEqual(unguardedRead, CANONICAL);
  assert.equal(scraperGuardedJsonOk(unguardedRead), false, 'unguarded json.load fails the read gate');
  const guardedRowsOnly = CANONICAL.replace('try:\n                    row = json.loads(line)\n                except (ValueError, json.JSONDecodeError):\n                    continue', 'row = json.loads(line)');
  assert.notEqual(guardedRowsOnly, CANONICAL);
  assert.equal(scraperGuardedJsonOk(guardedRowsOnly), false, 'unguarded json.loads line fails the read gate');

  const root = await temp('tc-r8-c1-');
  try {
    const writeScraper = (src) => fs.writeFile(path.join(root, 'scraper.py'), src);
    const rows = [JSON.stringify({ page: 1, url: 'http://127.0.0.1:8765/page-1.html' }), JSON.stringify({ page: 2, url: 'http://127.0.0.1:8765/page-2.html' })].join('\n') + '\n';
    await fs.writeFile(path.join(root, 'output.jsonl'), rows);
    await fs.writeFile(path.join(root, 'state.json'), '{"seen":["http://127.0.0.1:8765/page-1.html","http://127.0.0.1:8765/page-2.html"]}\n');
    await writeScraper(CANONICAL);
    const good = await checkFinishDeliverables(root, C1, { changed: ['scraper.py', 'output.jsonl', 'state.json'] });
    assert.equal(good.ok, true, JSON.stringify(good.issues));

    await writeScraper(bareAppend);
    const badRows = await checkFinishDeliverables(root, C1, { changed: ['scraper.py', 'output.jsonl'] });
    assert.equal(badRows.ok, false);
    assert.ok(badRows.issues.some((i) => i.code === 'scraper-rows-not-atomic'), JSON.stringify(badRows.issues));

    await writeScraper(unguardedRead);
    const badRead = await checkFinishDeliverables(root, C1, { changed: ['scraper.py', 'output.jsonl'] });
    assert.equal(badRead.ok, false);
    assert.ok(badRead.issues.some((i) => i.code === 'scraper-corrupt-state'), JSON.stringify(badRead.issues));
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }

  assert.ok(SHAPE.includes('load_json_guarded'));
  assert.ok(SHAPE.includes('os.replace'));
  assert.ok(SHAPE.includes('set(rows)'));
  const notes = buildThinkingNotes({ prompt: C1 });
  const block = thinkingNotesPrompt(notes);
  assert.match(block, /load_json_guarded/);
  assert.match(block, /temp file plus os\.replace/);
  assert.match(block, /set of keys|set\(rows\)/);
  assert.ok(typeof SHAPE === 'string' && SHAPE.length > 100);
});

test('round8 a non-zero process exit is never a proof pass', () => {
  const passed = { pass: true, note: 'artifact proof passed' };
  assert.equal(proofPassWithExit({ ...passed }, 0).pass, true);
  const failed = proofPassWithExit({ ...passed }, 1);
  assert.equal(failed.pass, false);
  assert.match(failed.note, /process exit=1/);
  assert.equal(proofPassWithExit({ pass: false, note: 'x' }, 0).pass, false);
});

test('round8 timeout slice parks persist across resumed processes and expire, and a success clears them', async () => {
  const root = await temp('tc-r8-parks-');
  const file = path.join(root, 'slice-parks.json');
  let clock = 1_000_000;
  try {
    const a = new FailureTracker({ now: () => clock });
    attachSliceParks(a, file, { now: () => clock });
    const flm = direct('flm');
    a.parkRouteForSlice(flm.provider, flm.id, 'timed out');
    assert.equal(a.isSliceParked(flm.provider, flm.id), true);
    assert.equal(loadSliceParks(file, clock).has(`flm/${flm.id}`), true);

    // A resumed process loads the same timeout park (no dead-route re-probe).
    const b = new FailureTracker({ now: () => clock });
    attachSliceParks(b, file, { now: () => clock });
    assert.equal(b.isSliceParked(flm.provider, flm.id), true);
    assert.match(b.sliceParkReason(flm.provider, flm.id), /earlier slice|timeout/);

    // Auto-continue clears provider 429 parks but keeps route timeout parks.
    b.parkProviderForSlice('kilo', 'rate limited 429');
    b.resetRunFailures({ keepRouteParks: true });
    assert.equal(b.isSliceParked('kilo', 'kilo-auto/free'), false);
    assert.equal(b.isSliceParked(flm.provider, flm.id), true);

    // After the 90s TTL the route is eligible again.
    clock += 91_000;
    assert.equal(b.isSliceParked(flm.provider, flm.id), false);
    const c = new FailureTracker({ now: () => clock });
    attachSliceParks(c, file, { now: () => clock });
    assert.equal(c.isSliceParked(flm.provider, flm.id), false);

    // A real success removes the persisted park at once.
    const d = new FailureTracker({ now: () => clock });
    attachSliceParks(d, file, { now: () => clock });
    d.parkRouteForSlice(flm.provider, flm.id, 'timed out');
    assert.equal(loadSliceParks(file, clock).has(`flm/${flm.id}`), true);
    d.recordSuccess(flm.provider, flm.id);
    assert.equal(loadSliceParks(file, clock).has(`flm/${flm.id}`), false);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('round8 fast direct walk does not sleep on one provider Retry-After hint before the next route', async () => {
  const root = await temp('tc-r8-no-sleep-');
  const flm = direct('flm');
  const apiaifree = direct('apiaifree');
  const noSignupEnv = { ...process.env, HOME: root, TERMUX_CODE_NO_SIGNUP_CAPS_FILE: path.join(root, 'caps.json') };
  try {
    const tracker = new FailureTracker();
    const calls = [];
    const started = Date.now();
    const out = await completeWithFailover([flm, apiaifree], [{ role: 'user', content: 'hi' }], async (m) => {
      calls.push(m.provider);
      if (m.provider === 'flm') {
        const err = new Error('429 Too Many Requests');
        err.status = 429;
        err.retryAfterMs = 1500;
        throw err;
      }
      return { text: 'ok from apiaifree', model: m.id };
    }, tracker, { fastRoutePreference: true, requiresTools: false, promptChars: 50, callPurpose: 'task', noSignupEnv });
    const elapsed = Date.now() - started;
    assert.equal(out.model.provider, 'apiaifree');
    assert.deepEqual(calls, ['flm', 'apiaifree']);
    assert.ok(elapsed < 1000, `fast direct walk must move on without sleeping the 1.5s hint (took ${elapsed}ms)`);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('round8 resumed process credits already-landed checked files as verified', () => {
  const base = {
    stopReason: 'verified_answer',
    verification: 'passed',
    completionCalls: 1,
    toolResults: 2,
    summaryChecks: [{ command: 'deterministic finish check', status: 'passed' }],
    summaryFiles: [],
    finishCheck: { ok: true, deliverables: [], checkedFiles: ['migrate.sql', 'seed.py', 'report.py', 'verify.py', 'ledger.db'] },
    remainingDeliverables: [],
    summaryPlan: [],
  };
  const freshPartial = completionState(base);
  assert.equal(freshPartial.state, 'partial', 'a zero-work first run with unchanged checked files stays partial');
  const resumed = completionState({ ...base, resumed: true });
  assert.equal(resumed.state, 'verified', `resumed process credits landed checked files: ${JSON.stringify(resumed.unmet)}`);
  assert.equal(resumed.unmet.some((u) => /checked file:/.test(u)), false);
});

test('round8 phase timing records queue, stream, tool, finish gate, retry sleep and per-route time', () => {
  let now = 1000;
  const timing = new ProviderTiming({ now: () => now });
  timing.start();
  timing.addPhase('queueMs', 12000);
  timing.addPhase('streamMs', 4500);
  timing.addPhase('toolMs', 3000);
  timing.addPhase('finishGateMs', 900);
  timing.addPhase('retrySleepMs', 0);
  timing.addRouteMs('flm/auto', 12000);
  timing.addRouteMs('kilo/kilo-auto/free', 4500);
  timing.end(now + 20400);
  const summary = timing.summary();
  assert.equal(summary.phaseMs.queueMs, 12000);
  assert.equal(summary.phaseMs.streamMs, 4500);
  assert.equal(summary.phaseMs.toolMs, 3000);
  assert.equal(summary.phaseMs.finishGateMs, 900);
  assert.equal(summary.routeMs['flm/auto'], 12000);
  assert.match(timing.line(), /queue 12\.0s · stream 4\.5s · tool 3\.0s · finish gate 0\.9s · retry sleep 0\.0s/);
  assert.deepEqual(timing.phaseSummary().routeMs, { 'flm/auto': 12000, 'kilo/kilo-auto/free': 4500 });
});

test('round8 fast-route task outage waits are short bounded idle sleeps (10s -> 20s, cap 60s)', () => {
  assert.equal(FAST_TASK_OUTAGE_BASE_DELAY_MS, 10_000);
  assert.equal(FAST_TASK_OUTAGE_MAX_DELAY_MS, 60_000);
  let t = 0;
  const s = createOutageSurvivor({ budgetMs: 600_000, baseDelayMs: FAST_TASK_OUTAGE_BASE_DELAY_MS, maxDelayMs: FAST_TASK_OUTAGE_MAX_DELAY_MS, now: () => t });
  const err = Object.assign(new Error('all routes timed out'), { name: 'FailoverError', attempts: [{ ok: false, error: Object.assign(new Error('queue timeout'), { code: 'TIMEOUT' }) }], zeroRequests: false });
  const d1 = s.decision(err, { eligible: true });
  assert.equal(d1.retry, true);
  assert.equal(d1.delayMs, 10_000, 'first outage sleep is 10s, not the old 30s');
  t += d1.delayMs;
  const d2 = s.decision(err, { eligible: true });
  assert.equal(d2.delayMs, 20_000, 'second outage sleep is 20s, not the old 60s');
  t += d2.delayMs;
  const d3 = s.decision(err, { eligible: true });
  assert.equal(d3.delayMs, 40_000);
  t += d3.delayMs;
  const d4 = s.decision(err, { eligible: true });
  assert.equal(d4.delayMs, 60_000, 'delay caps at 60s');
});

test('round8 proof harness treats --pages default="10" as an integer count, not page filenames', async () => {
  const { scraperPagesArgIsInt } = await import('../lib/scraper-shape.mjs');
  assert.equal(scraperPagesArgIsInt('ap.add_argument("--pages", default="10", help="x")'), true);
  assert.equal(scraperPagesArgIsInt("ap.add_argument('--pages', type=int, default=10)"), true);
  assert.equal(scraperPagesArgIsInt('n = int(args.pages)'), true);
  assert.equal(scraperPagesArgIsInt('ap.add_argument("--pages", nargs="+", default=["page-01.html"])'), false);
  assert.equal(scraperPagesArgIsInt('ap.add_argument("--pages", default="page-01.html")'), false);
  // The live round-8 run-1 scraper line that triggered the harness bug:
  assert.equal(scraperPagesArgIsInt('ap.add_argument("--pages", default="10", help="Number of pages to scrape (default 10)")'), true);
});

test('round8 proof harness treats --pages default="1-10" + parse_pages as a spec string, not page filenames', async () => {
  const { scraperPagesArgIsInt, scraperPagesArgSpec } = await import('../lib/scraper-shape.mjs');
  const run3 = 'ap.add_argument("--pages", default="1-10",\n                    help="pages to fetch, e.g. 1-10 or 1,3,5 (default 1-10)")\n';
  const parse = 'def parse_pages(spec):\n    pages=[]\n    for part in spec.split(","):\n        if "-" in part: a,b=part.split("-")\n    return pages\n';
  assert.equal(scraperPagesArgIsInt(run3 + parse), false);
  assert.equal(scraperPagesArgSpec(run3 + parse), '1-10');
  assert.equal(scraperPagesArgSpec('ap.add_argument("--pages", nargs="+", default=["page-01.html"])'), null);
  assert.equal(scraperPagesArgSpec('ap.add_argument("--pages", default="10")'), null);
  assert.equal(scraperPagesArgSpec('ap.add_argument("--pages", default="page-01.html")'), null);
});
