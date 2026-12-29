#!/usr/bin/env node
/**
 * Run the real daily fill plan for GLM 5.3 Flash and/or DeepSeek V4.1 Flash.
 *
 * Examples:
 *   node scripts/glm-deepseek-fill.mjs --family glm --count 6 --concurrency 3
 *   node scripts/glm-deepseek-fill.mjs --family deepseek --count 4 --pace-ms 30000
 *   node scripts/glm-deepseek-fill.mjs --family both --glm-count 6 --ds-count 4
 *
 * GLM: faster sources first; when they are used up/parked and GLM used today
 * is under 200, Horde GLM Steam filler runs (max 3 concurrent, separate Horde
 * job ids, anonymous, real answers only counted).
 * DeepSeek: AbliteratedAI + GrexLabs + freeseek first (the first 150), then
 * OVH DeepSeek paced at least 31s apart (2/min) so burst 429s do not waste it.
 *
 * No key, no signup, no local weights, no provider-cap bypass. Uses the same
 * no-signup caps/usage files as the app (set HOME or TERMUX_CODE_* to isolate).
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { routesUsageLines } from '../lib/model-capacity.mjs';
import { runDailyFillBatch } from '../lib/model-daily-plan.mjs';

function parseArgs(argv) {
  const out = {
    family: 'both', glmCount: 6, dsCount: 4, concurrency: 3, prompt: null, outFile: null,
    paceMs: null, hordeConcurrency: null, maxOvhWaitMs: null, hordeBudgetMs: null,
    untilDone: false, sliceSize: null, sliceDelayMs: null, maxSlices: null, maxZeroSlices: null,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    const next = () => argv[++i];
    if (a === '--family') out.family = next();
    else if (a === '--count') { const n = Number(next()); out.glmCount = n; out.dsCount = n; }
    else if (a === '--glm-count') out.glmCount = Number(next());
    else if (a === '--ds-count') out.dsCount = Number(next());
    else if (a === '--concurrency') out.concurrency = Number(next());
    else if (a === '--horde-concurrency') out.hordeConcurrency = Number(next());
    else if (a === '--prompt') out.prompt = next();
    else if (a === '--out') out.outFile = next();
    else if (a === '--pace-ms') out.paceMs = Number(next());
    else if (a === '--max-ovh-wait-ms') out.maxOvhWaitMs = Number(next());
    else if (a === '--horde-budget-ms') out.hordeBudgetMs = Number(next());
    else if (a === '--until-done') out.untilDone = true;
    else if (a === '--slice-size') out.sliceSize = Number(next());
    else if (a === '--slice-delay-ms') out.sliceDelayMs = Number(next());
    else if (a === '--max-slices') out.maxSlices = Number(next());
    else if (a === '--max-zero-slices') out.maxZeroSlices = Number(next());
    else if (a === '--help' || a === '-h') { out.help = true; }
    else throw new Error(`Unknown argument: ${a}`);
  }
  if (!['glm', 'deepseek', 'both'].includes(out.family)) throw new Error('--family must be glm, deepseek or both');
  if (out.hordeConcurrency != null && Number.isFinite(out.hordeConcurrency)) {
    process.env.TERMUX_CODE_HORDE_GLM_CONCURRENCY = String(Math.max(1, Math.min(3, Math.floor(out.hordeConcurrency))));
  }
  if (out.paceMs != null && Number.isFinite(out.paceMs) && out.paceMs >= 0) {
    process.env.TERMUX_CODE_OVH_PACE_MS = String(Math.round(out.paceMs));
  }
  return out;
}

function logResult(r) {
  if (!r) return;
  const who = r.provider || r.sourceKey || r.family || 'route';
  const model = r.modelId ? `/${r.modelId}` : '';
  if (r.ok) {
    const answer = String(r.answer ?? '').replace(/\s+/g, ' ').slice(0, 100);
    console.error(`[fill] ok ${who}${model} ${r.latencyMs}ms${r.waitedMs ? ` (waited ${Math.round(r.waitedMs / 1000)}s)` : ''}${r.jobId ? ` job=${r.jobId}` : ''} answer=${JSON.stringify(answer)}`);
  } else {
    const err = String(r.error || r.reason || 'failed').replace(/\s+/g, ' ').slice(0, 240);
    console.error(`[fill] fail ${who}${model} ${r.latencyMs ?? 0}ms${r.skipped ? ' (skipped)' : ''} ${err}`);
  }
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    console.log('Usage: node scripts/glm-deepseek-fill.mjs [--family glm|deepseek|both] [--glm-count 6] [--ds-count 4] [--concurrency 3] [--prompt "..."] [--until-done] [--slice-size 3] [--slice-delay-ms 5000] [--max-slices 60] [--max-zero-slices 6] [--out result.json]');
    return;
  }
  const env = process.env;
  const startedAt = new Date().toISOString();
  const before = await routesUsageLines({ env });
  const batches = [];
  const families = args.family === 'both' ? ['glm', 'deepseek'] : [args.family];
  for (const family of families) {
    const count = family === 'glm' ? args.glmCount : args.dsCount;
    if (!args.untilDone && (!Number.isFinite(count) || count <= 0)) continue;
    console.error(`[fill] starting ${family} ${args.untilDone ? 'until 200/200' : `count=${count}`} concurrency=${args.concurrency}`);
    const batch = await runDailyFillBatch({
      family,
      count: Math.floor(count),
      env,
      prompt: args.prompt || undefined,
      concurrency: Number.isFinite(args.concurrency) && args.concurrency >= 1 ? Math.floor(args.concurrency) : 3,
      untilTarget: args.untilDone === true,
      ...(Number.isFinite(args.sliceSize) && args.sliceSize >= 1 ? { sliceSize: Math.floor(args.sliceSize) } : {}),
      ...(Number.isFinite(args.sliceDelayMs) && args.sliceDelayMs >= 0 ? { sliceDelayMs: Math.floor(args.sliceDelayMs) } : {}),
      ...(Number.isFinite(args.maxSlices) && args.maxSlices >= 1 ? { maxSlices: Math.floor(args.maxSlices) } : {}),
      ...(Number.isFinite(args.maxZeroSlices) && args.maxZeroSlices >= 1 ? { maxZeroSlices: Math.floor(args.maxZeroSlices) } : {}),
      ...(Number.isFinite(args.maxOvhWaitMs) && args.maxOvhWaitMs > 0 ? { maxOvhWaitMs: Math.floor(args.maxOvhWaitMs) } : {}),
      ...(Number.isFinite(args.hordeBudgetMs) && args.hordeBudgetMs > 0 ? { hordeQueueBudgetMs: Math.floor(args.hordeBudgetMs) } : {}),
      onResult: logResult,
      onSlice: ({ slice, completed, used, leftTo200, fillerUsed, reason }) => {
        console.error(`[fill] ${family} slice=${slice} +${completed} used=${used}/200 left=${leftTo200} filler=${fillerUsed}${reason ? ` ${reason}` : ''}`);
      },
    });
    batches.push(batch);
    console.error(`[fill] ${family} done: ${batch.completed}/${batch.countRequested} answered, used ${batch.usedBefore}->${batch.usedAfter}, left ${batch.leftAfter}`);
  }
  const after = await routesUsageLines({ env });
  const report = {
    startedAt,
    finishedAt: new Date().toISOString(),
    env: {
      HOME: env.HOME || null,
      capsFile: env.TERMUX_CODE_NO_SIGNUP_CAPS_FILE || null,
      hordeLedgerFile: env.TERMUX_CODE_HORDE_GLM_LEDGER_FILE || null,
      ovhPaceMs: env.TERMUX_CODE_OVH_PACE_MS || null,
      hordeConcurrency: env.TERMUX_CODE_HORDE_GLM_CONCURRENCY || null,
    },
    before,
    batches,
    after,
  };
  const text = JSON.stringify(report, null, 2) + '\n';
  if (args.outFile) {
    await fs.mkdir(path.dirname(args.outFile), { recursive: true });
    await fs.writeFile(args.outFile, text, { mode: 0o600 });
    console.error(`[fill] report written ${args.outFile}`);
  }
  console.log(text);
}

main().catch((err) => {
  console.error(`[fill] fatal: ${err?.stack || err}`);
  process.exit(1);
});
