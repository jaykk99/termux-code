/**
 * Audit 466 (audit-464 rank3 seating exact health persist):
 * dynamic exact-tool failure was in-process only (worker memory),
 * idle score had no params/exact term, so a weak idle rung that
 * failed exact in a production turn re-seated high after restart.
 * Now: exact fail/pass recorded from the production walk, persisted
 * in route health atomically with expiry, visible to a second
 * process before selection, demotes below exact-pass, pass
 * restores, <12B params penalty in idle score, static exact-pass
 * pins unchanged, exact pin still wins. Venice dead-local only.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
process.env.VENICE_GUEST_ENDPOINT = 'http://127.0.0.1:9';
import { RouteHealth, EXACT_TOOL_DEMOTE_TTL_MS } from '../lib/first-attempt.mjs';
import { loadRouteHealth, saveRouteHealth, attachExactToolStore } from '../lib/route-health-store.mjs';
import { completeWithFailover, reorderPlanByHealth } from '../lib/failover.mjs';
import { hordeIdleScore, HORDE_PREFERRED_ORDER, HORDE_DEMOTED_ORDER, clearHordeWorkerMemory } from '../lib/models.mjs';
import { preflightRoutes } from '../lib/queue-race.mjs';

const tmpFile = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'tc-466-')), 'route-health.json');
const M = (id, extra = {}) => ({
  id, provider: 'horde', auth: 'horde', free: true, source: 'direct',
  label: `${id} uncensored`, eta: 0, queued: 0, workers: 2, ...extra,
});
// Audit 476: exact verdict credits the served worker; real
// Horde replies carry hordeWorker, fixtures name it explicitly.
const toolReply = (served = 'strong-35B-uncensored') => ({
  text: '', hordeWorker: served,
  toolCalls: [{ name: 'read_file', args: { path: 'x' } }],
  assistantMessage: { role: 'assistant', content: '' },
});
const brokenReply = (served = 'weak-8B-uncensored') => ({
  hordeWorker: served,
  text: '<tool_call>{"name":"read_file","args":{"path":"x"}</tool_call>',
  toolCalls: [], textProtocolErrors: ['invalid json'],
  assistantMessage: { role: 'assistant', content: 'broken' },
});

test('466 exact fail in production turn persists, reload demotes below exact-pass', async () => {
  const file = tmpFile();
  const weak = M('weak-8B-uncensored');
  const strong = M('strong-35B-uncensored');
  const health = attachExactToolStore(loadRouteHealth(file), file);
  // Production walk: weak first, invalid tool calls (incl. the
  // correction retry), strong answers with a valid tool call.
  const out = await completeWithFailover([weak, strong], [{ role: 'user', content: 'read x' }],
    async (m) => (m.id === weak.id ? brokenReply(m.id) : toolReply(m.id)),
    null, { routeHealth: health });
  assert.equal(out.model.id, strong.id);
  assert.equal(health.exactToolDemoted(`horde/${weak.id}`), true, 'exact fail recorded');
  assert.equal(health.exactToolPassed(`horde/${strong.id}`), true, 'exact pass recorded');
  assert.equal(fs.existsSync(`${file}.lock`), false, 'lock released');
  const raw = fs.readFileSync(file, 'utf8');
  assert.ok(!/read x|tool_call|secret|token/i.test(raw), 'no prompt/error text persisted');

  // Restart / second process: fresh health from disk demotes weak
  // below exact-pass strong even though weak is listed first.
  const health2 = attachExactToolStore(loadRouteHealth(file), file);
  assert.equal(health2.exactToolDemoted(`horde/${weak.id}`), true, 'survives reload');
  const ordered = reorderPlanByHealth([weak, strong], health2, {});
  assert.deepEqual(ordered.map((m) => m.id), [strong.id, weak.id]);
  // Race preflight agrees: demoted rung does not lead on idle eta.
  const race = preflightRoutes([weak, strong], { health: health2 });
  assert.equal(race.eligible[0].id, strong.id);

  // Two-process visibility without reload: a third health attached
  // before the verdict refreshes at selection time.
  const file2 = tmpFile();
  const early = attachExactToolStore(new RouteHealth(), file2);
  const writer = attachExactToolStore(new RouteHealth(), file2);
  writer.record(`horde/${weak.id}`, { ok: false, failureKind: 'tool-format', exactTool: 'fail' });
  assert.equal(early.exactToolDemoted(`horde/${weak.id}`), false, 'not yet refreshed');
  const seen = await completeWithFailover([weak, strong], [{ role: 'user', content: 'read x' }],
    async (m) => toolReply(m.id), null, { routeHealth: early });
  assert.equal(seen.model.id, strong.id, 'refresh before selection demotes weak');
});

test('466 exact pass restores; expiry restores; corrupt store cold-starts', async () => {
  // Audit 476: served-worker failures mark the worker bad in
  // session memory; isolate this test from the previous one.
  clearHordeWorkerMemory();
  const file = tmpFile();
  const weak = M('weak-8B-uncensored');
  const strong = M('strong-35B-uncensored');
  const health = attachExactToolStore(loadRouteHealth(file), file);
  health.record(`horde/${weak.id}`, { ok: false, exactTool: 'fail' });
  assert.equal(health.exactToolDemoted(`horde/${weak.id}`), true);
  // Later production pass (valid tool call) restores at once and
  // the restore itself persists.
  const out = await completeWithFailover([weak, strong], [{ role: 'user', content: 'read x' }],
    async (m) => toolReply(m.id), null, { routeHealth: health, pinFirst: weak, queueRace: false });
  assert.equal(out.model.id, weak.id, 'exact pin still wins while demoted');
  assert.equal(health.exactToolDemoted(`horde/${weak.id}`), false, 'pass restores');
  const reloaded = loadRouteHealth(file);
  assert.equal(reloaded.exactToolDemoted(`horde/${weak.id}`), false, 'restore persisted');
  assert.equal(reloaded.exactToolPassed(`horde/${weak.id}`), true);
  assert.deepEqual(
    reorderPlanByHealth([weak, strong], reloaded, {}).map((m) => m.id),
    [weak.id, strong.id], 'restored rung seats by plan order again');

  // Expiry: a fail older than the TTL no longer demotes.
  const stale = new RouteHealth();
  const t0 = Date.now() - EXACT_TOOL_DEMOTE_TTL_MS - 1000;
  stale.record(`horde/${weak.id}`, { ok: false, exactTool: 'fail', at: t0 });
  assert.equal(stale.exactToolDemoted(`horde/${weak.id}`), false, 'expired demotion lifts');

  // Corrupt store = cold start, next exact write replaces it.
  fs.writeFileSync(file, '{not json!!');
  const cold = attachExactToolStore(loadRouteHealth(file), file);
  assert.equal(cold.exactToolDemoted(`horde/${weak.id}`), false);
  cold.record(`horde/${weak.id}`, { ok: false, exactTool: 'fail' });
  assert.equal(loadRouteHealth(file).exactToolDemoted(`horde/${weak.id}`), true);

  // Whole-file save from a stale process must not clobber verdicts.
  const staleSaver = new RouteHealth();
  saveRouteHealth(staleSaver, file);
  assert.equal(loadRouteHealth(file).exactToolDemoted(`horde/${weak.id}`), true,
    'save merges disk exact verdicts');
});

test('466 params penalty <12B in idle score; exact-pass pins unchanged', () => {
  const stheno = 'koboldcpp/L3-8B-Stheno-v3.2-Q4_K_M';
  const cydonia = 'koboldcpp/Cydonia-24B-v4zg-Q4_K_M';
  const rocinante = 'koboldcpp/Rocinante-X-12B-v1';
  // 8B pays 12-8=4 pin places; 12B+ pays nothing.
  assert.equal(hordeIdleScore(stheno, 0, 0), HORDE_PREFERRED_ORDER.indexOf(stheno) + 4);
  assert.equal(hordeIdleScore(rocinante, 0, 0), HORDE_PREFERRED_ORDER.indexOf(rocinante));
  assert.equal(hordeIdleScore(cydonia, 0, 0), HORDE_PREFERRED_ORDER.indexOf(cydonia));
  // Weak idle no longer seats ahead of idle 24B exact-pass depth.
  assert.ok(hordeIdleScore(cydonia, 0, 1) < hordeIdleScore(stheno, 0, 1));
  // 3B pays 9; unpinned stays Infinity (answer-rank path unchanged).
  assert.equal(
    hordeIdleScore('koboldcpp/Llama-3.2-3B-Instruct-Q4_K_M', 0, 0),
    HORDE_PREFERRED_ORDER.indexOf('koboldcpp/Llama-3.2-3B-Instruct-Q4_K_M') + 9);
  assert.equal(hordeIdleScore('koboldcpp/unknown-8B-uncensored', 0, 1), Infinity);
  // Known exact-pass pins: still pinned, still not statically demoted.
  for (const id of [stheno, rocinante, 'koboldcpp/Qwen4-35B-A3B-Uncensored',
    'koboldcpp/L3-8B-Lunaris-v1.i1-Q4_K_M', 'koboldcpp/L3-Super-Nova-RP-8B']) {
    assert.ok(HORDE_PREFERRED_ORDER.includes(id), `${id} pin kept`);
    assert.equal(HORDE_DEMOTED_ORDER.has(id), false, `${id} not demoted`);
  }
  // Audit 465 static demotions untouched.
  assert.ok(HORDE_DEMOTED_ORDER.has('koboldcpp/gemma-4-31B-it-heretic'));
  assert.ok(HORDE_DEMOTED_ORDER.has('MiMo-V2.6-Distill-Qwen-9B'));
});
