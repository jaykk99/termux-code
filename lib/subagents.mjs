/**
 * Named sub-agent context construction.
 *
 * Kept out of bin/ so the isolation contract is testable: a sub-agent gets a
 * NEW message list containing only its system prompt and the one job — never
 * the parent's history — plus its own tool allowlist and model.
 */
import { agentSystemPrompt } from './agents.mjs';

export const DEFAULT_SUBAGENT_NOTE =
  '\n\n## Sub-agent\nYou are a sub-agent working for the main session. Do exactly this one task, ' +
  'do not ask questions, and finish with a short report: what you did, what you found, and ' +
  'anything left undone. Do not call task to start another agent.';

/**
 * @param {object} opts
 * @param {string} opts.baseSystem  the CLI system prompt
 * @param {object|null} opts.agentDef a loaded named agent (or null for generic)
 * @param {string} opts.prompt
 * @param {string} [opts.context]
 * @param {object|null} [opts.model] resolved model for this agent
 * @param {object|null} [opts.parentModel]
 */
export function buildSubagentRun({ baseSystem, agentDef = null, prompt, context = '', model = null, parentModel = null } = {}) {
  const extra = agentDef ? '\n\n' + agentSystemPrompt(agentDef) : DEFAULT_SUBAGENT_NOTE;
  const user = context ? `${prompt}\n\n[context]\n${context}` : prompt;
  return {
    messages: [
      { role: 'system', content: String(baseSystem ?? '') + extra },
      { role: 'user', content: user },
    ],
    allowedTools: agentDef ? (agentDef.tools ?? null) : null,
    agentName: agentDef?.name ?? null,
    model: model || parentModel || null,
  };
}

/**
 * Resolve an agent's `model:` string against this session's models.
 * Exact id/label first, then a case-insensitive substring, else the parent.
 */
export function resolveAgentModel(name, models = [], fallback = null) {
  if (!name) return fallback;
  const q = String(name).trim().toLowerCase();
  if (!q) return fallback;
  const list = Array.isArray(models) ? models : [];
  const id = (m) => String(m?.id ?? '').toLowerCase();
  const label = (m) => String(m?.label ?? '').toLowerCase();
  return (
    list.find((m) => id(m) === q) ||
    list.find((m) => label(m) === q) ||
    list.find((m) => id(m).includes(q) || label(m).includes(q)) ||
    fallback
  );
}
