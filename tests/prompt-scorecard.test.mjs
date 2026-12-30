import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseManifest, parseRun, buildScorecard, markdownReport } from '../scripts/prompt-scorecard.mjs';

const catalog = parseManifest({suite:'fixture',cases:[1,2,3].map(id=>({id,name:'Task '+id,prompt:'Do a local task.',acceptance:'Inspect the output.'}))});
const line = rows => rows.map(row=>JSON.stringify(row)).join('\n');
const run = (mode,rows,extra={})=>parseRun(line([{stage:'suite',suite:catalog.suite,mode,...extra},...rows]),catalog);
const start = id=>({stage:'start',id});
const end = {stage:'complete'};
const evidence = {stage:'result',id:1,exit:0,checked:true,pass:true,tools:2,verification:'end_to_end',elapsedMs:1050};

test('the historical CLI snapshot scores zero verified, not merely zero attempted',()=>{
  const script=fileURLToPath(new URL('../scripts/prompt-scorecard.mjs',import.meta.url));
  const result=JSON.parse(execFileSync(process.execPath,[script,'--json'],{encoding:'utf8',timeout:5000}));
  assert.equal(result.runs[0].totals.deadline,10);
  assert.equal(result.runs[0].attempted,10);
  assert.equal(result.runs[0].totals.verified,0);
  assert.ok(result.runs[0].rows.every(r=>r.signals.includes('empty_reply')));
  assert.equal(result.runs[0].rows.filter(r=>r.signals.includes('tool_protocol')).length,3);
});

test('only a confirmed live end-to-end check can be verified',()=>{
  const inputs=[
    run('live',[start(1),evidence,end]),
    run('controlled',[start(1),evidence,end]),
    run('offline',[start(1),evidence,end]),
    run('live',[start(1),{...evidence,verification:undefined},end]),
    run('live',[start(1),{...evidence,checked:false,answer:'All checks passed!'},end]),
    run('live',[start(1),{...evidence,tools:0},end]),
  ];
  assert.deepEqual(buildScorecard(catalog,inputs).runs.map(x=>x.rows[0].status),
    ['verified','fixture_pass','fixture_pass','fixture_pass','partial','partial']);
});

test('keeps partial, deadlines, provider errors and missing runs distinct',()=>{
  const a=run('live',[start(1),{...evidence,deadline:true,signals:['empty_reply','not_a_signal','empty_reply']},start(2)]);
  const b=run('live',[start(1),{stage:'result',id:1,reason:'provider_error'},start(2),{stage:'result',id:2,reason:'tool_protocol_error'},start(3),{stage:'result',id:3,reason:'task_blocked'},end]);
  const report=buildScorecard(catalog,[a,b]);
  assert.deepEqual(report.runs[0].rows.map(x=>x.status),['deadline','unfinished','not_run']);
  assert.deepEqual(report.runs[1].rows.map(x=>x.status),['provider_error','tool_protocol_error','blocked']);
  assert.deepEqual(report.runs[0].rows[0].signals,['empty_reply']);
  assert.equal(report.runs[0].finished,false);
});

test('compares each run only to its previous run of the same mode',()=>{
  const first=run('live',[start(1),{stage:'result',id:1,deadline:true},start(2),{stage:'result',id:2,deadline:true},end]);
  const middle=run('offline',[start(1),evidence,end]);
  const last=run('live',[start(1),evidence,end]);
  const report=buildScorecard(catalog,[first,middle,last]);
  assert.equal(report.runs[1].changes,null);
  assert.deepEqual(report.runs[2].changes,[{id:1,from:'deadline',to:'verified'}]);
  assert.match(markdownReport(catalog,report),/Harness deadline → Verified end to end/);
});

test('rejects ambiguous, malformed and duplicate run records',()=>{
  const header={stage:'suite',suite:'fixture',mode:'live'};
  for (const rows of [[start(1),start(1)],[evidence],[start(4)],[end,start(1)],[start(1),evidence,evidence]]) {
    assert.throws(()=>parseRun(line([header,...rows]),catalog));
  }
  assert.throws(()=>parseRun(line([{...header,mode:undefined}]),catalog),/explicit mode/);
  assert.throws(()=>parseRun(line([{...header,suite:'other'}]),catalog),/matching the catalog/);
  assert.throws(()=>parseRun(line([header])+'\n[broken',catalog),/line 2/);
  assert.throws(()=>parseManifest({...catalog,cases:[catalog.cases[0],catalog.cases[0]]}),/unique/);
});

test('only safe Markdown text is rendered, not saved raw traces or HTML',()=>{
  const report = buildScorecard(catalog,[run('live',[start(1),
    {...evidence,notes:['PRIVATE_LOG'],toolTrace:['PRIVATE_TRACE']},end],{source:'<script>|&#x41; file'})]);
  const md = markdownReport(catalog,report);
  assert.doesNotMatch(md,/<script>|PRIVATE_LOG|PRIVATE_TRACE/);
  assert.match(md,/&#60;script&#62;&#124;/);
  assert.match(md,/1\.1 s/);
});

test('CLI rejects malformed input without inventing a score',()=>{
  const script=fileURLToPath(new URL('../scripts/prompt-scorecard.mjs',import.meta.url));
  const temp=mkdtempSync(path.join(os.tmpdir(),'scorecard-test-'));
  try {
    const bad=path.join(temp,'bad.jsonl');
    writeFileSync(bad,'not json');
    const result=spawnSync(process.execPath,[script,'--run',bad],{encoding:'utf8',timeout:5000});
    assert.equal(result.status,2);
    assert.equal(result.stdout,'');
    assert.match(result.stderr,/line 1/);
  } finally { rmSync(temp,{recursive:true,force:true}); }
});

test('shows requested calls separately from results and respects failed independent checks', () => {
  const input = run('controlled', [start(1), {...evidence, pass:false, toolTrace:['read_file','write_file','read_file']}, end]);
  const report = buildScorecard(catalog,[input]);
  assert.equal(report.runs[0].rows[0].status,'failed');
  assert.match(markdownReport(catalog,report),/Failed checks \| — \| 3 \| 2 \|/);
});

test('independently verified standalone CLI commands qualify only as offline fixture passes', () => {
  const result = {...evidence, tools:0, verification:'local_cli'};
  for (const [mode,status] of [['offline','fixture_pass'],['controlled','partial'],['live','partial']]) {
    assert.equal(buildScorecard(catalog,[run(mode,[start(1),result,end])]).runs[0].rows[0].status,status);
  }
});

test('focused and interrupted runs retain earlier completed outcomes for each case', () => {
  const t = { stage:'result', id:1, deadline:true };
  const inputs = [
    run('live', [start(1), t, start(2), {...t,id:2}, end]),
    run('live', [start(1), evidence, start(2)]),
    run('live', [start(2), {...evidence,id:2}, end]),
  ];
  const [first, second, third] = buildScorecard(catalog, inputs).runs;
  assert.equal(first.changes, null);
  assert.deepEqual(second.changes, [{id:1,from:'deadline',to:'verified'}]);
  assert.deepEqual(third.changes, [{id:2,from:'deadline',to:'verified'}]);
});

test('a longer timeout profile does not look like a regression or improvement', () => {
  const inputs = [
    run('live', [start(1), {stage:'result',id:1,deadline:true}, end], {profile:'linux-65s'}),
    run('live', [start(1), evidence, end], {profile:'linux-95s'}),
    run('live', [start(1), evidence, end], {profile:'linux-65s'}),
  ];
  const report = buildScorecard(catalog, inputs);
  assert.equal(report.runs[1].changes, null);
  assert.deepEqual(report.runs[2].changes, [{id:1,from:'deadline',to:'verified'}]);
  assert.match(markdownReport(catalog,report),/Comparison profile: linux-95s/);
  assert.throws(() => run('live', [end], {profile:'bad\nprofile'}), /Run profile/);
});
