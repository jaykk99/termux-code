import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { UPDATE_COMMAND, updateResultLine } from '../lib/update-run.mjs';

describe('/update seam', () => {
  it('command has pipefail so a failed download cannot look like success', () => {
    assert.match(UPDATE_COMMAND, /pipefail/);
    // Same shape against a dead URL must exit nonzero.
    assert.throws(() => execFileSync('bash', ['-c',
      'set -o pipefail; curl -fsSL http://127.0.0.1:9/nope.sh | bash'], { stdio: 'pipe' }));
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
