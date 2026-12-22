/**
 * Every failure the app can show the owner has one plain line here.
 * These tests pin the wording shape: what failed, which path/command, the
 * likely cause, and a concrete "Next:" step. No stack, no newline, no bare
 * code with no explanation.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { ERROR_MAP, explainError, explainCommand, explainSpawn, installHint, missingCommandRecovery, suggestToolFix } from '../lib/errors.mjs';

describe('explainError — one plain line for every mapped code', () => {
  for (const code of Object.keys(ERROR_MAP)) {
    it(`${code} is explainable and actionable`, () => {
      const line = explainError({ code, message: 'raw node text' }, { path: 'work/file.txt', command: 'node x.mjs' });
      assert.ok(line.length > 20, line);
      assert.ok(!line.includes('\n'), `must be one line: ${line}`);
      assert.match(line, /Next:/, line);
      assert.doesNotMatch(line, /\n\s+at /, 'no stack frames');
      // UNKNOWN and ERR_INVALID_ARG_TYPE quote the error text because that IS
      // the only useful information; every mapped errno is explained instead.
      if (!['UNKNOWN', 'ERR_INVALID_ARG_TYPE', 'JSON_PARSE', 'ERR_MODULE_NOT_FOUND', 'MODULE_NOT_FOUND'].includes(code)) {
        assert.doesNotMatch(line, /raw node text/, 'the Node internals message is not passed through');
      }
    });
  }

  it('access denied names the path and the exact chmod', () => {
    const line = explainError({ code: 'EACCES' }, { path: '/data/data/com.termux/files/home/app' });
    assert.match(line, /Permission denied \(EACCES\): \/data\/data\/com\.termux\/files\/home\/app/);
    assert.match(line, /Next: .*ls -ld/);
    assert.match(line, /chmod u\+rw/);
  });

  it('access denied on a command suggests the exec bit, not a chmod on a folder', () => {
    const line = explainError({ code: 'EACCES' }, { command: './build.sh' });
    assert.match(line, /chmod \+x/);
    assert.match(line, /sh \.\/build\.sh/);
  });

  it('a missing command names the pkg install line', () => {
    const line = explainError({ code: 'ENOENT' }, { command: 'ffmpeg -i in.mp4 out.mp4' });
    assert.match(line, /Command not found \(ENOENT\)/);
    assert.match(line, /pkg install -y ffmpeg/);
    assert.equal(installHint('ffmpeg'), 'pkg install -y ffmpeg');
    assert.equal(installHint('rg'), 'pkg install -y ripgrep');
    assert.equal(installHint('some-random-tool'), null);
  });

  it('a missing file names the path and points at list_dir', () => {
    const line = explainError({ code: 'ENOENT' }, { path: 'src/missing.mjs' });
    assert.match(line, /File not found \(ENOENT\): src\/missing\.mjs/);
    assert.match(line, /list_dir/);
  });

  it('disk full points at df and the two folders that free space', () => {
    const line = explainError({ code: 'ENOSPC' }, { path: 'out/render.mp4' });
    assert.match(line, /Disk full \(ENOSPC\)/);
    assert.match(line, /df -h \$HOME/);
    assert.match(line, /checkpoints/);
  });

  it('Android storage denial points at termux-setup-storage', () => {
    const line = explainError({ code: 'EPERM' }, { path: '/sdcard/Download/x.txt' });
    assert.match(line, /Operation not permitted \(EPERM\)/);
    assert.match(line, /termux-setup-storage/);
  });

  it('network codes stay readable and distinct', () => {
    assert.match(explainError({ code: 'ECONNREFUSED' }, { url: 'http://localhost:3000' }), /Connection refused.*ports/);
    assert.match(explainError({ code: 'ENOTFOUND' }, { url: 'https://nope.invalid' }), /Host not found/);
    assert.match(explainError({ code: 'ETIMEDOUT' }, { target: 'api.example.com' }), /Timed out/);
  });

  it('an unknown error never prints a stack and still suggests a next step', () => {
    const err = new Error('boom while doing a thing');
    const line = explainError(err);
    assert.match(line, /The request failed/);
    assert.doesNotMatch(line, /boom while doing a thing/, 'free-form error text is never echoed');
    assert.match(line, /Next: .*checkpoint/); assert.doesNotMatch(line, /say continue|--debug/i);
    assert.ok(!line.includes(err.stack.split('\n')[1]));
  });

  it('a string code and an AbortError both map cleanly', () => {
    assert.match(explainError('ENOSPC'), /Disk full/);
    const abort = new Error('The operation was aborted');
    abort.name = 'AbortError';
    assert.match(explainError(abort), /Cancelled/);
  });
});

describe('explainCommand — shell failures get the right hint', () => {
  it('exit 0 is not a failure', () => {
    assert.equal(explainCommand({ code: 0, command: 'ls' }), null);
  });

  it('127 is command-not-found with an install line', () => {
    const line = explainCommand({ code: 127, command: 'ffmpeg -version', output: 'sh: ffmpeg: not found' });
    assert.match(line, /Command not found: ffmpeg/);
    assert.match(line, /pkg install -y ffmpeg/);
  });

  it('names the missing executable from the shell, not the first word of a compound command', () => {
    const output = '/data/data/com.termux/files/usr/bin/sh: 1: solana-keygen: not found';
    const line = explainCommand({code:127, command:'true && solana-keygen --version', output});
    assert.match(line, /Command not found: solana-keygen/);
    assert.match(line, /official Solana.*native Termux/);
    assert.doesNotMatch(line, /pkg install/);
  });

  it('offers installation only for approved, known Termux packages', () => {
    const known = 'exit 127\nsh: 1: rg: not found';
    const recovery = missingCommandRecovery(known, {TERMUX_VERSION:'test'});
    assert.match(recovery, /run `pkg install -y ripgrep` yourself/);
    assert.match(recovery, /command -v rg.*again/);
    assert.equal(missingCommandRecovery(known, {}), '');
    assert.equal(missingCommandRecovery('exit 0\nsh: 1: rg: not found', {TERMUX_VERSION:'test'}), '');
    assert.equal(missingCommandRecovery('exit 127\nsh: 1: unknown-app: not found', {TERMUX_VERSION:'test'}), '');
    assert.equal(installHint('constructor'), null);
  });

  it('126 is a missing exec bit', () => {
    const line = explainCommand({ code: 126, command: './run.sh' });
    assert.match(line, /Permission denied: \.\/run\.sh exists but is not executable/);
    assert.match(line, /chmod \+x/);
  });

  it('a timeout says how long and how to allow more', () => {
    const line = explainCommand({ timedOut: true, command: 'npm run build', timeoutMs: 60_000 });
    assert.match(line, /Timed out after 60s: npm run build/);
    assert.match(line, /timeout_s/);
  });

  it('a timeout on a started server diagnoses the hang instead of asking for more time', () => {
    const line = explainCommand({
      timedOut: true, command: 'node http.test.js', timeoutMs: 30_000,
      output: 'Server listening on 3000\n',
    });
    assert.match(line, /Timed out after 30s: node http\.test\.js/);
    assert.match(line, /never closes/);
    assert.match(line, /server\.close/);
    assert.doesNotMatch(line, /timeout_s/);
    // Live 2026-12-11 (t9-r6): the old hint blamed the hang on the server
    // never closing and the model edited the test to close connections
    // instead of fixing the server. The hint must name the socket-`end`
    // deadlock, the request-complete fix, and that the fix belongs in the
    // server, not the test.
    assert.match(line, /socket `end`/);
    assert.match(line, /Fix the server, not the test/);
    assert.match(line, /request is complete/);
    assert.match(line, /Content-Length/);
    assert.match(line, /Do not fix this by editing the test/);
  });

  it('a timeout on a test with no output diagnoses the hang', () => {
    const line = explainCommand({ timedOut: true, command: 'npx jest api.test.js', timeoutMs: 60_000, output: '' });
    assert.match(line, /still running with no new output/);
    assert.match(line, /do not just rerun with a longer timeout/);
  });

  it('SIGKILL is explained as Android killing the job', () => {
    const line = explainCommand({ signal: 'SIGKILL', command: 'node export.mjs' });
    assert.match(line, /Killed: node export\.mjs.*out of memory/);
    assert.match(line, /sysinfo/);
  });

  it('permission denied in output is recognised even with a nonzero exit', () => {
    const line = explainCommand({ code: 1, command: 'cp a b', stderr: 'cp: cannot create b: Permission denied' });
    assert.match(line, /Permission denied: cp a b/);
    assert.match(line, /ls -ld/);
  });

  it('disk full in output is recognised even with a nonzero exit', () => {
    const line = explainCommand({ code: 2, command: 'tar -cf x.tar .', stderr: 'tar: x.tar: Cannot write: No space left on device' });
    assert.match(line, /Disk full: tar -cf x\.tar \./);
    assert.match(line, /df -h \$HOME/);
  });

  it('gives a help hint for explicitly rejected flags instead of rerunning', () => {
    for (const stderr of [
      'unknown flag: --asset',
      "example: unrecognized option '--asset'",
      'error: unexpected argument \'--asset\' found',
      'flag provided but not defined: -asset',
    ]) {
      const line = explainCommand({code:2, command:'example --asset demo', stderr});
      assert.match(line, /Unsupported command option.*asset/);
      assert.match(line, /--help/);
      assert.match(line, /remove or replace/i);
      assert.doesNotMatch(line, /run just that command/);
    }
    assert.doesNotMatch(explainCommand({code:2, command:'npm test', stderr:'2 tests failed'}), /Unsupported command option/);
  });

  it('an ordinary nonzero exit keeps the code, the output, and a next step', () => {
    const line = explainCommand({ code: 1, command: 'npm test', stderr: '2 tests failed' });
    assert.match(line, /Command failed \(exit 1\): npm test/);
    assert.match(line, /2 tests failed/);
    assert.match(line, /Next:/);
  });

  it('a silent failure says so instead of showing an empty line', () => {
    assert.match(explainCommand({ code: 3, command: 'false' }), /printed no reason/);
  });
});

describe('explainSpawn — the shell or folder is gone', () => {
  it('names the missing working folder', () => {
    const line = explainSpawn({ code: 'ENOENT' }, { command: 'ls', cwd: '/tmp/gone' });
    assert.match(line, /workspace and shell folder \/tmp\/gone does not exist/);
    assert.match(line, /Next:/);
  });

  it('falls back to the generic mapping', () => {
    assert.match(explainSpawn({ code: 'EACCES' }, { command: 'ls' }), /Permission denied/);
  });
});

describe('suggestToolFix — one-line "try X instead" for common tool failures', () => {
  it('edit_file on a missing file suggests write_file', () => {
    assert.match(
      suggestToolFix({ name: 'edit_file', args: { path: 'src/a.js' }, result: 'src/a.js does not exist. Use write_file to create it.' }),
      /Try write_file instead/,
    );
  });

  it('a wrong or missing path suggests list_dir and the real path', () => {
    assert.match(
      suggestToolFix({ name: 'read_file', args: { path: 'src/missing.mjs' }, result: 'File not found (ENOENT): src/missing.mjs' }),
      /Try list_dir on the parent folder first/,
    );
    assert.match(
      suggestToolFix({ name: 'grep', args: { pattern: 'x', path: 'src/nope' }, result: 'grep path "src/nope" not found.' }),
      /Try list_dir/,
    );
  });

  it('grep with no results suggests glob or a wider pattern', () => {
    assert.match(
      suggestToolFix({ name: 'grep', args: { pattern: 'zzz' }, result: 'No matches.' }),
      /Try glob for the filename pattern/,
    );
    assert.match(
      suggestToolFix({ name: 'grep', args: { pattern: 'zzz' }, result: 'No matches in the files searched.' }),
      /wider pattern/,
    );
  });

  it('truncated or malformed tool JSON suggests re-emitting the call', () => {
    assert.match(
      suggestToolFix({ name: 'write_file', args: {}, result: 'INVALID_ARGS: write_file: the arguments were not valid JSON (they stop mid-value, so the call was cut off). Nothing ran.' }),
      /Try re-emitting the call in the documented shape/,
    );
  });

  it('edit_file with a wrong old_string suggests re-reading for the exact text', () => {
    assert.match(
      suggestToolFix({ name: 'edit_file', args: { path: 'a.js' }, result: 'old_string was not found. Read the file again and retry.' }),
      /copy the exact text/,
    );
  });

  it('returns empty when nothing matches, and never mistakes a shell miss for a path miss', () => {
    assert.equal(suggestToolFix({ name: 'bash', args: { command: 'make' }, result: 'exit 2' }), '');
    assert.equal(suggestToolFix({}), '');
    assert.equal(suggestToolFix({ name: 'bash', args: { command: 'rg foo' }, result: 'sh: 1: rg: not found' }), '');
  });
});

describe('isToolErrorResult', () => { it('returned error strings fail, contents mentioning errors pass', async () => {
  const { isToolErrorResult } = await import('../lib/errors.mjs');
  assert.equal(isToolErrorResult('read_file: File not found: x.mjs'), true);
  assert.equal(isToolErrorResult('Unknown tool: foo. Nothing ran.'), true);
  assert.equal(isToolErrorResult('web_search failed on every backend'), true);
  assert.equal(isToolErrorResult('src/a.mjs: does not exist. Nothing was written.'), true);
  assert.equal(isToolErrorResult('Error: tool arguments must be a JSON object.'), true);
  assert.equal(isToolErrorResult('const msg = "Error: not found";'), false);
  assert.equal(isToolErrorResult('Wrote 12 lines to src/a.mjs'), false);
  assert.equal(isToolErrorResult('exit 0\nall good'), false);
});
});
