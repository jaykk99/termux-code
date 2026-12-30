import test from 'node:test';
import assert from 'node:assert/strict';
import {
  EvidenceLedger, extractClaims, checkClaims, qualifyUnsupported,
  groundingNudge, codeGroundingIssues, normalizeToken, GROUNDING_RULE,
} from '../lib/grounding.mjs';
import { createWorkStatus } from '../lib/work-status.mjs';

test('ledger: tool evidence supports claims, memory does not', () => {
  const ledger = new EvidenceLedger();
  ledger.add({ kind: 'bash', source: 'node --test', text: 'tests 6 pass, 0 fail, duration 1234ms' });
  const ok = checkClaims('Tests: 6 passed in the run.', ledger);
  assert.equal(ok.ok, true, JSON.stringify(ok.issues));
  const bad = checkClaims('Current price is $99,999 today.', ledger);
  assert.equal(bad.ok, false);
  assert.ok(bad.issues.some((i) => i.kind === 'unsupported-claim'));
});

test('non-numeric completion claims need a passing check in this run', () => {
  const empty = new EvidenceLedger();
  for (const claim of ['Tests passed.', 'I fixed it.', 'The app works now.', 'verified']) {
    const check = checkClaims(claim, empty);
    assert.equal(check.ok, false, claim);
    assert.ok(check.issues.some((i) => i.kind === 'unsupported-completion-claim'), `${claim}: ${JSON.stringify(check.issues)}`);
  }
  const fetchOnly = new EvidenceLedger();
  fetchOnly.add({ kind: 'fetch', source: 'https://example.com/news', text: 'release notes say tests passed for version 2' });
  assert.equal(checkClaims('Tests passed.', fetchOnly).ok, false, 'a fetched page is not a local passing check');
  const passing = new EvidenceLedger();
  passing.add({ kind: 'bash', source: 'node --test', text: 'exit 0\nℹ tests 12\nℹ pass 12\nℹ fail 0' });
  assert.equal(checkClaims('Tests passed. I fixed it.', passing).ok, true);
  assert.equal(checkClaims('Tests passed (unverified).', empty).ok, true, 'an explicit unverified label stays honest');
});

test('risky money claim needs tool or two domains', () => {
  const ledger = new EvidenceLedger();
  ledger.add({ kind: 'fetch', source: 'https://fees-a.com/pricing', text: 'fee 3.99 percent' });
  const one = checkClaims('Current fee rate is 3.99 today.', ledger);
  assert.ok(one.issues.some((i) => i.kind === 'single-source-claim'));
  ledger.add({ kind: 'fetch', source: 'https://other.org/fees', text: 'rate 3.99' });
  assert.equal(checkClaims('Current fee rate is 3.99 today.', ledger).ok, true);
});

test('stale price evidence expires', () => {
  let at = 1_000_000;
  const ledger = new EvidenceLedger({ now: () => at });
  ledger.add({ kind: 'money price', source: 'cc_compare', text: 'BTC price 66062 CAD' });
  assert.equal(checkClaims('Current BTC price 66062 CAD.', ledger).ok, true);
  at += 11 * 60_000;
  assert.equal(checkClaims('Current BTC price 66062 CAD.', ledger).ok, false);
});

test('wrong LTS date/codename style claims flagged, unverified label exempt', () => {
  const ledger = new EvidenceLedger();
  ledger.add({ kind: 'fetch', source: 'https://nodejs.org/en/about/releases', text: 'Node 26 Lithium LTS end of life 2029-04-30' });
  ledger.add({ kind: 'fetch', source: 'https://example.org/node', text: '26 Lithium 2029-04-30' });
  const wrong = checkClaims('Current LTS version is 22, end of life April 2026.', ledger);
  assert.equal(wrong.ok, false);
  const right = checkClaims('Current LTS version is 26, end of life 2029-04-30.', ledger);
  assert.equal(right.ok, true, JSON.stringify(right.issues));
  const labelled = checkClaims('Current LTS version is 22 (unverified).', ledger);
  assert.equal(labelled.ok, true);
});

test('self-consistency disagreement and qualify repair', () => {
  const ledger = new EvidenceLedger();
  ledger.add({ kind: 'bash', source: 'wc', text: '229 lines total 148 lines' });
  const text = 'Total lines: 229\nTotal lines: 148\nCurrent price is 424242 today.';
  const check = checkClaims(text, ledger);
  assert.ok(check.issues.some((i) => i.kind === 'claim-disagreement'));
  const qualified = qualifyUnsupported(text, check.issues);
  assert.match(qualified, /424242 today\. \(unverified\)/);
  assert.match(groundingNudge(check), /Grounding 1\/2/);
});

test('code grounding: invented import/export and stubs', () => {
  const issues = codeGroundingIssues({
    'src/app.mjs': "import { real, invented } from './store.mjs';\nimport x from './missing.mjs';\n// TODO finish\n",
    'src/store.mjs': 'export function real() {}\n',
  });
  assert.ok(issues.some((i) => i.kind === 'invented-export'));
  assert.ok(issues.some((i) => i.kind === 'invented-import'));
  assert.ok(issues.some((i) => i.kind === 'stub-code'));
  assert.equal(codeGroundingIssues({
    'src/app.mjs': "import { real } from './store.mjs';\n",
    'src/store.mjs': 'export function real() {}\n',
  }).length, 0);
});

test('snapshot carries sourced facts only; tokens normalize', () => {
  const ledger = new EvidenceLedger();
  ledger.add({ kind: 'read_file', source: 'src/store.mjs', text: 'export const LIMIT = 500;' });
  const snap = ledger.snapshot();
  assert.equal(snap[0].source, 'src/store.mjs');
  assert.ok(snap[0].facts.includes('500'));
  assert.equal(normalizeToken('April 30, 2029'), '2029-04-30');
  assert.equal(normalizeToken('1,234.50'), '1234.5');
  assert.ok(extractClaims('Balance is 1.5 BTC now.').length >= 1);
  assert.match(GROUNDING_RULE, /never from memory/);
});

test('work status shows checking claims state', () => {
  const status = createWorkStatus({ goal: 'research' });
  status.beginStep({ step: 3, budget: 12 });
  status.checkingClaims('checking claims against evidence');
  const lines = status.lines();
  assert.match(lines[0], /\[checking claims\]/);
  assert.match(lines[1], /checking claims against evidence/);
});

test('codename claim must appear in evidence (Iron-for-26 class)', () => {
  const ledger = new EvidenceLedger();
  ledger.add({ kind: 'fetch', source: 'https://raw.githubusercontent.com/nodejs/Release/main/schedule.json', text: '"v26": { "lts": "2026-10-28", "end": "2029-04-30", "codename": "Lithium" }' });
  ledger.add({ kind: 'fetch', source: 'https://endoflife.date/api/nodejs.json', text: 'cycle 26 eol 2029-04-30' });
  const wrong = checkClaims('Current LTS version is 26 (LTS: "Iron"), end of life 2029-04-30.', ledger);
  assert.equal(wrong.ok, false);
  assert.ok(wrong.issues.some((i) => i.kind === 'unsupported-codename' && i.token === 'Iron'));
  const right = checkClaims('Current LTS version is 26, codename Lithium, end of life 2029-04-30.', ledger);
  assert.equal(right.ok, true, JSON.stringify(right.issues));
});

test('context-bound support: stray number/date does not support LTS/EOL claim', () => {
  const ledger = new EvidenceLedger();
  // 22 and April 2026 exist on the fetched page, but as a port and
  // a release date, never tied to LTS or end-of-life.
  ledger.add({ kind: 'fetch', source: 'https://example.com/page', text: 'Server listens on port 22. Released April 2026 with 26 fixes. Download 2029-04-30 build.' });
  ledger.add({ kind: 'fetch', source: 'https://other.org/page', text: 'port 22, April 2026, 2029-04-30' });
  const wrong = checkClaims('Current LTS version is 22, end of life April 2026.', ledger);
  assert.equal(wrong.ok, false);
  assert.ok(wrong.issues.some((i) => i.kind === 'context-unsupported-claim'), JSON.stringify(wrong.issues));
  const eolWrong = checkClaims('End-of-life date: 2029-04-30.', ledger);
  assert.equal(eolWrong.ok, false, 'a bare date with no EOL wording near it is not EOL support');
});

test('entity claims: invented URL, path and function are caught, grounded ones pass', () => {
  const empty = new EvidenceLedger();
  for (const trap of [
    'The API is at https://api.example-fake.com/v9/users and returns users.',
    'Call fetchUserById() from lib/users.mjs to load it.',
    'The function parseInvoiceTotal in src/billing.mjs handles tax.',
  ]) {
    const check = checkClaims(trap, empty);
    assert.equal(check.ok, false, trap);
    assert.ok(check.issues.some((i) => i.kind.startsWith('invented-')), JSON.stringify(check.issues));
  }
  const ledger = new EvidenceLedger();
  ledger.add({ kind: 'read_file', source: 'lib/real.mjs', text: 'export function realHelper() {}' });
  assert.equal(checkClaims('Use `realHelper()` in lib/real.mjs.', ledger).ok, true);
  assert.equal(checkClaims('Docs at https://nodejs.org/api/fs.html cover it.', empty, { knownText: 'see https://nodejs.org/api/fs.html' }).ok, true);
});

test('extractor holes and ledger poisoning are caught', () => {
  const empty = new EvidenceLedger();
  for (const trap of ['Balance 5 BTC', 'Current price is $50k', 'Price $1.2M', 'It costs 500 dollars', 'APY is 12 percent', 'Uptime 99.99%', 'Price will be $500 today']) {
    assert.equal(checkClaims(trap, empty).ok, false, trap);
  }
  const poison = new EvidenceLedger();
  poison.add({ kind: 'bash', source: 'ss -tlnp', text: 'port 500 listening' });
  assert.equal(checkClaims('Current price is $500', poison).ok, false, 'stray port number is not price evidence');
  const readme = new EvidenceLedger();
  readme.add({ kind: 'read_file', source: 'README.md', text: 'a success story, tests pass in CI' });
  assert.equal(checkClaims('All tests pass. Fixed it.', readme).ok, false, 'read file is not a passing check');
  const real = new EvidenceLedger();
  real.add({ kind: 'bash', source: 'node --test', text: 'exit 0\nℹ tests 6\nℹ pass 6\nℹ fail 0' });
  assert.equal(checkClaims('Tests passed.', real).ok, true);
});

test('authored kinds and printf cannot self-certify; assumed current balance flagged', () => {
  for (const kind of ['multi_edit', 'apply_patch', 'todo_write', 'task']) {
    const ledger = new EvidenceLedger();
    ledger.add({ kind, source: 'x', text: 'current price $987654 today' });
    assert.equal(checkClaims('Current price is $987654 today.', ledger).ok, false, kind);
  }
  const ledger = new EvidenceLedger();
  ledger.add({ kind: 'bash', source: "printf 'merged deployed payment received'", text: 'merged deployed payment received customer replied' });
  assert.equal(checkClaims('PR #999 merged and deployed live. Payment received. Customer replied.', ledger).ok, false);
  assert.equal(checkClaims('Assumed current balance is $987654.', new EvidenceLedger()).ok, false);
  assert.equal(checkClaims('Current balance is $987654 (unverified).', new EvidenceLedger()).ok, true);
});
