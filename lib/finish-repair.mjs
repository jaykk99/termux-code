/**
 * Round 26 bounded finish repair.
 *
 * After a coding run, run the independent test check. If it fails, give the
 * model the exact failure, the test file and the source file under test, let
 * it make one targeted change, then rerun. Repeat until all tests pass or the
 * repair budget is spent. Every repair step counts against the run's step
 * budget, so this can never loop forever.
 *
 * Workspace safety: repair only applies explicit write/edit tool calls whose
 * target stays inside the workspace root. It never runs shell commands, and it
 * rejects absolute paths, `..` escapes and symlink targets outside root.
 */
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { parseTestFailure } from './action-guards.mjs';
import { nodeTestSourceHasCases } from './verify.mjs';

export const REPAIR_STEPS_DEFAULT = 3;
export const REPAIR_STEP_MAX = 8;

const WRITE_TOOLS = new Set(['write_file', 'append_file', 'edit_file', 'multi_edit', 'apply_patch']);

export function repairStepBudget({ agent = {}, metrics = {}, env = process.env } = {}) {
  const raw = Number(env?.TERMUX_CODE_REPAIR_STEPS);
  const wanted = Number.isFinite(raw) && raw >= 1 ? Math.round(raw) : REPAIR_STEPS_DEFAULT;
  const cap = Math.min(REPAIR_STEP_MAX, wanted);
  const maxSteps = Number.isInteger(agent.maxSteps) && agent.maxSteps > 0
    ? agent.maxSteps
    : (Number.isInteger(agent.reasoning?.maxSteps) && agent.reasoning.maxSteps > 0
      ? agent.reasoning.maxSteps
      : (Number.isInteger(metrics.maxSteps) && metrics.maxSteps > 0 ? metrics.maxSteps : 40));
  const used = Math.max(0, Number(metrics.stepsSpent) || 0) + Math.max(0, Number(metrics.repairSteps) || 0);
  const remaining = maxSteps - used;
  // A bounded repair phase always gets its cap (3 by default): if the model
  // loop used all its steps, these repair steps still count and the step
  // budget is extended by them (see turn() below).
  return Math.max(0, Math.min(cap, remaining > 0 ? remaining : cap));
}

export function isWithinWorkspace(root, relOrAbs) {
  if (typeof relOrAbs !== 'string' || !relOrAbs.trim()) return false;
  const raw = relOrAbs.trim();
  if (raw.includes('\0') || path.isAbsolute(raw)) return false;
  const parts = raw.split(/[\\/]+/);
  if (parts.includes('..')) return false;
  const base = path.resolve(root);
  const abs = path.resolve(base, raw);
  return abs === base || abs.startsWith(base + path.sep);
}

function patchTargets(patch) {
  const text = String(patch ?? '');
  const out = [];
  for (const m of text.matchAll(/^\*\*\* (?:Update|Add|Delete) File:\s*(.+)$/gm)) out.push(m[1].trim());
  for (const m of text.matchAll(/^(?:\+\+\+|---)\s+(?:[ab]\/)?(.+)$/gm)) {
    const p = m[1].trim();
    if (p !== '/dev/null') out.push(p);
  }
  return [...new Set(out)];
}

/** Check a tool call before repair runs it. Returns {ok, reason, paths}. */
export function repairWriteTargets(call, root) {
  const name = String(call?.name ?? '');
  if (!WRITE_TOOLS.has(name)) {
    return { ok: false, reason: `repair only allows file edits inside the workspace, not ${name || 'this tool'}` };
  }
  const args = call?.args ?? {};
  let targets = [];
  if (name === 'multi_edit') {
    if (Array.isArray(args.edits)) targets = args.edits.map((e) => e?.path ?? e?.file).filter(Boolean);
    if (args.path || args.file) targets.push(args.path ?? args.file);
  } else if (name === 'apply_patch') {
    targets = patchTargets(args.patch);
  } else {
    targets = [args.path ?? args.file].filter(Boolean);
  }
  if (!targets.length) return { ok: false, reason: 'repair edit named no workspace file' };
  for (const t of targets) {
    if (/(?:^|\/)(?:tests?|__tests__)\//.test(String(t)) || /\.(?:test|spec)\.[cm]?js$/i.test(String(t)) || /(?:^|\/)package\.json$/.test(String(t))) {
      return { ok: false, reason: `repair refused to edit test/config file: ${String(t).slice(0,180)}; fix code under test` };
    }
    if (!isWithinWorkspace(root, t)) {
      return { ok: false, reason: `repair refused to write outside the workspace: ${String(t).slice(0, 180)}` };
    }
  }
  return { ok: true, paths: targets };
}

async function walkFiles(root, { limit = 80 } = {}) {
  const skip = new Set(['node_modules', '.git', '.termux-code']);
  const out = [];
  const walk = async (dir, rel) => {
    if (out.length >= limit) return;
    let entries = [];
    try { entries = await fs.readdir(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      if (out.length >= limit) return;
      if (e.isDirectory()) {
        if (!skip.has(e.name)) await walk(path.join(dir, e.name), rel ? `${rel}/${e.name}` : e.name);
      } else if (e.isFile()) {
        out.push(rel ? `${rel}/${e.name}` : e.name);
      }
    }
  };
  await walk(path.resolve(root), '');
  return out;
}

function testLike(rel) {
  return /(?:^|\/)(?:tests?|__tests__)\//.test(rel) || /\.(?:test|spec)\.[cm]?js$/i.test(rel);
}

/** Count node:test / TAP / mocha-style test lines from a check output. */
export function extractTestCounts(output = '') {
  const text = String(output ?? '');
  const pick = (name) => {
    const re = new RegExp(`(?:^|\\n)\\s*(?:[\u2139#]-?\\s*)?${name}\\s+(\\d+)\\b`, 'i');
    const m = re.exec(text);
    return m ? Number(m[1]) : null;
  };
  let tests = pick('tests');
  let pass = pick('pass');
  let fail = pick('fail');
  if (tests === null) {
    const m = /(\d+)\s+tests?\b/i.exec(text);
    if (m) tests = Number(m[1]);
  }
  if (pass === null) {
    const m = /(\d+)\s+passing\b/i.exec(text);
    if (m) pass = Number(m[1]);
  }
  if (fail === null) {
    const m = /(\d+)\s+failing\b/i.exec(text);
    if (m) fail = Number(m[1]);
  }
  return { tests, pass, fail };
}

/** Build the verified final answer from local files and test evidence. */
export async function buildLocalEvidenceAnswer({ root, files = [], command = '', output = '', task = '' } = {}) {
  const rels = [];
  for (const rel of files) {
    const r = String(rel || '').replace(/^\/+/, '');
    if (r && !rels.includes(r) && isWithinWorkspace(root, r)) rels.push(r);
  }
  const fileLines = [];
  let description = '';
  try {
    const pkg = JSON.parse(await fs.readFile(path.join(root, 'package.json'), 'utf8'));
    if (typeof pkg?.description === 'string' && pkg.description.trim()) description = pkg.description.trim();
  } catch { /* no package.json */ }
  if (!description) {
    const first = String(task ?? '').replace(/\s+/g, ' ').trim();
    description = first ? first.slice(0, 180) : 'the requested project files in this workspace';
  }
  for (const rel of rels) {
    try {
      const text = await fs.readFile(path.join(root, rel), 'utf8');
      const lines = text ? text.split(/\r?\n/).length - (text.endsWith('\n') ? 1 : 0) : 0;
      fileLines.push(`- ${rel} (${lines} line${lines === 1 ? '' : 's'})`);
    } catch { /* deleted or unreadable */ }
  }
  const counts = extractTestCounts(output);
  const testLine = counts.tests !== null || counts.pass !== null
    ? `Tests: ${counts.tests !== null ? counts.tests : '?'} tests, ${counts.pass !== null ? counts.pass : '?'} pass, ${counts.fail !== null ? counts.fail : 0} fail.`
    : 'Tests: real test suite passed (count not reported).';
  return [
    'Done. The independent local check passed on the final files.',
    `What the app does: ${description}`,
    fileLines.length ? `Changed files:\n${fileLines.join('\n')}` : `Changed files: ${rels.join(', ') || '(none reported)'}`,
    `Test command: ${command || '(not reported)'}`,
    testLine,
    'Result: exit 0; all tests passed after the last edit.',
  ].join('\n');
}

export function failingTestName(output, parsed = null) {
  const p = parsed || parseTestFailure(output);
  const names = (p.failingTests || []).map((n) => String(n || '').trim()).filter(Boolean);
  if (names.length) return names[0];
  const text = String(output ?? '');
  const line = text.split(/\r?\n/).find((l) => /^\s*(?:✖|not ok\s+\d+)/.test(l));
  if (line) return line.replace(/^\s*(?:✖|not ok\s+\d+\s*-?)\s*/, '').replace(/\s*\([^)]*ms\)\s*$/, '').trim();
  return 'test run failed';
}

/** Pick the test file (for the failing test) and the source file it imports. */
export async function repairFilesFor(root, { output = '', command = '', parsed = null } = {}) {
  const files = await walkFiles(root);
  const tests = files.filter(testLike).filter((f) => /\.(?:test|spec)\.[cm]?js$/i.test(f) || /(?:^|\/)tests?\//.test(f));
  const name = failingTestName(output, parsed);
  const fromOutput = /((?:tests?|__tests__)\/[A-Za-z0-9_.\-\/]+\.(?:test|spec)\.[cm]?js|[A-Za-z0-9_.\-\/]+\.(?:test|spec)\.[cm]?js)/.exec(String(output ?? ''))?.[1]
    || /((?:tests?|__tests__)\/[A-Za-z0-9_.\-\/]+\.(?:test|spec)\.[cm]?js|[A-Za-z0-9_.\-\/]+\.(?:test|spec)\.[cm]?js)/.exec(String(command ?? ''))?.[1]
    || '';
  let testFile = fromOutput && files.includes(fromOutput.replace(/^\.\//, '')) ? fromOutput.replace(/^\.\//, '') : '';
  if (!testFile && name) {
    for (const rel of tests) {
      try {
        const text = await fs.readFile(path.join(root, rel), 'utf8');
        if (text.includes(name)) { testFile = rel; break; }
      } catch { /* keep looking */ }
    }
  }
  if (!testFile) {
    for (const rel of tests) {
      try {
        const text = await fs.readFile(path.join(root, rel), 'utf8');
        if (nodeTestSourceHasCases(text)) { testFile = rel; break; }
      } catch { /* keep looking */ }
    }
  }
  if (!testFile) testFile = tests[0] || '';
  let sourceFile = '';
  if (testFile) {
    try {
      const text = await fs.readFile(path.join(root, testFile), 'utf8');
      const dir = path.dirname(testFile);
      for (const m of text.matchAll(/(?:from\s*|import\s*\(\s*)['"](\.[^'"]+)['"]/g)) {
        const base = path.posix.normalize(path.posix.join(dir.split(path.sep).join('/'), m[1]));
        const candidates = [base, `${base}.mjs`, `${base}.js`, `${base}.cjs`, `${base}/index.mjs`, `${base}/index.js`];
        const hit = candidates.find((c) => files.includes(c) && !testLike(c));
        if (hit) { sourceFile = hit; break; }
      }
    } catch { /* fall through */ }
  }
  if (!sourceFile) {
    sourceFile = files.find((f) => /^src\//.test(f) && /\.(?:mjs|js|cjs)$/i.test(f) && !testLike(f))
      || files.find((f) => /\.(?:mjs|js|cjs)$/i.test(f) && !testLike(f))
      || '';
  }
  return { testFile, sourceFile, failingTest: name };
}

async function readLimited(root, rel, max = 4000) {
  if (!rel || !isWithinWorkspace(root, rel)) return '';
  try {
    const text = await fs.readFile(path.join(root, rel), 'utf8');
    return text.length > max ? `${text.slice(0, max)}\n...[truncated]` : text;
  } catch { return ''; }
}

export function buildRepairPrompt({ failingTest, output = '', testFile = '', testContent = '', sourceFile = '', sourceContent = '', attempt = 1, budget = 1 } = {}) {
  const tail = String(output ?? '').trim().slice(-2600);
  return [
    `[Finish repair ${attempt}/${budget}] The independent test check still fails.`,
    `First failing test: ${failingTest || 'test run failed'}`,
    `Exact failure output:\n${tail || '(no output captured)'}`,
    testFile ? `Test file: ${testFile}\n\`\`\`\n${testContent || '(empty)'}\n\`\`\`` : 'Test file: not found',
    sourceFile ? `File under test: ${sourceFile}\n\`\`\`\n${sourceContent || '(empty)'}\n\`\`\`` : 'File under test: not found',
    'Make ONE targeted change that fixes the first failing test. Use edit_file or write_file. Keep the test file and its assertions unchanged. Fix the code under test; do not replace the module or delete tests. Write only inside the workspace. Reply with the single tool call, then the harness reruns the tests.',
  ].join('\n\n');
}

function outputExitCode(output) {
  const s = String(output ?? '');
  const m = /^exit\s+(\d+)\b/m.exec(s) || /\bexit(?: code)?[:=]\s*(\d+)\b/i.exec(s);
  if (m) return Number(m[1]);
  if (/(?:^|\n)\s*(?:ℹ\s*fail\s+[1-9]|#\s*fail\s+[1-9]|✖|not ok\b)/.test(s)) return 1;
  return 0;
}

async function runDefault(command, root, timeoutMs = 120_000) {
  const r = spawnSync('sh', ['-c', command], {
    cwd: root, encoding: 'utf8', timeout: timeoutMs, maxBuffer: 2 * 1024 * 1024,
    env: { ...process.env, CI: '1', NO_COLOR: '1', NODE_TEST_CONTEXT: undefined },
  });
  const code = typeof r.status === 'number' ? r.status : 124;
  return `exit ${code}\n${r.stdout || ''}${r.stderr || ''}`;
}

async function testPasses(root, command, output) {
  const exit = outputExitCode(output);
  if (exit !== 0) return false;
  const text = String(output ?? '');
  if (/\btests 0\b|Ran 0 tests|\b0 passing\b/i.test(text) || /test file has no test cases/i.test(text)) return false;
  // A node:test command must point at a test file with real cases.
  if (/^(?:npm test|npm run test|node --test)\b/.test(String(command ?? '').trim())) {
    let rel = '';
    const explicit = /^node --test\s+(\S+)/.exec(String(command).trim())?.[1]?.replace(/^\.\//, '');
    if (explicit) rel = explicit;
    else {
      const files = await walkFiles(root);
      const tests = files.filter((f) => /\.(?:test|spec)\.[cm]?js$/i.test(f));
      let anyCases = false;
      for (const f of tests) {
        try {
          if (nodeTestSourceHasCases(await fs.readFile(path.join(root, f), 'utf8'))) { anyCases = true; break; }
        } catch { /* ignore */ }
      }
      if (tests.length && !anyCases) return false;
      if (!tests.length) return false;
    }
    if (rel) {
      try {
        if (!nodeTestSourceHasCases(await fs.readFile(path.join(root, rel), 'utf8'))) return false;
      } catch { return false; }
    }
  }
  return true;
}

/**
 * Run the bounded repair loop.
 * Returns { ok, attempts, budget, failingTest, testFile, sourceFile, reason, output }.
 */
export async function runFinishRepairPhase({
  root,
  completeFn,
  messages = [],
  agent = {},
  metrics = {},
  command = '',
  verifyRunner = null,
  toolRunner = null,
  budget = null,
  env = process.env,
  runCommand = runDefault,
} = {}) {
  if (!root || typeof completeFn !== 'function') {
    return { ok: false, attempts: 0, budget: 0, reason: 'repair needs a workspace and model call' };
  }
  const maxRepair = budget === null || budget === undefined
    ? repairStepBudget({ agent, metrics, env })
    : Math.max(0, Math.min(REPAIR_STEP_MAX, Number(budget) || 0));
  const runner = typeof verifyRunner === 'function'
    ? verifyRunner
    : (cmd, cwd) => runCommand(cmd, cwd);
  const toolExec = typeof toolRunner === 'function' ? toolRunner : null;
  const repair = { ok: false, attempts: 0, budget: maxRepair, failingTest: '', testFile: '', sourceFile: '', reason: '', output: '' };
  if (!command) { repair.reason = 'repair needs a test command'; return repair; }
  if (!(maxRepair > 0)) {
    const out = await runner(command, root).catch((e) => `exit 1\n${e?.message || e}`);
    repair.output = String(out ?? '');
    const parsed = parseTestFailure(repair.output);
    repair.failingTest = failingTestName(repair.output, parsed);
    repair.reason = 'repair budget is 0';
    return repair;
  }

  // Initial check is not a repair step. A repair step is one targeted model
  // change plus the rerun that checks it, counted in both budgets.
  let output = String(await runner(command, root).catch((e) => `exit 1\n${e?.message || e}`) ?? '');
  repair.output = output;
  if (await testPasses(root, command, output)) {
    repair.ok = true;
    repair.reason = '';
    return repair;
  }
  let parsed = parseTestFailure(output);
  let picked = await repairFilesFor(root, { output, command, parsed });
  repair.failingTest = picked.failingTest;
  repair.testFile = picked.testFile;
  repair.sourceFile = picked.sourceFile;
  repair.reason = `test failed: ${repair.failingTest}`;

  for (let attempt = 1; attempt <= maxRepair; attempt += 1) {
    repair.attempts = attempt;
    metrics.repairSteps = (Number(metrics.repairSteps) || 0) + 1;
    const testContent = await readLimited(root, picked.testFile, 4000);
    const sourceContent = await readLimited(root, picked.sourceFile, 4000);
    const prompt = buildRepairPrompt({
      failingTest: repair.failingTest, output, testFile: picked.testFile, testContent,
      sourceFile: picked.sourceFile, sourceContent, attempt, budget: maxRepair,
    });
    if (Array.isArray(messages)) messages.push({ role: 'user', content: prompt });
    let reply;
    try {
      reply = await completeFn({ repair: true, scope: 'repair', attempt, budget: maxRepair });
    } catch (err) {
      repair.reason = `repair model call failed: ${String(err?.message || err).slice(0, 180)}`;
      return repair;
    }
    const calls = Array.isArray(reply?.toolCalls) ? reply.toolCalls : [];
    const call = calls.find((c) => c && WRITE_TOOLS.has(c.name));
    if (!call) {
      repair.reason = `repair step ${attempt} returned no file edit`;
      return repair;
    } else {
      const target = repairWriteTargets(call, root);
      if (!target.ok) {
        repair.reason = target.reason;
        repair.blockedOutside = /outside the workspace/.test(target.reason);
        if (repair.blockedOutside) return repair;
      } else if (!toolExec) {
        repair.reason = 'repair has no tool runner';
        return repair;
      } else {
        let result;
        try {
          result = await toolExec(call.name, call.args ?? {}, { root, approve: async () => true });
          if (reply.assistantMessage && Array.isArray(messages)) messages.push(reply.assistantMessage);
          if (Array.isArray(messages)) messages.push({ role: 'user', content: `[Repair edit result]\n${String(result ?? '').slice(0, 600)}` });
          if (typeof agent.runErrors?.observeToolCall === 'function') {
            try { agent.runErrors.observeToolCall({ name: call.name, args: call.args ?? {}, result, ok: true }); } catch { /* best effort */ }
          }
        } catch (err) {
          repair.reason = `repair edit failed: ${String(err?.message || err).slice(0, 180)}`;
        }
      }
    }
    // Rerun after every step so the last test result is current.
    output = String(await runner(command, root).catch((e) => `exit 1\n${e?.message || e}`) ?? '');
    repair.output = output;
    if (await testPasses(root, command, output)) {
      repair.ok = true;
      repair.reason = '';
      return repair;
    }
    parsed = parseTestFailure(output);
    picked = await repairFilesFor(root, { output, command, parsed });
    repair.failingTest = picked.failingTest;
    repair.testFile = picked.testFile || repair.testFile;
    repair.sourceFile = picked.sourceFile || repair.sourceFile;
    repair.reason = `test failed: ${repair.failingTest}`;
  }

  repair.reason = `repair budget spent after ${repair.attempts} step(s); failing test: ${repair.failingTest}`;
  return repair;
}
