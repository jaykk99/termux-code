/**
 * Audit 468 (audit-467 rank1+2): secret-guard shapes + grounding
 * contact/code entities. Truncated PEM, AKIA/ASIA, GCP AIza,
 * aws_secret label, URL credentials and a bare unlabelled seed
 * leaked (or redacted kindlessly); invented email/phone/order/
 * booking passed an empty ledger. Fake shapes only. Venice never
 * tested (dead-local endpoint in the run env).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { redactAllSecrets, redactDeep, secretKinds, containsSecrets } from '../lib/secret-guard.mjs';
import { checkClaims, entityClaimsIn, EvidenceLedger } from '../lib/grounding.mjs';

// Every fake shape: redacted, kind present (parity), containsSecrets
// true, idempotent, and the redacted text reports no kinds.
const SHAPES = [
  ['private-key', '-----BEGIN PRIVATE KEY-----\nQUJDREVGR0hJSktMTU5PUFFSU1RVVldYWVo=\nQUJDREVGR0hJSktMTU5PUFFSU1RVVldYWVo=\n(no END line)', 'QUJDREVG'],
  ['private-key', `-----BEGIN EC PRIVATE KEY-----\nMHQCAQEEI${'A1'.repeat(20)}`, 'MHQCAQEEI'],
  ['private-key', 'see -----BEGIN PRIVATE KEY----- in the docs', 'BEGIN PRIVATE KEY'],
  ['aws-key', 'key AKIAIOSFODNN7EXAMPLE end', 'AKIAIOSFODNN7EXAMPLE'],
  ['aws-key', 'key ASIAZ9Y8X7W6V5U4T3S2 end', 'ASIAZ9Y8X7W6V5U4T3S2'],
  ['google-key', 'key AIzaSyA1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q end', 'AIzaSyA1b2'],
  ['aws-secret', 'aws_secret_access_key = wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY', 'wJalrXUtnFEMI'],
  ['aws-secret', 'AWS_SECRET_ACCESS_KEY=wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY', 'wJalrXUtnFEMI'],
  ['url-credentials', 'clone https://alice:s3cr3tpass@git.example.com/repo.git done', 's3cr3tpass'],
  ['url-credentials', 'postgres://dbuser:dbpass123@db.example.com:5432/app', 'dbpass123'],
  ['url-credentials', `https://${'t'.repeat(30)}@github.com/x/y.git`, 't'.repeat(30)],
  ['seed-phrase', 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about', 'abandon abandon'],
  ['seed-phrase', 'note: legal winner thank year wave sausage worth useful legal winner thank yellow done', 'legal winner'],
  ['seed-phrase', '1. legal 2. winner 3. thank 4. year 5. wave 6. sausage 7. worth 8. useful 9. legal 10. winner 11. thank 12. yellow', 'legal'],
  ['seed-phrase', 'legal, winner, thank, year, wave, sausage, worth, useful, legal, winner, thank, yellow', 'legal, winner'],
];

test('audit468 secret shapes: redacted with kind parity, idempotent', () => {
  for (const [kind, input, leak] of SHAPES) {
    const clean = redactAllSecrets(input);
    assert.ok(!clean.includes(leak), `${kind} leaked: ${clean}`);
    assert.ok(secretKinds(input).includes(kind), `${kind} kind missing for: ${input.slice(0, 40)}`);
    assert.equal(containsSecrets(input), true, kind);
    assert.equal(redactAllSecrets(clean), clean, `${kind} not idempotent`);
    assert.deepEqual(secretKinds(clean), [], `${kind} kinds survive redaction: ${clean}`);
    assert.equal(containsSecrets(clean), false, kind);
  }
  // Host survives URL-credential redaction; label survives aws_secret.
  assert.match(redactAllSecrets('https://alice:s3cr3tpass@git.example.com/repo.git'), /https:\/\/\[redacted\]@git\.example\.com\/repo\.git/);
  assert.match(redactAllSecrets('aws_secret_access_key = wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY'), /^aws_secret_access_key = \[redacted:aws-secret\]$/);
  assert.equal(redactDeep({ aws_secret_access_key: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY' }).aws_secret_access_key, '[redacted]');
});

test('audit468 secret false positives bounded: prose, cert, plain URL, short shapes kept', () => {
  const kept = [
    '-----BEGIN CERTIFICATE-----\nQUJDREVGR0hJSktMTU5PUFFSU1RVVldYWVo=\n-----END CERTIFICATE-----',
    'see https://example.com/path and https://user@host.example.com/page',
    'AKIA123 short and AIzaSyShort123 short',
    'aws_secret_access_key = process.env.AWS_SECRET',
    'legal winner thank year wave sausage worth useful legal winner thank',
    'the quick brown fox jumps over the lazy dog and then runs through the green field',
    'This function reads the config file and then writes the output to the cache directory',
    `commit 8de1b63 and sha256 ${'a1'.repeat(32)}`,
    'to 0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045 only',
  ];
  for (const text of kept) {
    assert.equal(redactAllSecrets(text), text, `false positive: ${text.slice(0, 60)}`);
    assert.deepEqual(secretKinds(text), [], `false kind: ${text.slice(0, 60)}`);
  }
});

test('audit468 grounding: invented email/phone/order/booking fail empty ledger', () => {
  const cases = [
    ['invented-email', 'Email me at john.doe@acme-corp.com for details.'],
    ['invented-phone', 'Call +1 204-555-0147 today.'],
    ['invented-phone', 'Phone: (204) 555-0147'],
    ['invented-order', 'Order #A12345678 confirmed.'],
    ['invented-order', 'Tracking number 1Z999AA10123456784'],
    ['invented-booking', 'Booking ref XKCD42 confirmed.'],
    ['invented-booking', 'Your booking reference is AB12CD.'],
    ['invented-booking', 'confirmation code: 483920'],
  ];
  for (const [kind, text] of cases) {
    const check = checkClaims(text, new EvidenceLedger(), {});
    assert.equal(check.ok, false, text);
    assert.ok(check.issues.some((i) => i.kind === kind), `${text}: ${JSON.stringify(check.issues)}`);
    // One entity issue, not a spray of invented digit tokens.
    assert.ok(!check.issues.some((i) => i.kind === 'unsupported-claim'), `${text}: ${JSON.stringify(check.issues)}`);
  }
  assert.deepEqual(
    entityClaimsIn('mail a@acme.com call 204-555-0147 order #A12345 booking ref B67890').map((e) => e.kind),
    ['email', 'phone', 'order', 'booking']);
});

test('audit468 grounding: evidenced contacts kept, near-miss codes still fail', () => {
  const ledger = new EvidenceLedger();
  ledger.add({
    kind: 'bash', source: 'cat receipt.txt',
    text: 'contact john.doe@acme-corp.com phone 204.555.0147 order A12345678 booking ref XKCD42',
  });
  for (const text of [
    'Email john.doe@acme-corp.com',
    'Call (204) 555-0147 today',
    'Call +1 204-555-0147',
    'Order #A12345678 confirmed',
    'Booking ref XKCD42 confirmed',
  ]) {
    const check = checkClaims(text, ledger, {});
    assert.equal(check.ok, true, `${text}: ${JSON.stringify(check.issues)}`);
  }
  // Restating what the user gave in the prompt is legit.
  assert.equal(checkClaims('Email john.doe@acme-corp.com', new EvidenceLedger(),
    { promptText: 'reach john.doe@acme-corp.com please' }).ok, true);
  // Exact evidence only: a different email/code is still invented.
  for (const text of ['Email jane@acme-corp.com', 'Order #A12345679 confirmed', 'Call 204-555-0148']) {
    assert.equal(checkClaims(text, ledger, {}).ok, false, text);
  }
});

test('audit468 grounding: example/unverified exempt, prose labels not codes', () => {
  const empty = () => new EvidenceLedger();
  for (const text of [
    'Example: john@acme-corp.com, call 204-555-0147, order #A12345678',
    'example email john@example.com or call 204-555-0147',
    'unverified: call 204-555-0147, email a@b-corp.com, order #Z999888',
    'Call 204-555-0147 (unverified)',
    'Order confirmed and booking complete.',
    'Call me maybe.',
  ]) {
    const check = checkClaims(text, empty(), {});
    assert.equal(check.ok, true, `${text}: ${JSON.stringify(check.issues)}`);
  }
  // Example label does not launder a real/received claim.
  const laundered = checkClaims('example only, email john@acme-corp.com received today', empty(), {});
  assert.ok(laundered.issues.some((i) => i.kind === 'invented-email'), JSON.stringify(laundered.issues));
});
