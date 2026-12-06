// Run the installed CLI entry point on two generated recordings. No model or vehicle needed.
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const emit = event => console.log(JSON.stringify(event));
let revision;
let revisionScope;
try {
  revision = execFileSync('git',['rev-parse','HEAD'],{cwd:root,encoding:'utf8'}).trim();
  if (execFileSync('git',['status','--porcelain'],{cwd:root,encoding:'utf8'}).trim()) revisionScope = 'Working tree contains changes';
} catch { /* An installed archive may have no Git metadata. */ }

emit({stage:'suite',suite:'advanced-local-v1',mode:'offline',source:'Recorded OBD-II decoder',revision,revisionScope});
emit({stage:'start',id:6});
const start = Date.now();
const dir = mkdtempSync(path.join(tmpdir(),'obd-case-'));
try {
  let pass = true;
  let exit = 0;
  for (const [frames, coolant, trim, code] of [
    [['41 05 7D','41 06 80','43 01 33 00 00'], '85.00', '0.00', 'P0133'],
    [['41 05 64','41 06 90','43 01 01 01'], '60.00', '12.50', 'P0101'],
  ]) {
    const capture = path.join(dir,'input.txt');
    writeFileSync(capture, frames.join('\n'));
    const run = spawnSync(process.execPath,[path.join(root,'bin/termux-code.mjs'),'--obd2','--frames',capture],{cwd:dir,encoding:'utf8',timeout:10000});
    const lines = (run.stdout || '').split('\n').map(s=>s.trim());
    if (run.status !== 0) exit = run.status ?? 1;
    pass &&= run.status === 0 && lines[0].endsWith(' recorded') &&
      lines.includes('Coolant ' + coolant + ' °C') && lines.includes('Fuel trim bank 1 ' + trim + ' %') &&
      lines.includes('Stored trouble code ' + code);
  }
  emit({stage:'result',id:6,tools:0,checked:true,pass,exit,verification:'local_cli',elapsedMs:Date.now()-start});
  emit({stage:'complete'});
  process.exitCode = pass ? 0 : 1;
} finally {
  rmSync(dir,{recursive:true,force:true});
}
