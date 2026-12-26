/**
 * Per-module swarm for big builds.
 *
 * Each independent module file is a tiny task: one route generates exactly
 * one file, the orchestrator validates and writes it, persists the durable
 * build state, and puts another module on that route. Every route has at
 * most one active job (its own provider limit); a busy worker finishes
 * instead of being replaced. Failed/invalid output is retried on a
 * different route.
 */
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { EvidenceLedger, scanDeliverableContents } from './grounding.mjs';
import { isGuestModel, normalizeIdentityPart } from './models.mjs';

const CODE_RE = /\.(?:mjs|cjs|js)$/i;
const DOC_RE = /\.md$/i;
const PLACEHOLDER_RE = /\b(?:TODO|FIXME|TBD|WIP|placeholder|coming soon|not implemented)\b/i;

/**
 * The module swarm writes hardcoded settlement-ledger modules and docs, so it
 * may only run when the task really asks for that settlement ledger toolkit.
 * HookWatch and other web/app builds must use their own prompt contract; the
 * swarm used to overwrite server.mjs/test/README/RESEARCH with settlement
 * placeholder code on every HookWatch run.
 */
export function moduleSwarmApplies(prompt) {
  const text = String(prompt ?? '');
  if (!text.trim()) return false;
  if (/\bhookwatch\b|POST\s+\/hook\/|webhook\s+capture/i.test(text)) return false;
  return /\bsettlement\s+ledger\b/i.test(text) && /\b(?:toolkit|modules?|polic(?:y|ies))\b/i.test(text);
}

export function routeKey(route) {
  return `${route?.provider || ''}/${route?.auth || ''}/${route?.id || ''}`;
}

export function uniqueModuleRoutes(routes = []) {
  const out = [];
  const seen = new Set();
  for (const r of routes) {
    if (!r || typeof r !== 'object') continue;
    if (isGuestModel(r)) continue; // audit 476 padded/case alias too
    if (r.auth && !['horde', 'none', 'bearer', 'venice-guest'].includes(normalizeIdentityPart(r.auth)) && normalizeIdentityPart(r.provider) !== 'freeai' && normalizeIdentityPart(r.provider) !== 'horde') continue;
    const key = routeKey(r);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(r);
  }
  // One route per provider family; freeai is fast, Horde workers get at most 2.
  const freeai = out.filter((r) => r.provider === 'freeai');
  const horde = out.filter((r) => r.provider === 'horde');
  const other = out.filter((r) => r.provider !== 'freeai' && r.provider !== 'horde');
  return [...freeai.slice(0, 1), ...horde.slice(0, 2), ...other.slice(0, 1)];
}

export function cleanModuleText(raw, rel = '') {
  let text = String(raw ?? '').replace(/\r\n/g, '\n').trim();
  if (!text) return '';
  const fence = /```(?:[A-Za-z0-9_+-]+)?\s*\n([\s\S]*?)```/.exec(text);
  if (fence) {
    const blocks = [...text.matchAll(/```(?:[A-Za-z0-9_+-]+)?\s*\n([\s\S]*?)```/g)].map((m) => m[1].trim());
    text = blocks.sort((a, b) => b.length - a.length)[0] || fence[1].trim();
  }
  if (CODE_RE.test(rel)) {
    const lines = text.split('\n');
    const start = lines.findIndex((l) => /^\s*(?:import|export|const|let|function|\/\/)/.test(l));
    if (start > 0) text = lines.slice(start).join('\n');
    text = text.replace(/\n```[\s\S]*$/, '').trim();
  }
  return text.trim();
}

function numberedModule(rel) {
  const base = path.basename(rel, path.extname(rel));
  const m = /(\d+)/.exec(base);
  return m ? m[1].padStart(2, '0') : base.replace(/[^A-Za-z0-9]/g, '');
}

export function codeModulePrompt(rel) {
  const nn = numberedModule(rel);
  return [
    `Write ONE real ESM module file: ${rel}`,
    'Return ONLY the raw JavaScript file content. No markdown fences, no prose.',
    'It is one independent module of a settlement ledger toolkit. Export:',
    `1) a distinct descriptor object, for example: export const ledger${nn} = { id: ${Number(nn) || 0}, name: 'Settlement Rule ${nn}', rule: '...' };`,
    `2) a distinct working settlement calculation function, for example: export function settle${nn}(amount, rate = 2) { ... } returning a number.`,
    'Include real validation/logic, use standard JavaScript only (no imports of missing files), about 18-24 nonblank lines, and no TODO/placeholder/stub text.',
    `The file must be complete and self-contained so "import('./${rel}')" succeeds.`,
  ].join('\n');
}

export function docModulePrompt(rel) {
  const nn = numberedModule(rel);
  const title = path.basename(rel, '.md');
  return [
    `Write ONE real Markdown documentation file: ${rel}`,
    'Return ONLY the raw Markdown file content. No code fences, no prose before or after.',
    `It is settlement policy note ${title} (module ${nn}) for the settlement ledger toolkit.`,
    'Include:',
    `- a "#" heading with a unique title for ${title};`,
    '- a policy rule paragraph (2+ real sentences) explaining how settlement amounts are calculated;',
    '- a numbered procedure with at least 3 steps;',
    '- one line starting "Illustrative example:" computing a fee on an amount, all example numbers on that one line;',
    '- at least 350 characters total, no TODO/placeholder/TBD text, and content specific to this module number.',
  ].join('\n');
}

export function buildBuildTestContent(codePaths) {
  const list = JSON.stringify(codePaths);
  return `import { test } from 'node:test';
import assert from 'node:assert/strict';

const modules = ${list};

function probe(fn) {
  const argSets = fn.length === 0 ? [[]] : [[[]], [100, 2], [{ amount: 100, rate: 2 }], [100]];
  for (const args of argSets) {
    try {
      const out = fn(...args);
      if (out !== undefined) return out;
    } catch { /* try the next realistic argument shape */ }
  }
  return undefined;
}

test('every settlement module exports a descriptor object and calculation function', async () => {
  const descriptors = new Set();
  for (const rel of modules) {
    const mod = await import(\`./\${rel}\`);
    const values = Object.values(mod);
    const functions = values.filter((v) => typeof v === 'function');
    const objects = values.filter((v) => v && typeof v === 'object' && !Array.isArray(v));
    assert.ok(functions.length >= 1, \`\${rel} must export a settlement calculation function\`);
    assert.ok(objects.length >= 1, \`\${rel} must export a ledger descriptor object\`);
    descriptors.add(JSON.stringify(objects[0]));
  }
  assert.equal(descriptors.size, modules.length, 'each module must export a distinct ledger descriptor');
});

test('every exported calculation function runs and returns a real result', async () => {
  for (const rel of modules) {
    const mod = await import(\`./\${rel}\`);
    const functions = Object.values(mod).filter((v) => typeof v === 'function');
    for (const fn of functions) {
      const out = probe(fn);
      assert.notStrictEqual(out, undefined, \`\${rel}: \${fn.name || 'function'} must return a result\`);
      assert.ok(['number', 'string', 'object', 'boolean'].includes(typeof out), \`\${rel}: \${fn.name || 'function'} returned \${typeof out}\`);
    }
  }
});
`;
}

async function validateCode(root, rel, content) {
  if (!/\bexport\b/.test(content)) return { ok: false, reason: 'no export statement' };
  if (PLACEHOLDER_RE.test(content)) return { ok: false, reason: 'placeholder marker in code' };
  if (content.length < 80) return { ok: false, reason: 'code too short' };
  const abs = path.join(root, rel);
  let previous = null;
  let existed = false;
  try { previous = await fs.readFile(abs, 'utf8'); existed = true; } catch { /* new file */ }
  await fs.mkdir(path.dirname(abs), { recursive: true });
  await fs.writeFile(abs, content + '\n', 'utf8');
  try {
    const url = `${pathToFileURL(abs).href}?probe=${Date.now()}-${Math.random().toString(36).slice(2)}`;
    const mod = await import(url);
    const values = Object.values(mod);
    const hasFn = values.some((v) => typeof v === 'function');
    const hasObj = values.some((v) => v && typeof v === 'object' && !Array.isArray(v));
    if (!hasFn || !hasObj) {
      throw new Error(`module must export at least one object and one function (got ${values.length} exports)`);
    }
    return { ok: true };
  } catch (err) {
    try {
      if (existed) await fs.writeFile(abs, previous, 'utf8');
      else await fs.unlink(abs);
    } catch { /* restore best effort */ }
    return { ok: false, reason: String(err?.message || err).replace(/\s+/g, ' ').slice(0, 220) };
  }
}

function validateDoc(content) {
  if (!/^#\s+\S+/m.test(content)) return { ok: false, reason: 'missing Markdown heading' };
  if (PLACEHOLDER_RE.test(content)) return { ok: false, reason: 'placeholder marker in document' };
  if (content.length < 350) return { ok: false, reason: `document too short (${content.length} chars)` };
  const steps = [...content.matchAll(/^\s*\d+[.)]\s+\S/gm)].length;
  if (steps < 3) return { ok: false, reason: `numbered procedure needs 3+ steps (found ${steps})` };
  if (!/\d/.test(content) || !/\bexample\b/i.test(content)) return { ok: false, reason: 'missing worked numeric example' };
  // Grounding: invented fee/revenue/URL/paid/merged in a policy doc
  // must not land verified. Illustrative example line is exempt.
  const issues = scanDeliverableContents({ 'doc.md': content }, new EvidenceLedger(),
    { prompt: 'Write a design policy doc in doc.md' })
    .filter((i) => !/^invented-(?:function|path|env|script|package|route)$/.test(i.kind));
  if (issues.length) return { ok: false, reason: `ungrounded doc claim: ${issues[0].detail.slice(0, 180)}` };
  return { ok: true };
}

function existsAt(root, rel) {
  return fs.access(path.join(root, rel)).then(() => true, () => false);
}

async function validateExisting(root, rel) {
  const abs = path.join(root, rel);
  let content;
  try { content = await fs.readFile(abs, 'utf8'); } catch { return { exists: false, ok: false }; }
  if (!content.trim()) return { exists: true, ok: false, reason: 'empty existing file' };
  if (CODE_RE.test(rel)) {
    try {
      const mod = await import(`${pathToFileURL(abs).href}?existing=${Date.now()}`);
      const values = Object.values(mod);
      const hasFn = values.some((v) => typeof v === 'function');
      const hasObj = values.some((v) => v && typeof v === 'object' && !Array.isArray(v));
      return { exists: true, ok: hasFn && hasObj, reason: hasFn && hasObj ? '' : 'existing module needs descriptor object + function' };
    } catch (err) {
      return { exists: true, ok: false, reason: String(err?.message || err) };
    }
  }
  if (DOC_RE.test(rel)) {
    const v = validateDoc(content);
    return { exists: true, ok: v.ok, reason: v.reason || '' };
  }
  return { exists: true, ok: content.trim().length > 0, reason: '' };
}

function spawnTest(root, testRel, timeoutMs = 45_000) {
  return new Promise((resolve) => {
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    let child;
    try {
      const env = { ...process.env, TERMUX_CODE_NO_UPDATE: '1' };
      delete env.NODE_TEST_CONTEXT;
      child = spawn(process.execPath, ['--test', testRel], { cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (err) {
      resolve({ ok: false, output: String(err?.message || err) });
      return;
    }
    const timer = setTimeout(() => { timedOut = true; try { child.kill('SIGKILL'); } catch { /* ignore */ } }, timeoutMs);
    child.stdout.on('data', (d) => { if (stdout.length < 200_000) stdout += d; });
    child.stderr.on('data', (d) => { if (stderr.length < 200_000) stderr += d; });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ ok: code === 0 && !timedOut, output: `${stdout}\n${stderr}`.trim() });
    });
  });
}

/**
 * Fill unfinished modules in `plan` with small independent model jobs.
 * `complete(route, messages, { signal })` returns { text } for one route job.
 * `onLanded(rel, content, { route })` runs after each validated file lands.
 */
export async function runModuleSwarm({
  root, plan = [], routes = [], complete, originalPrompt = '',
  onLanded = null, log = () => {}, signal = null,
  maxAttempts = 3, runTest = true,
}) {
  const order = [...new Set((plan || []).map(String).filter(Boolean))];
  if (originalPrompt && !moduleSwarmApplies(originalPrompt)) {
    log('[module-swarm] skipped: task is not a settlement-ledger module build.');
    return { ran: false, landed: [], skipped: [], failed: [], testOk: null, testOutput: '', reason: 'task is not a settlement-ledger module build' };
  }
  const codePaths = order.filter((p) => CODE_RE.test(p) && !/build\.test\./i.test(p) && /(?:^|\/)(?:src|lib)\//.test(p));
  const tests = order.filter((p) => /(?:^|\/)build\.test\.(?:mjs|js)$/i.test(p));
  const testRel = tests[0] || 'build.test.mjs';
  const activeRoutes = uniqueModuleRoutes(routes);
  if (!root || !order.length || !activeRoutes.length || typeof complete !== 'function') {
    return { ran: false, landed: [], skipped: [], failed: [], testOk: null };
  }

  const skipped = [];
  const failed = [];
  const landed = [];
  const tasks = [];
  for (const rel of order) {
    if (tests.includes(rel)) continue; // generated deterministically below
    const kind = CODE_RE.test(rel) ? 'code' : DOC_RE.test(rel) ? 'doc' : null;
    if (!kind) continue;
    const existing = await validateExisting(root, rel);
    if (existing.ok) { skipped.push(rel); continue; }
    tasks.push({
      rel, kind, status: 'pending', inFlight: false, attempts: 0, tried: new Set(),
      originalHadContent: existing.exists, problem: existing.reason || '',
    });
  }

  log(`[module-swarm] ${activeRoutes.length} route(s) [${activeRoutes.map(routeKey).join(', ')}], ${tasks.length} module(s) to fill, ${skipped.length} already valid, plan ${order.length}.`);
  let landedNew = 0;

  const nextTask = (route) => {
    const key = routeKey(route);
    // A route never retries a module it already failed; another route picks
    // it up. Returning nothing here is what lets a busy/slow route finish
    // its current module instead of spinning on the same task.
    return tasks.find((t) => t.status === 'pending' && !t.inFlight && !t.tried.has(key));
  };

  const jobFor = (task) => {
    const header = task.kind === 'code' ? codeModulePrompt(task.rel) : docModulePrompt(task.rel);
    const extra = task.originalHadContent
      ? `\nThe file already exists but is invalid (${task.problem || 'incomplete'}). Rewrite it completely to satisfy this contract while keeping it a valid standalone file.`
      : '';
    return [
      { role: 'system', content: 'You are a precise file generator. Reply with only the requested file content, no markdown fences and no commentary.' },
      { role: 'user', content: header + extra },
    ];
  };

  const worker = async (route) => {
    while (!signal?.aborted) {
      const task = nextTask(route);
      if (!task) {
        // Another worker may be finishing a module this route can retry if it
        // fails. Stay alive until no pending or in-flight work remains that
        // some route has not tried, so a late failure is not orphaned.
        const waitForPeer = tasks.some((t) => t.status === 'pending' &&
          (t.inFlight || activeRoutes.some((r) => !t.tried.has(routeKey(r)))));
        if (waitForPeer) { await new Promise((r) => setTimeout(r, 20)); continue; }
        return;
      }
      task.inFlight = true;
      task.attempts += 1;
      task.tried.add(routeKey(route));
      const started = Date.now();
      let replyText = '';
      let routeError = '';
      try {
        const reply = await complete(route, jobFor(task), { signal });
        replyText = typeof reply === 'string' ? reply : String(reply?.text ?? '');
      } catch (err) {
        routeError = String(err?.message || err).replace(/\s+/g, ' ').slice(0, 180);
      }
      task.inFlight = false;
      const cleaned = cleanModuleText(replyText, task.rel);
      if (cleaned && !routeError) {
        const valid = task.kind === 'code'
          ? await validateCode(root, task.rel, cleaned)
          : validateDoc(cleaned);
        if (valid.ok) {
          if (task.kind === 'doc') {
            await fs.mkdir(path.dirname(path.join(root, task.rel)), { recursive: true });
            await fs.writeFile(path.join(root, task.rel), cleaned + '\n', 'utf8');
          }
          task.status = 'done';
          landed.push(task.rel);
          landedNew += 1;
          const lines = cleaned.split('\n').length;
          log(`[module-swarm] ${task.rel} landed via ${route.provider}/${route.id} (${lines} lines, ${Math.round((Date.now() - started) / 1000)}s) [${skipped.length + landedNew}/${order.length}]`);
          try { await onLanded?.(task.rel, cleaned, { route }); } catch { /* state persist best effort */ }
          continue;
        }
        task.problem = valid.reason;
        routeError = `invalid: ${valid.reason}`;
      }
      if (!routeError) routeError = 'empty reply';
      if (task.attempts >= maxAttempts) {
        task.status = 'failed';
        failed.push({ rel: task.rel, reason: routeError });
        log(`[module-swarm] ${task.rel} FAILED after ${task.attempts} attempt(s): ${routeError}`);
      } else {
        task.status = 'pending';
        log(`[module-swarm] ${task.rel} retry via another route (${route.provider}/${route.id}: ${routeError})`);
        // A 429/rate-limited route rests instead of consuming every queued
        // module with instant failures; the other routes keep landing work.
        if (/\b429\b|rate.?limit|retry-after/i.test(routeError)) {
          log(`[module-swarm] ${route.provider}/${route.id} rate-limited; resting this route.`);
          return;
        }
      }
    }
  };

  await Promise.all(activeRoutes.map((route) => worker(route)));

  // Any module that never completed (for example every route was tried and
  // failed) must be reported, not silently left pending for the next loop.
  for (const task of tasks) {
    if (task.status === 'done' || failed.some((f) => f.rel === task.rel)) continue;
    failed.push({ rel: task.rel, reason: task.problem || 'no route completed this module' });
  }

  // Deterministic build test imports every planned src module (including ones
  // already valid from a prior slice), covering each module's actual exports.
  let testOk = null;
  let testOutput = '';
  if (tests.length && runTest && !signal?.aborted) {
    const testBody = buildBuildTestContent(codePaths.length ? codePaths : order.filter((p) => CODE_RE.test(p)));
    await fs.mkdir(path.dirname(path.join(root, testRel)), { recursive: true });
    await fs.writeFile(path.join(root, testRel), testBody, 'utf8');
    const res = await spawnTest(root, testRel);
    testOk = res.ok;
    testOutput = res.output;
    if (res.ok) {
      landed.push(testRel);
      landedNew += 1;
      log(`[module-swarm] ${testRel} landed (local generated test passed via node --test) [${skipped.length + landedNew}/${order.length}]`);
      try { await onLanded?.(testRel, testBody, { route: null }); } catch { /* best effort */ }
    } else {
      failed.push({ rel: testRel, reason: 'node --test failed' });
      log(`[module-swarm] ${testRel} FAILED node --test: ${String(res.output || '').replace(/\s+/g, ' ').slice(0, 300)}`);
    }
  }

  // Land any remaining planned code/doc that is on disk and valid but was not
  // part of the task list (keeps state accounting aligned).
  for (const rel of order) {
    if (skipped.includes(rel) || landed.includes(rel) || failed.some((f) => f.rel === rel)) continue;
    if (tests.includes(rel)) continue;
    const v = await validateExisting(root, rel);
    if (v.ok) {
      skipped.push(rel);
      try { await onLanded?.(rel, '', { route: null, alreadyOnDisk: true }); } catch { /* best effort */ }
    }
  }

  return {
    ran: true, landed, skipped, failed, testOk, testOutput,
    remaining: tasks.filter((t) => t.status !== 'done').map((t) => t.rel),
    routes: activeRoutes.map(routeKey),
  };
}
