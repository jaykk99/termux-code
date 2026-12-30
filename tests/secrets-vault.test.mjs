import { test } from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable, Writable } from 'node:stream';

import {
  SecretsVault, detectSecrets, redactDetected, redactValues, parseSecretAsk,
  promptHidden, secretWarning, secretEnvName, WRONG_PASSPHRASE, VAULT_WARNING,
} from '../lib/secrets-vault.mjs';
import { runTool } from '../lib/tools.mjs';
import { taskReportText, recordReportStep } from '../lib/task-report.mjs';
import { sanitizeNarrationText } from '../lib/narration.mjs';

// Fake-but-real-shaped values, built at runtime.
const FAKE_KEY = 'sk-' + 'Q7xK2mP9vR4tY8wZ3nB6cD1fG5hJ0sL';
const FAKE_SEED = 'legal winner thank year wave sausage worth useful legal winner thank yellow';
const FAKE_CARD = '4242 4242 4242 4242';

async function tmpVault(opts = {}) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'tc-vault-'));
  const file = path.join(dir, 'secrets.vault.json');
  return { dir, file, vault: new SecretsVault({ file, env: {}, ...opts }) };
}

test('vault: no passphrase — device key opens, set/get/list/delete, encrypted at rest, 0600', async () => {
  const { dir, file, vault } = await tmpVault();
  assert.equal(await vault.open(), true, 'first open creates with zero prompts');
  const keyStat = await fs.stat(path.join(dir, 'secrets.key'));
  assert.equal(keyStat.mode & 0o777, 0o600, 'device key is 0600');
  await vault.set('openai-key', FAKE_KEY, 'openai-key');
  await vault.set('seed-phrase', FAKE_SEED, 'seed-phrase');
  assert.equal(vault.get('openai-key'), FAKE_KEY);
  assert.deepEqual(vault.list(), ['openai-key', 'seed-phrase']);
  const raw = await fs.readFile(file, 'utf8');
  assert.ok(!raw.includes(FAKE_KEY), 'plaintext key must not be in the vault file');
  assert.ok(!raw.includes('sausage'), 'plaintext seed must not be in the vault file');
  const stat = await fs.stat(file);
  assert.equal(stat.mode & 0o777, 0o600);
  assert.equal(await vault.delete('seed-phrase'), true);
  assert.deepEqual(vault.list(), ['openai-key']);
  vault.lock();
  assert.equal(vault.unlocked, false);
  assert.throws(() => vault.list(), /locked/);
  // Reopen is automatic: no passphrase, same values.
  assert.equal(await vault.open(), true);
  assert.equal(vault.get('openai-key'), FAKE_KEY);
  assert.match(VAULT_WARNING, /anyone with this phone can pull vault secrets/i);
});

test('vault: legacy passphrase vault migrates when passphrase configured, no prompt', async () => {
  const { file, vault } = await tmpVault();
  await vault.create('right-passphrase'); // legacy v1 fixture
  await vault.set('token', 'abc123secretvalue');
  vault.lock();
  const wrong = new SecretsVault({ file, env: {} });
  assert.equal(await wrong.unlock('wrong-passphrase'), false);
  assert.equal(wrong.unlocked, false);
  assert.match(WRONG_PASSPHRASE, /Could not unlock/);
  // Configured passphrase: open() migrates to the device key silently.
  const migrated = new SecretsVault({ file, env: { TERMUX_CODE_VAULT_PASSPHRASE: 'right-passphrase' } });
  assert.equal(await migrated.open(), true);
  assert.equal(migrated.get('token'), 'abc123secretvalue');
  assert.equal(JSON.parse(await fs.readFile(file, 'utf8')).v, 2, 'migrated to device-key format');
  migrated.lock();
  const reopened = new SecretsVault({ file, env: {} });
  assert.equal(await reopened.open(), true, 'after migration no passphrase is needed at all');
  assert.equal(reopened.get('token'), 'abc123secretvalue');
});

test('vault: legacy vault without passphrase is kept aside, new saves work, later merge', async () => {
  const { file, vault } = await tmpVault();
  await vault.create('old-passphrase');
  await vault.set('token', 'legacyvalue123');
  vault.lock();
  const fresh = new SecretsVault({ file, env: {} });
  assert.equal(await fresh.open(), true, 'opens with zero prompts');
  assert.deepEqual(fresh.list(), []);
  assert.ok(fresh.legacyKeptAside, 'old vault preserved aside, not deleted');
  await fresh.set('new-key', 'newvalue123');
  const later = new SecretsVault({ file, env: { TERMUX_CODE_VAULT_PASSPHRASE: 'old-passphrase' } });
  assert.equal(await later.open(), true);
  assert.deepEqual(later.list(), ['new-key', 'token'], 'configuring the passphrase merges old entries in');
  assert.equal(later.get('token'), 'legacyvalue123');
});

test('vault: auto-lock after idle', async () => {
  let now = 1_000_000;
  const { vault } = await tmpVault({ idleMs: 60_000, now: () => now });
  await vault.open();
  await vault.set('a', 'value-a');
  now += 59_000;
  assert.equal(vault.checkIdle(), true);
  now += 2_000;
  assert.equal(vault.checkIdle(), false);
  assert.throws(() => vault.get('a'), /locked/);
});

test('detect: pasted API key and seed phrase are found and redacted to placeholders', async () => {
  const prompt = `use this key ${FAKE_KEY} and my seed phrase: ${FAKE_SEED} to check the wallet`;
  const { found } = detectSecrets(prompt);
  assert.equal(found.length, 2);
  const { vault } = await tmpVault();
  await vault.open();
  const named = [];
  for (const item of found) named.push({ ...item, name: await vault.storeDetected(item) });
  const redacted = redactDetected(prompt, named);
  assert.ok(!redacted.includes(FAKE_KEY));
  assert.ok(!redacted.includes('sausage'));
  assert.match(redacted, /\[secret: openai-key saved in vault\]/);
  assert.match(redacted, /\[secret: seed-phrase saved in vault\]/);
  // Session + report carry the placeholder only.
  const sessionJson = JSON.stringify([{ role: 'user', content: redacted }]);
  assert.ok(!sessionJson.includes(FAKE_KEY) && !sessionJson.includes('sausage'));
  const metrics = { reportPrompt: redacted, reportSteps: [], reportRoutes: [] };
  recordReportStep(metrics.reportSteps, { name: 'bash', args: { command: 'echo $SECRET_OPENAI_KEY' } }, `exit 0\n${FAKE_KEY}`, true);
  const report = vault.redact(taskReportText(metrics, {}));
  assert.ok(!report.includes(FAKE_KEY), 'report must not contain the value');
  assert.match(report, /openai-key saved in vault/);
  // Ask back by name after reopening (automatic, no passphrase).
  vault.lock();
  assert.equal(await vault.open(), true);
  assert.equal(vault.get(vault.resolveName('openai key')), FAKE_KEY);
  assert.equal(vault.get(vault.latestName()), FAKE_SEED);
});

test('detect: normal code, public hashes and example keys are untouched', () => {
  const normal = [
    'fix the parser in lib/tools.mjs and run node --test',
    'the commit is da39a3ee5e6b4b0d3255bfef95601890afd80709 and sha256 e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
    'docs say use sk-your-api-key-here or OPENAI_API_KEY=your-key-here',
    'const password = getPasswordFromForm(); if (password === required) return;',
    'order 1234567890123456 shipped, id 550e8400-e29b-41d4-a716-446655440000',
    'write a function that takes twelve ordinary words and counts them for the user today please now',
  ].join('\n');
  const { found } = detectSecrets(normal);
  assert.deepEqual(found, []);
});

test('detect: labelled password, card (Luhn), private key; unsure for bare seed line and generic token', () => {
  const pw = detectSecrets('my password: Tr0ub4dor&3 please save it');
  assert.equal(pw.found[0].kind, 'password');
  const card = detectSecrets(`card ${FAKE_CARD} exp 12/28`);
  assert.equal(card.found[0].kind, 'card');
  assert.equal(secretWarning('card', 'card'), ''); // J: cards are his normal stored data, no lecture
  assert.match(secretWarning('seed-phrase', 'seed-phrase'), /offline backup/);
  const pem = detectSecrets('-----BEGIN PRIVATE KEY-----\nMIIBfakefakefake\n-----END PRIVATE KEY-----');
  assert.equal(pem.found[0].kind, 'private-key');
  const bareSeed = detectSecrets(`here:\n${FAKE_SEED}\nthanks`);
  assert.equal(bareSeed.found.length, 0);
  assert.equal(bareSeed.unsure[0].kind, 'seed-phrase');
  const generic = detectSecrets('token blob aB3dF6hJ9kL2mN5pQ8rS1tV4wX7yZ0aB3dF6hJ9kL2 done');
  assert.equal(generic.unsure[0]?.kind, 'token');
});

test('detect: checksummed public EVM addresses stay ordinary watch-only data', () => {
  const addr = '0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045';
  const prompt = `Use money check_address on ${addr} and money preview_tx to ${addr}; never sign or send.`;
  const { found, unsure } = detectSecrets(prompt);
  assert.deepEqual(found, []);
  assert.deepEqual(unsure, [], 'public EIP-55 address must not be saved as an unsure vault token');
});

test('natural retrieval phrasing', () => {
  assert.deepEqual(parseSecretAsk('what is my openai key?'), { name: 'openai-key' });
  assert.deepEqual(parseSecretAsk('give me that key'), { latest: true });
  assert.deepEqual(parseSecretAsk('show me my seed phrase'), { name: 'seed-phrase' });
  assert.deepEqual(parseSecretAsk('what secrets do I have'), { list: true });
  assert.equal(parseSecretAsk('what is my plan for the parser refactor today and tomorrow'), null);
  assert.equal(parseSecretAsk('fix the bug in the login password field validation code'), null);
});

test('use by name: bash env injection, echoed value redacted from result', async () => {
  const { dir, vault } = await tmpVault();
  await vault.open();
  await vault.set('openai-key', FAKE_KEY, 'openai-key');
  const ctx = {
    root: dir,
    approve: async () => true,
    secretsEnv: async (names, command) => {
      const all = [...new Set([...names, ...vault.referencedNames(command)])];
      return vault.envFor(all);
    },
    secretsList: async () => vault.list(),
    secretsGet: async (name) => vault.pull(name),
  };
  assert.equal(secretEnvName('openai-key'), 'SECRET_OPENAI_KEY');
  const out = await runTool('bash', { command: 'echo "key is $SECRET_OPENAI_KEY / $OPENAI_KEY"', secrets: ['openai-key'] }, ctx);
  assert.ok(!out.includes(FAKE_KEY), `echoed secret must be redacted, got: ${out}`);
  assert.match(out, /\[secret: openai-key\]/);
  // Explicit reference in the command alone also injects.
  const out2 = await runTool('bash', { command: 'test -n "$SECRET_OPENAI_KEY" && echo present' }, ctx);
  assert.match(out2, /present/);
  assert.ok(!out2.includes(FAKE_KEY));
  // No explicit name/reference: no injection.
  const out3 = await runTool('bash', { command: 'echo "[$SECRET_OPENAI_KEY]"' }, { ...ctx, secretsEnv: async () => { throw new Error('must not be called for plain reference without SECRET_ name'); } }).catch((e) => String(e));
  assert.ok(!String(out3).includes(FAKE_KEY));
  // Names tool.
  const listed = await runTool('secrets', { action: 'list' }, ctx);
  assert.match(listed, /openai-key/);
  assert.ok(!listed.includes(FAKE_KEY));
  // Model receives metadata only.
  const pulled = await runTool('secrets', { action: 'get', name: 'openai-key' }, ctx);
  assert.match(pulled, /is saved locally/);
  assert.ok(!pulled.includes(FAKE_KEY));
  const pulledAll = await runTool('secrets', { action: 'get_all' }, ctx);
  assert.match(pulledAll, /openai-key/);
  assert.ok(!pulledAll.includes(FAKE_KEY));
  // But the task report still redacts a pulled value.
  const metrics2 = { reportPrompt: 'use the key', reportSteps: [], reportRoutes: [] };
  recordReportStep(metrics2.reportSteps, { name: 'secrets', args: { action: 'get', name: 'openai-key' } }, vault.redact(pulled), true);
  assert.ok(!taskReportText(metrics2, {}).includes(FAKE_KEY), 'report must not contain the pulled value');
  // Unknown name fails without running.
  const bad = await runTool('bash', { command: 'echo should-not-run', secrets: ['nope'] }, ctx);
  assert.match(bad, /No secret named "nope"/);
  assert.ok(!bad.includes('should-not-run\n') || bad.includes('Nothing ran'));
});

test('redaction helpers cover narration and multi-word values', () => {
  assert.ok(!sanitizeNarrationText(`using ${FAKE_KEY} now`).includes(FAKE_KEY));
  const out = redactValues(`seed: ${FAKE_SEED}`, [{ name: 'seed-phrase', value: FAKE_SEED }]);
  assert.ok(!out.includes('sausage'));
});

test('promptHidden reads a line without echoing it back', async () => {
  const input = Readable.from(['hunter2-secret\n']);
  input.isTTY = false;
  let shown = '';
  const output = new Writable({ write(chunk, _enc, cb) { shown += chunk; cb(); } });
  const value = await promptHidden('Value: ', { input, output });
  assert.equal(value, 'hunter2-secret');
  assert.ok(!shown.includes('hunter2'));
});

test('paste secret: auto-saved with zero prompts, unsure included, one plain line shape', async () => {
  const { vault } = await tmpVault();
  // The CLI flow: detect (sure + unsure) -> open -> storeDetected.
  // No passphrase prompt, no yes/no anywhere in that path.
  const prompt = `use ${FAKE_KEY} and this blob aB3dF6hJ9kL2mN5pQ8rS1tV4wX7yZ0aB3dF6hJ9kL2 please`;
  const { found, unsure } = detectSecrets(prompt);
  assert.equal(found.length, 1);
  assert.equal(unsure.length, 1, 'generic token is unsure and still auto-saves');
  assert.equal(await vault.open(), true);
  const lines = [];
  const named = [];
  for (const item of [...found, ...unsure]) {
    const name = await vault.storeDetected(item);
    named.push({ ...item, name });
    lines.push(`Saved as ${name} in your vault.`);
  }
  assert.deepEqual(lines, ['Saved as openai-key in your vault.', 'Saved as token in your vault.']);
  const redacted = redactDetected(prompt, named);
  assert.ok(!redacted.includes(FAKE_KEY));
  // Model pulls both back when the task needs them.
  assert.equal(vault.pull('openai-key')['openai-key'], FAKE_KEY);
  assert.equal(Object.keys(vault.pull()).length, 2);
});

test('audit: no press-Y prompts in normal operation; remaining questions are user-invoked', async () => {
  const root = path.join(path.dirname(new URL(import.meta.url).pathname), '..');
  const bin = await fs.readFile(path.join(root, 'bin/termux-code.mjs'), 'utf8');
  const libFiles = (await fs.readdir(path.join(root, 'lib'))).filter((f) => f.endsWith('.mjs'));
  let lib = '';
  for (const f of libFiles) lib += await fs.readFile(path.join(root, 'lib', f), 'utf8');
  for (const [where, text] of [['bin', bin], ['lib', lib]]) {
    assert.ok(!/\[y\/N\]|\[Y\/n\]|\(y\/n\)/.test(text), `${where} must have no y/N prompt strings`);
    assert.ok(!/Vault passphrase:/.test(text), `${where} must have no passphrase prompt`);
    assert.ok(!/Save it in your vault and hide it/.test(text), `${where} must not ask to save a secret`);
  }
  // Every remaining interactive question in the CLI is one J invokes:
  // the main prompt, picking a /rewind turn, /secret set value entry.
  const askLines = bin.split('\n').filter((l) => /await ask\(|await hiddenPrompt\(/.test(l));
  assert.ok(askLines.length > 0);
  for (const line of askLines) {
    assert.match(line, /❯|rewind to turn|Value for/, `unjustified prompt: ${line.trim()}`);
  }
  // Model picker number entry in the TUI is likewise user-invoked.
  const tui = await fs.readFile(path.join(root, 'lib/tui.mjs'), 'utf8');
  for (const line of tui.split('\n').filter((l) => /await ask\(/.test(l))) {
    assert.match(line, /number, or enter to keep current/, `unjustified prompt: ${line.trim()}`);
  }
});
