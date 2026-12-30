// Audit residuals #361 regression tests: bound money totals, hot-update
// rollback/lock/manifest guards, pinned-update retries, CC exact-receive
// honesty, business-money lane refusals, grounding exemption laundering.
// Offline only: injected spawn/fetch seams, temp dirs, no network.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';

import { checkMoneyReport, moneyInputNumbers } from '../lib/money-report-check.mjs';
import {
  sameCommit, readFailedMarker, writeFailedMarker, clearFailedMarker,
  acquireUpdateLock, releaseUpdateLock, verifyInstallManifest,
  hotRollbackLine, rollbackAppDirs,
} from '../lib/hot-update.mjs';
import { resolveMainRef, runPinnedUpdate } from '../lib/update-run.mjs';
import { pickRoute, buildCcPlan, formatCcPlan } from '../lib/cc-script.mjs';
import { buyCalc } from '../lib/cc-crypto.mjs';
import {
  parseInvoice, runBusinessMoneyLane, runSubscriptionLane, runPipelineLane,
} from '../lib/business-money-lane.mjs';
import { checkClaims, EvidenceLedger } from '../lib/grounding.mjs';

function tempDir(t, prefix = 'audit361-') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/* ---------------- money-report-check: bound totals ---------------- */

describe('money report bound totals', () => {
  const prompt = 'Write a wallet report. Inputs: balance $10 and $20.';

  it('correct list total passes without a computed label', () => {
    const r = checkMoneyReport({
      prompt,
      report: 'Inputs checked: $10, $20 from prompt data\n- A: $10\n- B: $20\n- Total: $30',
    });
    assert.equal(r.ok, true, JSON.stringify(r.issues));
  });

  it('correct table total passes without a computed label', () => {
    const r = checkMoneyReport({
      prompt,
      report: 'Inputs checked: $10, $20 from prompt data\n| A | $10 |\n| B | $20 |\n| Total | $30 |',
    });
    assert.equal(r.ok, true, JSON.stringify(r.issues));
  });

  it('wrong computed total is flagged (computed label cannot whitelist it)', () => {
    const r = checkMoneyReport({
      prompt,
      report: 'Inputs checked: $10, $20 from prompt data\n- A: $10\n- B: $20\n- Total computed: $31',
    });
    assert.equal(r.ok, false);
    assert.ok(r.issues.some((i) => i.kind === 'invented-figure' && /total 31/.test(i.message)),
      JSON.stringify(r.issues));
  });

  it('grossly wrong computed total is flagged', () => {
    const r = checkMoneyReport({
      prompt,
      report: 'Inputs checked: $10, $20 from prompt data\n- A: $10\n- B: $20\n- Total computed: $35',
    });
    assert.equal(r.ok, false);
    assert.ok(r.issues.some((i) => /does not recompute/.test(i.message)), JSON.stringify(r.issues));
  });

  it('bare Total: 999 with no inputs is flagged', () => {
    const r = checkMoneyReport({
      prompt: 'Write a wallet report.',
      report: 'Inputs checked: prompt data\nTotal: 999',
    });
    assert.equal(r.ok, false);
    assert.ok(r.issues.some((i) => i.kind === 'invented-figure' && /999/.test(i.message)));
  });

  it('prompt count does not launder into a balance (write 3 reports -> $3)', () => {
    assert.deepEqual(moneyInputNumbers('write 3 reports about wallet balance'), []);
    const r = checkMoneyReport({
      prompt: 'write 3 reports about wallet balance',
      report: 'Inputs checked: prompt data\nBalance $3',
    });
    assert.equal(r.ok, false);
    assert.ok(r.issues.some((i) => i.kind === 'invented-figure'));
  });

  it('prompt year does not launder into a balance (in 2026 -> $2026)', () => {
    assert.deepEqual(moneyInputNumbers('write a wallet balance report in 2026'), []);
    const r = checkMoneyReport({
      prompt: 'write a wallet balance report in 2026',
      report: 'Inputs checked: prompt data\nBalance $2026',
    });
    assert.equal(r.ok, false);
    assert.ok(r.issues.some((i) => i.kind === 'invented-figure'));
  });

  it('gas value restated as dollars is flagged (units do not transfer)', () => {
    const r = checkMoneyReport({
      prompt: 'Write a transfer report. Gas: 21 gwei. Balance $50.',
      report: 'Inputs checked: 21 gwei, $50 from prompt data\nGas cost $21\nBalance $50',
    });
    assert.equal(r.ok, false);
    assert.ok(r.issues.some((i) => /units do not transfer/.test(i.message)), JSON.stringify(r.issues));
  });

  it('signed figure stated exactly as given passes', () => {
    const r = checkMoneyReport({
      prompt: 'Write a wallet report. Balance -$5. Fee $5.',
      report: 'Inputs checked: -$5, $5 from prompt data\nBalance -$5\nFee $5',
    });
    assert.equal(r.ok, true, JSON.stringify(r.issues));
  });

  it('sign flip is flagged (-$5 given, $5 claimed)', () => {
    const r = checkMoneyReport({
      prompt: 'Write a wallet report. Balance -$5.',
      report: 'Inputs checked: -$5 from prompt data\nBalance $5',
    });
    assert.equal(r.ok, false);
    assert.ok(r.issues.some((i) => i.kind === 'invented-figure' && /states 5 /.test(i.message)),
      JSON.stringify(r.issues));
  });
});

/* ---------------- hot-update ---------------- */

const FAILED = `bbbbbbb${'2'.repeat(33)}`;
const RUNNING = `aaaaaaa${'1'.repeat(33)}`;
const INTERMEDIATE = `ccccccc${'3'.repeat(33)}`;

function writeManifest(dir, rels, { corruptHashFor = null } = {}) {
  const body = rels.map((rel) => {
    const data = fs.readFileSync(path.join(dir, rel));
    const hash = rel === corruptHashFor
      ? '0'.repeat(64)
      : createHash('sha256').update(data).digest('hex');
    return `${data.length} ${hash} ${rel}`;
  });
  const digest = createHash('sha256').update(`${body.join('\n')}\n`).digest('hex');
  fs.writeFileSync(
    path.join(dir, '.install-manifest'),
    `# termux-code-manifest v2 count=${body.length} sha256=${digest}\n${body.join('\n')}\n`,
  );
  return body;
}

function mkInstall(base, name, commit, { marker = name, manifest = 'valid', stamp = true } = {}) {
  const dir = path.join(base, name);
  fs.mkdirSync(path.join(dir, 'bin'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'bin', 'termux-code.mjs'), `${marker}\n`);
  if (stamp) fs.writeFileSync(path.join(dir, '.build-info.json'), JSON.stringify({ commit }));
  if (manifest === 'valid') {
    writeManifest(dir, stamp ? ['bin/termux-code.mjs', '.build-info.json'] : ['bin/termux-code.mjs']);
  } else if (manifest === 'corrupt') {
    writeManifest(dir, ['bin/termux-code.mjs', '.build-info.json'], { corruptHashFor: 'bin/termux-code.mjs' });
  }
  return dir;
}

describe('hot-update sameCommit / failed marker / lock', () => {
  it('sameCommit matches full vs 7+ char prefix, case-insensitive', () => {
    assert.equal(sameCommit(RUNNING, 'AAAAAAA'), true);
    assert.equal(sameCommit('aaaaaaa', RUNNING), true);
    assert.equal(sameCommit(RUNNING, RUNNING), true);
  });

  it('sameCommit refuses short prefixes, nulls and different commits', () => {
    assert.equal(sameCommit('aaa', RUNNING), false);
    assert.equal(sameCommit(null, RUNNING), false);
    assert.equal(sameCommit(RUNNING, ''), false);
    assert.equal(sameCommit(RUNNING, FAILED), false);
  });

  it('failed marker write/read/clear roundtrip', (t) => {
    const base = tempDir(t);
    assert.equal(readFailedMarker(base), null);
    assert.equal(writeFailedMarker(base, FAILED, 'smoke-fail'), true);
    const marker = readFailedMarker(base);
    assert.equal(marker.commit, FAILED);
    assert.equal(marker.reason, 'smoke-fail');
    clearFailedMarker(base);
    assert.equal(readFailedMarker(base), null);
  });

  it('corrupt failed marker reads as null', (t) => {
    const base = tempDir(t);
    fs.writeFileSync(path.join(base, '.hot-failed.json'), 'not json{');
    assert.equal(readFailedMarker(base), null);
  });

  it('update lock held by a live pid blocks a second acquirer', (t) => {
    const base = tempDir(t);
    const held = acquireUpdateLock(base, { pid: 4242, nonce: 'nonce-live' });
    assert.ok(held);
    const second = acquireUpdateLock(base, { pid: 5555, nonce: 'nonce-other', isAlive: () => true });
    assert.equal(second, null);
    assert.equal(held.release(), true);
  });

  it('update lock left by a dead pid is broken and re-acquired', (t) => {
    const base = tempDir(t);
    const held = acquireUpdateLock(base, { pid: 4242, nonce: 'nonce-dead' });
    assert.ok(held);
    const second = acquireUpdateLock(base, { pid: 5555, nonce: 'nonce-new', isAlive: () => false });
    assert.ok(second, 'dead-pid lock must be breakable');
    assert.equal(second.nonce, 'nonce-new');
    assert.equal(second.release(), true);
    assert.equal(fs.existsSync(path.join(base, '.update-lock')), false);
  });

  it('nonce-mismatch release does not remove the lock', (t) => {
    const base = tempDir(t);
    const held = acquireUpdateLock(base, { pid: 4242, nonce: 'nonce-right' });
    assert.ok(held);
    assert.equal(releaseUpdateLock(base, 'nonce-wrong'), false);
    assert.equal(fs.existsSync(path.join(base, '.update-lock')), true);
    assert.equal(releaseUpdateLock(base, 'nonce-right'), true);
    assert.equal(fs.existsSync(path.join(base, '.update-lock')), false);
  });
});

describe('hot-update rollbackAppDirs guards', () => {
  it('missing stamps refuse rollback and leave dirs untouched', (t) => {
    const base = tempDir(t);
    mkInstall(base, 'app', null, { marker: 'FAILED', stamp: false });
    mkInstall(base, 'app-prev', null, { marker: 'PREV', stamp: false });
    assert.equal(rollbackAppDirs({ appRoot: path.join(base, 'app'), failedCommit: FAILED, runningCommit: RUNNING }), false);
    assert.equal(fs.readFileSync(path.join(base, 'app', 'bin', 'termux-code.mjs'), 'utf8'), 'FAILED\n');
    assert.equal(fs.existsSync(path.join(base, 'app-broken')), false);
  });

  it('prev stamped with the failed commit refuses rollback', (t) => {
    const base = tempDir(t);
    mkInstall(base, 'app', FAILED, { marker: 'FAILED' });
    mkInstall(base, 'app-prev', FAILED, { marker: 'PREV' });
    assert.equal(rollbackAppDirs({ appRoot: path.join(base, 'app'), failedCommit: FAILED }), false);
    assert.equal(fs.readFileSync(path.join(base, 'app', 'bin', 'termux-code.mjs'), 'utf8'), 'FAILED\n');
  });

  it('intermediate prev (not the running commit) refuses rollback', (t) => {
    const base = tempDir(t);
    mkInstall(base, 'app', FAILED, { marker: 'FAILED' });
    mkInstall(base, 'app-prev', INTERMEDIATE, { marker: 'PREV' });
    assert.equal(
      rollbackAppDirs({ appRoot: path.join(base, 'app'), failedCommit: FAILED, runningCommit: RUNNING }),
      false,
    );
    assert.equal(fs.readFileSync(path.join(base, 'app', 'bin', 'termux-code.mjs'), 'utf8'), 'FAILED\n');
    assert.equal(fs.existsSync(path.join(base, 'app-prev')), true);
  });

  it('newer build already on disk (app stamp is not the failed commit) refuses', (t) => {
    const base = tempDir(t);
    mkInstall(base, 'app', INTERMEDIATE, { marker: 'NEWER' });
    mkInstall(base, 'app-prev', RUNNING, { marker: 'PREV' });
    assert.equal(
      rollbackAppDirs({ appRoot: path.join(base, 'app'), failedCommit: FAILED, runningCommit: RUNNING }),
      false,
    );
    assert.equal(fs.readFileSync(path.join(base, 'app', 'bin', 'termux-code.mjs'), 'utf8'), 'NEWER\n');
  });

  it('corrupt prev manifest refuses rollback', (t) => {
    const base = tempDir(t);
    mkInstall(base, 'app', FAILED, { marker: 'FAILED' });
    mkInstall(base, 'app-prev', RUNNING, { marker: 'PREV', manifest: 'corrupt' });
    assert.equal(
      rollbackAppDirs({ appRoot: path.join(base, 'app'), failedCommit: FAILED, runningCommit: RUNNING }),
      false,
    );
    assert.equal(fs.readFileSync(path.join(base, 'app', 'bin', 'termux-code.mjs'), 'utf8'), 'FAILED\n');
  });

  it('happy rollback swaps prev into app, parks failed at app-broken, marks failed', (t) => {
    const base = tempDir(t);
    mkInstall(base, 'app', FAILED, { marker: 'FAILED' });
    mkInstall(base, 'app-prev', RUNNING, { marker: 'PREV' });
    assert.equal(
      rollbackAppDirs({ appRoot: path.join(base, 'app'), failedCommit: FAILED, runningCommit: RUNNING }),
      true,
    );
    assert.equal(fs.readFileSync(path.join(base, 'app', 'bin', 'termux-code.mjs'), 'utf8'), 'PREV\n');
    assert.equal(fs.readFileSync(path.join(base, 'app-broken', 'bin', 'termux-code.mjs'), 'utf8'), 'FAILED\n');
    assert.equal(fs.existsSync(path.join(base, 'app-prev')), false);
    assert.equal(readFailedMarker(base)?.commit, FAILED);
    assert.equal(fs.existsSync(path.join(base, '.update-lock')), false, 'lock released after rollback');
  });

  it('hotRollbackLine is truthful about whether disk was rolled back', () => {
    const done = hotRollbackLine({ failedCommit: FAILED, prevCommit: RUNNING, rolledBack: true, reason: 'smoke' });
    assert.match(done, /rolled back to aaaaaaa on disk/);
    assert.match(done, /\(smoke\)/);
    const notDone = hotRollbackLine({ failedCommit: FAILED, prevCommit: RUNNING, rolledBack: false });
    assert.match(notDone, /disk still has it/);
    assert.match(notDone, /app-prev/);
    assert.doesNotMatch(notDone, /rolled back to/);
  });
});

describe('verifyInstallManifest v2', () => {
  function manifestDir(t) {
    const dir = tempDir(t);
    fs.mkdirSync(path.join(dir, 'bin'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'bin', 'termux-code.mjs'), 'console.log(1)\n');
    fs.writeFileSync(path.join(dir, 'lib.mjs'), 'export {};\n');
    return dir;
  }

  it('clean v2 manifest verifies', (t) => {
    const dir = manifestDir(t);
    writeManifest(dir, ['bin/termux-code.mjs', 'lib.mjs']);
    assert.equal(verifyInstallManifest(dir), '');
  });

  it('count mismatch (extra body line beyond header count) is refused', (t) => {
    const dir = manifestDir(t);
    writeManifest(dir, ['bin/termux-code.mjs']);
    fs.appendFileSync(path.join(dir, '.install-manifest'), `1 ${'0'.repeat(64)} lib.mjs\n`);
    assert.equal(verifyInstallManifest(dir), '.install-manifest');
  });

  it('digest mismatch is refused', (t) => {
    const dir = manifestDir(t);
    const body = writeManifest(dir, ['bin/termux-code.mjs', 'lib.mjs']);
    const text = fs.readFileSync(path.join(dir, '.install-manifest'), 'utf8')
      .replace(/sha256=[0-9a-f]{64}/, `sha256=${'0'.repeat(64)}`);
    assert.ok(body.length === 2);
    fs.writeFileSync(path.join(dir, '.install-manifest'), text);
    assert.equal(verifyInstallManifest(dir), '.install-manifest');
  });

  it('duplicate manifest entry is refused even with valid count/digest', (t) => {
    const dir = manifestDir(t);
    writeManifest(dir, ['bin/termux-code.mjs', 'bin/termux-code.mjs']);
    assert.equal(verifyInstallManifest(dir), '.install-manifest');
  });

  it('path traversal entry is refused even with valid count/digest', (t) => {
    const dir = manifestDir(t);
    const body = [`3 ${'0'.repeat(64)} ../evil.mjs`];
    const digest = createHash('sha256').update(`${body.join('\n')}\n`).digest('hex');
    fs.writeFileSync(path.join(dir, '.install-manifest'),
      `# termux-code-manifest v2 count=1 sha256=${digest}\n${body[0]}\n`);
    assert.equal(verifyInstallManifest(dir), '.install-manifest');
  });

  it('tampered file content (same size) fails its hash', (t) => {
    const dir = manifestDir(t);
    writeManifest(dir, ['bin/termux-code.mjs', 'lib.mjs']);
    fs.writeFileSync(path.join(dir, 'lib.mjs'), 'export {x};\n'.slice(0, 'export {};\n'.length));
    assert.equal(verifyInstallManifest(dir), 'lib.mjs');
  });

  it('missing listed file is reported by path', (t) => {
    const dir = manifestDir(t);
    writeManifest(dir, ['bin/termux-code.mjs', 'lib.mjs']);
    fs.rmSync(path.join(dir, 'lib.mjs'));
    assert.equal(verifyInstallManifest(dir), 'lib.mjs');
  });
});

/* ---------------- update-run ---------------- */

const REF = '0123456789abcdef0123456789abcdef01234567';

function fakeSpawn(queue, calls) {
  return (command, args, opts) => {
    calls.push({ command, args, opts });
    const next = queue.shift();
    assert.ok(next, `unexpected spawn: ${command} ${args.join(' ')}`);
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    child.pid = 9000 + calls.length;
    child.kill = () => {};
    queueMicrotask(() => {
      if (next.stdout) child.stdout.emit('data', next.stdout);
      if (next.stderr) child.stderr.emit('data', next.stderr);
      child.emit('close', next.status ?? 0);
    });
    return child;
  };
}

function installerText() {
  const pad = Array.from({ length: 40 }, (_, i) => `# padding line ${i} xxxxxxxxxxxxxxxxxxxxxxxxxxxx`).join('\n');
  return `#!/usr/bin/env bash\n# termux-code installer\nREF="\${TERMUX_CODE_REF:-}"\n${pad}\nmain() { echo ok; }\nmain "$@"\n`;
}

describe('update-run pinned update', () => {
  it('resolveMainRef retries once after a failed ls-remote', async () => {
    const calls = [];
    const spawnFn = fakeSpawn([
      { status: 128, stderr: 'network down' },
      { status: 0, stdout: `${REF.toUpperCase()}\trefs/heads/main\n` },
    ], calls);
    const r = await resolveMainRef({ spawnFn });
    assert.deepEqual(r, { ok: true, ref: REF });
    assert.equal(calls.length, 2);
    assert.ok(calls.every((c) => c.command === 'git'));
  });

  it('resolveMainRef gives up after the retry', async () => {
    const calls = [];
    const spawnFn = fakeSpawn([{ status: 1, stderr: 'x' }, { status: 1, stderr: 'y' }], calls);
    const r = await resolveMainRef({ spawnFn });
    assert.equal(r.ok, false);
    assert.equal(calls.length, 2);
  });

  it('alreadyFailed ref skips without fetching or spawning the installer', async () => {
    const calls = [];
    let fetches = 0;
    const spawnFn = fakeSpawn([{ status: 0, stdout: `${REF}\trefs/heads/main\n` }], calls);
    const r = await runPinnedUpdate({
      spawnFn,
      fetchFn: async () => { fetches += 1; throw new Error('must not fetch'); },
      failedCommit: REF.slice(0, 7),
    });
    assert.equal(r.status, 1);
    assert.equal(r.alreadyFailed, true);
    assert.equal(r.ref, REF);
    assert.equal(fetches, 0);
    assert.deepEqual(calls.map((c) => c.command), ['git'], 'no installer spawn');
  });

  it('installer fetch retries on HTTP 500 then succeeds; temp dir removed', async (t) => {
    const base = tempDir(t);
    const tmpDir = path.join(base, 'tc-update-x');
    fs.mkdirSync(tmpDir);
    const calls = [];
    const spawnFn = fakeSpawn([
      { status: 0, stdout: `${REF}\trefs/heads/main\n` },
      { status: 0, stdout: 'installed\n' },
    ], calls);
    let fetches = 0;
    const fetchFn = async () => {
      fetches += 1;
      if (fetches === 1) return { ok: false, status: 500, text: async () => '' };
      return { ok: true, status: 200, text: async () => installerText() };
    };
    const r = await runPinnedUpdate({ spawnFn, fetchFn, tmpDir, env: { HOME: '/home/x', SECRET: 'nope' } });
    assert.equal(r.status, 0, r.log);
    assert.equal(fetches, 2);
    assert.match(r.sha256, /^[0-9a-f]{64}$/);
    const bash = calls.find((c) => c.command === 'bash');
    assert.ok(bash, 'installer spawned');
    assert.equal(bash.opts.env.TERMUX_CODE_REF, REF);
    assert.equal(bash.opts.env.SECRET, undefined, 'env sanitized');
    assert.equal(fs.existsSync(tmpDir), false, 'temp dir removed in finally');
  });

  it('installer verify failure is not retried and never spawned', async () => {
    const calls = [];
    const spawnFn = fakeSpawn([{ status: 0, stdout: `${REF}\trefs/heads/main\n` }], calls);
    let fetches = 0;
    const fetchFn = async () => {
      fetches += 1;
      return { ok: true, status: 200, text: async () => '#!/bin/bash\ntruncated' };
    };
    const r = await runPinnedUpdate({ spawnFn, fetchFn });
    assert.equal(r.status, 1);
    assert.match(r.log, /aborted/);
    assert.equal(fetches, 1, 'verify failure must not refetch');
    assert.deepEqual(calls.map((c) => c.command), ['git']);
  });

  it('temp dir is removed in finally even when the installer fails', async (t) => {
    const base = tempDir(t);
    const tmpDir = path.join(base, 'tc-update-y');
    fs.mkdirSync(tmpDir);
    const calls = [];
    const spawnFn = fakeSpawn([
      { status: 0, stdout: `${REF}\trefs/heads/main\n` },
      { status: 3, stderr: 'boom\n' },
    ], calls);
    const fetchFn = async () => ({ ok: true, status: 200, text: async () => installerText() });
    const r = await runPinnedUpdate({ spawnFn, fetchFn, tmpDir });
    assert.equal(r.status, 3);
    assert.equal(fs.existsSync(tmpDir), false);
  });
});

/* ---------------- cc-script / cc-crypto ---------------- */

function ccRow(provider, domain, delivery, feePct, spreadPct, exactReceive = true) {
  const calc = buyCalc({
    payCad: 100, priceCad: 1000, providerFeePct: feePct,
    fixedFeeCad: 0, spreadPct, networkFeeCoin: 0, coin: 'ETH',
  });
  assert.equal(calc.ok, true);
  return {
    provider, domain, delivery, kyc: 'full', coin: 'ETH', payCad: 100, priceCad: 1000,
    ...calc, exactReceive, unknownFees: exactReceive ? [] : ['network fee unknown'],
  };
}

const ETH_ADDR = `0x${'1'.repeat(40)}`;
const planArgs = (rows, extra = {}) => ({
  coin: 'ETH', payCad: 100, address: ETH_ADDR, network: 'ethereum',
  priceCad: 1000, priceSource: 'test-source', fetchedAt: new Date().toISOString(),
  rows, ...extra,
});

describe('cc exact-receive honesty', () => {
  it('forged receive row is rejected in buildCcPlan', () => {
    const exact = ccRow('Coinbase', 'coinbase.com', 'custodial then withdraw', 3.99, 0.5);
    const forged = { ...exact, receiveCoin: 999 };
    const plan = buildCcPlan(planArgs([forged]));
    assert.equal(plan.ok, false);
    assert.equal(plan.checkout, null);
    assert.ok(plan.errors.some((e) => /does not recompute/.test(e)), JSON.stringify(plan.errors));
  });

  it('unsorted rows: pickRoute picks the max exact receive', () => {
    const picked = pickRoute([
      { provider: 'A', ok: true, payCad: 100, priceCad: 1000, receiveCoin: 0.03, exactReceive: true, evidenceBound: true, boundProvenance: 'fetched-evidence', unknownFees: [], feePct: 70, fixedFeeCad: 0, spreadPct: 0, networkFeeCoin: 0, delivery: 'custodial then withdraw' },
      { provider: 'B', ok: true, payCad: 100, priceCad: 1000, receiveCoin: 0.05, exactReceive: true, evidenceBound: true, boundProvenance: 'fetched-evidence', unknownFees: [], feePct: 50, fixedFeeCad: 0, spreadPct: 0, networkFeeCoin: 0, delivery: 'custodial then withdraw' },
      { provider: 'C', ok: true, payCad: 100, priceCad: 1000, receiveCoin: 0.04, exactReceive: true, evidenceBound: true, boundProvenance: 'fetched-evidence', unknownFees: [], feePct: 60, fixedFeeCad: 0, spreadPct: 0, networkFeeCoin: 0, delivery: 'custodial then withdraw' },
    ]);
    assert.equal(picked.provider, 'B');
    assert.match(picked.pickedWhy, /best exact/);
  });

  it('unknown-fee row never beats an exact row (same delivery)', () => {
    const picked = pickRoute([
      { provider: 'Unknown', ok: true, payCad: 100, receiveCoin: 0.09, exactReceive: false, delivery: 'custodial then withdraw' },
      { provider: 'Exact', ok: true, payCad: 100, priceCad: 1000, receiveCoin: 0.05, exactReceive: true, evidenceBound: true, boundProvenance: 'fetched-evidence', unknownFees: [], feePct: 50, fixedFeeCad: 0, spreadPct: 0, networkFeeCoin: 0, delivery: 'custodial then withdraw' },
    ]);
    assert.equal(picked.provider, 'Exact');
  });

  it('unknown-fee direct row never beats an exact custodial row', () => {
    const picked = pickRoute([
      { provider: 'Coinbase', ok: true, payCad: 100, priceCad: 1000, receiveCoin: 0.04, exactReceive: true, evidenceBound: true, boundProvenance: 'fetched-evidence', unknownFees: [], feePct: 60, fixedFeeCad: 0, spreadPct: 0, networkFeeCoin: 0, delivery: 'custodial then withdraw' },
      { provider: 'Banxa', ok: true, payCad: 100, receiveCoin: 0.05, exactReceive: false, delivery: 'direct own wallet' },
    ]);
    assert.equal(picked.provider, 'Coinbase',
      `unknown-fee row picked with why=${picked.pickedWhy}`);
  });

  it('unknown-fee row is never labelled exact in formatCcPlan and does not win the plan', () => {
    const exact = ccRow('Coinbase', 'coinbase.com', 'custodial then withdraw', 3.99, 0.5, true);
    const unknown = ccRow('Kraken', 'kraken.com', 'custodial then withdraw', 0, 0, false);
    assert.ok(unknown.receiveCoin > exact.receiveCoin, 'unknown row nominally higher');
    const plan = buildCcPlan(planArgs([unknown, exact]));
    assert.notEqual(plan.ok, false, JSON.stringify(plan.errors));
    assert.equal(plan.route.provider, 'Coinbase');
    const text = formatCcPlan(plan);
    const krakenLine = text.split('\n').find((l) => l.includes('Kraken:'));
    assert.match(krakenLine, /estimate, unknown fees, not exact/);
    assert.doesNotMatch(krakenLine, /\(exact /);
    const coinbaseLine = text.split('\n').find((l) => l.includes('Coinbase:'));
    // audit457: caller exactReceive with no fetched evidence is
    // stripped; the row is recomputed from the provider snapshot
    // and labelled estimate, never exact.
    assert.match(coinbaseLine, /estimate, unknown fees, not exact/);
    assert.doesNotMatch(coinbaseLine, /\(exact /);
    assert.equal(plan.route.exactReceive, false);
  });

  it('invalid address: plan ok:false and checkout null', () => {
    const exact = ccRow('Coinbase', 'coinbase.com', 'custodial then withdraw', 3.99, 0.5, true);
    const plan = buildCcPlan(planArgs([exact], { address: 'not-an-address' }));
    assert.equal(plan.ok, false);
    assert.equal(plan.checkout, null);
    assert.equal(plan.route, null);
  });
});

/* ---------------- business-money-lane refusals ---------------- */

describe('business money lane refuses unmodelled modifiers', () => {
  const base = 'Make an invoice in invoice.md: 2 items at $10';

  it('sanity: the base invoice parses', () => {
    assert.ok(parseInvoice(base));
  });

  const invoiceCases = [
    ['shipping $999', `${base} plus shipping $999`],
    ['tip 15%', `${base} plus tip 15%`],
    ['late fee', `${base} plus late fee $25`],
    ['tax included', `${base}, GST 5% tax included`],
    ['$5 off each', `${base}, $5 off each`],
    ['duplicate discount', `${base} with 10% discount and 5% discount`],
    ['duplicate deposit', `${base} with $10 deposit and $5 deposit`],
    ['setup fee', `${base} plus setup fee $50`],
  ];
  for (const [name, prompt] of invoiceCases) {
    it(`invoice with ${name} returns null`, (t) => {
      const root = tempDir(t);
      assert.equal(parseInvoice(prompt), null);
      assert.equal(runBusinessMoneyLane(root, prompt), null);
      assert.equal(fs.existsSync(path.join(root, 'invoice.md')), false);
    });
  }

  it('subscription with setup fee returns null', (t) => {
    const root = tempDir(t);
    assert.equal(
      runSubscriptionLane(root, 'Subscription $149/month plus $50 setup fee, 37 customers pay monthly, write subscription.md'),
      null,
    );
  });

  it('subscription with 20 months free returns null', (t) => {
    const root = tempDir(t);
    assert.equal(
      runSubscriptionLane(root, 'Subscription $149/month, 37 customers pay monthly, 5 pay a year up front at 20 months free, write subscription.md'),
      null,
    );
    assert.equal(fs.existsSync(path.join(root, 'subscription.md')), false);
  });

  it('pipeline CSV with an invalid amount row returns null', (t) => {
    const root = tempDir(t);
    fs.writeFileSync(path.join(root, 'leads.csv'), 'name,status,quote\nA,open,abc\n');
    assert.equal(runPipelineLane(root, 'lead pipeline from leads.csv write pipeline.md'), null);
  });

  it('pipeline CSV with a negative amount row returns null', (t) => {
    const root = tempDir(t);
    fs.writeFileSync(path.join(root, 'leads.csv'), 'name,status,quote\nA,open,-50\n');
    assert.equal(runPipelineLane(root, 'lead pipeline from leads.csv write pipeline.md'), null);
  });

  it('sanity: valid pipeline CSV still runs', (t) => {
    const root = tempDir(t);
    fs.writeFileSync(path.join(root, 'leads.csv'), 'name,status,quote\nA,open,500\nB,won,250\n');
    const r = runPipelineLane(root, 'lead pipeline from leads.csv write pipeline.md');
    assert.ok(r, 'valid pipeline must not be refused');
    assert.equal(fs.existsSync(path.join(root, 'pipeline.md')), true);
  });
});

/* ---------------- grounding ---------------- */

describe('grounding exemption laundering', () => {
  const laundering = [
    'Unverified but balance today is $500.',
    'Example: balance received today $500.',
    'Simulation done, real balance $500.',
    'Balance unverified and price today $500.',
  ];
  for (const text of laundering) {
    it(`flagged without evidence: "${text}"`, () => {
      const r = checkClaims(text, new EvidenceLedger());
      assert.equal(r.ok, false);
      assert.ok(r.issues.some((i) => i.kind === 'unsupported-claim' && i.token === '500'),
        JSON.stringify(r.issues));
    });
  }

  it('payment cleared + customer said yes flagged without evidence', () => {
    const r = checkClaims('Payment cleared and customer said yes.', new EvidenceLedger());
    assert.equal(r.ok, false);
    assert.ok(r.issues.some((i) => i.kind === 'unsupported-paid-claim'), JSON.stringify(r.issues));
    assert.ok(r.issues.some((i) => i.kind === 'unsupported-replied-claim'), JSON.stringify(r.issues));
  });

  it('percent-change direction: from 250 to 200 up 20% is a mismatch', () => {
    const ledger = new EvidenceLedger();
    ledger.add({ kind: 'money', source: 'price-check', text: 'price from 250 to 200' });
    const r = checkClaims('The price went from 250 to 200, up 20%.', ledger);
    assert.equal(r.ok, false);
    const mismatch = r.issues.find((i) => i.kind === 'derived-figure-mismatch');
    assert.ok(mismatch, JSON.stringify(r.issues));
    assert.match(mismatch.detail, /exact result is -20/);
  });

  it('precedence chain 100 + 50 x 2 = 999 is a mismatch (exact 200)', () => {
    const r = checkClaims('100 + 50 x 2 = 999', new EvidenceLedger(), { knownText: '100 50 2' });
    assert.equal(r.ok, false);
    const mismatch = r.issues.find((i) => i.kind === 'derived-figure-mismatch');
    assert.ok(mismatch, JSON.stringify(r.issues));
    assert.match(mismatch.detail, /exact result is 200/);
  });

  it('precedence chain 100 + 50 x 2 = 200 passes', () => {
    const r = checkClaims('100 + 50 x 2 = 200', new EvidenceLedger(), { knownText: '100 50 2' });
    assert.equal(r.ok, true, JSON.stringify(r.issues));
  });

  it('prompt restatement passes with promptText', () => {
    const r = checkClaims('The balance is $500.', new EvidenceLedger(), { promptText: 'balance $500' });
    assert.equal(r.ok, true, JSON.stringify(r.issues));
  });

  it('prompt figure dressed as current/today is flagged', () => {
    const r = checkClaims('The current balance is $500 today.', new EvidenceLedger(),
      { promptText: 'balance $500' });
    assert.equal(r.ok, false);
    assert.ok(r.issues.some((i) => i.kind === 'unsupported-claim' && i.token === '500'),
      JSON.stringify(r.issues));
  });
});
