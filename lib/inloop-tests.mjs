/**
 * Round 28: in-loop test feedback.
 *
 * After a step writes or edits source/test code, the harness runs the
 * project's detected test command once with a short timeout and gives the
 * next step a compact result: pass/fail counts, first failing test name,
 * assertion actual/expected, and the top of the output.
 */
import { spawn } from 'node:child_process';
import { extractTestCounts } from './finish-repair.mjs';
import { parseTestFailure } from './action-guards.mjs';
import { promptRequestsTests, scriptRunCommandForPrompt } from './verify.mjs';

export const INLOOP_TEST_TIMEOUT_MS_DEFAULT = 10_000;
export const INLOOP_OUTPUT_TOP_CHARS = 320;

const TEST_COMMAND_RE = /(?:^|\s)(?:node\s+--test|npm\s+(?:run\s+)?test|pnpm\s+test|yarn\s+test|bun\s+test|pytest|python3?\s+-m\s+pytest|jest|vitest|cargo\s+test|go\s+test)\b/i;

export function isInLoopTestCommand(command) {
  return TEST_COMMAND_RE.test(String(command ?? '').trim());
}

export function isJsSyntaxPath(rel) {
  const p = String(rel ?? '').replace(/\\/g, '/');
  return /\.(?:js|mjs)$/i.test(p);
}

export function isCodeOrTestPath(rel) {
  const p = String(rel ?? '').replace(/\\/g, '/');
  if (!p) return false;
  if (/\.(?:test|spec)\.[cm]?[jt]sx?$/i.test(p) || /(?:^|\/)(?:tests?|__tests__)\//i.test(p)) return true;
  return /\.(?:mjs|cjs|js|jsx|ts|tsx|py|rb|go|rs|java|kt|swift|php)$/i.test(p);
}

export function parseActualExpected(output = '') {
  const text = String(output ?? '');
  const pick = (name) => {
    const re = new RegExp(`^\\s*${name}:\\s*(.+?)\\s*$`, 'm');
    const m = re.exec(text);
    return m ? m[1].replace(/,$/, '').trim().slice(0, 120) : '';
  };
  let actual = pick('actual');
  let expected = pick('expected');
  if (!actual || !expected) {
    const m = /expected\s+(.+?)\s+to\s+(?:strictly\s+)?(?:equal|be|deeply equal)\s+(.+?)(?:\.|$)/im.exec(text);
    if (m) {
      actual = actual || m[1].trim().slice(0, 120);
      expected = expected || m[2].trim().slice(0, 120);
    }
  }
  return { actual, expected };
}

export function outputTop(output = '', maxChars = INLOOP_OUTPUT_TOP_CHARS) {
  const lines = String(output ?? '').split(/\r?\n/)
    .map((l) => l.replace(/\s+$/, ''))
    .filter((l) => l.trim() && !/^exit\s+\d+\b/.test(l.trim()));
  return lines.slice(0, 5).join(' | ').slice(0, maxChars);
}

export function formatInLoopFeedback({
  command = '', timedOut = false, timeoutMs = INLOOP_TEST_TIMEOUT_MS_DEFAULT,
  exitCode = 0, output = '',
} = {}) {
  const cmd = String(command || 'test command').trim();
  if (timedOut) {
    return `[In-loop tests] test run timed out after ${Math.round(Number(timeoutMs) || 0)}ms: ${cmd}. The loop continues; simplify or fix the slow test.`;
  }
  const counts = extractTestCounts(output);
  const tests = counts.tests ?? counts.pass ?? 0;
  const pass = counts.pass ?? 0;
  const fail = counts.fail ?? 0;
  const parsed = parseTestFailure(output);
  const zeroTests = Number(tests) === 0 && Number(pass) === 0 && Number(fail) === 0;
  if (Number(exitCode) === 0 && Number(fail) === 0 && !zeroTests && parsed.failingTests.length === 0) {
    return `[In-loop tests] ${cmd} passed: ${tests} tests, ${pass} pass, ${fail} fail.`;
  }
  if (zeroTests && Number(exitCode) === 0) {
    return `[In-loop tests] ${cmd} ran 0 tests: tests 0, pass 0, fail 0. Write a real test that exercises the code; tests must pass.`;
  }
  const failingTest = parsed.failingTests[0] || 'test run failed';
  const { actual, expected } = parseActualExpected(output);
  const top = outputTop(output);
  return [
    `[In-loop tests] ${cmd} failed: ${tests} tests, ${pass} pass, ${fail} fail.`,
    `First failing test: ${failingTest}`,
    `Assertion: actual=${actual || '(not reported)'}, expected=${expected || '(not reported)'}`,
    `Output top: ${top || '(no output captured)'}`,
  ].join('\n');
}

function normalizeRunResult(res, command, timeoutMs) {
  if (typeof res === 'string') {
    const m = /^exit\s+(\d+)\b/.exec(res);
    const exitCode = m ? Number(m[1]) : (/timed out/i.test(res) ? 124 : 0);
    return { command, exitCode, timedOut: /test run timed out|timed out/i.test(res) && !m, output: res, timeoutMs };
  }
  const output = String(res?.output ?? res?.stdout ?? '');
  const exitCode = Number.isFinite(Number(res?.exitCode ?? res?.status)) ? Number(res.exitCode ?? res.status) : 0;
  return {
    command: String(res?.command || command),
    exitCode,
    timedOut: Boolean(res?.timedOut),
    output: output.includes('\n') || /^exit\s+\d+/.test(output) ? output : `exit ${exitCode}\n${output}`,
    timeoutMs,
  };
}

export async function runInLoopTests({
  root, command, timeoutMs = INLOOP_TEST_TIMEOUT_MS_DEFAULT,
  runner = null, env = process.env,
} = {}) {
  const ms = Math.max(50, Math.round(Number(timeoutMs) || INLOOP_TEST_TIMEOUT_MS_DEFAULT));
  if (typeof runner === 'function') {
    const res = await runner(command, root, ms);
    return normalizeRunResult(res, command, ms);
  }
  return new Promise((resolve) => {
    let child;
    let stdout = '';
    let stderr = '';
    let done = false;
    let timedOut = false;
    const finish = (exitCode) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve({
        command,
        exitCode: timedOut ? 124 : (Number.isFinite(Number(exitCode)) ? Number(exitCode) : 1),
        timedOut,
        output: `exit ${timedOut ? 124 : (Number.isFinite(Number(exitCode)) ? Number(exitCode) : 1)}\n${stdout}${stderr}`,
        timeoutMs: ms,
      });
    };
    const killGroup = (sig) => {
      try { if (child?.pid) process.kill(-child.pid, sig); } catch { /* already gone */ }
    };
    const timer = setTimeout(() => {
      timedOut = true;
      killGroup('SIGTERM');
      setTimeout(() => killGroup('SIGKILL'), 300).unref?.();
      finish(124);
    }, ms);
    try {
      child = spawn('sh', ['-c', command], {
        cwd: root,
        env: { ...env, CI: '1', NO_COLOR: '1', NODE_TEST_CONTEXT: undefined },
        detached: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      child.stdout.on('data', (chunk) => { if (stdout.length < 256_000) stdout += chunk; });
      child.stderr.on('data', (chunk) => { if (stderr.length < 256_000) stderr += chunk; });
      child.on('error', (err) => { stderr += `\n${err?.message || String(err)}`; finish(1); });
      child.on('close', (code) => finish(code));
    } catch (err) {
      stderr += `\n${err?.message || String(err)}`;
      finish(1);
    }
  });
}

const shellQuote = (value) => `'${String(value).replace(/'/g, `'\\''`)}'`;

/** Run `node --check` on one written/edited .js/.mjs file. */
export async function runInLoopSyntax({
  root, file, timeoutMs = 5000, runner = null, env = process.env,
} = {}) {
  const rel = String(file ?? '').replace(/\\/g, '/');
  const command = `node --check ${shellQuote(rel)}`;
  const run = await runInLoopTests({ root, command, timeoutMs, runner, env });
  const ok = !run.timedOut && Number(run.exitCode) === 0;
  const lines = String(run.output ?? '').split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !/^exit\s+\d+\b/.test(l));
  return { file: rel, command, ok, exitCode: run.exitCode, timedOut: run.timedOut, output: lines.join(' | ').slice(0, INLOOP_OUTPUT_TOP_CHARS) };
}

export function formatSyntaxFeedback({ file = '', ok = true, timedOut = false, timeoutMs = 5000, output = '' } = {}) {
  const rel = String(file || 'file');
  if (ok) return `[In-loop syntax] ${rel}: syntax ok (node --check).`;
  if (timedOut) return `[In-loop syntax] ${rel}: syntax check timed out after ${Math.round(Number(timeoutMs) || 0)}ms; fix or simplify the file.`;
  const detail = outputTop(output, INLOOP_OUTPUT_TOP_CHARS) || 'node --check reported a syntax error';
  return `[In-loop syntax] ${rel}: syntax error — node --check failed: ${detail}. Fix this syntax error in the next step.`;
}

export function buildDoneMeansLine({ request = '', files = [], command = '' } = {}) {
  const req = String(request ?? '');
  if (!/\b(?:build|create|implement|write|make)\b/i.test(req)) return '';
  const names = [...new Set((files || []).map((f) => String(f ?? '').trim()).filter(Boolean))];
  const listed = names.length
    ? names.slice(0, 8).join(', ') + (names.length > 8 ? ` (+${names.length - 8} more)` : '')
    : 'the requested files';
  const scriptCmd = scriptRunCommandForPrompt(req, names);
  if (scriptCmd && !promptRequestsTests(req)) {
    return `Done means: write ${listed}; run it with \`${scriptCmd}\` and show the real output; no test suite is needed.`;
  }
  let cmd = String(command ?? '').trim();
  if (!cmd) {
    const m = /\b(npm test|node --test(?: [^\n.;`]+)?|pytest(?: [^\n.;`]+)?|cargo test|go test(?: \.\/\.\.\.)?)\b/i.exec(req);
    if (m) cmd = m[1].trim();
  }
  return `Done means: write ${listed}; test command: ${cmd || 'not declared yet'}; tests must pass.`;
}
