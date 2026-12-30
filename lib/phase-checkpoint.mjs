/**
 * Per-phase checkpoint for big-prompt builds. A timeout or provider kill
 * must cost at most one phase: base dir, prompt hash, phase, completed
 * steps, sections read and files/commands already landed survive on disk.
 * Written atomically (temp file + rename) so a kill never leaves half JSON.
 */
import { exactRequestedContent } from './write-gate.mjs';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { isRealTxCommand, extractTxHash } from './real-tx.mjs';
import { checkNamedBuiltinImports } from './import-check.mjs';
import { trackChildProcess, sweepProcessGroup } from './child-cleanup.mjs';

export const PHASE_CHECKPOINT_REL = '.termux-code/hookwatch/checkpoint.json';

function startsListeningOnImport(text) {
  const src = String(text || '');
  const guarded = /import\.meta\.url|require\.main|process\.argv\[1\]/.test(src);
  return !guarded && /^(?:server|app|httpServer)\.listen\s*\(/m.test(src);
}

function normalizeReadSections(list) {
  return [...new Set((Array.isArray(list) ? list : []).map((s) => String(s || '').trim()).filter(Boolean))].sort();
}

function safeBaseDir(baseDir) {
  const raw = String(baseDir ?? '').trim();
  if (!raw || raw === '.' || raw === '..' || raw.includes('/') || raw.includes('\\') || raw.includes('\0')) return '';
  const safe = raw.replace(/[^A-Za-z0-9_.-]/g, '');
  return safe && safe !== '.' && safe !== '..' ? safe : '';
}

export function normalizePhaseCheckpoint(input = {}) {
  const obj = input && typeof input === 'object' ? input : {};
  return {
    promptSha: typeof obj.promptSha === 'string' ? obj.promptSha : '',
    baseDir: safeBaseDir(obj.baseDir),
    phase: typeof obj.phase === 'string' ? obj.phase : '',
    completed: Array.isArray(obj.completed) ? [...new Set(obj.completed.map(String).filter(Boolean))] : [],
    phasesCompleted: Array.isArray(obj.phasesCompleted) ? [...new Set(obj.phasesCompleted.map(String).filter(Boolean))] : [],
    failedPhases: Array.isArray(obj.failedPhases) ? obj.failedPhases.filter((f) => f && typeof f === 'object' && f.id).slice(-30) : [],
    phaseTimings: Array.isArray(obj.phaseTimings) ? obj.phaseTimings
      .filter((t) => t && typeof t === 'object' && t.id)
      .map((t) => ({
        id: String(t.id), title: String(t.title || ''), status: String(t.status || 'passed'),
        durationMs: Math.max(0, Number(t.durationMs) || 0),
        seconds: Math.max(0, Number(t.seconds) || 0), at: String(t.at || ''),
      })).slice(-200) : [],
    phaseStartedAt: obj.phaseStartedAt && typeof obj.phaseStartedAt === 'object'
      ? Object.fromEntries(Object.entries(obj.phaseStartedAt).filter(([k, v]) => k && Number.isFinite(Number(v))).map(([k, v]) => [String(k), Number(v)]))
      : {},
    readSections: normalizeReadSections(obj.readSections),
    files: Array.isArray(obj.files) ? [...new Set(obj.files.map(String).filter(Boolean))] : [],
    commands: Array.isArray(obj.commands) ? obj.commands.filter((c) => c && typeof c === 'object').slice(-200) : [],
    next: typeof obj.next === 'string' ? obj.next : '',
    updatedAt: obj.updatedAt || new Date().toISOString(),
  };
}

export function phaseCheckpointPath(root, baseDir = '') {
  const rootAbs = path.resolve(root);
  const codeRoot = path.join(rootAbs, '.termux-code');
  const shaPath = path.join(rootAbs, PHASE_CHECKPOINT_REL);
  const safe = safeBaseDir(baseDir);
  if (!safe || safe === 'hookwatch') return shaPath;
  const candidate = path.join(codeRoot, safe, 'checkpoint.json');
  const rel = path.relative(codeRoot, candidate);
  // Defense in depth: the checkpoint must stay under <root>/.termux-code.
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return shaPath;
  return candidate;
}

export async function readPhaseCheckpoint(root, baseDir = '') {
  try {
    const raw = await fs.readFile(phaseCheckpointPath(root, baseDir), 'utf8');
    return normalizePhaseCheckpoint(JSON.parse(raw));
  } catch {
    return null;
  }
}

/** Atomically merge and write one checkpoint. Returns the saved record. */
export async function writePhaseCheckpoint(root, patch = {}, baseDir = '') {
  const file = phaseCheckpointPath(root, patch.baseDir || baseDir);
  const priorRaw = await readPhaseCheckpoint(root, patch.baseDir || baseDir);
  // Different prompt = different build: prior phases/files/commands
  // never union into the new prompt's checkpoint (wrong-task done).
  const prior = patch.promptSha && priorRaw?.promptSha && patch.promptSha !== priorRaw.promptSha ? null : priorRaw;
  const merged = normalizePhaseCheckpoint({
    ...(prior || {}),
    ...patch,
    completed: [...new Set([...(prior?.completed || []), ...(patch.completed || [])])],
    phasesCompleted: [...new Set([...(prior?.phasesCompleted || []), ...(patch.phasesCompleted || [])])],
    failedPhases: (() => {
      const byId = new Map();
      for (const f of [...(prior?.failedPhases || []), ...(Array.isArray(patch.failedPhases) ? patch.failedPhases : [])]) {
        if (f && typeof f === 'object' && f.id) byId.set(String(f.id), f);
      }
      return [...byId.values()].slice(-30);
    })(),
    readSections: [...new Set([...(prior?.readSections || []), ...(patch.readSections || [])])],
    files: [...new Set([...(prior?.files || []), ...(patch.files || [])])],
    commands: [...(prior?.commands || []), ...(Array.isArray(patch.commands) ? patch.commands : [])].slice(-200),
    updatedAt: new Date().toISOString(),
  });
  await fs.mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  await fs.writeFile(tmp, JSON.stringify(merged, null, 2) + '\n', 'utf8');
  await fs.rename(tmp, file);
  return { ...merged, path: path.relative(path.resolve(root), file).replace(/\\/g, '/') };
}

const TEST_COMMAND_RE = /(?:^|[\s;&|])(?:npm\s+test|node\s+--test|node\s+test\/)/;
const SMOKE_COMMAND_RE = /\bcurl\b|\/hook\/demo|127\.0\.0\.1|localhost/;

function relPathOf(f) {
  return String(f ?? '').replace(/\\/g, '/').replace(/^\.\//, '');
}

/** Strip comments only (keep string contents) so route code checks do not
 *  trip on the prompt's "never compare to '/hook/:source'" comment. */
function stripCodeComments(text) {
  return String(text ?? '')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:])\/\/.*$/gm, '$1');
}

/** True when a deliverable is missing real content (placeholder/stub/empty). */
export function isStubFile(text, rel = '') {
  const raw = String(text ?? '');
  const name = relPathOf(rel);
  const body = raw
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:])\/\/.*$/gm, '$1')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/^\s*#.*$/gm, '')
    .trim();
  if (!body) return true;
  // A one-byte or one-line stub (`1`, `x`, `{}`) is never a real deliverable.
  if (body.length < 20) return true;
  if (/^(?:todo|fixme|placeholder|stub|not implemented|coming soon|tbd)\b/i.test(body) && body.length < 300) return true;
  if (/\b(?:todo|fixme|not implemented|coming soon)\b/i.test(body) && body.length < 160) return true;
  if (/\.json$/i.test(name)) {
    let obj;
    try { obj = JSON.parse(raw); } catch { return true; }
    if (!obj || typeof obj !== 'object' || Array.isArray(obj) || !Object.keys(obj).length) return true;
    if (/(^|\/)package\.json$/i.test(name)) {
      if (!obj.name || !obj.scripts || typeof obj.scripts !== 'object' || !Object.keys(obj.scripts).length) return true;
    }
    return false;
  }
  if (/(^|\/)test\//i.test(name) || /\.test\.(?:m?js|cjs)$/i.test(name)) {
    const cases = (body.match(/(?:^|[^\w$])(?:test|it)\s*\(/g) || []).length;
    if (cases < 2) return true;
    if (!/(?:assert|expect)\s*[.(]/.test(body)) return true;
    return false;
  }
  if (/\.html?$/i.test(name)) {
    return !/<[a-z][\s\S]*>/i.test(body) || body.length < 80;
  }
  if (/\.md$/i.test(name)) {
    return body.length < 80;
  }
  if (/\.(?:mjs|cjs|js)$/i.test(name)) {
    if (body.length < 60) return true;
    return !/(?:\bexport\b|\bimport\b|\bfunction\b|\bclass\b|=>|\bconst\b|\blet\b|createServer|addEventListener)/.test(body);
  }
  return body.length < 20;
}

/**
 * Verify that one phase is really complete on disk before the next phase may
 * start. Tests and smoke checks need a recorded exit-0 command; server/report
 * phases also need the copyable HMAC/SSRF/canary requirements present.
 * Returns { ok, reason }.
 */
const FAILURE_LINE_RE = [
  /^not ok\b/, // TAP failing test
  /^✖\s/, // spec reporter failing test
  /^error:\s/, // TAP YAML diagnostic: error: 'EXACT_FAILURE'
  /^(?:[A-Za-z]*Error)(?:\s*\[[^\]]+\])?:\s/, // spec/stderr: Error: EXACT_FAILURE
  /^failureType:/,
  /^location:/,
  /^code:\s/,
  /^(?:actual|expected|operator):/,
  /\bERR_[A-Z0-9_]+\b/,
];

function isFailureLine(line) {
  return FAILURE_LINE_RE.some((re) => re.test(line));
}

function isStackFrame(line) {
  // Spec frames start with "at "; TAP YAML stack frames do not. Keep only
  // frames outside Node internals: those name the failing user code.
  if (/node:internal|node:async_hooks/.test(line)) return false;
  return /^at\s+\S/.test(line) || /^[\w$.<>[\] ]+\((?:file:|\/|[A-Za-z]:\\)[^)]*:\d+:\d+\)$/.test(line);
}

/**
 * Compact captured output for a gate reason / retry prompt, within
 * maxChars. A plain tail slice loses the exact failure on Node 20 TAP:
 * the `error:` line sits early in the diagnostic block and the long stack
 * plus summary that follow push it past a 700-char tail, so the retry
 * prompt carried stack frames but not the failure itself. Preserve the
 * failure lines (and first user stack frame) first, then fill the rest
 * of the budget with the tail; with no failure lines, keep head + tail
 * so early pending output from a hung run survives a flood too.
 */
export function tailOutput(stdout = '', stderr = '', maxChars = 700) {
  const text = `${stderr || ''}${stderr && stdout ? '\n' : ''}${stdout || ''}`.trim();
  if (!text) return '';
  const budget = Math.max(40, Number(maxChars) || 700);
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const whole = lines.slice(-24).join(' | ');
  if (lines.length <= 24 && whole.length <= budget) return whole;
  if (lines.length === 1) {
    // One long line: keep its head (error name/message) and its tail.
    const headChars = Math.floor((budget - 1) * 0.6);
    return `${lines[0].slice(0, headChars)}…${lines[0].slice(-(budget - 1 - headChars))}`;
  }

  const used = new Set();
  const take = (indices, cap) => {
    const picked = [];
    let size = 0;
    for (const i of indices) {
      if (used.has(i) || i < 0 || i >= lines.length) continue;
      let line = lines[i];
      const sep = picked.length ? 3 : 0;
      const room = cap - size - sep;
      if (room <= 0) break;
      if (line.length > room) {
        // Only truncate when nothing picked yet; a cut line still carries
        // its start (the error name/message), a dropped one carries none.
        if (picked.length) continue;
        line = room > 1 ? `${line.slice(0, room - 1)}…` : line.slice(0, room);
      }
      picked.push(line);
      used.add(i);
      size += sep + line.length;
    }
    return picked;
  };

  // Priority order, not output order: the exact error line must win the
  // budget over location/failureType/stack detail around it.
  const rank = (line) => (/^error:\s/.test(line) || /^(?:[A-Za-z]*Error)(?:\s*\[[^\]]+\])?:\s/.test(line) ? 0
    : /^not ok\b/.test(line) || /^✖\s/.test(line) ? 1
      : /^(?:actual|expected|operator):/.test(line) ? 2 : 3);
  const failureIdx = [];
  let frames = 0;
  lines.forEach((line, i) => {
    if (isFailureLine(line)) failureIdx.push(i);
    else if (failureIdx.length && frames < 2 && isStackFrame(line)) {
      failureIdx.push(i);
      frames += 1;
    }
  });
  failureIdx.sort((a, b) => (isStackFrame(lines[a]) ? 4 : rank(lines[a])) - (isStackFrame(lines[b]) ? 4 : rank(lines[b])) || a - b);

  const head = failureIdx.length ? [] : take([0, 1], Math.floor(budget * 0.35));
  const failure = take(failureIdx, Math.floor(budget * 0.65));
  const headText = head.join(' | ');
  const failureText = failure.join(' | ');
  const lead = [headText, failureText].filter(Boolean).join(' | ');
  const tailCap = budget - lead.length - (lead ? 5 : 0); // room for " | …"
  const tailIdx = [];
  for (let i = lines.length - 1; i >= 0 && tailIdx.length < 24; i -= 1) {
    if (!used.has(i)) tailIdx.unshift(i);
  }
  // Fill from the end so the summary lines survive; drop oldest tail
  // lines (not the failure lines) until the tail fits its share.
  let tail = tailIdx.map((i) => lines[i]);
  while (tail.length > 1 && tail.join(' | ').length > tailCap) tail = tail.slice(1);
  let tailText = tail.join(' | ');
  if (tailText.length > tailCap) tailText = tailCap > 1 ? `…${tailText.slice(-(tailCap - 1))}` : '';
  const out = lead && tailText ? `${lead} | … | ${tailText}` : lead || tailText;
  return out.length > budget ? out.slice(0, budget) : out;
}

/** Run one child with a hard timeout; kill its process group on timeout. */
export function runWithHardTimeout(cmd, args, { cwd, env, timeoutMs = 25_000 } = {}) {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(cmd, args, {
        cwd, env, stdio: ['ignore', 'pipe', 'pipe'],
        detached: process.platform !== 'win32',
      });
    } catch (err) {
      resolve({ status: null, signal: null, timedOut: false, stdout: '', stderr: '', error: err });
      return;
    }
    trackChildProcess(child, 'gate');
    let stdout = '';
    let stderr = '';
    let settled = false;
    let timedOut = false;
    let killTimer = null;
    let forceTimer = null;
    let pendingOutput = '';
    const sig = (name) => {
      try {
        if (process.platform !== 'win32' && child.pid) process.kill(-child.pid, name);
        else child.kill(name);
      } catch { /* child already gone */ }
    };
    const finish = (status, signal, error = null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeoutTimer);
      if (killTimer) clearTimeout(killTimer);
      if (forceTimer) clearTimeout(forceTimer);
      // Reap any process-group members left after the direct child exits or is
      // killed (workers, test servers), so nothing survives the gate.
      sweepProcessGroup(child.pid, { graceMs: 200 });
      resolve({ status, signal, timedOut, stdout, stderr, error, pendingOutput: pendingOutput || tailOutput(stdout, stderr, 700) });
    };
    child.stdout?.on('data', (chunk) => { stdout = (stdout + chunk.toString()).slice(-120_000); });
    child.stderr?.on('data', (chunk) => { stderr = (stderr + chunk.toString()).slice(-120_000); });
    child.on('error', (err) => finish(null, null, err));
    child.on('close', (code, signal) => finish(code, signal));
    const timeoutTimer = setTimeout(() => {
      timedOut = true;
      // Capture pending output before terminating the group so the retry
      // prompt carries the exact failure text from the hung run.
      pendingOutput = tailOutput(stdout, stderr, 700);
      sig('SIGTERM');
      killTimer = setTimeout(() => sig('SIGKILL'), 1_000);
      // Even if a grandchild keeps stdio open, never wait past this bound.
      forceTimer = setTimeout(() => finish(null, 'SIGKILL'), 2_500);
    }, Math.max(50, Number(timeoutMs) || 25_000));
  });
}

export async function verifyPhase(root, phase = {}, { commands = [], canaries = [], lastReply = '', testTimeoutMs = 25_000, userPrompt = '' } = {}) {
  const rootAbs = path.resolve(root);
  const deliverables = (phase.deliverables || []).map(relPathOf).filter(Boolean);
  // The early canary step asks only for the four exact CANARY_REQ lines in
  // one small file before any big file starts. Failure states what the route
  // actually gave (its reply or the file body) so the blocker is visible.
  if (phase.kind === 'canaries') {
    const rel = deliverables[0] || '';
    let text = '';
    try {
      text = await fs.readFile(path.join(rootAbs, rel), 'utf8');
    } catch {
      const gave = lastReply ? String(lastReply).replace(/\s+/g, ' ').trim().slice(0, 300) : 'no reply text captured';
      return { ok: false, reason: `${rel} is missing; the route reply gave: ${gave}` };
    }
    const wanted = (canaries || []).filter(Boolean);
    const missing = wanted.filter((line) => !text.includes(line));
    if (missing.length) {
      const gave = text.replace(/\s+/g, ' ').trim().slice(0, 240) || 'empty file';
      const reply = lastReply ? ` | reply: ${String(lastReply).replace(/\s+/g, ' ').trim().slice(0, 200)}` : '';
      return { ok: false, reason: `${rel} is missing exact canary line(s) ${missing.map((l) => l.slice(0, 12)).join(', ')}; file gave: ${gave}${reply}` };
    }
    return { ok: true, reason: '' };
  }
  // A real-transaction phase never passes from the simulation: it needs a
  // recorded passing real-transaction command with a transaction hash.
  if (phase.kind === 'real-tx' || /\breal\s+transaction\b/i.test(String(phase.title || ''))) {
    const hit = (commands || []).find((c) => c && c.exitCode === 0 &&
      (c.txHash || extractTxHash(c.command || '')) &&
      (c.kind === 'real-tx' || isRealTxCommand(c.command || '')));
    return hit
      ? { ok: true, reason: '' }
      : { ok: false, reason: 'no recorded real transaction test command with a transaction hash; run the real transaction test after the simulation and report its tx hash or the real error' };
  }
  if (phase.kind === 'smoke') {
    const ok = (commands || []).some((c) => c && c.exitCode === 0 && SMOKE_COMMAND_RE.test(String(c.command || '')));
    return ok
      ? { ok: true, reason: '' }
      : { ok: false, reason: 'no recorded real curl/HTTP smoke command exited 0; start the server, POST /hook/demo with curl, GET /events and stop it' };
  }
  let combined = '';
  for (const rel of deliverables) {
    let text = '';
    try {
      const st = await fs.stat(path.join(rootAbs, rel));
      if (!st.isFile()) return { ok: false, reason: `${rel} is not a file` };
      text = await fs.readFile(path.join(rootAbs, rel), 'utf8');
    } catch {
      return { ok: false, reason: `${rel} is missing; write it now with real content` };
    }
    if (!text.trim()) return { ok: false, reason: `${rel} is empty; write real content` };
    if (/\.json$/i.test(rel)) {
      try { JSON.parse(text); } catch (err) {
        return { ok: false, reason: `${rel} is not valid JSON (${err.message})` };
      }
    }
    if (isStubFile(text, rel) && !exactRequestedContent(rel, text, userPrompt || phase.userPrompt || '')) return { ok: false, reason: `${rel} has no real content yet; write the real file content` };
    combined += `\n${text}`;
    if (/\.(?:mjs|cjs|js)$/i.test(rel) && !/\.test\.|(?:^|\/)test\//i.test(rel)) {
      const chk = spawnSync(process.execPath, ['--check', path.join(rootAbs, rel)], { encoding: 'utf8', timeout: 15_000 });
      if (chk.status !== 0) {
        return { ok: false, reason: `${rel} failed node --check: ${String(chk.stderr || chk.stdout || '').trim().slice(-160)}` };
      }
      if (/\.mjs$/i.test(rel) && !/createRequire/.test(text) && /\brequire\s*\(/.test(text)) {
        return { ok: false, reason: `${rel} uses require() in an ES module; use import instead (for example import http from 'node:http')` };
      }
      if (/\.mjs$/i.test(rel) && /\bmodule\.exports\b/.test(text)) {
        return { ok: false, reason: `${rel} uses module.exports in an ES module; use export instead` };
      }
    }
    if (/\.(?:mjs|cjs|js)$/i.test(rel)) {
      const importIssues = await checkNamedBuiltinImports(text, rel);
      if (importIssues.length) return { ok: false, reason: importIssues.join('; ') };
    }
  }
  if (phase.title === 'Tests' || deliverables.some((f) => /test\.(?:m?js|cjs)$/i.test(f) || /(?:^|\/)test\//i.test(f))) {
    const tested = (commands || []).some((c) => c && c.exitCode === 0 && (TEST_COMMAND_RE.test(String(c.command || '')) || /run_tests/i.test(String(c.command || ''))));
    // Do not trust a recorded exit code alone: `node --test ...; echo EXIT=$?`
    // returns 0 even when the tests failed. Run the test file here even when
    // no passing command was recorded yet so a hang or exact test error goes
    // back in the retry prompt instead of a generic placeholder reason.
    const testRel = deliverables.find((f) => /test\.(?:m?js|cjs)$/i.test(f)) || '';
    if (!tested && !testRel) return { ok: false, reason: 'no passing test command recorded; run npm test or node --test test/hookwatch.test.mjs until exit 0' };
    if (testRel) {
      const baseDir = path.dirname(path.dirname(testRel));
      const testArg = path.join(path.basename(path.dirname(testRel)), path.basename(testRel));
      const testEnv = { ...process.env, HOOKWATCH_ALLOW_PRIVATE: '' };
      delete testEnv.NODE_TEST_CONTEXT; // nested `node --test` otherwise skips files and exits 0
      const timeoutMs = Number.isFinite(Number(testTimeoutMs)) && Number(testTimeoutMs) > 0
        ? Number(testTimeoutMs) : 25_000;
      const run = await runWithHardTimeout(process.execPath, ['--test', testArg], {
        cwd: path.join(rootAbs, baseDir || '.'), env: testEnv, timeoutMs,
      });
      const tail = tailOutput(run.stdout, run.stderr, 700) || String(run.error?.message || '').trim();
      const pending = run.pendingOutput || tail;
      if (run.timedOut) {
        return { ok: false, reason: `${testRel} hung: node --test did not exit within ${timeoutMs}ms; I stopped the test process after the timeout; last output: ${pending || 'no output'}; the test file must exit on its own: close every server/socket in after(), clear timers/intervals, and never leave a listening server or open handle` };
      }
      if (run.status !== 0 || run.error) {
        const cryptoHint = /does not provide an export named 'crypto'/.test(tail)
          ? ' — fix server.mjs: change import { crypto } from node:crypto to default import crypto from node:crypto'
          : '';
        return { ok: false, reason: `${testRel} did not pass when the gate ran node --test (exit ${run.status ?? run.signal ?? 'error'}): ${tail || 'no output'}${cryptoHint}` };
      }
      if (tail && /ERR_HTTP_HEADERS_SENT/.test(tail)) {
        return { ok: false, reason: `${testRel} left a request hanging after ERR_HTTP_HEADERS_SENT; set response headers before writeHead and always end the response: ${tail}` };
      }
      if (phase.canaryMarkers === true && (canaries || []).length) {
        const markerIds = (canaries || []).map((line) => /^(CANARY_REQ_\d+):/.exec(String(line))?.[1]).filter(Boolean);
        const missingMarkers = markerIds.filter((id) => !combined.includes(id));
        if (markerIds.length && missingMarkers.length) {
          return { ok: false, reason: `${testRel} must carry literal canary markers and assert them: ${missingMarkers.join(', ')}` };
        }
      }
    }
    if (!tested) return { ok: false, reason: 'no passing test command recorded; run npm test or node --test test/hookwatch.test.mjs until exit 0' };
  }
  const reqs = Array.isArray(phase.requires) ? phase.requires : [];
  if (phase.kind === 'report') {
    // Require the same exact canary lines that CANARIES.md already carries.
    // Fall back to the staged prompt's canary list when that file is absent,
    // and name every missing line in full so the retry prompt is exact.
    let expectedCanaries = (canaries || []).filter(Boolean);
    const reportRel = deliverables.find((f) => /RESEARCH\.md$/i.test(f)) || deliverables[0] || '';
    if (reportRel) {
      const canaryRel = path.posix.join(path.posix.dirname(reportRel), 'CANARIES.md');
      try {
        const ct = await fs.readFile(path.join(rootAbs, canaryRel), 'utf8');
        const lines = [...ct.matchAll(/^CANARY_REQ_\d+:.*$/gm)].map((m) => m[0].trim()).filter(Boolean);
        if (lines.length) expectedCanaries = [...new Set(lines)];
      } catch { /* fall back to prompt canaries */ }
    }
    const missing = expectedCanaries.filter((line) => !combined.includes(line));
    if (missing.length) {
      return { ok: false, reason: `RESEARCH.md must quote the same ${expectedCanaries.length} exact canary line(s) verbatim as CANARIES.md; missing: ${missing.map((l) => l.trim()).join(' | ')}` };
    }
    if (reqs.includes('hmac') && !/HMAC/i.test(combined)) return { ok: false, reason: 'RESEARCH.md must explain the HMAC-SHA256 + timingSafeEqual requirement' };
    if (reqs.includes('ssrf') && !/SSRF/i.test(combined)) return { ok: false, reason: 'RESEARCH.md must explain the SSRF defence requirement' };
  }
  if (phase.title === 'Server' || /(?:^|\/)server\.mjs$/i.test(deliverables[0] || '')) {
    const missing = [];
    const code = stripCodeComments(combined);
    const escSlash = String.fromCharCode(92) + '/';
    const hasDynamic = code.includes(`${escSlash}hook${escSlash}`) ||
      /\.startsWith\s*\(\s*['"`]\/hook\//.test(code) ||
      /\.match\s*\(\s*['"`]?\/hook\//.test(code) ||
      (code.includes(".split('/')") && code.includes("'hook'"));
    if (/['"`]\/hook\/:source['"`]/.test(code)) {
      missing.push('dynamic /hook/:source route (literal /hook/:source is wrong)');
    } else if (!hasDynamic) {
      missing.push('dynamic /hook/:source route');
    }
    if (reqs.includes('hmac')) {
      if (!/createHmac/i.test(combined)) missing.push('createHmac');
      if (!/timingSafeEqual/i.test(combined)) missing.push('timingSafeEqual');
    }
    if (reqs.includes('ssrf')) {
      if (!/ssrf_blocked/i.test(combined)) missing.push('ssrf_blocked');
      if (!/HOOKWATCH_ALLOW_PRIVATE/i.test(combined)) missing.push('HOOKWATCH_ALLOW_PRIVATE');
    }
    if (reqs.includes('canaries')) {
      if (!/replay_log\.jsonl/i.test(combined)) missing.push('replay_log.jsonl');
      if (!/signature/i.test(combined)) missing.push('signature result/filter');
    }
    if (missing.length) return { ok: false, reason: `server.mjs is missing required implementation(s): ${missing.join(', ')}` };
    if (startsListeningOnImport(combined)) {
      return { ok: false, reason: 'server.mjs calls server.listen(...) at import; export the server object instead and let bin/hookwatch.js serve start it on --port' };
    }
  }
  if (phase.title === 'CLI' || /(?:^|\/)bin\/hookwatch\.js$/i.test(deliverables[0] || '')) {
    if (!/\bserve\b/.test(combined) || !(/\.listen\s*\(/.test(combined) || /\bstartServer\s*\(/.test(combined)) || !/server\.mjs/.test(combined)) {
      return { ok: false, reason: 'bin/hookwatch.js must import ../server.mjs and start it with server.listen(port, host) for the serve command' };
    }
    if (!/\breplay\b/.test(combined) || !/--help\b/.test(combined)) {
      return { ok: false, reason: 'bin/hookwatch.js must implement the replay command and --help text naming serve/list/show/replay/export' };
    }
    if (/\(\s*stub\s*\)|\bstubbed\b|\bnot implemented\b/i.test(combined)) {
      return { ok: false, reason: 'bin/hookwatch.js still has stub commands; implement list/show/replay/export with real store and replay behavior' };
    }
    const serverRel = path.join(path.dirname(deliverables[0]), '..', 'server.mjs');
    try {
      const serverText = await fs.readFile(path.join(rootAbs, serverRel), 'utf8');
      if (startsListeningOnImport(serverText)) {
        return { ok: false, reason: 'server.mjs calls server.listen(...) at import; CLI serve cannot bind its own --port. Export the server and start it only from bin/hookwatch.js serve' };
      }
    } catch { /* server file is checked by its own phase */ }
  }
  return { ok: true, reason: '' };
}

/** Phase-ordered next step suggestion derived from what is complete. */
export function nextPhaseFor({ deliverables = [], completed = [], readSections = [], canaries = [], phases = [], completedPhases = [] } = {}) {
  if (Array.isArray(phases) && phases.length) {
    const donePhase = new Set((completedPhases || []).map((p) => String(p)));
    const upcoming = phases.find((p) => !donePhase.has(p.id));
    if (upcoming) {
      const target = upcoming.deliverables?.[0] || upcoming.verify || upcoming.do || upcoming.title;
      return `${upcoming.id} ${upcoming.title} — ${target}`;
    }
    return 'Run final deterministic checks and report';
  }
  const done = new Set(completed.map((s) => String(s).toLowerCase()));
  // Get files on disk early: manifest, test, server, then docs, RESEARCH last.
  const rank = (f) => {
    const s = String(f).toLowerCase();
    if (/(^|\/)package\.json$/.test(s)) return 1;
    if (/(^|\/)test\//.test(s) || /\.test\./.test(s)) return 2;
    if (/(^|\/)server\.mjs$/.test(s)) return 3;
    if (/(^|\/)bin\//.test(s)) return 4;
    if (/(^|\/)index\.html$/.test(s)) return 5;
    if (/readme\.md$/.test(s)) return 6;
    if (/research\.md$/.test(s)) return 7;
    return 4.5;
  };
  const ordered = [...deliverables].sort((a, b) => rank(a) - rank(b));
  const missingFile = ordered.find((f) => !done.has(String(f).toLowerCase()));
  if (missingFile) return `Write ${missingFile}`;
  if (canaries.length && !completed.some((c) => /canar/i.test(String(c)))) return 'Quote exact canary lines in RESEARCH.md and verify implementations';
  if (!completed.some((c) => /test/i.test(String(c)))) return 'Run the automated test suite and fix failures';
  if (!completed.some((c) => /smoke/i.test(String(c)))) return 'Run a real curl/HTTP smoke test';
  if (!readSections.length) return 'Read the needed spec sections';
  return 'Run final deterministic checks and report';
}
