/**
 * One source of truth for the Venice guest model catalogue.
 *
 * Every place that lists, labels, defaults to, or resolves a Venice guest
 * model reads this file: lib/models.mjs, lib/venice-two.mjs, lib/agent.mjs,
 * lib/guest.mjs, src/providers.js, the legacy CLI help text and the local
 * runner fallback list. Change the guest catalogue here only.
 */
export const VENICE_GUEST_MODEL_QUOTA =
  '~8 replies/day guest budget; cap parks the route 15 min, no rotation; text tool protocol';

export const VENICE_GUEST_MODEL_DEFS = Object.freeze([
  Object.freeze({
    family: 'glm',
    id: 'olafangensan-glm-4.7-flash-heretic',
    label: 'GLM 4.7 Flash Heretic (Venice guest)',
    ctx: 200_000,
  }),
  Object.freeze({
    family: 'venice',
    id: 'venice-uncensored-1-2',
    label: 'Venice Unrestricted 1.2 (Venice guest)',
    ctx: 200_000,
  }),
  Object.freeze({
    family: 'deepseek',
    id: 'deepseek-v4-1-flash-uncensored',
    label: 'DeepSeek V4.1 Flash Uncensored (Venice guest)',
    ctx: 1_000_000,
  }),
]);

/** The first guest row is the default guest model. */
export const VENICE_GUEST_DEFAULT_MODEL = VENICE_GUEST_MODEL_DEFS[0].id;
export const VENICE_GUEST_MODEL_IDS = Object.freeze(VENICE_GUEST_MODEL_DEFS.map((d) => d.id));
export const VENICE_GUEST_UNRESTRICTED_MODEL =
  VENICE_GUEST_MODEL_DEFS.find((d) => d.family === 'venice').id;
export const VENICE_GUEST_DEEPSEEK_MODEL =
  VENICE_GUEST_MODEL_DEFS.find((d) => d.family === 'deepseek').id;

/**
 * Lowercase a model id and fold the dotted DeepSeek guest spelling to the
 * canonical guest id. Unknown ids pass through unchanged (lowercased).
 */
export function canonicalVeniceGuestModelId(value) {
  const id = String(value ?? '').trim().toLowerCase();
  if (!id || VENICE_GUEST_MODEL_IDS.includes(id)) return id;
  const dashed = id.replace(/\./g, '-');
  return VENICE_GUEST_MODEL_IDS.includes(dashed) ? dashed : id;
}
