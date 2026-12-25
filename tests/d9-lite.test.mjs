/**
 * D9-lite: audit trail, write classification and read-only deny view.
 *
 * Logging and reporting only: no test here expects a new gate or a prompt.
 */
import { describe, it, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { promises as fs } from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  appendAuditLine, auditFile, auditView, buildAuditEntry, classifyCallWrites,
  classifyPath, classifyShellWrites, createAuditTrail, denyRuleView, formatWriteSummary,
  isMutatingTool, parseAuditArgs, readAuditFile, summarizeCallArguments,
} from '../lib/audit-trail.mjs';
import { runTool } from '../lib/tools.mjs';
import { evaluatePermission, parsePermissionRule } from '../lib/permission-modes.mjs';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const BIN = path.join(ROOT, 'bin', 'termux-code.mjs');
const SECRET = 'ghp_D9LiteSecretValue0123456789abcdef';
const MODEL = {
  id: 'lab/dolphin-3-test', provider: 'kilo', providerLabel: 'Kilo (test)',
  label: 'Dolphin 3 (test)', source: 'gateway', free: true, auth: 'none',
};

async function tempDirs({ nestRootInHome = true } = {}) {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'tc-d9-'));
  const home = path.join(base, 'home');
  const root = nestRootInHome ? path.join(home, 'project') : path.join(base, 'project');
  const outside = path.join(base, 'outside');
  await fs.mkdir(home, { recursive: true });
  await fs.mkdir(root, { recursive: true });
  await fs.mkdir(outside, { recursive: true });
  return { base, home, root, outside };
}

function runCli(args, { home, project }, { timeoutMs = 30_000, env = {} } = {}) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [BIN, ...args], {
      cwd: project,
      env: { ...process.env, HOME: home, TERMUX_CODE_NO_UPDATE: '1', VENICE_GUEST_ENDPOINT: 'http://127.0.0.1:9', ...env },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (c) => (stdout += c));
    child.stderr.on('data', (c) => (stderr += c));
    const timer = setTimeout(() => { try { child.kill('SIGKILL'); } catch { /* gone */ } }, timeoutMs);
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code, stdout, stderr });
    });
  });
}

describe('D9-lite audit line per mutating tool', () => {
  const cases = [
    ['write_file', ({ root, outside }) => ({ path: path.join(outside, 'write.txt'), content: `secret ${SECRET}\n`, note: SECRET }), true],
    ['append_file', ({ root, outside }) => ({ path: path.join(outside, 'append.txt'), content: `x ${SECRET}`, note: SECRET }), true],
    ['edit_file', ({ root, outside }) => ({ path: path.join(outside, 'edit.txt'), old_string: 'a', new_string: `b ${SECRET}`, note: SECRET }), true],
    ['multi_edit', ({ root, outside }) => ({ edits: [{ path: path.join(outside, 'multi.txt'), old_string: 'a', new_string: `b ${SECRET}` }], note: SECRET }), true],
    ['apply_patch', ({ outside }) => ({ input: `*** Begin Patch\n*** Update File: ${path.join(outside, 'patch.txt')}\n@@\n-a\n+b\n*** End Patch`, note: SECRET }), true],
    ['move_file', ({ root, outside }) => ({ from: path.join(root, 'old.txt'), to: path.join(outside, 'new.txt'), note: SECRET }), true],
    ['delete_file', ({ outside }) => ({ path: path.join(outside, 'gone.txt'), note: SECRET }), true],
    ['make_dir', ({ outside }) => ({ path: path.join(outside, 'newdir'), note: SECRET }), true],
    ['download_file', ({ outside }) => ({ url: 'https://example.com/file.bin', path: path.join(outside, 'file.bin'), note: SECRET }), true],
    ['bash', ({ outside, home }) => ({ command: `echo ${SECRET} > ${path.join(outside, 'shell.txt')} && touch ${path.join(home, '.cache-marker')}`, note: SECRET }), true],
    ['run_tests', ({ outside, home }) => ({ command: `printf ok > ${JSON.stringify(path.join(outside, 'test.txt'))}`, note: SECRET }), true],
    ['process', ({ root }) => ({ action: 'start', command: 'rm -rf build', note: SECRET }), false],
    ['git', ({ root }) => ({ subcommand: 'commit', args: ['-m', `msg ${SECRET}`], note: SECRET }), false],
    ['money', ({ root }) => ({ action: 'price', coin: 'BTC', note: SECRET }), false],
    ['secrets', ({ root }) => ({ action: 'set', name: 'api_key', value: SECRET }), false],
    ['remember', ({ root }) => ({ action: 'add', text: 'note', secret: SECRET }), false],
    ['checkpoint', ({ root }) => ({ action: 'create', paths: ['src/a.js'], note: SECRET }), false],
    ['http_request', ({ root }) => ({ method: 'POST', url: 'https://example.com/api', body: SECRET }), false],
    ['plugin', ({ outside }) => ({ action: 'install', path: path.join(outside, 'plugin-dir'), note: SECRET }), true],
    ['install', ({ outside }) => ({ path: path.join(outside, 'tool'), note: SECRET }), true],
    ['browser', ({ root }) => ({ action: 'click', selector: '#submit', note: SECRET }), false],
  ];

  for (const [tool, makeArgs, expectOutside] of cases) {
    it(`${tool} appends exactly one redacted audit line with the outside flag`, async () => {
      const dirs = await tempDirs();
      try {
        assert.equal(isMutatingTool(tool, makeArgs(dirs)), true, `${tool} is in the audit categories`);
        const trail = createAuditTrail({ root: dirs.root, home: dirs.home, runId: 'run-20261223-d9test' });
        const args = makeArgs(dirs);
        const entry = trail.record({ tool, args, cwd: dirs.root, ok: true, exitStatus: 0 });
        assert.ok(entry, `${tool} produces an audit entry`);
        const raw = await fs.readFile(trail.file, 'utf8');
        const lines = raw.split('\n').filter(Boolean);
        assert.equal(lines.length, 1, `${tool} writes exactly one line`);
        assert.equal(raw.includes(SECRET), false, `${tool} audit line must not contain the secret`);
        const parsed = JSON.parse(lines[0]);
        assert.equal(parsed.time, entry.time);
        assert.match(parsed.time, /^\d{4}-\d{2}-\d{2}T/);
        assert.equal(parsed.runId, 'run-20261223-d9test');
        assert.equal(parsed.tool, tool);
        assert.equal(typeof parsed.args, 'string');
        assert.ok(parsed.args.length > 0 && parsed.args.length <= 300);
        assert.equal(parsed.cwd, dirs.root);
        assert.equal(parsed.exitStatus, 0);
        assert.equal(parsed.ok, true);
        assert.equal(parsed.outside, expectOutside, `${tool} outside flag`);
        assert.ok(Array.isArray(parsed.writes));
        if (expectOutside) assert.ok(parsed.writes.includes('outside'), `${tool} labels outside`);
      } finally {
        await fs.rm(dirs.base, { recursive: true, force: true });
      }
    });
  }

  it('inside paths are flagged outside=false and secrets in commands are redacted', async () => {
    const dirs = await tempDirs();
    try {
      const trail = createAuditTrail({ root: dirs.root, home: dirs.home, runId: 'run-20261223-inside' });
      const inside = trail.record({ tool: 'write_file', args: { path: 'inside.txt', content: `secret ${SECRET}` }, ok: true, exitStatus: 0 });
      const shellSecret = trail.record({
        tool: 'bash',
        args: { command: `echo ${SECRET} > notes.txt && printf password=supersecret123` },
        ok: true, exitStatus: 0,
      });
      assert.equal(inside.outside, false);
      assert.deepEqual(inside.writes, ['project']);
      assert.equal(shellSecret.outside, false);
      assert.deepEqual(shellSecret.writes, ['project']);
      assert.match(shellSecret.args, /\[redacted:/);
      assert.equal(shellSecret.args.includes(SECRET), false);
      assert.equal(shellSecret.args.includes('supersecret123'), false);
      const raw = await fs.readFile(trail.file, 'utf8');
      assert.equal(raw.split('\n').filter(Boolean).length, 2);
      assert.equal(raw.includes(SECRET), false);
    } finally {
      await fs.rm(dirs.base, { recursive: true, force: true });
    }
  });

  it('a non-mutating read tool does not append a line', async () => {
    const dirs = await tempDirs();
    try {
      const trail = createAuditTrail({ root: dirs.root, home: dirs.home, runId: 'run-20261223-read' });
      assert.equal(trail.record({ tool: 'read_file', args: { path: 'a.txt' } }), null);
      await assert.rejects(() => fs.readFile(trail.file, 'utf8'), /ENOENT/);
    } finally {
      await fs.rm(dirs.base, { recursive: true, force: true });
    }
  });
});

describe('D9-lite write classification', () => {
  it('labels project, home and outside for sample shell commands', async () => {
    const dirs = await tempDirs();
    try {
      const opts = { root: dirs.root, home: dirs.home, cwd: dirs.root };
      const cases = [
        ['rm -rf build/out', ['project'], false],
        ['mkdir -p ~/.cache/termux-code', ['home'], false],
        ['touch /tmp/d9-outside-sample/file', ['outside'], true],
        ['echo hi > notes.txt', ['project'], false],
        ['printf x >> "$HOME/notes.txt"', ['home'], false],
        ['cp src/a ~/backup/a', ['project', 'home'], false],
        ['tee /var/tmp/d9-outside.log < /dev/null', ['outside'], true],
        ['npm install', ['project'], false],
        ['apt-get install -y jq', ['outside'], true],
        ['git status', [], false],
        ['ls -la', [], false],
        ['cat notes.txt', [], false],
      ];
      for (const [command, wantLabels, wantOutside] of cases) {
        const result = classifyShellWrites(command, opts);
        assert.deepEqual([...result.labels].sort(), [...wantLabels].sort(), command);
        assert.equal(result.touchedOutside, wantOutside, command);
      }
      // Explicit absolute path inside project is project, not home, even when nested under home.
      assert.equal(classifyPath(path.join(dirs.root, 'a.txt'), opts).label, 'project');
      assert.equal(classifyPath(path.join(dirs.home, 'a.txt'), opts).label, 'home');
      assert.equal(classifyPath(path.join(dirs.outside, 'a.txt'), opts).label, 'outside');
      // Classifying a command never creates or modifies files.
      assert.equal((await fs.readdir(dirs.root)).length, 0);
      assert.equal((await fs.readdir(dirs.home)).filter((n) => n !== 'project').length, 0);
    } finally {
      await fs.rm(dirs.base, { recursive: true, force: true });
    }
  });

  it('does not change the command or its result', async () => {
    const dirs = await tempDirs();
    try {
      const command = 'printf hello > result.txt && printf done';
      const before = await runTool('bash', { command }, { root: dirs.root });
      const classified = classifyShellWrites(command, { root: dirs.root, home: dirs.home, cwd: dirs.root });
      assert.deepEqual(classified.labels, ['project']);
      assert.equal(classified.touchedOutside, false);
      const after = await runTool('bash', { command }, { root: dirs.root });
      assert.equal(after, before);
      assert.match(after, /^exit 0/m);
      assert.match(after, /done/);
      assert.equal(await fs.readFile(path.join(dirs.root, 'result.txt'), 'utf8'), 'hello');
      assert.equal(command, 'printf hello > result.txt && printf done');
    } finally {
      await fs.rm(dirs.base, { recursive: true, force: true });
    }
  });

  it('summarizes writes per call as one line', async () => {
    const dirs = await tempDirs();
    try {
      const trail = createAuditTrail({ root: dirs.root, home: dirs.home, runId: 'run-20261223-summary' });
      trail.record({ tool: 'write_file', args: { path: 'a.txt', content: 'x' }, ok: true });
      trail.record({ tool: 'write_file', args: { path: 'b.txt', content: 'x' }, ok: true });
      trail.record({ tool: 'bash', args: { command: 'touch ~/.cache/a' }, ok: true });
      trail.record({ tool: 'bash', args: { command: 'echo x > /tmp/d9-summary-out.txt' }, ok: true });
      assert.equal(trail.summaryLine(), 'writes: 2 in project, 1 in home, 1 outside — review recorded non-project write targets before resuming');
      assert.equal(formatWriteSummary({ project: 12, home: 3, outside: 1 }), 'writes: 12 in project, 3 in home, 1 outside — review recorded non-project write targets before resuming');
      assert.equal(formatWriteSummary({ project: 0, home: 1, outside: 0 }), 'writes: 0 in project, 1 in home, 0 outside — review recorded non-project write targets before resuming');
    } finally {
      await fs.rm(dirs.base, { recursive: true, force: true });
    }
  });
});

describe('D9-lite append failure and killed runs', () => {
  it('an unwritable audit path prints one line naming the path and the run continues', async () => {
    const dirs = await tempDirs();
    try {
      const blocker = path.join(dirs.root, '.termux-code');
      await fs.writeFile(blocker, 'not a directory\n', 'utf8');
      const expectedFile = auditFile(dirs.root, 'run-20261223-blocked');
      const lines = [];
      const trail = createAuditTrail({
        root: dirs.root, home: dirs.home, runId: 'run-20261223-blocked',
        onError: (line) => lines.push(line),
      });
      assert.doesNotThrow(() => trail.record({ tool: 'write_file', args: { path: 'a.txt', content: 'x' }, ok: true }));
      assert.equal(lines.length, 1);
      assert.match(lines[0], /\[audit\] could not append/);
      assert.ok(lines[0].includes(expectedFile), 'line names the audit path');
      assert.equal(lines[0].includes('\n'), false);
      assert.equal(trail.entries, 1);
      assert.equal(trail.summaryLine(), 'writes: 1 in project, 0 in home, 0 outside');
      // A second call still returns normally; nothing stops the run.
      assert.ok(trail.record({ tool: 'bash', args: { command: 'echo ok > /tmp/d9-unwritable-continue' }, ok: true }));
      assert.equal(trail.entries, 2);
    } finally {
      await fs.rm(dirs.base, { recursive: true, force: true });
    }
  });

  it('default append failure prints exactly one console line and never throws', async () => {
    const dirs = await tempDirs();
    const original = console.error;
    const lines = [];
    console.error = (line) => lines.push(String(line));
    try {
      const blocker = path.join(dirs.root, '.termux-code');
      await fs.writeFile(blocker, 'not a directory\n', 'utf8');
      const file = auditFile(dirs.root, 'run-20261223-console');
      const entry = buildAuditEntry({ runId: 'run-20261223-console', tool: 'write_file', args: { path: 'a.txt' }, root: dirs.root, home: dirs.home });
      const ok = appendAuditLine(file, entry);
      assert.equal(ok, false);
      assert.equal(lines.length, 1);
      assert.ok(lines[0].includes(file));
    } finally {
      console.error = original;
      await fs.rm(dirs.base, { recursive: true, force: true });
    }
  });

  it('a killed headless run keeps the audit lines already written', async () => {
    const dirs = await tempDirs({ nestRootInHome: true });
    let server = null;
    const chats = [];
    try {
      await fs.mkdir(path.join(dirs.home, '.termux-code'), { recursive: true });
      server = http.createServer((req, res) => {
        let raw = '';
        req.on('data', (c) => (raw += c));
        req.on('end', () => {
          if (req.url === '/api/models') {
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ models: [MODEL] }));
            return;
          }
          if (req.url === '/api/chat') {
            chats.push(JSON.parse(raw || '{}'));
            if (chats.length === 1) {
              const reply = {
                text: 'Writing the file.',
                toolCalls: [{ name: 'write_file', args: { path: 'killed.txt', content: 'kept\n' } }],
                assistantMessage: { role: 'assistant', content: 'Writing the file.' },
              };
              res.writeHead(200, { 'Content-Type': 'application/json' });
              res.end(JSON.stringify(reply));
              return;
            }
            // Hold the second provider reply open so the run can be killed mid-flight.
            setTimeout(() => {
              if (!res.writableEnded) {
                res.writeHead(200, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ text: 'late reply' }));
              }
            }, 20_000).unref?.();
            return;
          }
          res.writeHead(404, { 'Content-Type': 'application/json' });
          res.end('{}');
        });
      });
      await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
      const url = `http://127.0.0.1:${server.address().port}`;
      await fs.writeFile(path.join(dirs.home, '.termux-code', 'config.json'), JSON.stringify({ gateway: url }), 'utf8');

      const child = spawn(process.execPath, [BIN, 'run', 'Write killed.txt', '--headless', '--output-format', 'stream-json', '--session', 'd9-killed', '--scripted'], {
        cwd: dirs.root,
        env: { ...process.env, HOME: dirs.home, TERMUX_CODE_NO_UPDATE: '1', VENICE_GUEST_ENDPOINT: 'http://127.0.0.1:9' },
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      let stderr = '';
      child.stderr.on('data', (c) => (stderr += c));
      const runsDir = path.join(dirs.root, '.termux-code', 'runs');
      let auditPath = null;
      let lines = [];
      const deadline = Date.now() + 12_000;
      while (Date.now() < deadline) {
        try {
          const dirsInRuns = await fs.readdir(runsDir);
          for (const name of dirsInRuns) {
            const candidate = path.join(runsDir, name, 'audit.jsonl');
            try {
              const raw = await fs.readFile(candidate, 'utf8');
              lines = raw.split('\n').filter(Boolean);
              if (lines.length) { auditPath = candidate; break; }
            } catch { /* not written yet */ }
          }
        } catch { /* run dir not created yet */ }
        if (auditPath) break;
        if (child.exitCode !== null) break;
        await new Promise((r) => setTimeout(r, 100));
      }
      try { child.kill('SIGKILL'); } catch { /* already gone */ }
      await new Promise((resolve) => child.on('close', resolve));
      assert.ok(auditPath, `audit file was written before kill; stderr=${stderr.slice(0, 500)}`);
      assert.ok(lines.length >= 1, 'killed run keeps its audit lines');
      const parsed = JSON.parse(lines[0]);
      assert.equal(parsed.tool, 'write_file');
      assert.equal(parsed.args, 'killed.txt');
      assert.equal(parsed.outside, false);
      assert.equal(parsed.exitStatus, 0);
      assert.ok(await fs.readFile(path.join(dirs.root, 'killed.txt'), 'utf8') === 'kept\n');
    } finally {
      try { server?.closeAllConnections?.(); } catch { /* ignore */ }
      if (server) await new Promise((resolve) => server.close(resolve));
      await fs.rm(dirs.base, { recursive: true, force: true });
    }
  });
});

describe('D9-lite read-only deny-rule view', () => {
  it('shows active deny rules, mode and source files and changes nothing', async () => {
    const dirs = await tempDirs();
    try {
      const userDir = path.join(dirs.home, '.termux-code');
      const projDir = path.join(dirs.root, '.termux-code');
      await fs.mkdir(userDir, { recursive: true });
      await fs.mkdir(projDir, { recursive: true });
      const userFile = path.join(userDir, 'settings.json');
      const projFile = path.join(projDir, 'settings.json');
      const cfgFile = path.join(userDir, 'config.json');
      const userText = JSON.stringify({ permissions: { allow: ['Read(*)'], deny: ['Bash(rm:*)'] } }, null, 2) + '\n';
      const projText = JSON.stringify({ permissions: { deny: ['Edit(src/**)'] } }, null, 2) + '\n';
      const cfgText = JSON.stringify({ permissions: { deny: ['Bash(curl:*)'] }, toolPermissions: { money: 'deny', bash: 'allow' } }, null, 2) + '\n';
      await fs.writeFile(userFile, userText, 'utf8');
      await fs.writeFile(projFile, projText, 'utf8');
      await fs.writeFile(cfgFile, cfgText, 'utf8');
      const before = await Promise.all([userText, projText, cfgText]);
      const beforeFiles = (await fs.readdir(dirs.root, { recursive: true })).sort();
      const beforeHomeFiles = (await fs.readdir(dirs.home, { recursive: true })).sort();

      const config = JSON.parse(cfgText);
      const configCopy = JSON.parse(cfgText);
      const view = await denyRuleView(dirs.root, {
        home: dirs.home, config, configFile: cfgFile,
        sessionToolRules: { browser: 'deny' },
      });
      assert.equal(view.mode, 'bypass');
      assert.equal(view.modeScope, 'auto-approve-only');
      assert.ok(view.rules.some((r) => r.raw === 'Bash(rm:*)' && r.scope === 'user' && r.file === userFile));
      assert.ok(view.rules.some((r) => r.raw === 'Edit(src/**)' && r.scope === 'project' && r.file === projFile));
      assert.ok(view.rules.some((r) => r.raw === 'Bash(curl:*)' && r.scope === 'config' && r.file === cfgFile));
      assert.ok(view.toolRules.some((r) => r.tool === 'money' && r.file === cfgFile));
      assert.ok(view.toolRules.some((r) => r.tool === 'browser' && /session/.test(r.file)));
      const output = view.lines.join('\n');
      assert.match(output, /permission mode: bypass/);
      assert.match(output, /Bash\(rm:\*\)/);
      assert.match(output, /Edit\(src\/\*\*\)/);
      assert.match(output, /Bash\(curl:\*\)/);
      assert.ok(output.includes(userFile));
      assert.ok(output.includes(projFile));
      assert.ok(output.includes(cfgFile));
      assert.match(output, /read-only view: no rule was added, removed, changed or enforced/);

      // Nothing was written or changed.
      assert.deepEqual(config, configCopy);
      assert.deepEqual(await Promise.all([fs.readFile(userFile, 'utf8'), fs.readFile(projFile, 'utf8'), fs.readFile(cfgFile, 'utf8')]), before);
      assert.deepEqual((await fs.readdir(dirs.root, { recursive: true })).sort(), beforeFiles);
      assert.deepEqual((await fs.readdir(dirs.home, { recursive: true })).sort(), beforeHomeFiles);
      // Existing enforcement is unchanged: the user deny rule still wins.
      const denyRule = parsePermissionRule('Bash(rm:*)', { decision: 'deny', scope: 'user' });
      assert.equal(evaluatePermission({ mode: 'bypass', name: 'bash', args: { command: 'rm x' }, deny: [denyRule], isTTY: true }).decision, 'deny');
    } finally {
      await fs.rm(dirs.base, { recursive: true, force: true });
    }
  });

  it('`audit rules` CLI prints the view and leaves settings untouched', async () => {
    const dirs = await tempDirs();
    try {
      const userDir = path.join(dirs.home, '.termux-code');
      const projDir = path.join(dirs.root, '.termux-code');
      await fs.mkdir(userDir, { recursive: true });
      await fs.mkdir(projDir, { recursive: true });
      const userFile = path.join(userDir, 'settings.json');
      const projFile = path.join(projDir, 'settings.json');
      const cfgFile = path.join(userDir, 'config.json');
      await fs.writeFile(userFile, JSON.stringify({ permissions: { deny: ['Bash(rm:*)'] } }), 'utf8');
      await fs.writeFile(projFile, JSON.stringify({ permissions: { deny: ['Write(secrets/**)'] } }), 'utf8');
      await fs.writeFile(cfgFile, JSON.stringify({ permissions: { deny: ['Bash(wget:*)'] }, toolPermissions: { phone: 'deny' } }), 'utf8');
      const out = execFileSync(process.execPath, [BIN, 'audit', 'rules'], {
        cwd: dirs.root,
        env: { ...process.env, HOME: dirs.home, TERMUX_CODE_NO_UPDATE: '1' },
        encoding: 'utf8',
      });
      assert.match(out, /permission mode: bypass/);
      assert.match(out, /Bash\(rm:\*\)/);
      assert.match(out, /Write\(secrets\/\*\*\)/);
      assert.match(out, /Bash\(wget:\*\)/);
      assert.match(out, /\/deny phone/);
      assert.ok(out.includes(userFile));
      assert.ok(out.includes(projFile));
      assert.ok(out.includes(cfgFile));
      assert.ok(await fs.readFile(userFile, 'utf8').then((s) => s.includes('Bash(rm:*)')));
    } finally {
      await fs.rm(dirs.base, { recursive: true, force: true });
    }
  });
});

describe('D9-lite guard: nothing is gated', () => {
  it('a normal shell write outside the launch folder still succeeds with no prompt', async () => {
    const dirs = await tempDirs();
    try {
      const outsideFile = path.join(dirs.outside, 'outside-write.txt');
      const command = `printf 'outside-ok' > ${JSON.stringify(outsideFile)}`;
      assert.notEqual(path.relative(dirs.root, outsideFile).startsWith('..'), false);
      // Missing approve callback = approved (auto-approve only); no prompt, no callback.
      const output = await runTool('bash', { command }, { root: dirs.root });
      assert.match(output, /^exit 0/m, output);
      assert.equal(await fs.readFile(outsideFile, 'utf8'), 'outside-ok');
      // The audit annotation records it as outside without touching the result.
      const trail = createAuditTrail({ root: dirs.root, home: dirs.home, runId: 'run-20261223-guard' });
      const entry = trail.record({ tool: 'bash', args: { command }, cwd: dirs.root, ok: true, exitStatus: 0 });
      assert.equal(entry.outside, true);
      assert.ok(entry.writes.includes('outside'));
      assert.equal(await fs.readFile(outsideFile, 'utf8'), 'outside-ok');
      // Auto-approve still allows it under explicit permission evaluation.
      assert.equal(evaluatePermission({ mode: 'bypass', name: 'bash', args: { command }, isTTY: true }).decision, 'allow');
    } finally {
      await fs.rm(dirs.base, { recursive: true, force: true });
    }
  });
});

describe('D9-lite audit reader', () => {
  it('`audit` shows the last N human lines and --json shows raw lines', async () => {
    const dirs = await tempDirs();
    try {
      const runId = 'run-20261223-reader';
      const trail = createAuditTrail({ root: dirs.root, home: dirs.home, runId });
      trail.record({ tool: 'write_file', args: { path: 'a.txt', content: 'x' }, ok: true });
      trail.record({ tool: 'bash', args: { command: 'touch ~/.cache/a' }, ok: true });
      trail.record({ tool: 'bash', args: { command: 'echo x > /tmp/d9-reader-out.txt' }, ok: true });
      const raw = await readAuditFile(trail.file, { limit: 10 });
      assert.equal(raw.ok, true);
      assert.equal(raw.rawLines.length, 3);
      const view = await auditView({ root: dirs.root, runId, limit: 2 });
      assert.equal(view.ok, true);
      assert.equal(view.lines.length, 2);
      assert.match(view.lines.join('\n'), /bash/);
      assert.equal(formatWriteSummary(view.summary), 'writes: 0 in project, 1 in home, 1 outside — review recorded non-project write targets before resuming');
      const jsonView = await auditView({ root: dirs.root, runId, limit: 2, json: true });
      assert.equal(jsonView.lines.length, 2);
      assert.deepEqual(JSON.parse(jsonView.lines[0]).tool, 'bash');

      const cliJson = execFileSync(process.execPath, [BIN, 'audit', '--json', '--run', runId], {
        cwd: dirs.root,
        env: { ...process.env, HOME: dirs.home, TERMUX_CODE_NO_UPDATE: '1' },
        encoding: 'utf8',
      });
      const cliLines = cliJson.split('\n').filter(Boolean);
      assert.equal(cliLines.length, 3);
      assert.equal(JSON.parse(cliLines[2]).outside, true);

      const cliHuman = execFileSync(process.execPath, [BIN, 'audit', '2'], {
        cwd: dirs.root,
        env: { ...process.env, HOME: dirs.home, TERMUX_CODE_NO_UPDATE: '1' },
        encoding: 'utf8',
      });
      assert.match(cliHuman, /writes: 0 in project, 1 in home, 1 outside/);
      assert.equal(cliHuman.trim().split('\n').length, 3);
      assert.deepEqual(parseAuditArgs(['5', '--json', '--run', runId]), { limit: 5, json: true, runId, rules: false, error: null });
    } finally {
      await fs.rm(dirs.base, { recursive: true, force: true });
    }
  });

  it('summarizeCallArguments redacts secrets without dumping content', () => {
    const text = summarizeCallArguments('bash', { command: `curl -H "Authorization: Bearer abc.def.ghi" https://example.com/${SECRET}` });
    assert.equal(text.includes(SECRET), false);
    assert.match(text, /\[redacted:/);
    assert.equal(summarizeCallArguments('write_file', { path: 'a.txt', content: `body ${SECRET}` }).includes(SECRET), false);
  });
});
