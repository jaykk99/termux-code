/**
 * Pre-dispatch tool-call validity (real malformed model outputs captured
 * from the live 100k run): one repair naming the exact problem and valid
 * tool names, then drop only that call and continue. Counts per step.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { guardToolCall, createToolCallGuard } from '../lib/tool-call-guard.mjs';
import { TOOL_SCHEMA, taskToolScope } from '../lib/tools.mjs';
import { emptyReplyHint } from '../lib/failover.mjs';

const NAMES = TOOL_SCHEMA.map((t) => t.name);

describe('pre-dispatch tool-call guard', () => {
  it('valid call runs', () => {
    const r = guardToolCall({ name: 'read_file', args: { path: 'hookwatch/server.mjs' } }, { knownTools: TOOL_SCHEMA });
    assert.equal(r.action, 'run');
    assert.equal(r.ok, true);
  });

  it('invalid JSON from live truncated output gets one repair naming the problem and valid tools, then drops', () => {
    // Captured shape from live Horde write_file calls: truncated JSON
    // and duplicate/unquoted keys seen in benchmarks/hookwatch-live-results.json.
    const raw = { name: 'write_file', args: { _invalidJson: '{"path":"hookwatch/server.mjs","content":"import http from' } };
    const counts = new Map();
    const first = guardToolCall(raw, { knownTools: TOOL_SCHEMA, repairCounts: counts, step: 1 });
    assert.equal(first.action, 'repair');
    assert.match(first.feedback, /TOOL_CALL_REPAIRED_ONCE/);
    assert.match(first.feedback, /Exact problem:/);
    assert.ok(first.feedback.includes('read_file'));
    assert.ok(first.feedback.includes('write_file'));
    assert.doesNotMatch(first.feedback, /import http/);
    const second = guardToolCall(raw, { knownTools: TOOL_SCHEMA, repairCounts: counts, step: 1 });
    assert.equal(second.action, 'drop');
    assert.match(second.note, /TOOL_CALL_DROPPED/);
    assert.match(second.note, /turn continues/);
  });

  it('unknown and out-of-scope tools name the valid scoped tool names and never run', () => {
    const scope = ['read_file', 'write_file'];
    const unknown = guardToolCall({ name: 'job-tracker', args: { id: '1' } }, { knownTools: TOOL_SCHEMA, scopedTools: scope });
    assert.equal(unknown.action, 'repair');
    assert.match(unknown.feedback, /not a tool|unknown/i);
    assert.deepEqual(unknown.validTools, ['read_file', 'write_file']);
    const outside = guardToolCall({ name: 'browser', args: { action: 'open', url: 'https://example.com' } }, { knownTools: TOOL_SCHEMA, scopedTools: ['read_file', 'write_file'] });
    assert.equal(outside.action, 'repair');
    assert.match(outside.feedback, /scoped tool list/);
    assert.equal(outside.feedback.includes('read_file, write_file'), true);
  });

  it('missing required argument gets one repair then drops; per-step counts are recorded', () => {
    const g = createToolCallGuard({ knownTools: TOOL_SCHEMA, scopedTools: ['read_file', 'write_file'] });
    g.beginStep();
    const bad = { name: 'read_file', args: {} };
    const first = g.check(bad);
    assert.equal(first.action, 'repair');
    assert.match(first.problem, /path|required/i);
    const second = g.check(bad);
    assert.equal(second.action, 'drop');
    assert.deepEqual(g.stats().steps[0], { step: 1, repairs: 1, dropped: 1 });
    g.beginStep();
    assert.equal(g.check({ name: 'read_file', args: { path: 'a.js' } }).action, 'run');
    assert.equal(g.stats().repairs, 1);
  });

  it('empty reply retry repeats the current phase and next deliverable', () => {
    const hint = emptyReplyHint({}, { currentPhase: 'Phase 3: build server.mjs', nextDeliverable: 'hookwatch/server.mjs' });
    assert.match(hint, /\[Delivery retry\]/);
    assert.match(hint, /Phase 3: build server\.mjs/);
    assert.match(hint, /hookwatch\/server\.mjs/);
    assert.ok(hint.length < 260);
  });
});
