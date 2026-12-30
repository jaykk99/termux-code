/**
 * Deterministic build finish: verify a generated feature-suite app locally
 * (tests + CLI smoke + HTTP smoke) and conclude verified without another model
 * reply. The line/module target comes from the request; a short build fails
 * verification rather than being accepted.
 */
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { detectBigBuild } from './big-build.mjs';
import { nodeTestSourceHasCases, readNodeTestSource } from './verify.mjs';

export function parseBuildTargets(prompt = '', explicitTargetLines = null) {
  const big = detectBigBuild(prompt);
  const explicit = Number(explicitTargetLines);
  const targetLines = Number.isFinite(explicit) && explicit > 0
    ? explicit
    : Number(big.targetLines) || 0;
  const moduleMatches = [...String(prompt ?? '').matchAll(/(\d+)\s*(?:or\s+more\s+)?(?:modules?|files?)\b/gi)]
    .map((m) => Number(m[1])).filter((n) => Number.isFinite(n) && n > 0);
  const minModules = moduleMatches.length ? Math.max(...moduleMatches) : 0;
  return { targetLines, minModules, bigBuildNeeded: big.needed };
}

export function generatedSuitePresent(root) {
  if (!root) return false;
  try {
    const specFile = path.join(root, 'app-spec.json');
    if (!existsSync(specFile)) return false;
    const spec = JSON.parse(requireText(specFile));
    if (spec?.features?.suite !== true) return false;
    const checks = [
      'src/api.mjs', 'src/api-handlers.mjs', 'src/cli-features.mjs',
      'src/money.mjs', 'src/services.mjs', 'src/field-schemas.json',
      'src/app.mjs', 'package.json',
    ];
    return checks.every((rel) => existsSync(path.join(root, rel)));
  } catch {
    return false;
  }
}

function requireText(file) {
  // Small sync read helper used only for the suite signature check.
  return readFileSync(file, 'utf8');
}

function wcLines(text) {
  const s = String(text ?? '');
  if (!s) return 0;
  return s.split('\n').length - (s.endsWith('\n') ? 1 : 0);
}

async function walkFiles(dir, exts, base = dir) {
  const out = [];
  let entries;
  try { entries = await fs.readdir(dir, { withFileTypes: true }); }
  catch { return out; }
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === 'node_modules' || entry.name === '.git') continue;
      out.push(...await walkFiles(full, exts, base));
    } else if (entry.isFile() && exts.some((ext) => entry.name.endsWith(ext))) {
      out.push(path.relative(base, full).replace(/\\/g, '/'));
    }
  }
  return out.sort();
}

/** Real line counts (same as wc -l) plus a content fingerprint. */
export async function collectBuildStats(root) {
  const srcFiles = await walkFiles(path.join(root, 'src'), ['.mjs', '.js'], root);
  const testFiles = await walkFiles(path.join(root, 'test'), ['.mjs', '.js'], root);
  const extra = ['README.md', 'package.json', 'app-spec.json']
    .filter((rel) => existsSync(path.join(root, rel)));
  const allPaths = [...new Set([...extra, ...srcFiles, ...testFiles])];
  const hash = createHash('sha1');
  const files = [];
  const modules = [];
  const tests = [];
  for (const rel of allPaths) {
    let text = '';
    try { text = await fs.readFile(path.join(root, rel), 'utf8'); } catch { continue; }
    const lines = wcLines(text);
    const entry = { path: rel, lines };
    files.push(entry);
    hash.update(rel).update('\0').update(text).update('\0');
    if (rel.startsWith('src/')) modules.push(entry);
    if (rel.startsWith('test/')) tests.push(entry);
  }
  const sum = (list) => list.reduce((n, f) => n + f.lines, 0);
  const sourceLines = sum(modules);
  const testLines = sum(tests);
  return {
    modules,
    testFiles: tests,
    files,
    sourceLines,
    testLines,
    totalLines: sum(files),
    fingerprint: hash.digest('hex'),
  };
}

function cleanChildEnv(extra = process.env) {
  // Nested node --test inherits NODE_TEST_CONTEXT, which makes the child
  // runner skip its own summary; verification needs the real standalone run.
  const { NODE_TEST_CONTEXT, ...rest } = extra || {};
  return rest;
}

function runProcess(command, args, { cwd, timeoutMs = 60_000, env = cleanChildEnv() } = {}) {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(command, args, { cwd, env: cleanChildEnv(env), stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (err) {
      resolve({ code: null, signal: null, stdout: '', stderr: String(err?.message || err), timedOut: false });
      return;
    }
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    let settled = false;
    const finish = (code, signal) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ code, signal, stdout, stderr, timedOut });
    };
    const timer = setTimeout(() => {
      timedOut = true;
      try { child.kill('SIGKILL'); } catch { /* already gone */ }
    }, Math.max(100, timeoutMs));
    timer.unref?.();
    child.stdout.on('data', (chunk) => { stdout += String(chunk); });
    child.stderr.on('data', (chunk) => { stderr += String(chunk); });
    child.on('error', (err) => {
      stderr += String(err?.message || err);
      finish(null, null);
    });
    child.on('close', (code, signal) => finish(code, signal));
  });
}

function tailText(text, max = 1200) {
  const s = String(text ?? '').trim();
  return s.length > max ? s.slice(-max) : s;
}

function assertValue(condition, message) {
  if (!condition) throw new Error(message);
}

class VerifyBudgetError extends Error {
  constructor() { super('verification stopped at the wall-clock budget'); this.code = 'TC_VERIFY_BUDGET'; }
}

function remainingMs(deadlineMs, now) {
  if (!Number.isFinite(deadlineMs)) return Infinity;
  return Math.max(0, deadlineMs - now());
}

function remainingOrThrow(deadlineMs, now) {
  const left = remainingMs(deadlineMs, now);
  if (deadlineMs !== null && left <= 1) throw new VerifyBudgetError();
  return left;
}

async function cliCommand(root, appEntry, db, args, timeoutMs = 30_000, { deadlineMs = null, now = Date.now } = {}) {
  const left = deadlineMs === null ? timeoutMs : Math.min(timeoutMs, remainingOrThrow(deadlineMs, now));
  const run = await runProcess(process.execPath, [appEntry, ...args, '--db', db, '--json'], { cwd: root, timeoutMs: Math.max(1, left) });
  if (deadlineMs !== null && remainingMs(deadlineMs, now) <= 0) throw new VerifyBudgetError();
  if (run.timedOut) throw new Error(`CLI smoke command timed out: ${args[0]}`);
  if (run.code !== 0) {
    throw new Error(`CLI smoke command failed (${args[0]}): exit ${run.code}${run.stderr ? `: ${tailText(run.stderr, 500)}` : ''}`);
  }
  try {
    return JSON.parse(run.stdout.trim());
  } catch {
    throw new Error(`CLI smoke command returned non-JSON (${args[0]}): ${tailText(run.stdout, 400)}`);
  }
}

export async function runCliSmoke(root, { appEntry = 'src/app.mjs', timeoutMs = 30_000, deadlineMs = null, now = Date.now } = {}) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'tc-build-cli-smoke-'));
  const db = path.join(dir, 'smoke.json');
  const opts = { deadlineMs, now };
  try {
    remainingOrThrow(deadlineMs, now);
    const admin = await cliCommand(root, appEntry, db, [
      'bootstrap-admin', '--email', 'admin@shop.test', '--password', 'admin-pass-123', '--name', 'Shop Admin',
    ], timeoutMs, opts);
    const stock = await cliCommand(root, appEntry, db, [
      'stock-add', '--sku', 'WID-100', '--name', 'Widget', '--category', 'Hardware',
      '--quantity', '10', '--reorder-level', '3', '--unit-cost-cents', '5000',
      '--unit-price-cents', '10000', '--tax-rate-bps', '1300',
    ], timeoutMs, opts);
    const customer = await cliCommand(root, appEntry, db, [
      'customer-add', '--name', 'Acme Corp', '--email', 'billing@acme.test',
    ], timeoutMs, opts);
    const invoiceView = await cliCommand(root, appEntry, db, [
      'invoice-create', '--customer-id', customer.id,
      '--lines', JSON.stringify([{ stockItemId: stock.id, quantity: 2, unitPriceCents: 10000, taxRateBps: 1300 }]),
      '--issue',
    ], timeoutMs, opts);
    const invoice = invoiceView?.invoice || {};
    const payment = await cliCommand(root, appEntry, db, [
      'payment-record', invoice.id, '--amount-cents', '10000', '--method', 'cash',
    ], timeoutMs, opts);
    const csv = await cliCommand(root, appEntry, db, ['csv-export', '--collection', 'stock-items'], timeoutMs, opts);
    const dashboard = await cliCommand(root, appEntry, db, ['report-dashboard'], timeoutMs, opts);
    const integrity = await cliCommand(root, appEntry, db, ['integrity-check'], timeoutMs, opts);
    const audit = await cliCommand(root, appEntry, db, ['audit-verify'], timeoutMs, opts);

    assertValue(admin?.user?.role === 'admin', `CLI smoke: bootstrap-admin role was ${JSON.stringify(admin?.user?.role)}`);
    assertValue(stock?.sku === 'WID-100' && stock?.quantity === 10 && stock?.unitPriceCents === 10000 && stock?.taxRateBps === 1300,
      'CLI smoke: stock item values did not match WID-100 qty10 price10000 taxBps1300');
    assertValue(invoice?.subtotalCents === 20000 && invoice?.taxCents === 2600 && invoice?.totalCents === 22600,
      `CLI smoke: invoice totals wrong (${invoice?.subtotalCents}/${invoice?.taxCents}/${invoice?.totalCents})`);
    const paidInvoice = payment?.invoice || {};
    assertValue(paidInvoice.balanceCents === 12600 && paidInvoice.paidCents === 10000,
      `CLI smoke: payment balance wrong (${paidInvoice.balanceCents})`);
    assertValue(String(payment?.display?.balance || '').includes('126.00'),
      `CLI smoke: payment balance display wrong (${payment?.display?.balance})`);
    const csvHeader = String(csv?.csv || '').split(/\r?\n/)[0];
    const requiredColumns = ['id', 'sku', 'name', 'quantity', 'unitPriceCents', 'taxRateBps'];
    assertValue(requiredColumns.every((col) => String(csv?.columns || []).includes(col)) &&
      requiredColumns.every((col) => csvHeader.includes(col)),
      `CLI smoke: CSV export header/columns incomplete (${csvHeader})`);
    const sales = dashboard?.sales || {};
    assertValue(sales.totalCents === 22600 && sales.taxCents === 2600 && sales.balanceCents === 12600,
      `CLI smoke: dashboard totals wrong (${sales.totalCents}/${sales.taxCents}/${sales.balanceCents})`);
    assertValue(integrity?.ok === true, 'CLI smoke: integrity check failed');
    assertValue(audit?.ok === true, 'CLI smoke: audit verify failed');

    return {
      ok: true,
      admin: { email: admin.user.email, role: admin.user.role },
      stock: { sku: stock.sku, quantity: stock.quantity, unitPriceCents: stock.unitPriceCents, taxRateBps: stock.taxRateBps },
      invoice: {
        number: invoice.number, subtotalCents: invoice.subtotalCents, taxCents: invoice.taxCents,
        totalCents: invoice.totalCents, paidCents: paidInvoice.paidCents, balanceCents: paidInvoice.balanceCents,
      },
      payment: {
        amountDisplay: payment?.display?.amount || '', balanceDisplay: payment?.display?.balance || '',
      },
      dashboard: { salesCents: sales.totalCents, taxCents: sales.taxCents, balanceCents: sales.balanceCents },
      csvHeader,
      integrityOk: integrity.ok === true,
      auditOk: audit.ok === true,
    };
  } finally {
    await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

async function fetchJson(url, { method = 'GET', token = null, body = null, timeoutMs = 10_000 } = {}) {
  const headers = {};
  if (body !== null) headers['content-type'] = 'application/json';
  if (token) headers.authorization = `Bearer ${token}`;
  let res;
  try {
    res = await fetch(url, {
      method, headers,
      body: body === null ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (err) {
    throw new Error(`HTTP smoke request failed (${method} ${url}): ${err?.message || err}`);
  }
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* keep text for error detail */ }
  return { status: res.status, body: json, text };
}

function waitForServerUrl(child, timeoutMs = 15_000) {
  return new Promise((resolve, reject) => {
    let buffer = '';
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      reject(new Error(`HTTP smoke: server did not start within ${Math.round(timeoutMs / 1000)}s`));
    }, timeoutMs);
    timer.unref?.();
    const done = (err, url) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (err) reject(err); else resolve(url);
    };
    child.stdout.on('data', (chunk) => {
      buffer += String(chunk);
      const match = /https?:\/\/127\.0\.0\.1:\d+/.exec(buffer);
      if (match) done(null, match[0]);
    });
    child.stderr.on('data', (chunk) => { buffer += String(chunk); });
    child.once('error', (err) => done(new Error(`HTTP smoke: server failed to start: ${err?.message || err}`)));
    child.once('close', (code) => done(new Error(`HTTP smoke: server exited before listening (exit ${code}): ${tailText(buffer, 500)}`)));
  });
}

export async function runHttpSmoke(root, { appEntry = 'src/app.mjs', timeoutMs = 30_000, deadlineMs = null, now = Date.now } = {}) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'tc-build-http-smoke-'));
  const db = path.join(dir, 'http-smoke.json');
  let child = null;
  try {
    remainingOrThrow(deadlineMs, now);
    child = spawn(process.execPath, [appEntry, 'serve', '--port', '0', '--db', db], {
      cwd: root, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env },
    });
    const base = await waitForServerUrl(child, Math.min(15_000, deadlineMs === null ? 15_000 : Math.max(1, remainingMs(deadlineMs, now))));
    const call = (method, route, body = null, token = null) => {
      const left = deadlineMs === null ? timeoutMs : Math.min(timeoutMs, remainingOrThrow(deadlineMs, now));
      return fetchJson(base + route, { method, body, token, timeoutMs: Math.max(1, left) });
    };

    const health = await call('GET', '/api/health');
    assertValue(health.status === 200 && health.body?.ok === true, `HTTP smoke: /api/health failed (${health.status})`);
    const boot = await call('POST', '/api/auth/bootstrap', {
      email: 'admin@shop.test', password: 'admin-pass-123', name: 'Shop Admin',
    });
    assertValue(boot.status === 201 && boot.body?.token, `HTTP smoke: bootstrap failed (${boot.status}: ${tailText(boot.text, 200)})`);
    const token = boot.body.token;
    const stock = await call('POST', '/api/stock', {
      sku: 'WID-100', name: 'Widget', category: 'Hardware', quantity: 10,
      reorderLevel: 3, unitCostCents: 5000, unitPriceCents: 10000, taxRateBps: 1300,
    }, token);
    assertValue(stock.status === 201 && stock.body?.id, `HTTP smoke: stock create failed (${stock.status})`);
    const customer = await call('POST', '/api/customers', {
      name: 'Acme Corp', email: 'billing@acme.test',
    }, token);
    assertValue(customer.status === 201 && customer.body?.id, `HTTP smoke: customer create failed (${customer.status})`);
    const created = await call('POST', '/api/invoices', {
      customerId: customer.body.id,
      issueDate: '2026-12-19', dueDate: '2027-01-18',
      lines: [{ stockItemId: stock.body.id, quantity: 2, unitPriceCents: 10000, taxRateBps: 1300 }],
    }, token);
    const invoice = created.body?.invoice || {};
    assertValue(created.status === 201 && invoice.subtotalCents === 20000 && invoice.taxCents === 2600 && invoice.totalCents === 22600,
      `HTTP smoke: invoice totals wrong (${created.status}: ${invoice.subtotalCents}/${invoice.taxCents}/${invoice.totalCents})`);
    const issued = await call('POST', `/api/invoices/${invoice.id}/issue`, {}, token);
    assertValue(issued.status === 200 && issued.body?.invoice?.status === 'issued',
      `HTTP smoke: invoice issue failed (${issued.status}: ${tailText(issued.text, 200)})`);
    const paid = await call('POST', '/api/payments', {
      invoiceId: invoice.id, amountCents: 10000, method: 'cash',
    }, token);
    const paidInvoice = paid.body?.invoice || {};
    assertValue(paid.status === 201 && paidInvoice.balanceCents === 12600 && paidInvoice.paidCents === 10000,
      `HTTP smoke: payment wrong (${paid.status}: balance ${paidInvoice.balanceCents})`);
    assertValue(String(paid.body?.display?.balance || '').includes('126.00'),
      `HTTP smoke: payment balance display wrong (${paid.body?.display?.balance})`);
    const dashboard = await call('GET', '/api/reports/dashboard', null, token);
    const sales = dashboard.body?.sales || {};
    assertValue(dashboard.status === 200 && sales.totalCents === 22600 && sales.taxCents === 2600 && sales.balanceCents === 12600,
      `HTTP smoke: dashboard wrong (${dashboard.status}: ${sales.totalCents}/${sales.taxCents}/${sales.balanceCents})`);
    const integrity = await call('GET', '/api/integrity', null, token);
    assertValue(integrity.status === 200 && integrity.body?.ok === true, `HTTP smoke: integrity failed (${integrity.status})`);
    const audit = await call('GET', '/api/audit/verify', null, token);
    assertValue(audit.status === 200 && audit.body?.ok === true, `HTTP smoke: audit verify failed (${audit.status})`);

    return {
      ok: true,
      health: { status: health.status, ok: health.body.ok },
      stock: { sku: stock.body.sku, quantity: stock.body.quantity, unitPriceCents: stock.body.unitPriceCents, taxRateBps: stock.body.taxRateBps },
      invoice: {
        number: invoice.number, subtotalCents: invoice.subtotalCents, taxCents: invoice.taxCents,
        totalCents: invoice.totalCents, paidCents: paidInvoice.paidCents, balanceCents: paidInvoice.balanceCents,
      },
      payment: {
        amountDisplay: paid.body?.display?.amount || '', balanceDisplay: paid.body?.display?.balance || '',
      },
      dashboard: { salesCents: sales.totalCents, taxCents: sales.taxCents, balanceCents: sales.balanceCents },
      integrityOk: integrity.body.ok === true,
      auditOk: audit.body.ok === true,
    };
  } finally {
    if (child && child.exitCode === null) {
      try { child.kill('SIGTERM'); } catch { /* already gone */ }
      await new Promise((resolve) => {
        const timer = setTimeout(() => {
          try { child.kill('SIGKILL'); } catch { /* already gone */ }
          resolve();
        }, 1000);
        timer.unref?.();
        child.once('close', () => { clearTimeout(timer); resolve(); });
      });
    }
    await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

function parseTestCounts(text) {
  const read = (label) => {
    const re = new RegExp(`^(?:#|ℹ)\\s*${label}\\s+(\\d+)\\s*$`, 'm');
    const m = re.exec(String(text ?? ''));
    return m ? Number(m[1]) : null;
  };
  return { tests: read('tests'), passed: read('pass'), failed: read('fail') };
}

export async function verifyGeneratedBuild({
  root, prompt = '', targetLines = null, minModules = null,
  testTimeoutMs = 120_000, smokeTimeoutMs = 30_000, runSmoke = true,
  deadlineMs = null, now = Date.now,
} = {}) {
  if (!root || !generatedSuitePresent(root)) {
    return { ok: false, skipped: true, stage: 'skip', reason: 'not a generated feature-suite app' };
  }
  let spec = {};
  try { spec = JSON.parse(await fs.readFile(path.join(root, 'app-spec.json'), 'utf8')); } catch { /* present check above */ }
  const appEntry = spec?.layout?.app || 'src/app.mjs';
  const targets = parseBuildTargets(prompt, targetLines);
  const minModulesTarget = Math.max(1, Number(targets.minModules) || 0, Number(minModules) || 0);
  const lineTarget = Math.max(0, Number(targets.targetLines) || 0);
  const stats = await collectBuildStats(root);
  const base = {
    app: { name: spec?.app?.name || '', title: spec?.app?.title || spec?.app?.name || 'Generated app' },
    stats,
    targets: { targetLines: lineTarget, minModules: minModulesTarget },
  };
  if (lineTarget && stats.sourceLines < lineTarget) {
    return {
      ok: false, stage: 'size', ...base,
      error: `source line target missed: ${stats.sourceLines}/${lineTarget} lines (wc -l src/*.mjs)`,
    };
  }
  if (stats.modules.length < minModulesTarget) {
    return {
      ok: false, stage: 'size', ...base,
      error: `module target missed: ${stats.modules.length}/${minModulesTarget} modules under src/`,
    };
  }

  const started = Date.now();
  const budgetLeft = () => remainingMs(deadlineMs, now);
  if (deadlineMs !== null && budgetLeft() <= 1) {
    return { ok: false, stage: 'budget', budget: true, ...base, tests: { command: 'node --test', tests: null, passed: null, failed: null, durationMs: 0 }, error: 'wall-clock budget reached before verification ran' };
  }
  const testTimeout = deadlineMs === null ? testTimeoutMs : Math.min(testTimeoutMs, Math.max(1, budgetLeft()));
  const testRun = await runProcess(process.execPath, ['--test'], { cwd: root, timeoutMs: testTimeout });
  const testText = `${testRun.stdout}\n${testRun.stderr}`;
  const counts = parseTestCounts(testText);
  const testSource = await readNodeTestSource(root, 'node --test').catch(() => undefined);
  if (testSource !== undefined && !nodeTestSourceHasCases(testSource)) {
    return {
      ok: false, stage: 'tests', ...base,
      error: 'test file has no test cases',
      tests: { command: 'node --test', tests: counts.tests, passed: counts.passed, failed: counts.failed, durationMs: Date.now() - started },
      outputTail: tailText(testText, 1600),
    };
  }
  if (deadlineMs !== null && budgetLeft() <= 0) {
    return { ok: false, stage: 'budget', budget: true, ...base, tests: { command: 'node --test', tests: counts.tests, passed: counts.passed, failed: counts.failed, durationMs: Date.now() - started }, error: 'wall-clock budget reached during tests; verification stopped before finishing' };
  }
  if (testRun.timedOut || testRun.code !== 0 || !counts.tests || counts.failed !== 0 || (counts.passed ?? 0) < 1) {
    const why = testRun.timedOut
      ? `tests timed out after ${Math.round(testTimeoutMs / 1000)}s`
      : testRun.code !== 0
        ? `tests exited ${testRun.code}${counts.tests ? ` (${counts.passed ?? 0} passed, ${counts.failed ?? '?'} failed)` : ''}`
        : `tests reported ${counts.passed ?? 0} passed / ${counts.failed ?? '?'} failed`;
    return {
      ok: false, stage: 'tests', ...base,
      error: why,
      tests: { command: 'node --test', tests: counts.tests, passed: counts.passed, failed: counts.failed, durationMs: Date.now() - started },
      outputTail: tailText(testText, 1600),
    };
  }
  const tests = {
    command: 'node --test', tests: counts.tests, passed: counts.passed, failed: counts.failed,
    durationMs: Date.now() - started,
  };

  const checks = [
    { command: 'node --test', status: 'passed' },
  ];
  const smoke = {};
  if (runSmoke) {
    try {
      smoke.cli = await runCliSmoke(root, { appEntry, timeoutMs: smokeTimeoutMs, deadlineMs, now });
      checks.push({
        command: 'build smoke CLI: bootstrap-admin, stock-add, customer-add, invoice-create, payment-record, csv-export, report-dashboard, integrity-check, audit-verify',
        status: 'passed',
      });
    } catch (err) {
      if (err?.code === 'TC_VERIFY_BUDGET' || (deadlineMs !== null && budgetLeft() <= 0)) {
        return { ok: false, stage: 'budget', budget: true, ...base, tests, smoke, error: 'wall-clock budget reached during CLI smoke; verification stopped before finishing' };
      }
      return { ok: false, stage: 'smoke', ...base, tests, error: `CLI smoke failed: ${err?.message || err}` };
    }
    try {
      smoke.http = await runHttpSmoke(root, { appEntry, timeoutMs: smokeTimeoutMs, deadlineMs, now });
      checks.push({
        command: 'build smoke HTTP: GET /api/health, POST /api/auth/bootstrap, /api/stock, /api/customers, /api/invoices, /issue, /api/payments, GET /api/reports/dashboard, /api/integrity, /api/audit/verify',
        status: 'passed',
      });
    } catch (err) {
      if (err?.code === 'TC_VERIFY_BUDGET' || (deadlineMs !== null && budgetLeft() <= 0)) {
        return { ok: false, stage: 'budget', budget: true, ...base, tests, smoke, error: 'wall-clock budget reached during HTTP smoke; verification stopped before finishing' };
      }
      return { ok: false, stage: 'smoke', ...base, tests, smoke, error: `HTTP smoke failed: ${err?.message || err}` };
    }
  }
  return {
    ok: true, stage: 'verified', ...base, tests, smoke,
    checks,
    smokeCommands: checks.slice(1).map((c) => c.command),
  };
}

export function formatBuildSmokeLine(result) {
  const cli = result?.smoke?.cli;
  if (!cli) return 'smoke not run';
  const s = cli.stock || {};
  const inv = cli.invoice || {};
  const pay = cli.payment || {};
  const dash = cli.dashboard || {};
  return `stock ${s.sku} qty${s.quantity} price${s.unitPriceCents} taxBps${s.taxRateBps}; ` +
    `invoice subtotal${inv.subtotalCents} tax${inv.taxCents} total${inv.totalCents}; ` +
    `payment${inv.paidCents} balance ${pay.balanceDisplay}; ` +
    `dashboard sales${dash.salesCents} tax${dash.taxCents} balance${dash.balanceCents}; ` +
    `CSV header ${cli.csvHeader}; integrity ${cli.integrityOk ? 'ok' : 'FAIL'}; audit ${cli.auditOk ? 'ok' : 'FAIL'}; ` +
    `HTTP smoke ${result?.smoke?.http?.ok ? 'ok' : 'FAIL'}`;
}
