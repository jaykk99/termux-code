// Display-only classification of provider failures. Never changes routing,
// retry limits, cooldowns, authentication or refusal handling.
export function providerFailureKind(value) {
  const error = String(value ?? '').toLowerCase();
  if (/\b(?:refused the request|policy refusal|safety refusal|content policy)\b/.test(error)) return 'policy refusal';
  if (/\b(?:401|403|unauthorized|forbidden|invalid api key|invalid token|authentication|token rejected)\b/.test(error)) return 'auth/access';
  if (/\b(?:402|429|quota|rate.limit|too many requests|payment required)\b/.test(error)) return 'quota/rate limit';
  // Waiting for a worker is not the same as timing out during inference.
  if (/\b(?:queue|queued|queueing|queuing)\b/.test(error) &&
      /\b(?:timed? out|timeouts?|deadline exceeded|expired)\b/.test(error)) return 'queue timeout';
  if (/\b(?:timed? out|timeout|etimedout|deadline exceeded)\b/.test(error)) return 'timeout';
  if (/\b(?:fetch failed|network error|connection failed|connection refused|econnreset|econnrefused|enotfound|eai_again|socket hang up|dns)\b/.test(error)) return 'network';
  if (/\b(?:502|503|504|500|service unavailable|bad gateway)\b/.test(error)) return 'service error';
  if (/\b(?:empty reply|blank reply|empty response)\b/.test(error)) return 'empty reply';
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
