import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  uniqueModuleRoutes, codeModulePrompt, docModulePrompt, cleanModuleText,
  buildBuildTestContent, runModuleSwarm, moduleSwarmApplies,
} from '../lib/module-swarm.mjs';

function fakeRoute(provider, id, auth = provider === 'horde' ? 'horde' : 'none') {
  return { provider, id, auth };
}

function codeFor(rel) {
  const base = path.basename(rel, '.mjs');
  const num = /(\d+)/.exec(rel)?.[1] || '1';
  return `export const ${base} = {\n  id: ${Number(num)},\n  name: 'Settlement Rule ${num}',\n    desc: 'Settlement descriptor for module ${num}',
\n};\nexport function settle${num}(amount, rate = 2) {\n  if (typeof amount !== 'number' || amount < 0) return 0;\n  return Math.round(amount * rate) / 100;\n}\n`;
}

function docFor(rel) {
  const base = path.basename(rel);
  return `# Settlement Policy ${base}\n\nThis policy note explains how settlement amounts are calculated for ${base}. Fees are computed from the gross amount using the effective rate and rounded to cents before posting.\n\n1. Read the gross amount and rate.\n2. Multiply the amount by the rate and round to two decimals.\n3. Post the fee against the ledger entry.\n\nExample: an amount of 200 at rate 2 produces a fee of 4.00 in the settlement ledger.\n\nThis document is unique to ${base} and records the reviewable procedure for operators.\n`;
}

test('moduleSwarmApplies is limited to settlement-ledger module builds, never HookWatch', () => {
  assert.equal(moduleSwarmApplies('Build a complete settlement ledger toolkit with 79 modules, each markdown module a settlement policy note.'), true);
  assert.equal(moduleSwarmApplies('Build "HookWatch" webhook capture app; POST /hook/:source; settlement ledger toolkit is unrelated.'), false);
  assert.equal(moduleSwarmApplies('Build a local webhook capture and replay dashboard'), false);
  assert.equal(moduleSwarmApplies(''), false);
});

test('runModuleSwarm refuses a non-settlement task even when called directly', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'module-swarm-gate-'));
  let calls = 0;
  const res = await runModuleSwarm({
    root,
    plan: ['hookwatch/server.mjs', 'hookwatch/test/hookwatch.test.mjs', 'hookwatch/README.md'],
    routes: [fakeRoute('freeai', 'free-ai')],
    originalPrompt: 'Build "HookWatch": POST /hook/:source, persist events, HMAC verification, SSRF guard and tests.',
    complete: async () => { calls += 1; return { text: codeFor('src/m01.mjs') }; },
    log: () => {},
  });
  assert.equal(res.ran, false);
  assert.equal(calls, 0, 'no route call is made for a non-settlement build');
  assert.deepEqual(res.landed, []);
  await assert.rejects(fs.access(path.join(root, 'hookwatch/server.mjs')));
  await fs.rm(root, { recursive: true, force: true });
});

test('uniqueModuleRoutes keeps freeai and at most two Horde routes, never venice-guest', () => {
  const routes = uniqueModuleRoutes([
    fakeRoute('horde', 'worker-a'),
    fakeRoute('horde', 'worker-b'),
    fakeRoute('horde', 'worker-c'),
    fakeRoute('venice-guest', 'venice', 'venice-guest'),
    fakeRoute('freeai', 'free-ai'),
  ]);
  assert.deepEqual(routes.map((r) => `${r.provider}/${r.id}`), ['freeai/free-ai', 'horde/worker-a', 'horde/worker-b']);
});

test('cleanModuleText unwraps fences and prose for code and doc files', () => {
  const fenced = cleanModuleText('Here is the file:\n```js\nexport const a = { id: 1 };\n```\nDone.', 'src/m07.mjs');
  assert.equal(fenced, 'export const a = { id: 1 };');
  const md = cleanModuleText('```markdown\n# Heading\n\nBody text.\n```', 'docs/01.md');
  assert.match(md, /^# Heading/);
  assert.equal(docModulePrompt('docs/01-rule.md').includes('numbered procedure'), true);
  assert.equal(codeModulePrompt('src/m07.mjs').includes('ledger07'), true);
});

test('runModuleSwarm fans out one module per route, validates/writes each, and passes the generated build test', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'module-swarm-'));
  const plan = ['src/m01.mjs', 'src/m02.mjs', 'src/m03.mjs', 'docs/01-rule.md', 'docs/02-rule.md', 'build.test.mjs'];
  const routes = [fakeRoute('freeai', 'free-ai'), fakeRoute('horde', 'worker-a')];
  const active = new Map(routes.map((r) => [`${r.provider}/${r.id}`, 0]));
  const maxActive = new Map(routes.map((r) => [`${r.provider}/${r.id}`, 0]));
  const calls = [];
  let secondOnFirstRouteStartedAfterFirstFinished = false;
  let firstOnRouteFinished = false;
  const complete = async (route, messages) => {
    const key = `${route.provider}/${route.id}`;
    active.set(key, active.get(key) + 1);
    maxActive.set(key, Math.max(maxActive.get(key), active.get(key)));
    const prompt = messages[messages.length - 1].content;
    const rel = /(?:src|docs)\/[\w.-]+\.(?:mjs|md)/.exec(prompt)[0];
    calls.push({ key, rel });
    await new Promise((r) => setTimeout(r, 20));
    if (rel !== 'src/m01.mjs' && key === 'freeai/free-ai') secondOnFirstRouteStartedAfterFirstFinished = true;
    if (rel === 'docs/02-rule.md') {
      // transient invalid doc first, then doc on retry works
      active.set(key, active.get(key) - 1);
      if (!calls.some((c) => c.rel === rel && c.failedOnce)) {
        calls.push({ rel, failedOnce: true });
        throw new Error('simulated route failure');
      }
      return { text: docFor(rel) };
    }
    active.set(key, active.get(key) - 1);
    if (rel === 'src/m01.mjs') firstOnRouteFinished = true;
    return { text: rel.endsWith('.mjs') ? codeFor(rel) : docFor(rel) };
  };
  const landed = [];
  const res = await runModuleSwarm({
    root, plan, routes, complete,
    onLanded: async (rel) => { landed.push(rel); },
    log: () => {},
    maxAttempts: 3,
  });
  assert.equal(res.ran, true);
  assert.deepEqual(res.failed, []);
  assert.equal(res.testOk, true);
  assert.equal(res.remaining.length, 0);
  // Only one in-flight job per route, ever.
  for (const count of maxActive.values()) assert.ok(count <= 1, 'a route ran two module jobs at once');
  // Real files and passing build test exist on disk.
  for (const rel of ['src/m01.mjs', 'src/m02.mjs', 'src/m03.mjs', 'docs/01-rule.md', 'docs/02-rule.md', 'build.test.mjs']) {
    const body = await fs.readFile(path.join(root, rel), 'utf8');
    assert.ok(body.trim().length > 0);
  }
  const m01 = await import(`file://${path.join(root, 'src/m01.mjs')}`);
  assert.equal(typeof m01.settle01, 'function');
  assert.equal(m01.settle01(200, 2), 4);
  assert.ok(landed.includes('docs/02-rule.md'));
  const testBody = await fs.readFile(path.join(root, 'build.test.mjs'), 'utf8');
  assert.match(testBody, /every settlement module exports/);
  assert.equal(buildBuildTestContent(['src/m01.mjs']).includes('src/m01.mjs'), true);
});

test('runModuleSwarm rewrites an invalid existing module and keeps a valid existing module unchanged', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'module-swarm-repair-'));
  await fs.mkdir(path.join(root, 'src'), { recursive: true });
  await fs.writeFile(path.join(root, 'src/m01.mjs'), codeFor('src/m01.mjs'));
  await fs.writeFile(path.join(root, 'src/m02.mjs'), 'export const m02 = () => ({ fee: 1 });\n');
  const routes = [fakeRoute('freeai', 'free-ai')];
  const seen = [];
  const res = await runModuleSwarm({
    root, plan: ['src/m01.mjs', 'src/m02.mjs'], routes, runTest: false,
    complete: async (_route, messages) => {
      const rel = /src\/[\w.-]+\.mjs/.exec(messages[1].content)[0];
      seen.push(rel);
      return { text: codeFor(rel) };
    },
    log: () => {},
  });
  assert.deepEqual(seen, ['src/m02.mjs']);
  assert.deepEqual(res.failed, []);
  assert.ok(res.skipped.includes('src/m01.mjs'));
  assert.ok(res.landed.includes('src/m02.mjs'));
  const m02 = await import(`file://${path.join(root, 'src/m02.mjs')}?t=${Date.now()}`);
  assert.equal(typeof m02.m02, 'object');
});
