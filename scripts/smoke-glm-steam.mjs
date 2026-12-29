import { runHordeGlmFillerCall } from '../lib/model-daily-plan.mjs';

const result = await runHordeGlmFillerCall({
  env: process.env,
  prompt: 'Reply with exactly PONG and nothing else.',
  hordeQueueBudgetMs: 10 * 60 * 1000,
});

console.log(JSON.stringify({
  ok: result.ok === true,
  modelId: result.modelId,
  servedModel: result.servedModel || null,
  worker: result.worker || null,
  jobId: result.jobId || result.jobIds?.[0] || null,
  latencyMs: result.latencyMs,
  answer: String(result.answer || '').slice(0, 200),
  error: result.error || null,
}, null, 2));

if (result.ok !== true || !/\\bPONG\\b/i.test(String(result.answer || ''))) {
  process.exitCode = 1;
}
