import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { isExplicitRepairRequest, runRepairLane } from '../lib/mechanical-lanes.mjs';
import { seedWorkspaceFixture } from '../lib/workspace-fixtures.mjs';

const temp = (prefix = 'tc-fixture-') => fs.mkdtempSync(path.join(os.tmpdir(), prefix));

test('explicit repair request: only direct repair asks trigger the lane', () => {
  assert.equal(isExplicitRepairRequest('Fix the failing tests.'), true);
  assert.equal(isExplicitRepairRequest('Repair the broken test suite'), true);
  assert.equal(isExplicitRepairRequest('Fix this failing test.'), true);
  assert.equal(isExplicitRepairRequest('Please repair util.mjs so the tests pass.'), true);

  assert.equal(isExplicitRepairRequest('Goal: read the ETH balance for a public address, then explain what you found. Check your work before you finish.'), false);
  assert.equal(isExplicitRepairRequest('Build a Python scraper for a local fixture site and prove it.'), false);
  assert.equal(isExplicitRepairRequest('Given a test suite with three intermittent failures, run it 50 times, isolate the race conditions, and fix them without deleting or skipping tests.'), false);
  assert.equal(isExplicitRepairRequest('Draft a payout plan under a $100 daily cap for a $240 payout.'), false);
  assert.equal(isExplicitRepairRequest('Finish util.mjs so the tests pass.'), false);
  assert.equal(isExplicitRepairRequest('Complete the build and report what is broken.'), false);
});

test('ordinary finish prompt returns null from repair lane even with failing project tests', () => {
  const root = temp();
  try {
    fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ name: 'probe', scripts: { test: 'node --test' } }));
    fs.writeFileSync(path.join(root, 'a.test.mjs'), "import test from 'node:test'; import assert from 'node:assert'; test('x', () => assert.equal(1, 2));\n");
    const t0 = Date.now();
    const out = runRepairLane(root, 'Goal: read a value, then explain it. Check your work before you finish.');
    assert.equal(out, null);
    assert.ok(Date.now() - t0 < 1500, 'ordinary prompt must not run the project test suite');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

const P1 = 'Build a Python scraper for a local fixture site (10 pages, served from a local http.server) that respects a token bucket of 2 req/s, retries 5xx with exponential backoff, resumes from a state file after interruption, and writes JSONL. Prove it: kill it mid-run, restart, and show no duplicate rows and no missing rows.';
const P3 = 'Write a POSIX-ish bash script that parses a nested JSON config file without jq or python, extracting a dotted key path with array indexes. Add a test script covering 15 cases including escapes and missing keys, and show it passing.';
const P5 = 'Given a test suite with three intermittent failures, run it 50 times, collect failure signatures, isolate the race conditions, and fix them without deleting or skipping tests. Show the 50-run pass rate before and after.';
const P12 = 'Build a tool that syncs a directory tree to a copy using rolling checksums, so only changed blocks move. Test on a 200 MB tree with 3 changed files and assert bytes transferred is under 5% of the tree.';
const P20 = 'Take a 1200-line file with tangled responsibilities, split it into modules with clear boundaries, keep the public API identical, and prove it with the existing test suite plus a coverage comparison before and after.';

test('fixture: scraper prompt seeds 10 pages and HTTP server', () => {
  const root = temp();
  try {
    const res = seedWorkspaceFixture(root, P1);
    assert.equal(res.fixture, 'scraper-site');
    assert.ok(res.seeded.includes('site_server.py'));
    for (let n = 1; n <= 10; n++) {
      const rel = `site/page-${String(n).padStart(2, '0')}.html`;
      assert.ok(fs.existsSync(path.join(root, rel)), rel);
    }
    assert.match(fs.readFileSync(path.join(root, 'site/page-03.html'), 'utf8'), /<title>Page 03<\/title>/);
    assert.match(fs.readFileSync(path.join(root, 'site_server.py'), 'utf8'), /page-03\.html/);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('fixture: bash JSON parser seeds nested config.json', () => {
  const root = temp();
  try {
    const res = seedWorkspaceFixture(root, P3);
    assert.equal(res.fixture, 'bash-json-config');
    assert.deepEqual(res.seeded, ['config.json']);
    const cfg = JSON.parse(fs.readFileSync(path.join(root, 'config.json'), 'utf8'));
    assert.equal(cfg.service.ports[1], 9090);
    assert.equal(cfg.users[0].quote, 'she said "hi"');
    assert.equal(cfg.nested.a.b[0].c, 'deep');
    assert.equal(cfg.unicode, 'café');
    assert.equal(cfg.tab, 'a\tb');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('fixture: flaky test hunter seeds real flaky suite files', () => {
  const root = temp();
  try {
    const res = seedWorkspaceFixture(root, P5);
    assert.equal(res.fixture, 'flaky-suite');
    assert.deepEqual(res.seeded, ['orig-races.mjs', 'races.mjs', 'runner.mjs']);
    assert.match(fs.readFileSync(path.join(root, 'races.mjs'), 'utf8'), /export async function testCounter/);
    assert.match(fs.readFileSync(path.join(root, 'runner.mjs'), 'utf8'), /runAll/);
    assert.equal(fs.readFileSync(path.join(root, 'races.mjs'), 'utf8'), fs.readFileSync(path.join(root, 'orig-races.mjs'), 'utf8'));
    const run = spawnSync(process.execPath, ['runner.mjs'], { cwd: root, encoding: 'utf8', timeout: 15000 });
    assert.ok(typeof run.status === 'number');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('fixture: delta sync seeds 20-file tree at requested size', () => {
  const root = temp();
  try {
    const res = seedWorkspaceFixture(root, P12, { syncTreeBytes: 200 * 1024 });
    assert.equal(res.fixture, 'delta-sync-tree');
    assert.equal(res.seeded.length, 20);
    let total = 0;
    for (const rel of res.seeded) {
      assert.match(rel, /^src\/f\d\d\.bin$/);
      total += fs.statSync(path.join(root, rel)).size;
    }
    assert.equal(total, 200 * 1024);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('fixture: refactor god-file seeds 1200-line app.js and passing existing suite', () => {
  const root = temp();
  try {
    const res = seedWorkspaceFixture(root, P20);
    assert.equal(res.fixture, 'god-file');
    assert.deepEqual(res.seeded, ['README.md', 'app.js', 'app.orig.js', 'test/app.test.js']);
    const source = fs.readFileSync(path.join(root, 'app.js'), 'utf8');
    assert.equal(source.trimEnd().split('\n').length, 1200);
    assert.equal(source, fs.readFileSync(path.join(root, 'app.orig.js'), 'utf8'));
    assert.match(source, /module\.exports = \{/);
    const run = spawnSync(process.execPath, ['--test', 'test/app.test.js'], { cwd: root, encoding: 'utf8', timeout: 30000 });
    assert.equal(run.status, 0, run.stderr || run.stdout);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('fixture: non-empty workspace is never overwritten', () => {
  const root = temp();
  try {
    fs.writeFileSync(path.join(root, 'keep.txt'), 'mine\n');
    const res = seedWorkspaceFixture(root, P1);
    assert.equal(res.fixture, null);
    assert.deepEqual(res.seeded, []);
    assert.match(res.skipped, /not empty/);
    assert.deepEqual(fs.readdirSync(root), ['keep.txt']);
    assert.equal(fs.readFileSync(path.join(root, 'keep.txt'), 'utf8'), 'mine\n');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('fixture: hidden metadata does not block seeding; unrelated prompts do not seed', () => {
  const root = temp();
  try {
    fs.mkdirSync(path.join(root, '.termux-code'), { recursive: true });
    fs.writeFileSync(path.join(root, '.termux-code', 'settings.json'), '{}\n');
    const res = seedWorkspaceFixture(root, P3);
    assert.equal(res.fixture, 'bash-json-config');
    assert.ok(fs.existsSync(path.join(root, 'config.json')));
  } finally { fs.rmSync(root, { recursive: true, force: true }); }

  const other = temp();
  try {
    const sqlite = 'Create a schema for customers/invoices/line-items with money stored as integer cents, write a migration script, seed 500 rows, and produce three queries.';
    const quote = 'Goal: quote a small ETH to USDC swap without trading anything. Use the bash tool to fetch a live public price or quote, show the exact input amount, fee and expected output for a $20 swap.';
    for (const prompt of [sqlite, quote]) {
      const out = seedWorkspaceFixture(other, prompt);
      assert.equal(out.fixture, null);
      assert.deepEqual(out.seeded, []);
      assert.equal(fs.readdirSync(other).length, 0);
    }
  } finally { fs.rmSync(other, { recursive: true, force: true }); }
});
