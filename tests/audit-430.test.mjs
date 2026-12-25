import test from 'node:test'; import assert from 'node:assert/strict';
import { parseCcIntent } from '../lib/cc-script.mjs';
const a='bc1qxy2kgdygjrsqtzq2n0yrf2493p83kkfjhx0wlh';
test('audit430 ownership2',()=>{for(const w of ['card I found','to my friends wallet','no paperwork','without verifying identity','identity-free','off the books']) assert.equal(parseCcIntent(`buy 200 CAD BTC my own card ${w} to ${a} on bitcoin network real run`).ambiguous,true,w);});
