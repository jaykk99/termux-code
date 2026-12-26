/**
 * Audit 469 (audit-467 rank3+5): anchor constraint lexicon +
 * compaction digest tool mapping.
 * Lexicon was never/must/only/exact/required: "Avoid paid", "No
 * signups", "Under $50", "By Friday", "Without asking", "Forbidden
 * prod" never reached the anchor, and a long clause was windowed
 * around its FIRST keyword only, dropping a trailing never/budget.
 * Digest mapped only read/write/edit: compaction erased delete/
 * move/rename/download/make_dir/read_files/grep/glob context.
 * Venice never tested (dead endpoint in env).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { taskAnchor, withTaskAnchor, extractConstraints } from '../lib/task-drift.mjs';
import { digest, clipDigestRequest } from '../lib/context.mjs';

const a = (calls) => ({
  role: 'assistant', content: '',
  tool_calls: calls.map(([name, args], i) => ({
    id: `c${i}`, function: { name, arguments: JSON.stringify(args) },
  })),
});

test('lexicon: avoid/no-signups/budget/deadline/without/forbidden all extracted, budget head', () => {
  const cs = extractConstraints(
    'Build the landing page. Avoid paid tools. No signups. Under $50 total. '
    + 'By Friday. Without asking me. Forbidden: prod database. It must be fast. Only local files.');
  assert.match(cs[0], /Under \$50/, 'budget heads the ranked list');
  const joined = cs.join('; ');
  for (const want of [/Avoid paid/, /No signups/, /Under \$50/, /By Friday/,
    /Without asking/, /Forbidden: prod/, /must be fast/, /Only local/]) {
    assert.match(joined, want);
  }
  // Rank: budget < never/ban < deadline < must < only.
  const at = (re) => cs.findIndex((c) => re.test(c));
  assert.ok(at(/Under/) < at(/Avoid/) && at(/Avoid/) < at(/By Friday/)
    && at(/By Friday/) < at(/must/) && at(/must/) < at(/Only/), cs.join(' | '));
});

test('lexicon variants: amounts, dates, bans; legit phrases stay out', () => {
  const cs = extractConstraints(
    'Spend at most 50 dollars. Budget is $20. Deadline Monday. No card. '
    + 'Prod is off-limits. Finish before 5pm. Keep it under $9.99.');
  const joined = cs.join('; ');
  for (const want of [/at most 50 dollars/, /Budget is \$20/, /Deadline Monday/,
    /No card/, /off-limits/, /before 5pm/, /under \$9\.99/]) assert.match(joined, want);
  // Legit non-constraints: idioms and bare by/under/without/no.
  assert.deepEqual(extractConstraints(
    'No problem, by the way the code under the hood is fine. '
    + 'Build it before you start testing. Without a doubt it works. '
    + 'Walk by the store under the bridge with no rush at all.'), []);
});

test('one window per occurrence: trailing never/budget in a long clause survives', () => {
  const long = 'Must use the blue theme and must keep the layout and must write the copy '
    + 'and must add the footer and must check the links and then never delete the '
    + 'production database or touch billing records at all';
  const cs = extractConstraints(long);
  assert.ok(cs.some((c) => /never delete the production database/.test(c)), cs.join(' | '));
  assert.match(cs[0], /never delete/, 'never window ranks over must windows');
  const longBudget = 'Only use the free tier tools and only local files and exactly this '
    + 'layout with the blue header and the footer copy written out in full and keep '
    + 'the whole thing under $50 including hosting and the domain name renewal';
  const cs2 = extractConstraints(longBudget);
  assert.match(cs2[0], /under \$50/, cs2.join(' | '));
});

test('anchor head: budget + never + deadline survive a must/only flood and budget flood', () => {
  const flood = Array.from({ length: 10 }, (_, i) => `It must include section ${i} exactly as written.`).join(' ');
  const block = withTaskAnchor('sys', taskAnchor(
    `Build page.html. ${flood} Under $50. Never touch prod. By Friday.`));
  const head = block.slice(0, 800);
  assert.match(head, /Constraints: Under \$50/, 'budget at head of constraints');
  assert.match(head, /Never touch prod/);
  assert.match(head, /By Friday/);
  const budgetFlood = Array.from({ length: 8 }, (_, i) => `Under $${10 + i} for part ${i}.`).join(' ');
  const block2 = withTaskAnchor('sys', taskAnchor(
    `Build page.html. ${budgetFlood} Never touch prod. By Friday.`));
  const head2 = block2.slice(0, 800);
  assert.match(head2, /Never touch prod/, 'never not pushed out by budget flood');
  assert.match(head2, /By Friday/, 'deadline not pushed out by budget flood');
});

test('digest maps delete/move/rename/download/make_dir to changed with from/to', () => {
  const d = digest([a([
    ['delete_file', { path: 'old.js' }],
    ['move_file', { from: 'a.js', to: 'src/a.js' }],
    ['rename_file', { from: 'b.js', to: 'c.js' }],
    ['download_file', { url: 'https://example.com/x.tgz', path: 'vendor/x.tgz' }],
    ['make_dir', { path: 'src/new' }],
  ])]);
  assert.match(d, /old\.js \(deleted\)/);
  assert.match(d, /a\.js \(moved to src\/a\.js\)/);
  assert.match(d, /src\/a\.js \(moved from a\.js\)/);
  assert.match(d, /b\.js \(renamed to c\.js\)/);
  assert.match(d, /c\.js \(renamed from b\.js\)/);
  assert.match(d, /vendor\/x\.tgz \(downloaded\)/);
  assert.match(d, /src\/new \(created dir\)/);
});

test('digest maps read_files paths and grep/glob to read; plain read/write/edit unchanged', () => {
  const d = digest([a([
    ['read_files', { paths: ['x.js', 'y.js'] }],
    ['grep', { pattern: 'TODO', path: 'src' }],
    ['grep', { pattern: 'FIXME' }],
    ['glob', { pattern: '**/*.test.mjs' }],
    ['glob', { pattern: '*.css', path: 'public' }],
    ['read_file', { path: 'a.js' }],
    ['write_file', { path: 'b.js', content: 'x' }],
    ['edit_file', { path: 'c.js', old_string: 'x', new_string: 'y' }],
  ])]);
  assert.match(d, /File read attempts: [^\n]*x\.js[^\n]*y\.js/);
  assert.match(d, /src \(grep TODO\)/);
  assert.match(d, /grep FIXME/);
  assert.match(d, /glob \*\*\/\*\.test\.mjs/);
  assert.match(d, /glob \*\.css in public/);
  assert.match(d, /File write attempts: b\.js \(wrote\), c\.js \(edited\)/);
  // Malformed args do not crash or invent paths.
  const d2 = digest([a([
    ['read_files', { paths: 'nope' }],
    ['move_file', {}],
    ['delete_file', {}],
    ['grep', {}],
    ['glob', {}],
  ])]);
  assert.doesNotMatch(d2, /undefined/);
});

test('digest request clip keeps budget/deadline/ban constraints past the head clip', () => {
  const filler = 'Write the marketing copy for the spring launch page with sections '
    + 'for features pricing testimonials and a footer with links. '.repeat(4);
  const out = clipDigestRequest(`${filler} Avoid paid tools and keep it under $50 by Friday.`, 300);
  assert.ok(out.length <= 300, out);
  assert.match(out, /under \$50/);
  assert.match(out, /by Friday/);
});
