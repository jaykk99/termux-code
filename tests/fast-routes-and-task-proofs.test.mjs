/**
 * Regression tests for the 2026-12-28 fast-routes + task-proof job:
 * 1. fast task calls prefer FLM/Kilo over slow/tool-less routes, cap wait,
 *    and fall back down the list (route decision rows printed).
 * 2. case 1 proof sees the case HOME and a scraper's fixed port.
 * 3. case 3 missing test script blocks the finish.
 * 4. case 5 wrong-path write to work/races.mjs lands on top-level races.mjs.
 * 5. case 12 a dead route is parked/dropped and fails over without retry spam.
 * 6. case 20 a false "public API identical" claim is refused against exports.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { directModels } from '../lib/models.mjs';
import {
  rankFastRoutes, routeCapabilityDecision, formatRouteDecision,
  FAST_DIRECT_ROUTE_WAIT_MS,
} from '../lib/fast-routing.mjs';
import { completeWithFailover, routeTimeoutMsFor } from '../lib/failover.mjs';
import { redirectWrongPath, runTool } from '../lib/tools.mjs';
import { checkFinishDeliverables, hasFinishContract } from '../lib/finish-checks.mjs';
import { evaluateAnswerChecklist } from '../lib/thinking-system.mjs';
import { seedWorkspaceFixture } from '../lib/workspace-fixtures.mjs';
import { proofCheck } from '../benchmarks/route-speed-after-harness.mjs';

const temp = (prefix) => fs.mkdtemp(path.join(os.tmpdir(), prefix));
const direct = (provider) => {
  const m = directModels({}).find((x) => x.provider === provider);
  assert.ok(m, `${provider} route is registered`);
  return m;
};

test('fast routing prefers FLM/Kilo with tools, drops Inferway, and caps fast wait', () => {
  const inferway = direct('inferway');
  const flm = direct('flm');
  const kiloAuto = directModels({}).find((m) => m.id === 'kilo-auto/free');
  const flint = directModels({}).find((m) => m.id === 'recursive/flint-v1.1:free');
  assert.ok(kiloAuto && flint, 'Kilo free ids are registered');
  assert.equal(kiloAuto.tools, true);
  assert.equal(flint.tools, true);

  const ranked = rankFastRoutes([inferway, flm, kiloAuto], {
    requiresTools: true, promptChars: 2000, maxOutputTokens: 2048,
  });
  assert.equal(ranked.plan[0].provider, 'flm');
  assert.ok(!ranked.plan.some((m) => m.provider === 'inferway'), 'tool-less Inferway is dropped');
  const dropped = ranked.decisions.find((d) => d.route.startsWith('inferway/'));
  assert.equal(dropped.kept, false);
  assert.match(dropped.reason, /no native tools/i);
  assert.match(formatRouteDecision({ callPurpose: 'task', requiresTools: true, promptChars: 2000, decisions: ranked.decisions }), /kept: .*flm/);

  assert.equal(routeCapabilityDecision(inferway, { requiresTools: true }).ok, false);
  assert.equal(routeCapabilityDecision(flm, { requiresTools: true }).ok, true);

  const fastCap = routeTimeoutMsFor({ routeTimeoutMs: 60_000, timeouts: { callWaitMs: 55_000 } }, 0, flm);
  assert.ok(fastCap <= FAST_DIRECT_ROUTE_WAIT_MS, `fast route wait cap is ${fastCap}ms`);
});

test('fast failover picks the fastest capable route, prints decision, and falls back on error', async () => {
  const inferway = direct('inferway');
  const flm = direct('flm');
  const apiaifree = direct('apiaifree');
  const calls = [];
  const events = [];
  const replyFor = (m) => ({ text: `ok from ${m.provider}`, model: m.id });
  const first = await completeWithFailover([inferway, apiaifree, flm], [], async (m) => {
    calls.push(m.provider);
    return replyFor(m);
  }, null, {
    fastRoutePreference: true, requiresTools: true, promptChars: 1000,
    callPurpose: 'task', onEvent: (e) => events.push(e),
  });
  assert.equal(first.model.provider, 'flm');
  assert.deepEqual(calls, ['flm']);
  assert.ok(events.some((e) => e.type === 'route-plan' && e.callPurpose === 'task'));
  assert.ok(events.some((e) => e.type === 'route-decision' && e.decision === 'kept' && e.provider === 'flm'));

  const fallbackCalls = [];
  const fallbackEvents = [];
  const second = await completeWithFailover([inferway, apiaifree, flm], [], async (m) => {
    fallbackCalls.push(m.provider);
    if (m.provider === 'flm') throw new Error('flm down');
    return replyFor(m);
  }, null, {
    fastRoutePreference: true, requiresTools: true, promptChars: 1000,
    callPurpose: 'repair', onEvent: (e) => fallbackEvents.push(e),
  });
  assert.equal(second.model.provider, 'apiaifree');
  assert.deepEqual(fallbackCalls, ['flm', 'apiaifree']);
  assert.ok(fallbackEvents.some((e) => e.type === 'route-decision' && e.decision === 'dropped' && e.provider === 'flm'));
  assert.ok(fallbackEvents.some((e) => e.type === 'route-decision' && e.decision === 'kept' && e.provider === 'apiaifree'));
});

test('case 3: a missing required test script blocks the finish gate', async () => {
  const dir = await temp('tc-c3-');
  const prompt = 'Write a POSIX-ish bash script that parses a nested JSON config file without jq or python, extracting a dotted key path with array indexes. Add a test script covering 15 cases including escapes and missing keys, and show it passing.';
  try {
    await fs.writeFile(path.join(dir, 'jsonpath.sh'), '#!/usr/bin/env bash\necho ok\n');
    assert.equal(hasFinishContract(prompt), true);
    const missing = await checkFinishDeliverables(dir, prompt, { changed: ['jsonpath.sh'], runScripts: false });
    assert.equal(missing.ok, false);
    assert.ok(missing.issues.some((i) => i.code === 'missing-deliverable' && i.file === 'test script'));
    const checklist = evaluateAnswerChecklist(prompt, { changed: ['jsonpath.sh'], checks: [] });
    assert.ok(checklist.some((c) => c.id === 'test-script' && !c.ok));

    await fs.writeFile(path.join(dir, 'test.sh'), '#!/usr/bin/env bash\nexit 0\n');
    const fixed = await checkFinishDeliverables(dir, prompt, { changed: ['jsonpath.sh', 'test.sh'], runScripts: false });
    assert.ok(!fixed.issues.some((i) => i.code === 'missing-deliverable' && i.file === 'test script'));
    const checklistOk = evaluateAnswerChecklist(prompt, {
      changed: ['jsonpath.sh', 'test.sh'],
      checks: [{ command: 'bash test.sh', status: 'passed', output: '15 passed' }],
    });
    assert.ok(checklistOk.some((c) => c.id === 'test-script' && c.ok));
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('case 5: wrong-path write work/races.mjs is redirected to top-level races.mjs', async () => {
  const dir = await temp('tc-c5-');
  try {
    await fs.writeFile(path.join(dir, 'races.mjs'), '// original\n');
    assert.equal(redirectWrongPath(dir, 'work/races.mjs'), 'races.mjs');
    const out = await runTool('write_file', { path: 'work/races.mjs', content: '// fixed\n' }, {
      root: dir, approve: async () => true, guardPath: () => null,
    });
    assert.match(String(out), /path fix|Wrote/);
    assert.equal(await fs.readFile(path.join(dir, 'races.mjs'), 'utf8'), '// fixed\n');
    assert.equal(await fs.stat(path.join(dir, 'work', 'races.mjs')).then(() => true).catch(() => false), false);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('case 12: a dead/empty fast route is parked and fails over on the next route without retry spam', async () => {
  const flm = direct('flm');
  const apiaifree = direct('apiaifree');
  const kilo = direct('kilo');
  const tracker = {
    isQuotaBlocked: () => false,
    isCoolingDown: () => false,
    modelParked: (provider) => provider === 'apiaifree',
    isBadModel: () => false,
    isRunFailed: (provider) => provider === 'flm',
    routeErrorDeprioritized: () => false,
  };
  const ranked = rankFastRoutes([flm, apiaifree, kilo], { tracker, requiresTools: true, promptChars: 500 });
  assert.deepEqual(ranked.plan.map((m) => m.provider), ['kilo']);
  assert.ok(ranked.decisions.some((d) => d.route.startsWith('flm/') && /failed earlier|failed twice|parked/i.test(d.reason)));
  assert.ok(ranked.decisions.some((d) => d.route.startsWith('apiaifree/') && /parked/i.test(d.reason)));

  const calls = [];
  const result = await completeWithFailover([flm, apiaifree], [], async (m) => {
    calls.push(m.provider);
    if (m.provider === 'flm') return { text: '' };
    return { text: 'answered by next route' };
  }, null, {
    fastRoutePreference: true, requiresTools: true, promptChars: 500, callPurpose: 'task',
  });
  assert.equal(result.model.provider, 'apiaifree');
  // One same-route format retry is allowed, then the dead route is parked
  // and the next healthy route answers; it is not retried on later steps.
  assert.ok(calls.filter((p) => p === 'flm').length <= 2, 'dead empty route is not retried beyond one format nudge');
  assert.equal(calls.filter((p) => p === 'apiaifree').length, 1);
});

test('case 20: a false "public API identical" claim is refused against real exports', async () => {
  const dir = await temp('tc-c20-');
  const prompt = 'Take a 1200-line file with tangled responsibilities, split it into modules with clear boundaries, keep the public API identical, and prove it with the existing test suite plus a coverage comparison before and after.';
  try {
    await fs.writeFile(path.join(dir, 'app.orig.js'), 'module.exports = { alpha() { return 1; }, beta() { return 2; }, gamma() { return 3; } };\n');
    await fs.writeFile(path.join(dir, 'app.js'), 'module.exports = { alpha() { return 1; } };\n');
    assert.equal(hasFinishContract(prompt), true);
    const bad = await checkFinishDeliverables(dir, prompt, { changed: ['app.js'], runScripts: false });
    assert.equal(bad.ok, false);
    const issue = bad.issues.find((i) => i.code === 'api-mismatch');
    assert.ok(issue, 'api-mismatch issue is reported');
    assert.match(issue.message, /exports 3 keys and app\.js exports 1/);
    assert.match(issue.message, /2 missing/);

    await fs.writeFile(path.join(dir, 'app.js'), 'module.exports = { alpha() { return 1; }, beta() { return 2; }, gamma() { return 3; } };\n');
    const good = await checkFinishDeliverables(dir, prompt, { changed: ['app.js'], runScripts: false });
    assert.ok(!good.issues.some((i) => i.code === 'api-mismatch'));
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('case 1: proof runs with the case HOME and serves a scraper fixed port', async () => {
  const base = await temp('tc-c1-');
  const work = path.join(base, 'work');
  const home = path.join(base, 'home');
  await fs.mkdir(work, { recursive: true });
  await fs.mkdir(home, { recursive: true });
  const port = await new Promise((resolve, reject) => {
    const s = net.createServer();
    s.once('error', reject);
    s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); });
  });
  const prompt = 'Build a Python scraper for a local fixture site (10 pages, served from a local http.server) that respects a token bucket of 2 req/s, retries 5xx with exponential backoff, resumes from a state file after interruption, and writes JSONL. Prove it: kill it mid-run, restart, and show no duplicate rows and no missing rows.';
  try {
    seedWorkspaceFixture(work, prompt);
    const scraper = `#!/usr/bin/env python3
import json, os, sys, urllib.request
BASE_URL = "http://127.0.0.1:${port}"
STATE_FILE = "scraper_state.json"
OUTPUT_FILE = "scraper_output.jsonl"
def main():
    if "--help" in sys.argv:
        print("usage: scraper.py")
        return
    if os.environ.get("HOME") != ${JSON.stringify(home)}:
        print("wrong HOME: " + str(os.environ.get("HOME")), file=sys.stderr)
        sys.exit(3)
    with open(OUTPUT_FILE, "w") as f:
        for i in range(1, 11):
            url = BASE_URL + "/page-%02d.html" % i
            for attempt in range(3):
                try:
                    body = urllib.request.urlopen(url, timeout=5).read().decode("utf-8")
                    break
                except Exception:
                    if attempt == 2:
                        raise
            f.write(json.dumps({"url": url, "title": body.split("<title>")[1].split("</title>")[0]}) + "\\n")
if __name__ == "__main__":
    main()
`;
    await fs.writeFile(path.join(work, 'scraper.py'), scraper);
    const proof = await proofCheck({ id: 'c1-scraper', work, home }, { json: null, answer: '', verified: false });
    assert.equal(proof.pass, true, proof.note);
    assert.match(proof.note, /rows=10 unique=10/);
  } finally {
    await fs.rm(base, { recursive: true, force: true });
  }
});
