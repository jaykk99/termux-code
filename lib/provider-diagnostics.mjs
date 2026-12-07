// Display-only classification of provider failures. Never changes routing,
// retry limits, cooldowns, authentication or refusal handling.
export function providerFailureKind(value) {
  const error = String(value ?? '').toLowerCase();
  if (/\b(?:refused the request|policy refusal|safety refusal|content policy)\b/.test(error)) return 'provider declined';
  if (/\b(?:401|403|unauthorized|forbidden|invalid api key|invalid token|authentication|token rejected)\b/.test(error)) return 'auth/access';
  if (/\b(?:402|429|quota|rate.limit|too many requests|payment required)\b/.test(error)) return 'quota/rate limit';
  // Waiting for a worker is not the same as timing out during inference.
  if (/\b(?:queue|queued|queueing|queuing)\b/.test(error) &&
      /\b(?:timed? out|timeouts?|deadline exceeded|expired)\b/.test(error)) return 'queue timeout';
  if (/\b(?:timed? out|timeout|etimedout|deadline exceeded)\b/.test(error)) return 'timeout';
  if (/\b(?:fetch failed|network error|connection failed|connection refused|econnreset|econnrefused|enotfound|eai_again|socket hang up|dns)\b/.test(error)) return 'network';
  if (/\b(?:502|503|504|500|service unavailable|bad gateway)\b/.test(error)) return 'service error';
  if (/\b(?:empty reply|blank reply|empty response)\b/.test(error)) return 'empty reply';
  if (error.startsWith('horde: job faulted in the queue')) return 'worker job failed';
  if (error.startsWith('horde: job finished by replaying the prompt')) return 'prompt replay';
  if (error.startsWith('ai horde: worker status unavailable;')) return 'worker status unavailable';
  if (error.startsWith('ai horde: no uncensored workers online (')) return 'no eligible workers';
  return 'other';
}

export function providerFailureSummary(attempts) {
  const counts = new Map();
  for (const attempt of Array.isArray(attempts) ? attempts : []) {
    if (!attempt || attempt.ok || attempt.skipped) continue;
    const kind = providerFailureKind(attempt?.error);
    counts.set(kind, (counts.get(kind) || 0) + 1);
  }
  return [...counts].map(([kind, count]) => kind + ': ' + count).join('; ');
}

// Only known route labels and explicit HTTP codes are printable in the normal
// UI. In particular, never echo a user-entered provider name, URL, or free-form
// upstream payload here.
const PUBLIC_ROUTE_LABELS = new Set([
  'ai21', 'anthropic', 'bro', 'cerebras', 'cohere', 'deepinfra', 'deepseek', 'fireworks',
  'gemini', 'google', 'gratisfy', 'groq', 'hf', 'horde', 'huggingface', 'inbox', 'kilo',
  'llm7', 'mistral', 'naga', 'ollama', 'openai', 'openrouter', 'pollinations',
  'reasoning', 'sambanova', 'together', 'venice', 'vercel', 'xai', 'zai',
]);

export function safeProviderFailureLines(attempts) {
  const counts = new Map();
  for (const attempt of Array.isArray(attempts) ? attempts : []) {
    if (!attempt || attempt.ok || attempt.skipped) continue;
    const kind = providerFailureKind(attempt.error);
    const route = String(attempt.provider ?? '').toLowerCase();
    const provider = PUBLIC_ROUTE_LABELS.has(route) ? route : 'unlabelled route';
    const error = String(attempt.error ?? '').trim().slice(0, 300);
    const status = error.match(/^(?:HTTP(?:\/\d(?:\.\d)?)?\s+|upstream\s+|status(?:\s+code)?\s*[:=]?\s*)([45][0-9]{2})\b/i)?.[1]
      ?? error.match(/^([45][0-9]{2})(?=\s|:|$)/)?.[1];
    const label = provider + ': ' + (kind === 'other' ? 'unclassified error' : kind)
      + (status ? ' (HTTP ' + status + ')' : '');
    counts.set(label, (counts.get(label) || 0) + 1);
  }
  const entries = [...counts];
  return entries.slice(0, 3).map(([label, count]) => count > 1 ? label + ' ×' + count : label)
    .concat(entries.length > 3 ? ['More failures: see /verbose locally.'] : []);
}
