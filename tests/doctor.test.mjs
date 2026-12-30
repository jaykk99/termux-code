/**
 * /doctor must answer the questions that actually block a Termux session:
 * node, git, the app folder's permissions, a writable home, free disk, the
 * keys in use, and — only when a key exists — whether that provider answers.
 * Every failing row carries a concrete next step.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { doctorChecks, doctorSummary } from '../lib/doctor.mjs';

const gitOk = async () => ({ ok: true, body: 'git version 2.45.0' });

async function home(t) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'tc-doctor-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

describe('doctorChecks — local checks need no network', () => {
  it('passes node, home, app folder and workspace on a normal machine', async (t) => {
    const dir = await home(t);
    let fetched = 0;
    const report = await doctorChecks({
      root: dir, home: dir, env: {}, keys: [], run: gitOk,
      fetchImpl: async () => { fetched++; throw new Error('should not be called'); },
    });
    assert.equal(fetched, 0, 'no provider call without a key');
    assert.ok(report.ok);
    assert.ok(report.rows.some((r) => r.level === 'ok' && r.label.startsWith('node ')));
    assert.ok(report.rows.some((r) => r.label.includes('app folder is writable')));
    assert.ok(report.rows.some((r) => r.label.includes('home is writable')));
    assert.ok(report.rows.some((r) => r.label.includes('free on')));
    const skipped = report.rows.find((r) => r.level === 'skip' && r.label.includes('reachability skipped'));
    assert.ok(skipped);
    assert.match(skipped.label, /keyed provider reachability skipped/i);
    assert.match(skipped.label, /keyless routes still work/i);
  });

  it('reports a missing git with the pkg line', async (t) => {
    const dir = await home(t);
    const report = await doctorChecks({ root: dir, home: dir, env: {}, keys: [], run: async () => ({ ok: false, body: 'not found' }) });
    const row = report.rows.find((r) => r.label === 'git not found');
    assert.ok(row);
    assert.match(row.hint, /pkg install -y git/);
  });

  it('fails when the app folder cannot be created or written', async (t) => {
    const dir = await home(t);
    // A FILE where the app folder belongs: mkdir fails with EEXIST/ENOTDIR.
    await writeFile(path.join(dir, '.termux-code'), 'not a folder');
    const report = await doctorChecks({ root: dir, home: dir, env: {}, keys: [], run: gitOk });
    const row = report.rows.find((r) => r.label.includes('app folder is not writable'));
    assert.ok(row, report.rows.map((r) => r.label).join('\n'));
    assert.equal(row.level, 'fail');
    assert.match(row.hint, /Next: .*mkdir -p/);
    assert.equal(report.ok, false);
  });

  it('lists a set key as ok and an unset one as a skip, not a failure', async (t) => {
    const dir = await home(t);
    const report = await doctorChecks({
      root: dir, home: dir, env: { CHUTES_API_KEY: 'x' }, keys: ['CHUTES_API_KEY', 'OPENROUTER_API_KEY'], run: gitOk,
      fetchImpl: async () => ({ status: 200, body: { cancel: async () => {} } }),
    });
    assert.ok(report.rows.some((r) => r.level === 'ok' && r.label === 'CHUTES_API_KEY set'));
    assert.ok(report.rows.some((r) => r.level === 'skip' && r.label.includes('OPENROUTER_API_KEY not set')));
    assert.equal(report.ok, true);
  });
});

describe('doctorChecks — provider reachability only with a key', () => {
  it('reports an unreachable provider with the host and a next step', async (t) => {
    const dir = await home(t);
    const report = await doctorChecks({
      root: dir, home: dir, env: { OPENROUTER_API_KEY: 'k' }, keys: ['OPENROUTER_API_KEY'], run: gitOk,
      fetchImpl: async () => { throw new Error('getaddrinfo ENOTFOUND'); },
    });
    const row = report.rows.find((r) => r.level === 'warn' && r.label.includes('not reachable'));
    assert.ok(row, report.rows.map((r) => r.label).join('\n'));
    assert.match(row.hint, /Next: .*ping/);
  });

  it('warns on a 5xx provider answer', async (t) => {
    const dir = await home(t);
    const report = await doctorChecks({
      root: dir, home: dir, env: { OPENROUTER_API_KEY: 'k' }, keys: ['OPENROUTER_API_KEY'], run: gitOk,
      fetchImpl: async () => ({ status: 503, body: { cancel: async () => {} } }),
    });
    assert.ok(report.rows.some((r) => r.level === 'warn' && r.label.includes('HTTP 503')));
  });

  it('reports the provider pool in plain words', async (t) => {
    const dir = await home(t);
    const report = await doctorChecks({
      root: dir, home: dir, env: {}, keys: [], run: gitOk,
      hordeModels: async () => [{ workers: 3 }, { workers: 2 }],
    });
    assert.ok(report.rows.some((r) => r.level === 'ok' && r.label.includes('AI Horde alive: 2 uncensored models, 5 workers')));
    assert.ok(report.rows.some((r) => r.label.includes('venice-guest') && r.label.includes('not probed')));
    const dead = await doctorChecks({
      root: dir, home: dir, env: {}, keys: [], run: gitOk,
      hordeModels: async () => { throw new Error('down'); },
    });
    assert.ok(dead.rows.some((r) => r.level === 'warn' && r.label.includes('AI Horde not reachable')));
  });

  it('summarises the rows', async (t) => {
    const dir = await home(t);
    const report = await doctorChecks({ root: dir, home: dir, env: {}, keys: [], run: gitOk });
    assert.match(doctorSummary(report.rows), /\d+ ok · \d+ warning · \d+ failed · \d+ skipped/);
  });
});
