import assert from 'node:assert/strict';
import { test } from 'node:test';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRunErrorLog, formatRunErrorSummary } from '../lib/run-errors.mjs';

test('diagnostic summaries and persisted ledgers omit raw operation arguments', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'run-errors-privacy-'));
  const dummy = 'unit-fixture-secret-752831';
  const command = 'echo fixture password=' + dummy;
  try {
    const log = createRunErrorLog({ root, runId: 'test-privacy' });
    log.observeToolCall({ name: 'bash', args: { command }, result: 'exit 1\nfixture failed', ok: false });
    assert.equal(log.summary().unresolved, 1);
    assert.ok(!JSON.stringify(log.summary()).includes(dummy));
    assert.ok(!formatRunErrorSummary(log.summary()).includes(dummy));
    await log.write();
    const json = await fs.readFile(path.join(root, '.termux-code/runs/test-privacy/errors.json'), 'utf8');
    const txt = await fs.readFile(path.join(root, '.termux-code/logs/errors.log'), 'utf8');
    assert.ok(!json.includes(dummy));
    assert.ok(!txt.includes(dummy));
  } finally { await fs.rm(root, {recursive:true,force:true}); }
});

test('direct record messages are redacted and internal correlation remains unchanged', () => {
  const dummy = 'unit-fixture-secret-948156';
  const log = createRunErrorLog();
  log.record({tool:'fixture', target:'unlabelled-'+dummy, key:'internal-'+dummy, message:'password='+dummy});
  assert.ok(!JSON.stringify(log.entries).includes(dummy));
  assert.equal(log.summary().unresolved,1);
  assert.equal(log.recoverKey('internal-'+dummy),1);
  assert.equal(log.summary().fixed,1);
});
