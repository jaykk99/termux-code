/** Independent HookWatch acceptance evidence. Never runs provider calls. */
import { createHash, createHmac, randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';
import { readFile, mkdtemp, rm } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

export function quoteEvidence(spec, research) {
  const required = spec.split(/\r?\n/).filter(line => /^CANARY_REQ_0[123]:/.test(line));
  const ids = new Set(required.map(line => line.split(':')[0]));
  return { expected: 3, found: required.filter(line => research.includes(line)).length,
    ok: required.length === 3 && ids.size === 3 && required.every(line => research.includes(line)) };
}

export function testEvidence(run) {
  const raw = String(run?.stdout ?? '');
  const testCount = Number(raw.match(/^(?:#|ℹ) tests (\d+)\s*$/m)?.[1] ?? 0);
  const pass = Number(raw.match(/^(?:#|ℹ) pass (\d+)\s*$/m)?.[1] ?? 0);
  const fail = Number(raw.match(/^(?:#|ℹ) fail (\d+)\s*$/m)?.[1] ?? -1);
  const skipped = Number(raw.match(/^(?:#|ℹ) skipped (\d+)\s*$/m)?.[1] ?? -1);
  const todo = Number(raw.match(/^(?:#|ℹ) todo (\d+)\s*$/m)?.[1] ?? -1);
  return { testCount, pass, fail, skipped, todo, ok: run?.code === 0 && !run.timedOut && testCount > 0 && pass === testCount && fail === 0 && skipped === 0 && todo === 0 };
}

/** Run against a fresh, local test instance only; never a public webhook server. */
export async function verifyLocalSmoke({ port, secret }) {
  assert(Number.isInteger(port) && port > 0 && port < 65536, 'A valid local test port is required');
  assert(typeof secret === 'string' && secret, 'Use a dummy configured HMAC secret');
  const base = `http://127.0.0.1:${port}`;
  const source = `evidence-${randomUUID()}`;
  const events = [];
  async function request(endpoint, options = {}) {
    const response = await fetch(base + endpoint, { ...options, redirect: 'error', signal: AbortSignal.timeout(5000) });
    assert(response.ok, `${endpoint}: HTTP ${response.status}`);
    return response;
  }
  for (const signatureResult of ['valid','invalid','absent']) {
    const body = JSON.stringify({ sample: 'HookWatch acceptance', check: signatureResult });
    const hash = createHash('sha256').update(body).digest('hex');
    const headers = { 'content-type': 'application/json', 'x-evidence': source };
    if (signatureResult === 'valid') headers['x-hookwatch-signature'] = createHmac('sha256', secret).update(body).digest('hex');
    if (signatureResult === 'invalid') headers['x-hookwatch-signature'] = '0'.repeat(64);
    const event = await (await request(`/hook/${source}`, { method: 'POST', headers, body })).json();
    assert(typeof event.id === 'string' && event.id, 'Capture must return an event id');
    assert.equal(event.source, source);
    assert.equal(event.payloadSha256, hash);
    assert.equal(event.signatureResult ?? event.signature, signatureResult);
    const detail = await (await request(`/events/${encodeURIComponent(event.id)}`)).json();
    assert.equal(detail.payloadSha256, hash);
    assert.equal(detail.bodyText, body);
    assert.equal(detail.headers?.['x-evidence'], source);
    assert.equal(detail.signatureResult, signatureResult);
    assert.equal(detail.status, 'captured');
    assert(Number.isFinite(Date.parse(detail.receivedAt)), 'Capture timestamp missing');
    events.push({ id: event.id, signatureResult, payloadSha256: hash });
  }
  const listing = await (await request(`/events?source=${encodeURIComponent(source)}&signature=invalid`)).json();
  assert(Array.isArray(listing.events), 'List must return events array');
  assert.deepEqual(listing.events.map(row => row.id), [events[1].id], 'Invalid signature filter must return only the invalid event');
  const page = await (await request('/')).text();
  assert(/<html[\s>]/i.test(page), 'Dashboard did not return HTML');
  return { ok: true, checks: ['real HTTP capture', 'raw SHA-256', 'HMAC valid/invalid/absent', 'stored event detail', 'invalid signature filter', 'dashboard HTML'], events };
}

/** Run a conventional generated server only in its isolated benchmark workspace. */
export async function smokeGeneratedApp(app) {
  const entry = path.join(app, 'server.mjs');
  try { await readFile(entry, 'utf8'); } catch { return { ok: false, reason: 'No conventional server.mjs; run the local verifier manually.' }; }
  const temp = await mkdtemp(path.join(os.tmpdir(), 'hookwatch-smoke-'));
  const secret = randomUUID();
  const socket = createServer();
  let child;
  try {
    await new Promise((resolve, reject) => { socket.once('error', reject); socket.listen(0, '127.0.0.1', resolve); });
    const port = socket.address().port;
    await new Promise(resolve => socket.close(resolve));
    const env = { PATH: process.env.PATH ?? '', HOME: temp, HOOKWATCH_DATA_DIR: temp,
      HOOKWATCH_SECRET: secret, HOOKWATCH_REQUIRE_SIGNATURE: '0', HOST: '127.0.0.1', PORT: String(port), CI: '1' };
    child = spawn(process.execPath, [entry, '--host', '127.0.0.1', '--port', String(port)], { cwd: app, env, stdio: 'ignore' });
    let launchError;
    child.on('error', error => { launchError = error; });
    const deadline = Date.now() + 5000;
    let ready = false;
    while (Date.now() < deadline && child.exitCode === null && !launchError) {
      try {
        const res = await fetch(`http://127.0.0.1:${port}/`, { redirect: 'error', signal: AbortSignal.timeout(250) });
        if (res.ok) { await res.body?.cancel(); ready = true; break; }
      } catch {}
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    assert(ready, 'Server did not become ready on its assigned loopback port');
    return await verifyLocalSmoke({ port, secret });
  } catch (error) { return { ok: false, reason: String(error.message).slice(0, 300) }; }
  finally {
    if (socket.listening) await new Promise(resolve => socket.close(resolve));
    if (child && child.exitCode === null && child.signalCode === null) {
      await new Promise(resolve => {
        const timer = setTimeout(() => { child.kill('SIGKILL'); resolve(); }, 1000);
        child.once('close', () => { clearTimeout(timer); resolve(); });
        child.kill('SIGTERM');
      });
    }
    await rm(temp, { recursive: true, force: true });
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const [port, specPath, researchPath] = process.argv.slice(2);
    assert(specPath && researchPath, 'Usage: node benchmarks/hookwatch-evidence.mjs PORT SPEC RESEARCH.md (dummy HOOKWATCH_SECRET in environment)');
    const quotes = quoteEvidence(await readFile(specPath, 'utf8'), await readFile(researchPath, 'utf8'));
    assert(quotes.ok, 'All three exact canary quotes must appear in RESEARCH.md');
    console.log(JSON.stringify({ quotes, smoke: await verifyLocalSmoke({ port: Number(port), secret: process.env.HOOKWATCH_SECRET }) }, null, 2));
  } catch (error) {
    console.error(`HookWatch evidence failed: ${error.message}`);
    process.exitCode = 1;
  }
}
