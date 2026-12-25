import test from 'node:test'; import assert from 'node:assert/strict';
import { checkpointRelates } from '../lib/task-checkpoint.mjs';
test('audit420 empty user',()=>{assert.equal(checkpointRelates({prompt:'fix taxes'},''),false);});
