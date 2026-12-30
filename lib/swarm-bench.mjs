/**
 * Round 21: local fake-transport swarm measurements (no network).
 * Sequential (swarm off) vs bounded swarm (first valid answer wins).
 */
import { completeWithFailover, FailureTracker } from './failover.mjs';
import { markNoSignupCapped } from './no-signup-routes.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const M = (id, provider, label = `${id} uncensored`) => ({
  id, provider, auth: 'none', free: true, source: 'direct', label,
  params: 31, ctx: 32768,
});
const reply = (text) => ({ text, toolCalls: [], assistantMessage: { role: 'assistant', content: text } });
const msgs = [{ role: 'user', content: 'do the task' }];
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const tempCaps = () => ({
  TERMUX_CODE_NO_SIGNUP_CAPS_FILE: path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'r21-swarm-')), 'caps.json'),
});

/** Measure ms to first valid answer (or all-fail rejection). */
export async function measureSwarmCase(kind, { swarm }) {
  const env = tempCaps();
  const opts = { noSignupEnv: env, maxAttempts: 8 };
  if (swarm) opts.swarm = { maxConcurrent: 3 };
  const started = performance.now();
  let timed = null;
  try {
    if (kind === 'one-eligible') {
      const a = M('a', 'kilo');
      const out = await completeWithFailover([a], msgs, async () => {
        await sleep(80);
        return reply('a answers');
      }, new FailureTracker(), opts);
      timed = { ok: true, winner: `${out.model.provider}/${out.model.id}`, text: out.reply.text };
    } else if (kind === 'two-of-three-capped') {
      await markNoSignupCapped('abliteratedai', { reason: 'daily cap reached; resets 00:00 UTC', env });
      const ds = M('deepseek-v4.1-flash-abliterated', 'abliteratedai');
      const glm = M('glm-5.3-flash-abliterated', 'abliteratedai');
      const kilo = M('recursive/flint-v1.1:free', 'kilo');
      const out = await completeWithFailover([ds, glm, kilo], msgs, async (model) => {
        await sleep(80);
        return reply(`${model.provider} answers`);
      }, new FailureTracker(), opts);
      timed = { ok: true, winner: `${out.model.provider}/${out.model.id}`, text: out.reply.text };
    } else if (kind === 'slow-leader') {
      const slow = M('slow-leader', 'kilo');
      const fast = M('fast-follower', 'llm7');
      const out = await completeWithFailover([slow, fast], msgs, async (model) => {
        await sleep(model.id === 'slow-leader' ? 240 : 40);
        return reply(`${model.id} answers`);
      }, new FailureTracker(), opts);
      timed = { ok: true, winner: `${out.model.provider}/${out.model.id}`, text: out.reply.text };
    } else if (kind === 'all-fail') {
      const routes = [M('fast-fail', 'kilo'), M('mid-fail', 'llm7'), M('slow-fail', 'groq')];
      try {
        await completeWithFailover(routes, msgs, async (model) => {
          await sleep(model.id === 'fast-fail' ? 50 : model.id === 'mid-fail' ? 100 : 160);
          throw new Error(`route down: ${model.id}`);
        }, new FailureTracker(), opts);
        timed = { ok: false, timedOut: true };
      } catch (err) {
        timed = { ok: false, error: err?.message || String(err), swarm: err?.swarm || null };
      }
    } else {
      throw new Error(`unknown scenario ${kind}`);
    }
  } finally {
    // no timer cleanup needed; fake transports use short timers
  }
  return { ...timed, elapsedMs: Math.round(performance.now() - started) };
}

export async function measureSwarmMatrix() {
  const cases = ['one-eligible', 'two-of-three-capped', 'slow-leader', 'all-fail'];
  const rows = [];
  for (const kind of cases) {
    const sequential = await measureSwarmCase(kind, { swarm: false });
    const swarm = await measureSwarmCase(kind, { swarm: true });
    rows.push({ kind, sequentialMs: sequential.elapsedMs, swarmMs: swarm.elapsedMs, sequential, swarm });
  }
  return rows;
}
