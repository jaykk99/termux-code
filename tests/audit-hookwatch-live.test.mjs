/**
 * HookWatch live-run regression tests: a silent/parked pinned route must
 * actually receive the CLI fallback flags, and repeated spec-section reads
 * must be held instead of burning the whole long-task budget.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { runFailoverTurn } from '../bin/termux-code.mjs';
import { FailureTracker } from '../lib/failover.mjs';
import { PromptPathGuard } from '../lib/prompt-path-guard.mjs';

const reply = (text, extra = {}) => ({
  text, toolCalls: [], assistantMessage: { role: 'assistant', content: text }, ...extra,
});
const inferway = (id) => ({
  id, provider: 'inferway', auth: 'none', free: true, source: 'direct',
  label: `${id} uncensored`,
});
const horde = (id, extra = {}) => ({
  id, provider: 'horde', auth: 'horde', free: true, source: 'direct',
  label: `${id} uncensored`, eta: 0, queued: 0, jobs: 0, workers: 4, params: 31,
  ...extra,
});

test('runFailoverTurn forwards pinSilentFallback so a parked pin moves to the next route', async () => {
  const pin = inferway('qwen/qwen4-35b-a3b-uncensored');
  const fallback = horde('lmstudio/devstral-small-2-24b-instruct-2512');
  const tracker = new FailureTracker();
  tracker.parkModel(pin.provider, pin.id, 60_000);
  const calls = [];
  const out = await runFailoverTurn(
    pin,
    [pin, fallback],
    [{ role: 'user', content: 'build the app' }],
    tracker,
    async (model) => {
      calls.push(model.id);
      if (model.id === pin.id) throw new Error('provider unavailable: stalled');
      return reply('fallback answer', { servedModel: model.id });
    },
    new Set(),
    { manualModel: true, pinSilentFallback: true, retryBaseMs: 0 },
  );
  assert.equal(out.text, 'fallback answer');
  assert.equal(out.responseRoute.provider, 'horde');
  assert.equal(out.responseRoute.id, fallback.id);
  assert.deepEqual(calls, [fallback.id], 'the parked pin is skipped and the fallback is tried');
});

test('PromptPathGuard holds repeated read_spec_section calls for the same section', () => {
  const ctx = {
    path: '.termux-code/prompts/hookwatch.txt',
    outlinePath: '.termux-code/prompts/hookwatch.outline.md',
    deliverables: ['hookwatch/server.mjs', 'hookwatch/RESEARCH.md'],
    currentPhase: 'P2 Server — hookwatch/server.mjs',
    sections: [
      { id: 'S03', startLine: 51, endLine: 72 },
      { id: 'S04', startLine: 73, endLine: 81 },
    ],
    relevant: [],
    entireCorpus: true,
  };
  const guard = new PromptPathGuard();
  assert.equal(guard.check({ name: 'read_spec_section', args: { section: 'S03' } }, ctx), null);
  const second = guard.check({ name: 'read_spec_section', args: { section: 'S03' } }, ctx);
  assert.equal(second?.miss, false, 'first repeat returns the section text again with a note');
  assert.equal(second?.allowWithNote, true);
  assert.match(second.note, /already read/);
  const held = guard.check({ name: 'read_spec_section', args: { section: 'S03' } }, ctx);
  assert.equal(held?.miss, true, 'third read of the same section is held');
  assert.equal(held.stop, false, 'the model is redirected to write, not killed immediately');
  assert.match(held.note, /^SECTION_ALREADY_READ/);
  assert.match(held.note, /S03/);
  assert.match(held.note, /NEXT ACTION:/);
  assert.match(held.note, /write_file/);
  assert.match(held.note, /hookwatch\/server\.mjs/);
  assert.equal(guard.check({ name: 'read_spec_section', args: { section: 'S04' } }, ctx), null,
    'a different section is still readable');
  assert.equal(guard.check({ name: 'read_file', args: { path: ctx.path, start_line: 51, end_line: 72 } }, ctx), null,
    'bounded read_file is not affected');
});

test('PromptPathGuard keeps section read counts across auto-continue slices', () => {
  const ctx = {
    path: '.termux-code/prompts/hookwatch.txt',
    outlinePath: '.termux-code/prompts/hookwatch.outline.md',
    deliverables: ['hookwatch/server.mjs'],
    currentPhase: 'P2 Server — hookwatch/server.mjs',
    sections: [{ id: 'S03', startLine: 51, endLine: 72 }],
    relevant: [],
    entireCorpus: true,
  };
  const restored = new PromptPathGuard({ sectionReadCounts: new Map([['S03', 2]]) });
  const held = restored.check({ name: 'read_spec_section', args: { section: 'S03' } }, ctx);
  assert.equal(held?.miss, true, 'a section already read twice is held on the next slice');
  assert.match(held.note, /^SECTION_ALREADY_READ/);
});
