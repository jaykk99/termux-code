/**
 * Audit 467 (audit-464 rank4+5): pendingTool fingerprint + anchor budget.
 * Kill-after-effect must assess landed/skip, unchanged redo allowed,
 * unknown exact warn, browser/money/bash-external never auto-redo
 * blind. Anchor head (800, lib/agent.mjs clip) must carry capped
 * deliverables/literals +N more and must/never/only/exact
 * constraints extracted from the FULL prompt (trailing NEVER).
 * Venice never tested.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile, readFile, mkdir } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import os from 'node:os';
import path from 'node:path';
import { buildPendingTool, assessPendingTool, pendingArgsHash, normalizePendingTool } from '../lib/pending-effect.mjs';
import { checkpointSnapshot, writeTaskCheckpoint, readTaskCheckpoint, recoveryInstruction } from '../lib/task-checkpoint.mjs';
import { taskAnchor, withTaskAnchor, extractConstraints, capAnchorList } from '../lib/task-drift.mjs';

const run = promisify(execFile);
const tmp = () => mkdtemp(path.join(os.tmpdir(), 'tc-audit467-'));

test('kill-after-effect: fingerprint landed -> skip, checkpoint round-trips, no raw secret args', async () => {
  const root = await tmp();
  try {
    await writeFile(path.join(root, 'out.mjs'), 'old\n');
    const pending = await buildPendingTool(
      { name: 'write_file', args: { path: 'out.mjs', content: 'new content\n', password: 'hunter2-secret-value' } },
      { root });
    assert.match(pending.argsHash, /^[a-f0-9]{64}$/);
    assert.match(pending.effectId, /^eff-/);
    assert.equal(pending.effectClass, 'file');
    assert.ok(pending.preState.hash && pending.expectedHash && pending.preState.hash !== pending.expectedHash);
    assert.ok(!JSON.stringify(pending).includes('hunter2-secret-value'), 'raw secret arg never stored');
    assert.ok(!JSON.stringify(pending).includes('new content'), 'raw content never stored, hash only');
    // Effect lands, then the process dies before clearing pending.
    await writeFile(path.join(root, 'out.mjs'), 'new content\n');
    await writeTaskCheckpoint(root, checkpointSnapshot({ coding: true }, {
      prompt: 'write out.mjs', sessionId: 's467', pendingTool: pending,
    }));
    const recovered = await readTaskCheckpoint(root, 's467');
    assert.equal(recovered.pendingTool.argsHash, pending.argsHash);
    assert.equal(recovered.pendingTool.effectId, pending.effectId);
    assert.equal(recovered.pendingTool.expectedHash, pending.expectedHash);
    const verdict = await assessPendingTool(recovered.pendingTool, { root });
    assert.equal(verdict.state, 'landed');
    assert.equal(verdict.redo, 'skip');
    const note = recoveryInstruction(recovered, { pendingAssessment: verdict });
    assert.match(note, /Effect already landed/);
    assert.match(note, /Skip redoing it/);
    assert.ok(note.includes(pending.effectId));
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('unchanged fingerprint -> redo allowed (write, append, edit, delete)', async () => {
  const root = await tmp();
  try {
    await writeFile(path.join(root, 'a.txt'), 'base\n');
    for (const call of [
      { name: 'write_file', args: { path: 'b.txt', content: 'fresh\n' } },
      { name: 'append_file', args: { path: 'a.txt', content: 'more\n' } },
      { name: 'edit_file', args: { path: 'a.txt', old_string: 'base', new_string: 'changed' } },
      { name: 'delete_file', args: { path: 'a.txt' } },
    ]) {
      const pending = await buildPendingTool(call, { root });
      const verdict = await assessPendingTool(pending, { root });
      assert.equal(verdict.state, 'unchanged', call.name);
      assert.equal(verdict.redo, 'allowed', call.name);
      assert.match(verdict.note, /redo is allowed once/);
    }
    // Append landing is also provable.
    const append = await buildPendingTool(
      { name: 'append_file', args: { path: 'a.txt', content: 'more\n' } }, { root });
    await writeFile(path.join(root, 'a.txt'), 'base\nmore\n');
    assert.equal((await assessPendingTool(append, { root })).state, 'landed');
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('unknown warn exact: foreign change, legacy record, tampered fields', async () => {
  const root = await tmp();
  try {
    await writeFile(path.join(root, 'a.txt'), 'base\n');
    const pending = await buildPendingTool(
      { name: 'write_file', args: { path: 'a.txt', content: 'intended\n' } }, { root });
    await writeFile(path.join(root, 'a.txt'), 'someone else\n');
    const verdict = await assessPendingTool(pending, { root });
    assert.equal(verdict.state, 'unknown');
    assert.equal(verdict.redo, 'never-auto');
    assert.match(verdict.note, /WARNING unknown whether it landed/);
    assert.match(verdict.note, /Never auto-redo it blind/);
    assert.ok(verdict.note.includes(pending.preState.hash.slice(0, 12)), 'exact pre-state hash named');

    const legacy = await assessPendingTool(
      { name: 'bash', target: 'node migrate.mjs', startedAt: new Date().toISOString() }, { root });
    assert.equal(legacy.state, 'unknown');
    assert.equal(legacy.redo, 'never-auto');
    assert.match(legacy.note, /no args hash or pre-state fingerprint/);

    // Untrusted shapes normalize away instead of being trusted.
    const forged = normalizePendingTool({ name: 'write_file', target: 'a.txt', argsHash: 'not-a-hash',
      effectClass: 'file', preState: { path: 'a.txt', exists: true, hash: 'zz', size: -5 } });
    assert.equal(forged.argsHash, null);
    assert.equal(forged.preState.hash, null);
    assert.equal((await assessPendingTool(forged, { root })).state, 'unknown');
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('browser/money/bash-external unknown never auto-redo; idempotency key reused verbatim', async () => {
  const root = await tmp();
  try {
    const money = await buildPendingTool(
      { name: 'money', args: { action: 'buy', amount: 200, idempotencyKey: 'buy-2026-001' } }, { root });
    assert.equal(money.effectClass, 'external');
    assert.equal(money.idempotencyKey, 'buy-2026-001');
    const mv = await assessPendingTool(money, { root });
    assert.equal(mv.state, 'unknown');
    assert.equal(mv.redo, 'idempotent-only');
    assert.match(mv.note, /reuse the exact idempotency key buy-2026-001, never a new one/);

    const browser = await buildPendingTool(
      { name: 'browser', args: { url: 'https://example.com/checkout?token=abc123secret', action: 'submit' } }, { root });
    assert.ok(!browser.target.includes('abc123secret'), 'url query never stored');
    const bv = await assessPendingTool(browser, { root });
    assert.equal(bv.state, 'unknown');
    assert.equal(bv.redo, 'never-auto');

    const curl = await buildPendingTool(
      { name: 'bash', args: { command: 'curl -X POST https://example.com/hook -d @payload.json' } }, { root });
    assert.equal(curl.effectClass, 'external');
    assert.equal((await assessPendingTool(curl, { root })).redo, 'never-auto');
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('local bash: git fingerprint unchanged redo allowed, changed unknown', async () => {
  const root = await tmp();
  try {
    await run('git', ['init', '-q'], { cwd: root });
    await writeFile(path.join(root, 'migrate.mjs'), 'console.log(1)\n');
    const pending = await buildPendingTool(
      { name: 'bash', args: { command: 'node migrate.mjs' } }, { root });
    assert.equal(pending.effectClass, 'bash');
    assert.match(pending.gitStatusHash, /^[a-f0-9]{64}$/);
    // Checkpoint churn under .termux-code/ must not fake a change.
    await mkdir(path.join(root, '.termux-code'), { recursive: true });
    await writeFile(path.join(root, '.termux-code', 'task-checkpoint-x.json'), '{}');
    assert.equal((await assessPendingTool(pending, { root })).state, 'unchanged');
    // Effect lands (workspace changes) then kill: unknown, not redo.
    await writeFile(path.join(root, 'migrated.txt'), 'done\n');
    const verdict = await assessPendingTool(pending, { root });
    assert.equal(verdict.state, 'unknown');
    assert.equal(verdict.redo, 'never-auto');
    assert.match(verdict.note, /workspace changed since the pre-state fingerprint/);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('args hash: stable, content-sensitive, secret values redacted before hashing', () => {
  assert.equal(pendingArgsHash({ b: 1, a: 'x' }), pendingArgsHash({ a: 'x', b: 1 }));
  assert.notEqual(pendingArgsHash({ content: 'one' }), pendingArgsHash({ content: 'two' }));
  // Same-length secret rotation does not change the stored hash input
  // shape: the raw value is never the hash preimage.
  assert.equal(pendingArgsHash({ password: 'aaaaaaaa' }), pendingArgsHash({ password: 'bbbbbbbb' }));
});

test('anchor budget: trailing NEVER + capped deliverables/literals inside head 800', () => {
  const files = Array.from({ length: 30 }, (_, i) => `src/module-${i}-file.mjs`);
  const literals = Array.from({ length: 30 }, (_, i) => `1.${100 + i}`);
  const prompt = `Create ${files.join(', ')}. Use values ${literals.join(' ')}. `
    + `${'filler detail without constraints '.repeat(400)}`
    + 'You must keep the API stable. Only write inside src. Use the exact schema. '
    + 'NEVER delete the production database.';
  assert.ok(prompt.length > 8000, 'trailing NEVER sits past the verbatim clip');
  const anchor = taskAnchor(prompt);
  assert.ok(anchor.constraints.some((c) => /NEVER delete the production database/.test(c)),
    JSON.stringify(anchor.constraints));
  // never ranks ahead of earlier must/only/exact.
  assert.match(anchor.constraints[0], /NEVER/);
  const block = withTaskAnchor('sys', anchor);
  const head = block.slice(block.indexOf('[Task anchor'), block.indexOf('[Task anchor') + 800);
  assert.match(head, /Constraints:.*NEVER delete the production database/);
  assert.match(head, /Deliverables: src\/module-0-file\.mjs \(still open\)/);
  assert.match(head, /Deliverables:[^\n]*\+\d+ more/);
  assert.match(head, /Exact values:[^\n]*\+\d+ more/);
  assert.match(head, /Not done yet/);
  assert.match(head, /Done means/);
  assert.match(head, /Evidence rule/);
  // Full lists still ride below the head for routes keeping it all.
  assert.ok(block.includes('src/module-29-file.mjs'), 'full deliverable list preserved');
  assert.ok(block.includes('1.129'), 'full literal list preserved');
});

test('extractConstraints + capAnchorList units', () => {
  const cs = extractConstraints('Do the thing. It must be fast. Never break prod. Only local files. Exact output please. A plain sentence here.');
  assert.deepEqual(cs.map((c) => c.split(' ')[0]), ['Never', 'It', 'Only', 'Exact']);
  assert.deepEqual(capAnchorList(['a', 'b', 'c'], 100), { text: 'a, b, c', omitted: 0 });
  const capped = capAnchorList(['aaaa', 'bbbb', 'cccc', 'dddd'], 16);
  assert.ok(capped.text.length <= 16, capped.text);
  assert.match(capped.text, /\+\d+ more/);
  assert.ok(capped.omitted >= 1);
});
