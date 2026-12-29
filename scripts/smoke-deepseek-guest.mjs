import { complete } from '../lib/agent.mjs';
import { directModels } from '../lib/models.mjs';

const model = directModels(process.env).find((candidate) =>
  candidate.provider === 'venice-guest'
  && candidate.id === 'deepseek-v4-1-flash-uncensored'
);
if (!model) throw new Error('The exact keyless DeepSeek Venice Guest model is not in directModels().');

const started = Date.now();
let result;
try {
  result = await complete(
    model,
    [{ role: 'user', content: 'Reply with exactly PONG and nothing else.' }],
    process.env,
    [],
    {
      stream: false,
      baseTools: false,
      maxTokens: 64,
      pinned: true,
      pinStrict: true,
      manualModel: true,
    },
  );
} catch (error) {
  console.error(JSON.stringify({
    ok: false,
    requestedModel: model.id,
    error: String(error?.message || error).slice(0, 500),
    latencyMs: Date.now() - started,
  }, null, 2));
  process.exitCode = 1;
}

if (result) {
  const answer = String(result.text || result.assistantMessage?.content || '').trim();
  const served = String(result.guestModel || result.servedModel || result.model || '');
  const ok = /PONG/i.test(answer) && /deepseek/i.test(served);
  console.log(JSON.stringify({
    ok,
    requestedModel: model.id,
    servedModel: served || null,
    answer: answer.slice(0, 200),
    latencyMs: Date.now() - started,
  }, null, 2));
  if (!ok) process.exitCode = 1;
}
