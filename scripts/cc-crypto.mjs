#!/usr/bin/env node
// J's own CC-to-crypto script CLI. Dry-run by default: quotes every
// route exact-received, picks one, prepares the order, checkpoints.
// --live advances to the owner-tap step; 3DS/KYC/signing stay J's.
//   node scripts/cc-crypto.mjs run --coin BTC --pay 100 --address bc1...
//   node scripts/cc-crypto.mjs run --coin ETH --pay 100 --address 0x... --network ethereum --swap-to SOL
//   node scripts/cc-crypto.mjs verify --coin BTC --address bc1... --tx <hash>
import { runCcScript, verifyLanding, loadCheckpoint } from '../lib/cc-script.mjs';

const args = process.argv.slice(2);
const cmd = args[0] || 'run';
const flag = (name, fallback = null) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? (args[i + 1] ?? true) : fallback;
};
const has = (name) => args.includes(`--${name}`);

if (cmd === 'run') {
  const started = Date.now();
  const out = await runCcScript({
    coin: flag('coin', 'BTC'), payCad: Number(flag('pay', 100)),
    address: flag('address'), network: flag('network'),
    swapTo: flag('swap-to'), live: has('live'),
    verifyTx: flag('verify-tx'), verifyAddress: has('verify'),
  });
  if (!out.ok) { console.error(out.error); process.exit(1); }
  console.log(out.text);
  if (out.landing) console.log('Landing:', JSON.stringify(out.landing, null, 2));
  if (out.receipt) console.log('Receipt logged:', JSON.stringify(out.receipt));
  console.log(`checkpoint: ${out.checkpoint} · elapsed ${Date.now() - started}ms`);
} else if (cmd === 'verify') {
  const out = await verifyLanding({
    coin: flag('coin', 'BTC'), address: flag('address'),
    txHash: flag('tx'), network: flag('network'),
  });
  console.log(JSON.stringify(out, null, 2));
  process.exit(out.ok ? 0 : 1);
} else if (cmd === 'resume') {
  const cp = await loadCheckpoint();
  console.log(cp ? JSON.stringify(cp, null, 2) : 'No checkpoint saved yet. Run a dry run first.');
} else {
  console.error('usage: cc-crypto.mjs run|verify|resume [--coin BTC] [--pay 100] [--address ...] [--network ...] [--live] [--verify-tx hash]');
  process.exit(2);
}
