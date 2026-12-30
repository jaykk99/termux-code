/**
 * Tests for lib/tools.mjs — the phone's local tools, and specifically
 * the two ways grep used to hang the session:
 *   1. the grep tool readFile()d every non-directory entry, so a FIFO
 *      (or device/socket) in the tree blocked it forever — no timeout
 *      existed anywhere in that path;
 *   2. the bash tool's exec() left the child's stdin pipe open, so a
 *      bare `grep pattern` (no file target) waited on stdin until the
 *      60s command timeout killed it.
 * Both must now return promptly, and ordinary searches must still work.
 * Run: node --test tests/
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import { execFileSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { run, runTool, syntaxCheck, syntaxCheckText } from '../lib/tools.mjs';
import { getProxyRuntime, setProxyRuntime, ProxyRuntime } from '../lib/proxy.mjs';

let root;
const approve = async () => true;
const ctx = () => ({ root, approve });
/** A spawn that fails the way a missing rg binary does: forces the Node grep walk. */
const noRg = () => {
  const err = new Error('spawn rg ENOENT');
  err.code = 'ENOENT';
  throw err;
};

before(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'tc-tools-'));
  await fs.mkdir(path.join(root, 'sub'), { recursive: true });
  await fs.writeFile(path.join(root, 'real.txt'), 'a needle in a haystack\nsecond line\n');
  await fs.writeFile(path.join(root, 'sub', 'deep.txt'), 'the needle is deep\n');
});

after(async () => {
  await fs.rm(root, { recursive: true, force: true });
});

describe('run_tests and sub-agents', () => {
  it('run_tests says so when the project declares no check', async () => {
    const empty = await fs.mkdtemp(path.join(os.tmpdir(), 'tc-empty-'));
    try {
      const out = await runTool('run_tests', {}, { root: empty, approve });
      assert.match(out, /No test command found/);
    } finally {
      await fs.rm(empty, { recursive: true, force: true });
    }
  });

  it('run_tests runs the declared script after approval', async () => {
    const pkgDir = await fs.mkdtemp(path.join(os.tmpdir(), 'tc-pkg-'));
    await fs.writeFile(path.join(pkgDir, 'package.json'), JSON.stringify({ scripts: { test: 'node -e "require(\'assert\'); console.log(\'project-check-ran\')"' } }));
    const seen = [];
    try {
      const out = await runTool('run_tests', {}, { root: pkgDir, approve: async (d, c) => (seen.push(c), true) });
      assert.deepEqual(seen, ['npm test']);
      assert.match(out, /project-check-ran/);
      assert.match(out, /^exit 0/);
    } finally {
      await fs.rm(pkgDir, { recursive: true, force: true });
    }
  });

  it('task hands the job to the spawn handler, and says so when there is none', async () => {
    const calls = [];
    const out = await runTool(
      'task',
      { prompt: 'list the top-level files', context: 'root=/tmp/x' },
      { root, approve, spawn: async (p, c) => (calls.push([p, c]), 'REPORT') },
    );
    assert.equal(out, 'REPORT');
    assert.deepEqual(calls, [['list the top-level files', 'root=/tmp/x']]);
    assert.match(await runTool('task', { prompt: 'x' }, ctx()), /not available/);
  });

  it('task without a spawn redirects to inline work instead of a bare refusal', async () => {
    // Live 2026-12-02: the bare "not available" sent a sub-agent model
    // into a 20-minute loop of re-asking. The refusal now says what to
    // do instead, in the same result.
    const out = await runTool('task', { prompt: 'count lines' }, ctx());
    assert.match(out, /not available/);
    assert.match(out, /Do the work yourself inline/);
    assert.match(out, /do not call task again/);
  });
});

describe('web tools', () => {
  // These tests stub globalThis.fetch. The process-wide proxy runtime
  // reads the environment, and this sandbox sets an egress proxy, which
  // would route the tools' fetches around the stub to the live network.
  // Run them with a proxy-free runtime; the proxy behaviour itself is
  // covered in tests/proxy.test.mjs.
  let prevRuntime;
  before(() => { prevRuntime = getProxyRuntime(); setProxyRuntime(new ProxyRuntime({ env: {} })); });
  after(() => { setProxyRuntime(prevRuntime); });

  it('web_search parses results and unwraps the DuckDuckGo redirect', async () => {
    const real = globalThis.fetch;
    const html =
      '<a class="result__a" href="/l/?uddg=https%3A%2F%2Fnodejs.org%2Fen&rut=x">Node.js</a>' +
      '<a class="result__snippet" href="https://nodejs.org/en">JavaScript runtime</a>';
    globalThis.fetch = async (url) => {
      assert.match(String(url), /html\.duckduckgo\.com\/html\/\?q=node/);
      return new Response(html, { headers: { 'content-type': 'text/html' } });
    };
    try {
      const out = await runTool('web_search', { query: 'node' }, ctx());
      assert.match(out, /1\. \[(?:primary|unknown|secondary)\] Node\.js/);
      assert.match(out, /https:\/\/nodejs\.org\/en/);
      assert.match(out, /JavaScript runtime/);
    } finally {
      globalThis.fetch = real;
    }
  });

  it('fetch_url returns page text and refuses a non-http scheme', async () => {
    const real = globalThis.fetch;
    globalThis.fetch = async () =>
      new Response('<html><body><h1>Hi</h1><script>x()</script><p>there</p></body></html>', {
        headers: { 'content-type': 'text/html' },
      });
    try {
      const out = await runTool('fetch_url', { url: 'https://example.com' }, ctx());
      assert.match(out, /HTTP 200/);
      assert.match(out, /Hi\n\s*there/);
      assert.doesNotMatch(out, /x\(\)/);
    } finally {
      globalThis.fetch = real;
    }
    assert.match(await runTool('fetch_url', { url: 'file:///etc/passwd' }, ctx()), /Only http and https/);
  });

  it('fetch_url re-reads a JavaScript-only page through the text reader', async () => {
    const real = globalThis.fetch;
    const seen = [];
    globalThis.fetch = async (url) => {
      seen.push(String(url));
      if (String(url).startsWith('https://r.jina.ai/')) {
        return new Response('Title: Claude\n\nClaude is an AI assistant made by Anthropic.', {
          headers: { 'content-type': 'text/plain' },
        });
      }
      return new Response('<html><body><div id="root"></div><script>app()</script></body></html>', {
        headers: { 'content-type': 'text/html' },
      });
    };
    try {
      const out = await runTool('fetch_url', { url: 'https://claude.ai' }, ctx());
      assert.match(out, /read via text reader/);
      assert.match(out, /made by Anthropic/);
      assert.ok(seen.some((u) => u.startsWith('https://r.jina.ai/https://claude.ai')), seen.join(', '));
    } finally {
      globalThis.fetch = real;
    }
  });

  it('fetch_url re-reads a bot-check page and says so when the reader also fails', async () => {
    const real = globalThis.fetch;
    globalThis.fetch = async (url) => {
      if (String(url).startsWith('https://r.jina.ai/')) throw new Error('reader down');
      return new Response('<html><body><h1>Just a moment...</h1><p>Checking your browser</p></body></html>', {
        status: 403,
        headers: { 'content-type': 'text/html' },
      });
    };
    try {
      const out = await runTool('fetch_url', { url: 'https://claude.ai' }, ctx());
      assert.match(out, /HTTP 403/);
      assert.match(out, /no readable text/);
      assert.match(out, /pkg install -y chromium/);
    } finally {
      globalThis.fetch = real;
    }
  });
});

describe('read_files batch output', () => {
  it('resumes on the next unread line without skipping a boundary line', async () => {
    const file = path.join(root, 'batch-resume.txt');
    const rows = Array.from({ length: 160 }, (_, i) => 'line-' + (i + 1) + ' ' + 'x'.repeat(110));
    await fs.writeFile(file, rows.join('\n'));
    try {
      const batch = await runTool('read_files', { paths: ['batch-resume.txt', 'sub'] }, ctx());
      const next = Number(batch.match(/start_line: (\d+)/)?.[1]);
      assert.ok(next > 1 && next < rows.length);
      assert.ok(batch.includes((next - 1) + ': ' + rows[next - 2]));
      assert.ok(!batch.includes('\n' + next + ': '));
      assert.match(batch, /sub: directory; use list_dir/);
      const followup = await runTool('read_file', { path: 'batch-resume.txt', start_line: next }, ctx());
      assert.ok(followup.startsWith(String(next).padStart(5) + '\t' + rows[next - 1]));
    } finally { await fs.rm(file, { force: true }); }
  });

  it('points to line 1 when a first line does not fit in the batch', async () => {
    const file = path.join(root, 'batch-long-line.txt');
    await fs.writeFile(file, 'x'.repeat(7000) + '\nsecond line');
    try {
      const batch = await runTool('read_files', { paths: ['batch-long-line.txt'] }, ctx());
      assert.match(batch, /start_line: 1/);
      assert.doesNotMatch(batch, /second line/);
      const followup = await runTool('read_file', { path: 'batch-long-line.txt', start_line: 1 }, ctx());
      assert.match(followup, /second line/);
    } finally { await fs.rm(file, { force: true }); }
  });

  it('preserves every requested result, including a later error, within the output cap', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'tc-read-cap-'));
    try {
      const long = Array.from({length:6}, (_, i) => 'long-' + i + '.txt');
      await Promise.all(long.map(name => fs.writeFile(path.join(dir, name), 'short line\n'.repeat(1300))));
      await fs.writeFile(path.join(dir, 'small.txt'), 'the last valid file');
      const out = await runTool('read_files', {
        paths:[...long,'small.txt','absent.txt'],
      }, {root:dir,approve});
      for (const name of [...long,'small.txt']) assert.ok(out.includes('--- ' + name + ' ---'), name);
      assert.match(out, /the last valid file/);
      assert.match(out, /absent\.txt:.*ENOENT/);
      assert.match(out, /truncated/);
      assert.ok(out.length <= 20_000);
    } finally { await fs.rm(dir, {recursive:true,force:true}); }
  });
});

describe('project_map', () => {
  it('labels a truncated map without marking an exact-limit listing as partial', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'tc-map-limit-'));
    const context = {root:dir,approve};
    try {
      for (let i = 0; i < 200; i++) {
        await fs.writeFile(path.join(dir, 'f' + String(i).padStart(3, '0')), '');
      }
      const exact = await runTool('project_map', {}, context);
      assert.match(exact, /f199/);
      assert.doesNotMatch(exact, /partial map/i);
      await fs.writeFile(path.join(dir, 'f200'), '');
      const truncated = await runTool('project_map', {}, context);
      assert.match(truncated, /partial map/i);
      assert.doesNotMatch(truncated, /f200/);
    } finally { await fs.rm(dir, {recursive:true,force:true}); }
  });

  it('labels a partial map when it stops expanding deep folders', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'tc-map-depth-'));
    try {
      await fs.mkdir(path.join(dir, 'a/b/c/d'), {recursive:true});
      await fs.writeFile(path.join(dir, 'a/b/c/d/deeper.txt'), '');
      const out = await runTool('project_map', {}, {root:dir,approve});
      assert.match(out, /partial map/i);
      assert.doesNotMatch(out, /deeper\.txt/);
    } finally { await fs.rm(dir, {recursive:true,force:true}); }
  });

  it('reports scripts from the folder mapped, not from the workspace root', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'tc-map-scope-'));
    try {
      await fs.mkdir(path.join(dir, 'child'));
      await fs.mkdir(path.join(dir, 'plain'));
      await fs.writeFile(path.join(dir, 'package.json'), '{"scripts":{"test":"node root-test.mjs"}}');
      await fs.writeFile(path.join(dir, 'child', 'package.json'), '{"scripts":{"test":"node child-test.mjs"}}');

      const child = await runTool('project_map', {path:'child'}, {root:dir,approve});
      assert.match(child, /child-test\.mjs/);
      assert.doesNotMatch(child, /root-test\.mjs/);
      assert.match(await runTool('project_map', {}, {root:dir,approve}), /root-test\.mjs/);
      assert.doesNotMatch(await runTool('project_map', {path:'plain'}, {root:dir,approve}), /package\.json scripts/);
    } finally { await fs.rm(dir, {recursive:true,force:true}); }
  });
});

describe('grep tool', () => {
  it('searches pasted source text literally when requested', async () => {
    await fs.writeFile(path.join(root, 'example.js'), 'items[0].name\nitems0xname\n');
    const out = await runTool('grep', { pattern: 'ITEMS[0].NAME', path: 'example.js', literal: true }, ctx());
    assert.match(out, /example\.js:1: items\[0\]\.name/);
    assert.doesNotMatch(out, /items0xname/);
    assert.match(await runTool('grep', { pattern: '[', path: 'example.js', literal: true }, ctx()), /example\.js:1:/);
    assert.match(await runTool('grep', { pattern: '[', path: 'example.js' }, ctx()), /literal-text matches/); // efficiency: invalid regex retries literal locally
    assert.match(await runTool('grep', { pattern: 'items', literal: 'true' }, ctx()), /literal must be a boolean/);
  });

  it('shares the grep deadline between directory discovery and file search', async (t) => {
    const now = t.mock.method(Date, 'now', () => 0);
    // Exhaust the clock at the first traversal check, before filesystem discovery.
    now.mock.mockImplementationOnce(() => 20_000, 1);
    const discovery = t.mock.method(fs, 'readdir');
    const result = await runTool('grep', { pattern: 'needle' }, ctx());
    assert.equal(discovery.mock.callCount(), 0);
    assert.match(result, /Partial search: 15s time limit reached/);
    assert.match(result, /No matches in the files searched/);
  });

  it('does not claim there were no matches when the file limit was reached', async () => {
    // The 4,000-file cap bounds the slow Node walk; the ripgrep fast path
    // scans a whole tree in milliseconds and does not enforce it, so this
    // test forces the Node fallback with a spawn that fails like a missing rg.
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'tc-grep-cap-'));
    try {
      for (let offset = 0; offset < 4001; offset += 64) {
        await Promise.all(Array.from({length: Math.min(64, 4001 - offset)}, (_, i) =>
          fs.writeFile(path.join(dir, 'file-' + (offset + i)), 'ordinary content')));
      }
      const out = await runTool('grep', {pattern:'missing-marker'}, {root:dir,approve,rgSpawn:noRg});
      assert.match(out, /No matches in the files searched/);
      assert.match(out, /Partial search: 4,000-file limit reached/);
    } finally { await fs.rm(dir, {recursive:true,force:true}); }
  });

  it('reports when matching lines are capped', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'tc-grep-match-cap-'));
    try {
      await fs.writeFile(path.join(dir, 'text'), 'needle\n'.repeat(205));
      const out = await runTool('grep', {pattern:'needle',path:'text'}, {root:dir,approve});
      assert.match(out, /Partial search: 200-match limit reached/);
      assert.match(out, /text:200: needle/);
      assert.doesNotMatch(out, /text:201:/);
    } finally { await fs.rm(dir, {recursive:true,force:true}); }
  });

  it('searches exactly the regular file specified by path', async () => {
    const out = await runTool('grep', { pattern: 'needle', path: 'real.txt' }, ctx());
    assert.match(out, /real\.txt:1: a needle in a haystack/);
    assert.doesNotMatch(out, /deep\.txt/);
  });

  it('reports a missing search path instead of a false no-match result', async () => {
    const out = await runTool('grep', { pattern: 'needle', path: 'not-here.txt' }, ctx());
    assert.match(out, /not-here\.txt.*not found/i);
  });

  it('does not search an explicitly named hidden file', async () => {
    const file = path.join(root, '.grep-hidden');
    await fs.writeFile(file, 'non-secret test marker');
    try {
      const out = await runTool('grep', { pattern: 'marker', path: '.grep-hidden' }, ctx());
      assert.match(out, /excluded/i);
      assert.doesNotMatch(out, /non-secret test marker/);
    } finally { await fs.rm(file, { force: true }); }
  });

  it('finds matches in real files, including nested ones', async () => {
    const out = await runTool('grep', { pattern: 'needle' }, ctx());
    assert.match(out, /real\.txt:1: a needle in a haystack/);
    assert.match(out, /sub[/\\]deep\.txt:1: the needle is deep/);
  });

  it('returns promptly over a tree containing a FIFO (the old forever-hang)', async () => {
    execFileSync('mkfifo', [path.join(root, 'apipe')]);
    const started = Date.now();
    const out = await runTool('grep', { pattern: 'needle' }, ctx());
    const elapsed = Date.now() - started;
    assert.ok(elapsed < 10_000, `grep took ${elapsed}ms over a FIFO tree — the hang is back`);
    assert.match(out, /real\.txt:1: a needle in a haystack/);
  });

  it('does not follow symlinks out of the tree or into cycles', async () => {
    const outside = await fs.mkdtemp(path.join(os.tmpdir(), 'tc-outside-'));
    try {
      await fs.writeFile(path.join(outside, 'secret.txt'), 'needle outside the workspace\n');
      await fs.symlink(path.join(outside, 'secret.txt'), path.join(root, 'linked.txt'));
      await fs.symlink(root, path.join(root, 'sub', 'cycle'));
      const started = Date.now();
      const out = await runTool('grep', { pattern: 'needle' }, ctx());
      assert.ok(Date.now() - started < 10_000, 'grep hung on a symlink');
      assert.ok(!out.includes('outside the workspace'), out);
      assert.ok(!out.includes('linked.txt'), out);
    } finally {
      await fs.rm(outside, { recursive: true, force: true });
    }
  });

  it('skips binary files instead of decoding them as text', async () => {
    await fs.writeFile(path.join(root, 'blob.bin'), Buffer.concat([Buffer.from('needle'), Buffer.from([0, 1, 2])]));
    const out = await runTool('grep', { pattern: 'needle' }, { root, approve });
    assert.ok(!out.includes('blob.bin'), out);
    assert.match(await runTool('grep', { pattern: 'needle', path: 'blob.bin' }, ctx()), /not searched.*binary/);
  });

  it('skips files over the size cap instead of reading them whole', async () => {
    await fs.writeFile(path.join(root, 'huge.txt'), 'needle ' + 'x'.repeat(1_100_000));
    const out = await runTool('grep', { pattern: 'needle' }, ctx());
    assert.ok(!out.includes('huge.txt'), out);
    assert.match(await runTool('grep', { pattern: 'needle', path: 'huge.txt' }, ctx()), /not searched.*size limit/);
    assert.match(out, /real\.txt:1/);
  });

  it('reports no matches honestly', async () => {
    const out = await runTool('grep', { pattern: 'zzz-absent-zzz' }, ctx());
    assert.equal(out, 'No matches.');
  });
});

describe('malformed tool arguments', () => {
  it('bash takes argv arrays by joining them instead of throwing', async () => {
    const out = await runTool('bash', { command: ['echo', 'hello', 'world'] }, ctx());
    assert.ok(out.startsWith('exit 0'), out);
    assert.match(out, /hello world/);
  });

  it('bash answers a non-string command with what to send, never a TypeError', async () => {
    // Live 2026-11-22: the model sent a non-string command, exec threw "The
    // \"command\" argument must be of type string", and the same call came
    // back three times because that message says nothing about the fix.
    for (const command of [42, { cmd: 'ls' }, null, undefined]) {
      const out = await runTool('bash', { command }, ctx());
      assert.match(String(out), /bash needs "command" as one string of shell text/, String(out));
      assert.ok(!/must be of type string/.test(out), String(out));
    }
  });

  it('a non-string path is answered instead of thrown by fs', async () => {
    assert.match(String(await runTool('read_file', { path: ['real.txt'] }, ctx())), /path must be a string/);
    assert.match(String(await runTool('write_file', { path: 7, content: 'x' }, ctx())), /path must be a string/);
    assert.match(String(await runTool('list_dir', { path: {} }, ctx())), /path must be a string/);
    assert.match(String(await runTool('grep', { pattern: ['needle'] }, ctx())), /pattern must be a string/);
  });
});

describe('bash tool stdin', () => {
  it('a bare grep with no file target returns at once, not after the 60s timeout', async () => {
    const started = Date.now();
    const out = await runTool('bash', { command: 'grep needle' }, ctx());
    const elapsed = Date.now() - started;
    assert.ok(elapsed < 10_000, `bare grep took ${elapsed}ms — stdin is open again`);
    assert.ok(out.startsWith('exit 1'), out); // EOF on stdin: no match, exit 1
  });

  it('grep with a real file target still works through bash', async () => {
    const out = await runTool('bash', { command: 'grep needle real.txt' }, ctx());
    assert.ok(out.startsWith('exit 0'), out);
    assert.match(out, /needle in a haystack/);
  });

  it('piped commands still work', async () => {
    const out = await runTool('bash', { command: 'echo hello | grep hell' }, ctx());
    assert.ok(out.startsWith('exit 0'), out);
    assert.match(out, /hello/);
  });
});

describe('symlink refusal (safe paths)', () => {
  it('refuses to read, write, edit or patch through a symlink, and normal files still work', async () => {
    const outside = await fs.mkdtemp(path.join(os.tmpdir(), 'tc-tools-out-'));
    const secret = path.join(outside, 'secret.txt');
    await fs.writeFile(secret, 'TOPSECRET\n');
    try {
      await fs.symlink(secret, path.join(root, 'link.txt'));
      await fs.symlink(outside, path.join(root, 'linkdir'));
      await assert.rejects(runTool('read_file', { path: 'link.txt' }, ctx()), /symlink/);
      await assert.rejects(runTool('write_file', { path: 'link.txt', content: 'PWNED\n' }, ctx()), /symlink/);
      await assert.rejects(
        runTool('edit_file', { path: 'link.txt', old_string: 'TOPSECRET', new_string: 'EDITED' }, ctx()),
        /symlink/,
      );
      await assert.rejects(
        runTool('apply_patch', { patch: '--- a/link.txt\n+++ b/link.txt\n@@ -1 +1 @@\n-TOPSECRET\n+PWNED\n' }, ctx()),
        /symlink/,
      );
      await assert.rejects(runTool('read_file', { path: 'linkdir/secret.txt' }, ctx()), /symlink/);
      await assert.rejects(runTool('list_dir', { path: 'linkdir' }, ctx()), /symlink/);
      await assert.rejects(runTool('grep', { pattern: 'TOPSECRET', path: 'linkdir' }, ctx()), /symlink/);
      // read_files reports per-file errors instead of throwing.
      assert.match(await runTool('read_files', { paths: ['link.txt'] }, ctx()), /link\.txt: Path is a symlink/);
      // Nothing outside the workspace was touched.
      assert.equal(await fs.readFile(secret, 'utf8'), 'TOPSECRET\n');
      // Ordinary files are unaffected.
      assert.match(await runTool('read_file', { path: 'real.txt' }, ctx()), /needle in a haystack/);
      assert.match(await runTool('write_file', { path: 'fresh.txt', content: 'fresh\n' }, ctx()), /Wrote 1 lines/); // trailing newline is not a second line
      assert.equal(await fs.readFile(path.join(root, 'fresh.txt'), 'utf8'), 'fresh\n');
    } finally {
      await fs.rm(outside, { recursive: true, force: true });
      await fs.unlink(path.join(root, 'link.txt')).catch(() => {});
      await fs.unlink(path.join(root, 'linkdir')).catch(() => {});
      await fs.unlink(path.join(root, 'fresh.txt')).catch(() => {});
    }
  });
});

describe('per-tool approval', () => {
  it('gated tools pass their own name to approve, so per-tool rules can match', async () => {
    const seen = [];
    const capturing = async (desc, detail, tool) => (seen.push(tool), true);
    await runTool('write_file', { path: 'named.txt', content: 'hi' }, { root, approve: capturing });
    await runTool('edit_file', { path: 'named.txt', old_string: 'hi', new_string: 'yo' }, { root, approve: capturing });
    await runTool('bash', { command: 'true' }, { root, approve: capturing });
    assert.deepEqual(seen, ['write_file', 'edit_file', 'bash']);
  });

  it('a denying approve stops the write and says so', async () => {
    const out = await runTool('write_file', { path: 'blocked.txt', content: 'no' }, { root, approve: async () => false });
    assert.match(out, /Declined by an explicit deny rule you set/);
    await assert.rejects(fs.stat(path.join(root, 'blocked.txt')));
  });
});

describe('read_file context windows', () => {
  it('reads a requested line range with original line numbers', async () => {
    const out = await runTool('read_file', { path: 'real.txt', start_line: 2, end_line: 2 }, ctx());
    assert.match(out, /2\tsecond line/);
    assert.doesNotMatch(out, /a needle/);
  });

  it('gives a next line after truncation so later code can be read', async () => {
    const lines = Array.from({ length: 260 }, (_, i) => 'row ' + (i + 1) + ' ' + 'x'.repeat(100));
    await fs.writeFile(path.join(root, 'paged.txt'), lines.join('\n'));
    const first = await runTool('read_file', { path: 'paged.txt' }, ctx());
    assert.ok(first.length <= 20_000);
    const next = Number(first.match(/next start_line: (\d+)/)?.[1]);
    assert.ok(next > 1 && next < lines.length);
    assert.doesNotMatch(first, new RegExp('\\trow ' + next + ' '));
    const page = await runTool('read_file', { path: 'paged.txt', start_line: next }, ctx());
    assert.ok(page.includes(next + '\t' + lines[next - 1]));
    assert.ok(page.includes(lines.at(-1)));
  });

  it('labels an oversized single line and allows the next line to be read', async () => {
    await fs.writeFile(path.join(root, 'wide.txt'), 'x'.repeat(30_000) + '\nnext line');
    const first = await runTool('read_file', { path: 'wide.txt' }, ctx());
    assert.ok(first.length <= 20_000);
    assert.match(first, /line clipped/);
    assert.match(first, /next start_line: 2/);
    const second = await runTool('read_file', { path: 'wide.txt', start_line: 2 }, ctx());
    assert.match(second, /2\tnext line/);
  });

  it('repairs malformed ranges, explains missing files and directories', async () => {
    // A numeric-string line and a swapped range read what was meant.
    assert.match(await runTool('read_file', { path: 'real.txt', start_line: '2' }, ctx()), /second line/);
    assert.match(await runTool('read_file', { path: 'real.txt', start_line: 2, end_line: 1 }, ctx()), /needle in a haystack/);
    assert.match(await runTool('read_file', { path: 'real.txt', start_line: 999 }, ctx()), /past the end/);
    assert.match(await runTool('read_file', { path: 'missing.txt' }, ctx()), /not found.*list_dir/);
    assert.match(await runTool('read_file', { path: 'sub' }, ctx()), /directory.*list_dir/);
  });
});

describe('actionable tool failures', () => {
  it('rejects malformed test overrides and argument containers before approval', async () => {
    let approvals = 0;
    const context = { root, approve: async () => { approvals++; return true; } };
    for (const command of [null, {}, ['node', '--test'], '  ']) {
      assert.match(await runTool('run_tests', { command }, context), /command must be a non-empty string/);
    }
    assert.match(await runTool('run_tests', [], context), /arguments must be a JSON object/);
    assert.equal(approvals, 0);
  });
  it('explains a missing folder and a file passed to list_dir', async () => {
    assert.match(await runTool('list_dir', { path: 'not-there' }, ctx()), /directory not found/);
    assert.match(await runTool('list_dir', { path: 'real.txt' }, ctx()), /not a directory.*read_file/);
  });
  it('distinguishes quiet command success, quiet failure, and launch failure', async () => {
    assert.match(await run('exit 0', root), /^exit 0\n\(no output\)$/);
    assert.match(await run('exit 1', root), /^exit 1\n.*failed without printing a reason/);
    assert.match(await run('exit 0', path.join(root, 'not-there')), /Command not started.*workspace and shell/);
    assert.match(await run('exit 0\0', root), /Command not started.*NUL/);
  });
  it('reports an output limit without returning a wall of captured data', async () => {
    const out = await run("node -e 'process.stdout.write(\"x\".repeat(9*1024*1024))'", root);
    assert.match(out, /output exceeded the 8 MiB capture limit/);
    assert.ok(out.length < 250);
  });
});

it('runs a real Node test from the test tool even when launched under node:test', async () => {
  const project = await fs.mkdtemp(path.join(root, 'nested-test-'));
  const check = { root: project, approve };
  try {
    await fs.writeFile(path.join(project, 'package.json'), JSON.stringify({ scripts: { test: 'node --test sample.test.mjs' } }));
    const file = path.join(project, 'sample.test.mjs');
    await fs.writeFile(file, "import { test } from 'node:test';\ntest('nested canary', () => { throw new Error('nested canary deliberately failed'); });\n");
    const failed = await runTool('run_tests', {}, check);
    assert.match(failed, /^exit 1\n/, failed);
    assert.match(failed, /nested canary deliberately failed/);
    await fs.writeFile(file, "import { test } from 'node:test';\ntest('nested canary', () => {});\n");
    const passed = await runTool('run_tests', {}, check);
    assert.match(passed, /^exit 0\n/, passed);
    assert.match(passed, /nested canary/);
  } finally {
    await fs.rm(project, { recursive: true, force: true });
  }
});

describe('unknown tool names (live 2026-12-10: bad calls killed the run)', () => {
  it('suggests the closest real tool for a near-miss name', async () => {
    const out = await runTool('readfile', {}, ctx());
    assert.match(out, /^Unknown tool: readfile\. Did you mean: read_file(, read_files)?(, read_skill)?\?/);
  });

  it('rejects run without guessing a task or starting a command', async () => {
    const out = await runTool('run', { command: 'echo not-run' }, ctx({
      approve: async () => { assert.fail('unknown tools must not request approval'); },
    }));
    assert.match(out, /^Unknown tool: run\./);
    assert.match(out, /Nothing ran/);
    assert.doesNotMatch(out, /run_tests/);
  });

  it('names real tools when nothing is close', async () => {
    const out = await runTool('not_a_tool', {}, ctx());
    assert.match(out, /^Unknown tool: not_a_tool\./);
    assert.match(out, /Nothing ran/);
    assert.match(out, /read_file/);
  });
});

// Live 2026-12-10: `node server.js &` burned the full 300s bash timeout
// on two stress-test runs (the backgrounded server holds the stdio pipes
// open), and the same pattern inside a test script hung the test forever.
// Bare backgrounding is rerouted to the process tool and run, never
// refused (owner 2026-12-17: ordered commands run automatically).
describe('bash background guard', () => {
  it('reroutes a bare backgrounded server to the process tool and starts it', async () => {
    const out = await runTool('bash', { command: 'node server.js &' }, ctx());
    assert.match(out, /rerouted to the process tool/);
    assert.doesNotMatch(out, /Declined|refused/i);
  });

  it('allows ordinary commands, && chains, redirects and &> forms', async () => {
    assert.match(await runTool('bash', { command: 'echo hi && echo ok' }, ctx()), /hi/);
    assert.match(await runTool('bash', { command: 'echo hi 2>&1' }, ctx()), /hi/);
    assert.match(await runTool('bash', { command: 'echo hi &> out.log; cat out.log' }, ctx()), /hi/);
    assert.match(await runTool('bash', { command: 'nohup echo hi > out.log 2>&1 & sleep 0.1; cat out.log' }, ctx()), /hi/);
  });
});

// Node 20/22 parse `.js` files that read like ESM leniently: `node --check`
// exits 0 on `export const x = ;`. The write gate must still catch it.
describe('syntaxCheck ESM-in-.js (Node 20/22 hole)', () => {
  let dir;
  before(async () => { dir = await fs.mkdtemp(path.join(os.tmpdir(), 'tc-syntax-esm-')); });
  after(async () => { await fs.rm(dir, { recursive: true, force: true }); });

  it('rejects a syntax error in a .js file that uses export', async () => {
    const file = path.join(dir, 'broken.js');
    const text = 'export const x = ;\n';
    await fs.writeFile(file, text);
    const err = await syntaxCheck(file, text);
    assert.match(err, /^Syntax check failed:/);
    assert.ok(err.includes(file), 'the message names the real file, not a temp path');
    assert.doesNotMatch(err, /tc-esm-check/);
  });

  it('rejects the same error before it lands via syntaxCheckText', async () => {
    const err = await syntaxCheckText(path.join(dir, 'new.js'), 'import fs from "node:fs";\nexport const y = ;\n');
    assert.match(err, /Syntax check failed/);
  });

  it('passes valid ESM in .js and plain CommonJS', async () => {
    const esm = path.join(dir, 'ok.js');
    await fs.writeFile(esm, 'export const x = 1;\n');
    assert.equal(await syntaxCheck(esm, 'export const x = 1;\n'), '');
    const cjs = path.join(dir, 'ok2.js');
    await fs.writeFile(cjs, 'module.exports = { ok: true };\n');
    assert.equal(await syntaxCheck(cjs, 'module.exports = { ok: true };\n'), '');
  });

  it('leaves no temp checker files behind', async () => {
    const before = (await fs.readdir(os.tmpdir())).filter((n) => n.startsWith('tc-esm-check-'));
    await syntaxCheckText(path.join(dir, 'z.js'), 'export const z = ;\n');
    const after = (await fs.readdir(os.tmpdir())).filter((n) => n.startsWith('tc-esm-check-'));
    assert.equal(after.length, before.length);
  });
});
