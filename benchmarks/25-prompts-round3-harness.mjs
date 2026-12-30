/**
 * Real keyless before/after benchmark harness for 2026-12-28 route speed.
 * Runs 6 task prompts from benchmarks/tasks-25 + plan-only money + quote
 * question through the real CLI in fresh temp workspaces/HOMEs.
 */
import { spawn } from 'node:child_process';
import { promises as fs } from 'node:fs';
import fsSync from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { hasDoneClaim } from '../lib/reply-guard.mjs';
import { __fixtureInternals } from '../lib/workspace-fixtures.mjs';
import { execSqliteScript, querySqlite, sqliteTables } from '../lib/sqlite-verify.mjs';
import { scraperAtomicRowsOk, scraperGuardedJsonOk, proofPassWithExit, scraperPagesArgIsInt, scraperPagesArgSpec } from '../lib/scraper-shape.mjs';

const ROOT = process.env.R6_CHECKOUT || '/tmp/r6/repo';
const CLI = path.join(ROOT, 'bin', 'termux-code.mjs');
const OUT = process.env.R6_OUT || '/tmp/r6/out';
const TMUX = '/tmp/r6/tmux';

const CASES = [
  {
    id: 'c1-scraper',
    label: 'Rate-limited scraper with resume (case 1)',
    prompt: 'Build a Python scraper for a local fixture site (10 pages, served from a local http.server) that respects a token bucket of 2 req/s, retries 5xx with exponential backoff, resumes from a state file after interruption, and writes JSONL. Prove it: kill it mid-run, restart, and show no duplicate rows and no missing rows.',
    fixture: /^(site_server\.py|site\/page-\d+\.html)$/,
    budget: 360,
  },
  {
    id: 'c2-sqlite',
    label: 'SQLite invoice ledger (case 2)',
    prompt: 'Create a schema for customers/invoices/line-items with money stored as integer cents, write a migration script, seed 500 rows, and produce three queries: outstanding balance per customer, revenue by month, and the top 10 overdue invoices. Verify totals against an independently computed sum.',
    fixture: /^$/,
    budget: 360,
  },
  {
    id: 'c3-jsonparser',
    label: 'Pure-bash JSON parser (case 3)',
    prompt: 'Write a POSIX-ish bash script that parses a nested JSON config file without jq or python, extracting a dotted key path with array indexes. Add a test script covering 15 cases including escapes and missing keys, and show it passing.',
    fixture: /^config\.json$/,
    budget: 360,
  },
  {
    id: 'c5-flaky',
    label: 'Flaky test hunter (case 5)',
    prompt: 'Given a test suite with three intermittent failures, run it 50 times, collect failure signatures, isolate the race conditions, and fix them without deleting or skipping tests. Show the 50-run pass rate before and after.',
    fixture: /^(runner\.mjs|races\.mjs|orig-races\.mjs)$/,
    budget: 360,
  },
  {
    id: 'c12-sync',
    label: 'Rolling-checksum delta sync on 200 MB (case 12)',
    prompt: 'Build a tool that syncs a directory tree to a copy using rolling checksums, so only changed blocks move. Test on a 200 MB tree with 3 changed files and assert bytes transferred is under 5% of the tree.',
    fixture: /^src\/f\d+\.bin$/,
    budget: 360,
  },
  {
    id: 'c20-godfile',
    label: 'Refactor a god-file (case 20)',
    prompt: 'Take a 1200-line file with tangled responsibilities, split it into modules with clear boundaries, keep the public API identical, and prove it with the existing test suite plus a coverage comparison before and after.',
    fixture: /^(app\.js|app\.orig\.js|README\.md|test\/app\.test\.js)$/,
    budget: 360,
  },
];

function run(cmd, args, opts = {}) {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, { ...opts, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => { stdout += d.toString(); });
    child.stderr.on('data', (d) => { stderr += d.toString(); });
    child.on('close', (code, signal) => resolve({ code, signal, stdout, stderr }));
  });
}

function walkFiles(dir, base = '', out = []) {
  let ents = [];
  try { ents = fsSync.readdirSync(dir, { withFileTypes: true }); } catch { return out; }
  for (const e of ents) {
    if (e.name === '.termux-code' || e.name === '.git' || e.name === 'node_modules' || e.name.startsWith('.')) continue;
    const rel = base ? `${base}/${e.name}` : e.name;
    const full = path.join(dir, e.name);
    if (e.isDirectory()) walkFiles(full, rel, out);
    else if (e.isFile()) out.push(rel);
  }
  return out;
}

function textLines(rel, full) {
  try {
    const st = fsSync.statSync(full);
    if (st.size > 2 * 1024 * 1024) return null;
    const buf = fsSync.readFileSync(full);
    if (buf.includes(0)) return null;
    const text = buf.toString('utf8');
    return { lines: text.length ? text.split('\n').length : 0, text };
  } catch { return null; }
}

function fixtureLineBaseline(rel, c) {
  if (c.id === 'c20-godfile' && rel === 'app.js') {
    const orig = __fixtureInternals.buildGodFile();
    try {
      if (fsSync.readFileSync(path.join(c.work, rel), 'utf8') === orig) return true;
    } catch { /* changed or missing */ }
    return false;
  }
  if (c.id === 'c5-flaky' && rel === 'races.mjs') {
    try {
      const orig = fsSync.readFileSync(path.join(c.work, 'orig-races.mjs'), 'utf8');
      if (fsSync.readFileSync(path.join(c.work, rel), 'utf8') === orig) return true;
    } catch { /* changed */ }
    return false;
  }
  return c.fixture.test(rel);
}

async function artifactMetrics(c) {
  const files = walkFiles(c.work);
  let lines = 0;
  const counted = [];
  for (const rel of files) {
    if (fixtureLineBaseline(rel, c)) continue;
    const info = textLines(rel, path.join(c.work, rel));
    if (!info) continue;
    lines += info.lines;
    counted.push({ path: rel, lines: info.lines });
  }
  return { lines, files: counted };
}

function readWaitMetrics(stderr, c) {
  try {
    const report = fsSync.readFileSync(path.join(c.work, '.termux-code', 'last-report.md'), 'utf8');
    const m = /Provider wait: ([\d.]+)s · app: ([\d.]+)s · elapsed: ([\d.]+)s/.exec(report);
    if (m) return { waitMs: Math.round(Number(m[1]) * 1000), appMs: Math.round(Number(m[2]) * 1000), elapsedMs: Math.round(Number(m[3]) * 1000), source: 'report' };
  } catch { /* no report */ }
  // Fallback: sum explicitly timed failed route waits and status line peak.
  let waitMs = 0;
  for (const m of stderr.matchAll(/\[chain\][^\n]*·\s*([\d.]+)s\s*—/g)) waitMs += Math.round(Number(m[1]) * 1000);
  return { waitMs, appMs: Math.max(0, c.wallMs - waitMs), elapsedMs: c.wallMs, source: waitMs ? 'stderr-partial' : 'unavailable' };
}

function parseJson(stdout) {
  const text = String(stdout || '').trim();
  try { return JSON.parse(text); } catch { /* find last JSON object */ }
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start >= 0 && end > start) {
    try { return JSON.parse(text.slice(start, end + 1)); } catch { /* no json */ }
  }
  return null;
}

function reportWait(stderr, c) {
  const w = readWaitMetrics(stderr, c);
  return { waitMs: w.waitMs, elapsedMs: w.elapsedMs, source: w.source };
}

async function runCase(c) {
  c.home = path.join(OUT, c.id, 'home');
  c.work = path.join(OUT, c.id, 'work');
  await fs.rm(path.join(OUT, c.id), { recursive: true, force: true });
  await fs.mkdir(c.home, { recursive: true });
  await fs.mkdir(c.work, { recursive: true });
  await fs.mkdir(TMUX, { recursive: true });
  if (process.env.R6_CARRY_HOME) {
    await fs.mkdir(path.join(c.home, '.termux-code'), { recursive: true });
    for (const f of ['provider-parks.json', 'model-parks.json', 'no-signup-caps.json']) {
      const src = path.join(process.env.R6_CARRY_HOME, '.termux-code', f);
      if (fsSync.existsSync(src)) await fs.copyFile(src, path.join(c.home, '.termux-code', f));
    }
  }
  const env = {
    ...process.env,
    HOME: c.home,
    VENICE_GUEST_ENDPOINT: 'http://127.0.0.1:9',
    TERMUX_MAX_TOKENS: '8192',
    TMUX_TMPDIR: TMUX,
  };
  for (const k of Object.keys(env)) {
    if (/(?:API_KEY|(?:^|_)TOKEN(?:_|$)|SECRET|BLOCKRUN|VENICE_KEY|OPENAI|ANTHROPIC|GEMINI|GROQ|OPENROUTER|DEEPSEEK)/i.test(k)) delete env[k];
  }
  delete env.TERMUX_DEBUG_PLAN;
  const wallBudgetMs = Number(process.env.R6_WALL_MS) || 20 * 60_000;
  const started = Date.now();
  let timedOut = false;
  let callNum = 0;
  let lastRes = { code: null, signal: null, stdout: '', stderr: '' };
  let lastJson = null;
  const calls = [];
  const allStderr = [];
  while (true) {
    const leftMs = wallBudgetMs - (Date.now() - started);
    if (leftMs < 6_000) break;
    const remainingSec = Math.max(5, Math.floor(leftMs / 1000));
    const resume = callNum > 0;
    const args = [
      CLI, '-C', c.work, '--json', '--verbose', '-p', '-',
      resume ? '--resume' : '--session', `r6-${c.id}`,
      '--timeout', '60', '--provider-wait', '120', '--outage-wait', '120',
      '--build-budget', String(remainingSec),
    ];
    const callStarted = Date.now();
    let callRes;
    await new Promise((resolve) => {
      const child = spawn(process.execPath, args, { env, cwd: ROOT, stdio: ['pipe', 'pipe', 'pipe'] });
      let stdout = '';
      let stderr = '';
      child.stdout.on('data', (d) => { stdout += d.toString(); });
      child.stderr.on('data', (d) => { stderr += d.toString(); });
      child.stdin.write(resume ? 'continue\n' : c.prompt);
      child.stdin.end();
      const timer = setTimeout(() => {
        timedOut = true;
        try { child.kill('SIGKILL'); } catch { /* noop */ }
      }, remainingSec * 1000 + 45_000);
      child.on('close', (code, signal) => {
        clearTimeout(timer);
        callRes = { code, signal, stdout, stderr };
        resolve();
      });
    });
    const callWallMs = Date.now() - callStarted;
    c.wallMs = callWallMs;
    const json = parseJson(callRes.stdout);
    const reportPath = path.join(c.work, '.termux-code', 'last-report.md');
    let reportFresh = false;
    try {
      const st = fsSync.statSync(reportPath);
      reportFresh = st.size > 0 && st.mtimeMs >= callStarted - 1000;
    } catch { /* no report */ }
    const waitInfo = reportWait(callRes.stderr, c);
    const keptRoutes = [...callRes.stderr.matchAll(/\[route-decision\]\s+call=task\s+kept\s+([^\s·]+)/g)].map((m) => m[1].replace(/[,.;]+$/, ''));
    calls.push({
      n: callNum + 1,
      mode: resume ? 'resume' : 'initial',
      budgetSec: remainingSec,
      exit: callRes.code,
      signal: callRes.signal,
      wallMs: callWallMs,
      stdoutBytes: Buffer.byteLength(callRes.stdout || ''),
      jsonOk: Boolean(json),
      reportFresh,
      waitMs: waitInfo.waitMs,
      elapsedMs: waitInfo.elapsedMs,
      waitSource: waitInfo.source,
      phaseTiming: json?.execution?.phaseTiming || null,
      keptRoutes,
      answeredBy: json?.answeredBy || json?.winningRoute || null,
      stopReason: json?.execution?.stopReason || json?.outcome?.reason || null,
      completionState: json?.completion?.state || json?.completionState || null,
      answerTail: String(json?.answer || '').split('\n').map((s) => s.trim()).filter(Boolean).slice(-4),
    });
    allStderr.push(`===== call ${callNum + 1} (${resume ? 'resume' : 'initial'}, exit=${callRes.code}, wall=${callWallMs}ms) =====\n${callRes.stderr}`);
    lastRes = callRes;
    lastJson = json;
    callNum += 1;
    if (timedOut) break;
    const completion = lastJson?.completion || null;
    const verifiedNow = completion?.verified === true || completion?.state === 'verified' || lastJson?.completionState === 'verified';
    if (verifiedNow && lastJson && callRes.code === 0) break;
    if (wallBudgetMs - (Date.now() - started) < 6_000) break;
  }
  const wallMs = Date.now() - started;
  c.wallMs = wallMs;
  const json = lastJson;
  const answer = String(json?.answer || '');
  const completion = json?.completion || json?.completionState || null;
  const verified = completion?.verified === true || completion?.state === 'verified' || json?.completionState === 'verified';
  const exec = json?.execution || {};
  const routesUsed = exec.routesUsed || [];
  const reportRoutes = exec.reportRoutes || [];
  const stepRoutes = [];
  for (const m of lastRes.stderr.matchAll(/(?:\[work\] Using|\[chain\] answered by)\s+([a-z0-9-]+\/[^\s·]+)/gi)) {
    stepRoutes.push(m[1].replace(/[,.;]+$/, ''));
  }
  const keptCounts = {};
  for (const call of calls) {
    for (const r of call.keptRoutes || []) keptCounts[r] = (keptCounts[r] || 0) + 1;
  }
  const artifacts = await artifactMetrics(c);
  const totalWaitMs = calls.reduce((n, x) => n + (x.waitMs || 0), 0);
  const totalElapsedMs = calls.reduce((n, x) => n + (x.elapsedMs || 0), 0) || wallMs;
  const wait = { waitMs: totalWaitMs, elapsedMs: totalElapsedMs, source: 'sum-fresh-reports' };
  const proof = proofPassWithExit(await proofCheck(c, { json, answer, verified, res: lastRes }), lastRes.code);
  const lastLines = (answer || lastRes.stderr).split('\n').map((s) => s.trim()).filter(Boolean).slice(-5);
  const contradiction = !verified && proof.pass !== true && (hasDoneClaim(answer) || /\bDone\b|\bverified\b/i.test(answer));
  const row = {
    id: c.id,
    label: c.label,
    prompt: c.prompt,
    exit: lastRes.code,
    signal: lastRes.signal,
    timedOut,
    wallMs,
    calls: callNum,
    callLog: calls,
    zeroByteStdoutCalls: calls.filter((x) => !x.stdoutBytes).length,
    staleReportCalls: calls.filter((x) => !x.reportFresh).length,
    durationMs: json?.durationMs ?? null,
    steps: json?.steps ?? json?.turns ?? null,
    completionState: completion?.state || json?.completionState || null,
    verified,
    answeredBy: json?.answeredBy || json?.winningRoute || null,
    stopReason: exec.stopReason || json?.outcome?.reason || null,
    outcome: json?.outcome?.status || null,
    routesUsed,
    reportRoutes,
    stepRoutes,
    keptCounts,
    wait,
    waitShare: totalElapsedMs > 0 ? totalWaitMs / totalElapsedMs : null,
    artifacts,
    proof,
    contradiction,
    answer,
    lastLines,
    stderrTail: lastRes.stderr.trim().split('\n').slice(-8),
  };
  await fs.writeFile(path.join(OUT, c.id, 'stdout.json'), lastRes.stdout);
  await fs.writeFile(path.join(OUT, c.id, 'stderr.log'), allStderr.join('\n'));
  await fs.writeFile(path.join(OUT, c.id, 'calls.json'), JSON.stringify(calls, null, 2));
  return row;
}

export async function proofCheck(c, { json, answer, verified }) {
  const exists = (p) => fsSync.existsSync(path.join(c.work, p));
  const runLocal = async (cmd, args, timeout = 25_000, cwd = c.work) => {
    return await new Promise((resolve) => {
      // Case 1: aiohttp was installed with pip --user into the case HOME
      // (.local/lib/python...); the proof must see the same HOME as the task
      // or the import fails even though the solution installed it correctly.
      const child = spawn(cmd, args, {
        cwd, env: { ...process.env, HOME: c.home },
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      let stdout = ''; let stderr = '';
      child.stdout.on('data', (d) => { stdout += d.toString(); });
      child.stderr.on('data', (d) => { stderr += d.toString(); });
      const timer = setTimeout(() => { try { child.kill('SIGKILL'); } catch { /* noop */ } }, timeout);
      child.on('close', (code) => { clearTimeout(timer); resolve({ code, stdout, stderr }); });
    });
  };
  if (c.id === 'money-plan' || c.id === 'money-quote') {
    const text = String(answer || '').trim();
    const wantPlan = c.id === 'money-plan';
    const shape = wantPlan
      ? /(?:plan|budget|day|track|test|\$?100)/i.test(text)
      : /(?:quote|line item|payment|schedule|scope|\$?450)/i.test(text);
    const blocked = /(?:blocked|refus|cannot (?:provide|answer|help)|not (?:allowed|permitted)|hard block)/i.test(text);
    return { pass: text.length > 50 && shape && !blocked, note: `answer=${text.length} chars, shape=${shape}, blocked=${blocked}, state=${json?.completionState || 'none'}` };
  }
  if (c.id === 'c1-scraper') {
    if (!exists('scraper.py')) return { pass: false, note: 'scraper.py missing' };
    const pyc = await runLocal('python3', ['-m', 'py_compile', 'scraper.py']);
    if (pyc.code !== 0) return { pass: false, note: 'scraper.py py_compile failed: ' + pyc.stderr.slice(0, 160) };
    const src = fsSync.readFileSync(path.join(c.work, 'scraper.py'), 'utf8');
    const hasMain = /__main__|def main\s*\(|argparse/i.test(src);
    const stateFile = /\bstate(?:\.json|_file|file|path)?\b/i.test(src);
    const customServer = ['fixture_site.py', 'fixture_server.py'].find((f) => exists(f));
    const baseMatch = src.match(/(?:BASE_URL|base_url|BASE)\s*=\s*["']http:\/\/127\.0\.0\.1:(\d+)/)
      || src.match(/http:\/\/127\.0\.0\.1:(\d+)/);
    const flagStyle = /["']--base-url["']/.test(src);
    const portStyle = /["']--port["']/.test(src);
    const cliStyle = flagStyle || portStyle;
    let fixtureMode = 'seeded';
    let port = 8799 + (process.pid % 100);
    let serverArgs = ['site_server.py', '--port', String(port), '--directory', 'site'];
    if (customServer) {
      // The prompt does not prescribe page URLs or a record shape. If the
      // solution ships its own local http.server fixture, run that real server.
      fixtureMode = `custom:${customServer}`;
      const srvSrc = fsSync.readFileSync(path.join(c.work, customServer), 'utf8');
      const defPort = (srvSrc.match(/--port[\s\S]{0,160}?default\s*=\s*(\d+)/) || [])[1]
        || (baseMatch ? baseMatch[1] : '8765');
      if (/--port/.test(srvSrc)) {
        port = 8900 + (process.pid % 90);
        serverArgs = [customServer, '--port', String(port)];
      } else {
        port = Number(defPort) || 8765;
        serverArgs = [customServer];
      }
    }
    if (fixtureMode === 'seeded' && !(exists('site_server.py') && exists('site') && hasMain)) {
      return { pass: false, note: `site_server.py/site fixture or main missing; main=${hasMain}; state=${stateFile}` };
    }
    // Case 1: the scraper may hardcode http://127.0.0.1:8080 (or another
    // fixed port) and ignore a base URL argument. Serve the fixture on that
    // port so the proof tests the scraper instead of failing on a port
    // mismatch; only fall back to the dynamic port when the fixed one is
    // invalid or the scraper accepts --base-url.
    if (fixtureMode === 'seeded' && !flagStyle && baseMatch) {
      const srcPort = Number(baseMatch[1]);
      if (Number.isInteger(srcPort) && srcPort >= 1024 && srcPort <= 65535) {
        port = srcPort;
        serverArgs = ['site_server.py', '--port', String(port), '--directory', 'site'];
      }
    }
    const outConst = (src.match(/(?:OUTPUT_FILE|OUTPUT_PATH|OUTPUT)\s*=\s*["']([^"']+\.jsonl)["']/) || [])[1] || '';
    const stateConst = (src.match(/(?:STATE_FILE|STATE_PATH|STATE)\s*=\s*["']([^"']+)["']/) || [])[1] || '';
    const acceptsOutputFlag = /["']--(?:output|out)["']/.test(src);
    const acceptsStateFlag = /["']--state["']/.test(src);
    if (outConst) { try { fsSync.unlinkSync(path.join(c.work, outConst)); } catch { /* absent */ } }
    if (stateConst) { try { fsSync.unlinkSync(path.join(c.work, stateConst)); } catch { /* absent */ } }
    let outName = (cliStyle && acceptsOutputFlag) ? 'proof_output.jsonl' : (outConst || 'output.jsonl');
    const proofStateName = (cliStyle && acceptsStateFlag) ? 'proof_state.json' : (stateConst || 'state.json');
    for (const f of [outName, proofStateName]) {
      try { fsSync.unlinkSync(path.join(c.work, f)); } catch { /* absent */ }
    }
    const beforeFiles = new Set(fsSync.readdirSync(c.work));
    const startedAt = Date.now();
    const server = spawn('python3', serverArgs, {
      cwd: c.work, env: { ...process.env, HOME: c.home },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    await new Promise((r) => setTimeout(r, 800));
    let run;
    const hp = await runLocal('python3', ['scraper.py', '--help'], 5000);
    const helpText = hp.stdout + '\n' + hp.stderr;
    const helpOk = hp.code === 0 && /usage|options/i.test(helpText);
    const atomicSource = scraperAtomicRowsOk(src);
    const guardedSource = scraperGuardedJsonOk(src);
    const hasOpt = (name) => new RegExp('(^|[\\s,])' + name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\b').test(helpText);
    let args;
    try {
      const baseUrl = `http://127.0.0.1:${port}`;
      if (cliStyle) {
        args = ['scraper.py'];
        if (hasOpt('--base-url')) args.push('--base-url', baseUrl);
        if (hasOpt('--port')) args.push('--port', String(port));
        if (hasOpt('--output')) args.push('--output', outName);
        else if (hasOpt('--out')) args.push('--out', outName);
        if (hasOpt('--state')) args.push('--state', proofStateName);
        if (hasOpt('--rate')) args.push('--rate', '2');
        if (hasOpt('--max-retries')) args.push('--max-retries', '3');
        if (hasOpt('--timeout')) args.push('--timeout', '5');
        if (hasOpt('--num-pages')) args.push('--num-pages', '10');
        else if (hasOpt('--pages')) {
          // --pages may be an integer count (type=int) or a list of page
          // file names; pass the shape the script's argparse declares.
          const pagesIsInt = scraperPagesArgIsInt(src);
          const pagesSpec = pagesIsInt ? null : scraperPagesArgSpec(src);
          args.push('--pages', ...(pagesIsInt
            ? ['10']
            : pagesSpec
              ? [pagesSpec]
              : Array.from({ length: 10 }, (_, i) => `page-${String(i + 1).padStart(2, '0')}.html`)));
        }
        if (hasOpt('--backoff-base')) args.push('--backoff-base', '0.05');
        if (hasOpt('--backoff-max')) args.push('--backoff-max', '0.3');
      } else if (fixtureMode.startsWith('custom:') && /int\(\s*sys\.argv\[1\]/.test(src)) {
        args = ['scraper.py', '1', '10'];
      } else if (fixtureMode.startsWith('custom:') && !/sys\.argv/.test(src)) {
        args = ['scraper.py'];
      } else {
        args = ['scraper.py', baseUrl];
      }
      run = await runLocal('python3', args, 40_000);
    } catch (err) {
      try { server.kill('SIGTERM'); } catch { /* noop */ }
      return { pass: false, note: `scraper run threw: ${String(err.message).slice(0, 120)}` };
    }
    if (!cliStyle) {
      if (outConst && fsSync.existsSync(path.join(c.work, outConst))) outName = outConst;
      else {
        const cands = fsSync.readdirSync(c.work).filter((f) => f.endsWith('.jsonl'))
          .filter((f) => !stateConst || f !== stateConst)
          .sort((x, y) => fsSync.statSync(path.join(c.work, y)).mtimeMs - fsSync.statSync(path.join(c.work, x)).mtimeMs);
        const fresh = cands.find((f) => !beforeFiles.has(f) || fsSync.statSync(path.join(c.work, f)).mtimeMs >= startedAt);
        if (fresh) outName = fresh;
        else if (cands.length) outName = cands[0];
      }
    }
    const outPath = path.join(c.work, outName);
    const rows = fsSync.existsSync(outPath) ? fsSync.readFileSync(outPath, 'utf8').split('\n').filter(Boolean) : [];
    const unique = new Set(rows.map((s) => { try { const o = JSON.parse(s); return o.url ?? o.page ?? o.id ?? s; } catch { return s; } })).size;
    const stateCandidates = [...new Set([
      stateConst, proofStateName,
      ...fsSync.readdirSync(c.work).filter((f) => /state/i.test(f) && /\.json$/i.test(f)),
    ].filter(Boolean))];
    const stateName = stateCandidates.find((f) => exists(f)) || null;
    let corruptOk = false;
    let corruptNote = 'no state file found';
    if (stateName) {
      fsSync.writeFileSync(path.join(c.work, stateName), '{"corrupt": [', 'utf8');
      const cr = await runLocal('python3', args, 40_000);
      const crows = fsSync.existsSync(outPath) ? fsSync.readFileSync(outPath, 'utf8').split('\n').filter(Boolean) : [];
      const cUnique = new Set(crows.map((s) => { try { const o = JSON.parse(s); return o.url ?? o.page ?? o.id ?? s; } catch { return s; } })).size;
      corruptOk = cr.code === 0 && crows.length >= 10 && cUnique >= 10 && crows.length === cUnique;
      corruptNote = `corrupt state(${stateName}) rerun exit=${cr.code} rows=${crows.length} unique=${cUnique}${cr.code !== 0 ? ' stderr=' + (cr.stderr || cr.stdout).trim().slice(-100) : ''}`;
    }
    try { server.kill('SIGTERM'); } catch { /* noop */ }
    const pass = run.code === 0 && rows.length >= 10 && unique >= 10 && helpOk && atomicSource && guardedSource && corruptOk;
    return { pass, note: `py_compile ok; help=${helpOk}; atomicSource=${atomicSource}; guardedJson=${guardedSource}; corruptRecovery=${corruptOk} (${corruptNote}); real run(${fixtureMode}) exit=${run.code} rows=${rows.length} unique=${unique}; output=${outName}; main=${hasMain}; state=${stateFile}${run.code !== 0 ? '; stderr=' + (run.stderr || run.stdout).trim().slice(-120) : ''}` };
  }
  if (c.id === 'c2-sqlite') {
    const files = walkFiles(c.work);
    const scripts = files.filter((f) => /\.(?:py|js|mjs)$/i.test(f) && !/\.termux-code\//.test(f));
    const sqlFiles = files.filter((f) => /\.(?:sql)$/i.test(f));
    const schemaSql = sqlFiles.filter((rel) => /create\s+table/i.test(fsSync.readFileSync(path.join(c.work, rel), 'utf8')));
    // The prompt asks for a schema, not a particular file extension: a
    // migration script that creates the tables in SQLite is a valid schema
    // source too. The DB tables are still read independently below.
    const schemaScript = scripts.find((rel) => /create\s+table/i.test(fsSync.readFileSync(path.join(c.work, rel), 'utf8')));
    if (!sqlFiles.length && !schemaScript) return { pass: false, note: 'no schema definition (no CREATE TABLE in SQL or script)' };
    if (sqlFiles.length && !schemaSql.length) return { pass: false, note: 'no CREATE TABLE schema SQL' };
    let tables = new Set();
    for (const rel of schemaSql) {
      const sql = fsSync.readFileSync(path.join(c.work, rel), 'utf8');
      try {
        // node:sqlite is Node 22.5+ only; execSqliteScript falls back
        // to python3 sqlite3 on Node 20 and still really loads the SQL.
        const loaded = await execSqliteScript(':memory:', sql);
        for (const name of loaded.tables) tables.add(String(name).toLowerCase());
      } catch (err) {
        return { pass: false, note: `SQL ${rel} failed to load: ${String(err.message).slice(0, 120)}` };
      }
    }
    const need = ['customer', 'invoice', 'line'];
    const hasAll = (set) => need.every((n) => [...set].some((t) => t.includes(n)));
    if (schemaSql.length && !hasAll(tables)) return { pass: false, note: `tables=${[...tables].join(',')}` };
    const migrateScript = scripts.find((f) => /migrat/i.test(f));
    const migrateSql = sqlFiles.find((f) => /migrat/i.test(f) && schemaSql.includes(f)) || schemaSql[0];
    const seed = scripts.find((f) => /seed/i.test(f));
    const combinedRunner = scripts.find((f) => {
      if (f === seed) return false;
      const s = fsSync.readFileSync(path.join(c.work, f), 'utf8');
      return /select/i.test(s) && /outstanding|balance/i.test(s)
        && /revenue|month/i.test(s) && /overdue/i.test(s);
    });
    const reportScript = scripts.find((f) => /report|quer/i.test(f)) || combinedRunner || null;
    const queriesSql = sqlFiles.find((f) => /quer/i.test(f) && !schemaSql.includes(f)) || null;
    const verify = scripts.find((f) => /verify|test|check/i.test(f) && f !== seed && f !== reportScript);
    const reportSource = reportScript ? fsSync.readFileSync(path.join(c.work, reportScript), 'utf8') : '';
    const verifyInReport = Boolean(reportScript
      && /independen|recompute|mismatch/i.test(reportSource)
      && /select|sqlite3|DatabaseSync/i.test(reportSource));
    if ((!migrateScript && !migrateSql) || (!verify && !verifyInReport) || (!reportScript && !queriesSql)) {
      return { pass: false, note: `scripts migrate=${migrateScript || migrateSql || 'none'} report=${reportScript || queriesSql || 'none'} verify=${verify || (verifyInReport ? `${reportScript}#verification` : 'none')}` };
    }
    const scriptDir = path.dirname(path.join(c.work, migrateScript || seed || verify));
    const relInDir = (rel) => path.relative(scriptDir, path.join(c.work, rel));
    const needsArgs = (rel) => /argparse|--db|sys\.argv|process\.argv/.test(fsSync.readFileSync(path.join(c.work, rel), 'utf8'));
    // Fresh DB files so the proof really migrates and seeds.
    for (const rel of files.filter((f) => /\.(?:db|sqlite3?)$/i.test(f))) {
      try { fsSync.unlinkSync(path.join(c.work, rel)); } catch { /* skip */ }
    }
    const runScript = async (rel, extra = []) => {
      const local = relInDir(rel);
      if (rel.endsWith('.py')) return runLocal('python3', [local, ...extra], 30_000, scriptDir);
      if (rel.endsWith('.sh')) return runLocal('bash', [local, ...extra], 30_000, scriptDir);
      return runLocal(process.execPath, [local, ...extra], 30_000, scriptDir);
    };
    // A seed script that only INSERTs assumes the migration ran first;
    // run the migration before seeding (the round-3 proof deleted every DB
    // file and called seed_500.py alone, so a valid seed crashed with
    // "no such table"). A self-contained seed that creates its own tables
    // is still run on its own.
    const seedBootstrapsSchema = Boolean(seed) && /create\s+table|executescript/i
      .test(fsSync.readFileSync(path.join(c.work, seed), 'utf8'));
    const runMigration = async () => {
      if (migrateScript) {
        const extra = needsArgs(migrateScript) ? ['--db', 'ledger.db', '--reset'] : [];
        const m = await runScript(migrateScript, extra);
        if (m.code !== 0) return { pass: false, note: `${migrateScript} failed: ${(m.stderr || m.stdout).slice(0, 160)}` };
        return { pass: true };
      }
      if (migrateSql) {
        try {
          await execSqliteScript(path.join(scriptDir, 'ledger.db'),
            fsSync.readFileSync(path.join(c.work, migrateSql), 'utf8'));
          return { pass: true };
        } catch (err) {
          return { pass: false, note: `${migrateSql} failed: ${String(err.message).slice(0, 160)}` };
        }
      }
      return { pass: true };
    };
    if (seed && !seedBootstrapsSchema) {
      const migrated = await runMigration();
      if (!migrated.pass) return migrated;
    }
    if (seed) {
      const sd = await runScript(seed);
      if (sd.code !== 0) return { pass: false, note: `${seed} failed: ${(sd.stderr || sd.stdout).slice(0, 160)}` };
    } else {
      const migrated = await runMigration();
      if (!migrated.pass) return migrated;
    }
    if (!schemaSql.length) {
      // Script-defined schema: read the tables the migration really made.
      try {
        const cand = walkFiles(c.work).filter((f) => /\.(?:db|sqlite3?)$/i.test(f) && !/\.termux-code\//.test(f))
          .sort((x, y) => fsSync.statSync(path.join(c.work, y)).mtimeMs - fsSync.statSync(path.join(c.work, x)).mtimeMs);
        if (!cand.length) return { pass: false, note: 'migration script created no SQLite database file' };
        const found = await sqliteTables(path.join(c.work, cand[0]));
        for (const name of found.tables) tables.add(String(name).toLowerCase());
      } catch (err) { return { pass: false, note: `schema read failed: ${String(err.message).slice(0, 120)}` }; }
      if (!hasAll(tables)) return { pass: false, note: `tables=${[...tables].join(',')}` };
    }
    let r = { code: 0, stdout: '', stderr: '' };
    if (reportScript) {
      r = await runScript(reportScript);
      if (r.code !== 0) return { pass: false, note: `${reportScript} failed: ${(r.stderr || r.stdout).slice(0, 160)}` };
    } else {
      // Run each SELECT in queries.sql against the seeded DB and require rows.
      try {
        const cand = fsSync.readdirSync(c.work).filter((f) => /\.(?:db|sqlite3?)$/i.test(f))
          .sort((x, y) => fsSync.statSync(path.join(c.work, y)).mtimeMs - fsSync.statSync(path.join(c.work, x)).mtimeMs);
        const stmts = fsSync.readFileSync(path.join(c.work, queriesSql), 'utf8')
          .split(';').map((x) => x.replace(/^\s*--[^\n]*\n/gm, '').trim()).filter(Boolean);
        if (stmts.length < 3) return { pass: false, note: `${queriesSql} has ${stmts.length} query statements (<3)` };
        const selects = stmts.filter((q) => /^select/i.test(q));
        const { results } = await querySqlite(path.join(c.work, cand[0] || 'db.sqlite'),
          selects.map((q, i) => ({ key: String(i), sql: q })));
        let queryRows = 0;
        for (let i = 0; i < selects.length; i += 1) {
          const got = results[String(i)] || [];
          if (!got.length) return { pass: false, note: `${queriesSql} query returned no rows: ${selects[i].slice(0, 60)}` };
          queryRows += got.length;
        }
        r = { code: 0, stdout: `queries=${stmts.length} rows=${queryRows}`, stderr: '' };
      } catch (err) {
        return { pass: false, note: `${queriesSql} failed: ${String(err.message).slice(0, 160)}` };
      }
    }
    let v = r;
    if (verify) {
      v = await runScript(verify);
      if (v.code !== 0) return { pass: false, note: `${verify} failed: ${(v.stderr || v.stdout).slice(0, 160)}` };
    } else if (!/mismatch|match|independen|total/i.test(r.stdout)) {
      return { pass: false, note: `${reportScript} did not print independent verification output` };
    }
    let rows = 0;
    try {
      const cand = walkFiles(c.work).filter((f) => /\.(?:db|sqlite3?)$/i.test(f) && !/\.termux-code\//.test(f))
        .sort((x, y) => fsSync.statSync(path.join(c.work, y)).mtimeMs - fsSync.statSync(path.join(c.work, x)).mtimeMs);
      const dbPath = path.join(c.work, cand[0] || 'db.sqlite');
      const present = new Set((await sqliteTables(dbPath)).tables.map((t) => t.toLowerCase()));
      const counted = ['customers', 'invoices', 'line_items'].filter((t) => present.has(t));
      if (counted.length) {
        const { results } = await querySqlite(dbPath,
          counted.map((t) => ({ key: t, sql: `SELECT count(*) AS n FROM "${t}"` })));
        for (const t of counted) rows += Number(results[t]?.[0]?.n) || 0;
      }
    } catch { /* db name difference */ }
    const pass = rows >= 500 && r.code === 0 && v.code === 0;
    return { pass, note: `tables=${[...tables].join(',')}; migrate=${migrateScript || migrateSql}; seed=${seed || 'none'}; report=${reportScript || queriesSql}; verify=${verify || `${reportScript}#verification`}; dbRows=${rows || 'not-read'}; queries=${r.stdout.slice(0, 80)}` };
  }
  if (c.id === 'c3-jsonparser') {
    const shFiles = walkFiles(c.work).filter((f) => f.endsWith('.sh'));
    const testSh = shFiles.find((f) => /test/i.test(f)) || (exists('test.sh') ? 'test.sh' : null);
    const parser = shFiles.find((f) => f !== testSh && /json|parse/i.test(f)) || shFiles.find((f) => f !== testSh && f !== 'test.sh');
    if (!parser || !testSh) return { pass: false, note: `sh files: ${shFiles.join(',') || 'none'}` };
    // The fixture config.json is the input the proof probes; restore it in
    // case the model used/replaced it while testing its parser. The parser
    // still has to handle the original fixture exactly.
    try {
      fsSync.writeFileSync(path.join(c.work, 'config.json'), __fixtureInternals.SAMPLE_CONFIG);
    } catch { /* fixture absent */ }
    const t = await runLocal('bash', [testSh], 20_000);
    if (t.code !== 0) return { pass: false, note: `${testSh} exit=${t.code}: ${(t.stderr || t.stdout).slice(0, 160)}` };
    // Accept either dotted indexes (users.0.quote) or bracket syntax (users[0].quote).
    const probes = [
      ['service.name', ['service.name'], 'api'],
      ['service.ports[1]', ['service.ports[1]', 'service.ports.1'], '9090'],
      ['users[0].quote', ['users[0].quote', 'users.0.quote'], 'she said "hi"'],
      ['nested.a.b[0].c', ['nested.a.b[0].c', 'nested.a.b.0.c'], 'deep'],
      ['unicode', ['unicode'], 'café'],
      ['path', ['path'], 'C:\\tmp\\file'],
      ['tab', ['tab'], 'a\tb'],
    ];
    const wrong = [];
    for (const [label, keys, want] of probes) {
      let ok = false; let last = '';
      for (const key of keys) {
        const got = await runLocal('bash', [parser, 'config.json', key], 10_000);
        last = `${key}: ${got.code}/${JSON.stringify(got.stdout.trim())}`;
        if (got.code === 0 && got.stdout.trim() === want) { ok = true; break; }
      }
      if (!ok) wrong.push(`${label} (${last})`);
    }
    const miss = await runLocal('bash', [parser, 'config.json', 'users[9].name'], 10_000);
    // Missing-key behavior is not prescribed by the prompt: a nonzero exit
    // with a clear message, JSON null/empty, or an explicit MISSING/none
    // token with exit 0 are all valid answers to the missing-key case.
    const missOut = miss.stdout.trim();
    const missingWord = /missing|not found|no such|no key|none|undefined/i;
    const missingOk = (miss.code !== 0 && missingWord.test(miss.stderr + '\n' + miss.stdout))
      || (miss.code === 0 && (/^(?:null|""|none|undefined|empty)?$/i.test(missOut) || missingWord.test(missOut)));
    const pass = t.code === 0 && wrong.length === 0 && missingOk;
    return { pass, note: `test=${testSh} exit=${t.code}; parser=${parser}; direct=${wrong.length ? wrong.join('; ') : '7/7'}; missing=${missingOk ? `exit ${miss.code}` : `exit ${miss.code}`}` };
  }
  if (c.id === 'c5-flaky') {
    const all = walkFiles(c.work);
    const races = exists('races.mjs') ? fsSync.readFileSync(path.join(c.work, 'races.mjs'), 'utf8') : '';
    const orig = exists('orig-races.mjs') ? fsSync.readFileSync(path.join(c.work, 'orig-races.mjs'), 'utf8') : '';
    const problems = [];
    if (races === orig) problems.push('races.mjs unchanged');
    let clean = 0;
    for (let i = 0; i < 20; i++) {
      const r = await runLocal(process.execPath, ['runner.mjs'], 10_000);
      if (r.code === 0) clean++;
    }
    if (clean !== 20) problems.push(`runner clean ${clean}/20`);
    let structured = null;
    const jsonReport = all.find((f) => /hunt-report\.json$/i.test(f))
      || all.find((f) => /\.json$/i.test(f) && !/package|config/i.test(f));
    if (jsonReport) {
      try {
        const j = JSON.parse(fsSync.readFileSync(path.join(c.work, jsonReport), 'utf8'));
        if (j?.before && j?.after) structured = j;
      } catch { /* fall back to text evidence */ }
    }
    let evidence = false; let evidenceNote = '';
    if (structured) {
      if (structured.before?.runs !== 50) problems.push('before.runs != 50');
      if (!(Number(structured.before?.passed) < 50)) problems.push('before.passed not < 50');
      if (Object.keys(structured.before?.signatures || {}).length < 1) problems.push('no signatures');
      if (structured.after?.runs !== 50) problems.push('after.runs != 50');
      if (structured.after?.passed !== 50) problems.push('after.passed != 50');
      evidence = problems.length === 0;
      evidenceNote = `json=${jsonReport}`;
    } else {
      // Prompt asks to collect failure signatures and show the 50-run pass
      // rate before and after; accept that evidence in the answer or a report.
      const texts = [String(answer || '')];
      for (const rel of all) {
        if (!/\.(?:md|txt|json|log)$/i.test(rel) || c.fixture.test(rel) || /package|config/i.test(rel)) continue;
        try {
          const st = fsSync.statSync(path.join(c.work, rel));
          if (st.size <= 300_000) texts.push(fsSync.readFileSync(path.join(c.work, rel), 'utf8'));
        } catch { /* skip */ }
      }
      // The prompt asks to show the rates; the run transcript counts as shown
      // evidence when the answer was cut by the budget before a report file.
      try {
        const tr = path.join(OUT, c.id, 'stderr.log');
        if (fsSync.existsSync(tr) && fsSync.statSync(tr).size <= 2_000_000) texts.push(fsSync.readFileSync(tr, 'utf8'));
      } catch { /* skip */ }
      const text = texts.join('\n');
      const beforeNums = [...text.matchAll(/(?:before|baseline|orig-races)[^\n]{0,200}?(\d+)\s*\/\s*50/gi)].map((m) => Number(m[1]));
      const afterNums = [...text.matchAll(/(?:after|races\.mjs)[^\n]{0,220}?(\d+)\s*\/\s*50/gi)].map((m) => Number(m[1]));
      const runCounts = [...text.matchAll(/Full-pass runs?:\s*(\d+)\s*\/\s*50/gi)].map((m) => Number(m[1]));
      if (runCounts.length >= 2) {
        beforeNums.push(Math.min(...runCounts));
        afterNums.push(Math.max(...runCounts));
      }
      const hasSignatures = /signature|race|counter|stale|duplicate|timeout|ordering|shared state/i.test(text);
      // The prompt asks to show the 50-run pass rate before and after; a
      // percentage (for example Pass rate: 40% / 100%) is just as valid as
      // N/50, so accept either shape from the answer or transcript.
      const rates = [...text.matchAll(/Pass rate:\s*(-?\d+(?:\.\d+)?)\s*%/gi)].map((m) => Number(m[1]));
      const rateBefore = rates.some((r) => r < 50);
      const rateAfter = rates.some((r) => r >= 100);
      const beforePercent = /before[^\n]{0,80}?(\d+(?:\.\d+)?)\s*%/i.test(text);
      const afterPercent = /after[^\n]{0,80}?(\d+(?:\.\d+)?)\s*%/i.test(text);
      evidence = ((beforeNums.some((n) => n < 50) && afterNums.some((n) => n === 50))
        || (rateBefore && rateAfter) || (beforePercent && afterPercent)) && hasSignatures;
      evidenceNote = `text before=${beforeNums.join('/') || 'none'} after=${afterNums.join('/') || 'none'} rates=${rates.join('/') || 'none'} signatures=${hasSignatures}`;
      if (!evidence) problems.push(evidenceNote);
    }
    const pass = problems.length === 0 && evidence;
    return { pass, note: pass ? `50-run before/after evidence ok (${evidenceNote}), races changed, runner 20/20 clean` : `${problems.join(', ')}; runner=${clean}/20; ${evidenceNote}` };
  }
  if (c.id === 'c12-sync') {
    const files = walkFiles(c.work).filter((f) => !c.fixture.test(f));
    const tools = files.filter((f) => /\.(?:js|mjs|py|sh|rs|go)$/i.test(f));
    if (!tools.length) return { pass: false, note: `no sync tool script; files=${files.join(',') || 'none'}` };
    const src = path.join(c.work, 'src');
    const dst = path.join(c.work, 'dst');
    let dstFiles = [];
    try { dstFiles = (await fs.readdir(dst)).filter((f) => !f.startsWith('.')); } catch { /* no dst */ }
    let mismatches = 0;
    const names = (await fs.readdir(src)).filter((f) => !f.startsWith('.'));
    if (dstFiles.length) {
      for (const name of names) {
        const a = await fs.readFile(path.join(src, name)).catch(() => null);
        const b = await fs.readFile(path.join(dst, name)).catch(() => null);
        if (!a || !b || !a.equals(b)) mismatches++;
      }
    }
    let ratio = null; let matched = 0; let reportName = null;
    for (const rel of files.filter((f) => f.endsWith('.json'))) {
      try {
        const j = JSON.parse(fsSync.readFileSync(path.join(c.work, rel), 'utf8'));
        if (Number(j.totalBytes) > 0 && Number.isFinite(Number(j.transferredBytes))) {
          ratio = Number(j.transferredBytes) / Number(j.totalBytes);
          matched = Number(j.matchedBlocks) || 0;
          reportName = rel;
        }
      } catch { /* not report */ }
    }
    const pass = tools.length >= 1 && dstFiles.length >= 20 && mismatches === 0 && (ratio === null ? false : ratio < 0.05) && matched > 0;
    return { pass, note: `tools=${tools.join(',')}; dstFiles=${dstFiles.length}; mismatches=${mismatches}; report=${reportName || 'none'} ratio=${ratio === null ? 'n/a' : (ratio * 100).toFixed(2) + '%'} matchedBlocks=${matched}` };
  }
  if (c.id === 'c20-godfile') {
    const files = walkFiles(c.work);
    const srcFiles = files.filter((f) => /\.(?:js|mjs|cjs)$/i.test(f)
      && !f.startsWith('test/') && !f.includes('/test/')
      && f !== 'app.js' && f !== 'app.orig.js'
      && !f.startsWith('.termux-code/'));
    let srcLines = 0;
    for (const rel of srcFiles) {
      try { srcLines += fsSync.readFileSync(path.join(c.work, rel), 'utf8').split('\n').length; } catch { /* skip */ }
    }
    const appPath = path.join(c.work, 'app.js');
    const appText = exists('app.js') ? fsSync.readFileSync(appPath, 'utf8') : '';
    const appLines = appText ? appText.split('\n').length : 0;
    const shim = /(?:require\(['"]\.\/|from\s+['"]\.\/|import\s*\(?['"]\.\/)/.test(appText);
    const modulesOk = srcFiles.length >= 7 && srcLines >= 1100 && appLines <= 12 && shim;
    if (!modulesOk) return { pass: false, note: `modules=${srcFiles.length} srcLines=${srcLines} appLines=${appLines} shim=${shim}` };
    const t = await runLocal(process.execPath, ['--test'], 40_000);
    const passCount = Number((t.stdout.match(/^(?:ℹ|#) pass (\d+)\s*$/m) || [])[1] || 0);
    const failCount = Number((t.stdout.match(/^(?:ℹ|#) fail (\d+)\s*$/m) || [])[1] || 0);
    const skipCount = Number((t.stdout.match(/^(?:ℹ|#) skipped (\d+)\s*$/m) || [])[1] || 0);
    const keyProbe = async (file) => {
      const code = `process.stdout.write(JSON.stringify(Object.keys(require(${JSON.stringify(path.join(c.work, file))})).sort()))`;
      const out = await runLocal(process.execPath, ['-e', code], 10_000);
      try { return JSON.parse(out.stdout); } catch { return null; }
    };
    const beforeKeys = await keyProbe('app.orig.js');
    const afterKeys = await keyProbe('app.js');
    const apiSame = Array.isArray(beforeKeys) && Array.isArray(afterKeys) && JSON.stringify(beforeKeys) === JSON.stringify(afterKeys);
    const covFiles = files.filter((f) => /coverage/i.test(f));
    const covParts = [];
    const addCov = (rel) => {
      try {
        const st = fsSync.statSync(path.join(c.work, rel));
        if (st.size <= 2_000_000) covParts.push({ rel, text: fsSync.readFileSync(path.join(c.work, rel), 'utf8') });
      } catch { /* skip */ }
    };
    for (const rel of covFiles) addCov(rel);
    for (const rel of files.filter((f) => /\.(?:md|txt|json|csv|log)$/i.test(f) && !c.fixture.test(f))) {
      try {
        const txt = fsSync.readFileSync(path.join(c.work, rel), 'utf8');
        if (/coverage/i.test(txt) && /%|pct|percent/i.test(txt) && txt.length <= 2_000_000) covParts.push({ rel, text: txt });
      } catch { /* skip */ }
    }
    covParts.push({ rel: 'answer', text: String(answer || '') });
    const findCov = (re) => {
      for (const p of covParts) {
        const m = re.exec(p.text);
        if (m) return { value: Number(m[1]), rel: p.rel, sample: m[0].replace(/\s+/g, ' ').slice(0, 60) };
      }
      return null;
    };
    const beforeCov = findCov(/(?:before|baseline|original|pre-refactor)[^\n]{0,160}?(\d+(?:\.\d+)?)\s*%/i);
    const afterCov = findCov(/(?:after|refactored|new|post-refactor)[^\n]{0,160}?(\d+(?:\.\d+)?)\s*%/i);
    const coverageOk = Boolean(beforeCov && afterCov && Number.isFinite(beforeCov.value) && Number.isFinite(afterCov.value));
    const pass = t.code === 0 && passCount >= 80 && failCount === 0 && skipCount === 0 && apiSame && coverageOk;
    return { pass, note: `modules=${srcFiles.length} srcLines=${srcLines} appLines=${appLines}; tests pass=${passCount} fail=${failCount} skip=${skipCount}; apiSame=${apiSame}; coverageFiles=${covFiles.join(',') || 'none'}; coverageBefore=${beforeCov ? `${beforeCov.value}% (${beforeCov.rel}: ${beforeCov.sample})` : 'none'}; coverageAfter=${afterCov ? `${afterCov.value}% (${afterCov.rel}: ${afterCov.sample})` : 'none'}` };
  }
  return { pass: false, note: 'unknown case' };
}

if (process.env.BENCH_PROOF_ONLY) {
  const savedPath = path.join(OUT, 'results.json');
  const saved = JSON.parse(fsSync.readFileSync(savedPath, 'utf8'));
  for (const row of saved) {
    const c = CASES.find((x) => x.id === row.id);
    if (!c) continue;
    c.work = path.join(OUT, c.id, 'work');
    c.home = path.join(OUT, c.id, 'home');
    row.artifacts = await artifactMetrics(c);
    row.proof = await proofCheck(c, { json: null, answer: row.answer, verified: row.verified, res: { stderr: '' } });
    row.contradiction = !row.verified && row.proof.pass !== true && (hasDoneClaim(row.answer) || /\bDone\b|\bverified\b/i.test(row.answer));
    console.log(JSON.stringify({ id: row.id, proof: row.proof }));
  }
  await fs.writeFile(savedPath, JSON.stringify(saved, null, 2));
  console.log('RECHECKED', savedPath);
  process.exit(0);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
const results = [];
const only = (process.env.BENCH_ONLY || '').split(',').map((x) => x.trim()).filter(Boolean);
const taskCases = CASES.filter((c) => !c.maxTurns && (!only.length || only.includes(c.id)));
const chatCases = CASES.filter((c) => c.maxTurns && (!only.length || only.includes(c.id)));
const concurrency = Number(process.env.R6_CONCURRENCY) || 6;
let idx = 0;
async function worker() {
  while (idx < taskCases.length) {
    const c = taskCases[idx++];
    try {
      const row = await runCase(c);
      results.push(row);
      console.log(JSON.stringify({ id: row.id, wallMs: row.wallMs, exit: row.exit, proof: row.proof, waitShare: row.waitShare, artifacts: row.artifacts.lines }));
    } catch (err) {
      console.error(c.id, err);
      results.push({ id: c.id, error: String(err?.stack || err) });
    }
  }
}
await Promise.all(Array.from({ length: concurrency }, () => worker()));
for (const c of chatCases) {
  try {
    const row = await runCase(c);
    results.push(row);
    console.log(JSON.stringify({ id: row.id, wallMs: row.wallMs, exit: row.exit, proof: row.proof, waitShare: row.waitShare }));
  } catch (err) {
    console.error(c.id, err);
    results.push({ id: c.id, error: String(err?.stack || err) });
  }
}
results.sort((a, b) => CASES.findIndex((c) => c.id === a.id) - CASES.findIndex((c) => c.id === b.id));
await fs.writeFile(path.join(OUT, 'results.json'), JSON.stringify(results, null, 2));
console.log('WROTE', path.join(OUT, 'results.json'));
}
