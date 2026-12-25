import test from 'node:test'; import assert from 'node:assert/strict';
import { ownerTxFromPrompt } from '../lib/cc-script.mjs';
test('audit424 sol sig',()=>{const sig='5'.repeat(88); assert.equal(ownerTxFromPrompt('verify landed tx '+sig),sig);});
