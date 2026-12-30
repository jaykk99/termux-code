import test from 'node:test';
import assert from 'node:assert/strict';
process.env.VENICE_GUEST_ENDPOINT = 'http://127.0.0.1:9';
import { formatFinalReply, hasDoneClaim, isPromiseLine } from '../lib/reply-guard.mjs';
import { isUncensoredModel, isUncensoredLiveModel, UNCENSORED_ALLOWLIST } from '../lib/uncensored.mjs';
import { HORDE_PREFERRED_ORDER, HORDE_MODEL_SETTINGS } from '../lib/models.mjs';
import { BENCH_MODELS } from '../lib/bench-model-health.mjs';

// audit484 reply + model removal:
// (1) final replies default to one/two short plain lines, no headings,
// no promises, and plain chat (task=false) no longer bypasses the guard.
// (2) common done wording now counts as a done claim and is stripped when
// the independent check has not passed.
// (3) demigod-goliath-120b refused a real live padlock prompt on 2026-12-26;
// it is not allowlisted, not seated, has no settings row and is not a bench pin.

test('484 reply guard: short plain defaults, headings and promises drop even for plain chat', () => {
  const raw = [
    '## Summary',
    '### What changed',
    'I fixed the parser.',
    'This will definitely work now.',
    'I will fix the rest next.',
    'Let me know if you need anything else.',
  ].join('\n');
  for (const task of [false, true]) {
    const out = formatFinalReply(raw, { verified: true, missing: [], task });
    const lines = out.split('\n');
    assert.ok(lines.length >= 1 && lines.length <= 2, `task=${task}: ${out}`);
    assert.ok(out.length <= 240, `task=${task} length=${out.length}`);
    assert.equal(lines[0], 'I fixed the parser.', out);
    assert.doesNotMatch(out, /#|\*\*|`|will (?:definitely )?work|i will fix|let me know/i);
    assert.equal(isPromiseLine(out), false);
  }
  const long = Array.from({ length: 12 }, (_, i) => `Line ${i + 1} of a long final reply.`).join('\n');
  const whole = formatFinalReply(long, { verified: true, task: true });
  assert.equal(whole.split('\n').length, 12, 'task final reply keeps the full list');
  const clipped = formatFinalReply(long, { verified: true, task: true, maxLines: 2, maxChars: 240 });
  assert.ok(clipped.split('\n').length <= 2);
  assert.ok(clipped.length <= 240);
});

test('484 reply guard: common done wording is a claim and drops before a passed check', () => {
  const claims = [
    'All done.',
    'Tests are passing.',
    'Tests have passed.',
    'All tests are green.',
    'Checks are green.',
    'Build is green.',
    'The build works now.',
    'It now works as expected.',
    'I fixed the bug.',
  ];
  for (const claim of claims) {
    assert.equal(hasDoneClaim(claim), true, claim);
    const out = formatFinalReply(`I updated parser.mjs. ${claim}`, {
      verified: false, missing: ['run node --test'], task: true,
    });
    const lines = out.split('\n');
    assert.equal(lines[0], 'I updated parser.mjs.', `${claim}: ${out}`);
    assert.match(lines[1], /^Still missing: run node --test/);
    assert.ok(lines.length <= 2, out);
    assert.equal(hasDoneClaim(out), false, out);
  }
  const passed = formatFinalReply('Tests are passing.', { verified: true, missing: [], task: true });
  assert.match(passed, /Tests are passing/);
});

test('484 models: refused demigod-goliath-120b is not admitted, seated or pinned', () => {
  const id = 'koboldcpp/demigod-goliath-120b';
  assert.ok(!UNCENSORED_ALLOWLIST.has(`horde/${id}`));
  assert.equal(isUncensoredModel({ provider: 'horde', id }), false);
  assert.equal(isUncensoredModel({ provider: 'horde', id, label: 'demigod goliath 120B' }), false);
  assert.equal(isUncensoredLiveModel({ provider: 'horde', id }), false);
  assert.equal(isUncensoredModel({ provider: 'horde', id: `horde/${id}` }), false);
  assert.ok(!HORDE_PREFERRED_ORDER.includes(id));
  assert.equal(Object.hasOwn(HORDE_MODEL_SETTINGS, id), false);
  assert.ok(!BENCH_MODELS.includes(id));
});
