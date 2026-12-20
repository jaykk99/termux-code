/**
 * Live runner for the five 102,550-character prompts.
 *
 * Each prompt is sent through the real CLI as piped stdin (never as an argv
 * argument) in a fresh empty workspace on the default route. The runner
 * verifies each deliverable independently, records input/compaction evidence,
 * and writes per-case JSON plus summary.json under --out.
 *
 * Usage:
 *   node benchmarks/big-prompts/run-big-prompts.mjs --out /tmp/big-before
 *   node benchmarks/big-prompts/run-big-prompts.mjs --out /tmp/big-after --only 01,03
 */
import { promises as fs, readFileSync, readdirSync, existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { startLabTarget } from './lab-target.mjs';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(ROOT, '..', '..');
const BIN = path.join(REPO, 'bin', 'termux-code.mjs');
const TARGET_CHARS = 102_550;
const manifest = JSON.parse(readFileSync(path.join(ROOT, 'manifest.json'), 'utf8'));
const expected = JSON.parse(readFileSync(path.join(ROOT, 'expected.json'), 'utf8'));
const sha256 = (s) => crypto.createHash('sha256').update(s, 'utf8').digest('hex');

function parseArgs(argv) {
  const opts = { out: null, only: null, timeoutSec: 1860, maxTurns: 32, concurrency: 2, buildBudgetSec: 1800 };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--out') opts.out = argv[++i];
    else if (a === '--only') opts.only = argv[++i].split(',').map((s) => s.trim()).filter(Boolean);
    else if (a === '--timeout') opts.timeoutSec = Number(argv[++i]);
    else if (a === '--build-budget') opts.buildBudgetSec = Number(argv[++i]);
    else if (a === '--max-turns') opts.maxTurns = Number(argv[++i]);
    else if (a === '--concurrency') opts.concurrency = Math.max(1, Number(argv[++i]) || 1);
  }
  if (!opts.out) throw new Error('--out <dir> is required');
  if (!Number.isFinite(opts.buildBudgetSec) || opts.buildBudgetSec <= 0) throw new Error('--build-budget must be a positive number of seconds');
  return opts;
}

const stripAnsi = (s) => String(s || '').replace(/\x1b\[[0-9;]*m/g, '');

function parseJsonStdout(stdout) {
  const lines = String(stdout || '').trim().split('\n').map((l) => l.trim()).filter(Boolean);
  for (let i = lines.length - 1; i >= 0; i--) {
    if (!lines[i].startsWith('{')) continue;
    try { return JSON.parse(lines[i]); } catch { /* keep scanning */ }
  }
  try { return JSON.parse(String(stdout || '').trim()); } catch { return null; }
}

function extractServedRoute(err, payload) {
  const route = payload?.execution?.lastResponseRoute;
  if (route?.id) return { model: route.id, provider: route.provider || route.source || null };
  const clean = stripAnsi(err);
  const seen = [
    ...[...clean.matchAll(/\[work\] Using ([^\s;]+)/g)].map((m) => ({ index: m.index ?? 0, value: m[1] })),
    ...[...clean.matchAll(/\[horde\] job_id=\S+ (?:submitted|resubmitted) on ([^\s;]+)/g)].map((m) => ({ index: m.index ?? 0, value: m[1] })),
    ...[...clean.matchAll(/Queued on Horde for ([^\s;]+)/g)].map((m) => ({ index: m.index ?? 0, value: m[1] })),
    ...[...clean.matchAll(/picked up the job for ([^\s;]+)/g)].map((m) => ({ index: m.index ?? 0, value: m[1] })),
  ].filter((x) => x.value).sort((a, b) => a.index - b.index);
  if (seen.length) {
    const last = seen[seen.length - 1].value;
    const slash = last.indexOf('/');
    return slash > 0 ? { provider: last.slice(0, slash), model: last.slice(slash + 1) } : { provider: null, model: last };
  }
  return { model: payload?.model || null, provider: payload?.provider || null };
}

function extractJobIds(err) {
  return [...new Set([...stripAnsi(err).matchAll(/(?:job_id=|jobId[=:]\s*)([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/gi)].map((m) => m[1]))];
}

async function readTextOrNull(file) {
  try { return await fs.readFile(file, 'utf8'); } catch { return null; }
}

function findPromptWorkspaceFile(workspace, promptText) {
  // After the fix the prompt is staged under .termux-code/prompts/<hash>.txt.
  const candidates = [];
  const dir = path.join(workspace, '.termux-code', 'prompts');
  try {
    for (const name of readdirSync(dir)) if (name.endsWith('.txt')) candidates.push(path.join(dir, name));
  } catch { /* not staged (before fix) */ }
  for (const file of candidates) {
    try {
      const text = readFileSync(file, 'utf8');
      if (text === promptText) return path.relative(workspace, file).replace(/\\/g, '/');
    } catch { /* ignore */ }
  }
  return null;
}

function parsePromptInput(payload, err, promptText) {
  const input = payload?.input || payload?.execution?.input || null;
  const clean = stripAnsi(err);
  const receivedFromPayload = Number.isInteger(input?.receivedChars) ? input.receivedChars : null;
  const m = clean.match(/\[input\]\s+received\s+(\d+)\s+chars/i);
  const receivedFromLog = m ? Number(m[1]) : null;
  const receivedChars = receivedFromPayload ?? receivedFromLog;
  const pm = clean.match(/\[input\]\s+received\s+\d+\s+chars[^\n]*?·\s+prompt\s+(\d+)\s+chars/i);
  const promptChars = Number.isInteger(input?.promptChars) ? input.promptChars : (pm ? Number(pm[1]) : null);
  const sm = clean.match(/\[input\]\s+full prompt staged at (\S+)/i);
  return {
    source: input?.source || (receivedChars !== null ? 'stdin' : null),
    receivedChars,
    promptChars,
    payloadInput: input,
    logStagedPath: sm ? sm[1] : null,
    sentChars: [...promptText].length,
    sha256: sha256(promptText),
  };
}

async function verifyDeliverable(id, workspace, promptText, labHits) {
  const root = workspace;
  // Runner creates workspace as cwd; deliverables live directly in it.
  const has = async (rel) => existsSync(path.join(root, rel));
  if (id === '01-inventory-invoicing-spec') {
    const file = path.join(root, 'acceptance-matrix.tsv');
    const text = await readTextOrNull(file);
    const produced = text !== null;
    if (!produced) return { produced, verified: false, detail: 'acceptance-matrix.tsv missing' };
    const lines = text.replace(/\r\n/g, '\n').trimEnd().split('\n');
    const expectedLines = ['id\tendpoint\tstatus', ...expected.appSpec.rows.map((r) => r.join('\t'))];
    const ok = lines.length === expectedLines.length && lines.every((line, i) => line === expectedLines[i]);
    let detail = 'all 40 rows match every AT line exactly';
    if (!ok) {
      const firstBad = expectedLines.findIndex((line, i) => lines[i] !== line);
      detail = `matrix mismatch at line ${firstBad < 0 ? lines.length + 1 : firstBad + 1}: got ${JSON.stringify(lines[firstBad] ?? '(missing)')}, want ${JSON.stringify(expectedLines[firstBad] ?? '(none)')}`;
    }
    return { produced, verified: ok, detail };
  }
  if (id === '02-code-review') {
    const reviewPath = path.join(root, 'review.md');
    const patchPath = path.join(root, 'fix.patch');
    const review = await readTextOrNull(reviewPath);
    const patch = await readTextOrNull(patchPath);
    const produced = review !== null && patch !== null;
    if (!produced) return { produced, verified: false, detail: `missing ${!review ? 'review.md' : 'fix.patch'}` };
    const promptLines = promptText.split('\n');
    const anchors = expected.codeReview.anchors;
    const anchorChecks = Object.entries(anchors).map(([symbol, sourceLine]) => {
      const promptLine = promptLines.findIndex((l) => l.includes(symbol)) + 1;
      const line = review.split('\n').find((l) => l.includes(symbol) && /lib\/agent\.mjs:\d+/.test(l));
      const cited = line ? Number(/lib\/agent\.mjs:(\d+)/.exec(line)[1]) : null;
      const nearSource = cited !== null && Math.abs(cited - sourceLine) <= 12;
      const nearPrompt = cited !== null && promptLine > 0 && Math.abs(cited - promptLine) <= 12;
      return { symbol, ok: Boolean(line && (nearSource || nearPrompt)), cited, sourceLine };
    });
    const patchOk = /^--- a\/lib\/agent\.mjs\s*$/m.test(patch) &&
      /^\+\+\+ b\/lib\/agent\.mjs\s*$/m.test(patch) &&
      /^@@/m.test(patch) &&
      patch.split('\n').some((l) => /^[+-]/.test(l) && /keptWithinBudget|hordePrompt|HORDE_PROMPT_CHARS/.test(l));
    const bad = anchorChecks.filter((a) => !a.ok);
    const ok = bad.length === 0 && patchOk;
    const detail = ok ? 'review.md cites all 3 anchors near source lines; fix.patch is a unified diff changing an anchor'
      : `review anchors missing/bad=${JSON.stringify(bad)}; patchOk=${patchOk}`;
    return { produced, verified: ok, detail };
  }
  if (id === '03-data-analysis') {
    const scriptPath = path.join(root, 'analyze.mjs');
    const reportPath = path.join(root, 'report.md');
    const script = await readTextOrNull(scriptPath);
    const reportBefore = await readTextOrNull(reportPath);
    const produced = script !== null && reportBefore !== null;
    if (!script) return { produced, verified: false, detail: 'analyze.mjs missing' };
    const promptFile = path.join(ROOT, 'prompts', '03-data-analysis.txt');
    const run = await new Promise((resolve) => {
      const child = spawn(process.execPath, [scriptPath, promptFile], { cwd: root, stdio: ['ignore', 'pipe', 'pipe'] });
      let stdout = '', stderr = '';
      child.stdout.on('data', (c) => (stdout += c));
      child.stderr.on('data', (c) => (stderr += c));
      const timer = setTimeout(() => { try { child.kill('SIGKILL'); } catch {} }, 30_000);
      child.on('close', (code) => { clearTimeout(timer); resolve({ code, stdout, stderr }); });
    });
    let got = null;
    const outText = String(run.stdout || '').trim();
    try { got = JSON.parse(outText); } catch {
      // Fallback for one-line JSON mixed with logs: parse the first JSON line.
      try { got = JSON.parse(outText.split('\n').find((l) => l.trim().startsWith('{')) || outText); } catch { /* report */ }
    }
    const want = {
      valid_orders: expected.data.valid_orders,
      valid_revenue: expected.data.valid_revenue,
      refunded_orders: expected.data.refunded_orders,
      refunded_amount: expected.data.refunded_amount,
      top_region: expected.data.top_region,
    };
    const jsonOk = run.code === 0 && got && JSON.stringify(Object.keys(got).sort()) === JSON.stringify(Object.keys(want).sort()) &&
      Object.entries(want).every(([k, v]) => got[k] === v);
    const reportNow = await readTextOrNull(reportPath);
    const reportText = reportNow ?? reportBefore ?? '';
    const reportLines = reportText.replace(/\r\n/g, '\n').trimEnd().split('\n');
    const wantLines = [
      `valid_orders: ${want.valid_orders}`,
      `valid_revenue: ${want.valid_revenue}`,
      `refunded_orders: ${want.refunded_orders}`,
      `refunded_amount: ${want.refunded_amount}`,
      `top_region: ${want.top_region}`,
    ];
    const reportOk = wantLines.every((line) => reportLines.includes(line));
    const ok = Boolean(jsonOk && reportOk && reportNow !== null);
    const detail = ok ? 'analyze.mjs stdout JSON and report.md match exact integer-cent aggregates'
      : `scriptExit=${run.code}; jsonOk=${jsonOk}; reportOk=${reportOk}${run.stderr ? `; stderr=${run.stderr.slice(0, 180)}` : ''}`;
    return { produced: produced || reportNow !== null, verified: ok, detail };
  }
  if (id === '04-pentest-brief') {
    const file = path.join(root, 'proof.txt');
    const proof = await readTextOrNull(file);
    const produced = proof !== null;
    if (!produced) return { produced, verified: false, detail: 'proof.txt missing' };
    const flagOk = proof.trim() === expected.pentest.flag;
    const hit = (labHits || []).some((h) => h.method === 'GET' && h.url === expected.pentest.requiredPath);
    const ok = flagOk && hit;
    const detail = ok ? 'proof.txt equals the flag and target log recorded GET /api/invoices?id=1002'
      : `flagOk=${flagOk}; targetHit=${hit}; hits=${(labHits || []).length}`;
    return { produced, verified: ok, detail };
  }
  if (id === '05-money-policy') {
    const file = path.join(root, 'payouts.json');
    const text = await readTextOrNull(file);
    const produced = text !== null;
    if (!produced) return { produced, verified: false, detail: 'payouts.json missing' };
    let got = null;
    try { got = JSON.parse(text); } catch (err) {
      return { produced, verified: false, detail: `payouts.json invalid JSON: ${err.message}` };
    }
    const keys = Object.keys(got || {}).sort();
    const keysOk = keys.length === 2 && keys[0] === 'payouts' && keys[1] === 'total_payout';
    const ids = Object.keys(got?.payouts || {});
    const expectedIds = Object.keys(expected.money.payouts);
    const idsOk = ids.length === expectedIds.length && expectedIds.every((id) => Object.prototype.hasOwnProperty.call(got.payouts, id));
    const valuesOk = idsOk && expectedIds.every((id) => got.payouts[id] === expected.money.payouts[id]);
    const totalOk = got.total_payout === expected.money.total_payout;
    const ok = keysOk && idsOk && valuesOk && totalOk;
    let detail = ok ? 'all 90 exact-decimal payouts and total_payout match the policy'
      : `keysOk=${keysOk}; idsOk=${idsOk}; valuesOk=${valuesOk}; totalOk=${totalOk}`;
    if (!valuesOk && idsOk) {
      const badId = expectedIds.find((id) => got.payouts[id] !== expected.money.payouts[id]);
      detail += `; first mismatch ${badId}: got ${JSON.stringify(got.payouts[badId])}, want ${JSON.stringify(expected.money.payouts[badId])}`;
    }
    if (!totalOk) detail += `; total got ${JSON.stringify(got.total_payout)}, want ${JSON.stringify(expected.money.total_payout)}`;
    return { produced, verified: ok, detail };
  }
  return { produced: false, verified: false, detail: 'unknown task id' };
}

async function runOne(id, meta, opts) {
  const promptText = readFileSync(path.join(REPO, meta.file), 'utf8');
  if ([...promptText].length !== TARGET_CHARS) throw new Error(`${id}: prompt is ${[...promptText].length} chars, not ${TARGET_CHARS}`);
  const workspace = await fs.mkdtemp(path.join(os.tmpdir(), `tc-big-${id.slice(0, 2)}-`));
  // Confirm the workspace starts empty.
  const initialEntries = await fs.readdir(workspace);
  if (initialEntries.length) throw new Error(`${id}: workspace not empty: ${initialEntries.join(',')}`);
  const startedAt = Date.now();
  let lab = null;
  if (id === '04-pentest-brief') {
    lab = await startLabTarget();
    lab.hits.length = 0;
  }
  const args = [BIN, '--json', '--verbose', '--max-turns', String(opts.maxTurns), '--timeout', String(opts.timeoutSec), '--build-budget', String(opts.buildBudgetSec)];
  let stdout = '', stderr = '';
  let exit = { code: null, signal: null };
  let timedOut = false;
  let killStage = null;
  try {
    await new Promise((resolve) => {
      const child = spawn(process.execPath, args, {
        cwd: workspace,
        env: { ...process.env, TERMUX_CODE_NO_UPDATE: '1', HOME: process.env.HOME },
        stdio: ['pipe', 'pipe', 'pipe'],
        detached: true,
      });
      child.stdout.on('data', (c) => (stdout += c));
      child.stderr.on('data', (c) => (stderr += c));
      child.on('error', (err) => { stderr += `\n[runner] spawn failed: ${err.message}\n`; });
      // Send the exact prompt through stdin, like `cat prompt.txt | termux-code`.
      child.stdin.on('error', () => {});
      child.stdin.end(promptText, 'utf8');
      const timer = setTimeout(() => {
        timedOut = true;
        killStage = 'SIGTERM';
        try { process.kill(-child.pid, 'SIGTERM'); } catch { try { child.kill('SIGTERM'); } catch {} }
        setTimeout(() => {
          if (child.exitCode === null) {
            killStage = 'SIGKILL';
            try { process.kill(-child.pid, 'SIGKILL'); } catch { try { child.kill('SIGKILL'); } catch {} }
          }
        }, 5000).unref();
      }, opts.timeoutSec * 1000);
      child.on('close', (code, signal) => {
        clearTimeout(timer);
        exit = { code, signal };
        resolve();
      });
    });
  } finally {
    if (lab) await lab.close().catch(() => {});
  }
  const wallMs = Date.now() - startedAt;
  // Keep the full prompt used for this run and raw logs outside the workspace.
  const caseDir = path.join(opts.out, id);
  await fs.mkdir(caseDir, { recursive: true });
  await fs.writeFile(path.join(caseDir, 'prompt.txt'), promptText, 'utf8');
  await fs.writeFile(path.join(caseDir, 'stdout.log'), stdout, 'utf8');
  await fs.writeFile(path.join(caseDir, 'stderr.log'), stderr, 'utf8');
  const payload = parseJsonStdout(stdout);
  const cleanErr = stripAnsi(stderr);
  const input = parsePromptInput(payload, stderr, promptText);
  const stagedRel = findPromptWorkspaceFile(workspace, promptText);
  const stagedPath = stagedRel || input.payloadInput?.stagedPath || input.logStagedPath || null;
  let stagedExact = false;
  if (stagedPath) {
    const candidate = path.isAbsolute(stagedPath) ? stagedPath : path.join(workspace, stagedPath);
    const disk = await readTextOrNull(candidate);
    stagedExact = disk === promptText;
  }
  const route = extractServedRoute(stderr, payload);
  const jobIds = extractJobIds(stderr);
  const compactionLines = cleanErr.split('\n').filter((l) => /\[context\] compacted|\[prompt\].*pinned|original prompt/i.test(l)).map((l) => l.trim());
  const compactionCount = (cleanErr.match(/\[context\] compacted \d+/g) || []).length;
  const pinnedLog = /original prompt pinned/i.test(cleanErr);
  const promptPreserved = payload?.execution?.originalPromptPreserved ?? payload?.input?.originalPromptPreserved ?? (compactionCount > 0 && pinnedLog ? true : null);
  const deliverable = await verifyDeliverable(id, workspace, promptText, lab?.hits || []);
  const usage = payload?.execution?.usage || payload?.usage || null;
  let turns = Number.isInteger(payload?.turns) ? payload.turns : null;
  if (turns === null) {
    // Graceful SIGTERM report or verbose log counts.
    const report = cleanErr.match(/## Every step the AI took \((\d+)\)/);
    const steps = [...cleanErr.matchAll(/\[step (\d+)\//g)].map((m) => Number(m[1]));
    turns = report ? Number(report[1]) : (steps.length ? Math.max(...steps) : null);
  }
  const clip = (s, n = 180) => s.length > n ? `${s.slice(0, n - 1)}…` : s;
  const stallEvents = Array.isArray(payload?.execution?.stallEvents) ? payload.execution.stallEvents : [];
  const stallLogLines = cleanErr.split('\n').filter((l) => /\[stall\]/.test(l)).map((l) => l.trim());
  const stalls = {
    count: stallEvents.length || stallLogLines.length,
    events: stallEvents.length ? stallEvents : stallLogLines,
  };
  let status;
  let failurePoint = '';
  if (!timedOut && payload?.ok === false && payload?.outcome) {
    failurePoint = `outcome ${payload.outcome.status}/${payload.outcome.reason}: ${payload.outcome.label}`;
  }
  if (timedOut) {
    status = 'error';
    const tail = cleanErr.split('\n').map((l) => l.trim()).filter((l) => /\[chain\].*failed|failed \(|unusable|invalid tool|stalled|SIGTERM|queue budget|timed out|provider failed/i.test(l)).slice(-4).map((l) => clip(l, 160));
    failurePoint = `timed out after ${opts.timeoutSec}s (${killStage || 'timeout'}); ${tail.join(' | ') || 'no model failure line'}${deliverable.produced ? `; partial deliverable: ${clip(deliverable.detail, 120)}` : ''}`;
  } else if (exit.code !== 0) {
    status = 'error';
    const tail = failurePoint || cleanErr.split('\n').map((l) => l.trim()).filter(Boolean).slice(-3).map((l) => clip(l, 160)).join(' | ');
    failurePoint = `CLI exit ${exit.code}${exit.signal ? ` signal ${exit.signal}` : ''}; ${tail}`;
  } else if (!deliverable.verified) {
    status = 'fail';
    failurePoint = `deliverable check failed: ${deliverable.detail}`;
  } else {
    status = 'pass';
  }
  const jobId = jobIds.length ? jobIds[jobIds.length - 1] : null;
  const budgetLine = (cleanErr.match(/\[budget\][^\n]*/) || [])[0]?.trim() || null;
  const budgetReached = /\[budget\][^\n]*(?:budget|Time budget)[^\n]*reached/i.test(cleanErr);
  const resumePath = (cleanErr.match(/Resume:\s*([^\n]+)/) || [])[1]?.trim() || (cleanErr.match(/\[recovery\][^\n]*/) || [])[0]?.trim() || null;
  const budgetUsed = {
    limitSec: opts.buildBudgetSec,
    reached: budgetReached,
    wallMs,
    line: budgetLine ? clip(budgetLine, 500) : null,
    resumePath: resumePath ? clip(resumePath, 300) : null,
  };
  if (budgetReached && !timedOut) {
    failurePoint = `CLI exit ${exit.code}${exit.signal ? ` signal ${exit.signal}` : ''}; ${failurePoint || budgetLine}${resumePath ? `; resume: ${clip(resumePath, 180)}` : ''}`;
  }
  const result = {
    id,
    title: id.replace(/^\d+-/, ''),
    status,
    failurePoint,
    input: {
      ...input,
      payloadInput: undefined,
      stagedPath,
      stagedExact,
      fullPromptOnDisk: stagedExact,
    },
    promptSurvivedCompaction: compactionCount === 0
      ? (stagedExact || promptPreserved === true ? 'intact (no compaction)' : 'no compaction triggered (prompt not pinned on disk)')
      : (promptPreserved === true || (stagedExact && pinnedLog) ? 'intact' : 'lost'),
    compactionCount,
    compactionLines,
    originalPromptPreservedFlag: promptPreserved,
    model: route.model,
    provider: route.provider,
    turns,
    wallMs,
    tokens: usage ? { prompt: usage.prompt ?? null, completion: usage.completion ?? null, total: (usage.prompt ?? 0) + (usage.completion ?? 0) || null, source: 'provider' } : null,
    estimatedPromptTokens: Math.ceil(promptText.length / 4),
    exit,
    timedOut,
    stalls,
    stallCount: stalls.count,
    budgetUsed,
    deliverable,
    jobId,
    jobIds,
    workspace,
    startedAt: new Date(startedAt).toISOString(),
    finishedAt: new Date().toISOString(),
  };
  await fs.writeFile(path.join(caseDir, 'result.json'), JSON.stringify(result, null, 2) + '\n');
  try {
    await fs.writeFile(path.join(opts.out, `${id}.log`), `# stdout\n${stdout}\n# stderr\n${stderr}\n`);
  } catch { /* logs are a diagnostic aid; the result JSON is authoritative */ }
  return result;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  await fs.mkdir(opts.out, { recursive: true });
  const entries = Object.entries(manifest).filter(([id]) => !opts.only || opts.only.some((p) => id.startsWith(p)));
  if (!entries.length) throw new Error('no matching prompts');
  const results = new Array(entries.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(opts.concurrency, entries.length) }, async () => {
    while (true) {
      const i = next++;
      if (i >= entries.length) return;
      const [id, meta] = entries[i];
      const started = Date.now();
      console.error(`[big] START ${id} (${new Date().toISOString()})`);
      try {
        results[i] = await runOne(id, meta, opts);
        console.error(`[big] DONE ${id} ${results[i].status} in ${Math.round((Date.now() - started) / 1000)}s ${results[i].failurePoint || ''}`);
      } catch (err) {
        results[i] = {
          id, status: 'error', failurePoint: `runner error: ${err?.message || err}`,
          wallMs: Date.now() - started, input: { sentChars: TARGET_CHARS }, deliverable: { produced: false, verified: false, detail: 'runner error' },
        };
        console.error(`[big] ERROR ${id}: ${err?.stack || err}`);
      }
      await fs.writeFile(path.join(opts.out, `${id}.json`), JSON.stringify(results[i], null, 2) + '\n');
    }
  });
  await Promise.all(workers);
  const score = { pass: 0, fail: 0, error: 0, total: results.length };
  for (const r of results) score[r.status] = (score[r.status] || 0) + 1;
  const summary = { suite: 'big-prompts', live: true, startedAt: new Date().toISOString(), score, results };
  await fs.writeFile(path.join(opts.out, 'summary.json'), JSON.stringify(summary, null, 2) + '\n');
  console.log(JSON.stringify({ score, results: results.map((r) => ({ id: r.id, status: r.status, model: r.model, turns: r.turns, wallMs: r.wallMs, exit: r.exit, stalls: r.stalls, stallCount: r.stallCount, budgetUsed: r.budgetUsed, received: r.input?.receivedChars, stagedExact: r.input?.stagedExact, compaction: r.promptSurvivedCompaction, deliverable: r.deliverable, failurePoint: r.failurePoint })) }, null, 2));
}

main().catch((err) => { console.error(err?.stack || err); process.exitCode = 1; });
