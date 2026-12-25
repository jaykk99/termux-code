import test from 'node:test'; import assert from 'node:assert/strict';
import { parseCcIntent } from '../lib/cc-script.mjs';
const a='bc1qxy2kgdygjrsqtzq2n0yrf2493p83kkfjhx0wlh';
test('audit431 for my wallet',()=>{assert.equal(parseCcIntent(`buy 200 CAD BTC with my own card for my wallet to ${a} on bitcoin network real run`).ambiguous,false);});
