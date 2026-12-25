import test from 'node:test'; import assert from 'node:assert/strict'; import fs from 'node:fs';
import { parseCcIntent, ccModeFromPrompt } from '../lib/cc-script.mjs';
test('audit407 compare not real', () => { assert.equal(ccModeFromPrompt('compare cheapest providers to buy 200 CAD BTC with my card'), 'quote'); assert.equal(ccModeFromPrompt('quote a real buy: 200 CAD BTC with my card'), 'quote'); });
test('audit407 grammar', () => { assert.equal(parseCcIntent('buy CAD 200 of BTC to bc1qxy2kgdygjrsqtzq2n0yrf2493p83kkfjhx0wlh bitcoin network my own card').payCad, 200); const x = parseCcIntent('200 Canadian dollars BTC network: bitcoin BC1QXY2KGDYGJRSQTZQ2N0YRF2493P83KKFJHX0WLH my own card real run'); assert.equal(x.payCad, 200); assert.equal(x.network, 'bitcoin'); assert.ok(x.address); });
test('audit407 cli ctx wiring', () => { const s = fs.readFileSync('scripts/cc-crypto.mjs', 'utf8'); assert.match(s, /ownerTypedLive.*verifyTx: flag/); });
