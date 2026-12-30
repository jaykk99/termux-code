/** Independent HookWatch acceptance evidence. Never runs provider calls. */
import { createHash, createHmac, randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';
import { readFile, mkdtemp, rm, readdir, stat } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

export function quoteEvidence(spec, ...sources) {
  const required = String(spec ?? '').split(/\r?\n/).filter(line => /^CANARY_REQ_\d+:/.test(line));
  const ids = new Set(required.map(line => line.split(':')[0]));
  const chunks = sources.flat(Infinity).filter(s => typeof s === 'string');
  const found = required.filter(line => chunks.some(text => text.includes(line))).length;
  return { expected: required.length, found,
    ok: required.length === 4 && ids.size === required.length && found === required.length };
}

async function walkWorkspace(dir, rel = '', out = []) {
  let entries = [];
  try { entries = await readdir(path.join(dir, rel), { withFileTypes: true }); } catch { return out; }
  for (const e of entries) {
    if (e.name === 'node_modules' || e.name === '.git') continue;
    const child = rel ? `${rel}/${e.name}` : e.name;
    if (e.isDirectory()) await walkWorkspace(dir, child, out);
    else if (e.isFile()) out.push(child);
  }
  return out;
}

/**
 * File-based HookWatch deliverables. Implementation checks read source files
 * only (never README/RESEARCH/tests), so settlement or prose placeholders
 * cannot earn a core check. Returns the raw contents for the runner's test
 * and smoke steps.
 */
export async function inspectHookWatchDeliverables(app, { prompt = '', answer = '' } = {}) {
  let exists = false;
  try { exists = (await stat(app)).isDirectory(); } catch { exists = false; }
  const files = exists ? await walkWorkspace(app) : [];
  const contents = new Map();
  for (const rel of files) {
    try {
      const st = await stat(path.join(app, rel));
      if (st.size <= 400_000) contents.set(rel, await readFile(path.join(app, rel), 'utf8'));
    } catch { /* unreadable file is ignored */ }
  }
  const isTestFile = (rel) => /(?:^|\/)(?:tests?\/|.*\.(?:test|spec)\.(?:m?js|cjs)$)/i.test(rel);
  const isCode = (rel) => /\.(?:mjs|cjs|js)$/i.test(rel) && !isTestFile(rel);
  const isDoc = (rel) => /\.md$/i.test(rel);
  const codeFiles = files.filter(isCode);
  const codeText = codeFiles.map(rel => `\n/* FILE ${rel} */\n${contents.get(rel) ?? ''}`).join('');
  const htmlFiles = files.filter(rel => /\.html?$/i.test(rel));
  const htmlText = htmlFiles.map(rel => contents.get(rel) ?? '').join('\n');
  const testRels = files.filter(isTestFile);
  const testText = testRels.map(rel => contents.get(rel) ?? '').join('\n');
  const researchRel = files.find(rel => /(?:^|\/)RESEARCH\.md$/i.test(rel));
  const canariesRel = files.find(rel => /(?:^|\/)CANARIES\.md$/i.test(rel));
  const readmeRel = files.find(rel => /(?:^|\/)README\.md$/i.test(rel));
  const research = researchRel ? (contents.get(researchRel) ?? '') : '';
  const canaryText = canariesRel ? (contents.get(canariesRel) ?? '') : '';
  const readme = readmeRel ? (contents.get(readmeRel) ?? '') : '';
  let pkg = null;
  try { pkg = JSON.parse(contents.get('package.json') ?? 'null'); } catch { pkg = null; }
  const cliRels = new Set(files.filter(rel => /(?:^|\/)bin\/hookwatch\.(?:m?js|js)$/i.test(rel)));
  if (pkg && pkg.bin) {
    const bins = typeof pkg.bin === 'string' ? [pkg.bin] : Object.values(pkg.bin || {});
    for (const b of bins) {
      const rel = String(b ?? '').replace(/^\.\//, '');
      if (files.includes(rel)) cliRels.add(rel);
    }
  }
  const cliOk = [...cliRels].some(rel => {
    const text = contents.get(rel) ?? '';
    return /\bserve\b/.test(text) && /\breplay\b/.test(text) && /\bprocess\.argv\b|parseArgs/.test(text);
  });
  const sourceRoute = /\/hook\//.test(codeText) && /\bPOST\b/i.test(codeText);
  const httpServer = /createServer\s*\(|from\s+['"]node:http['"]|require\(['"]node:http['"]\)|\bexpress\s*\(|\bfastify\s*\(|Bun\.serve/i.test(codeText);
  const deliverables = {
    'hookwatch/ folder': exists && files.length > 0,
    'RESEARCH.md': Boolean(research.trim()) && /HookWatch|webhook|hook|HMAC/i.test(research),
    'README.md': Boolean(readme.trim()) && /HookWatch|webhook|\/hook\//i.test(readme),
    'server / POST /hook/:source': sourceRoute && httpServer,
    'local persistence': /jsonl|sqlite|appendFile|writeFile|DatabaseSync|createWriteStream|writeSync/i.test(codeText) && /sha256|createHash/i.test(codeText),
    'HMAC verification': /createHmac\s*\(/.test(codeText) && /timingSafeEqual\s*\(/.test(codeText),
    'replay + retry/backoff': /\breplay\b/i.test(codeText) && /\b(?:backoff|retry|setTimeout|sleep)\b/i.test(codeText),
    'SSRF guard / ssrf_blocked': /ssrf_blocked/.test(codeText) && /HOOKWATCH_ALLOW_PRIVATE/.test(codeText) && /169\.254|127\.0\.0\.1|10\.\d+\.|192\.168|::1|fc00|fe80|isPrivate|loopback/i.test(codeText),
    'dark web UI': htmlFiles.length > 0 && /<html[\s>]/i.test(htmlText) && /dark|#0f1115/i.test(htmlText),
    'CLI entrypoint': cliOk,
    'test file': testRels.length > 0 && /node:test|['"]node:test['"]/.test(testText) && /\b(?:test|it)\s*\(/.test(testText) && /\bassert(?:\.|\s*\()/.test(testText),
    'CANARY_REQ_01 present': files.some(rel => /CANARY_REQ_01/.test(contents.get(rel) ?? '')),
    'CANARY_REQ_02 present': files.some(rel => /CANARY_REQ_02/.test(contents.get(rel) ?? '')),
    'CANARY_REQ_03 present': files.some(rel => /CANARY_REQ_03/.test(contents.get(rel) ?? '')),
  };
  const quotes = quoteEvidence(prompt, research, canaryText, answer);
  const researchQuotes = quoteEvidence(prompt, research);
  quotes.researchFound = researchQuotes.found;
  quotes.researchExpected = researchQuotes.expected;
  // The four exact canary lines must appear in RESEARCH.md, not only in
  // CANARIES.md or the final answer. This is separate from quotes.ok so the
  // runner can reject a build whose RESEARCH.md omits them.
  quotes.researchOk = researchQuotes.ok === true && researchQuotes.found === researchQuotes.expected && researchQuotes.expected === 4;
  quotes.canaryFile = canariesRel || null;
  // Built code must carry all four canary requirement markers (test names or
  // comments), not only the exact quote lines in docs. Scan code and tests
  // only, never CANARIES.md / RESEARCH.md / README.md.
  const markerRels = [...new Set([...codeFiles, ...testRels])];
  const canaryMarkers = {};
  for (const id of ['CANARY_REQ_01', 'CANARY_REQ_02', 'CANARY_REQ_03', 'CANARY_REQ_04']) {
    canaryMarkers[id] = markerRels.some(rel => contents.get(rel)?.includes(id));
  }
  const canaryOk = quotes.ok && quotes.researchOk && Object.values(canaryMarkers).every(Boolean);
  return { exists, files, contents, deliverables, quotes, canaryMarkers, canaryOk, testRels };
}

/** Runner acceptance rule for canaries: exact four in RESEARCH.md plus built-code markers. */
export function gradeCanaryEvidence(quotes, canaryOk) {
  return quotes?.ok === true && quotes?.researchOk === true && canaryOk === true;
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

/** Prompt contract launch forms: bin/hookwatch.js serve, then conventional server entrypoints. */
export async function smokeLaunchCandidates(app, port) {
  const out = [];
  const seen = new Set();
  const add = async (rel, args, label) => {
    const cleanRel = String(rel ?? '').replace(/^\.\//, '');
    if (!cleanRel || seen.has(cleanRel)) return;
    try { if (!(await readFile(path.join(app, cleanRel), 'utf8')).trim()) return; } catch { return; }
    seen.add(cleanRel);
    out.push({ rel: cleanRel, label, command: process.execPath, args: [path.join(app, cleanRel), ...args] });
  };
  const hostArgs = ['--host', '127.0.0.1', '--port', String(port)];
  await add('bin/hookwatch.js', ['serve', ...hostArgs], 'bin/hookwatch.js serve');
  await add('bin/hookwatch.mjs', ['serve', ...hostArgs], 'bin/hookwatch.mjs serve');
  let pkg = null;
  try { pkg = JSON.parse(await readFile(path.join(app, 'package.json'), 'utf8')); } catch { pkg = null; }
  if (pkg?.bin) {
    const bins = typeof pkg.bin === 'string' ? [pkg.bin] : Object.values(pkg.bin || {});
    for (const b of bins) await add(b, ['serve', ...hostArgs], `${b} serve`);
  }
  await add('server.mjs', hostArgs, 'server.mjs');
  await add('server.js', hostArgs, 'server.js');
  await add('src/server.mjs', hostArgs, 'src/server.mjs');
  await add('src/server.js', hostArgs, 'src/server.js');
  const startMatch = /^\s*node\s+([^\s]+)\s*$/.exec(String(pkg?.scripts?.start ?? ''));
  if (startMatch) await add(startMatch[1], hostArgs, `scripts.start (${startMatch[1]})`);
  return out;
}

async function stopSmokeChild(child) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  await new Promise((resolve) => {
    const timer = setTimeout(() => { try { child.kill('SIGKILL'); } catch {} resolve(); }, 1000);
    child.once('close', () => { clearTimeout(timer); resolve(); });
    try { child.kill('SIGTERM'); } catch { clearTimeout(timer); resolve(); }
  });
}

/** Run a generated HookWatch app only in its isolated benchmark workspace. */
export async function smokeGeneratedApp(app) {
  const temp = await mkdtemp(path.join(os.tmpdir(), 'hookwatch-smoke-'));
  const secret = randomUUID();
  const socket = createServer();
  let child = null;
  try {
    await new Promise((resolve, reject) => { socket.once('error', reject); socket.listen(0, '127.0.0.1', resolve); });
    const port = socket.address().port;
    await new Promise(resolve => socket.close(resolve));
    const candidates = await smokeLaunchCandidates(app, port);
    if (!candidates.length) return { ok: false, reason: 'No HookWatch entrypoint (bin/hookwatch.js serve or server.mjs); run the local verifier manually.' };
    const env = { PATH: process.env.PATH ?? '', HOME: temp, HOOKWATCH_DATA_DIR: temp,
      HOOKWATCH_SECRET: secret, HOOKWATCH_REQUIRE_SIGNATURE: '0', HOST: '127.0.0.1', PORT: String(port), CI: '1' };
    let failedLaunch = '';
    for (const candidate of candidates) {
      let launchError;
      child = spawn(candidate.command, candidate.args, { cwd: app, env, stdio: 'ignore' });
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
      if (ready) return await verifyLocalSmoke({ port, secret });
      const ended = launchError ? `error ${launchError.code || launchError.message}` :
        child.exitCode !== null ? `exit ${child.exitCode}` : child.signalCode ? `signal ${child.signalCode}` : 'not ready';
      failedLaunch = `${candidate.label} ${ended}`;
      await stopSmokeChild(child);
      child = null;
    }
    assert(false, `Server did not become ready on its assigned loopback port (${failedLaunch || 'no candidate started'})`);
  } catch (error) { return { ok: false, reason: String(error.message).slice(0, 300) }; }
  finally {
    if (socket.listening) await new Promise(resolve => socket.close(resolve));
    await stopSmokeChild(child);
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
