/**
 * Round 19 browser tests: evaluate, cookies, storage, network, wait,
 * keypress, select, tabs and back over a fake CDP transport, with a local
 * page fixture served from disk. No live browser or outside network.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { createServer } from 'node:http';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  BROWSER_ACTIONS,
  validateBrowserArgs,
  runBrowser,
  _resetBrowserSession,
} from '../lib/browser.mjs';

const ROOT = '/tmp/tc-r19-browser-root';
const approveYes = async () => true;

async function startLocalPage() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'tc-r19-page-'));
  const file = path.join(dir, 'index.html');
  await fs.writeFile(file, '<!doctype html><html><head><title>Local Fixture</title></head>' +
    '<body><h1>Local fixture</h1><a href="/one">one</a><a href="/two">two</a>' +
    '<select id="color"><option value="light">Light</option><option value="dark">Dark</option></select>' +
    '<button id="go">Go</button></body></html>', 'utf8');
  const server = createServer(async (req, res) => {
    const name = new URL(req.url, 'http://127.0.0.1').pathname === '/second.html' ? 'second.html' : 'index.html';
    let body;
    try {
      body = name === 'second.html'
        ? '<!doctype html><html><head><title>Second Tab</title></head><body>Second page</body></html>'
        : await fs.readFile(file, 'utf8');
    } catch {
      res.writeHead(404); res.end('missing'); return;
    }
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end(body);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  const url = `http://127.0.0.1:${port}/index.html`;
  const secondUrl = `http://127.0.0.1:${port}/second.html`;
  return {
    url, secondUrl, dir,
    close: async () => {
      await new Promise((resolve) => server.close(resolve));
      await fs.rm(dir, { recursive: true, force: true });
    },
  };
}

class FakeWS {
  static instances = [];
  static pageUrl = 'http://127.0.0.1/';
  static secondUrl = 'http://127.0.0.1/second.html';
  static prevUrl = 'http://127.0.0.1/previous.html';
  constructor(url) {
    this.url = url;
    this.readyState = 1;
    this.listeners = {};
    this.sent = [];
    FakeWS.instances.push(this);
    setTimeout(() => this.emit('open', {}), 0);
  }
  addEventListener(name, fn) { (this.listeners[name] ||= []).push(fn); }
  emit(name, ev) { for (const fn of this.listeners[name] || []) fn(ev); }
  reply(id, result) {
    setTimeout(() => this.emit('message', { data: JSON.stringify({ id, result }) }), 0);
  }
  send(str) {
    const msg = JSON.parse(str);
    this.sent.push(msg);
    const e = msg.method === 'Runtime.evaluate' ? String(msg.params.expression || '') : '';
    switch (msg.method) {
      case 'Target.createTarget':
        return this.reply(msg.id, { targetId: 'T1' });
      case 'Target.attachToTarget':
        return this.reply(msg.id, { sessionId: msg.params?.targetId === 'T2' ? 'S2' : 'S1' });
      case 'Target.getTargets':
        return this.reply(msg.id, {
          targetInfos: [
            { targetId: 'T1', type: 'page', title: 'Fixture Page', url: FakeWS.pageUrl },
            { targetId: 'T2', type: 'page', title: 'Second Tab', url: FakeWS.secondUrl },
            { targetId: 'W1', type: 'service_worker', title: '', url: 'http://127.0.0.1/sw.js' },
          ],
        });
      case 'Page.getNavigationHistory':
        return this.reply(msg.id, {
          currentIndex: 1,
          entries: [
            { id: 10, url: FakeWS.prevUrl },
            { id: 11, url: FakeWS.pageUrl },
          ],
        });
      case 'Network.getCookies':
        return this.reply(msg.id, {
          cookies: [
            { name: 'sid', value: 'abc123', domain: '127.0.0.1', path: '/', httpOnly: true, secure: false },
            { name: 'theme', value: 'dark' },
          ],
        });
      case 'Runtime.evaluate': {
        if (e.includes('readyState')) return this.reply(msg.id, { result: { value: 'complete' } });
        if (e.includes('document.title')) return this.reply(msg.id, { result: { value: 'Local Fixture' } });
        if (e.includes('document.cookie')) return this.reply(msg.id, { result: { value: 'theme=dark; sid=abc123' } });
        if (e.includes('Boolean(el)')) return this.reply(msg.id, { result: { value: !e.includes('never') } });
        if (e.includes('el.tagName !== \'SELECT\'')) {
          return this.reply(msg.id, { result: { value: e.includes('#missing') ? 'not-found' : 'dark' } });
        }
        if (e.includes('localStorage') && e.includes('sessionStorage')) {
          return this.reply(msg.id, {
            result: { value: JSON.stringify({ local: { theme: 'dark', lang: 'en' }, session: { step: '2' } }) },
          });
        }
        if (e.includes("getEntriesByType('resource')")) return this.reply(msg.id, { result: { value: [] } });
        if (e === 'document.querySelectorAll("a").length') return this.reply(msg.id, { result: { value: 3 } });
        if (e.includes('history.back()')) return this.reply(msg.id, { result: { value: true } });
        if (e.includes('innerText')) return this.reply(msg.id, { result: { value: 'Local fixture' } });
        return this.reply(msg.id, { result: { value: true } });
      }
      case 'Input.dispatchKeyEvent':
      case 'Page.captureScreenshot':
      case 'Page.navigate':
      case 'Page.navigateToHistoryEntry':
      case 'Page.enable':
      case 'Runtime.enable':
      case 'Network.enable':
        return this.reply(msg.id, msg.method === 'Page.captureScreenshot'
          ? { data: Buffer.from('PNG').toString('base64') } : {});
      default:
        return this.reply(msg.id, {});
    }
  }
  close() { this.readyState = 3; }
  emitEvent(method, params, sessionId = 'S1') {
    this.emit('message', { data: JSON.stringify({ method, params, sessionId }) });
  }
}

function fakeProc() {
  const proc = new EventEmitter();
  proc.stderr = new EventEmitter();
  proc.kill = () => {};
  setTimeout(() => proc.stderr.emit('data', 'DevTools listening on ws://127.0.0.1:9222/devtools/browser/abc\n'), 0);
  return proc;
}

function cdpDeps() {
  FakeWS.instances = [];
  return {
    whichFn: async () => 'chromium',
    WebSocketImpl: FakeWS,
    spawnFn: () => fakeProc(),
    userDataDir: '/tmp/tc-r19-fake-profile',
    writeFileFn: async () => {},
  };
}

function ctx() {
  return { root: ROOT, approve: approveYes };
}

test('round19 browser: new actions validate and reject missing inputs', () => {
  for (const action of ['evaluate', 'cookies', 'storage', 'network', 'wait', 'keypress', 'select', 'tabs', 'back']) {
    assert.ok(BROWSER_ACTIONS.includes(action), `missing action ${action}`);
  }
  assert.match(validateBrowserArgs({ action: 'evaluate' }).error, /needs an expression/);
  assert.match(validateBrowserArgs({ action: 'wait' }).error, /needs a selector/);
  assert.match(validateBrowserArgs({ action: 'keypress' }).error, /needs a key/);
  assert.match(validateBrowserArgs({ action: 'select', selector: '#x' }).error, /needs a value, label\/text, or index/);
  assert.match(validateBrowserArgs({ action: 'storage', kind: 'cookies' }).error, /kind must be/);
  assert.equal(validateBrowserArgs({ action: 'evaluate', expression: '1 + 2' }).action, 'evaluate');
  assert.equal(validateBrowserArgs({ action: 'wait_selector', selector: '#x', timeoutMs: 500 }).action, 'wait');
  assert.equal(validateBrowserArgs({ action: 'wait_selector', selector: '#x', timeoutMs: 500 }).timeoutMs, 500);
  assert.equal(validateBrowserArgs({ action: 'localStorage' }).kind, 'local');
  assert.equal(validateBrowserArgs({ action: 'sessionStorage' }).kind, 'session');
  assert.equal(validateBrowserArgs({ action: 'press_key', key: 'Enter' }).action, 'keypress');
  assert.equal(validateBrowserArgs({ action: 'tab_list' }).action, 'tabs');
});

test('round19 browser: evaluate, cookies and storage read a local page over fake CDP', async (t) => {
  const page = await startLocalPage();
  t.after(async () => { _resetBrowserSession(); await page.close(); });
  _resetBrowserSession();
  FakeWS.pageUrl = page.url;
  FakeWS.secondUrl = page.secondUrl;
  FakeWS.prevUrl = page.prevUrl || page.url;
  const deps = cdpDeps();
  const c = ctx();
  const opened = await runBrowser({ action: 'open', url: page.url }, c, deps);
  assert.ok(opened.includes(`Opened ${page.url}`), opened);
  const evaluated = await runBrowser({ action: 'evaluate', expression: 'document.querySelectorAll("a").length' }, c, deps);
  assert.match(evaluated, /via CDP/i);
  assert.match(evaluated, /\b3\b/);
  const cookies = await runBrowser({ action: 'cookies' }, c, deps);
  assert.match(cookies, /via CDP/i);
  assert.match(cookies, /sid=abc123/);
  assert.match(cookies, /\[httpOnly\]/);
  const storage = await runBrowser({ action: 'storage', kind: 'both' }, c, deps);
  assert.match(storage, /localStorage:/);
  assert.match(storage, /theme = dark/);
  assert.match(storage, /sessionStorage:/);
  assert.match(storage, /step = 2/);
  const local = await runBrowser({ action: 'localStorage' }, c, deps);
  assert.match(local, /theme = dark/);
  assert.doesNotMatch(local, /sessionStorage:/);
  const ws = FakeWS.instances[0];
  assert.ok(ws.sent.some((m) => m.method === 'Runtime.evaluate' && m.params.expression === 'document.querySelectorAll("a").length'));
  assert.ok(ws.sent.some((m) => m.method === 'Storage') === false);
  assert.equal(FakeWS.instances.length, 1, 'session is reused');
});

test('round19 browser: network log captures CDP events and can be cleared', async (t) => {
  const page = await startLocalPage();
  t.after(async () => { _resetBrowserSession(); await page.close(); });
  _resetBrowserSession();
  FakeWS.pageUrl = page.url;
  FakeWS.secondUrl = page.secondUrl;
  const deps = cdpDeps();
  const c = ctx();
  await runBrowser({ action: 'open', url: page.url }, c, deps);
  const ws = FakeWS.instances[0];
  ws.emitEvent('Network.requestWillBeSent', {
    requestId: 'r1', type: 'Document', request: { method: 'GET', url: page.url },
  });
  ws.emitEvent('Network.responseReceived', {
    requestId: 'r1', type: 'Document',
    response: { status: 200, statusText: 'OK', mimeType: 'text/html', url: page.url },
  });
  ws.emitEvent('Network.requestWillBeSent', {
    requestId: 'r2', type: 'Script', request: { method: 'GET', url: `${page.url}/app.js` },
  });
  ws.emitEvent('Network.loadingFailed', { requestId: 'r2', errorText: 'net::ERR_ABORTED' });
  const log = await runBrowser({ action: 'network' }, c, deps);
  assert.match(log, /Network log on .* \(via CDP\)/i);
  assert.match(log, /GET 200 OK .*index\.html \[Document\]/);
  assert.match(log, /GET net::ERR_ABORTED .*app\.js \[Script\]/);
  const cleared = await runBrowser({ action: 'network', clear: true }, c, deps);
  assert.match(cleared, /index\.html/);
  const empty = await runBrowser({ action: 'network' }, c, deps);
  assert.match(empty, /No network requests captured yet/);
  assert.match(empty, /via CDP/i);
});

test('round19 browser: wait, keypress and select option act on the live page', async (t) => {
  const page = await startLocalPage();
  t.after(async () => { _resetBrowserSession(); await page.close(); });
  _resetBrowserSession();
  FakeWS.pageUrl = page.url;
  FakeWS.secondUrl = page.secondUrl;
  const deps = cdpDeps();
  const c = ctx();
  await runBrowser({ action: 'open', url: page.url }, c, deps);
  const appeared = await runBrowser({ action: 'wait', selector: '#ready', timeoutMs: 500 }, c, deps);
  assert.match(appeared, /Selector #ready appeared/);
  assert.match(appeared, /via CDP/i);
  const timedOut = await runBrowser({ action: 'wait', selector: '#never', timeoutMs: 60 }, c, deps);
  assert.match(timedOut, /Timed out after 60ms waiting for #never/);
  const pressed = await runBrowser({ action: 'keypress', key: 'Enter' }, c, deps);
  assert.match(pressed, /Pressed Enter .*via CDP/i);
  const ws = FakeWS.instances[0];
  const keyEvents = ws.sent.filter((m) => m.method === 'Input.dispatchKeyEvent');
  assert.equal(keyEvents.length, 2, 'keyDown and keyUp');
  assert.equal(keyEvents[0].params.type, 'keyDown');
  assert.equal(keyEvents[0].params.key, 'Enter');
  assert.equal(keyEvents[0].params.code, 'Enter');
  assert.equal(keyEvents[0].params.windowsVirtualKeyCode, 13);
  assert.equal(keyEvents[1].params.type, 'keyUp');
  const selected = await runBrowser({ action: 'select', selector: '#color', value: 'dark' }, c, deps);
  assert.match(selected, /Selected dark/);
  assert.match(selected, /#color/);
  assert.match(selected, /via CDP/i);
  const expr = ws.sent.filter((m) => m.method === 'Runtime.evaluate').map((m) => m.params.expression).join('\n');
  assert.ok(expr.includes('"#color"'), 'select expression carries the selector');
  assert.ok(expr.includes('el.tagName !== \'SELECT\''), 'select uses the DOM select helper');
  const byLabel = await runBrowser({ action: 'select_option', selector: '#color', label: 'Dark' }, c, deps);
  assert.match(byLabel, /Selected Dark/);
  const missing = await runBrowser({ action: 'select', selector: '#missing', value: 'dark' }, c, deps);
  assert.match(missing, /No element matched #missing/);
});

test('round19 browser: tabs list/switch and back report the CDP target and history', async (t) => {
  const page = await startLocalPage();
  t.after(async () => { _resetBrowserSession(); await page.close(); });
  _resetBrowserSession();
  FakeWS.pageUrl = page.url;
  FakeWS.secondUrl = page.secondUrl;
  FakeWS.prevUrl = `${page.url}?previous`;
  const deps = cdpDeps();
  const c = ctx();
  await runBrowser({ action: 'open', url: page.url }, c, deps);
  const listed = await runBrowser({ action: 'tabs' }, c, deps);
  assert.match(listed, /Tabs \(via CDP\)/);
  assert.match(listed, /1\. Fixture Page .*\[current\]/);
  assert.match(listed, /2\. Second Tab/);
  assert.doesNotMatch(listed, /service_worker|sw\.js/, 'only page targets are listed');
  const switched = await runBrowser({ action: 'tabs', tab: 2 }, c, deps);
  assert.match(switched, /Switched to tab 2: Second Tab/);
  assert.match(switched, /via CDP/i);
  const listedAgain = await runBrowser({ action: 'tabs' }, c, deps);
  assert.match(listedAgain, /2\. Second Tab .*\[current\]/);
  const ws = FakeWS.instances[0];
  assert.ok(ws.sent.some((m) => m.method === 'Target.attachToTarget' && m.params.targetId === 'T2'));
  const afterSwitch = await runBrowser({ action: 'evaluate', expression: '1 + 2' }, c, deps);
  assert.match(afterSwitch, /via CDP/i);
  const lastEval = [...ws.sent].reverse().find((m) => m.method === 'Runtime.evaluate');
  assert.equal(lastEval.sessionId, 'S2', 'evaluate runs in the switched tab session');
  const back = await runBrowser({ action: 'back' }, c, deps);
  assert.match(back, /Went back to /);
  assert.match(back, /via CDP/i);
  assert.ok(ws.sent.some((m) => m.method === 'Page.navigateToHistoryEntry' && m.params.entryId === 10));
  const noMatch = await runBrowser({ action: 'tabs', tab: 99 }, c, deps);
  assert.match(noMatch, /No tab matched that choice/);
});

test('round19 browser: new actions fall back honestly without CDP or Chromium', async (t) => {
  _resetBrowserSession();
  t.after(() => _resetBrowserSession());
  const noChrome = await runBrowser({ action: 'evaluate', expression: '1 + 1' }, ctx(), {
    whichFn: async () => null,
  });
  assert.match(noChrome, /needs the real browser/);
  assert.match(noChrome, /pkg install -y chromium/);
  const oneShot = await runBrowser({ action: 'cookies' }, ctx(), {
    whichFn: async () => 'chromium',
    WebSocketImpl: null,
    execFileFn: async () => ({ stdout: '', stderr: '' }),
  });
  assert.match(oneShot, /needs the live browser session \(CDP\)/);
  assert.match(oneShot, /only open, read and screenshot work in one-shot mode/);
});
