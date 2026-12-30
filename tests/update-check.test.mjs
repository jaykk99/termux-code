import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  compareVersions,
  checkForUpdate,
  formatUpdateLine,
  UPDATE_CACHE_MS,
} from '../lib/update-check.mjs';

async function cacheFile(t) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'tc-update-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return path.join(dir, 'update-check.json');
}

const response = (version) => ({ ok: true, json: async () => ({ version }) });

test('compares dotted versions numerically, including prerelease suffixes', () => {
  assert.equal(compareVersions('0.2.10', '0.2.9'), 1);
  assert.equal(compareVersions('v1.0.0', '1.0.0'), 0);
  assert.equal(compareVersions('0.2.0-beta.1', '0.2.0'), 0);
  assert.equal(compareVersions('0.1.9', '0.2.0'), -1);
});

test('reports an available update and formats one line', async (t) => {
  const cachePath = await cacheFile(t);
  const result = await checkForUpdate({
    currentVersion: '0.2.0',
    cachePath,
    now: 1_000,
    fetchImpl: async () => response('0.3.0'),
  });
  assert.equal(result.available, true);
  assert.equal(result.latest, '0.3.0');
  assert.equal(result.source, 'network');
  assert.match(formatUpdateLine(result), /0\.3\.0.*0\.2\.0/);
  const saved = JSON.parse(await readFile(cachePath, 'utf8'));
  assert.equal(saved.latest, '0.3.0');
});

test('uses the cache for a day without another network request', async (t) => {
  const cachePath = await cacheFile(t);
  let calls = 0;
  const fetchImpl = async () => { calls += 1; return response('0.3.0'); };
  await checkForUpdate({ currentVersion: '0.2.0', cachePath, now: 1_000, fetchImpl });
  const again = await checkForUpdate({
    currentVersion: '0.2.0', cachePath, now: 1_000 + UPDATE_CACHE_MS - 1, fetchImpl,
  });
  assert.equal(calls, 2, 'version + main commit, once');
  assert.equal(again.source, 'cache');
  assert.equal(again.available, true);
  await checkForUpdate({
    currentVersion: '0.2.0', cachePath, now: 1_000 + UPDATE_CACHE_MS + 1, fetchImpl,
  });
  assert.equal(calls, 4, 'expired cache refetches version + commit');
});

test('disabled performs no network request and reports disabled', async (t) => {
  const cachePath = await cacheFile(t);
  let calls = 0;
  const result = await checkForUpdate({
    currentVersion: '0.2.0', cachePath, disabled: true,
    fetchImpl: async () => { calls += 1; return response('9.0.0'); },
  });
  assert.equal(calls, 0);
  assert.equal(result.available, false);
  assert.equal(result.source, 'disabled');
  assert.equal(formatUpdateLine(result), '');
});

test('network and cache failures stay silent', async (t) => {
  const cachePath = await cacheFile(t);
  const result = await checkForUpdate({
    currentVersion: '0.2.0',
    cachePath,
    fetchImpl: async () => { throw new Error('offline'); },
  });
  assert.equal(result.available, false);
  assert.equal(result.source, 'error');
  assert.doesNotThrow(() => formatUpdateLine(result));
});
