import { proxyFetch } from './proxy.mjs';
import { listModels, directModels, isGuestModel } from './models.mjs';
import { isUncensoredModel } from './failover.mjs';
import { routesUsageJson } from './model-capacity.mjs';
import { allModelRows, defaultModelRows, isAutoUncensoredModel } from './only-two-models.mjs';

/** The gateway is owner-gated: the phone authenticates with the gateway
 * token minted on the deployment's landing page after GitHub sign-in. */
function gatewayHeaders(cfg) {
  return cfg?.gatewayToken ? { Authorization: `Bearer ${cfg.gatewayToken}` } : {};
}

// Free-only mode fails closed on missing price metadata and opaque brokers.
export function freeInferenceModels(models, freeOnly = false) {
  return (Array.isArray(models) ? models : []).filter(m => !freeOnly || (m?.free === true && m.provider !== 'bro'));
}

// Display only configured, explicitly free routes. Availability here is
// catalogue metadata, not a successful live generation or a billing promise.
export function visibleFreePickerModels(models) {
  return freeInferenceModels(models, true).filter(m =>
    !isAutoUncensoredModel(m) && m.available !== false && m.disabled !== true && !m.missingKey);
}

// Default model surface: the two uncensored rows (DeepSeek then GLM) with
// honest today counts, then the auto row (uncensored routes only). `all`
// keeps every visible route reachable for listing and picking, plus auto;
// hidden normal routes stay in the internal pool as failover.
export function modelsListRows(models, { all = false, env = process.env } = {}) {
  const visible = visibleFreePickerModels(models);
  return all ? allModelRows(visible, { env }) : defaultModelRows(visible, { env });
}

// Complete JSON view for `/models --json` and `--list-models --json`:
// every internal route plus the honest uncensored capacity counters.
export async function modelsListJson(models, { env = process.env } = {}) {
  return {
    ok: true,
    scope: 'complete',
    count: Array.isArray(models) ? models.length : 0,
    models: Array.isArray(models) ? models : [],
    capacity: await routesUsageJson({ env }),
  };
}

export async function loadCatalogue(cfg, freeOnly, allModels = false) {
  // Uncensored-only, enforced on the phone too (lib/uncensored.mjs): the
  // gateway's /api/models applies the same filter server-side, but the
  // CLI never trusts a catalogue it is handed — a gateway at any URL
  // could return aligned models, and they must not become pickable or
  // runnable here. Local discovery is filtered at the source already;
  // the extra pass costs nothing.
  const onlyUncensored = (list) => freeInferenceModels(list, freeOnly)
    .filter((m) => allModels || m.stock !== true)
    .filter((m) => !isAutoUncensoredModel(m))
    .filter(isUncensoredModel);
  // Remote gateways can bill or select their own upstream routes.
  if (cfg.gateway && !freeOnly) {
    try {
      const res = await proxyFetch(cfg.gateway.replace(/\/$/, '') + '/api/models', {
        headers: gatewayHeaders(cfg),
        // A dead gateway must not hold startup hostage; local discovery can proceed.
        signal: AbortSignal.timeout(8_000),
      });
      if (res.ok) {
        const data = await res.json();
        // Default /api/models returns two display rows plus the hidden
        // internal failover pool. Keep the pool in the loaded catalogue so
        // normal routes still fail over; display helpers show two rows.
        const shown = onlyUncensored(data.models);
        const hidden = Array.isArray(data.failover) ? onlyUncensored(data.failover) : [];
        const seen = new Set(shown.map((m) => `${m.provider}/${m.id}`));
        const models = [...shown, ...hidden.filter((m) => !seen.has(`${m.provider}/${m.id}`))];
        if (models.length) return models;
      }
    } catch {
      /* fall through to local discovery */
    }
  }
  try {
    const local = await listModels(process.env, { includeStock: allModels });
    if (local.length) return onlyUncensored(local);
  } catch {
    /* ignore */
  }
  return onlyUncensored(directModels(process.env, { includeStock: allModels }));
}

/**
 * REPL lazy startup (Claude-level loop): the live catalogue fetch
 * (Horde workers, gateway, Venice build check) cost ~2.2s before the
 * first prompt could even show. The REPL now seats on the synchronous
 * direct registry, shows the prompt immediately, and refreshes the
 * live catalogue in the background; the first model call (and /model)
 * already awaits a stale refresh, and deterministic lanes never wait
 * on it at all. Pin paths stay eager: a --model typo must fail loudly
 * at startup and a saved /model pick must seat exactly, so those
 * still load the full catalogue first.
 */
export function seedCatalogue(freeOnly, allModels = false) {
  return freeInferenceModels(directModels(process.env, { includeStock: allModels }), freeOnly)
    .filter((m) => allModels || m.stock !== true)
    // Venice guest rows enter only via the live catalogue, which
    // drops rows the Worker build cannot serve. Seeding them here
    // put unverified dead guest rungs in the REPL plan before the
    // background refresh landed (cap ~8/day, pin/last-resort only).
    .filter((m) => !isGuestModel(m))
    .filter(isUncensoredModel);
}

export function shouldLazyCatalogue({ oneShot = false, argsModel = null, savedModelId = null, json = false } = {}) {
  // One-shot stays eager: seed seat has smaller context and broke
  // 100k staged-prompt continuation (CI 2026-12-23). Deterministic
  // money/CC lanes run early before catalogue instead.
  return !oneShot && !json && !argsModel && !savedModelId;
}
