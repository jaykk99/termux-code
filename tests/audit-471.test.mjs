/**
 * Audit 471 (audit-470 rank1-3): pending download/coverage/external.
 * (1) Download delta falsely proved landed (truncated, mtime touch):
 * landed requires expected size/hash (args or bounded HEAD) match;
 * without expected, changed = unknown temp-compare; mtime-only
 * never landed. (2) Bin gate hardcoded a subset + subagent exempt,
 * missing http/github/composio/phone/device/make_dir/run_tests/
 * task/gateway/qualified MCP: gate is isPendingToolName, subagent
 * records into the parent checkpoint via the sink. (3) External
 * lexical missed node/python send/notify scripts, gh, termux-*,
 * sms; bash with no provable local file effect = unknown, local
 * file bash unchanged redo kept. Venice never tested.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile, readFile, mkdir, utimes } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createHash } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import {
  buildPendingTool, assessPendingTool, isPendingToolName, PENDING_TOOL_NAMES,
  isExternalCommand, hasLocalFileEffect,
} from '../lib/pending-effect.mjs';
import { checkpointSnapshot, writeTaskCheckpoint, readTaskCheckpoint } from '../lib/task-checkpoint.mjs';

const run = promisify(execFile);
const tmp = () => mkdtemp(path.join(os.tmpdir(), 'tc-audit471-'));
const sha = (s) => createHash('sha256').update(s).digest('hex');
const headFetch = (headers, status = 200) => async (url, opts) => {
  assert.equal(opts.method, 'HEAD');
  return { ok: status < 400, status, headers: new Map(Object.entries(headers)) };
};
// Map has .get like Headers for our keys.
const head = (obj) => headFetch(obj);

test('download truncated/mtime/no-expected unknown; expected size+hash match landed', async () => {
  const root = await tmp();
  try {
    const payload = 'payload-bytes-1234567890';
    const call = { name: 'download_file', args: { url: 'https://example.com/f.bin?token=abc123secret', path: 'dl/f.bin' } };
    const fetchFn = head({ 'content-length': String(payload.length), digest: `sha-256=${Buffer.from(sha(payload), 'hex').toString('base64')}` });
    const pending = await buildPendingTool(call, { root, fetchFn });
    assert.equal(pending.expectedSize, payload.length);
    assert.equal(pending.expectedHash, sha(payload));
    assert.equal(pending.expectedComplete, true);
    assert.ok(!JSON.stringify(pending).includes('abc123secret'));
    // Not landed yet: unchanged redo.
    assert.equal((await assessPendingTool(pending, { root })).state, 'unchanged');
    // Truncated landing: unknown, never skip.
    await mkdir(path.join(root, 'dl'), { recursive: true });
    await writeFile(path.join(root, 'dl/f.bin'), payload.slice(0, 8));
    const truncated = await assessPendingTool(pending, { root });
    assert.equal(truncated.state, 'unknown');
    assert.equal(truncated.redo, 'never-auto');
    assert.match(truncated.note, new RegExp(`expected size ${payload.length}`));
    assert.match(truncated.note, /temp file and comparing/);
    // Full expected match: landed skip, checkpoint round-trips.
    await writeFile(path.join(root, 'dl/f.bin'), payload);
    await writeTaskCheckpoint(root, checkpointSnapshot({ coding: true }, {
      prompt: 'download f.bin', sessionId: 's471', pendingTool: pending,
    }));
    const recovered = await readTaskCheckpoint(root, 's471');
    assert.equal(recovered.pendingTool.expectedSize, payload.length);
    assert.equal(recovered.pendingTool.files[0].expectedHash, sha(payload));
    const landed = await assessPendingTool(recovered.pendingTool, { root });
    assert.equal(landed.state, 'landed');
    assert.equal(landed.redo, 'skip');
    assert.match(landed.note, /matches the expected download size/);

    // Mtime-only touch of the pre-existing file: unknown.
    const again = await buildPendingTool(call, { root, fetchFn });
    assert.equal((await assessPendingTool(again, { root })).state, 'unchanged');
    const later = new Date(Date.now() + 60_000);
    await utimes(path.join(root, 'dl/f.bin'), later, later);
    const touched = await assessPendingTool(again, { root });
    assert.equal(touched.state, 'unknown', 'mtime-only is never landed');
    assert.equal(touched.redo, 'never-auto');

    // No HEAD expected (fetch fails): changed file unknown.
    const noHead = await buildPendingTool(
      { name: 'download_file', args: { url: 'https://example.com/g.bin', path: 'g.bin' } },
      { root, fetchFn: async () => { throw new Error('no HEAD'); } });
    assert.equal(noHead.expectedSize, null);
    assert.equal(noHead.expectedComplete, false);
    await writeFile(path.join(root, 'g.bin'), 'whatever');
    const unknown = await assessPendingTool(noHead, { root });
    assert.equal(unknown.state, 'unknown');
    assert.match(unknown.note, /size\/hash unknown, no HEAD expected value/);
    assert.match(unknown.note, /temp file and comparing/);
    // Explicit args expected size works without HEAD.
    const explicit = await buildPendingTool(
      { name: 'download_file', args: { url: 'https://example.com/h.bin', path: 'h.bin', expected_size: 4 } },
      { root });
    await writeFile(path.join(root, 'h.bin'), 'abcd');
    assert.equal((await assessPendingTool(explicit, { root })).state, 'landed');
    await writeFile(path.join(root, 'h.bin'), 'abc');
    assert.equal((await assessPendingTool(explicit, { root })).state, 'unknown', 'truncated vs explicit size');
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('coverage: gate names, qualified MCP, classes, make_dir/run_tests/task targets', async () => {
  const root = await tmp();
  try {
    for (const name of ['http_request', 'github_api', 'composio_execute', 'composio_search',
      'phone', 'device', 'phone_control', 'make_dir', 'run_tests', 'task', 'bash', 'process',
      'write_file', 'download_file', 'money', 'browser', 'mcp__github__create_issue',
      'mcp__my_server__send_message']) {
      assert.equal(isPendingToolName(name), true, name);
    }
    for (const name of ['read_file', 'grep', 'list_dir', 'web_search', 'fetch_url', 'mcp__', '']) {
      assert.equal(isPendingToolName(name), false, name);
    }
    assert.ok(PENDING_TOOL_NAMES.has('http_request') && PENDING_TOOL_NAMES.has('make_dir'));

    const cases = [
      [{ name: 'http_request', args: { url: 'https://api.example.com/send?token=abc123secret', method: 'POST' } }, 'external', 'https://api.example.com/send'],
      [{ name: 'github_api', args: { method: 'POST', path: '/repos/o/r/issues' } }, 'external', '/repos/o/r/issues'],
      [{ name: 'composio_execute', args: { tool_slug: 'GMAIL_SEND_EMAIL' } }, 'external', 'GMAIL_SEND_EMAIL'],
      [{ name: 'composio_search', args: { query: 'send email' } }, 'external', null],
      [{ name: 'phone', args: { action: 'send_sms', to: '+12045550123', message: 'hi secret body' } }, 'external', 'send_sms'],
      [{ name: 'device', args: { action: 'notify' } }, 'external', 'notify'],
      [{ name: 'task', args: { prompt: 'send the email, password hunter2-secret-value', agent: 'worker' } }, 'external', 'worker'],
      [{ name: 'mcp__github__create_issue', args: { title: 'x' } }, 'external', 'mcp__github__create_issue'],
    ];
    for (const [call, cls, target] of cases) {
      const pending = await buildPendingTool(call, { root });
      assert.equal(pending.effectClass, cls, call.name);
      if (target) assert.equal(pending.target, target, call.name);
      assert.equal((await assessPendingTool(pending, { root })).state, 'unknown', call.name);
      assert.ok(!JSON.stringify(pending).includes('abc123secret'), call.name);
      assert.ok(!JSON.stringify(pending).includes('hunter2-secret-value'), call.name);
      assert.ok(!JSON.stringify(pending).includes('hi secret body'), call.name);
      assert.ok(!JSON.stringify(pending).includes('+12045550123'), 'phone number not stored as target');
    }

    // make_dir: missing unchanged, created landed, file-in-place unknown.
    const mk = await buildPendingTool({ name: 'make_dir', args: { path: 'newdir' } }, { root });
    assert.equal(mk.effectClass, 'file');
    assert.equal((await assessPendingTool(mk, { root })).state, 'unchanged');
    await mkdir(path.join(root, 'newdir'));
    assert.equal((await assessPendingTool(mk, { root })).state, 'landed');
    const mk2 = await buildPendingTool({ name: 'make_dir', args: { path: 'afile' } }, { root });
    await writeFile(path.join(root, 'afile'), 'x');
    assert.equal((await assessPendingTool(mk2, { root })).state, 'unknown');

    // run_tests: local project check, git fingerprint, redo kept.
    // Audit 476: unresolved npm is unknown, so the fixture
    // carries a resolved clean test script.
    await run('git', ['init', '-q'], { cwd: root });
    await writeFile(path.join(root, 'check.mjs'),
      "import { writeFileSync } from 'node:fs';\nwriteFileSync('out.txt', 'x');\n");
    await writeFile(path.join(root, 'package.json'),
      JSON.stringify({ scripts: { test: 'node check.mjs' } }));
    const rt = await buildPendingTool({ name: 'run_tests', args: {} }, { root });
    assert.equal(rt.effectClass, 'bash');
    assert.equal(rt.localEffectProvable, true);
    assert.equal((await assessPendingTool(rt, { root })).state, 'unchanged');
    const rtExt = await buildPendingTool(
      { name: 'run_tests', args: { command: 'node send-report.mjs' } }, { root });
    assert.equal(rtExt.effectClass, 'external');
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('bin gate uses isPendingToolName and subagent records to parent checkpoint', async () => {
  const bin = await readFile(new URL('../bin/termux-code.mjs', import.meta.url), 'utf8');
  assert.match(bin, /isPendingToolName\(call\.name\)/, 'gate is the shared predicate, not a hardcoded subset');
  assert.ok(!bin.includes("'download_file', 'bash', 'process', 'money', 'browser', 'phone_control'].includes(call.name)"),
    'old hardcoded gate gone');
  assert.ok(!/!heldResults\.has\(call\) && !agent\.isSubagent &&\s*\n?\s*isPendingToolName/.test(bin),
    'subagent no longer exempt from pending gate');
  assert.match(bin, /activePendingToolSink/, 'parent sink exists');
  assert.match(bin, /agent\.isSubagent\) \{\s*\n\s*await activePendingToolSink/, 'subagent records via parent sink');
  assert.match(bin, /fetchFn: proxyFetch/, 'download HEAD wired through proxyFetch');
});

test('external scripts lexical; no-local-effect bash unknown; local file bash redo kept', async () => {
  const root = await tmp();
  try {
    await run('git', ['init', '-q'], { cwd: root });
    await writeFile(path.join(root, 'seed.txt'), 'x\n');
    const external = [
      'node send.mjs', 'node scripts/notify.js --to ops', 'python send_email.py',
      'python3 notify.py', 'node email-report.mjs', 'bash send-sms.sh',
      'gh pr create --title x', 'gh issue comment 3 --body done', 'gh api repos/o/r/issues -X POST',
      'termux-sms-send -n 2045550123 hello', 'termux-notification --title done',
      'curl -X POST https://example.com/hook', 'npm run send-report',
      'node -e "fetch(process.env.HOOK,{method:\'POST\'})"',
    ];
    for (const command of external) {
      assert.equal(isExternalCommand(command), true, command);
      const pending = await buildPendingTool({ name: 'bash', args: { command } }, { root });
      assert.equal(pending.effectClass, 'external', command);
      const verdict = await assessPendingTool(pending, { root });
      assert.equal(verdict.state, 'unknown', command);
      assert.equal(verdict.redo, 'never-auto', command);
    }
    // Legacy pre-471 bash record for a send script: re-derived external.
    const legacy = await buildPendingTool({ name: 'bash', args: { command: 'node migrate.mjs' } }, { root });
    const forged = { ...legacy, target: 'node send.mjs', localEffectProvable: true };
    assert.equal((await assessPendingTool(forged, { root })).state, 'unknown');

    // No provable local file effect: git unchanged proves nothing.
    for (const command of ['echo hello', 'ls -la', './a.out', 'make', 'cat seed.txt']) {
      assert.equal(hasLocalFileEffect(command), false, command);
      const pending = await buildPendingTool({ name: 'bash', args: { command } }, { root });
      assert.equal(pending.effectClass, 'bash', command);
      assert.equal(pending.localEffectProvable, false, command);
      const verdict = await assessPendingTool(pending, { root });
      assert.equal(verdict.state, 'unknown', command);
      assert.match(verdict.note, /no provable local file effect/);
    }

    // Local file bash: unchanged redo kept, changed unknown.
    // Audit 476: npm test resolves its script body (clean here);
    // unresolved npm/make assesses unknown, never lexical-local.
    await writeFile(path.join(root, 'check.mjs'),
      "import { writeFileSync } from 'node:fs';\nwriteFileSync('out.txt', 'x');\n");
    await writeFile(path.join(root, 'package.json'),
      JSON.stringify({ scripts: { test: 'node check.mjs' } }));
    for (const command of ['cp seed.txt copy.txt', 'echo done > out.txt', 'mkdir -p build',
      'sed -i s/x/y/ seed.txt', 'npm test']) { // audit474: test/build script name alone no longer local
      assert.equal(hasLocalFileEffect(command), true, command);
      const pending = await buildPendingTool({ name: 'bash', args: { command } }, { root });
      assert.equal(pending.effectClass, 'bash', command);
      const verdict = await assessPendingTool(pending, { root });
      assert.equal(verdict.state, 'unchanged', command);
      assert.equal(verdict.redo, 'allowed', command);
    }
    const local = await buildPendingTool({ name: 'bash', args: { command: 'cp seed.txt copy.txt' } }, { root });
    await writeFile(path.join(root, 'copy.txt'), 'x\n');
    assert.equal((await assessPendingTool(local, { root })).state, 'unknown',
      'local effect landed: workspace changed, no blind redo');
  } finally { await rm(root, { recursive: true, force: true }); }
});
