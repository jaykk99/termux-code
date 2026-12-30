import test from 'node:test'; import assert from 'node:assert/strict';
import { parseCcIntent } from '../lib/cc-script.mjs';
const a='bc1qxy2kgdygjrsqtzq2n0yrf2493p83kkfjhx0wlh';
test('audit426 kyc synonyms',()=>{for(const w of ['skip identity verification','KYC-free','no ID needed','anonymous purchase']) assert.equal(parseCcIntent(`buy 200 CAD BTC my own card ${w} to ${a} on bitcoin network real run`).ambiguous,true,w);});
