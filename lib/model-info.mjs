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
