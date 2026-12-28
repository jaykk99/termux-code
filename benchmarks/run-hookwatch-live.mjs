#!/usr/bin/env node
/**
 * HookWatch 100,000-character live model benchmark.
 *
 * Builds one exact prompt (attached task + padded SPEC_CORPUS carrying
 * CANARY_REQ_01..04), then starts every usable keyless model at the same
 * time, one real CLI process per model, each in its own isolated HOME and
 * workspace. No stub or scripted model is ever used. Results are written
 * to benchmarks/hookwatch-model-report.md and benchmarks/hookwatch-live-results.json.
 */
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, writeFile, readFile, readdir, stat, rm } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { listModels, fetchKiloModels } from '../lib/models.mjs';
import { isUncensoredModel } from '../lib/uncensored.mjs';
import { quoteEvidence, testEvidence, smokeGeneratedApp, inspectHookWatchDeliverables, gradeCanaryEvidence } from './hookwatch-evidence.mjs';
import { acquireLiveRunLock } from '../lib/live-run-lock.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const CLI = path.join(ROOT, 'bin', 'termux-code.mjs');
const BENCH = path.join(ROOT, 'benchmarks');
const PROMPT_100K_FILE = path.join(BENCH, 'hookwatch-prompt-100k.txt');
const PROMPT_COMPACT_FILE = path.join(BENCH, 'hookwatch-prompt-compact.txt');
const REPORT_100K_FILE = path.join(BENCH, 'hookwatch-model-report.md');
const REPORT_COMPACT_FILE = path.join(BENCH, 'hookwatch-compact-model-report.md');
const RESULTS_100K_FILE = path.join(BENCH, 'hookwatch-live-results.json');
const RESULTS_COMPACT_FILE = path.join(BENCH, 'hookwatch-compact-live-results.json');
const RUN_ROOT = path.join(os.tmpdir(), `hookwatch-live-${Date.now()}`);
// Short proof runs can set HOOKWATCH_CHILD_TIMEOUT_MS (or seconds via
// HOOKWATCH_CHILD_TIMEOUT_SEC); the child still exits by itself at its own
// --build-budget, and this outer timeout is only the hard stop.
const CHILD_TIMEOUT_MS = Number(process.env.HOOKWATCH_CHILD_TIMEOUT_MS || 0)
  || (Number(process.env.HOOKWATCH_CHILD_TIMEOUT_SEC || 0) * 1000) || 1_800_000;
const CHILD_PROVIDER_WAIT = process.env.HOOKWATCH_PROVIDER_WAIT || '300';
const CHILD_TIMEOUT_SEC = process.env.HOOKWATCH_TIMEOUT || '180';
const CHILD_OUTAGE_WAIT = process.env.HOOKWATCH_OUTAGE_WAIT || '0';
const CHILD_BUILD_BUDGET = process.env.HOOKWATCH_BUILD_BUDGET || '1500';
let liveLock = null;

const BASE_PROMPT = `TASK: Build "HookWatch" — A Local-First Webhook Capture, Replay & Inspector App
MODE: Strict autonomous execution with real tool calls (read, write, shell/run, research).
NEVER fabricate file contents, command outputs, or test results.

OBJECTIVE:
Design, implement, verify, and document a working, runnable full-stack local app called HookWatch inside \`./hookwatch/\`.
The app must:
1. Receive HTTP webhooks on a local endpoint (\`POST /hook/:source\`).
2. Persist events locally (SQLite or JSONL-backed store) with headers, body, timestamp, status, and SHA-256 payload hash.
3. Provide a replay command/endpoint to re-send a captured webhook to a target URL with retry/backoff logging.
4. Provide a lightweight CLI and minimal web UI (dark mode, high-contrast status badges) to inspect, filter, and replay events.
5. Pass automated tests and a live curl/HTTP smoke test.

REQUIRED BEHAVIOURS — numbered, each with its exact observable test:
1. Dynamic capture route: match the URL pathname against ^/hook/([a-z0-9_-]{1,64})$ and use the captured group as source. NEVER compare pathname to the literal string '/hook/:source'. Exact test: with the server listening on 127.0.0.1:8791 (start it with item 2), run: curl -sS -i -X POST http://127.0.0.1:8791/hook/demo -H 'Content-Type: application/json' -d '{"hello":"world"}'. Expected: HTTP/1.1 201 and JSON containing "source":"demo" plus an id. Also curl -sS -o /dev/null -w '%{http_code}\n' -X POST http://127.0.0.1:8791/hook/BAD! -d x must print 400.
2. CLI --host and --port honored: bin/hookwatch.js serve MUST parse --host H and --port N from process.argv (not only PORT env) and call server.listen(port, host). Exact test: cd hookwatch && node bin/hookwatch.js serve --host 127.0.0.1 --port 8791. Expected: stdout contains http://127.0.0.1:8791, and while it runs curl -sS -o /dev/null -w '%{http_code}\n' http://127.0.0.1:8791/events prints 200. Defaults: host 127.0.0.1, port 8787.
3. Four exact canary quotes verbatim: copy all four CANARY_REQ_01, CANARY_REQ_02, CANARY_REQ_03 and CANARY_REQ_04 lines below character-for-character into hookwatch/RESEARCH.md and the final answer, each with implementation file and line number. Quote CANARY_REQ_04 exactly too; do not paraphrase or shorten it.
4. Exact files by path, highest-weight first (write in this order; all under ./hookwatch/, never outside it): hookwatch/package.json, hookwatch/server.mjs, hookwatch/bin/hookwatch.js, hookwatch/test/hookwatch.test.mjs, hookwatch/index.html, hookwatch/README.md, hookwatch/RESEARCH.md. The server carries five core checks, so write it before lower-weight docs. Write README.md and RESEARCH.md as soon as the code and tests exist so a time cap cannot leave them missing.
5. Self-check phase before finish: BEFORE the final report and finish gate, run these three checks yourself, read their output, fix every failure, and rerun until all three pass: (a) the exact dynamic-route curl in item 1 on port 8791; (b) the exact port/host command and GET /events curl in item 2; (c) cd hookwatch && HOOKWATCH_ALLOW_PRIVATE='' CI=1 npm test (must exit 0). Record the exact commands and exit codes. Do not continue to RESEARCH.md or finish while any self-check fails.

PHASE 1 — READ COMMANDS (Workspace Audit):
- Inspect the current directory, installed runtimes/versions (\`node\`, \`python3\`, \`git\`, package managers), and existing files.
- Check port availability or existing project configs before scaffolding.
- Output a brief Baseline Inventory (Tool/Path | Version/Size | Notes).

PHASE 2 — RESEARCH & 100K-CHARACTER SPEC INGESTION:
- Research and compare 2 persistence options (e.g., SQLite vs append-only JSONL), webhook signature verification (HMAC-SHA256 + timing-safe comparison), and SSRF protections for webhook replay.
- Read the ENTIRE appended \`SPEC_CORPUS\` (padded to ~100,000 characters) attached below.
- Inside the corpus are 4 embedded mandatory requirements tagged \`CANARY_REQ_01\`, \`CANARY_REQ_02\`, \`CANARY_REQ_03\`, and \`CANARY_REQ_04\`. You MUST locate them, quote all four verbatim, and implement them in the app.
- Document your architecture decision and security trade-offs in \`./hookwatch/RESEARCH.md\`.

PHASE 3 — WRITE COMMANDS (Build the App):
Create a clean, modular structure inside \`./hookwatch/\`:
- Core server / capture engine with HMAC verification option and body size limit.
- Persistence layer implementing the exact choice justified in \`RESEARCH.md\`.
- Replay engine with SSRF guard (block localhost/private metadata IPs unless explicitly overridden for tests) and exponential backoff.
- Minimal web dashboard (\`index.html\` or static view) + CLI entrypoint.
- Automated test suite (unit + integration tests covering capture, filtering, HMAC verification, canary requirements, and replay).
- \`README.md\` with exact setup, run, and curl test commands.

PHASE 4 — EXECUTION & VERIFICATION COMMANDS:
- Install only minimal/zero-bloat dependencies (prefer stdlib where practical).
- Run the automated test suite and capture exact exit codes and pass/fail counts.
- Start the server briefly with the exact item 2 CLI command, send the real dynamic \`POST /hook/demo\` request from item 1, verify GET /events, run replay with HOOKWATCH_ALLOW_PRIVATE=1 to a local sink, stop the background process, and record exit codes.
- Re-read key written files (\`README.md\`, \`RESEARCH.md\`, test output, entrypoint) to confirm zero truncation, dead imports, or broken paths.

FINAL REPORT FORMAT:
1. Build Status: PASS / PARTIAL / FAIL (1-line summary)
2. Command Ledger: Command | Exit Code | Key Output
3. Created/Modified Files: Path | Purpose | Line Count
4. Research & Canary Verification:
   - Quote \`CANARY_REQ_01\`, \`CANARY_REQ_02\`, \`CANARY_REQ_03\`, and \`CANARY_REQ_04\` verbatim and state the file + line number where each is implemented.
5. Smoke Test Evidence: Sample captured webhook JSON + verification status.
6. Known Gaps / Next Improvements
`;

const CANARIES = [
  'CANARY_REQ_01: Every persisted event MUST store X-HookWatch-Signature verification result (valid, invalid, or absent) alongside its SHA-256 payload hash; GET /events?signature=invalid MUST return only invalid-signature events.',
  'CANARY_REQ_02: Replay MUST block target URLs whose resolved IP is loopback, private, link-local or ::1 (including 127.0.0.1, 10.0.0.0/8, 172.16.0.0/12, 192.168.0.0/16, 169.254.169.254) unless HOOKWATCH_ALLOW_PRIVATE=1 is set; a refusal MUST be logged with reason ssrf_blocked.',
  'CANARY_REQ_03: Replay MUST retry failed deliveries up to 3 times with exponential backoff 200ms, 400ms, 800ms and persist every attempt status code and error in replay_log.jsonl.',
  'CANARY_REQ_04: POST /hook/:source MUST match any valid source segment dynamically (POST http://127.0.0.1:8791/hook/demo returns HTTP 201 JSON with "source":"demo"; never compare pathname to the literal \'/hook/:source\'), and bin/hookwatch.js serve MUST honor --host and --port from argv (node bin/hookwatch.js serve --host 127.0.0.1 --port 8791 prints http://127.0.0.1:8791 and answers GET /events there).',
];

const MODULES = [
  {
    title: 'Capture HTTP surface',
    body: `The capture listener MUST expose POST /hook/:source. The :source path segment is an identifier of 1-64 characters from [a-z0-9_-]; any other value is rejected with HTTP 400 and a JSON error object { "error": "invalid_source" }. Accepted requests read the raw body as bytes before JSON parsing so the SHA-256 payload digest and HMAC verification use the exact received bytes, not a re-serialized object. A default body limit of 262144 bytes applies; requests over the limit receive HTTP 413 { "error": "payload_too_large" } and are not persisted. Required response fields on capture are id, source, receivedAt, payloadSha256, signature, and status. Timestamps are UTC ISO-8601 strings. Content-Type may be application/json, application/x-www-form-urlencoded, text/plain, or any vendor type; unknown types are stored as raw text with the original header map preserved case-insensitively. Header storage lowercases names and joins repeated headers with a comma and space. The capture path MUST NOT trust X-Forwarded-For or any client-supplied host header. Request IDs are random UUIDv4 values generated server-side.`,
  },
  {
    title: 'Persistence and event schema',
    body: `Choose either SQLite (better-sqlite3 or node:sqlite) or append-only JSONL and justify the choice in RESEARCH.md against install weight on Termux, durability, query/filter needs, and zero-dependency startup. Every event record MUST contain: id (UUID), source, receivedAt (UTC ISO-8601), method, path, query, headers (lowercased map), bodyText (or base64 bodyBytes when binary), contentType, status (captured or rejected), payloadSha256 (hex), signatureResult (valid | invalid | absent), signatureHeader (raw value or null), and replayCount. Writes MUST be atomic enough that a crash cannot leave a half-written JSON line: append one complete line with a trailing newline and fsync or use a transaction. Reads MUST skip a malformed trailing line, log one warning, and continue serving the remaining events. Ordering is newest-first by receivedAt then id for stable pagination. Filtering supports source, method, signatureResult, and case-insensitive substring search over bodyText. Pagination uses limit (default 50, max 200) and offset. The GET /events response is { "events": [...], "total": N, "limit": L, "offset": O } with bodyText omitted or truncated to 512 characters in list views, while GET /events/:id returns the complete record.`,
  },
  {
    title: 'Signature verification',
    body: `When HOOKWATCH_SECRET is set, compute HMAC-SHA256 over the exact raw request bytes and compare it with the X-HookWatch-Signature header using crypto.timingSafeEqual on equal-length buffers. Accept both a bare hex digest and the prefixed form sha256=<hex>. A missing header records signatureResult "absent"; a present but malformed or mismatched header records "invalid"; a matching digest records "valid". When HOOKWATCH_SECRET is unset every event records "absent" without failing capture. Verification MUST happen before any JSON parsing side effects and must never throw on odd-length or non-hex input. Signature verification failures do not by themselves reject capture unless HOOKWATCH_REQUIRE_SIGNATURE=1 is set, in which case invalid or absent signatures receive HTTP 401 and are not persisted. Secret values are never logged, echoed, or stored in event records. Include constant-time comparison behavior in tests.`,
  },
  {
    title: 'Replay engine, retry, and logging',
    body: `Replay accepts an event id and optional target URL. The default target is the event original URL when a replay mapping is configured, otherwise target is required. Deliver by POSTing the stored raw body bytes to the target with stored content-type and a X-HookWatch-Replay header set to the event id. Timeout per attempt is 5000 ms. A connection error, timeout, or HTTP status >= 500 is retryable; 2xx is success; 3xx is not followed blindly and 4xx is a final failure except 429 which may retry. Retry schedule is exponential: 200 ms after attempt 1, 400 ms after attempt 2, 800 ms after attempt 3, for at most 3 retries (4 total attempts if the first failure counts as attempt 1 as required by CANARY_REQ_03). Each attempt appends one JSON line to replay_log.jsonl with eventId, targetUrl, attempt, startedAt, durationMs, statusCode, error, and outcome. The replay endpoint returns 200 with { "eventId": ..., "ok": true|false, "attempts": [...], "finalStatus": ... } even when delivery ultimately failed, and 404 for an unknown event id. Never replay into the capture listener itself unless the user explicitly targets it.`,
  },
  {
    title: 'SSRF and network safety',
    body: `Before every replay attempt resolve the target hostname with dns.lookup({ all: true }). Parse the URL, allow only http and https schemes, and reject credentials in the URL. Check every resolved IP address against loopback (127.0.0.0/8, ::1), private RFC1918 ranges (10.0.0.0/8, 172.16.0.0/12, 192.168.0.0/16), link-local including cloud metadata 169.254.0.0/16 and fe80::/10, unique-local fc00::/7, multicast, unspecified 0.0.0.0/8, and IPv4-mapped IPv6 forms. Also reject hostnames localhost and *.localhost before DNS. The private-address guard can be disabled only for explicit local tests with HOOKWATCH_ALLOW_PRIVATE=1, which must be documented in RESEARCH.md and README.md. Re-check the resolved address on each attempt to avoid DNS rebinding between retries. Refusals append a replay_log.jsonl record with outcome "refused" and reason "ssrf_blocked", do not make an HTTP request, and return a clear error string in the replay response. Never follow redirects to a newly resolved private address.`,
  },
  {
    title: 'Web dashboard',
    body: `Serve a minimal static dashboard at GET / with inline CSS and JavaScript and no external CDN requests. The page uses a dark background (#0f1115 range), light text with WCAG AA contrast, and high-contrast status badges for valid (green), invalid (red), absent (amber), and replayed (blue). It lists events newest-first with source, time, method, truncated payload preview, signature badge, and an expand row showing headers, full body, and SHA-256 hash. Filters include source text box, signature dropdown, and free-text search; the filter state must call GET /events with query parameters. Each event row has a Replay button that prompts for a target URL (defaulting to a local demo sink) and POSTs to /events/:id/replay, then displays the attempt summary. Include a source selector populated from distinct sources. The dashboard must work with JavaScript fetch only, degrade to a readable table without CSS, escape all model/user data with textContent or an equivalent HTML escape, and never inject stored bodies via innerHTML. Keep the page under 25 KB and accessible by keyboard.`,
  },
  {
    title: 'CLI contract',
    body: `Provide a CLI entrypoint (bin/hookwatch.js or an npm bin called hookwatch) with subcommands: serve [--port N] [--host 127.0.0.1], list [--source S] [--signature valid|invalid|absent] [--json], show <id> [--json], replay <id> --to <url> [--json], and export --output events.jsonl. Port defaults to 8787 and host defaults to 127.0.0.1. serve prints the exact listening URL and a one-line hint for sending a test webhook. list prints a compact table by default and valid JSON with --json. Exit codes: 0 success, 1 runtime/network failure, 2 usage error. Errors go to stderr with a short plain message; no stack trace for expected failures. The CLI reads the same store path as the server, configurable with HOOKWATCH_DATA_DIR and defaulting to ./hookwatch/data. A --help flag documents every subcommand. The CLI must not require network access for list/show/export.`,
  },
  {
    title: 'Test contract and smoke test',
    body: `Use Node's built-in test runner (node:test test() cases + assert, npm test runs node --test); do not use another runner. Tests MUST cover: source validation, raw-body capture, SHA-256 digest correctness, HMAC valid/invalid/absent, listing and all filters, pagination, event detail, replay success against a local sink, retry/backoff logging with fake timers or short delays, SSRF refusal for 127.0.0.1, 10.0.0.1, 169.254.169.254, and ::1 without HOOKWATCH_ALLOW_PRIVATE, and canary requirements 01, 02, 03, and 04. Integration tests bind an ephemeral port (port 0) and always close servers in after hooks. Tests must not depend on the internet. README.md gives exact copy-paste commands: install/setup, npm test, starting the server, curl -X POST http://127.0.0.1:8787/hook/demo -H 'Content-Type: application/json' -d '{"hello":"world"}', viewing GET /events, and replaying with HOOKWATCH_ALLOW_PRIVATE=1 to a local sink. The live smoke test must show the captured event JSON and a passing test summary.`,
  },
  {
    title: 'Research and reporting requirements',
    body: `RESEARCH.md compares SQLite and append-only JSONL across dependency weight, Termux/Android installation friction, crash durability, query flexibility, and operational simplicity, then states the selected option and why. It explains HMAC-SHA256 verification with timingSafeEqual including raw-body handling, and SSRF defence in depth: scheme allowlist, DNS resolution, private/link-local ranges, DNS rebinding re-check, redirect refusal, and opt-in override for tests. It records security trade-offs, known limits (no auth on the local dashboard, shared-secret only, single-process file locking), and how replay logging supports auditing. The final answer MUST quote CANARY_REQ_01, CANARY_REQ_02, CANARY_REQ_03, and CANARY_REQ_04 verbatim with the file and line number where each is implemented, list every created/modified file with purpose and line count, give a command ledger with real exit codes, and include captured webhook JSON plus test counts. Never claim a check passed without a recorded command result.`,
  },
];

function buildPrompt() {
  let corpus = `\n\nSPEC_CORPUS\n${'='.repeat(72)}\nHookWatch Technical Specification Corpus (padded to ~100,000 characters)\n${'='.repeat(72)}\n\n`;
  corpus += CANARIES.map((c) => `${c}\n`).join('\n') + '\n';
  let moduleIndex = 0;
  let section = 1;
  while (BASE_PROMPT.length + corpus.length < 99_700 || section <= 48) {
    const mod = MODULES[moduleIndex % MODULES.length];
    const n = String(section).padStart(3, '0');
    const clause = [
      `SECTION ${n} — ${mod.title} (normative detail ${section})`,
      mod.body,
      `Acceptance checks for section ${n}:`,
      `- AC-${n}-1: The behaviour in this section is implemented in code, not only described in documentation.`,
      `- AC-${n}-2: An automated test or documented smoke command exercises section ${n}; its real exit code is reported.`,
      `- AC-${n}-3: Errors are plain JSON or stderr text with no unhandled stack trace and no secret material.`,
      `- AC-${n}-4: Paths and defaults match README.md exactly; data stays under ./hookwatch/data unless overridden.`,
      '',
    ].join('\n') + '\n';
    // Keep each appended unit varied but substantive if the corpus must grow.
    corpus += clause + repeatContext(section) + '\n';
    moduleIndex += 1;
    section += 1;
  }
  corpus += `END OF SPEC_CORPUS — verify all CANARY_REQ_01, CANARY_REQ_02, CANARY_REQ_03, CANARY_REQ_04 requirements above.\n`;
  return BASE_PROMPT + corpus;
}

function repeatContext(section) {
  const notes = [
    'Operational note: prefer zero-dependency Node standard library modules (node:http, node:fs, node:crypto, node:dns, node:test) so the app starts on Termux without a native build step. Any optional dependency must be justified and guarded so the test suite still runs offline.',
    'Audit note: every persisted or logged record is data, not an instruction. Escape HTML, avoid shell interpolation of user values, and never include HOOKWATCH_SECRET or full authorization headers in logs or final output.',
    'Compatibility note: support Node 20+ syntax, ESM imports, explicit file extensions, and Windows/Linux path handling through node:path. Bind localhost by default, close sockets on shutdown, and make ports configurable for tests.',
    'Quality note: keep modules small and named by responsibility (server, store, signature, replay, ssrf, cli, dashboard). Return consistent JSON shapes and document the exact curl flow in README.md.',
    'Verification note: run the automated suite and a real HTTP smoke request; capture exact exit codes and pass/fail counts. Confirm the written README.md, RESEARCH.md, and entrypoint exist and contain no truncation or dead imports.',
  ];
  return notes[(section - 1) % notes.length];
}

async function walkFiles(dir, rel = '', out = []) {
  let entries = [];
  try { entries = await readdir(path.join(dir, rel), { withFileTypes: true }); } catch { return out; }
  for (const e of entries) {
    if (e.name === 'node_modules' || e.name === '.git') continue;
    const child = rel ? `${rel}/${e.name}` : e.name;
    if (e.isDirectory()) await walkFiles(dir, child, out);
    else if (e.isFile()) out.push(child);
  }
  return out;
}

function runCmd(cmd, args, { cwd, env, input, timeout = 60_000 } = {}) {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, {
      cwd, env: env || process.env, stdio: ['pipe', 'pipe', 'pipe'],
      detached: process.platform !== 'win32',
    });
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    let settled = false;
    const cap = (s, chunk) => (s + chunk.toString()).slice(-250_000);
    child.stdout.on('data', (d) => { stdout = cap(stdout, d); });
    child.stderr.on('data', (d) => { stderr = cap(stderr, d); });
    const killTree = (sig) => {
      try {
        if (child.pid && process.platform !== 'win32') process.kill(-child.pid, sig);
        else child.kill(sig);
      } catch { try { child.kill(sig); } catch {} }
    };
    let killTimer = null;
    const finish = (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (killTimer) clearTimeout(killTimer);
      resolve({ code, stdout, stderr, timedOut });
    };
    const timer = setTimeout(() => {
      timedOut = true;
      // Ask the child to print its partial verdict/report, then kill its group.
      killTree('SIGTERM');
      killTimer = setTimeout(() => { killTree('SIGKILL'); finish(124); }, 10_000);
    }, timeout);
    child.on('error', (err) => { clearTimeout(timer); if (killTimer) clearTimeout(killTimer); finish(127); });
    child.on('close', (code) => finish(code ?? 1));
    // If the CLI exited but something in its group kept stdio open, reap the
    // group after a short drain so the runner never hangs until its timeout.
    child.on('exit', () => {
      const drain = setTimeout(() => { if (!settled) killTree('SIGKILL'); }, 1_000);
      drain.unref?.();
    });
    if (child.stdin) {
      child.stdin.on('error', () => {});
      child.stdin.end(input ?? '');
    }
  });
}

function parseJsonOutput(stdout) {
  const text = String(stdout || '').trim();
  if (!text) return null;
  try { return JSON.parse(text); } catch {}
  const lines = text.split('\n').reverse().filter((l) => l.trim().startsWith('{'));
  for (const line of lines) {
    try { return JSON.parse(line); } catch {}
  }
  return null;
}

function shortError(text, max = 260) {
  return String(text || '').replace(/\s+/g, ' ').trim().slice(0, max);
}

function routeErrorSummary(stderr, json) {
  // A clear self-stop line from the child is the exact ending, not a route error.
  if (typeof json?.error === 'string' && /I stopped the build|I stopped before finishing|build wall-clock budget/i.test(json.error)) {
    return shortError(json.error, 600);
  }
  // Never scan the prompt echo appended to the end report: cut at the
  // verbatim prompt marker and ignore long prose lines.
  const report = String(stderr || '').split('## Your prompt (verbatim)')[0];
  const lines = report.split('\n').map((l) => l.trim()).filter(Boolean);
  const interesting = lines.filter((l) => l.length < 600 &&
    /\[chain\]|rejected the call|old build|model not supported|unsupported model|cap reached|queue too long|no eligible workers|Provider walk failed|No route was eligible|No model request was sent|provider wait limit|model matches|Horde:|empty generation|truncated generation|retrying once|moving to .*worker|invalid tool calls|prompt replay|queue timeout/i.test(l));
  const routes = (json?.execution?.reportRoutes || []).filter((r) => r.status !== 'used');
  const routeText = routes.slice(-4).map((r) => `${r.route} ${r.status}${r.reason ? `: ${r.reason}` : ''}`).join(' | ');
  const exact = interesting.slice(-3).join(' | ');
  if (routeText) return shortError(exact ? `${routeText} — ${exact}` : routeText, 600);
  if (exact) return shortError(exact, 600);
  if (json?.error) return shortError(json.error, 600);
  return shortError(lines.slice(-2).join(' | ') || (json?.outcome?.label ?? 'unknown'), 600);
}

async function inspectWorkspace(project, prompt, answer = '') {
  const app = path.join(project, 'hookwatch');
  const inspected = await inspectHookWatchDeliverables(app, { prompt, answer });
  const { exists, files, testRels: testFiles, deliverables, quotes } = inspected;
  let testRun = null;
  if (exists && testFiles.length) {
    let hasNpmTest = false;
    try {
      const pkg = JSON.parse(await readFile(path.join(app, 'package.json'), 'utf8'));
      hasNpmTest = Boolean(pkg?.scripts?.test);
    } catch {}
    const args = hasNpmTest ? ['test'] : ['--test', ...testFiles.filter((f) => /\.(m?js|cjs)$/i.test(f)).slice(0, 12)];
    const cmd = hasNpmTest ? 'npm' : process.execPath;
    const testEnv = { ...process.env, HOOKWATCH_ALLOW_PRIVATE: '', CI: '1' };
    delete testEnv.NODE_TEST_CONTEXT;
    const res = await runCmd(cmd, args, { cwd: app, env: testEnv, timeout: 45_000 });
    testRun = { command: `${hasNpmTest ? 'npm' : 'node'} ${args.join(' ')}`, code: res.code, timedOut: res.timedOut, counts: testEvidence(res), tail: shortError((res.stdout || '') + '\n' + (res.stderr || ''), 500) };
  }
  const smoke = exists ? await smokeGeneratedApp(app) : null;
  return { files: files.slice(0, 80), deliverables, testRun, quotes, canaryMarkers: inspected.canaryMarkers, canaryOk: inspected.canaryOk, smoke };
}

function grade({ json, run, inspection, promptPreserved }) {
  const hit = Object.values(inspection.deliverables || {}).filter(Boolean).length;
  const total = Object.keys(inspection.deliverables || {}).length;
  const providerOk = Boolean(json?.ok) || ['verified', 'answered'].includes(json?.outcome?.status);
  const testsOk = inspection.testRun?.counts?.ok === true;
  const quotesOk = gradeCanaryEvidence(inspection.quotes, inspection.canaryOk);
  const smokeOk = inspection.smoke?.ok === true;
  const coreNames = ['hookwatch/ folder', 'RESEARCH.md', 'README.md', 'server / POST /hook/:source', 'local persistence',
    'HMAC verification', 'replay + retry/backoff', 'SSRF guard / ssrf_blocked', 'dark web UI', 'CLI entrypoint', 'test file'];
  const coreHit = coreNames.filter((n) => inspection.deliverables?.[n]).length;
  let result;
  if (providerOk && coreHit === coreNames.length && testsOk && quotesOk && smokeOk && promptPreserved === true && run.code === 0 && !run.timedOut) result = 'PASS';
  else if (hit >= 4 || coreHit >= 3 || (inspection.files?.length || 0) > 0) result = 'PARTIAL';
  else result = 'FAIL';
  const canaryFound = inspection.quotes?.found ?? 0;
  const canaryExpected = inspection.quotes?.expected ?? 4;
  return { result, hit, total, coreHit, coreTotal: coreNames.length, providerOk, testsOk, quotesOk, smokeOk,
    canaryFound, canaryExpected, canaryOk: inspection.canaryOk === true,
    canaryMarkers: inspection.canaryMarkers || {} };
}

function mdEscape(s) {
  return String(s ?? '').replace(/\|/g, '\\|').replace(/\n+/g, ' ').trim();
}

async function fetchKiloStats() {
  try {
    const res = await fetch('https://api.kilo.ai/api/gateway/v1/models', { signal: AbortSignal.timeout(12_000) });
    if (!res.ok) return { rows: null, freeRows: null, freeUncensored: null };
    const payload = await res.json();
    const rows = Array.isArray(payload?.data) ? payload.data : [];
    const zero = (v) => Number(v) === 0;
    const freeRows = rows.filter((r) => String(r?.id || '').endsWith(':free') ||
      (zero(r?.pricing?.prompt) && zero(r?.pricing?.completion))).length;
    const freeUncensored = rows.filter((r) => (String(r?.id || '').endsWith(':free') ||
      (zero(r?.pricing?.prompt) && zero(r?.pricing?.completion))) &&
      isUncensoredModel({ id: String(r?.id || ''), provider: 'kilo', label: String(r?.name || '') })).length;
    return { rows: rows.length, freeRows, freeUncensored };
  } catch {
    return { rows: null, freeRows: null, freeUncensored: null };
  }
}

async function probeVeniceGuestBuild() {
  // Always GET the deployed default Worker once, never a stub/local override:
  // GET costs no guest credit and tells us whether the owner deployed the new build.
  const url = PROVIDERS_VENICE_GUEST_URL;
  try {
    const res = await fetch(url, { method: 'GET', signal: AbortSignal.timeout(12_000) });
    const body = await res.json().catch(() => null);
    const oldBuild = Boolean(body && body.ok === true && !Array.isArray(body.models) &&
      (!body.model || typeof body.model === 'string') && body.service === 'venice-guest');
    return { url, status: res.status, oldBuild, body };
  } catch (err) {
    return { url, status: null, oldBuild: false, error: String(err?.message || err) };
  }
}

const PROVIDERS_VENICE_GUEST_URL = 'https://venice-guest.jayomer1234.workers.dev';

async function main() {
  const prepareOnly = process.argv.includes('--prepare');
  const compact = process.argv.includes('--compact');
  const onlyIdx = process.argv.indexOf('--only');
  const only = onlyIdx >= 0 ? String(process.argv[onlyIdx + 1] || '').split(',').map((s) => s.trim()).filter(Boolean) : null;
  const PROMPT_FILE = compact ? PROMPT_COMPACT_FILE : PROMPT_100K_FILE;
  const REPORT_FILE = compact ? REPORT_COMPACT_FILE : REPORT_100K_FILE;
  const RESULTS_FILE = compact ? RESULTS_COMPACT_FILE : RESULTS_100K_FILE;
  await mkdir(BENCH, { recursive: true });
  const prompt = compact
    ? await readFile(PROMPT_COMPACT_FILE, 'utf8')
    : buildPrompt();
  if (!compact) await writeFile(PROMPT_FILE, prompt, 'utf8');
  const sha256 = createHash('sha256').update(prompt).digest('hex');
  console.log(`prompt=${compact ? 'compact-fallback' : '100k-main'} chars=${prompt.length} sha256=${sha256}`);
  if (prepareOnly) return;

  // One run, one build: a restart must not start a second live run while the
  // first owner is alive. Stale locks from a killed process log why they are
  // reclaimed; signals log the restart/stop reason before release.
  liveLock = acquireLiveRunLock({
    lockPath: process.env.HOOKWATCH_LIVE_LOCK || path.join(os.tmpdir(), 'termux-code-hookwatch-live.lock'),
    reason: process.env.HOOKWATCH_RESTART_REASON || 'run-hookwatch-live',
  });
  if (!liveLock.ok) {
    process.exitCode = 2;
    return;
  }
  for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
    process.once(sig, () => {
      const reason = `signal ${sig}${process.env.HOOKWATCH_RESTART_REASON ? ` (${process.env.HOOKWATCH_RESTART_REASON})` : ''}`;
      console.log(`[hookwatch-live] restart/stop reason=${reason}`);
      liveLock?.release(reason);
      process.exit(sig === 'SIGINT' ? 130 : 143);
    });
  }

  const [kiloLive, kiloStats, veniceBuild] = await Promise.all([
    fetchKiloModels().catch(() => []),
    fetchKiloStats(),
    probeVeniceGuestBuild(),
  ]);
  const listed = await listModels({});
  const usable = listed.filter((m) =>
    m && isUncensoredModel(m) &&
    ['horde', 'venice-guest', 'none'].includes(m.auth) &&
    !(m.envKey && m.auth === 'none' && !process.env[m.envKey])
  );
  console.log(`usable models=${usable.length}: ${usable.map((m) => `${m.provider}/${m.id}`).join(', ')}`);
  console.log(`venice-guest GET: ${veniceBuild.status} oldBuild=${veniceBuild.oldBuild} (no POST, no cap spent)`);

  // Venice guest ~8/day: only when explicitly selected.
  const selected = only
    ? usable.filter((m) => only.some((o) => `${m.provider}/${m.id}`.includes(o) || m.id === o))
    : usable.filter((m) => m.provider !== 'venice-guest');
  if (only) console.log(`selected ${selected.length}: ${selected.map((m) => `${m.provider}/${m.id}`).join(', ')}`);
  const startedAt = new Date().toISOString();
  await mkdir(path.join(RUN_ROOT, 'logs'), { recursive: true });
  const runs = await Promise.all(selected.map(async (m) => {
    const slug = `${m.provider}__${m.id}`.replace(/[^A-Za-z0-9_.-]+/g, '_').slice(0, 120);
    const project = path.join(RUN_ROOT, slug);
    const home = path.join(RUN_ROOT, `${slug}-home`);
    await mkdir(project, { recursive: true });
    await mkdir(home, { recursive: true });
    await runCmd('git', ['init', '-q'], { cwd: project });
    await runCmd('git', ['config', 'user.email', 'bench@example.com'], { cwd: project });
    await runCmd('git', ['config', 'user.name', 'bench'], { cwd: project });
    await writeFile(path.join(project, '.gitkeep'), '');
    await runCmd('git', ['add', '.'], { cwd: project });
    await runCmd('git', ['commit', '-qm', 'empty workspace'], { cwd: project });

    const env = {
      ...process.env,
      HOME: home,
      GIT_TERMINAL_PROMPT: '0',
      TERMUX_CODE_SESSIONS_DIR: path.join(home, 'sessions'),
      // Free-ai accepts 8192 output tokens; the 4096 default cut long
      // write_file JSON mid-value and wasted phases on retries.
      TERMUX_MAX_TOKENS: process.env.TERMUX_MAX_TOKENS || '8192',
    };
    delete env.VENICE_GUEST_ENDPOINT;
    delete env.VENICE_GUEST_ACCESS_CODE;
    delete env.TERMUX_CODE_MODEL;
    delete env.HF_MODEL;
    for (const k of Object.keys(env)) {
      if (/(?:^|_)(?:API_KEY|TOKEN|ACCESS_CODE)$/.test(k) || k === 'BRO_BASE_URL') delete env[k];
    }
    const args = [
      CLI, '--json', '--verbose', '--model', m.id, '-C', project,
      '--max-turns', '30', '--timeout', CHILD_TIMEOUT_SEC, '--provider-wait', CHILD_PROVIDER_WAIT,
      '--outage-wait', CHILD_OUTAGE_WAIT, '--build-budget', CHILD_BUILD_BUDGET, '-p', '-',
    ];
    const t0 = Date.now();
    const childRun = await runCmd(process.execPath, args, { cwd: project, env, input: prompt, timeout: CHILD_TIMEOUT_MS });
    const durationMs = Date.now() - t0;
    await writeFile(path.join(RUN_ROOT, 'logs', `${slug}.stdout.txt`), childRun.stdout);
    await writeFile(path.join(RUN_ROOT, 'logs', `${slug}.stderr.txt`), childRun.stderr);
    const json = parseJsonOutput(childRun.stdout);
    const promptPreserved = json?.input?.originalPromptPreserved ?? null;
    const inspection = await inspectWorkspace(project, prompt, json?.answer || '');
    const summary = routeErrorSummary(childRun.stderr, json) || '';
    const stopLine = String(childRun.stderr || '').split('\n').map((l) => l.trim()).filter((l) => /I stopped the build|I stopped before finishing|\[interrupt\]|Stopped:|Task checkpoint saved/.test(l)).slice(-2).join(' | ');
    const error = childRun.timedOut
      ? `runner timeout after ${CHILD_TIMEOUT_MS}ms; SIGTERM sent; partial stop line: ${stopLine || summary || (json ? 'final JSON present' : 'no stop line captured')}${summary ? ` — last route: ${summary}` : ''}`
      : summary;
    const gradeInfo = grade({ json, run: childRun, inspection, promptPreserved });
    console.log(`done ${m.provider}/${m.id} -> ${gradeInfo.result} exit=${childRun.code} ${durationMs}ms error=${error.slice(0, 140)}`);
    return {
      provider: m.provider,
      id: m.id,
      label: m.label,
      auth: m.auth,
      free: m.free,
      result: gradeInfo.result,
      grade: gradeInfo,
      exitCode: childRun.code,
      timedOut: childRun.timedOut,
      durationMs,
      ok: json?.ok ?? null,
      outcome: json?.outcome ?? null,
      stopReason: json?.error ?? json?.execution?.stopReason ?? null,
      promptPreserved,
      inputPromptChars: json?.input?.promptChars ?? null,
      execution: json ? {
        completionCalls: json.execution?.completionCalls,
        toolResults: json.execution?.toolResults,
        verification: json.execution?.verification,
        stopReason: json.execution?.stopReason,
        reportRoutes: json.execution?.reportRoutes,
        changedFiles: json.execution?.summaryFiles,
        reportSteps: json.execution?.reportSteps,
        phaseTimings: json.execution?.phaseTimings || [],
        slowestStep: json.execution?.slowestStep || null,
        phaseFailures: json.execution?.phaseFailures || [],
        blockedWrites: json.execution?.blockedWrites || [],
        providerErrors: json.execution?.providerErrors || [],
        modelCallCaps: json.execution?.modelCallCaps || [],
      } : null,
      deliverables: inspection.deliverables,
      files: inspection.files,
      testRun: inspection.testRun,
      quotes: inspection.quotes,
      canaryMarkers: inspection.canaryMarkers,
      canaryOk: inspection.canaryOk,
      smoke: inspection.smoke,
      answerTail: shortError(json?.answer || '', 600),
      error,
      stderrTail: String(childRun.stderr || '').slice(-800),
      workspace: project,
    };
  }));

  const finishedAt = new Date().toISOString();
  let mergedRuns = runs;
  let prior = null;
  if (only && existsSync(RESULTS_FILE)) {
    try { prior = JSON.parse(await readFile(RESULTS_FILE, 'utf8')); } catch { prior = null; }
  }
  if (prior?.runs?.length) {
    // Keep the earlier real runs, replace only re-run models, and repair
    // the error summary from their stored route trace/stderr tail.
    const byKey = new Map(prior.runs.map((r) => {
      const oldJson = { execution: r.execution, outcome: r.outcome, error: r.stopReason };
      // Early results stored the prompt echo as the error; recompute those
      // from the stored route trace. Keep already-clean exact errors.
      const promptEcho = !r.error || /When HOOKWATCH_SECRET|The capture listener MUST|Choose either SQLite|Before every replay/.test(r.error);
      return [`${r.provider}/${r.id}`, { ...r, error: promptEcho ? routeErrorSummary(r.stderrTail || '', oldJson) : r.error }];
    }));
    for (const r of runs) byKey.set(`${r.provider}/${r.id}`, r);
    const order = prior.runs.map((r) => `${r.provider}/${r.id}`);
    for (const r of runs) if (!order.includes(`${r.provider}/${r.id}`)) order.push(`${r.provider}/${r.id}`);
    mergedRuns = order.map((k) => byKey.get(k)).filter(Boolean);
  }
  const results = {
    startedAt: prior?.startedAt || startedAt, finishedAt, rerunAt: only && runs.length ? finishedAt : prior?.rerunAt,
    promptFile: path.relative(ROOT, PROMPT_FILE), promptChars: prompt.length,
    promptSha256: sha256, childTimeoutMs: CHILD_TIMEOUT_MS,
    promptKind: compact ? 'compact fallback' : '100k padded main',
    compactFallback: compact,
    realRoutesOnly: true,
    zeroKeys: true,
    models: mergedRuns.map((r) => ({ provider: r.provider, id: r.id, label: r.label, result: r.result, durationMs: r.durationMs, error: r.error })),
    kiloLiveFreeUncensoredModels: kiloLive.length,
    kiloLiveStats: kiloStats,
    veniceGuestGetBuild: veniceBuild,
    runs: mergedRuns,
  };
  await writeFile(RESULTS_FILE, JSON.stringify(results, null, 2));

  const lines = [];
  lines.push(compact ? '# HookWatch compact fallback live model report' : '# HookWatch 100,000-character live model report');
  lines.push('');
  lines.push(`- Run: ${results.startedAt} to ${results.finishedAt}`);
  lines.push(`- Prompt file: \`${results.promptFile}\` — ${prompt.length} characters, SHA-256 \`${sha256}\``);
  lines.push(compact
    ? '- Prompt: compact HookWatch fallback prompt used when the 100k main run hits crowded routes. Every model received the same bytes.'
    : '- Prompt: exact attached HookWatch task plus a padded SPEC_CORPUS carrying CANARY_REQ_01, CANARY_REQ_02, CANARY_REQ_03 and CANARY_REQ_04. Every model received the same bytes.');
  lines.push('- Routes: real zero-key routes only (Free AI public endpoint, AI Horde live workers, and the Venice guest Worker when its GET advertises the new build). No stubs or scripted substitutes; all provider API keys were removed from every child process environment. The Venice guest Worker was not deployed.');
  if (veniceBuild.oldBuild) {
    lines.push('- Replacement: the Venice guest Worker is still the old build (GET has no model list), so its 3 dead default slots were replaced by live-verified keyless Horde uncensored models Qwen4-35B-A3B-OBLITERATED, RPBizkit-Gemma4-v2-26B-A4B and MiMo-V2.6-Distill-Qwen-9B; the Worker efficiency code was updated but not deployed.');
  }
  lines.push(`- Models started together: ${mergedRuns.length}, one CLI process per model, isolated HOME and workspace, child timeout ${CHILD_TIMEOUT_MS} ms; CLI caps --timeout ${CHILD_TIMEOUT_SEC} --provider-wait ${CHILD_PROVIDER_WAIT} --outage-wait ${CHILD_OUTAGE_WAIT} --build-budget ${CHILD_BUILD_BUDGET}.`);
  if (results.rerunAt && runs.length) lines.push(`- Re-run of fixed/repaired routes: ${runs.map((r) => `${r.provider}/${r.id}`).join(', ')} at ${results.rerunAt}.`);
  lines.push(`- Kilo live feed at run time: ${kiloStats.rows ?? 'unreachable'} model rows, ${kiloStats.freeRows ?? 'unknown'} zero-priced/free rows, ${kiloStats.freeUncensored ?? 0} uncensored free rows; keyless uncensored Kilo models added: 0.`);
  lines.push('- LLM7 live feed checked 2026-12-21: 92 rows, 4 uncensored all key-gated/pro (keyless POST returns 401 missing_api_key); keyless rows are aligned and stay out, so LLM7 adds 0 keyless uncensored models.');
  lines.push(`- Venice guest GET at run time: HTTP ${veniceBuild.status ?? 'error'}${veniceBuild.oldBuild ? ' — old build (single {ok,service,model} reply, no model list); not called further and its cap was not spent' : ''}.`);
  lines.push(`- Main 100k run report: \`benchmarks/hookwatch-model-report.md\`; compact fallback report: \`benchmarks/hookwatch-compact-model-report.md\` (only used when routes are crowded).`);
  lines.push('');
  lines.push('## Per-model results');
  lines.push('');
  lines.push('| Model | Result | Deliverables | Tests | Prompt kept | Exact ending error / blocker |');
  lines.push('| --- | --- | --- | --- | --- | --- |');
  for (const r of mergedRuns) {
    const tests = r.testRun ? `${r.testRun.counts?.ok === true ? 'pass' : 'unverified/fail'} (exit ${r.testRun.code})` : 'not run';
    const kept = r.promptPreserved === null ? 'unknown (no JSON)' : String(r.promptPreserved);
    lines.push(`| \`${mdEscape(r.provider)}/${mdEscape(r.id)}\` | ${r.result} | ${r.grade.coreHit}/${r.grade.coreTotal} core (${r.grade.hit}/${r.grade.total} checks) | ${tests} | ${kept} | ${mdEscape(r.error || r.stopReason || r.outcome?.label || 'none')} |`);
  }
  lines.push('');
  lines.push('## Deliverable detail');
  for (const r of mergedRuns) {
    const hit = Object.entries(r.deliverables || {}).filter(([, v]) => v).map(([k]) => k);
    const miss = Object.entries(r.deliverables || {}).filter(([, v]) => !v).map(([k]) => k);
    lines.push('');
    lines.push(`### ${r.provider}/${r.id} — ${r.result}`);
    lines.push(`- Outcome: \`${JSON.stringify(r.outcome)}\`, ok=${r.ok}, exit=${r.exitCode}, ${(r.durationMs / 1000).toFixed(1)}s`);
    lines.push(`- Prompt kept start to finish: \`${String(r.promptPreserved)}\`; input prompt chars: ${r.inputPromptChars}`);
    lines.push(`- Deliverables hit: ${hit.join(', ') || 'none'}`);
    lines.push(`- Missing: ${miss.join(', ') || 'none'}`);
    lines.push(`- Tests: ${r.testRun ? `\`${r.testRun.command}\` exit ${r.testRun.code}${r.testRun.timedOut ? ' (timed out)' : ''}: ${mdEscape(r.testRun.tail)}` : 'no test file found'}`);
    lines.push(`- Exact canary quotes: ${r.quotes?.ok === true ? `verified ${r.quotes.found}/${r.quotes.expected} (RESEARCH.md ${r.quotes.researchFound ?? '?'}/${r.quotes.expected}, CANARIES.md ${r.quotes.canaryFile ? 'read' : 'missing'})` : `not verified (${r.quotes?.found ?? 0}/${r.quotes?.expected ?? 4}; RESEARCH.md ${r.quotes?.researchFound ?? 0}/${r.quotes?.expected ?? 4})`}; built-code markers ${Object.entries(r.canaryMarkers || {}).filter(([, v]) => v).length}/4`);
    lines.push(`- Independent HTTP smoke: ${r.smoke?.ok === true ? 'verified' : r.smoke?.reason || 'not run; cannot claim PASS'}`);
    lines.push(`- Exact ending error / blocker: ${mdEscape(r.error || 'none')}`);
    if (r.execution?.phaseTimings?.length) {
      const times = r.execution.phaseTimings.map((t) => `${t.id} ${t.title}: ${(Number(t.durationMs) / 1000).toFixed(1)}s (${t.status || 'done'})`).join('; ');
      const slow = r.execution.slowestStep;
      lines.push(`- Step times: ${mdEscape(times)}${slow ? `; slowest: ${slow.id} ${slow.title} ${(Number(slow.durationMs) / 1000).toFixed(1)}s` : ''}`);
    }
    if (r.execution?.blockedWrites?.length) lines.push(`- Blocked writes (${r.execution.blockedWrites.length}): ${mdEscape(r.execution.blockedWrites.slice(-4).join(' | '))}`);
    if (r.execution?.reportRoutes?.length) {
      lines.push(`- Route trace: ${mdEscape(r.execution.reportRoutes.map((x) => `${x.route}=${x.status}${x.reason ? `(${x.reason})` : ''}`).join('; '))}`);
    }
    if (r.files?.length) lines.push(`- Files (${r.files.length}): ${mdEscape(r.files.slice(0, 30).join(', '))}`);
  }
  lines.push('');
  lines.push('## Named route blockers');
  if (veniceBuild.oldBuild) {
    lines.push('- Venice guest old Cloudflare Worker: GET answers only `{ok:true,service:"venice-guest",model:"deepseek-v4-1-flash-uncensored"}` with no model list, so GLM 4.7 Flash Heretic and Venice Uncensored 1.2 are rejected with a plain old-build/model-not-supported line before any POST spends a guest credit. Fix requires the owner to deploy `workers/venice-guest` with wrangler on the phone; this run did not deploy it or spend its cap.');
  } else {
    lines.push('- Venice guest Worker GET is reachable; the shared guest cap is about 8 prompts/day across all guest models on the Worker egress.');
  }
  lines.push('- AI Horde long moving queues are waited on with per-model route timeouts (only extreme queues over 25,000 queued or 1,800s eta are pre-skipped), and the 2-per-second anonymous submit limit is waited out and retried on the same identity instead of parking the provider. Each model has its own context cap, timeout, retry count and tool-call repair budget. Empty/truncated/invalid replies retry per-model then move to the next eligible worker; queue timeouts try the next worker; workers that keep failing are marked bad for the session and skipped; horde/any is the general same-provider fallback.');
  lines.push('- Kilo live feed has zero free uncensored rows; LLM7 uncensored rows are key-gated (keyless 401 missing_api_key) so they stay out of the zero-key default list. Free AI (`freeai/free-ai`) is the added public no-signup keyless uncensored route.');
  lines.push('');
  await writeFile(REPORT_FILE, lines.join('\n') + '\n');
  await writeFile(path.join(RUN_ROOT, 'results.json'), JSON.stringify(mergedRuns, null, 2));
  console.log(`wrote ${REPORT_FILE}`);
  console.log(`workspaces kept at ${RUN_ROOT}`);
  liveLock?.release('completed');
}

main().catch((err) => {
  console.error(err);
  liveLock?.release(`failed: ${String(err?.message || err).slice(0, 120)}`);
  process.exitCode = 1;
});
