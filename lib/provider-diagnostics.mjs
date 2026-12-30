// Display-only classification of provider failures. Never changes routing,
// retry limits, cooldowns or authentication.
function providerHttpStatus(value) {
  const error = String(value ?? '').trim().slice(0, 300);
  return error.match(/^(?:(?:AI )?Horde\s+|HTTP(?:\/\d(?:\.\d)?)?\s+|upstream\s+|status(?:\s+code)?\s*[:=]?\s*)([45][0-9]{2})\b/i)?.[1]
    ?? error.match(/^([45][0-9]{2})(?=\s|:|$)/)?.[1];
}

export function isHordeIpBlock(value) {
  // Works with direct errors and the gateway's JSON-wrapped upstream error.
  return /\b(?:AI )?Horde\s+403\s+\(TimeoutIP\)/i.test(String(value ?? ''));
}

export function providerFailureKind(value) {
  const error = String(value ?? '').toLowerCase();
  if (isHordeIpBlock(value)) return 'IP access block';
  if (/abliteratedai trial refuses prompts longer than|prompt (?:length gate|too long)|prompt-size gate/i.test(error)) return 'request rejected';
  if (/cloudflare challenge|challenge page|just a moment\.\.\./i.test(error)) return 'Cloudflare challenge';
  if (/\b(?:401|403|unauthorized|forbidden|invalid api key|invalid token|authentication|token rejected)\b/.test(error)) return 'auth/access';
  if (/\b(?:402|429|quota|rate.limit|too many requests|payment required)\b/.test(error)) return 'quota/rate limit';
  // Stall watchdog: a route with no token/tool progress was cancelled and
  // the same step resumes on the next model. This is waitable like a timeout.
  if (/^stalled:|\bno token or tool progress\b|\broute stalled\b/i.test(error)) return 'stalled';
  // Per-route ceiling timeout (audit 485): the ceiling fires with
  // "Route wait limit reached (45s) for ..." and has no "timeout" word;
  // it fell through to "unclassified error" so the route was never
  // parked and the next auto-continue slice hit the same hang again.
  if (/^route wait limit reached|route ceiling timeout/i.test(error)) return 'timeout';
  // One guest call per turn guard is not a cap or a provider outage.
  if (/one guest call per turn|already attempted this turn/i.test(error)) return 'guest call limit';
  // Waiting for a worker is not the same as timing out during inference.
  if (/\b(?:queue|queued|queueing|queuing)\b/.test(error) &&
      /\b(?:timed? out|timeouts?|deadline exceeded|expired)\b/.test(error)) return 'queue timeout';
  if (/\b(?:timed? out|timeout|etimedout|deadline exceeded)\b/.test(error)) return 'timeout';
  if (/\b(?:fetch failed|network error|connection failed|connection refused|econnreset|econnrefused|enotfound|eai_again|socket hang up|dns)\b/.test(error)) return 'network';
  if (/\b(?:502|503|504|500|service unavailable|bad gateway)\b/.test(error)) return 'service error';
  // The chain records every non-answer (blank, or text that only states
  // the model cannot act) as 'unusable reply'; the display kind stays
  // 'empty reply' — the provider returned no usable answer. A Horde job
  // that finished with an empty generation is the same thing.
  if (/\b(?:empty reply|blank reply|empty response|empty generation|truncated generation|unusable reply)\b/.test(error)) return 'empty reply';
  // The chain records a reply whose tool calls were all invalid as
  // 'invalid tool calls' after the correction retry and the walk.
  if (error.includes('invalid tool calls')) return 'invalid tool calls';
  if (error.startsWith('horde: job faulted in the queue')) return 'worker job failed';
  if (error.startsWith('horde: queue rejected the job')) return 'queue rejected';
  if (error.startsWith('horde: job collapsed into repeating')) return 'degenerate reply';
  if (error.startsWith('horde: job finished by replaying the prompt')) return 'prompt replay';
  if (error.startsWith('ai horde: worker status unavailable;')) return 'worker status unavailable';
  if (error.startsWith('ai horde: no uncensored workers online (')) return 'no eligible workers';
  if (error.startsWith('horde: no job id returned')) return 'invalid provider response';
  const status = providerHttpStatus(value);
  if (status?.startsWith('5')) return 'service error';
  if (status?.startsWith('4')) return 'request rejected';
  return 'other';
}

function attemptFailureKind(attempt) {
  const kind = providerFailureKind(attempt.error);
  if (kind !== 'other') return kind;
  const status = attemptHttpStatus(attempt);
  return status ? providerFailureKind(`HTTP ${status}`) : kind;
}

function attemptHttpStatus(attempt) {
  // A gateway may wrap this specific upstream denial in an HTTP 502.
  // Keep the trusted diagnosis and displayed status consistent.
  if (isHordeIpBlock(attempt.error)) return '403';
  const status = Number(attempt.status);
  return Number.isInteger(status) && status >= 400 && status <= 599
    ? String(status)
    : providerHttpStatus(attempt.error);
}

export function providerFailureSummary(attempts) {
  const counts = new Map();
  for (const attempt of Array.isArray(attempts) ? attempts : []) {
    if (!attempt || attempt.ok || attempt.skipped) continue;
    const kind = attemptFailureKind(attempt);
    counts.set(kind, (counts.get(kind) || 0) + 1);
  }
  return [...counts].map(([kind, count]) => kind + ': ' + count).join('; ');
}

// Only known route labels and explicit HTTP codes are printable in the normal
// UI. In particular, never echo a user-entered provider name, URL, or free-form
// upstream payload here.
const PUBLIC_ROUTE_LABELS = new Set([
  'abliteratedai', 'ai21', 'anthropic', 'apiaifree', 'bro', 'cerebras', 'cohere', 'deepinfra', 'deepseek', 'fireworks',
  'blockrun', 'flm', 'apisfreellm', 'freeai', 'gemini', 'google', 'gratisfy', 'grexlabs', 'groq', 'hf', 'horde', 'huggingface', 'inbox', 'kilo',
  'llm7', 'mistral', 'naga', 'ollama', 'openai', 'openrouter', 'ovh', 'pollinations', 'freeseek', 'vireonix',
  'reasoning', 'sambanova', 'together', 'venice', 'venice-guest', 'vercel', 'xai', 'zai',
]);

export function safeProviderFailureLines(attempts) {
  const counts = new Map();
  for (const attempt of Array.isArray(attempts) ? attempts : []) {
    if (!attempt || attempt.ok || attempt.skipped) continue;
    const label = safeFailureLabel(attempt);
    counts.set(label, (counts.get(label) || 0) + 1);
  }
  const entries = [...counts];
  return entries.slice(0, 3).map(([label, count]) => count > 1 ? label + ' ×' + count : label)
    .concat(entries.length > 3 ? ['More failures: see /verbose locally.'] : []);
}


/** Plain display note for a route that rejected the model, an old Worker
 * build, or a spent cap. Display only: never changes routing. */
export function routeRejectionNote(value) {
  const error = String(value ?? '');
  if (/old build|no model list|worker is an old/i.test(error)) return 'worker is an old build';
  if (/unsupported model|model not supported|unknown model|BAD_MODEL|model_not_found|no such model|does not support/i.test(error)) return 'model not supported';
  if (/rate.?limit|too many (?:requests|launches)/i.test(error)) return 'rate-limited';
  if (/capped|daily (?:limit|allowance)|credits? (?:are )?(?:spent|exhausted|used)|out of credits|quota|^HTTP 429\b/i.test(error)) return 'cap reached';
  return null;
}

// Exact documented codes only; never include provider messages or payloads.
const HORDE_BAD_REQUEST_HINTS = new Map([
  ['PromptExceedsContext', 'conversation too long'],
  ['TokenOverflow', 'output exceeds context limit'],
  ['MaintenanceMode', 'Horde is in maintenance'],
]);

export function safeFailureLabel(attempt) {
  let kind = attemptFailureKind(attempt);
  const route = String(attempt.provider ?? '').toLowerCase();
  const provider = PUBLIC_ROUTE_LABELS.has(route) ? route : 'unlabelled route';
  // Keep capped routes visibly capped in the failure list, not merely
  // "quota/rate limit" or "denied access".
  if (/\btrial[_ ]verification\b|\bverification required\b/i.test(String(attempt.error ?? ''))) {
    kind = 'trial verification required';
  } else if (attempt.capped === true || /^capped:|\bcap reached\b/i.test(String(attempt.error ?? ''))) {
    kind = 'cap reached';
  }
  // Keep the established safe labels for quota/rate-limit and other known
  // categories; only widen unclassified/request-rejected errors.
  const rejection = (kind === 'other' || kind === 'request rejected')
    ? routeRejectionNote(attempt.error) : null;
  const status = attemptHttpStatus(attempt);
  const code = route === 'horde' && status === '400'
    ? /^Horde 400 \(([A-Za-z]+)\):/.exec(String(attempt.error ?? ''))?.[1]
    : null;
  const hint = route === 'horde' && status === '404' && /^Horde 404 \(RequestNotFound\):/.test(String(attempt.error ?? ''))
    ? 'queued job no longer exists'
    : HORDE_BAD_REQUEST_HINTS.get(code);
  return provider + ': ' + (hint ?? rejection ?? (kind === 'other' ? 'unclassified error' : kind))
    + (status ? ' (HTTP ' + status + ')' : '');
}

export function safeProviderAttemptLines(attempts) {
  const failed = (Array.isArray(attempts) ? attempts : []).filter(a => a && !a.ok && !a.skipped);
  const lines = failed.slice(0, 12).map((attempt, i) => {
    const ms = attempt.latencyMs;
    const elapsed = Number.isFinite(ms) && ms >= 0 ? ` · ${(ms / 1000).toFixed(1)}s` : '';
    return `${i + 1}. ${safeFailureLabel(attempt)}${elapsed}`;
  });
  if (failed.length > 12) lines.push(`${failed.length - 12} more attempts omitted.`);
  return lines;
}
