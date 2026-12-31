import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildSlicePlan, createGateRouteState, pickGateRoute, recordGateStepFailure,
  gateRoutePriority, SLICE_DEFAULT_COUNT, SLICE_TARGET_NEW_LINES,
} from '../lib/slices.mjs';
import { runRoutePrecheck, gateCandidateAllowed } from '../lib/route-precheck.mjs';
import { prepareAbliteratedMessages, compactAbliteratedSystem, ABLITERATED_PROMPT_LIMIT_CHARS } from '../lib/abliterated-prompt.mjs';
import { TOOL_SCHEMA } from '../lib/tools.mjs';
import { isMoneyReportTask } from '../lib/money-report-check.mjs';

const DEEPSEEK = 'deepseek-v4.1-flash-abliterated';
const GLM = 'glm-5.3-flash-abliterated';
const ab = (id) => ({ provider: 'abliteratedai', id, tools: false });

test('round37: AbliteratedAI text-tool models stay in the gate; other chat-only routes stay out', () => {
  assert.equal(gateCandidateAllowed(ab(DEEPSEEK)), true);
  assert.equal(gateCandidateAllowed(ab(GLM)), true);
  assert.equal(gateCandidateAllowed({ provider: 'horde', id: 'any', tools: false }), true);
  assert.equal(gateCandidateAllowed({ provider: 'flm', id: 'auto', tools: true }), true, 'non-text-only metadata stays allowed');
  assert.equal(gateCandidateAllowed({ provider: 'kilo', id: 'particle-1', tools: true }), false);
  assert.equal(gateCandidateAllowed({ provider: 'blockrun', id: 'nvidia/nemotron-3.5-lightning', tools: true }), false);
  assert.equal(gateCandidateAllowed({ provider: 'inferway', id: 'qwen', tools: false }), false);
  assert.equal(gateCandidateAllowed(null), false);
});

test('round37: AbliteratedAI routes are first pick while live, ahead of faster keyless routes', () => {
  assert.equal(SLICE_DEFAULT_COUNT, 1);
  assert.equal(gateRoutePriority(ab(DEEPSEEK)), 0);
  assert.equal(gateRoutePriority({ provider: 'flm', id: 'auto' }), 1);
  const { routes } = createGateRouteState([
    { name: 'flm/auto', ok: true, ms: 100, model: { provider: 'flm', id: 'auto' } },
    { name: `abliteratedai/${GLM}`, ok: true, ms: 900, model: ab(GLM) },
    { name: `abliteratedai/${DEEPSEEK}`, ok: true, ms: 500, model: ab(DEEPSEEK) },
  ]);
  assert.deepEqual(routes.map((r) => r.name), [
    `abliteratedai/${DEEPSEEK}`, `abliteratedai/${GLM}`, 'flm/auto',
  ]);
  assert.equal(pickGateRoute(routes).name, `abliteratedai/${DEEPSEEK}`);
  recordGateStepFailure(routes, `abliteratedai/${DEEPSEEK}`, 'HTTP 429');
  assert.equal(pickGateRoute(routes).name, `abliteratedai/${GLM}`, 'the other uncensored abliterated route is still live');
  recordGateStepFailure(routes, `abliteratedai/${GLM}`, 'silence (no first byte in 300s)');
  assert.equal(pickGateRoute(routes).name, 'flm/auto', 'after abliterated failures it falls through to the existing gate-ms order');
  recordGateStepFailure(routes, 'flm/auto', 'HTTP 503');
  assert.equal(pickGateRoute(routes).name, 'flm/auto', 'the only other route is tried once more');
  const dropped = recordGateStepFailure(routes, `abliteratedai/${DEEPSEEK}`, 'HTTP 403');
  assert.equal(dropped.dropped, true);
  assert.equal(dropped.reason, 'HTTP 403');
  assert.equal(pickGateRoute(routes).name, 'flm/auto', 'once-failed routes follow the existing gate-ms order');
});

test('round37: gate preference chooses a slow live abliterated route first and keeps passers in that order', async () => {
  const candidates = [
    { provider: 'flm', id: 'auto' },
    ab(DEEPSEEK),
    ab(GLM),
  ];
  const out = await runRoutePrecheck(candidates, async (m) => {
    if (m.provider === 'abliteratedai') {
      await new Promise((r) => setTimeout(r, m.id === DEEPSEEK ? 10 : 20));
    }
    return { text: '', toolCalls: [
      { name: 'write_file', args: { path: '.termux-code/gate-probe.mjs', content: 'export const probe = () => 1;\n' } },
      { name: 'edit_file', args: { path: '.termux-code/gate-probe.mjs', old_string: '=> 1', new_string: '=> 2' } },
      { name: 'run_tests', args: { command: 'node --test .termux-code/gate-probe.mjs' } },
    ] };
  }, { perRouteMs: 100, prefer: gateRoutePriority });
  assert.equal(out.ok, true);
  assert.equal(out.chosen.name, `abliteratedai/${DEEPSEEK}`);
  // Cap-aware sequential gate: stops at 2 passers, third route not burned.
  assert.deepEqual(out.passers.map((r) => r.name), [
    `abliteratedai/${DEEPSEEK}`, 'flm/auto',
  ]);
});

test('round37: AbliteratedAI slice prompt fits under the 3,500-char trial limit with every tool name', () => {
  const user = 'Build a working Node ESM URL shortener service using only Node built-ins. Only create these four files: package.json, src/shortener.mjs, tests/shortener.test.js, README.md. '
    + 'Put all logic in src/shortener.mjs exporting validateUrl, LinkStore, Shortener, createHandler and runCli with deterministic collision retry using random codes from node:crypto. '
    + 'tests/shortener.test.js must use node:test and node:assert/strict with exactly 4 tests for validateUrl, Shortener, createHandler and runCli; use global fetch and close the server in finally. '
    + 'Write package.json first, then src/shortener.mjs, tests/shortener.test.js and README.md exactly once each, run node --test, fix failures and finish with a short answer listing files, wc -l counts and the test summary. Do not call search_tools, web_search, read_file, list_dir or app_spec. '
    + 'Keep the code compact but complete and do not rewrite finished files.';
  const plan = buildSlicePlan(user);
  assert.ok(plan);
  const prepared = prepareAbliteratedMessages([{ role: 'system', content: 'S'.repeat(17500) }, { role: 'user', content: plan.slices[0].prompt }], { tools: TOOL_SCHEMA });
  assert.equal(prepared.messages.at(-1).content, plan.slices[0].prompt, 'the user prompt stays intact');
  assert.ok(prepared.promptChars < ABLITERATED_PROMPT_LIMIT_CHARS, `prompt was ${prepared.promptChars} chars`);
  assert.ok(prepared.promptChars <= 3400, `prompt was ${prepared.promptChars} chars`);
  for (const tool of TOOL_SCHEMA) assert.ok(prepared.system.includes(tool.name), `missing tool ${tool.name}`);
  assert.ok(compactAbliteratedSystem({ tools: TOOL_SCHEMA }).length < 1000, 'compact system leaves room for a real prompt');
});

test('round37: coding builds with node:crypto or source/test files are not money reports', () => {
  const shortener = 'Build a Node ESM URL shortener. Only create these four files: package.json, src/shortener.mjs, tests/shortener.test.js, README.md. Use random codes from node:crypto and currency-free stats.';
  assert.equal(isMoneyReportTask(shortener), false, 'node:crypto plus README is code, not a money report');
  const ledger = 'Build a Node ESM expense ledger CLI. Only create these four files: package.json, src/ledger.mjs, tests/ledger.test.js, README.md. Put logic in src/ledger.mjs with parseAmount, currency and cents; tests/ledger.test.js has 4 tests.';
  assert.equal(isMoneyReportTask(ledger), false, 'a code build with source and test files is not a money report');
  assert.equal(isMoneyReportTask('Write swap-quote.md for a 2.5 ETH swap with fees'), true, 'real money reports still fire');
});

test('round37: one larger slice per request, with a larger line target, instead of many tiny slices', () => {
  assert.equal(SLICE_TARGET_NEW_LINES, 600);
  const prompt = 'Build a Node ESM dependency resolver. Create package.json, src/resolver.mjs and tests/resolver.test.js. '
    + 'src/resolver.mjs must export: add, remove, edges, nodes, deps, rdeps, order, missing, plan, format, runCli, VERSION. '
    + 'tests/resolver.test.js must use node:test with 4 tests.';
  const plan = buildSlicePlan(prompt);
  assert.ok(plan);
  assert.equal(plan.slices.length, 1, 'default plan is one full slice even with more than 6 exports');
  assert.equal(plan.newLineTarget, 600);
  assert.equal(plan.slices[0].exports.length, plan.exports.length);
  assert.match(plan.slices[0].prompt, /at most about 600 new source and test lines/);
  assert.equal(buildSlicePlan(prompt, { sliceCount: 4 }).slices.length, 4, 'explicit split still works');
});
