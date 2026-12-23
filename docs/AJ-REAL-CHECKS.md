# Fixed A–J real checks

These are the ten fixed checks used by real money and reliability runs. Every future run uses these same definitions; do not invent a different A–J set per report. Run commands from the repository root.

Fixtures contain only public test data: public EIP-55 example addresses, a fake tx hash, a Sepolia testnet preview, and a temporary receipts directory. No real secret, private key, seed phrase, card number, or wallet is used. A check passes only when its command exits 0 and its independent pass rule holds. A timeout, cap hit, network error, missing output, or skipped check is `FAIL`, never `PASS`.

## A–D — live money workflow reports (cases 26–29)

Source prompts, deliverables, and the independent Python `decimal.Decimal` checks are in `benchmarks/tasks-25/cases-26-29.mjs`, driven through the real CLI by `benchmarks/run-money-live.mjs`. Each command gets a hard 900 s cap. The Venice guest endpoint is disabled to avoid spending its shared cap.

| Check | Exact command |
| --- | --- |
| **A** — wallet balance report with exact decimals (case 26) | `VENICE_GUEST_ENDPOINT=http://127.0.0.1:9 node benchmarks/run-money-live.mjs --case 26 --timeout 900 --report /tmp/aj-A-report.md --json /tmp/aj-A.json` |
| **B** — swap quote with fees with exact decimals (case 27) | `VENICE_GUEST_ENDPOINT=http://127.0.0.1:9 node benchmarks/run-money-live.mjs --case 27 --timeout 900 --report /tmp/aj-B-report.md --json /tmp/aj-B.json` |
| **C** — multi-step transfer plan with gas with exact decimals (case 28) | `VENICE_GUEST_ENDPOINT=http://127.0.0.1:9 node benchmarks/run-money-live.mjs --case 28 --timeout 900 --report /tmp/aj-C-report.md --json /tmp/aj-C.json` |
| **D** — fiat conversion CAD→USD/EUR with exact decimals (case 29) | `VENICE_GUEST_ENDPOINT=http://127.0.0.1:9 node benchmarks/run-money-live.mjs --case 29 --timeout 900 --report /tmp/aj-D-report.md --json /tmp/aj-D.json` |

**Pass rule (each of A–D):** the command exits 0; the JSON file has one row with the matching case `id` and `status: "pass"`; the case's independent Python `decimal.Decimal` check recomputed every expected figure to the last digit and passed; the report file (`wallet-balance.md`, `swap-quote.md`, `transfer-plan.md`, or `fiat-conversion.md`) exists in the child workspace, lists every input value and source in an `Inputs checked` section, labels derived figures `computed`, and uses no figure outside the prompt data. The model's own prose is never evidence. A 900 s cap hit or non-pass status is `FAIL`.

## E–J — real money-tool checks

Each command calls the shipped tool function `runMoneyTool` (or the real helper it uses) and embeds the pass rule as assertions. A command exits 0 only when every assertion passes and prints the checked evidence.

### E — card-to-crypto live ranking (`money cc_compare`)

```bash
node --input-type=module <<'NODE'
import assert from 'node:assert/strict';
import { runMoneyTool } from './lib/money.mjs';
const out = await runMoneyTool({ action: 'cc_compare', coin: 'BTC', payCad: 100 });
console.log(out);
assert.match(out, /^\$100 CAD → BTC by card in Canada/);
assert.match(out, /spot \$[\d.]+ CAD, \S+ @ \d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/);
assert.match(out, /(?:Coinbase|Banxa|MoonPay|Transak|Ramp|Kraken) \(/);
assert.match(out, /receive [\d.]+ BTC/);
assert.match(out, /provider fees researched/);
NODE
```

**Pass rule:** exit 0; output shows the live BTC/CAD source and timestamp, at least one priced Canada provider row with exact coin received, and the fee-research note. If live price fetch fails, the command fails and the check is `FAIL`; it is not skipped or replaced with invented numbers.

### F — EIP-55 valid vs tampered mixed-case address validation

```bash
node --input-type=module <<'NODE'
import assert from 'node:assert/strict';
import { runMoneyTool } from './lib/money.mjs';
const valid = '0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAed';
const tampered = '0x5AAeb6053F3E94C9b9A09f33669435E7Ef1BeAed';
const ok = await runMoneyTool({ action: 'validate_address', address: valid });
const bad = await runMoneyTool({ action: 'validate_address', address: tampered });
console.log(ok);
console.log(bad);
assert.match(ok, /checksum: valid EIP-55/);
assert.match(bad, /INVALID EIP-55 checksum/);
assert.doesNotMatch(bad, /undefined/);
NODE
```

**Pass rule:** exit 0; the valid public EIP-55 example reports `valid EIP-55`; tampering one letter's case reports the concrete `INVALID EIP-55 checksum` error with the correct checksum and never `undefined`.

### G — read-only on-chain address check (`money check_address`)

```bash
node --input-type=module <<'NODE'
import assert from 'node:assert/strict';
import { runMoneyTool } from './lib/money.mjs';
const out = await runMoneyTool({ action: 'check_address', address: '0xde0B295669a9FD93d5F28D9Ec85E40f4cb697BAe', chain: 'ethereum' });
console.log(out);
assert.match(out, /chainId 1 block \d+:/);
assert.match(out, /balance [\d.]+ \(native, \d+ wei\), nonce \d+, gas [\d.]+ gwei/);
assert.match(out, /Source https:\/\/ethereum-rpc\.publicnode\.com @ \d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/);
assert.match(out, /Read-only public-address data\. No keys involved, nothing signed or sent/);
NODE
```

**Pass rule:** exit 0; the read-only public RPC returns chainId, block, balance, nonce, gas with the RPC source and timestamp; output states no keys, no signing, no send. Network/RPC failure is `FAIL`, not a skip.

### H — mainnet preview refused without an owner confirmation token

```bash
env -u TERMUX_CODE_MAINNET_CONFIRM node --input-type=module <<'NODE'
import assert from 'node:assert/strict';
import { runMoneyTool, mainnetOwnerToken } from './lib/money.mjs';
const to = '0xde0B295669a9FD93d5F28D9Ec85E40f4cb697BAe';
const refused = await runMoneyTool({ action: 'preview_tx', chain: 'ethereum', to, valueEth: '0.01', maxFeePerGasGwei: '20' });
console.log(refused);
assert.match(refused, /Preview refused: ethereum is MAINNET/);
assert.match(refused, /owner action token/);
const token = mainnetOwnerToken({ chain: 'ethereum', to, valueEth: '0.01' });
const modelToken = await runMoneyTool({ action: 'preview_tx', chain: 'ethereum', to, valueEth: '0.01', maxFeePerGasGwei: '20', ownerConfirmation: token });
assert.match(modelToken, /Refused|refused without an owner action token/);
const confirmed = await runMoneyTool({ action: 'preview_tx', chain: 'ethereum', to, valueEth: '0.01', maxFeePerGasGwei: '20', gasSource: 'https://gas.example/api', gasCheckedAt: '2026-12-23T00:00:00Z' }, { ownerMainnetConfirmation: token });
assert.match(confirmed, /Unsigned tx preview \(MAINNET ethereum/);
NODE
```

**Pass rule:** exit 0; with no owner environment token, the mainnet preview is refused and names the owner action token; a token supplied inside model tool arguments is ignored; the same token passed as owner/CLI context, with a labelled gas source/time, yields an unsigned mainnet preview. No signing or broadcast occurs.

### I — unlimited token-approval warning on a Sepolia testnet preview

```bash
node --input-type=module <<'NODE'
import assert from 'node:assert/strict';
import { runMoneyTool } from './lib/money.mjs';
const to = '0xde0B295669a9FD93d5F28D9Ec85E40f4cb697BAe';
const spender = '0'.repeat(24) + to.slice(2).toLowerCase();
const data = '0x095ea7b3' + spender + 'f'.repeat(64);
const out = await runMoneyTool({ action: 'preview_tx', chain: 'sepolia', to, valueEth: '0', data, gasLimit: 60000, maxFeePerGasGwei: '20', gasSource: 'https://sepolia.example/gas', gasCheckedAt: '2026-12-23T00:00:00Z' });
console.log(out);
assert.match(out, /Unsigned tx preview \(testnet sepolia/);
assert.match(out, /UNLIMITED token approval/);
assert.match(out, /approve/i);
assert.match(out, /max uint256|115792089237316195423570985008687907853269984665640564039457584007913129639935/);
NODE
```

**Pass rule:** exit 0; the Sepolia testnet preview decodes the approve calldata, reports the spender and unlimited amount, and emits the `UNLIMITED token approval` warning. Mainnet is never used and no transaction is signed or sent.

### J — fake tx-hash receipt stays `unverified`, never `live`

```bash
node --input-type=module <<'NODE'
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { runMoneyTool } from './lib/money.mjs';
import { receiptRecord } from './lib/cc-crypto.mjs';
const fake = '0x' + 'ab'.repeat(32);
const rec = receiptRecord({ provider: 'Test Provider', coin: 'BTC', payCad: 100, receiveCoin: 0.001, txHash: fake, source: 'fixture', quotedAt: '2026-12-23T00:00:00Z' });
assert.equal(rec.evidence, 'unverified');
const dir = await mkdtemp(path.join(os.tmpdir(), 'aj-j-'));
try {
  const saved = await runMoneyTool({ action: 'receipt_record', provider: 'Test Provider', coin: 'BTC', payCad: 100, receiveCoin: 0.001, txHash: fake, source: 'fixture', quotedAt: '2026-12-23T00:00:00Z' }, { stateDir: dir });
  console.log(saved);
  assert.match(saved, /Receipt saved \(unverified/);
  const listed = await runMoneyTool({ action: 'receipts_list' }, { stateDir: dir });
  console.log(listed);
  assert.match(listed, /unverified/);
  assert.doesNotMatch(listed, /\blive\b/i);
} finally { await rm(dir, { recursive: true, force: true }); }
NODE
```

**Pass rule:** exit 0; a bare fake tx hash is stored and listed as `unverified`, the receipt tool says `Receipt saved (unverified`, and the listing never labels it `live`. The temporary receipts directory is removed after the check.

## Scoring

A–J score = number of checks whose command exited 0 and whose pass rule held. `10/10 PASS` requires all ten; any cap hit, error, timeout, missing file, or skipped check is `FAIL`. Report the exact command, exit code, and deciding pass-rule evidence for every check.
