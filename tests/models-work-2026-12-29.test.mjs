import test from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import { coveredPendingChecks } from '../lib/finish-early.mjs';

test('focused test pass covers pending same/truncated check', () => {
  assert.deepEqual(
    coveredPendingChecks(['node --test calc', 'node --test calc.test.mjs', 'npm run lint'], 'node --test calc.test.mjs'),
    ['node --test calc', 'node --test calc.test.mjs']);
});
test('list-models never reads stdin and bench isolates HOME/Venice', () => {
  const bin = fs.readFileSync(new URL('../bin/termux-code.mjs', import.meta.url), 'utf8');
  assert.match(bin, /args\.listModels\) \? null : await readStdin/);
  assert.match(bin, /!trustHarnessVerify && \(metrics\.sawUnfinishedReply/);
  const bench = fs.readFileSync(new URL('../benchmarks/claude-level.mjs', import.meta.url), 'utf8');
  assert.match(bench, /HOME: root, VENICE_GUEST_ENDPOINT: 'http:\/\/127\.0\.0\.1:9'/);
  assert.match(bench, /unknown task id/);
  const common = fs.readFileSync(new URL('../benchmarks/bench-common.mjs', import.meta.url), 'utf8');
  assert.match(common, /HOME: root, VENICE_GUEST_ENDPOINT/);
});
import { completionState } from '../lib/completion-state.mjs';
test('absolute landed file under root satisfies relative deliverable', () => {
  const s = completionState({ root:'/tmp/x', stopReason:'verified_answer', verification:'passed',
    deliverables:['calc.mjs'], summaryFiles:[{path:'/tmp/x/calc.mjs'}],
    summaryChecks:[{command:'node --test calc.test.mjs',status:'passed'}], toolResults:1 });
  assert.ok(!s.unmet.some(u=>/deliverable missing/.test(u)), s.unmet.join(';'));
  const bad = completionState({ root:'/tmp/x', stopReason:'verified_answer', verification:'passed',
    deliverables:['report.md'], summaryFiles:[{path:'/tmp/x/archive/report.md'}],
    summaryChecks:[{command:'node --test',status:'passed'}], toolResults:1 });
  assert.ok(bad.unmet.some(u=>/deliverable missing: report.md/.test(u)));
});
