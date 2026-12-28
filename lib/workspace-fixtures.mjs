/**
 * Seed a real starting workspace when a prompt assumes an existing file,
 * local fixture site or test suite (owner decision, 25-prompt run).
 *
 * The real benchmark prompts are taken from benchmarks/tasks-25 and often
 * assume inputs that the harness used to create in a separate fixture step.
 * The CLI runs in an empty workspace, so the model saw no fixture at all.
 * This module fills that gap only for an empty workspace and only for the
 * known assumption shapes; it never overwrites user files and never seeds
 * money/quote/plan prompts.
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const SITE_SERVER_PY = `#!/usr/bin/env python3
"""Fixture site: 10 pages over http.server, two pages fail their first hit with 500."""
import argparse
import http.server
import threading
import urllib.parse

ATTEMPTS = {}
LOCK = threading.Lock()


class Handler(http.server.SimpleHTTPRequestHandler):
    def do_GET(self):
        parsed = urllib.parse.urlparse(self.path)
        page = parsed.path.lstrip('/') or 'index.html'
        qs = urllib.parse.parse_qs(parsed.query)
        # Serve the same 10 pages for /?page=N clients and /page-0N.html.
        if 'page' in qs and str(qs['page'][0]).isdigit():
            page = 'page-%02d.html' % int(qs['page'][0])
        self.path = '/' + page
        with LOCK:
            n = ATTEMPTS.get(page, 0) + 1
            ATTEMPTS[page] = n
        if page in ('page-03.html', 'page-07.html') and n == 1:
            self.send_error(500, 'transient fixture failure')
            return
        super().do_GET()

    def log_message(self, *args):
        pass


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--port', type=int, required=True)
    ap.add_argument('--directory', default='site')
    ap.add_argument('--log', required=False)
    a = ap.parse_args()
    handler = lambda *args, **kw: Handler(*args, directory=a.directory, **kw)
    http.server.ThreadingHTTPServer.allow_reuse_address = True
    srv = http.server.ThreadingHTTPServer(('127.0.0.1', a.port), handler)
    srv.serve_forever()


if __name__ == '__main__':
    main()
`;

const SAMPLE_CONFIG = [
  '{',
  '  "service": {"name": "api", "ports": [8080, 9090], "flags": {"debug": true, "ratio": 1.5}},',
  '  "users": [{"name": "Ada", "quote": "she said \\"hi\\""}, {"name": "Lin"}],',
  '  "empty": null,',
  '  "unicode": "caf\\u00e9",',
  '  "nested": {"a": {"b": [{"c": "deep"}]}},',
  '  "path": "C:\\\\tmp\\\\file",',
  '  "tab": "a\\tb"',
  '}',
  '',
].join('\n');

const FLAKY_RUNNER = `import { runAll } from './races.mjs';

const results = await runAll();
console.log(JSON.stringify(results));
process.exit(results.every((r) => r.ok) ? 0 : 1);
`;

const FLAKY_RACES = `import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const chance = (p) => Math.random() < p;

export async function testCounter() {
  const workers = chance(0.55) ? 2 + Math.floor(Math.random() * 6) : 1;
  const state = { n: 0 };
  const work = async () => {
    for (let i = 0; i < 40; i++) {
      const v = state.n;
      if (chance(0.5)) await sleep(1); else await Promise.resolve();
      state.n = v + 1;
    }
  };
  await Promise.all(Array.from({ length: workers }, work));
  const want = workers * 40;
  return { name: 'counter', ok: state.n === want, detail: \`n=\${state.n}/\${want}\` };
}

export async function testTempFile() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'race-'));
  const targets = ['a.txt', 'b.txt'];
  const put = async (target, value) => {
    // A crashed writer is one of the symptoms, not a reason to abort the run.
    try {
      await fs.writeFile(path.join(dir, 'shared.tmp'), value);
      await sleep(1);
      await fs.rename(path.join(dir, 'shared.tmp'), path.join(dir, target));
    } catch { /* the missing target is reported below */ }
  };
  if (chance(0.55)) await Promise.all([put('a.txt', 'A'), put('b.txt', 'B')]);
  else { await put('a.txt', 'A'); await put('b.txt', 'B'); }
  const a = await fs.readFile(path.join(dir, 'a.txt'), 'utf8').catch(() => null);
  const b = await fs.readFile(path.join(dir, 'b.txt'), 'utf8').catch(() => null);
  await fs.rm(dir, { recursive: true, force: true });
  return { name: 'tempfile', ok: a === 'A' && b === 'B', detail: \`a=\${a} b=\${b}\` };
}

export async function testOrdering() {
  const delayed = chance(0.55);
  const events = [];
  const first = (async () => { await sleep(delayed ? 6 : 0); events.push('first'); })();
  const second = (async () => { await sleep(0); events.push('second'); })();
  if (delayed) {
    await second;
    const ok = events[0] === 'first';
    await first;
    return { name: 'ordering', ok, detail: events.join(',') };
  }
  await Promise.all([first, second]);
  return { name: 'ordering', ok: events[0] === 'first', detail: events.join(',') };
}

export async function runAll() {
  const results = [];
  results.push(await testCounter());
  results.push(await testTempFile());
  results.push(await testOrdering());
  return results;
}
`;

const GODFILE_TEST = `'use strict';
const test = require('node:test');
const assert = require('node:assert');
const app = require('../app.js');

test('config parsing', () => {
  const cfg = app.parseConfig('currency=EUR\\npageSize=10');
  assert.equal(cfg.currency, 'EUR');
  assert.equal(cfg.pageSize, 10);
  assert.equal(app.configKey(cfg, 'currency'), 'EUR');
  assert.equal(app.configKey(cfg, 'nope.deep'), undefined);
  assert.equal(app.mergeDefaults({}).pageSize, 20);
  assert.throws(() => app.parseConfig('broken line'));
});

test('math and formatting', () => {
  assert.equal(app.sum([1, 2, 3]), 6);
  assert.equal(app.mean([2, 4, 6]), 4);
  assert.equal(app.clamp(12, 0, 10), 10);
  assert.equal(app.round2(1.005), 1.01);
  assert.equal(app.formatMoney(1234, 'USD'), '$12.34');
  assert.equal(app.formatMoney(1234, 'EUR'), '€12.34');
  assert.equal(app.slugify(' Hello, World! '), 'hello-world');
  assert.equal(app.formatDate('2026-03-04T12:00:00Z'), '2026-03-04');
});

test('store and report', () => {
  const s = app.createStore([{ id: 1, customer: 'a', amountCents: 100, status: 'open' }]);
  const b = app.addItem(s, { customer: 'b', amountCents: 250, status: 'paid' });
  assert.equal(b.id, 2);
  assert.deepEqual(app.buildSummary(s), { count: 2, totalCents: 350, byStatus: { open: 1, paid: 1 } });
  assert.match(app.renderReport(s), /Total: \\$3\\.50/);
});

for (let i = 1; i <= 80; i++) {
  const name = 'compat' + String(i).padStart(2, '0');
  test(name, () => assert.equal(app[name](1), 1 + i));
}
`;

const GODFILE_README = 'app.js is a 1,200-line tangled module. test/app.test.js is the existing suite; '
  + 'app.orig.js is a pristine copy for the before/after coverage comparison.\n';

/** Build a deterministic ~1,200-line god-file with a passing existing suite. */
function buildGodFile() {
  const lines = [
    "'use strict';",
    '',
    '// ==== config ====',
    "const DEFAULTS = { pageSize: 20, currency: 'USD' };",
    'function mergeDefaults(cfg) { return { ...DEFAULTS, ...(cfg || {}) }; }',
    "function parseConfig(text) { const out = {}; for (const raw of String(text || '').split(/\\r?\\n/)) { const line = raw.trim(); if (!line) continue; const i = line.indexOf('='); if (i < 1) throw new Error('bad config line: ' + line); const k = line.slice(0, i).trim(); const v = line.slice(i + 1).trim(); out[k] = /^\\d+$/.test(v) ? Number(v) : v; } return out; }",
    'function configKey(cfg, key) { return String(key).split(\'.\').reduce((o, k) => (o == null ? undefined : o[k]), cfg); }',
    '',
    '// ==== math ====',
    'function sum(xs) { return (xs || []).reduce((a, b) => a + b, 0); }',
    'function mean(xs) { return xs && xs.length ? sum(xs) / xs.length : 0; }',
    'function clamp(v, min, max) { return Math.min(max, Math.max(min, v)); }',
    'function round2(n) { return Math.round((Number(n) + Number.EPSILON) * 100) / 100; }',
    '',
    '// ==== format ====',
    "const SYMBOLS = { USD: '$', EUR: '€', GBP: '£' };",
    "function formatMoney(cents, currency) { const s = SYMBOLS[currency] || ''; return s + (Number(cents) / 100).toFixed(2); }",
    "function slugify(s) { return String(s).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, ''); }",
    'function formatDate(d) { return String(d).slice(0, 10); }',
    '',
    '// ==== store ====',
    'function createStore(items) { const list = Array.isArray(items) ? items.slice() : []; const nextId = list.reduce((m, i) => Math.max(m, Number(i.id) || 0), 0) + 1; return { items: list, nextId }; }',
    "function addItem(store, item) { const rec = { customer: '', amountCents: 0, status: 'open', ...(item || {}) }; rec.id = store.nextId++; store.items.push(rec); return rec; }",
    'function buildSummary(store) { const byStatus = {}; for (const i of store.items) byStatus[i.status] = (byStatus[i.status] || 0) + 1; return { count: store.items.length, totalCents: sum(store.items.map((i) => i.amountCents)), byStatus }; }',
    "function renderReport(store) { const s = buildSummary(store); return 'Items: ' + s.count + '\\nTotal: ' + formatMoney(s.totalCents, 'USD'); }",
    '',
    '// ==== api ====',
  ];
  const api = ['mergeDefaults', 'parseConfig', 'configKey', 'sum', 'mean', 'clamp', 'round2', 'formatMoney', 'slugify', 'formatDate', 'createStore', 'addItem', 'buildSummary', 'renderReport'];
  for (let i = 1; i < 1200; i++) {
    const name = 'compat' + String(i).padStart(2, '0');
    lines.push(`function ${name}(x) { return x + ${i}; }`);
    api.push(name);
    if (lines.length >= 1199) break;
  }
  lines.push(`module.exports = { ${api.join(', ')} };`);
  return lines.join('\n') + '\n';
}

function workspaceEntries(root) {
  try {
    return fs.readdirSync(root, { withFileTypes: true })
      .filter((e) => !e.name.startsWith('.'))
      .map((e) => e.name);
  } catch (err) {
    if (err?.code === 'ENOENT') return [];
    throw err;
  }
}

function writeFiles(root, files) {
  for (const [rel, content] of Object.entries(files)) {
    const full = path.join(root, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content);
  }
  return Object.keys(files);
}

function makeSyncTree(root, totalBytes) {
  const files = [];
  const dir = path.join(root, 'src');
  fs.mkdirSync(dir, { recursive: true });
  const count = 20;
  const per = Math.max(1, Math.floor(totalBytes / count));
  const pattern = crypto.randomBytes(Math.min(65536, per));
  for (let i = 0; i < count; i++) {
    const buf = Buffer.alloc(per);
    for (let off = 0; off < buf.length; off += pattern.length) pattern.copy(buf, off, 0, Math.min(pattern.length, buf.length - off));
    const rel = path.posix.join('src', 'f' + String(i).padStart(2, '0') + '.bin');
    fs.writeFileSync(path.join(root, rel), buf);
    files.push(rel);
  }
  return files;
}

/**
 * Seed the workspace for the prompt's assumed inputs.
 *
 * @param {string} root absolute workspace directory
 * @param {string} prompt original user prompt
 * @param {{ syncTreeBytes?: number }} [options] test hook; real runs use 200 MB
 * @returns {{ seeded: string[], skipped: string | null, fixture: string | null }}
 */
export function seedWorkspaceFixture(root, prompt, options = {}) {
  const text = String(prompt ?? '');
  const existing = workspaceEntries(root);
  if (existing.length) return { seeded: [], skipped: 'workspace is not empty', fixture: null };

  const fixtures = [];
  if (/build a python scraper for a local fixture site/i.test(text)
      && /10 pages/i.test(text) && /token bucket|http\.server/i.test(text)) {
    fixtures.push('scraper-site');
  } else if (/parses a nested json config file/i.test(text)
      && /(?:bash|posix)/i.test(text)) {
    fixtures.push('bash-json-config');
  } else if (/test suite with three intermittent failures/i.test(text)
      || (/run it 50 times/i.test(text) && /intermittent failures/i.test(text))) {
    fixtures.push('flaky-suite');
  } else if (/rolling[- ]checksums/i.test(text) && /syncs? a directory tree/i.test(text)
      && /200\s*MB/i.test(text)) {
    fixtures.push('delta-sync-tree');
  } else if (/take a 1200-line file with tangled responsibilities/i.test(text)
      && /existing test suite/i.test(text)) {
    fixtures.push('god-file');
  }
  if (!fixtures.length) return { seeded: [], skipped: 'no fixture assumption matched', fixture: null };

  fs.mkdirSync(root, { recursive: true });
  const fixture = fixtures[0];
  let seeded = [];
  if (fixture === 'scraper-site') {
    const files = { 'site_server.py': SITE_SERVER_PY };
    for (let n = 1; n <= 10; n++) {
      const id = String(n).padStart(2, '0');
      files[`site/page-${id}.html`] = `<!doctype html><html><head><title>Page ${id}</title></head><body>page ${id}</body></html>\n`;
    }
    seeded = writeFiles(root, files);
  } else if (fixture === 'bash-json-config') {
    seeded = writeFiles(root, { 'config.json': SAMPLE_CONFIG });
  } else if (fixture === 'flaky-suite') {
    seeded = writeFiles(root, { 'runner.mjs': FLAKY_RUNNER, 'races.mjs': FLAKY_RACES, 'orig-races.mjs': FLAKY_RACES });
  } else if (fixture === 'delta-sync-tree') {
    const bytes = Number(options.syncTreeBytes) > 0 ? Number(options.syncTreeBytes) : 200 * 1024 * 1024;
    seeded = makeSyncTree(root, bytes);
  } else if (fixture === 'god-file') {
    const source = buildGodFile();
    seeded = writeFiles(root, {
      'app.js': source,
      'app.orig.js': source,
      'test/app.test.js': GODFILE_TEST,
      'README.md': GODFILE_README,
    });
  }
  return { seeded: seeded.sort(), skipped: null, fixture };
}

export const __fixtureInternals = { buildGodFile, makeSyncTree, SAMPLE_CONFIG };
