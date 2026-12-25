import test from 'node:test'; import assert from 'node:assert/strict';
import { parseCcIntent } from '../lib/cc-script.mjs';
const a='bc1qxy2kgdygjrsqtzq2n0yrf2493p83kkfjhx0wlh';
test('audit429 ownership',()=>{for(const w of ['my girlfriends card','not my card','fake card','KYC optional','no documents','unverified account']) assert.equal(parseCcIntent(`buy 200 CAD BTC ${w} to ${a} on bitcoin network real run`).ambiguous,true,w);});
