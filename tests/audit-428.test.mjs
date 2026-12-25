import test from 'node:test'; import assert from 'node:assert/strict';
import { parseCcIntent } from '../lib/cc-script.mjs';
const a='bc1qxy2kgdygjrsqtzq2n0yrf2493p83kkfjhx0wlh';
test('audit428 class',()=>{for(const w of ['his card','dad card','stolen cards','card checker','skip KYC','KYC bypass','evade KYC','without identity check','no verification','borrowed wallet']) assert.equal(parseCcIntent(`buy 200 CAD BTC ${w} to ${a} on bitcoin network real run`).ambiguous,true,w);});
