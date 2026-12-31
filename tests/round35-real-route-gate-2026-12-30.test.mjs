import test from 'node:test';
import assert from 'node:assert/strict';
import { parseArgs } from '../lib/cli-args.mjs';
import {
  ROUTE_GATE_PROMPT, ROUTE_GATE_MAX_TOKENS, ROUTE_GATE_TIMEOUT_MS,
  hasDoneSentinel, runRoutePrecheck, routePrecheckLines,
} from '../lib/route-precheck.mjs';
import { nextUtcReset, resetWaitLine, waitForReset, RESET_JITTER_MAX_MS } from '../lib/reset-wait.mjs';

test('round35: gate prompt is a real write/edit/test tool probe, not a toy sentinel', () => {
  assert.match(ROUTE_GATE_PROMPT, /write_file/);
  assert.match(ROUTE_GATE_PROMPT, /edit_file/);
  assert.match(ROUTE_GATE_PROMPT, /run_tests/);
  assert.doesNotMatch(ROUTE_GATE_PROMPT, /sumTo/);
  assert.equal(ROUTE_GATE_MAX_TOKENS, 600);
  assert.equal(ROUTE_GATE_TIMEOUT_MS, 60_000);
});

test('round35: sentinel must be at the end; missing or mid-text sentinel fails', () => {
  assert.equal(hasDoneSentinel('function sumTo(n){return n*(n+1)/2}\ndone'), true);
  assert.equal(hasDoneSentinel('code\nDONE!'), true);
  assert.equal(hasDoneSentinel('done\nmore code'), false);
  assert.equal(hasDoneSentinel('function sumTo(n){return n}'), false);
  assert.equal(hasDoneSentinel(''), false);
});

test('round35: a route passes only with valid tool calls within 60s and no error code', async () => {
  const candidates = [
    { provider: 'slow', id: 'late' },
    { provider: 'err', id: 'errored' },
    { provider: 'good', id: 'real' },
    { provider: 'nosentinel', id: 'short' },
  ];
  const out = await runRoutePrecheck(candidates, async (m) => {
    if (m.provider === 'slow') return new Promise((resolve) => setTimeout(() => resolve({ text: 'done' }), 80));
    if (m.provider === 'err') return { text: 'done', error: 'HTTP 403 trial_verification_required' };
    if (m.provider === 'nosentinel') return { text: 'function sumTo(n) { return n; }\ndone' };
    return { text: '', toolCalls: [
      { name: 'write_file', args: { path: '.termux-code/gate-probe.mjs', content: 'export const probe = () => 1;\n' } },
      { name: 'edit_file', args: { path: '.termux-code/gate-probe.mjs', old_string: '=> 1', new_string: '=> 2' } },
      { name: 'run_tests', args: { command: 'node --test .termux-code/gate-probe.mjs' } },
    ] };
  }, { perRouteMs: 30 });
  assert.equal(out.ok, true);
  assert.equal(out.chosen.name, 'good/real');
  const byName = Object.fromEntries(out.routes.map((r) => [r.name, r]));
  assert.equal(byName['slow/late'].sentinel, false, 'sentinel after the timeout does not pass');
  assert.match(byName['slow/late'].status, /silent \(no reply in 30ms\)/);
  assert.equal(byName['err/errored'].sentinel, false, 'error code fails even with sentinel text');
  assert.match(byName['err/errored'].status, /403.*trial_verification_required/);
  assert.equal(byName['nosentinel/short'].ok, false, 'prose with sentinel but no tool calls fails');
  assert.equal(byName['nosentinel/short'].validity, 0);
  assert.equal(byName['good/real'].validity, 1);
  const lines = routePrecheckLines(out, { verbose: true }).join('\n');
  assert.match(lines, /slow\/late · status .* · \d+ms · sentinel no/);
  assert.match(lines, /err\/errored · status .*403.* · \d+ms · sentinel no/);
  assert.match(lines, /nosentinel\/short · status 200 · \d+ms · sentinel yes · tool validity 0\.00/);
  assert.match(lines, /good\/real · status 200 · \d+ms · sentinel no · tool validity 1\.00/);
  assert.match(lines, /Route gate: use good\/real \(tool validity 1\.00/);
});

test('round35: all routes failing prints All routes unavailable with every route and sentinel no', async () => {
  const out = await runRoutePrecheck([
    { provider: 'abliteratedai', id: 'deepseek-v4.1-flash-abliterated' },
    { provider: 'grexlabs', id: 'glm-5.3-flash' },
  ], async (m) => {
    if (m.provider === 'abliteratedai') {
      throw Object.assign(new Error('AbliteratedAI public trial 403: {"error":{"type":"trial_verification_required"}}'), { status: 403 });
    }
    return { text: 'function sumTo(n){return n}\ndone' }; // 200 prose, no tool calls
  }, { perRouteMs: 100 });
  assert.equal(out.ok, false);
  const lines = routePrecheckLines(out, { verbose: true });
  assert.equal(lines[0], 'All routes unavailable:');
  assert.equal(lines.length, 3, 'title plus every route');
  const text = lines.join('\n');
  assert.match(text, /abliteratedai\/deepseek-v4\.1-flash-abliterated · status HTTP 403: .*trial_verification_required.* · \d+ms · sentinel no/);
  assert.match(text, /grexlabs\/glm-5\.3-flash · status 200 · \d+ms · sentinel yes · tool validity 0\.00/);
});

test('round35: --wait-for-reset parses and resets at next 00:00 UTC plus 0-5 min jitter', () => {
  const parsed = parseArgs(['-p', 'hi', '--wait-for-reset']);
  assert.equal(parsed.error, null);
  assert.equal(parsed.waitForReset, true);
  assert.equal(parseArgs(['-p', 'hi']).waitForReset, false);

  const now = Date.UTC(2026, 11, 30, 23, 0, 0);
  const plan0 = nextUtcReset(now, { jitterMs: 0 });
  assert.equal(plan0.resetIso, '2026-12-31T00:00:00.000Z');
  assert.equal(plan0.targetIso, '2026-12-31T00:00:00.000Z');
  assert.equal(plan0.waitMs, 60 * 60 * 1000);

  const planMax = nextUtcReset(now, { jitterMs: 5 * 60_000 });
  assert.equal(planMax.targetIso, '2026-12-31T00:05:00.000Z');
  assert.equal(planMax.waitMs, 65 * 60 * 1000);
  assert.equal(planMax.jitterMs, RESET_JITTER_MAX_MS);

  const planRandom = nextUtcReset(now, { random: () => 0.5 });
  assert.ok(planRandom.jitterMs >= 0 && planRandom.jitterMs <= RESET_JITTER_MAX_MS);
  assert.ok(planRandom.waitMs >= 60 * 60 * 1000 && planRandom.waitMs <= 65 * 60 * 1000);
  const line = resetWaitLine(planMax);
  assert.match(line, /Reset time: 2026-12-31T00:05:00\.000Z/);
  assert.match(line, /00:00 UTC 2026-12-31T00:00:00\.000Z \+ 300s jitter/);
  assert.match(line, /Wait: 3900s \(65 min\)/);
});

test('round35: waitForReset prints and sleeps the full wait once', async () => {
  const sleeps = [];
  const lines = [];
  const now = Date.UTC(2026, 11, 30, 23, 0, 0);
  const plan = await waitForReset({
    now: () => now,
    jitterMs: 60_000,
    sleep: async (ms) => { sleeps.push(ms); },
    onLine: (line) => lines.push(line),
  });
  assert.deepEqual(sleeps, [61 * 60 * 1000], 'wait is outside the build wall and sleeps once');
  assert.match(lines[0], /Reset time: 2026-12-31T00:01:00\.000Z/);
  assert.match(lines[0], /Wait: 3660s \(61 min\)/);
  assert.equal(plan.waitMs, 3660 * 1000);
});
