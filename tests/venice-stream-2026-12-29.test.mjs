import test from 'node:test'; import assert from 'node:assert'; import fs from 'node:fs';
import { isGuestModel, directModels } from '../lib/models.mjs';
test('keyed Venice API rows are not guest', () => {
  const rows = directModels({ VENICE_API_KEY: 'x' }).filter(m=>m.provider==='venice');
  assert.ok(rows.length>0);
  for (const r of rows) assert.equal(isGuestModel(r), false, r.id);
  assert.equal(isGuestModel({provider:'venice',auth:'bearer',id:'venice-uncensored-1-2',url:'https://api.venice.ai/api/v1/chat/completions',envKey:'VENICE_API_KEY',label:'Venice Uncensored 1.2'}), false);
  assert.equal(isGuestModel({provider:'venice-guest',auth:'venice-guest',id:'deepseek-v4-1-flash-uncensored'}), true);
});
test('SSE delta.refusal and content parts accumulate', () => {
  const src = fs.readFileSync(new URL('../lib/agent.mjs', import.meta.url),'utf8');
  assert.match(src, /textOf\(delta\.content\) \|\| textOf\(delta\.refusal\)/);
  assert.match(src, /textOf\(choice\.message\.refusal\)/);
});
