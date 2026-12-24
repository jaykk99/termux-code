import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {createRunErrorLog, formatRunErrorSummary} from '../lib/run-errors.mjs';

const dummy = 'fixture-not-a-real-passphrase';
const label = 'password=' + dummy;

test('error diagnostics redact known credential-shaped data before saving or displaying', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'ledger-privacy-fixture-'));
  try {
    const log = createRunErrorLog({root, runId: 'privacy-fixture'});
    log.observeToolCall({name:'read_file', args:{path:'fixture/' + label}, result:'File not found (ENOENT): fixture', ok:false});
    log.record({kind:'command_failed',source:'fixture',target:label,key:'fixture|' + label,plain:'fixture ' + label,message:'fixture ' + label});
    const summary = log.summary();
    const result = await log.write();
    for (const [name, text] of [
      ['entries', JSON.stringify(log.entries)],
      ['summary', JSON.stringify(summary)],
      ['display', formatRunErrorSummary(summary)],
      ['json', await readFile(result.file,'utf8')],
      ['log', await readFile(result.log,'utf8')]
    ]) {
      assert.equal(text.includes(dummy), false, name + ' contained credential-shaped fixture');
      assert.ok(text.includes('fixture'), name + ' lost safe contextual label');
    }
  } finally { await rm(root,{recursive:true,force:true}); }
});

test('same redacted diagnostic still matches its exact retry key', () => {
  const log=createRunErrorLog({runId:'retry-fixture'});
  const args={path:'fixture/' + label};
  log.observeToolCall({name:'read_file',args,result:'File not found (ENOENT): fixture',ok:false});
  assert.equal(log.summary().unresolved,1);
  log.observeToolCall({name:'read_file',args,result:'ordinary fixture content',ok:true});
  assert.equal(log.summary().unresolved,0);
  assert.equal(log.summary().fixed,1);
});

test('privacy change preserves ordinary path labels and independent retry accounting', () => {
  const log=createRunErrorLog({runId:'ordinary-audit-fixture'});
  const args={path:'fixture/missing.txt'};
  log.observeToolCall({name:'read_file',args,result:'File not found (ENOENT): fixture/missing.txt',ok:false});
  assert.equal(log.entries[0].key,'read_file|fixture/missing.txt');
  assert.equal(log.entries[0].target,'fixture/missing.txt');
  log.observeToolCall({name:'read_file',args:{path:'fixture/other.txt'},result:'ordinary fixture content',ok:true});
  assert.equal(log.summary().unresolved,1);
  log.observeToolCall({name:'read_file',args,result:'ordinary fixture content',ok:true});
  assert.equal(log.summary().fixed,1);
});
