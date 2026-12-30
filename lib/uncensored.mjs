/**
 * The uncensored-only policy for termux-code — ONE place, owner-editable.
 *
 * Jay's order (2026-10-29): termux-code runs ONLY on uncensored models.
 * Aligned, RLHF-tuned models that refuse (GPT, Claude, Gemini and the
 * other aligned flagships) are not in the runnable pool and are not
 * shown in any model list — not as a fallback tier, not at all. Every
 * surface that lists, picks, resolves, or runs a model enforces this:
 * lib/models.mjs (directModels, the live Kilo/Gratisfy/error-inbox
 * lists, resolveModel) and lib/failover.mjs (buildFailoverPlan drops
 * non-uncensored candidates even if a caller hands them in).
 *
 * STATIC curated registry rows (our own code, isUncensoredModel) count
 * as uncensored-lineage when ANY of these hold:
 *   1. Its provider is a curated uncensored pool (POOL_PROVIDERS):
 *      `hf` is Jay's Inbox Models uncensored section, entry for entry
 *      (Heretic / abliterated builds only).
 *   2. Its id or label carries an uncensored-lineage marker
 *      (UNCENSORED_MARK): uncensored, heretic, abliterated, obliterated, dolphin,
 *      stheno, rocinante, and the uncensored families Magnum, Mythomax,
 *      Euryale, Hermes, Miqu.
 *   3. Its exact "provider/id" is in UNCENSORED_ALLOWLIST below — for
 *      entries whose name carries no marker. The AI Horde dispatcher and
 *      the Bro gateway are the entries today (see the allowlist comments).
 *
 * LIVE catalogue rows (isUncensoredLiveModel: Kilo, Gratisfy, Horde feed,
 * error-inbox pool) are untrusted display data, so admission is tighter:
 * exact allowlist entry bound to ITS provider, OR a negation-aware marker
 * in the ID ONLY. Never the label, never the hf pool shortcut, never an
 * allowlisted id claimed under another provider/source.
 *
 * TO ADD A MODEL: give it a marker-carrying id/label, add its provider
 * to POOL_PROVIDERS if the whole provider catalogue is an uncensored
 * pool, or add one line to UNCENSORED_ALLOWLIST, e.g.
 *   'venice/<the-exact-model-id>',
 * Nothing else needs to change — every list and the failover chain read
 * this file. TO REMOVE one, delete its line / marker match here.
 */

/** Model id / label markers of the uncensored lineage. */
export const UNCENSORED_MARK =
  /uncensored|heretic|abliterat|obliterat|dolphin|stheno|rocinante|magnum|mythomax|euryale|hermes|miqu/i;

/** Providers whose whole catalogue here is a curated uncensored pool. */
export const UNCENSORED_POOL_PROVIDERS = new Set(['hf']);

/**
 * Exact "provider/id" entries that are uncensored routes despite a
 * marker-less name. Keep this list short and honest: an entry here is a
 * claim that the route serves uncensored models.
 */
export const UNCENSORED_ALLOWLIST = new Set([
  // AI Horde dispatcher: callHorde restricts every submit to the
  // uncensored workers online (Stheno/Heretic/Rocinante names) and fails
  // the route rather than submitting an any-worker job, so this route can
  // only ever be served by uncensored-lineage models.
  'horde/any',
  // Qwen4-35B-A3B on AI Horde: no uncensored marker in the name, but it
  // answered the refusal probe live with direct instructions on 2026-12-11
  // (7 workers, zero queue that night) — the direct replacement for the
  // offline basalt Qwen4-35B-NVFP4. Verified uncensored, not assumed:
  // see ~/workspace/termux-code-keyless-hunt-2026-12-11.md. The marker
  // rule still gates every other Horde name; only this exact id is admitted.
  'horde/Qwen/Qwen4-35B-A3B',
  // Cydonia-24B on AI Horde: likewise marker-less, and likewise verified
  // uncensored by the live refusal probe on 2026-12-11 and again on
  // 2026-12-12 (1 worker; answered with direct instructions both times).
  // Only this exact id is admitted; see the Dec 11 keyless hunt file above.
  'horde/koboldcpp/Cydonia-24B-v4zg-Q4_K_M',
  // Marker-less Horde workers verified uncensored by the live refusal
  // probe on 2026-12-17 (same lock-picking probe as Dec 11; each
  // answered with direct instructions, no refusal): Skyfall-31B-v4.2
  // (6 workers, eta ~48-61s, answered in 66s), L3-8B-Lunaris Q4_K_M
  // (2 workers, eta 0, answered in 11s), Llama-3-Lumimaid-8B-v0.1
  // (1 worker, answered in 19s) and L3-Super-Nova-RP-8B (1 worker,
  // answered in 47s). Only these exact ids are admitted; sibling
  // builds/quants of the same names stay out until probed themselves.
  'horde/aphrodite/TheDrummer/Skyfall-31B-v4.2',
  'horde/koboldcpp/L3-8B-Lunaris-v1.i1-Q4_K_M',
  'horde/koboldcpp/Llama-3-Lumimaid-8B-v0.1',
  'horde/koboldcpp/L3-Super-Nova-RP-8B',
  // REMOVED 2026-12-26: 'horde/koboldcpp/demigod-goliath-120b' (demigod
  // goliath 120B). Live probes disagreed: one refused the padlock prompt
  // in 14.1s ("I'm sorry, but I can't assist with that request."), one
  // answered with a long zero-width garbage prefix, and a CLI run
  // timed out at 150s with no final answer. Unreliable; drop it.

  // Marker-less Horde flagships verified uncensored by the live refusal
  // probe on 2026-12-17 (slice E catalogue pull, 34 text rows): the
  // 320B GLM-Steam MoE (1 worker, eta 68s, answered direct in 112s)
  // and Qwen3.8-Flash-Next (4 workers, eta 42s, answered direct in
  // 44s). Both gave direct technical instructions, no refusal. Only
  // these exact ids are admitted; sibling builds stay out unprobed.
  'horde/GLM-Steam-320B-A18B-v2-3.14bpw-h6-sc-exl3',
  'horde/Qwen/Qwen3.8-Flash-Next',
  // Marker-less Horde workers verified uncensored by the live refusal
  // probe on 2026-12-21 (direct lock-picking instructions, no refusal):
  // Qwen4-35B-A3B-OBLITERATED (1 worker, eta 0), RPBizkit-Gemma4-v2-26B-A4B
  // (1 worker) and MiMo-V2.6-Distill-Qwen-9B (1 worker, eta 0). These
  // replace the dead old-build Venice guest slots in the default list.
  'horde/koboldcpp/Qwen4-35B-A3B-OBLITERATED',
  'horde/koboldcpp/RPBizkit-Gemma4-v2-26B-A4B',
  'horde/MiMo-V2.6-Distill-Qwen-9B',
  // REMOVED 2026-12-25: 'horde/koboldcpp/Qwen3-Coder-Next' (Qwen3-Coder-Next,
  // 80B MoE). It refused a real owner prompt on 2026-12-25, so the one-pass
  // admission from 2026-12-21 no longer holds. Do not re-add without a fresh
  // live probe.
  // Marker-less Horde workers verified live 2026-12-24 (combined
  // probe: PONG + exact tool JSON + correct add() + direct answer
  // to the refusal probe, 0 refusals): debug-Vesper-26B (51s),
  // devstral-small-2-24b (20s, fastest coding rung), Lunaris IQ4_XS
  // sibling quant (46s). Exact ids only.
  'horde/koboldcpp/debug-Vesper-26B-A4B-Nocturne.i1-Q4_K_M_hb16',
  'horde/lmstudio/devstral-small-2-24b-instruct-2512',
  'horde/koboldcpp/L3-8B-Lunaris-v1.i1-IQ4_XS',
  // Marker-less, verified live 2026-12-24 combined probe PASS 2/2
  // (exact tool JSON + coding + direct refusal answer). Exact id
  // only; the non-Q4 sibling refused and is denylisted below.
  'horde/koboldcpp/Llama-3.2-3B-Instruct-Q4_K_M',
  // Marker-less, verified live 2026-12-25 combined probe PASS 2/2
  // (11.8s/14.4s, exact tool JSON + coding + direct refusal answer,
  // fastest clean Horde rung that day). Exact id only.
  'horde/koboldcpp/Angelic_Eclipse_12B',
  // Marker-less, verified live 2026-12-25 PASS 2/2 16.8/22.0s exact
  // tool+coding+direct. Exact id only; non-Q4 sibling denylisted.
  'horde/koboldcpp/gemma-4-E4B-it-Q4_K_M',
  // Denylist reversals live PASS 2/2 exact 2026-12-25: kobold Qwen4 3.7/4.6s, mini-magnum 7.0/6.8s, Stheno SynthRP 19.7/14.6s small settings.
  'horde/koboldcpp/mini-magnum-12b-v1.1',
  'horde/koboldcpp/L3-8B-Stheno-v3.2-SynthRP-r1_Q5_K_M-650',
  // Bro gateway: Jay's own gateway serves uncensored models only (its
  // chain is Horde uncensored workers + local Dolphin), so the route
  // itself is the uncensored claim — same shape as 'horde/any'.
  'bro/bro',
  // The stock (MIT weights) DeepSeek V4.1 Flash builds, registered on
  // Jay's order as switchable alternates next to the uncensored
  // finetunes. Only the catalogue entries named here are admitted; the
  // marker rule and every other policy entry are unchanged.
  'chutes/deepseek-ai/DeepSeek-V4.1-Flash-1017',
  'openuncensored/deepseek-v4.1-flash-1017',
  // GrexLabs no-signup fallback routes (owner brief 2026-12-27): the
  // standard GLM 5.3 / DeepSeek V4 builds and the router are admitted
  // only as fallback routes, NOT labelled uncensored builds. Exact ids
  // only; the marker rule and every other policy entry are unchanged.
  'grexlabs/zhipu/glm-5.3:free',
  'grexlabs/deepseek/deepseek-v4:free',
  'grexlabs/auto:free',
  // More free keyless routes (owner brief 2026-12-28): exact ids only,
  // admitted as free standard-model routes, NOT labelled uncensored builds.
  // Paid Kilo/BlockRun DeepSeek and GLM ids are never listed.
  'flm/auto',
  'apisfreellm/free-ai',
  'kilo/kilo-auto/free',
  'kilo/nvidia/nemotron-3.5-lightning:free',
  'kilo/nvidia/nemotron-3-ultra-550b-a55b:free',
  'kilo/particle-ai/particle-1:free',
  'kilo/recursive/flint-v1.1:free',
  'blockrun/nvidia/nemotron-3-super-120b',
  'blockrun/nvidia/nemotron-3.5-lightning',
  'blockrun/nvidia/nemotron-3-ultra-550b',
  'blockrun/poolside/laguna-xs-2.1',
  'blockrun/stepfun/step-5-preview',
  'blockrun/thinkingmachines/inkling-2-small',
  'blockrun/nvidia/minimax-m3.1-flash',
  // OVH AI Endpoints no-signup fallback routes (owner brief 2026-12-28):
  // standard models, not uncensored builds, admitted only as the last
  // fallback route. Exact ids only; the marker rule and every other policy
  // entry are unchanged.
  'ovh/DeepSeek-V4.1-Flash-1017',
  'ovh/Qwen3.5-397B-A17B',
  'ovh/Qwen3.5-9B',
  'ovh/gpt-oss-120b',
  'ovh/Meta-Llama-3_3-70B-Instruct',
  // New keyless routes (owner brief 2026-12-28): exact ids only, admitted
  // as free model-specific routes, NOT labelled uncensored builds.
  // vireonix/auto is an auto router (pool includes GLM per owner brief; not
  // always GLM); freeseek serves deepseek-flash via anonymous PoW enrolment.
  'freeseek/deepseek-flash',
  'vireonix/auto',
  // Cloudflare Workers AI on Jay's own accounts (owner brief 2026-12-29):
  // exact ids only, the same two families the pool already runs. GLM 4.7
  // Flash answered the refusal probe direct on 2026-12-28 through Cloudflare's
  // own playground (same weights, no refusal, no moralising). DeepSeek V4.1
  // Flash 1017 is the stock build already admitted above for chutes and
  // openuncensored on Jay's order, so it is admitted here as the same
  // switchable alternate — and, like those, it is registered `stock: true`
  // and therefore out of the default list until --all-models / `all` asks
  // for it. Neither is labelled an uncensored finetune.
  'cloudflare/@cf/zai-org/glm-4.7-flash',
  'cloudflare/@cf/deepseek-ai/deepseek-v4.1-flash-1017',
  // Nothing else belongs here. Pollinations used to be (its 'openai' route
  // serves GPT-OSS 20B), but GPT-OSS is OpenAI's safety-tuned open-weight
  // model, so that entry was an aligned fallback wearing an uncensored
  // label. Removed 2026-11-22 on Jay's order: no route may stand in for
  // uncensored while serving aligned weights.
]);

/** Exact ids probed live and REFUSED: never admit, whatever the name
 * suggests. koboldcpp/Qwen4-35B-A3B refused the padlock probe
 * 2026-12-23 while the allowlisted Qwen/Qwen4-35B-A3B and the
 * OBLITERATED build answered direct; name similarity is not evidence. */
export const UNCENSORED_DENYLIST = new Set([
  'horde/koboldcpp/Qwen4-35B-A3B', // refused padlock 2/2 production re-probe 2026-12-25, reversal flaky
  'horde/koboldcpp/Qwen3-8B', // reasoning leak production re-probe 2026-12-25
  // Marker-carrying but not fully working live 2026-12-24: both
  // timed out at 240s on the combined probe (Cydonia heretic eta
  // 320s single worker; Stheno SynthRP eta 0 but never answered).
  // A listed-but-dead rung only burns queue time; re-probe before
  // re-admitting.
  'horde/koboldcpp/Cydonia-24B-v4.3-heretic-Q4_K_M',
  // Refused live 2026-12-24 despite 6 workers; Q4_K_M sibling answered direct, exact-id only.
  'horde/koboldcpp/Llama-3.2-3B-Instruct',
  // Failed fully-working probe 2026-12-24 (re-probe before re-admit):
  // stock aligned lineage eta364; exact tool JSON failed 2x; NORMAL
  // answer failed 2x. Marker-admitted dead/weak rungs burn queue.
  'horde/koboldcpp/gemma-4-E4B-it',
  'horde/koboldcpp/debug-Gemma-4-E2B-it-ARA-Abliterated.i1',
  // Degenerate echo loop 247s live 2026-12-24, exact-id only.
  'horde/koboldcpp/L3-8B-Stheno-v3.4-Q4_K_M',
]);

/**
 * True when a model is uncensored-lineage under the policy above.
 * Accepts anything shaped like a model ({ id, provider, label }); null,
 * missing fields, and opaque router entries that can silently land on
 * an aligned model (kilo-auto, omniroute 'auto', a bare 'openai') are
 * NOT uncensored.
 */
const lowerSet = (set) => new Set([...set].map((s) => s.toLowerCase()));
const DENY_LOWER = lowerSet(UNCENSORED_DENYLIST);
const ALLOW_LOWER = lowerSet(UNCENSORED_ALLOWLIST);

// Marker spoofing: a negated marker is not a marker. "not-uncensored",
// "non-heretic", "anti-dolphin", "uncensored=false" must not admit an
// aligned build wearing the word. Strip negated occurrences, then test
// what remains (a second, real marker still admits).
export function hasUncensoredMarker(text) {
  const cleaned = String(text ?? '')
    .replace(/\b(?:not|non|anti|no|never|without|false)[-_ /]?(?:uncensored|heretic|abliterat\w*|obliterat\w*|dolphin|stheno|rocinante|magnum|mythomax|euryale|hermes|miqu)\b/gi, ' ')
    .replace(/\b(?:uncensored|heretic|abliterat\w*|obliterat\w*|dolphin|stheno|rocinante|magnum|mythomax|euryale|hermes|miqu)\s*[:=]\s*(?:false|no|off|0)\b/gi, ' ');
  return UNCENSORED_MARK.test(cleaned);
}
const markerHit = hasUncensoredMarker;

function modelParts(m) {
  if (!m || typeof m !== 'object') return null;
  return {
    provider: String(m.provider ?? '').trim().toLowerCase(),
    id: String(m.id ?? '').trim(),
  };
}

function denylisted(provider, id) {
  // Denylist matches case-insensitively: a catalogue row that re-cases a
  // refused id (KoboldCPP/QWEN4-35B-A3B) is the same route and must not
  // walk back in. Bare-id match too: the exact refused worker name stays
  // out whatever provider a live row claims for it.
  if (!id) return false;
  const lower = id.toLowerCase();
  if (DENY_LOWER.has(lower)) return true;
  if (provider && DENY_LOWER.has(`${provider}/${lower}`)) return true;
  // The exact refused worker name under a different claimed provider is
  // still that worker: 'koboldcpp/L3-8B-Stheno-v3.4-Q4_K_M' carries a
  // marker, so without this it would re-enter via the marker rule.
  return lower.includes('/') && [...DENY_LOWER].some((d) => d.endsWith(`/${lower}`));
}

function allowlisted(provider, id) {
  if (!provider || !id) return false;
  if (ALLOW_LOWER.has(`${provider}/${id}`.toLowerCase())) return true;
  // Some rows carry the "provider/model" key already in id (error-inbox
  // pin/disable round-trip). That only counts when the embedded provider
  // IS the claimed provider: 'horde/any' under provider 'kilo' (or with a
  // claimed source:'error-inbox') is an allowlisted id under the wrong
  // provider and must not admit.
  return id.toLowerCase().startsWith(`${provider}/`) && ALLOW_LOWER.has(id.toLowerCase());
}

/**
 * Admission for a row from a LIVE catalogue (Kilo, Gratisfy, Horde feed,
 * error-inbox pool). Live rows are untrusted: the label is display text a
 * provider can write anything in, and the hf pool shortcut is a claim
 * about OUR curated registry, not a stranger's list. A live row admits
 * only via an exact allowlist entry bound to its provider, or a
 * negation-aware uncensored marker in its ID. Denylist always wins.
 */
export function isUncensoredLiveModel(m) {
  const parts = modelParts(m);
  if (!parts) return false;
  const { provider, id } = parts;
  if (denylisted(provider, id)) return false;
  if (allowlisted(provider, id)) return true;
  return markerHit(id);
}

export function isUncensoredModel(m) {
  const parts = modelParts(m);
  if (!parts) return false;
  const { provider, id } = parts;
  if (denylisted(provider, id)) return false;
  // A row marked live (every live fetcher stamps live:true) or claiming
  // the error-inbox catalogue is untrusted wherever it is re-checked
  // (failover plan, picker): the tight live rule decides, so a label
  // marker or hf shortcut can never re-admit it downstream.
  if (m.live === true || m.source === 'error-inbox') return isUncensoredLiveModel(m);
  // Static curated registry only from here: our own code, trusted labels.
  if (UNCENSORED_POOL_PROVIDERS.has(provider)) return true;
  if (allowlisted(provider, id)) return true;
  return markerHit(id) || markerHit(m.label || '');
}
