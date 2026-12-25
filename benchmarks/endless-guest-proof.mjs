/**
 * Local proof for the endless venice-guest route (2026-12-25).
 *
 * Runs the real Worker core behind a local HTTP server with a fake browser
 * (each browser session caps at 8 prompts, like the old ~15-prompt ceiling):
 * 1. 30 plain prompts in a row through HTTP, printing the switch lines.
 * 2. The real keyless termux-code CLI one-shot task writing 20 files through
 *    the same endpoint with a strict venice-guest model pin, going past the
 *    old limit and completing.
 *
 * No live Worker, network provider, or guest credit is touched.
 */
import fs from 'node:fs';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { mkdtemp, mkdir, readdir, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createVeniceGuestCore } from '../workers/venice-guest/src/core.js';
import { MODELS, WORKER_TIMING } from '../workers/venice-guest/src/helpers.js';
import { guestSwitchLine } from '../lib/venice-guest.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const labelOf = (id) => MODELS.find((m) => m.id === id)?.label || id;
const printSwitch = (s) => {
  const line = guestSwitchLine({ fromLabel: labelOf(s.from), toLabel: labelOf(s.to) });
  console.log(line || `venice guest capped; switching to ${labelOf(s.to)} on a fresh browser session`);
};

function makeFakeBrowserFactory({ cap = 8, replyFor = null } = {}) {
  const factory = { launches: 0, totalPrompts: 0, sessions: [], replyFor, taskMode: false };
  const textareaProto = {};
  Object.defineProperty(textareaProto, 'value', {
    configurable: true,
    get() { return this._value ?? ''; },
    set(value) { this._value = value; },
  });
  const inputProto = {};
  Object.defineProperty(inputProto, 'value', {
    configurable: true,
    get() { return this._value ?? ''; },
    set(value) { this._value = value; },
  });
  const fakeWindow = {
    HTMLTextAreaElement: { prototype: textareaProto },
    HTMLInputElement: { prototype: inputProto },
  };

  function makePage(session) {
    const page = { closed: false, isClassic: false, dialogOpen: false, searchOpen: false, selectedModel: null, prompt: '', reply: '', bodyText: '', session };
    const textarea = Object.assign(Object.create(textareaProto), {
      tagName: 'TEXTAREA', children: [], dispatchEvent() {}, focus() {}, click() {}, closest() { return null; },
    });
    const autoLeaf = { children: [], textContent: 'Auto', closest(sel) { return sel === 'button' ? autoButton : null; } };
    const autoButton = { tagName: 'BUTTON', children: [], textContent: 'Auto', innerText: 'Auto', closest() { return null; },
      click() { page.dialogOpen = true; } };
    const searchButton = { tagName: 'BUTTON', children: [], textContent: 'Search models', innerText: 'Search models', closest() { return null; }, click() { page.searchOpen = true; } };
    const searchInput = Object.assign(Object.create(inputProto), {
      tagName: 'INPUT', children: [], placeholder: 'Search models', dispatchEvent() {}, closest() { return null; },
    });
    const dialog = { children: [], closest() { return null; } };
    const dialogRows = MODELS.map((model) => {
      const row = { tagName: 'DIV', role: 'radio', children: [], textContent: model.label,
        closest(sel) { return /role=radio|button/.test(sel) ? row : (/dialog/.test(sel) ? dialog : null); },
        click() { page.selectedModel = model; page.dialogOpen = false; } };
      const paragraph = { children: [], textContent: model.label, title: model.label,
        getAttribute(name) { return name === 'title' ? model.label : null; },
        closest(sel) { return sel.includes('role=radio') || sel.includes('button') ? row : (sel.includes('dialog') ? dialog : null); } };
      return { row, paragraph };
    });
    const selectedButton = () => page.selectedModel ? {
      tagName: 'BUTTON', children: [], textContent: page.selectedModel.label,
      innerText: page.selectedModel.label, closest() { return null; },
    } : null;
    const allElements = () => [
      textarea, autoLeaf, autoButton, searchButton, searchInput,
      ...(page.dialogOpen ? dialogRows.flatMap((r) => [r.paragraph, r.row]) : []),
      ...(selectedButton() ? [selectedButton()] : []),
    ];
    const makeDocument = () => ({
      body: { get innerText() { return page.bodyText; } },
      querySelector(sel) { return sel === 'textarea' ? textarea : (sel === 'input' ? searchInput : null); },
      querySelectorAll(sel) {
        if (sel === 'textarea') return [textarea];
        if (sel === 'input') return [searchInput];
        if (sel === 'button') {
          const list = [autoButton, searchButton];
          const selBtn = selectedButton();
          if (selBtn) list.push(selBtn);
          return list;
        }
        if (sel.includes('dialog') && sel.includes('p')) return page.dialogOpen ? dialogRows.map((r) => r.paragraph) : [];
        return allElements();
      },
    });
    function refreshBody() {
      if (!page.reply && session.used >= session.cap) { page.bodyText = 'Daily limit reached. Come back tomorrow.'; return; }
      if (!page.reply) { page.bodyText = page.isClassic ? `${page.selectedModel?.label || ''}\nAuto\n` : 'Auto\n'; return; }
      page.bodyText = page.isClassic
        ? `${page.prompt}\n\n${page.selectedModel?.label || ''}\n\n0.10s\n\nThought Process\n\n${page.reply}\n\nGet Pro Access`
        : `${page.prompt}\n\n${page.reply}`;
    }
    function send() {
      const prompt = textarea.value || '';
      if (session.used >= session.cap) { page.bodyText = 'Daily limit reached. Come back tomorrow.'; return; }
      session.used += 1;
      factory.totalPrompts += 1;
      page.prompt = prompt;
      const reply = factory.replyFor ? factory.replyFor({ prompt, page, session, index: factory.totalPrompts }) : `PONG ${session.used}`;
      page.reply = String(reply ?? '');
      if (process.env.DEBUG_EG && factory.taskMode) console.error('TASK_SEND', factory.totalPrompts, 'reply=', page.reply.slice(0, 140), 'promptEnd=', prompt.slice(-120).replace(/\n/g, ' '));
      refreshBody();
    }
    Object.assign(page, {
      async setViewport() {}, async setUserAgent() {},
      async goto(url) {
        page.isClassic = Boolean(url && url.includes('/classic'));
        page.dialogOpen = false; page.selectedModel = null; page.prompt = ''; page.reply = '';
        refreshBody();
      },
      async evaluate(fn, arg) { globalThis.document = makeDocument(); globalThis.window = fakeWindow; return fn(arg); },
      async waitForFunction(fn, _opts, arg) {
        try { globalThis.document = makeDocument(); globalThis.window = fakeWindow; return Boolean(fn(arg)); } catch { return false; }
      },
      async $(sel) { return sel === 'textarea' ? textarea : null; },
      keyboard: { async press(key) { if (key === 'Enter') send(); } },
      isClosed() { return page.closed; },
      async close() { page.closed = true; },
    });
    return page;
  }

  factory.launchBrowser = async () => {
    factory.launches += 1;
    const session = { id: factory.launches, used: 0, cap };
    factory.sessions.push(session);
    let closed = false;
    let page = null;
    return {
      async newPage() { page = makePage(session); return page; },
      async close() { closed = true; if (page) page.closed = true; },
      isConnected() { return !closed; },
    };
  };
  return factory;
}

function fastTiming() {
  return { ...WORKER_TIMING, bootWaitMs: 100, replyWaitMs: 1000, pollMs: 1, stablePolls: 2,
    replyRetries: 0, retryDelayMs: 1, sessionIdleMs: 600000 };
}

async function main() {
  const workspace = await mkdtemp(path.join(os.tmpdir(), 'endless-guest-proof-'));
  const home = path.join(workspace, 'home');
  await mkdir(home, { recursive: true });
  const taskDir = path.join(workspace, 'task');
  await mkdir(taskDir, { recursive: true });

  const factory = makeFakeBrowserFactory({
    cap: 8,
    replyFor: ({ prompt }) => {
      // Agent page prompts contain the tool loop; a plain prompt does not.
      if (!prompt.includes('TOOL RESULTS') && !prompt.includes('Tool result') && !prompt.includes('tool_result')) {
        const m = prompt.match(/plain prompt (\d+)/);
        return `PONG ${m ? m[1] : ''}`.trim();
      }
      return null;
    },
  });
  // For the agent task, write one file per tool round from the real disk
  // state, then give the final answer after all 20 files exist.
  let taskMode = false;
  let ranTests = false;
  const baseReply = factory.replyFor;
  factory.replyFor = (ctx) => {
    if (!taskMode) return baseReply(ctx);
    const nums = [];
    // readdirSync is imported lazily to stay compact
    for (const f of fs.readdirSync(taskDir)) {
      const m = /^file(\d{2})\.txt$/.exec(f);
      if (m) nums.push(Number(m[1]));
    }
    const next = Array.from({ length: 20 }, (_, i) => i + 1).find((n) => !nums.includes(n));
    if (next) {
      const name = `file${String(next).padStart(2, '0')}.txt`;
      return `<tool_call>{"name":"write_file","args":{"path":${JSON.stringify(name)},"content":${JSON.stringify(`endless guest proof ${next}\n`)}}}</tool_call>`;
    }
    const has = (f) => fs.existsSync(path.join(taskDir, f));
    if (!has('test.mjs')) {
      const testSrc = `import test from 'node:test';\nimport assert from 'node:assert/strict';\nimport { readFileSync } from 'node:fs';\nfor (let i = 1; i <= 20; i += 1) {\n  test('file ' + i + ' exists', () => {\n    const name = 'file' + String(i).padStart(2, '0') + '.txt';\n    assert.match(readFileSync(name, 'utf8'), new RegExp(String(i)));\n  });\n}\n`;
      return `<tool_call>{"name":"write_file","args":{"path":"test.mjs","content":${JSON.stringify(testSrc)}}}</tool_call>`;
    }
    if (!has('package.json')) {
      return `<tool_call>{"name":"write_file","args":{"path":"package.json","content":"{\\"type\\":\\"module\\",\\"scripts\\":{\\"test\\":\\"node --test\\"}}\\n"}}</tool_call>`;
    }
    if (!ranTests) {
      ranTests = true;
      return '<tool_call>{"name":"run_tests","args":{}}</tool_call>';
    }
    return 'DONE: all 20 files were written, package.json and test.mjs were added, and run_tests passed through the endless venice-guest endpoint.';
  };

  const core = createVeniceGuestCore({ launchBrowser: factory.launchBrowser, timing: fastTiming(), sleep: async () => {} });
  const server = http.createServer(async (req, res) => {
    try {
      if (req.method === 'GET') {
        const out = await core.fetch(new Request('https://venice-guest.local/', { method: 'GET' }), {});
        res.writeHead(out.status, { 'content-type': 'application/json' });
        res.end(await out.text());
        return;
      }
      let body = '';
      for await (const chunk of req) body += chunk;
      const out = await core.fetch(new Request('https://venice-guest.local/', { method: 'POST',
        headers: { 'content-type': 'application/json' }, body }), {});
      const text = await out.text();
      if (process.env.DEBUG_EG) console.error('SERVER_POST', body.slice(0, 180).replace(/\n/g, ' '), '=>', text.slice(0, 300).replace(/\n/g, ' '));
      res.writeHead(out.status, { 'content-type': 'application/json' });
      res.end(text);
    } catch (e) {
      if (process.env.DEBUG_EG) console.error('SERVER_ERR', e?.stack || e);
      res.writeHead(500, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ ok: false, error: String(e?.message || e) }));
    }
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const url = `http://127.0.0.1:${port}`;
  console.log(`local endless venice-guest endpoint: ${url}`);

  console.log('\n== 30 plain prompts through HTTP ==');
  let okCount = 0;
  let switchCount = 0;
  for (let i = 1; i <= 30; i += 1) {
    const res = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ prompt: `plain prompt ${i}` }) });
    const data = await res.json();
    if (!data.ok) throw new Error(`prompt ${i} stopped: ${JSON.stringify(data)}`);
    okCount += 1;
    for (const s of data.switches || []) { switchCount += 1; printSwitch(s); }
    console.log(`prompt ${i}: ok model=${data.model} text=${JSON.stringify(String(data.text).slice(0, 40))}`);
  }
  console.log(`plain run: ${okCount}/30 ok, ${switchCount} switches, browser launches=${factory.launches}, total page prompts=${factory.totalPrompts}`);

  console.log('\n== termux-code one-shot multi-file task (20 files, strict guest pin) ==');
  taskMode = true;
  factory.taskMode = true;
  const beforePrompts = factory.totalPrompts;
  const beforeLaunches = factory.launches;
  const args = [
    path.join(ROOT, 'bin/termux-code.mjs'),
    '--no-update-check', '--no-commit', '--scripted',
    '--model', 'venice-guest/deepseek-v4-1-flash-uncensored',
    '-C', taskDir,
    '-p', 'Create 20 small files named file01.txt through file20.txt in the current folder, each containing its number. Write every file with write_file, then reply DONE.',
  ];
  const child = spawn(process.execPath, args, {
    cwd: ROOT,
    env: {
      ...process.env, HOME: home, NO_COLOR: '1',
      VENICE_GUEST_ENDPOINT: url,
      VENICE_GUEST_STATE_FILE: path.join(home, 'venice-guest.json'),
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let out = '';
  let err = '';
  child.stdout.on('data', (d) => { out += d; });
  child.stderr.on('data', (d) => { err += d; });
  const timer = setTimeout(() => child.kill('SIGKILL'), 45000);
  const code = await new Promise((resolve) => child.on('close', resolve));
  clearTimeout(timer);
  const combined = out + err;
  const switchLines = combined.split('\n').map((l) => l.trim()).filter((l) => /switching to .*fresh browser session/i.test(l));
  const interesting = combined.split('\n').filter((l) => /switching|Done:|Not done yet:|Next:|Changed:|DONE:|Stopping here|answer|provider/i.test(l));
  console.log(interesting.slice(-40).join('\n'));
  if (err.trim()) console.log('STDERR:\n' + err.trim().slice(-2500));
  const files = (await readdir(taskDir)).filter((f) => /^file\d{2}\.txt$/.test(f)).sort();
  const promptsUsed = factory.totalPrompts - beforePrompts;
  const launchesUsed = factory.launches - beforeLaunches;
  console.log(`task exit=${code}, files written=${files.length}, page prompts=${promptsUsed}, browser launches=${launchesUsed}`);
  console.log(`switch lines in output=${switchLines.length}`);
  for (const l of switchLines) console.log('  ' + l);
  if (code !== 0) throw new Error(`termux-code exited ${code}`);
  if (files.length !== 20) throw new Error(`expected 20 files, got ${files.length}: ${files.join(', ')}`);
  if (promptsUsed < 21) throw new Error(`task used only ${promptsUsed} prompts (expected > 15)`);

  server.close();
  await rm(workspace, { recursive: true, force: true });
  console.log('\nPROOF OK');
}

main().catch((e) => { console.error('PROOF FAILED:', e); process.exit(1); });
