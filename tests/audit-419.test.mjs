import test from 'node:test'; import assert from 'node:assert/strict';
import { checkpointRelates } from '../lib/task-checkpoint.mjs';
test('audit419 empty checkpoint',()=>{assert.equal(checkpointRelates({prompt:''},'fix taxes'),false); assert.equal(checkpointRelates({prompt:''},'continue'),true);});
