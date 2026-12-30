import test from 'node:test'; import assert from 'node:assert/strict'; import fs from 'node:fs';
import { parseCcIntent, ccModeFromPrompt } from '../lib/cc-script.mjs';
test('audit408 empty coin ambiguous', () => { const x = parseCcIntent('compare cheapest providers to buy 200 CAD with my card'); assert.equal(x.ambiguous, true); assert.match(x.reasons[0], /no coin/); });
test('audit408 mode precedence', () => { assert.equal(ccModeFromPrompt('buy 200 CAD BTC my card real run, compare first'), 'real'); assert.equal(ccModeFromPrompt('compare 200 CAD BTC card providers for real fees'), 'quote'); });
test('audit408 anchor + blocked step', () => { const s = fs.readFileSync('lib/cc-script.mjs', 'utf8'); assert.match(s, /checkpointState\.updatedAt/); assert.match(s, /plan\.blockers\?\.length && s\.step === 'owner-tap'\) s\.state = 'blocked'/); });
