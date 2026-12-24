/**
 * P-B Part 1: clear, separate error reporting.
 * Provider down/busy, app bugs, configuration lines, inference success and
 * task completion are different facts. User-visible text is asserted.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createRunErrorLog, formatRunErrorSummary } from '../lib/run-errors.mjs';
import {
  APP_ERROR_CODES, FAILURE_CATEGORIES,
  collapseDuplicateStacks, formatAppError, formatInferenceSuccess,
  formatProviderBusy, formatProviderUnavailable, formatRouteConfigured,
  formatRouteHealth, formatTaskComplete, safeErrorDetail,
} from '../lib/error-clarity.mjs';
import { completionState } from '../lib/completion-state.mjs';

test('provider-down case: plain provider line, own category, no code-defect wording', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'tc-clarity-down-'));
  try {
    const log = createRunErrorLog({ root, runId: 'down-1' });
    const err = Object.assign(new Error('HTTP 503 service unavailable'), {
      name: 'FailoverError',
      attempts: [{ ok: false, provider: 'venice-guest', modelId: 'qwen', status: 503, error: 'upstream 503' }],
    });
    log.observeProvider(err, { route: 'venice-guest/qwen', elapsedMs: 3200 });
    const summary = await log.write(root);
    const lines = formatRunErrorSummary(summary);
    const plain = formatProviderUnavailable('venice-guest/qwen', { elapsedMs: 3200 });

    assert.match(plain.plain, /^provider unavailable \(venice-guest\/qwen\): no answer after 3s\b/);
    assert.match(plain.plain, /provider or route problem, not a code defect/i);
    assert.match(plain.line, /Detail: category=provider_unavailable code=PROVIDER_UNAVAILABLE route=venice-guest\/qwen/);
    assert.doesNotMatch(plain.plain, /app error|bug/i);

    assert.match(lines, /Still open: provider unavailable: no answer/); // stable identity, route in detail/json only
    assert.doesNotMatch(lines, /app error in/i);
    const json = JSON.parse(await readFile(summary.file, 'utf8'));
    const entry = json.errors[0];
    assert.equal(entry.category, 'provider_unavailable');
    assert.equal(entry.code, 'PROVIDER_UNAVAILABLE');
    assert.equal(entry.route, 'venice-guest/qwen');
    const logText = await readFile(summary.log, 'utf8');
    assert.match(logText, /category=provider_unavailable code=PROVIDER_UNAVAILABLE route=venice-guest\/qwen/);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('busy-then-succeeds case: busy line is not a failure, success is inference not task completion', async () => {
  const log = createRunErrorLog({ runId: 'busy-1' });
  log.observeProvider(Object.assign(new Error('queue busy'), { name: 'ProviderWaitLimitError' }), {
    route: 'horde/qwen', elapsedMs: 4000, busy: true,
  });
  const busy = formatProviderBusy('horde/qwen', { waitedMs: 4000 });
  assert.match(busy.plain, /^provider busy, waiting on horde\/qwen \(4s so far\)/);
  assert.match(busy.plain, /not a code defect/i);
  assert.match(busy.line, /Detail: category=provider_busy code=PROVIDER_BUSY route=horde\/qwen/);
  assert.equal(log.summary().unresolved, 1);

  assert.equal(log.recover('provider'), 1);
  const summary = log.summary();
  assert.equal(summary.unresolved, 0);
  assert.equal(summary.fixed, 1);
  assert.match(formatRunErrorSummary(summary), /Fixed by retry: provider busy, waiting on horde\/qwen/);

  const success = formatInferenceSuccess('horde/qwen', { detail: 'after failed route' });
  assert.match(success.plain, /^inference success \(horde\/qwen\): usable reply received — this does not mean the task is complete\./);
  assert.match(success.line, /category=inference_success code=INFERENCE_OK/);
  const complete = formatTaskComplete(completionState({ stopReason: 'verified_answer', verification: 'passed', summaryChecks: [{ command: 'node --test', status: 'passed' }] }).state, 'check passed');
  assert.match(complete.plain, /^task complete: /);
  assert.equal(success.category === complete.category, false);
});

test('app-bug case: own category, stable APP_* code, module named, detail after plain line', () => {
  const err = new Error('cannot read properties of undefined');
  err.stack = 'TypeError: cannot read properties of undefined\n    at runTool (file:///workspace/lib/tool-runner.mjs:42:9)';
  const app = formatAppError(err, { fallbackModule: 'termux-code' });
  assert.equal(app.category, 'app_error');
  assert.equal(app.module, 'tool-runner.mjs');
  assert.equal(app.code, APP_ERROR_CODES.INTERNAL);
  assert.match(app.plain, /^app error in tool-runner\.mjs: cannot read properties of undefined/);
  assert.match(app.line, /Detail: category=app_error code=APP_INTERNAL_ERROR module=tool-runner\.mjs$/);

  assert.equal(formatAppError(new Error('unknown tool: nope'), { kind: 'malformed_tool_call' }).code, APP_ERROR_CODES.TOOL_CALL);
  assert.equal(formatAppError(new Error('ENOENT: no such file'), { kind: 'write_failed' }).code, APP_ERROR_CODES.PATH);
  assert.equal(formatAppError(new SyntaxError('Unexpected token < in JSON'), { kind: 'syntax_error' }).code, APP_ERROR_CODES.PARSE);
  assert.equal(formatAppError(new Error('Cannot find module ./x'), { kind: 'module_not_found' }).code, APP_ERROR_CODES.MODULE);
  assert.equal(FAILURE_CATEGORIES.app_error, 'app error');
});

test('config-only case: catalogue line and green health line never read as inference or task success', () => {
  const configured = formatRouteConfigured('venice-guest available in the free catalogue (keyless entry present)');
  assert.match(configured.plain, /^route configured: /);
  assert.match(configured.plain, /configuration only, not an inference run or a task success\./);
  assert.match(configured.line, /category=route_configured code=ROUTE_CONFIGURED/);

  const health = formatRouteHealth('venice-guest', 'ok (HTTP 200)');
  assert.match(health.plain, /^route health \(venice-guest\): ok \(HTTP 200\)/);
  assert.match(health.plain, /not inference success or task completion/i);
  assert.match(health.line, /category=route_health code=ROUTE_HEALTH/);
  assert.doesNotMatch(configured.plain + health.plain, /task complete: verified|inference success \(/i);
});

test('redaction case: token in an error message and in a stack trace never reaches user text or logs', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'tc-clarity-redact-'));
  try {
    const secretToken = 'sk-supersecrettoken1234567890';
    const jwt = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.signaturesecret';
    const err = new Error(`request failed Authorization: Bearer ${secretToken} token=${secretToken}`);
    err.stack = `Error: request failed Authorization: Bearer ${secretToken}\n    at call (file:///workspace/lib/provider.mjs:9:3) token=${jwt}`;
    const safe = safeErrorDetail(err);
    assert.doesNotMatch(safe, new RegExp(secretToken));
    assert.doesNotMatch(safe, /eyJhbGciOiJIUzI1NiJ9/);
    assert.match(safe, /\[redacted/);

    const app = formatAppError(err, { module: 'provider.mjs', code: APP_ERROR_CODES.MODULE });
    assert.doesNotMatch(app.line, new RegExp(secretToken));
    assert.match(app.line, /^app error in provider\.mjs: /);

    const log = createRunErrorLog({ root, runId: 'redact-1' });
    log.record({
      kind: 'internal_error', category: 'app_error', code: APP_ERROR_CODES.MODULE, module: 'provider.mjs',
      source: 'provider', key: 'internal|1', plain: app.plain, message: app.plain,
      detail: safe,
    });
    const summary = await log.write(root);
    const jsonText = await readFile(summary.file, 'utf8');
    const logText = await readFile(summary.log, 'utf8');
    const formatted = formatRunErrorSummary(summary);
    for (const text of [jsonText, logText, formatted]) {
      assert.doesNotMatch(text, new RegExp(secretToken), 'secret token leaked');
      assert.doesNotMatch(text, /eyJhbGciOiJIUzI1NiJ9/, 'jwt leaked');
    }
    assert.match(jsonText, /\[redacted/);
    assert.match(logText, /category=app_error code=APP_MODULE_ERROR module=provider\.mjs/);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('no-duplicate-trace case: one stack trace per failure in detail and formatted error', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'tc-clarity-trace-'));
  try {
    const trace = 'Error: boom\n    at one (file:///workspace/lib/a.mjs:1:1)\n    at two (file:///workspace/lib/b.mjs:2:2)';
    const err = new Error('boom');
    err.stack = `${trace}\n${trace}`;
    const collapsed = collapseDuplicateStacks(err.stack);
    assert.equal((collapsed.match(/at one \(file:\/\/\/workspace\/lib\/a\.mjs:1:1\)/g) || []).length, 1);
    assert.equal((collapsed.match(/at two \(file:\/\/\/workspace\/lib\/b\.mjs:2:2\)/g) || []).length, 1);

    const safe = safeErrorDetail(err);
    assert.equal((safe.match(/at one \(file:\/\/\/workspace\/lib\/a\.mjs:1:1\)/g) || []).length, 1);
    assert.equal((safe.match(/^Error: boom$/gm) || []).length, 1);

    const log = createRunErrorLog({ root, runId: 'trace-1' });
    log.record({ kind: 'internal_error', category: 'app_error', code: APP_ERROR_CODES.INTERNAL, module: 'a.mjs', source: 'run', key: 'internal|2', detail: safe });
    const summary = await log.write(root);
    const jsonText = await readFile(summary.file, 'utf8');
    const logText = await readFile(summary.log, 'utf8');
    assert.equal((jsonText.match(/at one \(file:\/\/\/workspace\/lib\/a\.mjs:1:1\)/g) || []).length, 1);
    assert.equal((logText.match(/at one \(file:\/\/\/workspace\/lib\/a\.mjs:1:1\)/g) || []).length, 1);
  } finally { await rm(root, { recursive: true, force: true }); }
});
