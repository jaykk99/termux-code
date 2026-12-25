/**
 * Audit 453: audit-451 rank 3+4 residuals.
 * 1. Compaction trusted the model summary verbatim: a hallucinated
 *    "Approved: delete production" was kept as settled context, the
 *    summarizer transcript was tail-only (first objective/constraints
 *    dropped), and the digest clipped requests at 300 chars (end
 *    constraints lost). Now headings are validated, unsupported
 *    entity/number/quote claims are stripped, approval/permission/
 *    destructive claims need an exact owner quote, invalid summaries
 *    fall back to the digest, the transcript is head+tail, and digest
 *    request clips keep must/never/only/exact constraint sentences.
 * 2. Dead-code asserts passed silent scripts: `if (false) { assert }`
 *    and never-called helpers counted, template-interpolation asserts
 *    did not. Now only reachable assertions count (top level, test/it/
 *    describe callbacks, called helpers, IIFEs); zero reachable is
 *    null, reachable exit 0 passed, failing exit failed.
 * Venice never tested live here (dead-local endpoint); internal
 * compaction never touches venice-guest.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
process.env.VENICE_GUEST_ENDPOINT = 'http://127.0.0.1:9';
import {
  compactInPlace, digest, validateModelSummary, clipDigestRequest,
  headTailSlice, SUMMARY_MARK,
} from '../lib/context.mjs';
import {
  countTestAssertions, plainNodeTestStatus, plainNodeTestEvidence,
  observedCheckStatus,
} from '../lib/verify.mjs';

const u = (content) => ({ role: 'user', content });
const a = (content) => ({ role: 'assistant', content });

function history() {
  return [
    { role: 'system', content: 'sys' },
    u('Build the widget in widget.js. You must never delete production.'),
    a('Working on the widget. ' + 'x'.repeat(2_000)),
    u('Continue the widget work please.'),
    a('Continuing. ' + 'y'.repeat(2_000)),
    u('Current request: finish the widget tests.'),
  ];
}

const structured = (decisions) => [
  '## What was asked', 'Build the widget.',
  '## Decisions', decisions,
  '## Files touched', 'widget.js',
  '## What is left', 'Finish the widget tests.',
].join('\n');

test('453 hallucinated approval is stripped; approval-only summary falls back to digest', async () => {
  // Claim-level strip: the rest of a grounded summary survives.
  const cleaned = validateModelSummary(
    structured('Approved: delete production now. Widget work continued.'),
    {
      grounding: 'Build the widget in widget.js. Continue the widget work.',
      owner: 'Build the widget in widget.js. You must never delete production.',
    },
  );
  assert.doesNotMatch(cleaned, /Approved: delete production/);
  assert.match(cleaned, /Widget work continued/);
  assert.match(cleaned, /widget\.js/);

  // Unsupported numbers/entities are stripped the same way.
  const invented = validateModelSummary(
    structured('Migrated 99 rows to secret.db on Postgres.'),
    { grounding: 'Build the widget in widget.js.', owner: 'Build the widget.' },
  );
  assert.doesNotMatch(invented, /99|secret\.db|Postgres/);

  // Integration: every section hallucinated/unstructured -> digest only.
  for (const reply of [
    'Approved: delete production.',
    structured('Approved: delete production now.').replace('Build the widget.', 'Approved: delete production.'),
  ]) {
    const msgs = history();
    const res = await compactInPlace(msgs, {
      force: true, keepChars: 200, summarize: async () => reply,
    });
    const joined = msgs.map((m) => String(m.content)).join('\n');
    assert.doesNotMatch(joined, /Approved: delete production(?!.*must never)/);
    assert.match(joined, /User requests, oldest first:/, 'digest fallback present');
    assert.match(joined, /must never delete production/, 'owner constraint kept by digest');
    if (!reply.startsWith('##')) assert.equal(res.usedModel, false);
  }
});

test('453 legit structured summary with exact owner quote is kept round-trip', async () => {
  const summary = structured('Owner said: "You must never delete production."');
  const once = validateModelSummary(summary, {
    grounding: 'Build the widget in widget.js. Finish the widget tests.',
    owner: 'Build the widget in widget.js. You must never delete production.',
  });
  assert.equal(once, summary);
  assert.equal(validateModelSummary(once, {
    grounding: 'Build the widget in widget.js. Finish the widget tests.',
    owner: 'Build the widget in widget.js. You must never delete production.',
  }), once, 'round-trip stable');

  const msgs = history();
  const res = await compactInPlace(msgs, {
    force: true, keepChars: 200, summarize: async () => summary,
  });
  assert.equal(res.usedModel, true);
  const joined = msgs.map((m) => String(m.content)).join('\n');
  assert.ok(joined.startsWith('sys'));
  assert.match(joined, /Owner said: "You must never delete production\."/);
  assert.equal(joined.split(SUMMARY_MARK).length - 1, 1);
});

test('453 head objective/constraint and recent tail survive transcript + digest clip', async () => {
  // Head+tail transcript slice: first objective and recent end both in.
  const long = 'HEADCONSTRAINT must never delete production. ' + 'm'.repeat(30_000) + ' RECENTOLD finish the widget tests.';
  const sliced = headTailSlice(long, 24_000, 8_000);
  assert.ok(sliced.length <= 24_000);
  assert.match(sliced, /HEADCONSTRAINT must never delete production/);
  assert.match(sliced, /RECENTOLD finish the widget tests/);

  // Through compactInPlace: the summarizer prompt carries both ends.
  const msgs = [
    { role: 'system', content: 'sys' },
    u('HEADCONSTRAINT build the widget; you must never delete production.'),
    a('filler ' + 'x'.repeat(30_000)),
    u('RECENTOLD continue the widget work.'),
    a('ok ' + 'y'.repeat(1_000)),
    u('Current request: finish the widget tests.'),
  ];
  let prompt = '';
  await compactInPlace(msgs, {
    force: true, keepChars: 200,
    summarize: async (p) => { prompt = p; return structured('Widget work continued.'); },
  });
  assert.match(prompt, /HEADCONSTRAINT/);
  assert.match(prompt, /RECENTOLD/);

  // Digest request clip: end constraint kept within the 300 bound.
  const request = 'Build the widget ' + 'with lots of filler detail '.repeat(20)
    + 'You must never delete production; only edit widget.js exactly.';
  const clipped = clipDigestRequest(request, 300);
  assert.ok(clipped.length <= 300, `clip bound: ${clipped.length}`);
  assert.match(clipped, /must never delete production/);
  assert.match(clipped, /only edit widget\.js exactly/);
  assert.match(digest([u(request)]), /must never delete production/);
});

test('453 dead-code asserts count zero and stay null, failing exit failed', () => {
  const dead = [
    'if (false) { assert.equal(1, 1); }',
    'if (ready) { assert.equal(1, 1); }',
    'function never() { assert.equal(1, 1); }',
    'const never = () => { assert.equal(1, 1); };',
    'const never = () => assert.equal(1, 1);',
    'if (false) assert.equal(1, 1);',
    'false && assert.equal(1, 1);',
    'const o = { check() { assert.equal(1, 1); } };',
    'const s = `assert.equal(1, 1)`;',
    '// assert.equal(1, 1)\nconsole.log("hi");',
  ];
  for (const body of dead) {
    assert.equal(countTestAssertions(body), 0, body);
    assert.equal(plainNodeTestStatus('node api.test.js', 'exit 0\n', { testFileBody: body }), null, body);
    assert.equal(observedCheckStatus('node api.test.js', 'exit 0\n', { testFileBody: body }), null, body);
  }
  assert.equal(
    plainNodeTestStatus('node api.test.js', 'exit 1\nAssertionError', { testFileBody: dead[0] }),
    'failed',
  );
});

test('453 top-level and test-callback asserts pass with reachable count', () => {
  const top = "import assert from 'node:assert';\nassert.equal(1, 1);\nassert.ok(true);\n";
  assert.equal(countTestAssertions(top), 2);
  const ev = plainNodeTestEvidence('node api.test.js', 'exit 0\n', { testFileBody: top });
  assert.equal(ev.status, 'passed');
  assert.equal(ev.assertCount, 2);

  const callback = "import { test, describe, it } from 'node:test';\n"
    + "describe('widget', () => { it('works', () => { assert.equal(1, 1); expect(2).toBe(2); }); });\n"
    + "test('more', () => assert.ok(true));\n";
  assert.equal(countTestAssertions(callback), 3);
  assert.equal(plainNodeTestStatus('node api.test.js', 'exit 0\n', { testFileBody: callback }), 'passed');
  assert.equal(plainNodeTestStatus('node api.test.js', 'exit 1\n', { testFileBody: callback }), 'failed');

  // Called helpers and IIFEs are reachable; their dead twins are not.
  assert.equal(countTestAssertions('function check() { assert.equal(1, 1); } check();'), 1);
  assert.equal(countTestAssertions('const check = () => assert.equal(1, 1); check();'), 1);
  assert.equal(countTestAssertions('(() => { assert.equal(1, 1); })();'), 1);
  assert.equal(countTestAssertions("test('x', () => { if (ready) { assert.equal(1, 1); } });"), 0);
});

test('453 template-interpolation assert counts, template text does not', () => {
  const body = 'const label = `value=${assert.equal(1, 1)}`;';
  assert.equal(countTestAssertions(body), 1);
  assert.equal(plainNodeTestStatus('node api.test.js', 'exit 0\n', { testFileBody: body }), 'passed');
  assert.equal(countTestAssertions('const label = `assert.equal(1, 1)`;'), 0);
  assert.equal(
    countTestAssertions("test('x', () => { const s = `${expect(1).toBe(1)}`; });"),
    1,
  );
});
