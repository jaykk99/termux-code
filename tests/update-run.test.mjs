import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { updateResultLine } from '../lib/update-run.mjs';

describe('/update seam', () => {
  it('no streaming curl pipe in the update seam', async () => {
    const src = await import('node:fs').then((fs) => fs.readFileSync(new URL('../lib/update-run.mjs', import.meta.url), 'utf8'));
    assert.ok(!/curl[^\n]*\|\s*bash/.test(src));
    assert.ok(!src.includes('spawnSync'));
  });
  it('one plain line per outcome', () => {
    assert.match(updateResultLine({ status: 22, before: 'aaaaaaa1', after: null }),
      /^Update failed, kept the current build\./);
    assert.equal(updateResultLine({ status: 0, before: 'aaaaaaa1', after: 'aaaaaaa1' }),
      'Already on the latest build (aaaaaaa).');
    assert.match(updateResultLine({ status: 0, before: 'aaaaaaa1', after: 'bbbbbbb2', switchWillHappen: true }), /Updated to bbbbbbb, switching/);
    assert.equal(updateResultLine({ status: 0, before: 'aaaaaaa1', after: 'bbbbbbb2', switchWillHappen: false }),
      'Updated to bbbbbbb. Restart termux-code to use it.');
    assert.match(updateResultLine({ status: 0, before: null, after: null }), /could not be confirmed/);
  });
});
