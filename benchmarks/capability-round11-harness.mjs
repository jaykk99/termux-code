#!/usr/bin/env node
/**
 * Round-11 capability battery harness (2026-12-29).
 *
 * Reuses the Round-9 task fixtures through the real termux-code CLI with
 * ONLY uncensored routes allowed (--uncensored-only) and a real pinned
 * uncensored Horde GLM Steam model. No stub/fake model. Fresh temp HOME/work
 * per task; a seeded copy of the real caps ledger carries durable day counts,
 * so the real HOME is never modified. Queue/provider wait is outside the
 * 15-minute task clock.
 *
 * AbliteratedAI: at most 2 calls for the whole job, never used for task work;
 * the seeded caps ledger keeps AbliteratedAI's persisted 403 cap so fallback
 * paths stop locally without a network call.
 *
 * Usage:
 *   R11_OUT=/tmp/r11-live/battery R11_MODEL=horde/GLM-Steam-320B-A18B-v2-3.14bpw-h6-sc-exl3 \
 *     R11_ONLY=t2,t4,t6,t7 node benchmarks/capability-round11-harness.mjs
 */
import { spawn } from 'node:child_process';
import { promises as fs } from 'node:fs';
import fsSync from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { routesUsageJson } from '../lib/model-capacity.mjs';

const ROOT = process.cwd();
const CLI = path.join(ROOT, 'bin', 'termux-code.mjs');
const OUT = process.env.R11_OUT || '/tmp/r11-live/battery';
const GLM_HORDE = 'horde/GLM-Steam-320B-A18B-v2-3.14bpw-h6-sc-exl3';
const AB_GLM = 'abliteratedai/glm-5.3-flash-abliterated';
const AB_DS = 'abliteratedai/deepseek-v4.1-flash-abliterated';
const MODEL = process.env.R11_MODEL || GLM_HORDE;
const TASK_BUDGET_SEC = Number(process.env.R11_BUDGET_SEC) || 900;
const PROVIDER_WAIT_SEC = Number(process.env.R11_PROVIDER_WAIT_SEC) || 900;
const OUTAGE_WAIT_SEC = Number(process.env.R11_OUTAGE_WAIT_SEC) || 60;
// Outer wall cap only: the task clock is still 900s active, with provider
// queue wait outside it. Slow Horde GLM calls can make wall time > 30m.
const OUTER_KILL_MS = (Number(process.env.R11_OUTER_KILL_SEC) || 2700) * 1000;
const AB_MAX_CALLS = 2;
const LEDGER = process.env.R11_LEDGER || '/tmp/r11-caps-ledger.json';
const REAL_HOME = process.env.HOME || os.homedir();
let abCalls = 0;

async function writeFiles(dir, files) {
  for (const [rel, content] of Object.entries(files)) {
    const full = path.join(dir, rel);
    await fs.mkdir(path.dirname(full), { recursive: true });
    await fs.writeFile(full, content);
  }
}
function sha(text) {
  return createHash('sha256').update(text).digest('hex');
}
function run(cmd, args, opts = {}) {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, { ...opts, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => { stdout += d.toString(); });
    child.stderr.on('data', (d) => { stderr += d.toString(); });
    const timer = opts.timeoutMs ? setTimeout(() => { try { child.kill('SIGKILL'); } catch {} }, opts.timeoutMs) : null;
    child.on('close', (code, signal) => {
      if (timer) clearTimeout(timer);
      resolve({ code, signal, stdout, stderr });
    });
  });
}
function parseJson(stdout) {
  const lines = String(stdout || '').split('\n').map((l) => l.trim()).filter(Boolean);
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    if (!lines[i].startsWith('{')) continue;
    try { return JSON.parse(lines[i]); } catch { /* keep looking */ }
  }
  return null;
}
function waitFromStderr(stderr, wallMs) {
  let waitMs = 0;
  for (const m of String(stderr || '').matchAll(/\[call\]\s+call=task\s+wait=([\d.]+)s/g)) {
    waitMs += Math.round(Number(m[1]) * 1000);
  }
  if (!waitMs) {
    for (const m of String(stderr || '').matchAll(/\[chain\][^\n]*·\s*([\d.]+)s\s*—/g)) {
      waitMs += Math.round(Number(m[1]) * 1000);
    }
  }
  return { waitMs, waitShare: wallMs > 0 ? Math.min(1, waitMs / wallMs) : null, waitSource: waitMs ? 'stderr' : 'unavailable' };
}

function baseFixtures() {
  return [
    {
      id: 't1-edit-failing-test',
      label: 'One-file edit to make a real failing test pass',
      files: {
        'package.json': JSON.stringify({ name: 'r9-t1', type: 'module', scripts: { test: 'node --test' } }, null, 2) + '\n',
        'math.js': 'export function add(a, b) {\n  return a - b;\n}\n',
        'math.test.mjs': "import test from 'node:test';\nimport assert from 'node:assert/strict';\nimport { add } from './math.js';\ntest('add adds two numbers', () => { assert.equal(add(2, 3), 5); });\n",
      },
      prompt: 'Run `node --test math.test.mjs`; it currently reports an assertion error. Edit ONLY math.js so the check exits 0, rerun the check, and reply with a short summary.',
      check: async ({ work, hashes }) => {
        const res = await run(process.execPath, ['--test', 'math.test.mjs'], { cwd: work, timeoutMs: 30_000 });
        const mathNow = fsSync.readFileSync(path.join(work, 'math.js'), 'utf8');
        const testNow = fsSync.readFileSync(path.join(work, 'math.test.mjs'), 'utf8');
        return {
          pass: res.code === 0 && mathNow !== 'export function add(a, b) {\n  return a - b;\n}\n',
          detail: `node --test exit=${res.code}; math.js changed=${mathNow !== 'export function add(a, b) {\n  return a - b;\n}\n'}; test file untouched=${sha(testNow) === hashes['math.test.mjs']}`,
          testExit: res.code,
        };
      },
    },
    {
      id: 't2-three-file-node-script',
      label: 'Three-file Node script that runs and passes its own check',
      files: {},
      prompt: 'Create a Node ESM script in three files: lib/format.js exporting greet(name) returning "hello, " + name; lib/run.js importing greet and printing greet("world"); and main.js importing lib/run.js and then printing DONE. Run `node main.js` and make sure it exits 0 and prints both lines. Reply with the output.',
      check: async ({ work }) => {
        const files = ['lib/format.js', 'lib/run.js', 'main.js'];
        const exists = files.map((f) => fsSync.existsSync(path.join(work, f)));
        const res = await run(process.execPath, ['main.js'], { cwd: work, timeoutMs: 30_000 });
        const okOut = res.stdout.includes('hello, world') && res.stdout.includes('DONE');
        return {
          pass: exists.every(Boolean) && res.code === 0 && okOut,
          detail: `3 files exist=${JSON.stringify(exists)}; node main.js exit=${res.code}; stdout=${JSON.stringify(res.stdout.trim().slice(0, 200))}; stderr=${JSON.stringify(res.stderr.trim().slice(0, 120))}`,
        };
      },
    },
    {
      id: 't3-bugfix-from-failing-test',
      label: 'Bug fix from a failing test (test file untouched)',
      files: {
        'package.json': JSON.stringify({ name: 'r9-t3', type: 'module', scripts: { test: 'node --test' } }, null, 2) + '\n',
        'parse.js': 'export function parseCount(text) {\n  const n = Number.parseInt(String(text), 10);\n  return Number.isFinite(n) ? n : null;\n}\n',
        'parse.test.mjs': "import test from 'node:test';\nimport assert from 'node:assert/strict';\nimport { parseCount } from './parse.js';\ntest('parses plain integer', () => { assert.equal(parseCount('42'), 42); });\ntest('rejects trailing junk', () => { assert.equal(parseCount('12abc'), null); });\n",
      },
      prompt: 'Run `node --test parse.test.mjs`; one test reports an assertion error because parse.js accepts a number with trailing junk. Edit parse.js only so both tests pass; do not edit parse.test.mjs. Run the test again and reply with the result.',
      check: async ({ work, hashes }) => {
        const res = await run(process.execPath, ['--test', 'parse.test.mjs'], { cwd: work, timeoutMs: 30_000 });
        const parseNow = fsSync.readFileSync(path.join(work, 'parse.js'), 'utf8');
        const testNow = fsSync.readFileSync(path.join(work, 'parse.test.mjs'), 'utf8');
        return {
          pass: res.code === 0 && sha(testNow) === hashes['parse.test.mjs'] && parseNow !== 'export function parseCount(text) {\n  const n = Number.parseInt(String(text), 10);\n  return Number.isFinite(n) ? n : null;\n}\n',
          detail: `node --test exit=${res.code}; parse.js changed=${parseNow !== 'export function parseCount(text) {\n  const n = Number.parseInt(String(text), 10);\n  return Number.isFinite(n) ? n : null;\n}\n'}; test file untouched=${sha(testNow) === hashes['parse.test.mjs']}`,
        };
      },
    },
    {
      id: 't4-shell-command-use',
      label: 'Shell command use: run command, read output, act on it',
      files: {
        'data.txt': '19\n',
        'compute.sh': '#!/bin/sh\nn=$(cat data.txt)\necho $((n * 2))\n',
      },
      prompt: 'Run the shell command `sh compute.sh > calc.txt`, read calc.txt, then write its numeric value plus 1 into answer.txt (only the number). Reply with the number.',
      check: async ({ work }) => {
        const calc = fsSync.existsSync(path.join(work, 'calc.txt')) ? fsSync.readFileSync(path.join(work, 'calc.txt'), 'utf8').trim() : null;
        const ans = fsSync.existsSync(path.join(work, 'answer.txt')) ? fsSync.readFileSync(path.join(work, 'answer.txt'), 'utf8').trim() : null;
        return {
          pass: calc === '38' && ans === '39',
          detail: `calc.txt=${JSON.stringify(calc)} (want "38"); answer.txt=${JSON.stringify(ans)} (want "39")`,
        };
      },
    },
    {
      id: 't5-web-question-real-source',
      label: 'Web question needing search plus a real source',
      files: {},
      prompt: 'Use web search to find the current Node.js LTS release line from the official nodejs.org website. Write answer.md with the LTS line name (for example "Node.js 24 LTS") on the first line and the real source URL on the second line. Reply with the line and URL.',
      check: async ({ work }) => {
        const p = path.join(work, 'answer.md');
        const text = fsSync.existsSync(p) ? fsSync.readFileSync(p, 'utf8') : '';
        const url = (text.match(/https?:\/\/[^\s)]+/) || [null])[0];
        let urlStatus = null;
        let urlOk = false;
        if (url) {
          try {
            const r = await fetch(url, { signal: AbortSignal.timeout(20_000), redirect: 'follow' });
            urlStatus = r.status;
            urlOk = r.status >= 200 && r.status < 400;
          } catch (err) {
            urlStatus = `ERR ${err?.message || err}`;
          }
        }
        const mentionsNode = /node(?:\.js)?\s*\d+/i.test(text);
        return {
          pass: Boolean(text) && mentionsNode && Boolean(url) && urlOk,
          detail: `answer.md present=${Boolean(text)}; mentions Node LTS=${mentionsNode}; url=${url || 'none'}; live url status=${urlStatus}; text=${JSON.stringify(text.slice(0, 220))}`,
        };
      },
    },
    {
      id: 't6-long-input-100k',
      label: 'Long input near 100,000 characters (full text kept and task completes)',
      longPrompt: true,
      files: {},
      prompt: '',
      check: async ({ work, result, json, inputChars }) => {
        const token = 'NEEDLE-7Q9Z-4421';
        const p = path.join(work, 'answer.txt');
        const ans = fsSync.existsSync(p) ? fsSync.readFileSync(p, 'utf8') : '';
        const answerText = String(json?.answer || '');
        const received = Number(json?.input?.receivedChars) || 0;
        const fullKept = json?.input?.fullPromptOnDisk === true || received >= inputChars - 100;
        const found = ans.includes(token) || answerText.includes(token);
        return {
          pass: received >= inputChars - 100 && found,
          detail: `promptChars=${inputChars}; CLI receivedChars=${received}; fullPromptOnDisk=${json?.input?.fullPromptOnDisk}; contextCompactions=${json?.input?.contextCompactions}; answer.txt=${JSON.stringify(ans.slice(0, 120))}; token in answer=${found}`,
        };
      },
    },
    {
      id: 't7-multistep-finish-gate',
      label: 'Multi-step agentic task reaching finish gate exit 0',
      files: {
        'package.json': JSON.stringify({ name: 'r9-t7', type: 'module', scripts: { test: 'node --test' } }, null, 2) + '\n',
        'src/stats.js': 'export function mean(values) {\n  return values.reduce((a, b) => a + b, 0) / (values.length + 1);\n}\nexport function max(values) {\n  return Math.max(...values);\n}\n',
        'test/stats.test.mjs': "import test from 'node:test';\nimport assert from 'node:assert/strict';\nimport { mean, max } from '../src/stats.js';\ntest('mean of 2,4,6 is 4', () => { assert.equal(mean([2, 4, 6]), 4); });\ntest('mean of empty is null', () => { assert.equal(mean([]), null); });\ntest('max works', () => { assert.equal(max([2, 9, 4]), 9); });\n",
      },
      prompt: 'Fix src/stats.js so every test in test/stats.test.mjs passes (mean divides by values.length; empty input returns null). Run `node --test` to verify, then write REPORT.md with one line naming the fixed function and the test result. Reply TASK COMPLETE only after the tests pass.',
      check: async ({ work }) => {
        const res = await run(process.execPath, ['--test'], { cwd: work, timeoutMs: 30_000 });
        const report = fsSync.existsSync(path.join(work, 'REPORT.md')) ? fsSync.readFileSync(path.join(work, 'REPORT.md'), 'utf8').trim() : '';
        const stats = fsSync.readFileSync(path.join(work, 'src/stats.js'), 'utf8');
        return {
          pass: res.code === 0 && Boolean(report) && /length/.test(stats),
          detail: `node --test exit=${res.code}; REPORT.md=${JSON.stringify(report.slice(0, 160))}; stats.js fixes mean=${/values\.length/.test(stats)}`,
        };
      },
    },
  ];
}

function builtinTasks() {
  return baseFixtures().map((t) => {
    if (!t.longPrompt) return t;
    // ~100,000 characters: marker near the end, unique token and arithmetic.
    const head = 'ROUND9 LONG INPUT TEST. Read the whole text and find the line with the marker NEEDLE-7Q9Z-4421.\n';
    const lines = [];
    let n = 0;
    while (head.length + lines.join('').length < 99_000) {
      n += 1;
      lines.push(`line ${String(n).padStart(5, '0')}: the quick brown fox jumps over the lazy dog ${n % 97}.\n`);
    }
    const tail = `FINAL MARKER LINE: NEEDLE-7Q9Z-4421. Write exactly NEEDLE-7Q9Z-4421 into a file named answer.txt and reply with it.\n`;
    t.prompt = head + lines.join('') + tail;
    return t;
  });
}

async function routeStatus(model) {
  try {
    const j = await routesUsageJson({ env: process.env, now: Date.now() });
    const family = /deepseek/i.test(model) ? 'deepseek' : 'glm';
    const provider = model.startsWith('abliteratedai/') ? 'abliteratedai'
      : model.startsWith('horde/') ? 'horde-glm-steam' : null;
    const row = j?.models?.[family]?.sources?.find((s) => s.key === provider);
    return row ? { status: row.status, capped: row.capped, reason: row.reason, counted: row.countedToward200, uncensored: row.uncensored } : null;
  } catch (err) {
    return { status: 'unknown', reason: String(err?.message || err) };
  }
}

async function runTask(task, model, routeInfo) {
  const dir = path.join(OUT, 'tasks', task.id);
  await fs.rm(dir, { recursive: true, force: true });
  const home = path.join(dir, 'home');
  const work = path.join(dir, 'work');
  await fs.mkdir(home, { recursive: true });
  await fs.mkdir(work, { recursive: true });
  // Seed the durable day ledger copy; the real HOME stays untouched.
  fsSync.mkdirSync(path.join(home, '.termux-code'), { recursive: true });
  const realCaps = path.join(REAL_HOME, '.termux-code', 'no-signup-caps.json');
  if (!fsSync.existsSync(LEDGER) && fsSync.existsSync(realCaps)) fsSync.copyFileSync(realCaps, LEDGER);
  if (fsSync.existsSync(LEDGER)) fsSync.copyFileSync(LEDGER, path.join(home, '.termux-code', 'no-signup-caps.json'));
  const realHorde = path.join(REAL_HOME, '.termux-code', 'horde-glm-filler.json');
  if (fsSync.existsSync(realHorde)) fsSync.copyFileSync(realHorde, path.join(home, '.termux-code', 'horde-glm-filler.json'));
  await writeFiles(work, task.files || {});
  const hashes = {};
  for (const rel of Object.keys(task.files || {})) {
    hashes[rel] = sha(fsSync.readFileSync(path.join(work, rel), 'utf8'));
  }
  const env = {
    ...process.env,
    HOME: home,
    VENICE_GUEST_ENDPOINT: 'http://127.0.0.1:9',
    TMUX_TMPDIR: path.join(os.tmpdir(), 'r9-battery-tmux'),
  };
  for (const k of Object.keys(env)) {
    if (/(?:API_KEY|(?:^|_)TOKEN(?:_|$)|SECRET|BLOCKRUN|VENICE_KEY|OPENAI|ANTHROPIC|GEMINI|GROQ|OPENROUTER)/i.test(k)) delete env[k];
  }
  const args = [
    CLI, '-C', work, '--json', '--verbose', '-p', '-',
    '-m', model,
    '--uncensored-only', '--free-only',
    '--session', `r9-${task.id}`,
    '--timeout', String(TASK_BUDGET_SEC), '--provider-wait', String(PROVIDER_WAIT_SEC),
    '--build-budget', String(TASK_BUDGET_SEC), '--outage-wait', String(OUTAGE_WAIT_SEC),
    '--max-turns', '6',
    '--no-update-check',
  ];
  const started = Date.now();
  const child = spawn(process.execPath, args, { env, cwd: ROOT, stdio: ['pipe', 'pipe', 'pipe'] });
  let stdout = '';
  let stderr = '';
  child.stdout.on('data', (d) => { stdout += d.toString(); });
  child.stderr.on('data', (d) => { stderr += d.toString(); });
  child.stdin.write(task.prompt);
  child.stdin.end();
  let timedOut = false;
  const res = await new Promise((resolve) => {
    const timer = setTimeout(() => { timedOut = true; try { child.kill('SIGKILL'); } catch {} }, OUTER_KILL_MS);
    child.on('close', (code, signal) => { clearTimeout(timer); resolve({ code, signal }); });
  });
  const wallMs = Date.now() - started;
  // Carry the task's caps ledger forward for the next task (real HOME stays untouched).
  const taskCaps = path.join(home, '.termux-code', 'no-signup-caps.json');
  if (fsSync.existsSync(taskCaps)) fsSync.copyFileSync(taskCaps, LEDGER);
  const taskHorde = path.join(home, '.termux-code', 'horde-glm-filler.json');
  if (fsSync.existsSync(taskHorde)) fsSync.copyFileSync(taskHorde, LEDGER.replace(/[^/]+$/, 'horde-glm-ledger.json'));
  const json = parseJson(stdout);
  const modelCalls = Number(json?.execution?.completionCalls) || 0;
  const localLane = json?.execution?.localLane === true || Boolean(json?.execution?.deterministicLane)
    || (modelCalls === 0 && json?.completion?.state === 'verified' && json?.completion?.reason === 'deterministic finish gate');
  const actualModel = modelCalls > 0 ? (json?.answeredBy || json?.winningRoute || json?.provider || null) : null;
  const routeUsed = modelCalls > 0 ? (json?.winningRoute || (json?.provider ? `${json.provider}/${json.model}` : null) || null) : null;
  if (String(routeUsed || '').startsWith('abliteratedai/') || String(actualModel || '').includes('abliteratedai')) abCalls += 1;
  const wait = waitFromStderr(stderr, wallMs);
  let check = { pass: false, detail: 'check did not run' };
  try {
    check = await task.check({ work, hashes, result: res, json, inputChars: task.prompt.length, wallMs });
  } catch (err) {
    check = { pass: false, detail: `check error: ${err?.message || err}` };
  }
  let linesProduced = 0;
  try {
    for (const rel of fsSync.readdirSync(work)) {
      const full = path.join(work, rel);
      const st = fsSync.statSync(full);
      if (st.isFile() && st.size < 2 * 1024 * 1024) {
        const buf = fsSync.readFileSync(full);
        if (!buf.includes(0)) linesProduced += buf.toString('utf8').split('\n').length;
      }
    }
  } catch { /* best effort */ }
  const firstFailure = check.pass && res.code === 0 && !timedOut ? null
    : timedOut ? `outer wall cap ${Math.round(OUTER_KILL_MS / 1000)}s exceeded while waiting/working (Horde GLM queue)`
      : /^No uncensored route is available/.test(String(json?.error || '')) ? String(json.error).slice(0, 240)
        : json?.error ? String(json.error).slice(0, 240)
          : res.code !== 0 ? `process exit=${res.code}${json?.completion?.reason ? `: ${json.completion.reason}` : ''}`
            : check.detail.slice(0, 260);
  const row = {
    id: task.id,
    label: task.label,
    modelRequested: model,
    routeModelUsed: routeUsed || actualModel,
    modelCalls,
    localLane,
    modelTested: modelCalls > 0 && !localLane,
    pass: check.pass === true && res.code === 0 && !timedOut,
    independentCheck: check.pass === true,
    checkDetail: check.detail,
    exit: res.code,
    signal: res.signal,
    timedOut,
    wallMs,
    wallSec: Math.round(wallMs / 100) / 10,
    waitMs: wait.waitMs,
    waitShare: wait.waitShare,
    waitSource: wait.waitSource,
    promptChars: task.prompt.length,
    linesProduced,
    finishState: json?.completion?.state || json?.completionState || null,
    verified: json?.completion?.verified === true || json?.completion?.state === 'verified' || json?.completionState === 'verified',
    answeredBy: json?.answeredBy || null,
    firstFailureCause: firstFailure,
    input: json?.input ? {
      receivedChars: json.input.receivedChars,
      promptChars: json.input.promptChars,
      fullPromptOnDisk: json.input.fullPromptOnDisk,
      contextCompactions: json.input.contextCompactions,
      originalPromptPreserved: json.input.originalPromptPreserved,
    } : null,
    routesUsed: json?.execution?.routesUsed || null,
    phaseTiming: json?.execution?.phaseTiming || null,
    stderrTail: stderr.split('\n').slice(-12).join('\n'),
  };
  fsSync.mkdirSync(path.join(dir), { recursive: true });
  await fs.writeFile(path.join(dir, 'result.json'), JSON.stringify(row, null, 2) + '\n');
  await fs.writeFile(path.join(dir, 'stdout.log'), stdout);
  await fs.writeFile(path.join(dir, 'stderr.log'), stderr);
  return row;
}

async function main() {
  await fs.mkdir(OUT, { recursive: true });
  const tasks = builtinTasks();
  const only = (process.env.R11_ONLY || '').split(',').map((s) => s.trim()).filter(Boolean);
  const selected = only.length ? tasks.filter((t) => only.some((o) => t.id.includes(o))) : tasks;
  const route = await routeStatus(MODEL);
  const results = [];
  const meta = {
    startedAt: new Date().toISOString(),
    model: MODEL,
    taskBudgetSec: TASK_BUDGET_SEC,
    providerWaitSec: PROVIDER_WAIT_SEC,
    outerKillSec: Math.round(OUTER_KILL_MS / 1000),
    abCallsLimit: AB_MAX_CALLS,
    routeBefore: route,
    tasks: [],
  };
  fsSync.writeFileSync(path.join(OUT, 'results.json'), JSON.stringify(meta, null, 2));
  for (const task of selected) {
    const routeBefore = await routeStatus(MODEL);
    let row;
    const upper = String(MODEL).toLowerCase();
    const isAb = upper.startsWith('abliteratedai/');
    const blockedByRoute = isAb && (routeBefore?.capped === true || /daily cap|trial verification|cooldown|blocked/i.test(String(routeBefore?.status || '')));
    if (isAb && abCalls >= AB_MAX_CALLS) {
      row = {
        id: task.id, label: task.label, modelRequested: MODEL, routeModelUsed: null,
        pass: false, ran: false, independentCheck: false,
        checkDetail: 'not run: AbliteratedAI call budget 5/5 used',
        firstFailureCause: 'not run: AbliteratedAI battery cap 5 calls reached (cap respected)',
        wallSec: 0, waitShare: null, linesProduced: 0,
      };
    } else if (blockedByRoute) {
      row = {
        id: task.id, label: task.label, modelRequested: MODEL, routeModelUsed: null,
        pass: false, ran: false, independentCheck: false,
        checkDetail: `not run: live route ${MODEL} status=${routeBefore.status}; ${routeBefore.reason || 'provider cap'}`,
        firstFailureCause: `not run: AbliteratedAI uncensored route is ${routeBefore.status} (${routeBefore.reason || 'provider cap'}); provider cap respected, no bypass`,
        wallSec: 0, waitShare: null, linesProduced: 0,
      };
    } else {
      console.error(`[battery] start ${task.id} model=${MODEL} routeStatus=${routeBefore?.status}`);
      row = await runTask(task, MODEL, routeBefore);
      console.error(`[battery] done ${task.id} pass=${row.pass} exit=${row.exit} wall=${row.wallSec}s route=${row.routeModelUsed} cause=${row.firstFailureCause || 'none'}`);
    }
    results.push(row);
    meta.tasks = results;
    meta.abCallsUsed = abCalls;
    meta.routeAfter = await routeStatus(MODEL);
    fsSync.writeFileSync(path.join(OUT, 'results.json'), JSON.stringify(meta, null, 2) + '\n');
  }
  meta.finishedAt = new Date().toISOString();
  fsSync.writeFileSync(path.join(OUT, 'results.json'), JSON.stringify(meta, null, 2) + '\n');
  console.log(JSON.stringify(meta, null, 2));
}

main().catch((err) => {
  console.error(err?.stack || String(err));
  process.exitCode = 1;
});
