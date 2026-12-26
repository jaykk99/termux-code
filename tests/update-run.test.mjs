import { describe, it, test } from 'node:test';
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
      /^Update failed \(exit 22\); installed build could not be confirmed\./);
    assert.equal(updateResultLine({ status: 0, before: 'aaaaaaa1', after: 'aaaaaaa1' }),
      'Already on the latest build (aaaaaaa).');
    assert.match(updateResultLine({ status: 0, before: 'aaaaaaa1', after: 'bbbbbbb2', switchWillHappen: true }), /Updated to bbbbbbb, switching/);
    assert.equal(updateResultLine({ status: 0, before: 'aaaaaaa1', after: 'bbbbbbb2', switchWillHappen: false }),
      'Updated to bbbbbbb. Restart termux-code to use it.');
    assert.match(updateResultLine({ status: 0, before: null, after: null }), /could not be confirmed/);
  });
});

test('update env keeps proxy and Bro vars, drops unrelated secrets', async () => {
  const { sanitizedUpdateEnv, updateResultLine } = await import('../lib/update-run.mjs');
  const env = sanitizedUpdateEnv({ HOME: '/h', HTTPS_PROXY: 'http://p:3128', TERMUX_CODE_BRO_URL: 'http://127.0.0.1:8898', SECRET_KEY: 'nope' });
  assert.equal(env.HTTPS_PROXY, 'http://p:3128');
  assert.equal(env.TERMUX_CODE_BRO_URL, 'http://127.0.0.1:8898');
  assert.equal(env.SECRET_KEY, undefined);
  assert.match(updateResultLine({ status: 0, before: 'aaaaaaa111', after: 'bbbbbbb222', switchWillHappen: true }), /Updated to bbbbbbb, switching/);
});

test('failed update distinguishes unchanged, changed and unreadable build stamps', () => {
  assert.match(updateResultLine({ status: 1, before: 'aaaaaaa1', after: 'aaaaaaa1' }),
    /^Update failed \(exit 1\); build stamp unchanged/);
  assert.match(updateResultLine({ status: 7, before: 'aaaaaaa1', after: 'bbbbbbb2', switchWillHappen: true }),
    /^Update failed \(exit 7\); build stamp changed/);
  assert.match(updateResultLine({ status: null, before: null, after: null }),
    /^Update failed; installed build could not be confirmed/);
});
