/**
 * Whole-app sweep: every module under lib/ must import alone in a fresh
 * process. The generated feature templates are text assets, not standalone
 * modules, so they are the short expected-failure allowlist. Any other
 * module failure (like the old lib/frontier.mjs circular import) fails here.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const EXPECTED_IMPORT_FAILURES = ['lib/app-gen/feature-templates/'];

function walk(dir, out = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, out);
    else if (entry.isFile() && entry.name.endsWith('.mjs')) out.push(full);
  }
  return out;
}

function tryImport(file) {
  const url = pathToFileURL(file).href;
  const script = `await import(${JSON.stringify(url)})`;
  return new Promise((resolve) => {
    execFile(process.execPath, ['--input-type=module', '-e', script], {
      cwd: ROOT,
      timeout: 20_000,
      env: { ...process.env, VENICE_GUEST_ENDPOINT: 'http://127.0.0.1:9' },
    }, (err, stdout, stderr) => resolve({ ok: !err, detail: err ? (stderr || stdout || String(err)).slice(0, 500) : '' }));
  });
}

test('every lib module imports alone; only template fragments may fail', async () => {
  const files = walk(path.join(ROOT, 'lib')).sort();
  assert.ok(files.length > 250, `expected the full lib tree, got ${files.length}`);
  const unexpected = [];
  const allowed = [];
  const batch = 12;
  for (let i = 0; i < files.length; i += batch) {
    const chunk = files.slice(i, i + batch);
    const results = await Promise.all(chunk.map((file) => tryImport(file)));
    results.forEach((result, idx) => {
      if (result.ok) return;
      const rel = path.relative(ROOT, chunk[idx]).split(path.sep).join('/');
      if (EXPECTED_IMPORT_FAILURES.some((prefix) => rel.startsWith(prefix))) allowed.push(rel);
      else unexpected.push(`${rel}: ${result.detail}`);
    });
  }
  assert.ok(allowed.length > 0, 'the template fragments are still reported as expected failures');
  assert.deepEqual(unexpected, [], `unexpected module import failures:\n${unexpected.join('\n')}`);
});

test('lib/frontier.mjs imports alone (circular import broken)', async () => {
  const result = await tryImport(path.join(ROOT, 'lib', 'frontier.mjs'));
  assert.equal(result.ok, true, result.detail);
  const tools = await tryImport(path.join(ROOT, 'lib', 'tools.mjs'));
  assert.equal(tools.ok, true, tools.detail);
});
