/**
 * Adaptive task effort. This is an observable execution policy, not a claim
 * to control a model's inaccessible internal chain of thought.
 *
 * System preferences are selected per user turn, never copied into a global
 * session prompt where they could spill into later unrelated requests.
 */
const COMPLEX = /\b(?:entire|whole|full[- ]stack|end[- ]to[- ]end|multi[- ](?:step|file|module)|many files|multiple files|architecture|migrate|rewrite|integrat(?:e|ion)|refactor|debug|fix all|all tests|production|deploy|research deeply|audit|complex|long[- ]running|autonomous)\b/i;
const CODE = /\b(?:repo|repository|project|code|program|application|app|website|backend|frontend|cli|function|script|module|feature|test|bug)\b/i;
const SIMPLE = /^(?:hi|hello|hey|thanks|thank you|yes|no|ok|okay|what is|define |explain |how do i |where is |list |tell me )/i;

export const EFFORT_MODES = ['auto','fast','balanced','deep'];

/** Structural complex signals: terse wording must not under-classify
 * repo/files/compound work ("fix auth.ts and add tests" is deep). */
export function complexSignals(prompt) {
  const text = String(prompt ?? '');
  const files = [...new Set(text.match(/(?:[\w.-]+\/)*[\w.-]+\.(?:mjs|cjs|js|ts|tsx|jsx|py|rs|go|sql|txt|csv|md|json|html?|css|sh|ya?ml|toml)\b/g) || [])];
  const verbs = [/\b(?:fix|debug|repair)\b/i, /\bexplain\b/i,
    /\b(?:write|create|build|implement|add|generate)\b/i,
    /\b(?:research|investigate|compare|audit|review)\b/i,
    /\b(?:refactor|extract|rename|restructure)\b/i,
    /\b(?:quote|invoice|estimate)\b/i,
    /\b(?:add tests|write tests|run the tests|verify|full suite)\b/i].filter((re) => re.test(text)).length;
  const signals = [];
  if (files.length >= 2) signals.push('multiple-files');
  if (verbs >= 2) signals.push('compound-verbs');
  if (/\b(?:repo|repository|codebase|project)\b/i.test(text)
    && /\b(?:fix|debug|refactor|implement|build|audit)\b/i.test(text)) signals.push('repo-work');
  if (files.some((f) => /(?:spec|requirements|prd|design|brief|rates?)\.(?:md|txt|csv)$/i.test(f))
    && /\b(?:implement|build|quote|write)\b/i.test(text)) signals.push('input-doc-implement');
  if (/\w+\.\w+\.\.|\.\.\w|\{[^}]+,[^}]+\}/.test(text)) signals.push('range');
  if (/\b(?:fix|debug)\b/i.test(text) && /\btests?\b/i.test(text)) signals.push('fix-plus-tests');
  if (/\bexplain\b/i.test(text) && /\bfix\b/i.test(text)) signals.push('explain-plus-fix');
  return signals;
}

export function selectEffort(prompt, preference = 'auto') {
  if (!EFFORT_MODES.includes(preference)) throw new Error('Invalid effort mode');
  if (preference !== 'auto') return preference;
  const message = String(prompt || '').trim();
  if (complexSignals(message).length) return 'deep';
  if (COMPLEX.test(message) && (CODE.test(message) || message.length > 120)) return 'deep';
  if (CODE.test(message) || message.length > 180 || /https?:\/\//.test(message)) return 'balanced';
  if (SIMPLE.test(message) || message.length < 100) return 'fast';
  return 'balanced';
}

export function effortConfig(mode) {
  const configs = {
    fast: { maxAttempts: 4, maxRetryDelayMs: 800, retryBaseMs: 250, transientRetries: 1, emptyRetry: true },
    balanced: { maxAttempts: 6, maxRetryDelayMs: 1500, retryBaseMs: 400, transientRetries: 1, emptyRetry: true },
    deep: { maxAttempts: 9, maxRetryDelayMs: 2500, retryBaseMs: 500, transientRetries: 2, emptyRetry: true },
  };
  return configs[mode] || configs.balanced;
}

export function effortInstruction(mode) {
  switch (mode) {
    case 'fast':
      return '[Execution mode: fast] Reply promptly. Use only the necessary tools. Do not spend a turn announcing a plan. Do not claim unexecuted work is complete.';
    case 'deep':
      return '[Execution mode: deep] Inspect the repository and relevant URLs, break the work into explicit dependent steps, implement all required modules, run checks, repair failures and report concrete evidence. Avoid repeated planning-only responses.';
    default:
      return '[Execution mode: balanced] Inspect relevant files, make a concise plan when useful, implement focused changes, and verify. Prefer acting over lengthy preambles.';
  }
}
