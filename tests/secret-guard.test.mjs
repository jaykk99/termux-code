import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { redactAllSecrets, redactDeep, secretKinds, containsSecrets } from '../lib/secret-guard.mjs';
import { checkpointSnapshot, writeTaskCheckpoint, readTaskCheckpoint } from '../lib/task-checkpoint.mjs';
import { createCheckpoint } from '../lib/rewind.mjs';
import { appendReceipt, listReceipts } from '../lib/cc-script.mjs';
import { receiptRecord } from '../lib/cc-crypto.mjs';
import { createStreamJson } from '../lib/headless.mjs';
import { secretRefusalNote } from '../lib/money.mjs';

// Published BIP-39 test vector and a Luhn-valid test card (not real funds).
const SEED = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';
const CARD = '4242 4242 4242 4242';

test('redaction gate removes card, seed, private key, WIF, xprv, passphrase and bearer material', () => {
  const input = `prompt\nseed phrase: ${SEED}\ncard ${CARD}\nprivate key: 0x${'a'.repeat(64)}\nWIF 5HueCGU8rMjxEXxiPuD5BDku4MkFqeZyd4dZ1jvhTVqvbTLvyTJ\nxprv${'b'.repeat(101)}\npassphrase: hunter2\nAuthorization: Bearer eyJhbGciOiJIUzI1NiJ9.payload.sig\n`;
  const clean = redactAllSecrets(input);
  assert.doesNotMatch(clean, /abandon abandon|4242|a{64}|5HueCG|xprv|hunter2|eyJhbGci/);
  assert.match(clean, /redacted/);
  assert.ok(secretKinds(input).includes('card'));
  assert.ok(secretKinds(input).includes('seed-phrase'));
  assert.ok(secretKinds(input).includes('private-key'));
  assert.equal(containsSecrets(input), true);
  assert.equal(containsSecrets(clean), false);
  assert.deepEqual(redactDeep({ cardNumber: CARD, nested: { note: input }, count: 3 }).nested.note.includes('4242'), false);
  assert.equal(redactDeep({ cardNumber: CARD }).cardNumber, '[redacted]');
});

test('public mixed-case EVM address is preserved by secret redaction', () => {
  const addr = '0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045';
  assert.equal(redactAllSecrets(`to ${addr} only`), `to ${addr} only`);
  assert.equal(containsSecrets(addr), false);
});

test('secret refusal tells the owner to move funds or replace the card without echoing the value', () => {
  const note = secretRefusalNote(`here is my seed phrase: ${SEED}`);
  assert.ok(note);
  assert.doesNotMatch(note, /abandon/);
  assert.match(note, /move funds|fresh wallet/i);
  assert.match(note, /replacement/i);
});

test('checkpoints, rewind, receipts and stream-json never persist raw secrets', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'tc-secret-guard-'));
  const dir = path.join(root, 'cc-state');
  const home = path.join(root, 'home');
  try {
    const prompt = `Pay invoice. Card ${CARD}. Seed phrase: ${SEED}.`;
    const snapshot = checkpointSnapshot({ coding: true }, { prompt, sessionId: 's1' });
    const cpFile = await writeTaskCheckpoint(root, snapshot);
    assert.ok(cpFile);
    const checkpointRaw = await fs.readFile(cpFile, 'utf8');
    assert.doesNotMatch(checkpointRaw, /4242|abandon/);
    assert.match(checkpointRaw, /redacted|\[secret:/);
    const loaded = await readTaskCheckpoint(root, 's1');
    assert.ok(loaded);
    assert.doesNotMatch(loaded.prompt, /4242|abandon/);

    // Oversize prompt fallback file is guarded too.
    const huge = `${'x'.repeat(40000)} ${CARD} ${SEED}`;
    const hugeFile = await writeTaskCheckpoint(root, checkpointSnapshot({ coding: true }, {
      prompt: huge, promptPath: '.termux-code/prompts/staged.txt', sessionId: 's2',
    }));
    if (hugeFile) {
      const rawHuge = await fs.readFile(hugeFile, 'utf8');
      assert.doesNotMatch(rawHuge, /4242|abandon/);
    }

    // Rewind checkpoint conversation and manifest args.
    await fs.mkdir(path.join(root, 'work'), { recursive: true });
    await fs.writeFile(path.join(root, 'work', 'a.txt'), 'hello\n');
    const cp = await createCheckpoint({
      root: path.join(root, 'work'), sessionId: 'sec', tool: 'write_file',
      args: { path: 'a.txt', card: CARD, note: `seed phrase: ${SEED}` },
      conversation: [{ role: 'user', content: prompt }], turn: 1, home,
    });
    assert.equal(cp.ok, true, cp.reason);
    const manifest = JSON.parse(await fs.readFile(path.join(cp.dir || cp.snapshotDir || cp.path || '', 'manifest.json'), 'utf8').catch(() => '{}'));
    if (Object.keys(manifest).length) {
      assert.doesNotMatch(JSON.stringify(manifest), /4242|abandon/);
    }
    const snapRoot = path.join(home, '.termux-code', 'checkpoints', 'sec');
    const { readdir, readFile } = fs;
    for (const snapId of await readdir(path.join(snapRoot, 'snapshots')).catch(() => [])) {
      const sdir = path.join(snapRoot, 'snapshots', snapId);
      const manifestText = await readFile(path.join(sdir, 'manifest.json'), 'utf8').catch(() => '');
      assert.doesNotMatch(manifestText, /4242|abandon/);
      const gz = await readFile(path.join(sdir, 'conversation.gz')).catch(() => null);
      if (gz) {
        const { gunzipSync } = await import('node:zlib');
        assert.doesNotMatch(gunzipSync(gz).toString('utf8'), /4242|abandon/);
      }
    }

    // Receipt log.
    const rec = receiptRecord({ provider: 'Test', coin: 'BTC', payCad: 100, receiveCoin: 0.1, note: `card ${CARD} seed phrase: ${SEED}` });
    assert.equal(rec.evidence, 'unverified');
    await appendReceipt(rec, { dir });
    const receipts = await listReceipts({ dir });
    assert.doesNotMatch(JSON.stringify(receipts), /4242|abandon/);

    // Stream-json event.
    const lines = [];
    const stream = createStreamJson({ write: (line) => lines.push(line), now: () => 1 });
    stream.assistant(`Answer with seed phrase: ${SEED} and card ${CARD}`);
    assert.doesNotMatch(lines.join('\n'), /4242|abandon/);
    assert.match(lines.join('\n'), /redacted|\[secret:/);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});
