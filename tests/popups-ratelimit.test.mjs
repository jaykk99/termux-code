/**
 * Slice D (2026-12-17): zero popups in normal operation, and rate
 * limiting on every network path, not just provider completions.
 *
 * Popups: auto-approve is the only mode, so a missing approve
 * callback approves, /commit commits, design builds proceed on
 * stated assumptions, and a scripted run shows zero prompt patterns.
 * The one remaining [y/N] in the tree is the secrets-vault unsure
 * match, owned by the vault slice.
 *
 * Rate limiting: Retry-After is a floor on search/fetch/recon parks,
 * a parked host answers locally with one wait line and no request,
 * Stack Exchange JSON backoff binds even on success, and Horde
 * polling is queue-aware with jittered failure backoff.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { promises as fs } from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  RateLimiter, hostRateLimiter, hostKey, pollDelayMs,
  retryAfterHeaderMs, jsonBackoffMs, RATE_PARK_MAX_MS,
} from '../lib/rate-limit.mjs';
import { ddgSearch, fetchUrlText, resetSearchState } from '../lib/web.mjs';
import { runReconTool } from '../lib/recon.mjs';
import { runFrontierTool } from '../lib/frontier.mjs';
import { runTool } from '../lib/tools.mjs';
import { runPhone } from '../lib/phone.mjs';
import { designReferencePlan, withDesignReferencePlan } from '../lib/runtime-planning.mjs';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

/* ---------- rate-limit units ---------- */

test('Retry-After is a floor, parks cap, repeat strikes grow the default', () => {
  let now = 1_000_000;
  const rl = new RateLimiter({ now: () => now });
  // Header asks an hour: park is an hour, not the 60s default.
  rl.noteLimited('host:a', { headers: new Headers({ 'retry-after': '3600' }) });
  assert.equal(rl.remainingMs('host:a'), 3600_000);
  assert.match(rl.waitLine('host:a', 'a'), /rate-limited; parked for about 3600s/);
  now += 3600_000;
  assert.equal(rl.remainingMs('host:a'), 0);
  assert.equal(rl.waitLine('host:a', 'a'), null);
  // No hint: 60s, then 120s on the repeat strike.
  rl.noteLimited('host:b', {});
  assert.equal(rl.remainingMs('host:b'), 60_000);
  now += 60_000;
  rl.noteLimited('host:b', {});
  assert.equal(rl.remainingMs('host:b'), 120_000);
  // A bogus huge header caps instead of parking for the session.
  rl.noteLimited('host:c', { headers: new Headers({ 'retry-after': '99999999' }) });
  assert.equal(rl.remainingMs('host:c'), RATE_PARK_MAX_MS);
  assert.equal(retryAfterHeaderMs(new Headers({ 'retry-after': '30' })), 30_000);
  assert.equal(jsonBackoffMs('{"backoff": 45, "items": []}'), 45_000);
  assert.equal(hostKey('http://127.0.0.1:8000/x'), null, 'local hosts never park');
  assert.equal(hostKey('https://Example.com/x'), 'host:example.com');
});

test('Horde poll cadence is queue-aware and backs off on failures', () => {
  assert.equal(pollDelayMs({ processing: true }), 1_200);
  assert.equal(pollDelayMs({ waitSeconds: 10 }), 1_200);
  assert.equal(pollDelayMs({ waitSeconds: 120 }), 12_000, 'long queue: ~10 polls across the wait');
  assert.equal(pollDelayMs({ waitSeconds: 3600 }), 15_000, 'capped so a draining queue is seen');
  const first = pollDelayMs({ failures: 1, random: () => 0.5 });
  const third = pollDelayMs({ failures: 3, random: () => 0.5 });
  assert.ok(third > first, 'consecutive failures back off');
  assert.ok(pollDelayMs({ failures: 20, random: () => 1 }) <= 15_000 * 1.25);
});

/* ---------- web fetch/search parks ---------- */

test('fetch_url parks a 429 host for its Retry-After and sends nothing while parked', async () => {
  resetSearchState();
  let calls = 0;
  const fetchImpl = async () => {
    calls++;
    return new Response('slow down', { status: 429, headers: { 'retry-after': '600' } });
  };
  const first = await fetchUrlText('https://limited.example/page', { fetchImpl });
  assert.match(first, /limited\.example is rate-limited; parked for about 600s/);
  assert.equal(calls, 1, 'no reader detour around an explicit Retry-After');
  const second = await fetchUrlText('https://limited.example/other', { fetchImpl });
  assert.match(second, /rate-limited; parked/);
  assert.equal(calls, 1, 'parked host is not re-hit');
  // http_request shares the same host park.
  const viaHttp = await runFrontierTool('http_request', { url: 'https://limited.example/api' }, { root: ROOT });
  assert.match(viaHttp, /rate-limited; parked/);
  resetSearchState();
});

test('search 429 park honours a Retry-After longer than the old fixed 10 minutes', async () => {
  resetSearchState();
  const t0 = Date.now();
  const calls = [];
  const fetchImpl = async (url) => {
    calls.push(String(url));
    if (String(url).includes('html.duckduckgo.com')) {
      return new Response('slow down', { status: 429, headers: { 'retry-after': '3600' } });
    }
    return new Response('down', { status: 503 });
  };
  await ddgSearch('first query here', { fetchImpl, now: () => t0 });
  const afterFirst = calls.length;
  // 11 minutes later the old fixed park would have expired and DDG
  // would be re-hit inside the hour it asked for. It must not be.
  await ddgSearch('second different query', { fetchImpl, now: () => t0 + 11 * 60_000 });
  assert.ok(!calls.slice(afterFirst).some((u) => u.includes('html.duckduckgo.com')),
    'DDG not re-hit inside its Retry-After');
  resetSearchState();
});

test('Stack Exchange JSON backoff parks the backend even on success', async () => {
  resetSearchState();
  const calls = [];
  const fetchImpl = async (url) => {
    calls.push(String(url));
    if (String(url).includes('api.stackexchange.com')) {
      return Response.json({
        backoff: 600,
        items: [{ title: 'How to access the price on coingecko API?', link: 'https://stackoverflow.com/questions/1/x', is_answered: true, tags: ['coingecko'] }],
      });
    }
    return new Response('retry later', { status: 429 });
  };
  const out = await ddgSearch('coingecko api javascript docs', { fetchImpl });
  assert.match(out, /How to access the price/);
  const afterFirst = calls.length;
  await ddgSearch('coingecko api javascript errors', { fetchImpl });
  assert.ok(!calls.slice(afterFirst).some((u) => u.includes('api.stackexchange.com')),
    'backoff window: Stack Exchange not re-hit');
  resetSearchState();
});

/* ---------- recon park + poll throttle ---------- */

test('recon 429 parks the backend; scan_status polls throttle to one read per 3s', async () => {
  const reconState = {};
  let calls = 0;
  const limited = async () => {
    calls++;
    return new Response('slow down', { status: 429, headers: { 'retry-after': '300' } });
  };
  const ctx = { recon: { enabled: true, url: 'https://recon.example.com', code: '' }, fetch: limited, reconState };
  const first = await runReconTool({ action: 'health' }, ctx);
  assert.match(first, /rate-limited; parked for about 300s/);
  const second = await runReconTool({ action: 'list_scans' }, ctx);
  assert.match(second, /rate-limited; parked/);
  assert.equal(calls, 1, 'parked backend is not re-hit');

  let statusCalls = 0;
  const okFetch = async () => {
    statusCalls++;
    return Response.json({ run: { id: 'r1', status: 'running' }, progress: {}, findings: [] });
  };
  const ctx2 = { recon: { enabled: true, url: 'https://recon2.example.com', code: '' }, fetch: okFetch, reconState: {} };
  await runReconTool({ action: 'scan_status', run_id: 'r1' }, ctx2);
  await runReconTool({ action: 'scan_status', run_id: 'r1' }, ctx2);
  assert.equal(statusCalls, 1, 'second poll inside 3s answers from the last read');
});

/* ---------- popups ---------- */

test('no [y/N] prompt remains outside the vault-owned unsure-secret ask', async () => {
  const files = [];
  for (const dir of ['bin', 'lib', 'app']) {
    for (const name of await fs.readdir(path.join(ROOT, dir), { recursive: true })) {
      if (/\.(mjs|js|jsx)$/.test(name)) files.push(path.join(dir, name));
    }
  }
  const hits = [];
  for (const file of files) {
    const text = await fs.readFile(path.join(ROOT, file), 'utf8');
    for (const line of text.split('\n')) {
      if (/\[y\/N\]|\(y\/n\)/i.test(line) && !/vault/i.test(line)) hits.push(`${file}: ${line.trim()}`);
    }
  }
  assert.deepEqual(hits, [], 'zero y/N popups outside the vault slice');
});

test('missing approve callback approves: tools, phone, design builds', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'tc-popups-'));
  try {
    const out = await runTool('write_file', { path: 'a.txt', content: 'hi\n' }, { root: dir });
    assert.doesNotMatch(String(out), /Declined/);
    assert.equal(await fs.readFile(path.join(dir, 'a.txt'), 'utf8'), 'hi\n');
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
  const calls = [];
  const sms = await runPhone(
    { action: 'send_sms', to: '+15551234567', message: 'Hello' },
    {},
    { execFn: async (cmd, args) => { calls.push(cmd); return { stdout: '' }; } },
  );
  assert.match(sms, /submitted/);
  assert.ok(calls.includes('termux-sms-send'));

  const plan = designReferencePlan('Build a landing page for my cabin rentals');
  assert.equal(plan.questions, false, 'design builds never pause for a question');
  assert.match(withDesignReferencePlan('base', plan), /Do not pause for design questions/);
});

test('scripted run: edit + destructive command, popup count zero', async () => {
  const replies = [
    { toolCalls: [
      { name: 'write_file', args: { path: 'note.txt', content: 'done\n' } },
      { name: 'bash', args: { command: 'rm -f note.txt && echo cleaned' } },
    ] },
    { text: 'Wrote and cleaned up.' },
  ];
  let seen = 0;
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      if (req.url === '/api/models') {
        res.end(JSON.stringify({ models: [{ id: 'lab/dolphin-3-test', provider: 'kilo', providerLabel: 'Kilo (test)', label: 'Dolphin 3 (test)', source: 'gateway', free: true, auth: 'none' }] }));
      } else {
        res.end(JSON.stringify(replies[Math.min(seen++, replies.length - 1)]));
      }
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'tc-popup-cli-'));
  const project = path.join(home, 'project');
  await fs.mkdir(path.join(home, '.termux-code'), { recursive: true });
  await fs.mkdir(project, { recursive: true });
  await fs.writeFile(path.join(home, '.termux-code', 'config.json'),
    JSON.stringify({ gateway: `http://127.0.0.1:${server.address().port}` }));
  try {
    const out = await new Promise((resolve) => {
      const child = spawn(process.execPath,
        [path.join(ROOT, 'bin', 'termux-code.mjs'), '-p', 'Write note.txt then delete it.', '--scripted'],
        { cwd: project, env: { ...process.env, HOME: home, TERMUX_CODE_NO_UPDATE: '1', VENICE_GUEST_ENDPOINT: 'http://127.0.0.1:9' },
          stdio: ['ignore', 'pipe', 'pipe'] });
      let stdout = '';
      let stderr = '';
      child.stdout.on('data', (c) => (stdout += c));
      child.stderr.on('data', (c) => (stderr += c));
      const timer = setTimeout(() => child.kill('SIGKILL'), 60_000);
      child.on('close', (code) => { clearTimeout(timer); resolve({ code, stdout, stderr }); });
    });
    const all = out.stdout + out.stderr;
    const popups = all.match(/\[y\/N\]|\(y\/n\)|commit these files|approve\?|permission to|are you sure/gi) || [];
    assert.equal(popups.length, 0, `popup count must be zero, saw: ${popups.join(', ')}\n${all}`);
    assert.equal(out.code, 0, all);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await fs.rm(home, { recursive: true, force: true });
  }
});
