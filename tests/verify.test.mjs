/**
 * Tests for lib/verify.mjs — plan-and-verify: detect the project's own
 * check command, parse its outcome, and hand failures back to the model.
 * Run: node --test tests/verify.test.mjs
 */
import { describe, it, before, after, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, mkdir, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  WRITE_TOOLS,
  wroteFiles,
  pathsFromCall,
  verifyWrittenFile,
  detectVerifyCommand,
  exitCodeOf,
  tailForModel,
  failureMessage,
  syntaxCheckChangedFiles,
  syntaxFailureMessage,
  timeoutDiagnosisMessage,
  observedCheckStatus,
  plannedLocalCheck,
  testRunnerSummaryStatus,
  nodeTestSummaryStatus,
  focusedNodeCheckStatus,
  focusedIsWholeProject,
  isTestFilePath,
} from '../lib/verify.mjs';

describe('wroteFiles', () => {
  it('is true for write tools whose result reports a write', () => {
    for (const name of WRITE_TOOLS) {
      for (const result of ['Wrote src/a.js', 'Edited src/a.js', 'Created src/a.js', 'Patched src/a.js', 'Deleted src/a.js']) {
        assert.equal(wroteFiles(name, result), true, `${name}: ${result}`);
      }
    }
  });

  it('counts a checkpoint restore but not the snapshot itself', () => {
    assert.equal(wroteFiles('checkpoint', 'Created checkpoint ab12 (3 file(s)).'), false);
    assert.equal(wroteFiles('checkpoint', 'Restored 3 file(s) from checkpoint ab12.'), true);
  });

  it('is false for read-only tools and for non-write results', () => {
    assert.equal(wroteFiles('read_file', 'Wrote src/a.js'), false);
    assert.equal(wroteFiles('bash', 'Wrote src/a.js'), false);
    assert.equal(wroteFiles('write_file', 'Failed: permission denied'), false);
    assert.equal(wroteFiles('write_file', ''), false);
    assert.equal(wroteFiles('write_file', null), false);
    // A lowercase "wrote" is not the tool's own success line.
    assert.equal(wroteFiles('write_file', 'wrote it'), false);
  });
});

describe('pathsFromCall', () => {
  it('returns the path for single-file tools', () => {
    assert.deepEqual(pathsFromCall({ name: 'write_file', args: { path: 'src/a.js' } }), ['src/a.js']);
    assert.deepEqual(pathsFromCall({ name: 'read_file', args: { path: 'src/a.js' } }), ['src/a.js']);
  });

  it('pulls every +++ path out of an apply_patch diff', () => {
    const patch = [
      '--- a/one.js',
      '+++ b/one.js',
      '@@ -1 +1 @@',
      '-old',
      '+new',
      '--- a/two.js',
      '+++ b/two.js',
      '@@ -1 +1 @@',
      '-old',
      '+new',
    ].join('\n');
    assert.deepEqual(pathsFromCall({ name: 'apply_patch', args: { patch } }), ['one.js', 'two.js']);
  });


  it('tracks deleted files and deduplicates repeated patch paths', () => {
    const patch = [
      '--- a/obsolete.js','+++ /dev/null','@@ -1 +0,0 @@','-old',
      '--- a/obsolete.js','+++ /dev/null','@@ -1 +0,0 @@','-old',
    ].join('\n');
    assert.deepEqual(pathsFromCall({name:'apply_patch',args:{patch}}),['obsolete.js']);
  });

  it('skips /dev/null (create/delete) and returns [] with no path', () => {
    const patch = '--- /dev/null\n+++ b/brand-new.js\n@@ -0,0 +1 @@\n+new\n';
    assert.deepEqual(pathsFromCall({ name: 'apply_patch', args: { patch } }), ['brand-new.js']);
    assert.deepEqual(pathsFromCall({ name: 'bash', args: { command: 'ls' } }), []);
    assert.deepEqual(pathsFromCall({}), []);
    assert.deepEqual(pathsFromCall(null), []);
  });
});

describe('detectVerifyCommand', () => {
  let root;
  before(async () => {
    root = await mkdtemp(path.join(tmpdir(), 'termux-code-verify-'));
  });
  after(async () => {
    await rm(root, { recursive: true, force: true });
  });

  const subdir = async (name) => {
    const dir = path.join(root, name);
    await mkdir(dir, { recursive: true });
    return dir;
  };

  it('prefers npm test when the script is real', async () => {
    const dir = await subdir('npm-test');
    await writeFile(path.join(dir, 'package.json'), JSON.stringify({ scripts: { test: 'node --test' } }));
    assert.equal(await detectVerifyCommand(dir), 'npm test');
  });

  it('ignores the npm-init placeholder test script', async () => {
    const dir = await subdir('placeholder');
    await writeFile(
      path.join(dir, 'package.json'),
      JSON.stringify({ scripts: { test: 'echo "Error: no test specified" && exit 1', build: 'tsc' } })
    );
    assert.equal(await detectVerifyCommand(dir), 'npm run build');
  });

  it('falls through typecheck, check, lint, build in order', async () => {
    const dir = await subdir('fallthrough');
    await writeFile(path.join(dir, 'package.json'), JSON.stringify({ scripts: { lint: 'eslint .', build: 'vite build' } }));
    assert.equal(await detectVerifyCommand(dir), 'npm run lint');
  });

  it('finds node:test files with no package.json', async () => {
    const dir = await subdir('node-test-src');
    await mkdir(path.join(dir, 'src'), { recursive: true });
    await writeFile(path.join(dir, 'src', 'store.test.mjs'), "import { test } from 'node:test';\n");
    assert.equal(await detectVerifyCommand(dir), 'node --test');
  });

  it('finds make test', async () => {
    const dir = await subdir('make');
    await writeFile(path.join(dir, 'Makefile'), 'test:\n\tgo test ./...\n');
    assert.equal(await detectVerifyCommand(dir), 'make test');
  });

  it('does not mistake a Makefile without a test target', async () => {
    const dir = await subdir('make-no-test');
    await writeFile(path.join(dir, 'Makefile'), 'build:\n\tgo build\n');
    assert.equal(await detectVerifyCommand(dir), null);
  });

  it('finds pytest via pytest.ini, pyproject, or a tests dir', async () => {
    const a = await subdir('pytest-ini');
    await writeFile(path.join(a, 'pytest.ini'), '[pytest]\n');
    assert.equal(await detectVerifyCommand(a), 'python -m pytest -q');

    const b = await subdir('pytest-pyproject');
    await writeFile(path.join(b, 'pyproject.toml'), '[tool.pytest.ini_options]\n');
    assert.equal(await detectVerifyCommand(b), 'python -m pytest -q');

    const c = await subdir('pytest-tests-dir');
    await mkdir(path.join(c, 'tests'));
    await writeFile(path.join(c, 'tests', 'test_thing.py'), 'def test_x(): pass\n');
    assert.equal(await detectVerifyCommand(c), 'python -m pytest -q');
  });

  it('does not claim pytest for a pyproject without pytest', async () => {
    const dir = await subdir('pyproject-no-pytest');
    await writeFile(path.join(dir, 'pyproject.toml'), '[project]\nname = "x"\n');
    assert.equal(await detectVerifyCommand(dir), null);
  });

  it('finds cargo and go projects', async () => {
    const c = await subdir('cargo');
    await writeFile(path.join(c, 'Cargo.toml'), '[package]\n');
    assert.equal(await detectVerifyCommand(c), 'cargo test');

    const g = await subdir('go');
    await writeFile(path.join(g, 'go.mod'), 'module example.com/x\n');
    assert.equal(await detectVerifyCommand(g), 'go test ./...');
  });

  it('returns null for an empty directory', async () => {
    const dir = await subdir('empty');
    assert.equal(await detectVerifyCommand(dir), null);
  });

  it('returns null for a nonexistent directory', async () => {
    assert.equal(await detectVerifyCommand(path.join(root, 'does-not-exist')), null);
  });
});

describe('exitCodeOf', () => {
  it('parses a leading "exit N" line', () => {
    assert.equal(exitCodeOf('exit 3\nsome output'), 3);
    assert.equal(exitCodeOf('exit 0'), 0);
    assert.equal(exitCodeOf('exit 127\ncommand not found'), 127);
  });

  it('maps a timeout to 124', () => {
    assert.equal(exitCodeOf('Command timed out after 60s'), 124);
    assert.equal(exitCodeOf('TIMED OUT'), 124);
  });

  it('defaults to 1 for anything else', () => {
    assert.equal(exitCodeOf('some failure'), 1);
    assert.equal(exitCodeOf(''), 1);
    assert.equal(exitCodeOf(null), 1);
  });
});

describe('tailForModel', () => {
  it('passes short output through untouched', () => {
    assert.equal(tailForModel('ok'), 'ok');
    assert.equal(tailForModel('x'.repeat(6000)), 'x'.repeat(6000));
  });

  it('keeps the tail of a long log and says how much was omitted', () => {
    const out = 'FAILURE HERE' + 'A'.repeat(5000) + 'B'.repeat(5000);
    const tail = tailForModel(out);
    assert.match(tail, /earlier characters omitted/);
    assert.ok(tail.endsWith('B'.repeat(1000)), 'ends with the log tail');
    assert.doesNotMatch(tail, /FAILURE HERE/);
    assert.ok(tail.length < out.length);
  });

  it('honours a custom limit', () => {
    assert.equal(tailForModel('1234567890', 5).endsWith('67890'), true);
  });
});

describe('failureMessage', () => {
  it('names the command, exit code, attempt, and changed files', () => {
    const msg = failureMessage('npm test', 'exit 1\nAssertionError: boom', 2, 3, new Set(['src/a.js', 'src/b.js']));
    assert.match(msg, /\[verify\] `npm test` failed \(exit 1\)/);
    assert.match(msg, /Attempt 2 of 3/);
    assert.match(msg, /src\/a\.js, src\/b\.js/);
    assert.match(msg, /AssertionError: boom/);
    assert.match(msg, /already failing/);
  });

  it('handles an empty changed set and a timeout', () => {
    const msg = failureMessage('make test', 'Command timed out after 60s', 1, 3, new Set());
    assert.match(msg, /exit 124/);
    assert.match(msg, /the project/);
  });
});

testExitStatusContract();
function testExitStatusContract() {
  it('does not accept malformed status prefixes as a successful check', () => {
    assert.equal(exitCodeOf('exit 0garbage'), 1);
    assert.equal(exitCodeOf('exit 0.5'), 1);
    assert.equal(exitCodeOf('exit 0\r\nreal output'), 0);
    assert.equal(exitCodeOf('exit 1\nexit 0'), 1);
  });
}

describe('observedCheckStatus', () => {
  it('uses a safe planned file check when no project check was detected', () => {
    assert.equal(plannedLocalCheck({ checks: ['test -s hello.txt'], steps: [{ check: 'test -s hello.txt' }] }), 'test -s hello.txt');
    assert.equal(plannedLocalCheck({ checkCommand: 'test -s out.txt && wc -l < out.txt' }), 'test -s out.txt && wc -l < out.txt');
    assert.equal(plannedLocalCheck({ checks: ['rm -rf .', 'curl https://example.com', 'npm run deploy'] }), null);
    assert.equal(plannedLocalCheck({ checks: ['test -s hello.txt || echo skipped'] }), null);
  });

  it('recognizes plain shell file checks and rejects masked fallbacks', () => {
    assert.equal(observedCheckStatus('test -s hello.txt', 'exit 0\n'), 'existence_only');
    assert.equal(observedCheckStatus('test -s hello.txt && wc -l < hello.txt', 'exit 0\n1\n'), 'existence_only');
    assert.equal(observedCheckStatus('test -f hello.txt && test -s hello.txt', 'exit 0\n'), 'existence_only');
    assert.equal(observedCheckStatus('test -f hello.txt', 'exit 1\n'), 'failed');
    assert.equal(observedCheckStatus('test -s hello.txt && echo ok || echo missing', 'exit 0\nmissing\n'), null, 'fallback masks a failed test');
    assert.equal(observedCheckStatus('test -s ../secret', 'exit 0\n'), null);
    assert.equal(observedCheckStatus('test -s hello.txt && true', 'exit 0\n'), null);
    assert.equal(observedCheckStatus('test -s hello.txt; rm -rf .', 'exit 0\n'), null);
  });
  it('requires a recognized standalone command and an actual exit status', () => {
    assert.equal(observedCheckStatus('npm test','exit 0\nℹ tests 2\nℹ pass 2\nℹ fail 0\n'),'passed');
    assert.equal(observedCheckStatus('python -m pytest -q','exit 1\nfailed'),'failed');
    assert.equal(observedCheckStatus('go test ./...','exit 0\nok  \tpkg\t0.1s\n'),'passed');
    for (const cmd of ['echo npm test','npm test || true','npm test; touch x','echo exit 0']) {
      assert.equal(observedCheckStatus(cmd,'exit 0'),null);
    }
    for (const output of ['all passed','exit 0garbage','exit 0.5','declined (shell)']) {
      assert.equal(observedCheckStatus('npm test',output),null);
    }
  });

  it('recognizes npx jest and npx vitest run with a simple test path', () => {
    assert.equal(observedCheckStatus('npx jest api.test.js', 'exit 0\nTest Suites: 1 passed, 1 total\nTests: 4 passed, 4 total\n'), 'passed');
    assert.equal(observedCheckStatus('npx jest', 'exit 1'), 'failed');
    assert.equal(observedCheckStatus('npx vitest run', 'exit 0\nTest Files  1 passed (1)\nTests  4 passed (4)\n'), 'passed');
    assert.equal(observedCheckStatus('npx jest api.test.js && true', 'exit 0'), null);
    assert.equal(observedCheckStatus('npx jest --watch', 'exit 0'), null);
  });

  it('reads a jest summary even when the command was wrapped and the exit code masked', () => {
    // Live 2026-12-10: `npm test 2>&1 || true` ran jest 4/4, but the
    // `|| true` forced exit 0 and the compound shape matched nothing, so
    // the passing check was never recorded.
    const out = 'exit 0\nTest Suites: 1 passed, 1 total\nTests: 4 passed, 4 total\n';
    assert.equal(observedCheckStatus('npm test 2>&1 || true', out), 'passed');
    assert.equal(observedCheckStatus('npx jest api.test.js 2>&1 || true', out), 'passed');
    const failed = 'exit 0\nTest Suites: 1 failed, 1 total\nTests: 1 failed, 3 passed, 4 total\n';
    assert.equal(observedCheckStatus('npm test 2>&1 || true', failed), 'failed');
    assert.equal(observedCheckStatus('npm test', 'no exit line here'), null);
  });

  it('recognizes a plain node run of a model-written test script', () => {
    // Live 2026-12-10: the T7 run's `node api.test.js` exited 0 with
    // 4 PASS lines, but no recognizer matched, so the passing check was
    // never recorded and the run ended "Completion was not verified".
    const out = 'exit 0\nServer started on port 9876\nTest 1: GET /health\n  PASS: GET /health returns {ok: true}\nAll tests passed!\n';
    assert.equal(observedCheckStatus('node api.test.js', out), 'passed');
    assert.equal(observedCheckStatus('node ./api.test.js', out), 'passed');
    assert.equal(observedCheckStatus('node tests/api.test.js', out), 'passed');
    assert.equal(observedCheckStatus('node test.js', out), 'passed');
    assert.equal(observedCheckStatus('node api.test.js', 'exit 1\n  FAIL: GET /health\n'), 'failed');
    assert.equal(observedCheckStatus('node api.test.js', 'exit 0\n  FAIL: GET /health\n'), 'failed');
    assert.equal(observedCheckStatus('node api.test.js', 'exit 0\nTests: 4 passed, 0 failed\n'), 'passed', '"0 failed" is not a failure');
    assert.equal(observedCheckStatus('node api.test.js', 'exit 0\nTests: 1 failed, 3 passed\n'), 'failed');
    assert.equal(observedCheckStatus('node api.test.js', 'exit 0\nServer started\n'), null, 'exit 0 with no PASS evidence is not evidence');
    assert.equal(observedCheckStatus('node server.js', out), null, 'a non-test file is not a check');
    assert.equal(observedCheckStatus('node api.test.js && true', out), null);
    assert.equal(observedCheckStatus('node api.test.js', 'no exit line here'), null);
  });

  it('reads a node --test summary even when the command was wrapped', () => {
    // Live 2026-12-10: `node search.test.mjs` printed the spec reporter's
    // "ℹ pass 2 / ℹ fail 0" lines, but no recognizer read that format, so
    // a resumed debug run ended unverified with the evidence in hand.
    // (The plain-node command side is PR #181's plainNodeTestStatus; this
    // test pins only the summary format it does not cover.)
    const spec = 'exit 0\n✔ findFirst finds a match\nℹ tests 2\nℹ suites 0\nℹ pass 2\nℹ fail 0\n';
    assert.equal(observedCheckStatus('node search.test.mjs 2>&1 || true', spec), 'passed');
    const tap = 'exit 0\n# pass 2\n# fail 0\n# tests 2\n';
    assert.equal(observedCheckStatus('node search.test.mjs 2>&1 || true', tap), 'passed');
    const failed = 'exit 0\nℹ tests 2\nℹ pass 1\nℹ fail 1\n';
    assert.equal(observedCheckStatus('node search.test.mjs', failed), 'failed');
    assert.equal(observedCheckStatus('node search.test.mjs', 'ℹ pass 2\n'), null);
    // A single-file `node --test <file>` summary stays on the focused
    // path: it must not promote a one-file repair to a full check.
    assert.equal(observedCheckStatus('node --test math.test.mjs', spec), null);
    assert.equal(observedCheckStatus('node --test math.test.mjs', failed), null);
  });
});

describe('isTestFilePath', () => {
  it('matches test files by name or by tests/ directory', () => {
    for (const p of ['api.test.js', 'api.spec.mjs', 'test.js', './test.js', 'tests/api.test.js', 'test/foo.js', 'src/x.spec.cjs']) {
      assert.equal(isTestFilePath(p), true, p);
    }
    for (const p of ['server.js', 'api.js', 'test.txt', 'contest.js', 'latest.js', '', 'api.test.js.bak']) {
      assert.equal(isTestFilePath(p), false, p);
    }
  });
});

describe('testRunnerSummaryStatus', () => {
  it('reads jest and vitest summaries', () => {
    assert.equal(testRunnerSummaryStatus('Test Suites: 2 passed, 2 total\nTests: 9 passed, 9 total'), 'passed');
    assert.equal(testRunnerSummaryStatus('Test Files  1 passed (1)\nTests  4 passed (4)'), 'passed');
    assert.equal(testRunnerSummaryStatus('Test Suites: 1 failed, 1 total\nTests: 1 failed, 3 passed, 4 total'), 'failed');
    assert.equal(testRunnerSummaryStatus('Test Files  1 failed (1)\nTests  1 failed, 3 passed (4)'), 'failed');
  });

  it('needs both a suite line and a test line, with real counts', () => {
    assert.equal(testRunnerSummaryStatus('Tests: 4 passed, 4 total'), null);
    assert.equal(testRunnerSummaryStatus('Test Suites: 1 passed, 1 total'), null);
    assert.equal(testRunnerSummaryStatus('Test Suites: 0 passed, 0 total\nTests: 0 passed, 0 total'), null);
    assert.equal(testRunnerSummaryStatus('all passed, nothing failed'), null);
    assert.equal(testRunnerSummaryStatus(''), null);
  });
});

describe('nodeTestSummaryStatus', () => {
  it('reads the spec and TAP reporter summaries', () => {
    assert.equal(nodeTestSummaryStatus('ℹ tests 2\nℹ suites 0\nℹ pass 2\nℹ fail 0\n'), 'passed');
    assert.equal(nodeTestSummaryStatus('# pass 2\n# fail 0\n# tests 2\n'), 'passed');
    assert.equal(nodeTestSummaryStatus('ℹ tests 2\nℹ pass 1\nℹ fail 1\n'), 'failed');
    assert.equal(nodeTestSummaryStatus('# pass 1\n# fail 1\n# tests 2\n'), 'failed');
  });

  it('needs real counts; an incomplete summary is not evidence', () => {
    assert.equal(nodeTestSummaryStatus('ℹ pass 2\n'), null);
    assert.equal(nodeTestSummaryStatus('ℹ tests 0\nℹ pass 0\nℹ fail 0\n'), null);
    assert.equal(nodeTestSummaryStatus(''), null);
  });
});

describe('timeoutDiagnosisMessage', () => {
  it('names the command, the elapsed time, and the server hang when one started', () => {
    const msg = timeoutDiagnosisMessage('npm test', 'Command timed out after 60s.\nServer listening on 3000\n', 1, 3);
    assert.match(msg, /`npm test` timed out after 60s/);
    assert.match(msg, /attempt 1 of 3/);
    assert.match(msg, /never closes/);
    assert.match(msg, /server\.close/);
    assert.match(msg, /listening on 3000/);
    // Live 2026-12-11 (t9-r6): the old hint let the model blame the test
    // client and edit the test. The hint must name the socket-`end`
    // deadlock, the request-complete fix, and that it belongs in the server.
    assert.match(msg, /socket `end`/);
    assert.match(msg, /Fix the server, not the test/);
    assert.match(msg, /request is complete/);
    assert.match(msg, /Content-Length/);
    assert.match(msg, /Do not fix this by editing the test/);
  });

  it('gives a generic hang diagnosis when no server started', () => {
    const msg = timeoutDiagnosisMessage('node http.test.js', 'Command timed out after 30s.\n', 1, 3);
    assert.match(msg, /still running with no new output/);
    assert.match(msg, /Do not just rerun the same command/);
  });
});

describe('bounded verification discovery', () => {
  it('ignores symlinked manifests and test directories', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'tc-verify-link-'));
    try {
      const outside = path.join(root, 'outside');
      const workspace = path.join(root, 'workspace');
      await mkdir(outside);
      await mkdir(workspace);
      await writeFile(path.join(outside, 'package.json'), '{"scripts":{"test":"node --test"}}');
      await writeFile(path.join(outside, 'test_private.py'), '');
      await symlink(path.join(outside, 'package.json'), path.join(workspace, 'package.json'));
      await symlink(outside, path.join(workspace, 'tests'));
      assert.equal(await detectVerifyCommand(workspace), null);
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it('ignores oversized and non-file manifests, then discovers a real fallback', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'tc-verify-large-'));
    try {
      await writeFile(path.join(root, 'package.json'), '{"scripts":{"test":"node --test"}}' + ' '.repeat(262145));
      await mkdir(path.join(root, 'Cargo.toml'));
      assert.equal(await detectVerifyCommand(root), null);
      await writeFile(path.join(root, 'go.mod'), 'module example.com/x');
      assert.equal(await detectVerifyCommand(root), 'go test ./...');
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it('does not mistake directories or symlinks for Python test files', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'tc-verify-entry-'));
    try {
      await mkdir(path.join(root, 'tests'));
      await mkdir(path.join(root, 'tests', 'test_directory.py'));
      await symlink('test_directory.py', path.join(root, 'tests', 'test_link.py'));
      assert.equal(await detectVerifyCommand(root), null);
      await writeFile(path.join(root, 'tests', 'test_real.py'), 'def test_ok(): pass');
      assert.equal(await detectVerifyCommand(root), 'python -m pytest -q');
    } finally { await rm(root, { recursive: true, force: true }); }
  });
});

test('focused Node checks require a local test path and evidence that tests ran', () => {
  const pass = 'exit 0\nTAP version 13\n# tests 1\n# pass 1\n# fail 0\n';
  assert.equal(focusedNodeCheckStatus('node --test tests/math.test.mjs', pass), 'passed');
  assert.equal(focusedNodeCheckStatus('node --test tests/math.test.mjs', 'exit 0\nℹ tests 1\nℹ pass 1\nℹ fail 0\n'), 'passed');
  assert.equal(focusedNodeCheckStatus('node --test tests/math.test.mjs', 'exit 0\nℹ tests 1\n'), null);
  assert.equal(focusedNodeCheckStatus('node --test ./math.spec.js', pass.replace('exit 0', 'exit 1')), 'failed');
  for (const cmd of ['node --test ../math.test.mjs','node --test /math.test.mjs',
    'node --test --require hook.cjs','node --test math.test.mjs && true','node --test math.mjs']) {
    assert.equal(focusedNodeCheckStatus(cmd, pass), null);
  }
  assert.equal(focusedNodeCheckStatus('node --test math.test.mjs', 'exit 1\nCould not find math.test.mjs'), null);
  assert.equal(focusedNodeCheckStatus('node --test math.test.mjs', pass.replace('# tests 1', '# tests 0')), null);
});

test('real focused Node tests distinguish skipped-only, passing, and failing runs', async () => {
  const { spawnSync } = await import('node:child_process');
  const root = await mkdtemp(path.join(tmpdir(), 'tc-focused-reporter-'));
  try {
    const name = 'example.test.mjs';
    const prefix = "import { test } from 'node:test';\n";
    for (const reporter of ['tap', 'spec']) {
      for (const [source, expectedExit, expectedStatus] of [
        ["test.skip('not run', () => { throw new Error('skipped'); });", 0, null],
        ["test.todo('not implemented');", 0, null],
        ["test('runs', () => {}); test.skip('optional');", 0, 'passed'],
        ["test('fails', () => { throw new Error('fixture failure'); });", 1, 'failed'],
      ]) {
        await writeFile(path.join(root, name), prefix + source);
        const run = spawnSync(process.execPath, ['--test', '--test-reporter', reporter, name], {
          cwd: root, encoding: 'utf8', env: {}, timeout: 10000,
        });
        assert.ifError(run.error);
        assert.equal(run.status, expectedExit, run.stdout);
        assert.equal(focusedNodeCheckStatus(`node --test ${name}`, `exit ${run.status}\n${run.stdout}`),
          expectedStatus, `${reporter}: ${run.stdout}`);
      }
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('focused check is whole-project only when it is the sole test file', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'tc-focused-whole-'));
  try {
    await mkdir(path.join(root, 'src'));
    await writeFile(path.join(root, 'src/store.mjs'), 'export const x = 1;');
    await writeFile(path.join(root, 'src/store.test.mjs'), 'import { test } from "node:test"; test("x", () => {});');
    assert.equal(await focusedIsWholeProject(root, 'node --test src/store.test.mjs'), true);
    assert.equal(await focusedIsWholeProject(root, 'node --test ./src/store.test.mjs'), true);
    await writeFile(path.join(root, 'src/other.test.mjs'), 'import { test } from "node:test"; test("y", () => {});');
    assert.equal(await focusedIsWholeProject(root, 'node --test src/store.test.mjs'), false);
    assert.equal(await focusedIsWholeProject(root, 'node --test'), false);
    assert.equal(await focusedIsWholeProject(root, 'npm test'), false);
    assert.equal(await focusedIsWholeProject(null, 'node --test src/store.test.mjs'), false);
  } finally { await rm(root, { recursive: true, force: true }); }
});

describe('verifyWrittenFile — read a write back off disk', () => {
  it('confirms a file that landed, with its character count', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'tc-verify-'));
    try {
      const file = path.join(dir, 'research.md');
      await writeFile(file, '# Notes\nhello\n');
      const out = await verifyWrittenFile(file);
      assert.deepEqual(out, { ok: true, chars: 14, error: null });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('fails a file shorter than the expected minimum (truncated save)', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'tc-verify-'));
    try {
      const file = path.join(dir, 'half.md');
      await writeFile(file, '# T');
      const out = await verifyWrittenFile(file, { expectMinChars: 100 });
      assert.equal(out.ok, false);
      assert.equal(out.chars, 3);
      assert.match(out.error, /only 3 characters, expected at least 100/);
      assert.match(out.error, /truncated/);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('passes when the content exactly meets the minimum', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'tc-verify-'));
    try {
      const file = path.join(dir, 'exact.md');
      await writeFile(file, 'abc');
      assert.equal((await verifyWrittenFile(file, { expectMinChars: 3 })).ok, true);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('fails a file that was never written, with zero chars', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'tc-verify-'));
    try {
      const out = await verifyWrittenFile(path.join(dir, 'missing.md'));
      assert.equal(out.ok, false);
      assert.equal(out.chars, 0);
      assert.match(out.error, /could not read .* back/);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('treats an empty file as unwritten by default', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'tc-verify-'));
    try {
      const file = path.join(dir, 'empty.md');
      await writeFile(file, '');
      const out = await verifyWrittenFile(file);
      assert.equal(out.ok, false);
      assert.equal(out.chars, 0);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe('syntaxCheckChangedFiles', () => {
  it('passes valid JS and JSON, and names the check command', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'tc-syntax-'));
    try {
      await writeFile(path.join(dir, 'app.js'), 'module.exports = { ok: true };\n');
      await writeFile(path.join(dir, 'data.json'), '{"a": 1}\n');
      const out = await syntaxCheckChangedFiles(dir, ['app.js', 'data.json']);
      assert.deepEqual(out.failures, []);
      assert.equal(out.checked.length, 2);
      assert.ok(out.checked.some((c) => c.command === 'node --check app.js'));
      assert.ok(out.checked.some((c) => c.command === 'json parse data.json'));
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('fails a JS syntax error with the node error, and keeps going', async () => {
    // Deliberately ESM syntax in a .js file: Node 20/22's `node --check`
    // exits 0 on it even with the syntax error, so this also pins the
    // .mjs second pass in nodeCheckSyntax.
    const dir = await mkdtemp(path.join(tmpdir(), 'tc-syntax-'));
    try {
      await writeFile(path.join(dir, 'bad.js'), 'export const x = ;\n');
      await writeFile(path.join(dir, 'good.js'), 'console.log(1);\n');
      const out = await syntaxCheckChangedFiles(dir, ['bad.js', 'good.js']);
      assert.equal(out.failures.length, 1);
      assert.equal(out.failures[0].file, 'bad.js');
      assert.match(out.failures[0].error, /SyntaxError|Unexpected/);
      assert.equal(out.checked.length, 1);
      assert.equal(out.checked[0].file, 'good.js');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('fails a malformed JSON file', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'tc-syntax-'));
    try {
      await writeFile(path.join(dir, 'bad.json'), '{not json');
      const out = await syntaxCheckChangedFiles(dir, ['bad.json']);
      assert.equal(out.failures.length, 1);
      assert.equal(out.failures[0].file, 'bad.json');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('skips non-checkable, missing, and outside-root files instead of failing them', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'tc-syntax-'));
    try {
      await writeFile(path.join(dir, 'notes.md'), '# hi\n');
      const out = await syntaxCheckChangedFiles(dir, ['notes.md', 'missing.js', '../escape.js', '(project files)']);
      assert.deepEqual(out, { checked: [], failures: [] });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('preserves input order across independent checks and only parses source', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'tc-syntax-order-'));
    try {
      await Promise.all([
        writeFile(path.join(dir, 'app.mjs'), 'throw new Error("must not execute");'),
        writeFile(path.join(dir, 'data.json'), '{}'),
        writeFile(path.join(dir, 'bad.mjs'), 'const x = ;'),
        writeFile(path.join(dir, 'bad.json'), '{'),
      ]);
      const out = await syntaxCheckChangedFiles(dir, ['app.mjs', 'bad.mjs', 'data.json', 'bad.json']);
      assert.deepEqual(out.checked.map(({ file }) => file), ['app.mjs', 'data.json']);
      assert.deepEqual(out.failures.map(({ file }) => file), ['bad.mjs', 'bad.json']);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('respects maxFiles', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'tc-syntax-'));
    try {
      await writeFile(path.join(dir, 'a.js'), '1;\n');
      await writeFile(path.join(dir, 'b.js'), '2;\n');
      const out = await syntaxCheckChangedFiles(dir, ['a.js', 'b.js'], { maxFiles: 1 });
      assert.equal(out.checked.length, 1);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('parses ESM in a type-module package', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'tc-syntax-'));
    try {
      await writeFile(path.join(dir, 'package.json'), JSON.stringify({ type: 'module' }));
      await writeFile(path.join(dir, 'mod.js'), 'export const x = 1;\n');
      const out = await syntaxCheckChangedFiles(dir, ['mod.js']);
      assert.deepEqual(out.failures, []);
      assert.equal(out.checked.length, 1);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe('syntaxFailureMessage', () => {
  it('names the file, the error, and the attempt', () => {
    const msg = syntaxFailureMessage([{ file: 'bad.js', command: 'node --check bad.js', error: 'SyntaxError: Unexpected token' }], 1, 3);
    assert.match(msg, /\[verify\] Syntax check failed/);
    assert.match(msg, /Attempt 1 of 3/);
    assert.match(msg, /bad\.js: SyntaxError/);
    assert.match(msg, /Fix the syntax error/);
  });
});

test('real shell output from printf is not a passing test; actual Node tests are', async () => {
  const { spawnSync } = await import('node:child_process');
  const root = await mkdtemp(path.join(tmpdir(), 'tc-runner-evidence-'));
  try {
    const record = (cmd) => {
      const env = { ...process.env };
      delete env.NODE_TEST_CONTEXT;
      const run = spawnSync('/bin/sh', ['-c', cmd], { cwd: root, env, encoding: 'utf8', timeout: 5_000 });
      assert.equal(typeof run.status, 'number', run.error?.message);
      return 'exit ' + run.status + '\n' + run.stdout + run.stderr;
    };
    const quoted = String.raw`printf 'Test Suites: 1 passed, 1 total\nTests: 4 passed, 4 total\n'`;
    const counterfeit = record(quoted);
    assert.match(counterfeit, /exit 0\nTest Suites: 1 passed/);
    assert.equal(observedCheckStatus(quoted, counterfeit), null);
    assert.equal(observedCheckStatus('node server.js', counterfeit), null);
    assert.equal(observedCheckStatus('npm test && true', counterfeit), null);
    assert.equal(observedCheckStatus('npm test', counterfeit.replace('exit 0', 'exit 1')), 'failed');

    const fakeNode = record(String.raw`printf '# pass 2\n# fail 0\n# tests 2\n'`);
    assert.equal(observedCheckStatus('printf "unrelated"', fakeNode), null);
    assert.equal(observedCheckStatus('node --test', record('node --test')), null);
    const fixture = path.join(root, 'check.test.mjs');
    const checkSource = (actual) => `import { test } from "node:test";
import assert from "node:assert/strict";
test("calculates the checksum fixture", () => assert.equal(${actual}, 4));\n`;
    await writeFile(fixture, checkSource('2 + 1'));
    assert.equal(observedCheckStatus('node --test', record('node --test')), 'failed');
    await writeFile(fixture, checkSource('2 + 2'));
    assert.equal(observedCheckStatus('node --test', record('node --test')), 'passed');
  } finally { await rm(root, { recursive: true, force: true }); }
});
