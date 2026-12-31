import test from 'node:test';
import assert from 'node:assert/strict';
import { reconcileCountedLines, countedLinesLines } from '../lib/slices.mjs';
import { runRoutePrecheck, routePrecheckLines, routeFailureText, ROUTE_GATE_TIMEOUT_MS } from '../lib/route-precheck.mjs';

test('round34: two slices write the same file and the second rewrites it; counted total equals the final file lines', () => {
  const finalFiles = {
    'src/app.mjs': 'export const a = 1;\nexport const b = 2;\nexport const c = 3;\nexport const d = 4;\n',
    'README.md': '# app\n',
  };
  const results = [
    { index: 1, total: 2, counted: true, changedFiles: ['src/app.mjs'], lines: 9 },
    { index: 2, total: 2, counted: true, changedFiles: ['src/app.mjs'], lines: 8 },
  ];
  const out = reconcileCountedLines({ results, finalFiles });
  assert.equal(out.countedLines, 4, 'same file counted once at its final line count');
  assert.equal(out.files.find((f) => f.path === 'src/app.mjs').finalLines, 4);
  assert.equal(out.files.find((f) => f.path === 'src/app.mjs').counted, true);
  assert.equal(out.files.find((f) => f.path === 'README.md').counted, false, 'untouched file is not counted');
  assert.equal(out.results.reduce((n, r) => n + r.lines, 0), 4);
  assert.equal(out.results[0].lines, 0, 'the rewrite replaces the first slice count');
  assert.equal(out.results[1].lines, 4);
  assert.ok(out.countedLines <= out.workspaceLines, 'N must never be bigger than M');
  assert.equal(out.workspaceLines, 5);
});

test('round34: counted lines count each run file once and never add attempted lines', () => {
  const finalFiles = {
    'src/app.mjs': 'a\nb\nc\n',
    'tests/app.test.js': 't1\nt2\n',
    'build.mjs': 'b1\n',
  };
  const results = [
    { index: 1, total: 3, counted: true, changedFiles: ['src/app.mjs', 'tests/app.test.js'] },
    { index: 2, total: 3, counted: false, changedFiles: ['build.mjs'] },
  ];
  const out = reconcileCountedLines({ results, finalFiles });
  assert.equal(out.countedLines, 6, 'every final run file counts once when a slice is green');
  assert.equal(out.workspaceLines, 6);
  assert.equal(out.results[1].lines, 0, 'non-counted slice keeps 0 lines');
  const lines = countedLinesLines({ files: out.files, countedLines: out.countedLines, workspaceLines: out.workspaceLines });
  assert.ok(lines.includes('Counted lines: 6 (workspace files: 6)'));
  assert.match(lines.join('\n'), /\[lines\] src\/app\.mjs · final 3 · counted yes/);
  assert.match(lines.join('\n'), /Attempted lines: 6 \(separate; not added to counted lines\)/);
});

test('round34: no counted slice means 0 counted lines even when files exist', () => {
  const out = reconcileCountedLines({
    results: [{ index: 1, total: 6, counted: false, changedFiles: ['package.json'] }],
    finalFiles: { 'package.json': '{\n}\n' },
  });
  assert.equal(out.countedLines, 0);
  assert.equal(out.workspaceLines, 2);
  assert.equal(out.results[0].lines, 0);
  assert.equal(out.files[0].counted, false);
  assert.match(countedLinesLines(out).join('\n'), /Counted lines: 0 \(workspace files: 2\)/);
});

test('round34: route pre-check reports real codes and exits when every route is gated, capped or silent', async () => {
  const candidates = [
    { provider: 'abliteratedai', id: 'deepseek-v4.1-flash-abliterated' },
    { provider: 'apiaifree', id: 'free-ai' },
    { provider: 'grexlabs', id: 'glm-5.3-flash' },
  ];
  const started = Date.now();
  const out = await runRoutePrecheck(candidates, async (m) => {
    if (m.provider === 'abliteratedai') {
      throw Object.assign(new Error('AbliteratedAI trial_verification_required (HTTP 403)'), { status: 403 });
    }
    if (m.provider === 'apiaifree') {
      throw Object.assign(new Error('HTTP 429 Too Many Requests'), { status: 429 });
    }
    return new Promise(() => {}); // silent route, cut by the short per-route timeout
  }, { budgetMs: 120, perRouteMs: 40 });
  const elapsed = Date.now() - started;
  assert.equal(out.ok, false);
  assert.ok(elapsed < 1000, 'bounded pre-check returns fast');
  assert.ok(elapsed <= ROUTE_GATE_TIMEOUT_MS);
  const lines = routePrecheckLines(out, { verbose: true });
  assert.equal(lines[0], 'All routes unavailable:');
  assert.match(lines.join('\n'), /abliteratedai\/deepseek-v4\.1-flash-abliterated · status HTTP 403: .*trial_verification_required.* · \d+ms · sentinel no/);
  assert.match(lines.join('\n'), /apiaifree\/free-ai · status .*429.* · \d+ms · sentinel no/);
  assert.match(lines.join('\n'), /grexlabs\/glm-5\.3-flash · status silent \(no reply in 40ms\) · \d+ms · sentinel no/);
});

test('round34: route pre-check uses and prints an answering route', async () => {
  const candidates = [
    { provider: 'ovh', id: 'deepseek' },
    { provider: 'inferway', id: 'qwen' },
  ];
  const out = await runRoutePrecheck(candidates, async (m) => {
    if (m.provider === 'ovh') throw Object.assign(new Error('rate limited (HTTP 429)'), { status: 429 });
    return { text: 'done', toolCalls: [
      { name: 'write_file', args: { path: '.termux-code/gate-probe.mjs', content: 'export const probe = () => 1;\n' } },
      { name: 'edit_file', args: { path: '.termux-code/gate-probe.mjs', old_string: '=> 1', new_string: '=> 2' } },
      { name: 'run_tests', args: { command: 'node --test .termux-code/gate-probe.mjs' } },
    ] };
  }, { budgetMs: 200, perRouteMs: 100 });
  assert.equal(out.ok, true);
  assert.equal(out.chosen.name, 'inferway/qwen');
  assert.equal(out.chosen.sentinel, true);
  const lines = routePrecheckLines(out, { verbose: true });
  assert.match(lines.join('\n'), /Route gate: use inferway\/qwen/);
  assert.match(lines.join('\n'), /ovh\/deepseek · status .*429.*sentinel no/);
  assert.match(lines.join('\n'), /inferway\/qwen · status 200 · \d+ms · sentinel yes/);
});

test('round34: route failure text keeps status code and error', () => {
  assert.match(routeFailureText(Object.assign(new Error('AbliteratedAI 403: trial_verification_required'), { status: 403 })), /403.*trial_verification_required/);
  assert.match(routeFailureText(Object.assign(new Error('capped'), { status: 429, code: 'NO_SIGNUP_DAILY_CAP' })), /429.*capped.*NO_SIGNUP_DAILY_CAP/);
  assert.match(routeFailureText(Object.assign(new Error('nope'), { code: 'SOMETHING' }), { timedOut: true, timeoutMs: 7000 }), /silent \(no reply in 7000ms\)/);
});
