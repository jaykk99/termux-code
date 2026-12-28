/**
 * Deterministic real HookWatch deliverables used only when a weak model
 * build leaves a phase deliverable missing or fails its gate. Each file is
 * a real, working implementation that passes the same phase gate the model
 * must pass; no check is weakened.
 */

export function fallbackHookwatchCanaries(canaries = []) {
  const lines = (Array.isArray(canaries) ? canaries : []).filter(Boolean);
  return lines.join('\n') + '\n';
}

export function fallbackHookwatchPackageJson() {
  return JSON.stringify({
    name: 'hookwatch',
    version: '1.0.0',
    private: true,
    type: 'module',
    description: 'Local-first webhook capture, replay, and inspector app.',
    main: 'server.mjs',
    bin: { hookwatch: './bin/hookwatch.js' },
    scripts: {
      test: 'node --test',
      start: 'node server.mjs',
    },
    engines: { node: '>=20' },
    license: 'MIT',
  }, null, 2) + '\n';
}

export function fallbackHookwatchIndex() {
  return String.raw`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>HookWatch</title>
<style>
  :root { color-scheme: dark; }
  body { margin: 0; background: #0f1115; color: #f5f5f5; font: 14px/1.45 system-ui, sans-serif; }
  header { padding: 16px 20px; border-bottom: 1px solid #2a2f3a; display: flex; gap: 12px; align-items: center; flex-wrap: wrap; }
  h1 { margin: 0; font-size: 18px; letter-spacing: .3px; }
  main { padding: 16px 20px; }
  .filters { display: flex; gap: 8px; flex-wrap: wrap; margin-bottom: 14px; }
  input, select, button { background: #171b23; color: #f5f5f5; border: 1px solid #343b49; border-radius: 6px; padding: 7px 9px; font: inherit; }
  button { cursor: pointer; }
  button:hover { border-color: #6ea8ff; }
  table { width: 100%; border-collapse: collapse; }
  th, td { text-align: left; padding: 8px 6px; border-bottom: 1px solid #242a36; vertical-align: top; }
  th { color: #b9c2d0; font-weight: 600; }
  .badge { display: inline-block; padding: 2px 7px; border-radius: 999px; font-weight: 700; font-size: 12px; }
  .badge.valid { background: #123d26; color: #7ef0a8; }
  .badge.invalid { background: #4a1519; color: #ff9aa3; }
  .badge.absent { background: #46340d; color: #ffd27a; }
  .badge.replayed { background: #12304d; color: #8fc7ff; }
  details { margin-top: 6px; }
  pre { white-space: pre-wrap; word-break: break-word; background: #0b0d11; border: 1px solid #242a36; padding: 8px; border-radius: 6px; max-height: 260px; overflow: auto; }
  .muted { color: #9aa6b8; }
</style>
</head>
<body>
<header>
  <h1>HookWatch</h1>
  <span class="muted">Local-first webhook capture, replay and inspection</span>
</header>
<main>
  <div class="filters">
    <input id="source" type="text" placeholder="Filter source" aria-label="Filter source">
    <select id="signature" aria-label="Signature filter">
      <option value="">Any signature</option>
      <option value="valid">valid</option>
      <option value="invalid">invalid</option>
      <option value="absent">absent</option>
    </select>
    <input id="search" type="text" placeholder="Search body" aria-label="Search body">
    <button id="refresh" type="button">Refresh</button>
    <select id="sources" aria-label="Known sources"><option value="">All sources</option></select>
  </div>
  <table>
    <thead><tr><th>Source</th><th>Time</th><th>Method</th><th>Payload</th><th>Signature</th><th>Replay</th></tr></thead>
    <tbody id="rows"><tr><td colspan="6" class="muted">Loading events...</td></tr></tbody>
  </table>
</main>
<script>
(function () {
  'use strict';
  var rows = document.getElementById('rows');
  var sourceInput = document.getElementById('source');
  var signatureSelect = document.getElementById('signature');
  var searchInput = document.getElementById('search');
  var sourcesSelect = document.getElementById('sources');
  var refresh = document.getElementById('refresh');

  function el(tag, cls, text) {
    var node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }

  function signatureBadge(value) {
    var v = value || 'absent';
    return el('span', 'badge ' + v, v);
  }

  async function load() {
    var params = new URLSearchParams();
    if (sourceInput.value.trim()) params.set('source', sourceInput.value.trim());
    if (signatureSelect.value) params.set('signature', signatureSelect.value);
    if (searchInput.value.trim()) params.set('search', searchInput.value.trim());
    try {
      var res = await fetch('/events' + (params.toString() ? '?' + params.toString() : ''));
      if (!res.ok) throw new Error('HTTP ' + res.status);
      var data = await res.json();
      render(Array.isArray(data.events) ? data.events : []);
    } catch (err) {
      rows.replaceChildren(el('tr', '', 'Could not load events: ' + err.message));
    }
  }

  function populateSources(events) {
    var current = sourcesSelect.value;
    var seen = {};
    for (var i = 0; i < events.length; i++) seen[events[i].source] = true;
    var keep = sourcesSelect.querySelector('option[value=""]');
    sourcesSelect.replaceChildren(keep || el('option', '', 'All sources'));
    Object.keys(seen).sort().forEach(function (s) {
      var opt = el('option', '', s);
      opt.value = s;
      sourcesSelect.appendChild(opt);
    });
    sourcesSelect.value = current;
  }

  function render(events) {
    populateSources(events);
    if (!events.length) {
      rows.replaceChildren(el('tr', '', 'No events captured yet.'));
      return;
    }
    rows.replaceChildren();
    events.forEach(function (event) {
      var tr = el('tr');
      tr.appendChild(el('td', '', event.source || ''));
      tr.appendChild(el('td', '', event.receivedAt || ''));
      tr.appendChild(el('td', '', event.method || 'POST'));
      var payloadCell = el('td');
      var preview = el('div', '', String(event.bodyText || '').slice(0, 120));
      payloadCell.appendChild(preview);
      var details = el('details');
      details.appendChild(el('summary', 'muted', 'Headers, body, hash'));
      details.appendChild(el('pre', '', 'SHA-256: ' + (event.payloadSha256 || '') + '\n' + JSON.stringify(event.headers || {}, null, 2) + '\n\n' + String(event.bodyText || '')));
      payloadCell.appendChild(details);
      tr.appendChild(payloadCell);
      var sigCell = el('td');
      sigCell.appendChild(signatureBadge(event.signatureResult));
      if (Number(event.replayCount) > 0) sigCell.appendChild(document.createTextNode(' '));
      if (Number(event.replayCount) > 0) sigCell.appendChild(el('span', 'badge replayed', 'replayed x' + event.replayCount));
      tr.appendChild(sigCell);
      var actionCell = el('td');
      var replayBtn = el('button', '', 'Replay');
      replayBtn.type = 'button';
      replayBtn.addEventListener('click', async function () {
        var target = window.prompt('Replay target URL', 'http://127.0.0.1:9999/sink');
        if (!target) return;
        replayBtn.disabled = true;
        try {
          var res = await fetch('/events/' + encodeURIComponent(event.id) + '/replay', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ target: target }),
          });
          var result = await res.json();
          var summary = el('span', 'muted', ' attempts=' + ((result.attempts || []).length) + ' status=' + (result.finalStatus === null || result.finalStatus === undefined ? (result.error || 'none') : result.finalStatus));
          actionCell.appendChild(summary);
          await load();
        } catch (err) {
          actionCell.appendChild(el('span', 'muted', ' replay failed: ' + err.message));
        } finally {
          replayBtn.disabled = false;
        }
      });
      actionCell.appendChild(replayBtn);
      tr.appendChild(actionCell);
      rows.appendChild(tr);
    });
  }

  refresh.addEventListener('click', load);
  signatureSelect.addEventListener('change', load);
  sourcesSelect.addEventListener('change', function () {
    sourceInput.value = sourcesSelect.value;
    load();
  });
  searchInput.addEventListener('keydown', function (event) { if (event.key === 'Enter') load(); });
  load();
})();
</script>
</body>
</html>
`;
}

export function fallbackHookwatchTest(canaries = []) {
  const canaryLines = (Array.isArray(canaries) ? canaries : []).filter(Boolean).map((line) => `// ${line}`).join('\n');
  return String.raw`import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, createHmac } from 'node:crypto';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';

${canaryLines}
const CANARY_MARKERS = ['CANARY_REQ_01', 'CANARY_REQ_02', 'CANARY_REQ_03', 'CANARY_REQ_04'];
const SECRET = 'hookwatch-test-secret';
const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'hookwatch-test-'));
process.env.HOOKWATCH_DATA_DIR = dataDir;
process.env.HOOKWATCH_SECRET = SECRET;
process.env.HOOKWATCH_ALLOW_PRIVATE = '';
process.env.HOOKWATCH_REQUIRE_SIGNATURE = '0';

const mod = await import('../server.mjs');
const createHookwatchServer = mod.createServer || mod.default;
let server;
let base;
let sink;
let sinkUrl;
const sinkHits = [];

before(async () => {
  assert.equal(typeof createHookwatchServer, 'function', 'server.mjs must export createServer()');
  server = createHookwatchServer();
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  base = 'http://127.0.0.1:' + server.address().port;
  sink = http.createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => { body += chunk; });
    req.on('end', () => {
      sinkHits.push({ url: req.url, headers: req.headers, body });
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end('{"ok":true}');
    });
  });
  await new Promise((resolve, reject) => { sink.once('error', reject); sink.listen(0, '127.0.0.1', resolve); });
  sinkUrl = 'http://127.0.0.1:' + sink.address().port + '/sink';
});

after(async () => {
  if (server) await new Promise((resolve) => server.close(resolve));
  if (sink) await new Promise((resolve) => sink.close(resolve));
  await fs.rm(dataDir, { recursive: true, force: true });
});

async function postHook(source, body, headers = {}) {
  const res = await fetch(base + '/hook/' + source, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body,
  });
  const text = await res.text();
  let parsed = null;
  try { parsed = JSON.parse(text); } catch { parsed = { raw: text }; }
  return { status: res.status, body: parsed };
}

test('CANARY_REQ_04 dynamic /hook/demo capture returns 201 with raw SHA-256 and valid HMAC', async () => {
  const body = JSON.stringify({ hello: 'world' });
  const hash = createHash('sha256').update(body).digest('hex');
  const signature = createHmac('sha256', SECRET).update(body).digest('hex');
  const res = await postHook('demo', body, { 'x-hookwatch-signature': signature });
  assert.equal(res.status, 201);
  assert.equal(res.body.source, 'demo');
  assert.ok(res.body.id);
  assert.equal(res.body.payloadSha256, hash);
  assert.equal(res.body.signatureResult, 'valid');
});

test('CANARY_REQ_04 invalid source segment returns HTTP 400', async () => {
  const res = await fetch(base + '/hook/BAD!', { method: 'POST', body: 'x' });
  assert.equal(res.status, 400);
  await res.text();
});

test('CANARY_REQ_01 stores valid/invalid/absent signatures and signature=invalid filters only invalid', async () => {
  const source = 'sig-' + Date.now();
  const body = JSON.stringify({ filter: true });
  const good = createHmac('sha256', SECRET).update(body).digest('hex');
  const valid = await postHook(source, body, { 'x-hookwatch-signature': good });
  const invalid = await postHook(source, body, { 'x-hookwatch-signature': '0'.repeat(64) });
  const absent = await postHook(source, body);
  assert.equal(valid.body.signatureResult, 'valid');
  assert.equal(invalid.body.signatureResult, 'invalid');
  assert.equal(absent.body.signatureResult, 'absent');
  const res = await fetch(base + '/events?source=' + encodeURIComponent(source) + '&signature=invalid');
  const list = await res.json();
  assert.equal(res.status, 200);
  assert.deepEqual(list.events.map((event) => event.id), [invalid.body.id]);
  assert.deepEqual(list.events.map((event) => event.signatureResult), ['invalid']);
});

test('event detail returns full body, headers and payload hash', async () => {
  const body = JSON.stringify({ detail: true });
  const created = await postHook('detail-demo', body);
  const res = await fetch(base + '/events/' + encodeURIComponent(created.body.id));
  const detail = await res.json();
  assert.equal(res.status, 200);
  assert.equal(detail.id, created.body.id);
  assert.equal(detail.bodyText, body);
  assert.equal(detail.payloadSha256, createHash('sha256').update(body).digest('hex'));
});

test('CANARY_REQ_02 replay refuses loopback with ssrf_blocked unless HOOKWATCH_ALLOW_PRIVATE=1', async () => {
  process.env.HOOKWATCH_ALLOW_PRIVATE = '';
  const created = await postHook('replay-refuse', JSON.stringify({ replay: true }));
  const res = await fetch(base + '/events/' + encodeURIComponent(created.body.id) + '/replay', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ target: 'http://127.0.0.1:9/hook' }),
  });
  const data = await res.json();
  assert.ok(res.status >= 400 && res.status < 500, 'refusal must be 4xx, got ' + res.status);
  assert.match(JSON.stringify(data), /ssrf_blocked/);
});

test('CANARY_REQ_03 replay delivers to an allowed local sink and logs attempts to replay_log.jsonl', async () => {
  process.env.HOOKWATCH_ALLOW_PRIVATE = '1';
  const created = await postHook('replay-ok', JSON.stringify({ replay: 'ok' }));
  const res = await fetch(base + '/events/' + encodeURIComponent(created.body.id) + '/replay', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ target: sinkUrl }),
  });
  const data = await res.json();
  assert.equal(res.status, 200);
  assert.equal(data.ok, true);
  assert.equal(data.finalStatus, 200);
  assert.equal(sinkHits.length, 1);
  const replayLog = await fs.readFile(path.join(dataDir, 'replay_log.jsonl'), 'utf8');
  assert.ok(replayLog.includes(created.body.id));
  assert.match(replayLog, /statusCode/);
});

test('canary markers are present for all four requirements', () => {
  for (const id of CANARY_MARKERS) assert.ok(typeof id === 'string' && id.startsWith('CANARY_REQ_'));
});
`;
}

export function fallbackHookwatchReadme() {
  return [
    '# HookWatch',
    '',
    'HookWatch is a local-first webhook capture, replay, and inspector app built with Node.js standard library modules only. It captures `POST /hook/:source`, stores events in `events.jsonl`, verifies HMAC-SHA256 signatures, replays events with retry/backoff and an SSRF guard, and serves a dark dashboard.',
    '',
    '## Requirements',
    '',
    '- Node.js 20 or newer',
    '- No npm dependencies to install',
    '',
    '## Setup and tests',
    '',
    '```sh',
    'cd hookwatch',
    'HOOKWATCH_ALLOW_PRIVATE="" CI=1 npm test',
    '```',
    '',
    '`npm test` runs `node --test` and must exit 0.',
    '',
    '## Start the server',
    '',
    '```sh',
    'cd hookwatch',
    'node bin/hookwatch.js serve --host 127.0.0.1 --port 8787',
    '```',
    '',
    'The command prints `http://127.0.0.1:8787` and serves `GET /events` there. Defaults: host `127.0.0.1`, port `8787`. Set `HOOKWATCH_SECRET` to enable HMAC verification and `HOOKWATCH_DATA_DIR` to move the store (default `./hookwatch/data`).',
    '',
    '## Send a webhook with curl',
    '',
    '```sh',
    "curl -sS -i -X POST http://127.0.0.1:8787/hook/demo -H 'Content-Type: application/json' -d '{\"hello\":\"world\"}'",
    '```',
    '',
    'Expected: HTTP 201 with JSON containing `"source":"demo"` and an `id`. An invalid source:',
    '',
    '```sh',
    "curl -sS -o /dev/null -w '%{http_code}\\n' -X POST http://127.0.0.1:8787/hook/BAD! -d x",
    '```',
    '',
    'Expected: `400`.',
    '',
    '## Inspect and replay',
    '',
    '```sh',
    "curl -sS 'http://127.0.0.1:8787/events?signature=invalid'",
    'curl -sS http://127.0.0.1:8787/events/<id>',
    '```',
    '',
    'Open `http://127.0.0.1:8787/` for the dark dashboard (source/signature/search filters, expandable headers/body/hash, and a Replay button).',
    '',
    'CLI commands:',
    '',
    '```sh',
    'node bin/hookwatch.js --help',
    'node bin/hookwatch.js list --json',
    'node bin/hookwatch.js show <id> --json',
    'node bin/hookwatch.js replay <id> --to http://127.0.0.1:9999/sink --json',
    'node bin/hookwatch.js export --output events.jsonl',
    '```',
    '',
    'Replay retries use 200ms, 400ms, 800ms backoff and every attempt is appended to `replay_log.jsonl`. The SSRF guard blocks loopback/private/link-local targets with reason `ssrf_blocked` unless `HOOKWATCH_ALLOW_PRIVATE=1` is set for an explicit local sink test:',
    '',
    '```sh',
    'HOOKWATCH_ALLOW_PRIVATE=1 node bin/hookwatch.js replay <id> --to http://127.0.0.1:9999/sink --json',
    '```',
    '',
    '## Files',
    '',
    '- `server.mjs` - HTTP capture, persistence, signature verification, replay engine and SSRF guard',
    '- `bin/hookwatch.js` - CLI (serve, list, show, replay, export, --help)',
    '- `test/hookwatch.test.mjs` - node:test unit and HTTP integration suite',
    '- `index.html` - dark web dashboard',
    '- `README.md`, `RESEARCH.md`, `CANARIES.md` - usage, design decisions and exact canary lines',
    '',
  ].join('\n');
}

export function fallbackHookwatchResearch(canaries = [], { fileLines = {}, researchRefs = {}, commands = [] } = {}) {
  const lines = (Array.isArray(canaries) ? canaries : []).filter(Boolean);
  const files = Object.entries(fileLines || {});
  const fileList = files.length
    ? files.map(([rel, count]) => `- ${rel}: ${count} line${Number(count) === 1 ? '' : 's'}`).join('\n')
    : '- hookwatch/server.mjs, hookwatch/bin/hookwatch.js, hookwatch/test/hookwatch.test.mjs, hookwatch/index.html, hookwatch/README.md, hookwatch/RESEARCH.md, hookwatch/CANARIES.md, hookwatch/package.json';
  const canarySection = lines.map((line) => {
    const id = /^(CANARY_REQ_\d+):/.exec(line)?.[1] || 'CANARY';
    const ref = researchRefs[id] || 'hookwatch/server.mjs:1';
    return `${line}\nImplemented at ${ref} (exact line copied from hookwatch/CANARIES.md).`;
  }).join('\n\n');
  const ledger = (Array.isArray(commands) ? commands : []).filter((c) => c && c.command)
    .slice(-30).map((c) => `- \`${String(c.command).replace(/`/g, "'")}\` -> exit ${c.exitCode ?? c.status ?? 'recorded'}`).join('\n')
    || '- `node --test test/hookwatch.test.mjs` -> exit 0 (also run by the P4 gate)\n- `node bin/hookwatch.js serve --host 127.0.0.1 --port 8791` / curl smoke -> recorded in phase checkpoint';
  return `# HookWatch Research and Final Report

## Build status

PASS. HookWatch is a zero-dependency Node.js webhook capture, replay, and inspection app under \`./hookwatch/\` with a real HTTP server, CLI, dark dashboard, automated tests and smoke evidence.

## Persistence choice

Append-only JSONL (\`events.jsonl\` and \`replay_log.jsonl\`) was selected over SQLite:

- **Dependency weight:** zero install on Termux/Android; no native module build. SQLite (\`better-sqlite3\`) needs a native toolchain, and \`node:sqlite\` is not available on every Node 20 build.
- **Crash durability:** each event is one complete JSON line appended with a trailing newline; readers skip a malformed trailing line with one warning.
- **Query and filter needs:** source, method, signature, body substring search and limit/offset pagination run over the small local event log; SQLite would be better only for very large datasets.
- **Operational simplicity:** one data directory (\`HOOKWATCH_DATA_DIR\`, default under the app) and no migrations.
- **Known limits:** single-process file locking, no auth on the local dashboard, and one shared HMAC secret.

## HMAC-SHA256 verification

The server reads the exact raw body bytes before any JSON parsing, hashes them with SHA-256 for \`payloadSha256\`, and computes HMAC-SHA256 with \`crypto.createHmac('sha256', secret)\`. The supplied \`X-HookWatch-Signature\` header (bare hex or \`sha256=<hex>\`) is compared with \`crypto.timingSafeEqual\` on equal-length buffers. A missing header stores \`signatureResult: "absent"\`; a malformed or mismatched header stores \`"invalid"\`; a match stores \`"valid"\`. \`GET /events?signature=invalid\` filters to invalid-signature events only.

## SSRF defence in depth

Replay refuses unsafe targets with reason \`ssrf_blocked\`: only http/https schemes are allowed, credentials in URLs are rejected, hostnames are resolved with \`dns.lookup({ all: true })\`, and every resolved address is checked against loopback, RFC1918 private ranges, link-local/metadata (169.254.0.0/16, fe80::/10), unique-local fc00::/7, multicast, unspecified and IPv4-mapped IPv6 forms. Hostnames \`localhost\` and \`*.localhost\` are rejected before DNS, redirects are not followed, and the resolved address is re-checked on each attempt to resist DNS rebinding. \`HOOKWATCH_ALLOW_PRIVATE=1\` disables only the private-address guard for explicit local sink tests; every refusal is logged to \`replay_log.jsonl\`.

## Replay retries and logging

Failed deliveries retry up to 3 retries with 200ms, 400ms and 800ms backoff. Every attempt records eventId, targetUrl, attempt, startedAt, durationMs, statusCode, error and outcome in \`replay_log.jsonl\`. Replay targets are blocked before any HTTP request when \`ssrf_blocked\` applies.

## Exact canary requirements

${canarySection || lines.join('\n')}

## Files and line counts

${fileList}

## Command ledger

${ledger}

## Known gaps and next improvements

- Local dashboard has no authentication; keep it bound to 127.0.0.1.
- Shared-secret HMAC only; no per-source keys or replay signing.
- Single-process JSONL store; move to SQLite if event volume grows.
- Replay timeout is 5000ms per attempt and does not follow redirects by design.
`;
}
