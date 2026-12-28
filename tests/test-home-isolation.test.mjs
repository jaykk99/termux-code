/**
 * Guard test: the suite runner must give tests a temp HOME so no test can
 * write into the user's real ~/.termux-code state.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { defaultUsageFile } from '../lib/usage-ledger.mjs';
import { noSignupStateFile } from '../lib/no-signup-routes.mjs';
import { grexReachabilityFile } from '../lib/grex-reachability.mjs';
import { resolveHomeDir } from '../lib/platform-paths.mjs';

test('test runner isolates HOME and termux-code state in a temp directory', () => {
  assert.equal(process.env.TERMUX_CODE_TEST_HOME, '1', 'run the suite through npm test / scripts/run-tests.mjs');
  const home = path.resolve(process.env.HOME || '');
  const real = path.resolve(process.env.TERMUX_CODE_REAL_HOME || '');
  assert.ok(real, 'runner must record the real HOME for this guard');
  assert.notEqual(home, real, 'test HOME must not be the real HOME');
  assert.ok(home.startsWith(path.resolve(os.tmpdir()) + path.sep), `test HOME must be under temp: ${home}`);
  assert.equal(resolveHomeDir({ env: process.env }), home);
  assert.equal(os.homedir(), home);
  for (const file of [defaultUsageFile(), noSignupStateFile(), grexReachabilityFile()]) {
    assert.ok(path.resolve(file).startsWith(home + path.sep), `${file} must stay under the temp HOME`);
    assert.ok(!path.resolve(file).startsWith(real + path.sep), `${file} must not point at the real HOME`);
  }
});
