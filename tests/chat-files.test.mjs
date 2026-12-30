/**
 * Per-chat manifest.txt / AGENTS.md (lib/chat-files.mjs + CLI wiring).
 *
 * The point is isolation: a file put in one chat applies to that chat,
 * a new/different chat does not carry it, resuming the same chat
 * restores its own, and the workspace files are untouched unless the
 * prompt explicitly asks for the file in the workspace.
 */
import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { promises as fs } from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  parseChatFileInput, loadChatFiles, saveChatFile, clearChatFile,
  savePendingChatFile, copyChatFiles, chatFilesNote, withChatFiles,
  chatFileStatusLines, CHAT_FILE_LIMIT,
} from '../lib/chat-files.mjs';
import { SessionStore } from '../lib/sessions.mjs';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const BIN = path.join(ROOT, 'bin', 'termux-code.mjs');

describe('recognition: headed content saves automatically, no set needed', () => {
  it('manifest TXT heading + content', () => {
    const parsed = parseChatFileInput('manifest TXT\nBuild a todo app\nUse sqlite');
    assert.equal(parsed.type, 'set');
    assert.equal(parsed.sets[0].kind, 'manifest');
    assert.equal(parsed.sets[0].content, 'Build a todo app\nUse sqlite');
    assert.equal(parsed.rest, '');
  });

  it('manifest.txt: heading, AGENTS.md heading, agent MD dictation', () => {
    assert.equal(parseChatFileInput('manifest.txt:\nBuild X').sets[0].content, 'Build X');
    assert.equal(parseChatFileInput('AGENTS.md\n# Rules\nBe terse').sets[0].kind, 'agents');
    assert.equal(parseChatFileInput('agent MD\nBe terse').sets[0].content, 'Be terse');
    assert.equal(parseChatFileInput('agents MD:\nRule one').sets[0].kind, 'agents');
    assert.equal(parseChatFileInput('manifest dot txt\nBuild X').sets[0].kind, 'manifest');
    assert.equal(parseChatFileInput('manifest text\nBuild X').sets[0].kind, 'manifest');
  });

  it('labelled fenced blocks, both kinds in one message, task text kept', () => {
    const parsed = parseChatFileInput(
      'manifest.txt:\n```\nbuild x\n```\n\n```AGENTS.md\nbe terse\n```\nnow build it',
    );
    assert.equal(parsed.type, 'set');
    assert.deepEqual(parsed.sets.map((s) => s.kind).sort(), ['agents', 'manifest']);
    assert.equal(parsed.rest, 'now build it');
  });

  it('@file expansion shape saves, explain request stays as the task', () => {
    const parsed = parseChatFileInput(
      'File: manifest.txt\n```\nbuild x\n```\nExplain what this file does and the parts that matter.',
    );
    assert.equal(parsed.sets[0].content, 'build x');
    assert.match(parsed.rest, /Explain what this file does/);
  });

  it('here-is and save-this-as forms', () => {
    assert.equal(parseChatFileInput('here is the manifest.txt:\nbuild x').sets[0].content, 'build x');
    assert.equal(parseChatFileInput('save this as agent MD: be terse').sets[0].kind, 'agents');
  });
});

describe('recognition: set commands and set-then-paste', () => {
  it('set with content in the same message, dictation variants', () => {
    assert.equal(parseChatFileInput('set manifest TXT: build x').sets[0].content, 'build x');
    assert.equal(parseChatFileInput('set agent MD\nbe terse').sets[0].kind, 'agents');
    assert.equal(parseChatFileInput('set AGENTS.md: rule').sets[0].content, 'rule');
    assert.equal(parseChatFileInput('can you set manifest text to build a game').sets[0].content, 'build a game');
  });

  it('set with no content is pending; the next message is the content', () => {
    assert.deepEqual(parseChatFileInput('set manifest TXT'), { type: 'pending', kind: 'manifest', workspaceFile: false });
    assert.deepEqual(parseChatFileInput('set agent MD'), { type: 'pending', kind: 'agents', workspaceFile: false });
    assert.deepEqual(parseChatFileInput('manifest TXT'), { type: 'pending', kind: 'manifest', workspaceFile: false });
    const pasted = parseChatFileInput('build x\nuse y', { pending: 'manifest' });
    assert.equal(pasted.sets[0].content, 'build x\nuse y');
    assert.equal(parseChatFileInput('cancel', { pending: 'manifest' }).type, 'cancel-pending');
    // A slash command or a fresh set is not paste content.
    assert.equal(parseChatFileInput('/status', { pending: 'manifest' }), null);
    assert.equal(parseChatFileInput('set agent MD: be terse', { pending: 'manifest' }).sets[0].kind, 'agents');
    assert.equal(parseChatFileInput('clear agent MD', { pending: 'manifest' }).type, 'clear');
  });

  it('show/clear whole-message forms', () => {
    assert.deepEqual(parseChatFileInput('show manifest TXT'), { type: 'show', kind: 'manifest' });
    assert.deepEqual(parseChatFileInput('clear agent MD'), { type: 'clear', kind: 'agents' });
  });

  it('workspace write only when explicitly asked for the file there', () => {
    assert.equal(parseChatFileInput('set manifest txt: build x').sets[0].workspaceFile, false);
    assert.equal(parseChatFileInput('manifest TXT\nbuild x').sets[0].workspaceFile, false);
    assert.equal(parseChatFileInput('set manifest txt in the workspace: build x').sets[0].workspaceFile, true);
    assert.equal(parseChatFileInput('write this to ./AGENTS.md in the workspace: be terse').sets[0].workspaceFile, true);
  });
});

describe('recognition: passing mentions save nothing', () => {
  for (const text of [
    'fix the manifest.txt parsing bug',
    'what does AGENTS.md say about tests?',
    'set up manifest.txt handling in the parser',
    'the manifest text is wrong, fix it',
    'manifest.txt: fix the bug in it',
    'update the agent MD handling so it reads faster',
    'why is there no manifest.txt in this repo?',
  ]) {
    it(JSON.stringify(text), () => {
      assert.equal(parseChatFileInput(text), null);
    });
  }
});

describe('storage: per-session sidecars, isolation is structural', () => {
  let dir;
  beforeEach(async () => { dir = await fs.mkdtemp(path.join(os.tmpdir(), 'tc-chat-files-')); });
  afterEach(async () => { await fs.rm(dir, { recursive: true, force: true }); });

  it('chat A manifest does not appear in chat B; resume A restores it', async () => {
    await saveChatFile(dir, 'chatA', 'manifest', 'MANIFEST A');
    assert.equal((await loadChatFiles(dir, 'chatA')).manifest, 'MANIFEST A');
    assert.equal((await loadChatFiles(dir, 'chatB')).manifest, null);
    assert.equal((await loadChatFiles(dir, 'chatB')).agents, null);
  });

  it('set agent MD in A and manifest in B stay in their chats', async () => {
    await saveChatFile(dir, 'chatA', 'agents', 'AGENTS A');
    await saveChatFile(dir, 'chatB', 'manifest', 'MANIFEST B');
    const a = await loadChatFiles(dir, 'chatA');
    const b = await loadChatFiles(dir, 'chatB');
    assert.equal(a.agents, 'AGENTS A');
    assert.equal(a.manifest, null);
    assert.equal(b.manifest, 'MANIFEST B');
    assert.equal(b.agents, null);
  });

  it('clear in A does not affect B', async () => {
    await saveChatFile(dir, 'chatA', 'manifest', 'MANIFEST A');
    await saveChatFile(dir, 'chatB', 'manifest', 'MANIFEST B');
    assert.equal(await clearChatFile(dir, 'chatA', 'manifest'), true);
    assert.equal((await loadChatFiles(dir, 'chatA')).manifest, null);
    assert.equal((await loadChatFiles(dir, 'chatB')).manifest, 'MANIFEST B');
    assert.equal(await clearChatFile(dir, 'chatA', 'manifest'), false);
  });

  it('pending set is per chat', async () => {
    await savePendingChatFile(dir, 'chatA', 'manifest');
    assert.equal((await loadChatFiles(dir, 'chatA')).pending, 'manifest');
    assert.equal((await loadChatFiles(dir, 'chatB')).pending, null);
  });

  it('fork copies, then the copies diverge; deleting a session deletes its files', async () => {
    const store = new SessionStore(dir);
    const a = await store.create('a');
    await saveChatFile(dir, a.id, 'manifest', 'MANIFEST A');
    const fork = await store.fork(a.id);
    await copyChatFiles(dir, a.id, fork.id);
    assert.equal((await loadChatFiles(dir, fork.id)).manifest, 'MANIFEST A');
    await clearChatFile(dir, a.id, 'manifest');
    assert.equal((await loadChatFiles(dir, fork.id)).manifest, 'MANIFEST A');
    await store.delete(fork.id);
    assert.equal((await loadChatFiles(dir, fork.id)).manifest, null);
  });

  it('content is capped and the cap is reported', async () => {
    const saved = await saveChatFile(dir, 'chatA', 'manifest', 'x'.repeat(CHAT_FILE_LIMIT + 50));
    assert.equal(saved.truncated, true);
    assert.equal(saved.chars, CHAT_FILE_LIMIT);
  });
});

describe('prompt section', () => {
  it('note states scope and AGENTS.md precedence; withChatFiles never duplicates', () => {
    const files = { manifest: 'MANIFEST A', agents: 'AGENTS A' };
    const note = chatFilesNote(files);
    assert.match(note, /This chat's manifest\.txt \(saved for this chat only\)/);
    assert.match(note, /does not carry into a new chat/);
    assert.match(note, /workspace AGENTS\.md \(project brief above\) still applies; where the two conflict, this chat's AGENTS\.md wins/);
    const once = withChatFiles('SYSTEM', files);
    const twice = withChatFiles(once, files);
    assert.equal(once, twice);
    assert.equal(withChatFiles(once, { manifest: null, agents: null }), 'SYSTEM');
    assert.equal(chatFilesNote({ manifest: null, agents: null }), '');
  });

  it('status lines say saved-for-this-chat or none', () => {
    assert.deepEqual(chatFileStatusLines({ manifest: 'abc', agents: null }), [
      'manifest.txt: saved for this chat (3 chars)',
      'AGENTS.md: none for this chat',
    ]);
  });
});

/* ---------- CLI integration against a stub gateway ---------- */

const MODEL = {
  id: 'lab/dolphin-3-test', provider: 'kilo', providerLabel: 'Kilo (test)',
  label: 'Dolphin 3 (test)', source: 'gateway', free: true, auth: 'none',
};

function stubGateway() {
  const seen = [];
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      if (req.url === '/api/models') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ models: [MODEL] }));
        return;
      }
      if (req.url === '/api/chat') {
        seen.push(JSON.parse(raw || '{}'));
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ text: 'STUB ANSWER' }));
        return;
      }
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end('{}');
    });
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve({ server, seen, url: `http://127.0.0.1:${server.address().port}` }));
  });
}

function runCli(args, { home, project }) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [BIN, ...args, '--scripted'], {
      cwd: project,
      env: {
        ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !/proxy/i.test(k))),
        HOME: home, TERMUX_CODE_NO_UPDATE: '1',
        VENICE_GUEST_ENDPOINT: 'http://127.0.0.1:9',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (c) => (stdout += c));
    child.stderr.on('data', (c) => (stderr += c));
    const timer = setTimeout(() => child.kill('SIGKILL'), 60_000);
    child.on('close', (code) => { clearTimeout(timer); resolve({ code, stdout, stderr }); });
  });
}

function systemText(request) {
  return (request.messages || [])
    .filter((m) => m.role === 'system')
    .map((m) => (typeof m.content === 'string' ? m.content : JSON.stringify(m.content)))
    .join('\n');
}

describe('CLI: per-chat files end to end', () => {
  it('headed manifest saves for chat A only, applies next turn, workspace untouched', async () => {
    const stub = await stubGateway();
    const home = await fs.mkdtemp(path.join(os.tmpdir(), 'tc-chat-cli-'));
    const project = path.join(home, 'project');
    await fs.mkdir(path.join(home, '.termux-code'), { recursive: true });
    await fs.mkdir(project, { recursive: true });
    await fs.writeFile(path.join(home, '.termux-code', 'config.json'), JSON.stringify({ gateway: stub.url }));
    await fs.writeFile(path.join(project, 'manifest.txt'), 'WORKSPACE MANIFEST - DO NOT TOUCH\n');
    await fs.writeFile(path.join(project, 'AGENTS.md'), 'WORKSPACE AGENTS RULE\n');
    const ctx = { home, project };
    try {
      // Headed content, no "set": saves for chat A, no model call.
      let out = await runCli(['--session', 'chatA', '-p', 'manifest TXT\nCHAT A MANIFEST: build a todo app with sqlite'], ctx);
      assert.equal(out.code, 0, out.stderr);
      assert.match(out.stdout + out.stderr, /manifest\.txt saved for this chat only/);
      assert.equal(stub.seen.length, 0);
      assert.equal(await fs.readFile(path.join(project, 'manifest.txt'), 'utf8'), 'WORKSPACE MANIFEST - DO NOT TOUCH\n');

      // Next turn in chat A: manifest is standing context.
      out = await runCli(['--session', 'chatA', '-p', 'What is the plan?'], ctx);
      assert.equal(out.code, 0, out.stderr);
      assert.match(systemText(stub.seen.at(-1)), /CHAT A MANIFEST/);
      assert.match(systemText(stub.seen.at(-1)), /WORKSPACE AGENTS RULE/);

      // A different chat does not carry it.
      out = await runCli(['--session', 'chatB', '-p', 'What is the plan?'], ctx);
      assert.equal(out.code, 0, out.stderr);
      assert.doesNotMatch(systemText(stub.seen.at(-1)), /CHAT A MANIFEST/);

      // set agent MD in chat B only; workspace AGENTS.md still loads and
      // the per-chat one layers over it.
      out = await runCli(['--session', 'chatB', '-p', 'set agent MD: CHAT B AGENTS RULE'], ctx);
      assert.equal(out.code, 0, out.stderr);
      assert.match(out.stdout + out.stderr, /AGENTS\.md saved for this chat only/);
      assert.equal(await fs.readFile(path.join(project, 'AGENTS.md'), 'utf8'), 'WORKSPACE AGENTS RULE\n');
      out = await runCli(['--session', 'chatB', '-p', 'What rules apply?'], ctx);
      assert.match(systemText(stub.seen.at(-1)), /CHAT B AGENTS RULE/);
      assert.match(systemText(stub.seen.at(-1)), /WORKSPACE AGENTS RULE/);
      out = await runCli(['--session', 'chatA', '-p', 'What rules apply?'], ctx);
      assert.doesNotMatch(systemText(stub.seen.at(-1)), /CHAT B AGENTS RULE/);
      assert.match(systemText(stub.seen.at(-1)), /CHAT A MANIFEST/);

      // Set-then-paste across runs of the same named chat.
      out = await runCli(['--session', 'chatC', '-p', 'set manifest TXT'], ctx);
      assert.equal(out.code, 0, out.stderr);
      assert.match(out.stdout + out.stderr, /Paste the manifest\.txt content as your next message/);
      out = await runCli(['--session', 'chatC', '-p', 'CHAT C MANIFEST CONTENT'], ctx);
      assert.equal(out.code, 0, out.stderr);
      assert.match(out.stdout + out.stderr, /manifest\.txt saved for this chat only/);
      out = await runCli(['--session', 'chatC', '-p', 'What is the plan?'], ctx);
      assert.match(systemText(stub.seen.at(-1)), /CHAT C MANIFEST CONTENT/);

      // A passing mention in chat D saves nothing and runs as a task.
      const before = stub.seen.length;
      out = await runCli(['--session', 'chatD', '-p', 'why does manifest.txt parsing matter here?'], ctx);
      assert.equal(out.code, 0, out.stderr);
      assert.equal(stub.seen.length, before + 1);
      assert.doesNotMatch(systemText(stub.seen.at(-1)), /This chat's manifest/);
      await assert.rejects(fs.stat(path.join(home, '.termux-code', 'sessions', 'chatD.manifest.txt')));

      // Clear in chat A removes only A's manifest; B keeps its AGENTS.md.
      out = await runCli(['--session', 'chatA', '-p', 'clear manifest TXT'], ctx);
      assert.equal(out.code, 0, out.stderr);
      assert.match(out.stdout + out.stderr, /manifest\.txt removed for this chat only/);
      out = await runCli(['--session', 'chatA', '-p', 'What is the plan?'], ctx);
      assert.doesNotMatch(systemText(stub.seen.at(-1)), /CHAT A MANIFEST/);
      out = await runCli(['--session', 'chatB', '-p', 'What rules apply?'], ctx);
      assert.match(systemText(stub.seen.at(-1)), /CHAT B AGENTS RULE/);
      assert.equal(await fs.readFile(path.join(project, 'manifest.txt'), 'utf8'), 'WORKSPACE MANIFEST - DO NOT TOUCH\n');
    } finally {
      await new Promise((resolve) => stub.server.close(resolve));
      await fs.rm(home, { recursive: true, force: true });
    }
  });
  it('REPL: set-then-paste, /manifest, /new clean, /agents show/clear, resume restores', async () => {
    const stub = await stubGateway();
    const home = await fs.mkdtemp(path.join(os.tmpdir(), 'tc-chat-repl-'));
    const project = path.join(home, 'project');
    await fs.mkdir(path.join(home, '.termux-code'), { recursive: true });
    await fs.mkdir(project, { recursive: true });
    await fs.writeFile(path.join(home, '.termux-code', 'config.json'), JSON.stringify({ gateway: stub.url }));
    // The REPL reads a piped stdin as a one-shot prompt, so interactive
    // commands need a terminal; `script` provides a PTY.
    let hasScript = true;
    try { execFileSync('which', ['script'], { stdio: 'ignore' }); } catch { hasScript = false; }
    if (!hasScript) return;
    const runRepl = (input) => new Promise((resolve) => {
      const env = {
        ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !/proxy/i.test(k))),
        HOME: home, TERMUX_CODE_NO_UPDATE: '1',
        VENICE_GUEST_ENDPOINT: 'http://127.0.0.1:9',
      };
      const command = `${process.execPath} ${BIN} --scripted`;
      const child = spawn('script', ['-qec', command, '/dev/null'], {
        cwd: project, env, stdio: ['pipe', 'pipe', 'pipe'],
      });
      let stdout = '';
      let stderr = '';
      child.stdout.on('data', (c) => (stdout += c));
      child.stderr.on('data', (c) => (stderr += c));
      const timer = setTimeout(() => child.kill('SIGKILL'), 90_000);
      const wait = (ms) => new Promise((r) => setTimeout(r, ms));
      (async () => {
        await wait(5500); // PTY start + catalogue load (slower under a loaded suite)
        for (const line of input.split('\n')) {
          if (!line) continue;
          child.stdin.write(line + '\n');
          await wait(2500);
        }
      })();
      child.on('close', (code) => { clearTimeout(timer); resolve({ code, stdout, stderr }); });
    });
    try {
      const out = await runRepl([
        'manifest TXT',
        'REPL MANIFEST CONTENT',
        '/manifest',
        '/status',
        '/new',
        '/manifest',
        'set agent MD',
        'REPL AGENTS RULE',
        '/agents show',
        '/agents clear',
        '/agents show',
        '/exit',
        '',
      ].join('\n'));
      assert.equal(out.code, 0, out.stderr);
      const text = out.stdout.replaceAll(/\x1b\[[0-9;]*m/g, '');
      // Box rows wrap inside the terminal width; flatten borders/whitespace
      // when checking the status row text.
      const flatText = text.replaceAll('│', ' ').replaceAll(/\s+/g, ' ');
      assert.match(text, /Paste the manifest\.txt content as your next message/);
      assert.match(text, /manifest\.txt saved for this chat only/);
      assert.match(text, /REPL MANIFEST CONTENT/);
      assert.match(flatText, /manifest\.txt: saved for this chat/);
      // After /new the manifest is gone from the new chat.
      const afterNew = text.slice(text.lastIndexOf('session'));
      assert.match(text, /No manifest\.txt saved for this chat/);
      assert.match(text, /AGENTS\.md saved for this chat only/);
      assert.match(text, /REPL AGENTS RULE/);
      assert.match(text, /AGENTS\.md removed for this chat only/);
      assert.match(text, /No AGENTS\.md saved for this chat/);
      assert.equal(stub.seen.length, 0, 'chat-file commands never call the model');
      assert.ok(afterNew.length > 0);

      // Resume the first chat by id: its manifest comes back.
      const sessionsDir = path.join(home, '.termux-code', 'sessions');
      const sidecar = (await fs.readdir(sessionsDir)).find((f) => f.endsWith('.manifest.txt'));
      assert.ok(sidecar, 'manifest sidecar saved beside the session');
      const id = sidecar.slice(0, -'.manifest.txt'.length);
      const resumed = await runRepl(`/session ${id}\n/manifest\n/exit\n`);
      assert.equal(resumed.code, 0, resumed.stderr);
      const resumedText = resumed.stdout.replaceAll(/\x1b\[[0-9;]*m/g, '');
      assert.match(resumedText.replaceAll('│', ' ').replaceAll(/\s+/g, ' '), /manifest\.txt: saved for this chat/);
      assert.match(resumedText, /REPL MANIFEST CONTENT/);
    } finally {
      await new Promise((resolve) => stub.server.close(resolve));
      await fs.rm(home, { recursive: true, force: true });
    }
  });

});
