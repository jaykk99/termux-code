/**
 * Honest route capability lines for /model-info and /model.
 * Registry entries that declare tools:false (all text-protocol routes)
 * never claim native function calling.
 */
const TEXT_ONLY_PROVIDERS = new Set(['horde', 'hf', 'inferway', 'venice-guest']);

export function modelNativeTools(model = {}) {
  const provider = String(model?.provider ?? '').trim().toLowerCase();
  if (model?.tools === false) return false;
  if (TEXT_ONLY_PROVIDERS.has(provider)) return false;
  return true;
}

export function modelToolsLine(model = {}) {
  return modelNativeTools(model)
    ? '  Tools: native function calling (where supported by the selected endpoint).'
    : '  Tools: text protocol only, no native function calling. For reliable agent actions choose a tool-capable model.';
}

export function modelChangeNote(model = {}) {
  return modelNativeTools(model)
    ? ''
    : ' — tools via text protocol (experimental; model may ignore calls)';
}

/** Honest free-route order shown by /model-info and the help text. */
export const FREE_ROUTE_ORDER_LINE = 'Free route order: AbliteratedAI uncensored DeepSeek/GLM (when the IP is verified) → Inferway guest → FLM (auto; host-chosen model, answered as NVIDIA Nemotron) → APIsFreeLLM (apisfreellm.com, then api.apiaifree.com) → Kilo free ids (Nemotron/Particle/Flint; paid ids never called) → BlockRun free ids (Nemotron/Laguna/Step/Inkling/MiniMax; paid ids never called) → AI Horde uncensored (GLM Steam low priority, long queue) → GrexLabs standard GLM/DeepSeek fallback → OVH AI Endpoints standard (last fallback). Venice Guest is pin-only last resort. Limits are reported by each provider; free caps reset at 00:00 UTC where the provider reports a UTC day.';

export function modelInfoLines(model = {}) {
  const lines = [
    `Selected: ${model.provider}/${model.id} (${model.source || 'direct'})`,
    modelToolsLine(model),
  ];
  if (model.quota) lines.push(`  Limits (reported by provider): ${String(model.quota).replace(/^reported by provider:\s*/i, '')}`);
  lines.push(`  ${FREE_ROUTE_ORDER_LINE}`);
  lines.push('  Classification: model name/provider allowlist. This is not proof that a hosted model is unfiltered; providers can change routing and models may decline requests.');
  return lines;
}
