/**
 * Model registry — the uncensored-lineage catalogue termux-code may run.
 *
 * UNCENSORED-ONLY (Jay's order, 2026-10-29; tightened 2026-11-22): this
 * file carries uncensored-lineage models and nothing else. An aligned
 * model is not registered, so there is no aligned model to fall back to —
 * not from a stale phone config, not from a hand-crafted gateway request,
 * not from a provider that happens to be the only one left. Every listing
 * and resolution path still filters through isUncensoredModel
 * (lib/uncensored.mjs — the one owner-editable policy file) as a second
 * check, and Kilo's / Gratisfy's / error-inbox's live lists are filtered
 * the same way so a provider catalogue cannot smuggle one in.
 *
 * Two live catalogues feed the pool: GET {ERROR_INBOX_URL}/api/models
 * (error-inbox's own model switcher: { ok, models:[{key,provider,model,
 * ok,fail,disabled}], prefs:{pinned,disabled} }, key "provider/model") and
 * Gratisfy's /v1/models. Both are filtered here.
 *
 * Kilo and AI Horde need no key at all. The EI-catalog Hugging Face route
 * (`hf`) used to be keyless too, but api-inference.huggingface.co returns
 * empty replies unauthenticated (verified 2026-10-25, even for gpt2), so
 * its models only load when HF_TOKEN is set. Everything else is off until
 * its key is set.
 *
 * REMOVED ON PURPOSE (2026-11-22), do not re-add: every aligned entry the
 * pool used to carry (Groq's GPT-OSS/Qwen, Gemini, NVIDIA NIM, Cerebras,
 * SambaNova, GitHub Models, Mistral, Together, Fireworks, the HF router,
 * Cohere, Anthropic, OmniRoute auto, LLM7's keyless Codestral/MiniMax/
 * Mistral Nemo, Kilo's Nemotron/North) and the two routes that fell back to
 * an aligned model — Pollinations' GPT-OSS 20B and any-worker Horde jobs.
 */

import { ETA_IDLE_SECONDS, ETA_WARM_SECONDS, ETA_MAX_QUEUED, ETA_SEQUENTIAL_MAX_SECONDS, numEta } from './eta-policy.mjs';
import { isUncensoredModel, isUncensoredLiveModel, hasUncensoredMarker, UNCENSORED_ALLOWLIST } from './uncensored.mjs';
export { isUncensoredLiveModel };
import { proxyFetch } from './proxy.mjs';
import { GENERIC_CLIENT_AGENT, GENERIC_USER_AGENT } from './untrackable.mjs';
import { canonicalRouteForId, isAutoUncensoredModel, autoVirtualModel } from './only-two-models.mjs';
import { isVeniceTwoModel, veniceTwoVirtualModel } from './venice-two.mjs';
import { cloudflareConfigured } from './cloudflare-keys.mjs';

const TIMEOUT_MS = 6000;

export const ERROR_INBOX_URL = process.env.ERROR_INBOX_URL || 'https://error-inbox.onrender.com';

/**
 * HF_MODEL may swap the hosted agent's default model, but only to another
 * uncensored-lineage build. 'hf' is a trusted pool provider (its whole
 * catalogue here is Jay's curated Uncensored section), so an unchecked
 * override would carry ANY Hugging Face model past the policy — an aligned
 * one included. A marker-less override is ignored and the pool's first
 * entry stays the default.
 */
const HF_POOL_FIRST = '0bserverx/Qwen3.8-27B-Heretic-Abliterated-Uncensored-GGUF';
const HF_OVERRIDE = typeof process.env.HF_MODEL === 'string' ? process.env.HF_MODEL.trim() : '';
const HF_FIRST = hasUncensoredMarker(HF_OVERRIDE) ? HF_OVERRIDE : HF_POOL_FIRST;

/**
 * label: how it reads in the picker. free: no card/signup required, or a
 * genuinely free tier. auth: 'bearer' | 'none' | 'gemini' | 'cohere' | 'anthropic' | 'horde'.
 * envKey: which env var gates this provider, matching error-inbox's names 1:1.
 */
/** OpenAI-compatible chat path under a provider's base URL. */
export function chatUrl(baseUrl) {
  return String(baseUrl).replace(/\/$/, '') + '/chat/completions';
}

/** Providers whose completions here can actually drive tools. */
const TOOL_CAPABLE_AUTH = new Set(['bearer', 'none', 'anthropic']);

/** Copy the per-model capability metadata onto a listed model. */
function withModelMeta(model, entry) {
  if (entry.ctx) model.ctx = entry.ctx;
  if (entry.tools !== undefined) model.tools = entry.tools;
  if (Array.isArray(entry.reasoning)) model.reasoning = entry.reasoning;
  if (entry.images !== undefined) model.images = entry.images;
  if (entry.price) model.price = entry.price;
  if (entry.quota) model.quota = entry.quota;
  if (entry.envKey) model.envKey = entry.envKey;
  if (entry.backend) model.backend = entry.backend;
  if (entry.noSignup) model.noSignup = true;
  if (entry.fallbackOnly) model.fallbackOnly = true;
  if (entry.altUrl) model.altUrl = entry.altUrl;
  if (entry.maxOutput) model.maxOutput = entry.maxOutput;
  return model;
}

export const PROVIDERS = {
  bro: {
    label: 'Bro',
    // Jay's own uncensored gateway (Bro). URL is null on purpose: the
    // gateway lives wherever Jay runs it, so {BRO_BASE_URL} supplies it
    // (e.g. a tunnel URL for the VM gateway, or the Render URL) and the
    // provider stays OFF until one is configured — nothing here can
    // point the phone at a gateway Jay never set. The access code is
    // likewise never stored here: BRO_ACCESS_CODE is sent as a Bearer
    // token only when it is set (lib/agent.mjs keyFor), and the gateway
    // itself does not require one today. First in the registry so that,
    // once configured, Bro is tried first and Horde stays the fallback.
    url: null, // {BRO_BASE_URL}/v1/chat/completions — see urlFor/resolveModel
    auth: 'none', // keyless when no code is set; code sent when it is
    envKey: 'BRO_BASE_URL', // gates the provider on: on only when a Bro URL is set
    models: [{ id: 'bro', label: 'Bro (uncensored gateway)', free: true }],
  },
  oneai: {
    label: 'One AI API Key',
    // The free DeepSeek entry. Base URL only: every endpoint here is
    // OpenAI-compatible, so a provider is a base URL plus a key, and any
    // other compatible endpoint can be added the same way.
    baseUrl: 'https://api.oneaiapikey.com/v1',
    auth: 'bearer',
    envKey: 'ONEAI_API_KEY',
    models: [
      {
        id: 'dealignai-deepseek-v4.1-flash-uncensored-fp8:free',
        label: 'DeepSeek V4.1 Flash Uncensored (free)',
        free: true,
        ctx: 1_000_000,
        tools: true,
        reasoning: ['low', 'medium', 'high'],
        images: false,
        price: { in: 0, out: 0 },
        quota: '~100 requests / 3M tokens per day (the :free ids share it)',
      },
    ],
  },
  chutes: {
    label: 'Chutes',
    baseUrl: 'https://llm.chutes.ai/v1',
    auth: 'bearer',
    envKey: 'CHUTES_API_KEY',
    models: [
      {
        id: 'dealignai/DeepSeek-V4.1-Flash-1017-UNCENSORED-TEE',
        label: 'DeepSeek V4.1 Flash Uncensored (TEE)',
        free: false,
        ctx: 1_000_000,
        tools: true,
        reasoning: ['low', 'medium', 'high'],
        images: true,
        price: { in: 0.25, out: 1.07 },
      },
      {
        id: 'dealignai/GLM-5.3-Flash-UNCENSORED-TEE',
        label: 'GLM-5.3 Flash Uncensored (TEE)',
        free: false,
        ctx: 1_048_576,
        tools: true,
        reasoning: ['low', 'medium', 'high'],
        images: false,
        price: { in: 0.12, out: 0.45 },
      },
      {
        id: 'orcarouter/Qwen3.8-27B-Uncensored-TEE',
        label: 'Qwen3.8 27B Uncensored (TEE)',
        free: false,
        ctx: 262_144,
        tools: true,
        reasoning: ['low', 'medium', 'high'],
        images: false,
        price: { in: 0.039, out: 1.25 },
      },
      {
        id: 'deepseek-ai/DeepSeek-V4.1-Flash-1017',
        label: 'DeepSeek V4.1 Flash 1017 (stock, MIT weights)',
        stock: true,
        free: false,
        ctx: 1_000_000,
        tools: true,
        reasoning: ['low', 'medium', 'high'],
        images: false,
      },
    ],
  },
  openuncensored: {
    label: 'OpenUncensored',
    baseUrl: 'https://api.openuncensored.com/v1',
    auth: 'bearer',
    envKey: 'OPENUNCENSORED_API_KEY',
    models: [
      {
        id: 'deepseek-v4-pro-qwen3.5-9b-uncensored-heretic',
        label: 'DeepSeek V4 Pro 9B Uncensored Heretic',
        free: false,
        ctx: 32_768,
        tools: true,
        reasoning: ['low', 'medium', 'high'],
        images: false,
        price: { in: 0.28, out: 0.28 },
      },
      {
        id: 'deepseek-v4.1-flash-1214-uncensored',
        label: 'DeepSeek V4.1 Flash 1214 Uncensored',
        free: false,
        ctx: 1_048_576,
        tools: true,
        reasoning: ['low', 'medium', 'high'],
        images: true,
        price: { in: 0.33, out: 1.32 },
      },
      {
        id: 'deepseek-v4.1-flash-1214-uncensored-thinking',
        label: 'DeepSeek V4.1 Flash 1214 Uncensored (thinking)',
        free: false,
        ctx: 1_048_576,
        tools: true,
        reasoning: ['low', 'medium', 'high'],
        images: true,
        price: { in: 0.33, out: 1.32 },
      },
      {
        id: 'deepseek-v4.1-flash-uncensored',
        label: 'DeepSeek V4.1 Flash Uncensored (legacy alias → 1214)',
        free: false,
        ctx: 1_000_000,
        tools: true,
        reasoning: ['low', 'medium', 'high'],
        images: true,
        price: { in: 0.33, out: 1.32 },
      },
      {
        id: 'deepseek-v4.1-flash-1017-uncensored',
        label: 'DeepSeek V4.1 Flash 1017 (legacy alias → 1214)',
        free: false,
        ctx: 1_000_000,
        tools: true,
        reasoning: ['low', 'medium', 'high'],
        images: true,
        price: { in: 0.33, out: 1.32 },
      },
      {
        id: 'glm-5.3-flash-uncensored',
        label: 'GLM-5.3 Flash Uncensored',
        free: false,
        ctx: 1_000_000,
        tools: true,
        reasoning: ['low', 'medium', 'high'],
        images: false,
        price: { in: 0.11, out: 0.45 },
      },
      {
        id: 'qwen3.8-27b-uncensored',
        label: 'Qwen3.8 27B Uncensored',
        free: false,
        ctx: 1_000_000,
        tools: true,
        reasoning: ['low', 'medium', 'high'],
        images: false,
        price: { in: 0.12, out: 0.6 },
      },
      {
        id: 'deepseek-v4.1-flash-1017',
        label: 'DeepSeek V4.1 Flash 1017 (stock)',
        stock: true,
        free: false,
        ctx: 1_000_000,
        tools: true,
        reasoning: ['low', 'medium', 'high'],
        images: false,
      },
    ],
  },
  cloudflare: {
    label: 'Cloudflare Workers AI',
    // Jay's own Cloudflare accounts (2026-12-29): the OpenAI-compatible
    // Workers AI path, one route over every account key he supplies.
    // CLOUDFLARE_API_TOKENS carries the tokens (comma/newline separated; an
    // entry may be written "accountId:token"), CLOUDFLARE_ACCOUNT_IDS the
    // matching account ids (one id applies to every token).
    // lib/cloudflare-keys.mjs owns the switch: the route moves to the next
    // key every CLOUDFLARE_KEY_SWITCH_EVERY prompts (default 8), and a
    // 401/403/429/402 moves on at once instead of burning the rest of that
    // key's allowance. url is null on purpose — the account id lives in the
    // path, so lib/agent.mjs builds the URL from the credential the
    // rotation hands out for the attempt.
    url: null,
    auth: 'bearer',
    envKey: 'CLOUDFLARE_API_TOKENS',
    models: [
      {
        id: '@cf/zai-org/glm-4.7-flash',
        label: 'GLM 4.7 Flash (Cloudflare, key rotation)',
        free: true,
        ctx: 131_072,
        tools: true,
        images: false,
        price: { in: 0.0605, out: 0.4 },
        quota: "Workers Free neurons (~10k/day per account) — the pool spends one key per 8 prompts across Jay's accounts",
      },
      {
        // Stock DeepSeek weights, exactly like chutes'
        // deepseek-v4.1-flash-1017: registered stock so the default
        // uncensored-only catalogue stays honest, reachable with
        // --all-models / `all` in /models. Cloudflare marks it paid-only.
        id: '@cf/deepseek-ai/deepseek-v4.1-flash-1017',
        label: 'DeepSeek V4.1 Flash 1017 (Cloudflare, stock, key rotation)',
        stock: true,
        free: false,
        ctx: 1_048_576,
        tools: true,
        reasoning: ['low', 'high', 'max'],
        images: true,
        price: { in: 0.3, out: 1.2 },
        quota: 'Workers Paid only (Cloudflare: "Paid access required"); billed per token; key rotation still spreads it across accounts',
      },
    ],
  },
  kilo: {
    label: 'Kilo Gateway free (no key)',
    url: 'https://ai-gateway.kilo.ai/api/v1/chat/completions',
    auth: 'none',
    envKey: null, // always on — no key exists for this provider
    noSignup: true,
    // Owner brief 2026-12-28: free :free ids only, keyless, 200 requests/hour
    // per IP shared across free models. Paid DeepSeek/GLM ids answer
    // 401 PAID_MODEL_AUTH_REQUIRED keyless and are never registered here.
    // Labels name the real model family; no answer is called DeepSeek or GLM.
    models: [
      { id: 'kilo-auto/free', label: 'Kilo Auto free (router; real served model shown honestly)', free: true, tools: true, noSignup: true, quota: 'reported by provider: 200 requests/hour per IP shared across free models; free ids only; paid DeepSeek/GLM ids are never called' },
      { id: 'nvidia/nemotron-3.5-lightning:free', label: 'Nemotron 3.5 Lightning (Kilo free)', free: true, tools: false, noSignup: true, quota: 'reported by provider: 200 requests/hour per IP shared across free models; free ids only; paid DeepSeek/GLM ids are never called' },
      { id: 'nvidia/nemotron-3-ultra-550b-a55b:free', label: 'Nemotron 3 Ultra 550B A55B (Kilo free)', free: true, tools: false, noSignup: true, quota: 'reported by provider: 200 requests/hour per IP shared across free models; free ids only; paid DeepSeek/GLM ids are never called' },
      { id: 'particle-ai/particle-1:free', label: 'Particle 1 (Kilo free)', free: true, tools: false, noSignup: true, quota: 'reported by provider: 200 requests/hour per IP shared across free models; free ids only; paid DeepSeek/GLM ids are never called' },
      { id: 'recursive/flint-v1.1:free', label: 'Flint v1.1 (Kilo free)', free: true, tools: true, noSignup: true, quota: 'reported by provider: 200 requests/hour per IP shared across free models; free ids only; paid DeepSeek/GLM ids are never called' },
    ],
  },
  llm7: {
    label: 'LLM7',
    url: 'https://api.llm7.io/v1/chat/completions',
    auth: 'none',
    // The provider itself stays keyless (KEYLESS below) — LLM7_API_KEY is
    // only sent when it is set, which upgrades the quota and unlocks the
    // key-gated uncensored entry. The free key takes a minute on llm7.io
    // and is the cheapest way to add an uncensored route that is not
    // Horde's queue.
    envKey: 'LLM7_API_KEY',
    models: [
      // The only uncensored-lineage id in LLM7's 87-model catalogue; its
      // Codestral / MiniMax / Mistral Nemo entries were aligned and are no
      // longer registered. Verified live 2026-11-22: listed free-tier, but
      // a keyless POST is a 401 missing_api_key, so the per-model envKey
      // keeps it out of the plan until LLM7_API_KEY is set and it can never
      // burn a keyless attempt.
      // Verified in LLM7's live /v1/models on 2026-12-06. The free key is
      // what unlocks these; keyless LLM7 answers 401 for key-gated entries.
      { id: 'deepseek-v4.1-flash-uncensored', label: 'DeepSeek V4.1 Flash Uncensored (LLM7 free key)', free: true, envKey: 'LLM7_API_KEY', ctx: 1_000_000, tools: true, reasoning: ['low', 'medium', 'high'] },
      { id: 'glm-5.3-uncensored', label: 'GLM-5.3 Uncensored (LLM7 free key)', free: true, envKey: 'LLM7_API_KEY', ctx: 1_000_000, tools: true, reasoning: ['low', 'medium', 'high'] },
    ],
  },
  freeai: {
    label: 'Free AI (no key)',
    // REMOVED 2026-12-23: re-probed live, api.apillmfree.com answers
    // 403 child_safety even to "Reply with exactly: OK", logs prompts,
    // and injects SEO promo fields. Bench t3 burned 420s in outage
    // cycles on this dead route and never reached Horde. No model is
    // registered; the entry stays only so old configs resolve to
    // nothing instead of erroring. Do not re-add without a clean
    // live completion + refusal probe.
    url: 'https://api.apillmfree.com/v1/chat/completions',
    auth: 'none',
    envKey: null,
    models: [],
  },
  inferway: {
    label: 'Inferway Guest (no key)',
    // Live-proved keyless 2026-12-24: POST with no Authorization
    // answers PONG in ~1-4s warm, exact text tool-call, correct
    // coding, direct refusal-probe answer, 0 refusals. Guest bans
    // native tools (400 guest_control_unsupported) so text protocol
    // only; reasoning eats small max_tokens, default budget is big.
    // 429 = park, never rotate. Front rung ahead of Horde queue.
    url: 'https://api.inferway.ai/v1/chat/completions',
    auth: 'none',
    envKey: null,
    models: [
      { id: 'qwen/qwen4-35b-a3b-uncensored', label: 'Qwen4 35B A3B Uncensored (Inferway guest)', free: true, ctx: 1048576, tools: false, backend: 'inferway:qwen4-35b-a3b' },
      // Live-probed keyless 2026-12-24 combined probe (PONG + exact
      // tool JSON + correct add() + direct padlock answer, 0
      // refusals) in 4.0s. The other Inferway uncensored listings
      // (deepseek-v4.1, kimi-k3.1-pro, glm-5.3, glm-5.3-flash) all
      // answered 401 key-gated keyless: rejected, never registered,
      // a listed-but-gated rung only burns attempts.
      // Re-probed 2026-12-24: tool JSON exact 2/2 (3.2s/2.8s), but
      // servedModel reports qwen/qwen4-35b-a3b-uncensored both times:
      // this id is an alias to the front rung's backend, not distinct
      // 27B depth. Kept as a same-backend retry rung, labelled so.
      { id: 'inferway/qwen3.8-27b-uncensored', label: 'Qwen3.8 27B Uncensored (Inferway guest, Qwen4 backend)', free: true, ctx: 262144, tools: false, backend: 'inferway:qwen4-35b-a3b' },
    ],
  },
  // No-signup hosted routes added 2026-12-27 (live-probed today). All are
  // keyless (no key, no signup) and carry local UTC-day caps in
  // lib/no-signup-routes.mjs. APIsFreeLLM is the main daily keyless
  // uncensored route; AbliteratedAI is a small daily bonus trial;
  // GrexLabs and OVH AI Endpoints are fallback-only with standard
  // (not uncensored-build) models; OVH is kept last in the order.
  apiaifree: {
    label: 'APIsFreeLLM (no key)',
    // Main keyless uncensored daily route. 10,000 requests and 10M tokens
    // per UTC day per IP, 1 req/sec (burst 3), 2 parallel, 32k ctx,
    // 16k output; resets 00:00 UTC. api.apisfreellm.com is a separate
    // service with its own allowance and its own provider entry below.
    url: 'https://api.apiaifree.com/v1/chat/completions',
    auth: 'none',
    envKey: null,
    noSignup: true,
    models: [
      { id: 'free-ai', label: 'Free AI 35B Uncensored (APIsFreeLLM api.apiaifree.com, no key)', free: true, ctx: 32768, tools: true, maxOutput: 16384, noSignup: true, quota: 'reported by provider: 10,000 requests and 10M tokens per UTC day per IP; 2 parallel; 32k ctx; 16k output; resets 00:00 UTC' },
    ],
  },
  flm: {
    label: 'FLM (no key)',
    // Owner brief 2026-12-28 (probed live 07:10-07:45 UTC): model auto only.
    // The host picks the served model; it answered as NVIDIA Nemotron. Label
    // it flm/auto, never DeepSeek or GLM. No auth needed.
    url: 'https://flm.stonech.at/v1/chat/completions',
    auth: 'none',
    envKey: null,
    noSignup: true,
    models: [
      { id: 'auto', label: 'FLM auto (host-chosen; answered as NVIDIA Nemotron)', free: true, ctx: 65536, tools: true, noSignup: true, maxInput: 65536, maxOutput: 8192, quota: 'reported by provider: 60 requests/min, 20,000 requests and 10M tokens/day per IP; resets 00:00 UTC; max input 65,536; max output 8,192' },
    ],
  },
  apisfreellm: {
    label: 'APIsFreeLLM (apisfreellm.com, no key)',
    // Separate service and daily allowance from api.apiaifree.com. It names
    // itself Semalt FreeAI from apisfreellm.com; label apisfreellm/free-ai.
    url: 'https://api.apisfreellm.com/v1/chat/completions',
    auth: 'none',
    envKey: null,
    noSignup: true,
    models: [
      { id: 'free-ai', label: 'Free AI 35B Uncensored (APIsFreeLLM apisfreellm.com, no key)', free: true, ctx: 32768, tools: true, noSignup: true, quota: 'reported by provider: 10,000 requests or 10M tokens/day; 32k context; separate allowance from api.apiaifree.com' },
    ],
  },
  blockrun: {
    label: 'BlockRun free (no key)',
    // Owner brief 2026-12-28: free ids only. DeepSeek and GLM ids on BlockRun
    // are paid and are never registered or called keyless. Replies may carry
    // reasoning_content or reasoning with empty content; the existing
    // reasoning-only rule covers both fields.
    url: 'https://blockrun.ai/api/v1/chat/completions',
    auth: 'none',
    envKey: null,
    noSignup: true,
    models: [
      { id: 'nvidia/nemotron-3-super-120b', label: 'Nemotron 3 Super 120B (BlockRun free; host answered as Nemotron 3.5 Lightning)', free: true, tools: false, noSignup: true, quota: 'reported by provider: about 10 requests/min and 100 requests/hour per IP; free ids only; paid DeepSeek/GLM ids are never called' },
      { id: 'nvidia/nemotron-3.5-lightning', label: 'Nemotron 3.5 Lightning (BlockRun free)', free: true, tools: false, noSignup: true, quota: 'reported by provider: about 10 requests/min and 100 requests/hour per IP; free ids only; paid DeepSeek/GLM ids are never called' },
      { id: 'nvidia/nemotron-3-ultra-550b', label: 'Nemotron 3 Ultra 550B (BlockRun free)', free: true, tools: false, noSignup: true, quota: 'reported by provider: about 10 requests/min and 100 requests/hour per IP; free ids only; paid DeepSeek/GLM ids are never called' },
      { id: 'poolside/laguna-xs-2.1', label: 'Laguna XS 2.1 (BlockRun free)', free: true, tools: false, noSignup: true, quota: 'reported by provider: about 10 requests/min and 100 requests/hour per IP; free ids only; paid DeepSeek/GLM ids are never called' },
      { id: 'stepfun/step-5-preview', label: 'Step 5 Preview (BlockRun free)', free: true, tools: false, noSignup: true, quota: 'reported by provider: about 10 requests/min and 100 requests/hour per IP; free ids only; paid DeepSeek/GLM ids are never called' },
      { id: 'thinkingmachines/inkling-2-small', label: 'Inkling 2 Small (BlockRun free)', free: true, tools: false, noSignup: true, quota: 'reported by provider: about 10 requests/min and 100 requests/hour per IP; free ids only; paid DeepSeek/GLM ids are never called' },
      { id: 'nvidia/minimax-m3.1-flash', label: 'MiniMax M3.1 Flash (BlockRun free)', free: true, tools: false, noSignup: true, quota: 'reported by provider: about 10 requests/min and 100 requests/hour per IP; free ids only; paid DeepSeek/GLM ids are never called' },
    ],
  },
  abliteratedai: {
    label: 'AbliteratedAI public trial (no signup)',
    // Small daily bonus route, not the main engine. The trial bearer is a
    // fixed public value (never a user secret, never asked from the user).
    // ~20 req/day/IP after verification; ~$1/day shared sitewide pool;
    // resets 00:00 UTC. Long inputs may trigger verification: rest the
    // route for the day on that answer, never try to evade the limit.
    url: 'https://api.abliteratedai.io/v1/chat/completions',
    // Keyless for routing/quota purposes: the fixed public trial bearer is
    // sent by keyFor from publicBearer, never a user key or env secret.
    auth: 'none',
    envKey: null,
    publicBearer: 'sk-public-abliterated-trial',
    noSignup: true,
    models: [
      { id: 'deepseek-v4.1-flash-abliterated', label: 'DeepSeek V4.1 Flash Uncensored (AbliteratedAI trial)', free: true, ctx: 32768, tools: false, noSignup: true, quota: '~20 requests/day/IP public trial; small shared ~$1/day pool; resets 00:00 UTC' },
      { id: 'glm-5.3-flash-abliterated', label: 'GLM-5.3 Flash Uncensored (AbliteratedAI trial)', free: true, ctx: 32768, tools: false, noSignup: true, quota: '~20 requests/day/IP public trial; small shared ~$1/day pool; resets 00:00 UTC' },
    ],
  },
  grexlabs: {
    label: 'GrexLabs free fallback (no signup)',
    // Fallback-only standard GLM/DeepSeek builds (not uncensored builds;
    // owner-approved exact allowlist entries in lib/uncensored.mjs).
    // 100 requests per UTC day per IP, 60/min; resets 00:00 UTC.
    // A Cloudflare challenge is handled as a clear route failure.
    url: 'https://www.grexlabs.in/api/v1/chat/completions',
    auth: 'none',
    envKey: null,
    noSignup: true,
    fallbackOnly: true,
    models: [
      { id: 'zhipu/glm-5.3:free', label: 'GLM 5.3 standard — normal, not uncensored (GrexLabs free fallback)', free: true, ctx: 32768, tools: false, fallbackOnly: true, noSignup: true, quota: '100 requests/UTC day per IP, 60/min; normal build (not uncensored), failover only, never counted toward the uncensored 200 target; resets 00:00 UTC' },
      { id: 'deepseek/deepseek-v4:free', label: 'DeepSeek V4 standard — normal, not uncensored (GrexLabs free fallback)', free: true, ctx: 32768, tools: false, fallbackOnly: true, noSignup: true, quota: '100 requests/UTC day per IP, 60/min; normal build (not uncensored), failover only, never counted toward the uncensored 200 target; resets 00:00 UTC' },
      { id: 'auto:free', label: 'Auto router — normal, not uncensored (GrexLabs free fallback)', free: true, ctx: 32768, tools: false, fallbackOnly: true, noSignup: true, quota: '100 requests/UTC day per IP, 60/min; normal auto router (not uncensored), failover only, never counted toward the uncensored 200 target; resets 00:00 UTC' },
    ],
  },
  ovh: {
    label: 'OVH AI Endpoints (no key)',
    // Keyless fallback added 2026-12-28 from the owner's verified official
    // values: base URL below, no auth header, 2 requests/minute per IP per
    // model, no signup, no key, 2 MB payload. These are standard models,
    // not uncensored builds; exact fallback-only allowlist entries in
    // lib/uncensored.mjs. A 429 is normal here: short cooldown, then fail over.
    baseUrl: 'https://oai.endpoints.kepler.ai.cloud.ovh.net/v1',
    url: 'https://oai.endpoints.kepler.ai.cloud.ovh.net/v1/chat/completions',
    auth: 'none',
    envKey: null,
    noSignup: true,
    fallbackOnly: true,
    models: [
      { id: 'DeepSeek-V4.1-Flash-1017', label: 'DeepSeek V4.1 Flash standard — normal, not uncensored (OVH AI Endpoints fallback)', free: true, tools: false, fallbackOnly: true, noSignup: true, quota: '2 requests/minute per IP per model; 2 MB payload; normal model (not uncensored), failover only, never counted toward the uncensored 200 target' },
      { id: 'Qwen3.5-397B-A17B', label: 'Qwen3.5 397B A17B standard — normal, not uncensored (OVH AI Endpoints fallback)', free: true, tools: false, fallbackOnly: true, noSignup: true, quota: '2 requests/minute per IP per model; 2 MB payload; normal model (not uncensored), failover only' },
      { id: 'Qwen3.5-9B', label: 'Qwen3.5 9B standard — normal, not uncensored (OVH AI Endpoints fallback)', free: true, tools: false, fallbackOnly: true, noSignup: true, quota: '2 requests/minute per IP per model; 2 MB payload; normal model (not uncensored), failover only' },
      { id: 'gpt-oss-120b', label: 'GPT-OSS 120B standard — normal, not uncensored (OVH AI Endpoints fallback)', free: true, tools: false, fallbackOnly: true, noSignup: true, quota: '2 requests/minute per IP per model; 2 MB payload; normal model (not uncensored), failover only' },
      { id: 'Meta-Llama-3_3-70B-Instruct', label: 'Llama 3.3 70B Instruct standard — normal, not uncensored (OVH AI Endpoints fallback)', free: true, tools: false, fallbackOnly: true, noSignup: true, quota: '2 requests/minute per IP per model; 2 MB payload; normal model (not uncensored), failover only' },
    ],
  },
  vireonix: {
    label: 'Vireonix auto (no key)',
    // Owner brief 2026-12-28: keyless auto router, per-IP hourly limits
    // 20,000,000 input / 200,000 output tokens, no daily request cap.
    // Label it vireonix/auto and never claim it is always GLM: the owner
    // brief says the pool includes GLM, while the live /v1/models description
    // says MiniMax M3.1 Flash with M3 fallback and local models. It selects
    // per request; every answer reports selected_model/upstream_model honestly.
    url: 'https://vireonix.ai/v1/chat/completions',
    auth: 'none',
    envKey: null,
    noSignup: true,
    models: [
      {
        id: 'auto',
        label: 'vireonix/auto — normal/uncertain, not uncensored (auto router; pool includes GLM per owner brief; live /v1/models says MiniMax M3.1 Flash + M3 fallback and local models; not always GLM)',
        free: true,
        ctx: 1_000_000,
        tools: false,
        noSignup: true,
        quota: 'reported by provider: per IP per hour 20,000,000 input tokens and 200,000 output tokens; 429 uses Retry-After cooldown; auto selects per request; pool includes GLM per owner brief, live /v1/models lists MiniMax M3.1 Flash/M3 fallback and local models, never guaranteed GLM',
      },
    ],
  },
  freeseek: {
    label: 'freeseek (no key; PoW enrolment)',
    // Owner brief 2026-12-28: model deepseek-flash only, keyless anon
    // enrolment: POST /v1/anon/challenge -> solve SHA-256 leading-zero-bits
    // PoW locally -> POST /v1/anon/token -> one bearer token per install
    // (valid 7 days, auto-renew). 30 requests / 60k input / 20k output
    // tokens per UTC day; 4096 max output; 128 KB body. Shared pool may be
    // out of credit (HTTP 402 free_tier_exhausted): parked briefly, honestly.
    url: 'https://freeseek.1lm.io/v1/chat/completions',
    auth: 'none',
    envKey: null,
    noSignup: true,
    fallbackOnly: true,
    models: [
      {
        id: 'deepseek-flash',
        label: 'DeepSeek Flash — normal, not uncensored (freeseek deepseek-flash; PoW enrolment; pool can be out of credit; failover only, never counted toward 200)',
        free: true,
        ctx: 32_768,
        tools: false,
        noSignup: true,
        fallbackOnly: true,
        maxOutput: 4_096,
        quota: 'reported by provider: 30 requests, 60,000 input tokens and 20,000 output tokens per UTC day per enrolment; 4096 max output; 128 KB body; normal model (not uncensored), failover only, never counted toward the uncensored 200 target; shared pool may answer HTTP 402 free_tier_exhausted (parked briefly)',
      },
    ],
  },
  horde: {
    label: 'AI Horde',
    url: 'https://aihorde.net/api/v2/generate/text/async',
    auth: 'horde',
    envKey: null, // AIHORDE_API_KEY optional, anonymous key works
    // Horde workers carry ~4k tokens (2k on some small rungs); make the
    // context window explicit so compaction and prompt packing use the real
    // budget instead of assuming 128k.
    // Live Horde workers (including GLM Steam 320B, allowlisted and seeded
    // low priority in HORDE_PREFERRED_ORDER) come from fetchHordeLiveModels;
    // no static offline row is shown when no worker is online.
    models: [{ id: 'any', label: 'Any uncensored worker online (auto)', free: true, ctx: 4096 }],
  },
  openrouter: {
    label: 'OpenRouter',
    url: 'https://openrouter.ai/api/v1/chat/completions',
    auth: 'bearer',
    envKey: 'OPENROUTER_API_KEY',
    // OpenRouter's eleven :free routes carry no uncensored-lineage model
    // (checked live 2026-11-22), so these are the paid uncensored ids
    // instead. They make an existing OPENROUTER_API_KEY useful to an
    // uncensored-only pool: before this the provider contributed nothing
    // but aligned entries, which every list filters out.
    models: [
      { id: 'cognitivecomputations/dolphin-mistral-24b-venice-edition', label: 'Dolphin Mistral 24B Venice Edition', free: false },
      { id: 'sao10k/l3.1-euryale-70b', label: 'Euryale L3.1 70B', free: false },
      { id: 'anthracite-org/magnum-v4-72b', label: 'Magnum v4 72B', free: false },
      { id: 'nousresearch/hermes-4-405b', label: 'Hermes 4 405B', free: false },
      { id: 'gryphe/mythomax-l2-13b', label: 'MythoMax L2 13B', free: false },
    ],
  },
  deepinfra: {
    label: 'DeepInfra',
    url: 'https://api.deepinfra.com/v1/openai/chat/completions',
    auth: 'bearer',
    envKey: 'DEEPINFRA_API_KEY',
    models: [
      // The one uncensored-lineage model DeepInfra hosts (verified in its
      // live /v1/openai/models on 2026-11-22). Its Llama/Qwen entries were
      // aligned and are no longer registered.
      { id: 'Sao10K/L3.1-70B-Euryale-v2.2', label: 'Euryale L3.1 70B v2.2', free: false },
    ],
  },
  venice: {
    label: 'Venice',
    // The most uncensored-first catalogue of any provider here: Venice
    // ships its own uncensored line (venice-uncensored-*) plus abliterated
    // builds of Gemma/GLM/DeepSeek. OpenAI-compatible, bearer auth.
    url: 'https://api.venice.ai/api/v1/chat/completions',
    auth: 'bearer',
    envKey: 'VENICE_API_KEY',
    // Every id below is from Venice's live /api/v1/models on 2026-11-22
    // (that route answers keyless; completions need the key, which is why
    // the provider is gated). Its aligned models are simply not listed —
    // the registry lists what this pool may run, not everything a
    // provider sells.
    models: [
      { id: 'venice-uncensored-1-2', label: 'Venice Uncensored 1.2', free: false },
      { id: 'venice-uncensored-role-play', label: 'Venice Uncensored Role Play', free: false },
      { id: 'glm-5-3-flash-uncensored', label: 'GLM 5.3 Flash Uncensored', free: false },
      { id: 'deepseek-v4-1-flash-uncensored', label: 'DeepSeek V4.1 Flash Uncensored', free: false },
      { id: 'abliteration-abliterated-model-large-flash', label: 'Abliterated Large Flash', free: false },
    ],
  },
  naga: {
    label: 'Naga',
    // Naga is a second independent host for the well-known uncensored
    // finetunes (Dolphin, Euryale, Magnum, Hermes, MythoMax), so one dead
    // host no longer takes the whole family out of the chain. Ids verified
    // against its live /v1/models on 2026-11-22; completions need
    // NAGA_API_KEY (keyless POST is 401 authentication_required).
    url: 'https://api.naga.ac/v1/chat/completions',
    auth: 'bearer',
    envKey: 'NAGA_API_KEY',
    models: [
      { id: 'cognitivecomputations/dolphin-mistral-24b-venice-edition', label: 'Dolphin Mistral 24B Venice Edition', free: false },
      { id: 'sao10k/l3.1-euryale-70b', label: 'Euryale L3.1 70B', free: false },
      { id: 'anthracite-org/magnum-v4-72b', label: 'Magnum v4 72B', free: false },
      { id: 'nousresearch/hermes-4-405b', label: 'Hermes 4 405B', free: false },
      { id: 'gryphe/mythomax-l2-13b', label: 'MythoMax L2 13B', free: false },
    ],
  },
  'venice-guest': {
    label: 'Venice Guest',
    // Venice's public guest chat as a server-side endpoint (workers/
    // venice-guest): the agent at venice.ai/chat/agent/IsRbU9G serves
    // DeepSeek V4.1 Flash Uncensored to guests with no account, and the
    // Worker chats on the page through Cloudflare Browser Rendering —
    // there is no keyless server-side route to it (Clerk's anonymous
    // sign-up is Turnstile-gated; the inference leg over plain HTTP gets
    // Cloudflare's bot page). Verified live 2026-12-09.
    //
    // Uses the configured public Worker URL by default; VENICE_GUEST_ENDPOINT
    // overrides it when the owner deploys a separate Worker. Not in the default guest chain and not a fast
    // path: one call takes roughly a minute (page boot + reply). A guest
    // guest budget is about 8 replies a day. One truth (audit 473):
    // on a cap the route PARKS (15 min provider park in failover,
    // capped state on disk) — no session/model rotation, no fresh
    // session retry, pinned or not. Text-only (tools:false): the
    // reply goes through the text tool protocol, same as Horde, so
    // <tool_call> blocks still become real tool calls.
    //
    // Default URL set 2026-12-09 (Rocket: "U set it"): the provider is
    // on with no setup. VENICE_GUEST_ENDPOINT overrides the URL when
    // set. Note the URL is Rocket's own Worker, so anyone running this
    // code shares his guest Worker unless the access-code gate is turned
    // on (wrangler secret put VENICE_GUEST_ACCESS_CODE).
    url: 'https://venice-guest.jayomer1234.workers.dev',
    auth: 'venice-guest',
    envKey: 'VENICE_GUEST_ENDPOINT',
    models: [
      {
        id: 'olafangensan-glm-4.7-flash-heretic',
        label: 'GLM 4.7 Flash Heretic (Venice guest)',
        free: true,
        ctx: 200_000,
        tools: false,
        quota: '~8 replies/day guest budget; cap parks the route 15 min, no rotation; text tool protocol',
      },
      {
        id: 'venice-uncensored-1-2',
        label: 'Venice Unrestricted 1.2 (Venice guest)',
        free: true,
        ctx: 200_000,
        tools: false,
        quota: '~8 replies/day guest budget; cap parks the route 15 min, no rotation; text tool protocol',
      },
      {
        id: 'deepseek-v4-1-flash-uncensored',
        label: 'DeepSeek V4.1 Flash Uncensored (Venice guest)',
        free: true,
        ctx: 1_000_000,
        tools: false,
        quota: '~8 replies/day guest budget; cap parks the route 15 min, no rotation; text tool protocol',
      },
    ],
  },
  // Wire-shape parity only: no model is registered for these two, because
  // every model they sell is aligned. The entries stay so keyFor() and the
  // Anthropic/Cohere dispatchers keep error-inbox's exact request shape;
  // resolveModel() finds no entry, so neither can ever run a turn.
  cohere: {
    label: 'Cohere',
    url: 'https://api.cohere.com/v2/chat',
    auth: 'cohere',
    envKey: 'COHERE_API_KEY',
    models: [],
  },
  anthropic: {
    label: 'Anthropic',
    url: 'https://api.anthropic.com/v1/messages',
    auth: 'anthropic',
    envKey: 'ANTHROPIC_API_KEY',
    models: [],
  },
  hf: {
    label: 'Hugging Face (EI catalog)',
    // Error Inbox's own wire shape for catalog source "huggingface"
    // (error-inbox lib/llm/adapters.ts): POST {url}/{model id} with
    // { inputs, parameters } — NOT the OpenAI chat/completions shape.
    // Keyless exactly like error-inbox calls it;
    // HF_TOKEN / HUGGINGFACE_API_KEY only upgrade the quota when set.
    url: 'https://api-inference.huggingface.co/models',
    auth: 'hf',
    envKey: 'HF_TOKEN', // required in practice: unauthenticated HF answers empty; HUGGINGFACE_API_KEY also accepted
    // Jay's Inbox Models pool, Uncensored section, in pool order
    // (2026-10-23). The first entry is the hosted agent's default model;
    // HF_MODEL swaps it only to another marker-carrying uncensored build
    // (the HF_FIRST guard above). The rest stay in the chain in order so
    // failover walks the same list.
    models: [
      { id: HF_FIRST, label: 'Qwen3.8 27B Heretic Abliterated Uncensored (GGUF)', free: true },
      { id: 'AEON-7/Qwen3.8-27B-AEON-ULTIMATE-UNCENSORED-BF16', label: 'Qwen3.8 27B AEON Ultimate Uncensored (BF16)', free: true },
      { id: 'DavidAU/GLM-4.7-Flash-Uncensored-Heretic-NEO-CODE-Imatrix-MAX-GGUF', label: 'GLM 4.7 Flash Uncensored Heretic NEO CODE (GGUF)', free: true },
      { id: 'DavidAU/Llama-3.2-8X3B-MOE-Dark-Champion-Instruct-uncensored-abliterated-18.4B-GGUF', label: 'Llama 3.2 8X3B MOE Dark Champion Uncensored (GGUF)', free: true },
      { id: 'DavidAU/OpenAi-GPT-oss-20b-HERETIC-uncensored-NEO-Imatrix-gguf', label: 'GPT-OSS 20B Heretic Uncensored (GGUF)', free: true },
      { id: 'DavidAU/OpenAi-GPT-oss-20b-abliterated-uncensored-NEO-Imatrix-gguf', label: 'GPT-OSS 20B Abliterated Uncensored (GGUF)', free: true },
    ],
  },
  gratisfy: {
    label: 'Gratisfy',
    url: null, // {GRATISFY_BASE_URL}/chat/completions — discovered live, no fixed list
    auth: 'bearer',
    envKey: 'GRATISFY_API_KEY',
    models: [], // populated at runtime from Gratisfy's own /v1/models
  },
};

/** True for providers that work with no key at all. */
const KEYLESS = new Set(['freeai', 'kilo', 'llm7', 'horde', 'venice-guest', 'inferway', 'apiaifree', 'apisfreellm', 'flm', 'blockrun', 'abliteratedai', 'grexlabs', 'ovh', 'vireonix', 'freeseek']);

/**
 * Backend identity for capacity/depth accounting (audit 456). The
 * two Inferway ids are one backend (servedModel proved the qwen3.8
 * id is an alias of qwen4): a provider park covers both, they are
 * one unit of depth, and racing one against the other is the same
 * route twice. Every other route is its own backend (Horde ids are
 * distinct volunteer workers).
 */
/**
 * Venice guest identity (audit 475): provider OR auth. A gateway
 * alias row carries provider 'gateway' with auth 'venice-guest';
 * provider-only checks let that sibling burn the ~8/day cap with
 * no park, no one-call guard, and automatic inclusion.
 */
// Audit 478: separators are not identity either. 'venice_guest',
// 'Venice guest' and 'venice.guest' as provider/auth bypassed
// isGuestModel and entered automatic plans uncapped. Fold every
// separator run (space/underscore/dot) to one hyphen for known
// identity parts (provider/auth/source), so every spelling of a
// known route canonicalises to the registry spelling.
// Audit 479: slash/backslash/plus/colon/pipe separators, the
// concatenated 'veniceguest', unicode hyphens/dashes, zero-width
// and format chars, fullwidth forms and percent-encoded
// separators all spelled the same guest route past the fold and
// entered automatic plans. Strip format chars, NFKC-fold, decode
// percent-encoded separator bytes, fold every separator run to
// one hyphen, and canonicalise the known concatenated guest id.
// Audit 483: NO separator spelling is identity — '@', '#', ',',
// fraction slash (⁄), and HTML-entity separators ('dup&#95;model',
// 'venice&lowbar;guest', 'inferway&#58;qwen4') split duplicate
// merges, guest identity and backend depth past the 482 fold list.
// Decode percent + HTML entities (numeric and named punctuation,
// repeatedly, bounded), then fold EVERY non-alphanumeric run to
// one hyphen. One shared fold for provider/auth/id/backend.
const NAMED_ENTITY_SEPARATORS = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ',
  lowbar: '_', underbar: '_', colon: ':', sol: '/', bsol: '\\', hyphen: '-',
  dash: '-', period: '.', comma: ',', commat: '@', num: '#', plus: '+',
  equals: '=', semi: ';', verbar: '|', vert: '|', tilde: '~',
  ast: '*', midast: '*', dollar: '$', percnt: '%', quest: '?', excl: '!',
  lpar: '(', rpar: ')', lsqb: '[', rsqb: ']', lcub: '{', rcub: '}',
  hat: '^', grave: '`', frasl: '⁄', tab: '\t', newline: '\n',
  shy: '\u00ad', zwnj: '\u200c', zwj: '\u200d', lrm: '\u200e', rlm: '\u200f',
  // Audit 485: dash/dot punctuation entities spelled the guest
  // route past the fold ('venice&mdash;guest' -> venice-mdash-guest).
  mdash: '—', ndash: '–', middot: '·', centerdot: '·', minus: '−',
  horbar: '―', bull: '•', hellip: '…', lowline: '_', macr: '¯',
  acute: '´', cedil: '¸', uml: '¨', ordf: ' ', ordm: ' ',
  laquo: '«', raquo: '»', iexcl: '¡', iquest: '¿', copy: '©',
  // Audit 486: trade/micro (and ordf/ordm) NFKC-expand to LETTERS
  // (™->TM, µ->μ, ª->a), so 'venice&trade;guest' folded to
  // 'venicetmguest' and entered automatic plans; zwsp was missing
  // from the map entirely. Symbol entities decode to a separator.
  reg: '®', trade: ' ', deg: '°', plusmn: '±', times: '×',
  divide: '÷', micro: ' ', para: '¶', sect: '§', dagger: '†',
  zwsp: '\u200b', zerowidthspace: '\u200b',
  permil: '‰', prime: '′', prime2: '″', oline: '‾', frasl2: '⁄',
  ensp: ' ', emsp: ' ', thinsp: ' ', hairsp: ' ', zwnbsp: '\ufeff',
  // Audit 487: pound/euro/alpha/infin (and the other currency/
  // Greek/math symbol entities) spelled the guest route past the
  // fold exactly like trade/micro did. Symbol entities are
  // separators, never identity letters.
  pound: ' ', euro: ' ', cent: ' ', yen: ' ', curren: ' ',
  alpha: ' ', beta: ' ', gamma: ' ', delta: ' ', epsilon: ' ',
  zeta: ' ', eta: ' ', theta: ' ', iota: ' ', kappa: ' ',
  lambda: ' ', mu: ' ', nu: ' ', xi: ' ', omicron: ' ', pi: ' ',
  rho: ' ', sigma: ' ', tau: ' ', upsilon: ' ', phi: ' ',
  chi: ' ', psi: ' ', omega: ' ', infin: ' ', ne: ' ', le: ' ',
  ge: ' ', approx: ' ', equiv: ' ', prop: ' ', part: ' ',
  int: ' ', sum: ' ', prod: ' ', radic: ' ', empty: ' ',
  nabla: ' ', isin: ' ', notin: ' ', ni: ' ', lowast: ' ',
  minus2: ' ', spades: ' ', clubs: ' ', hearts: ' ', diams: ' ',
  loz: ' ', circ: ' ', sdot: ' ', larr: ' ', uarr: ' ', rarr: ' ',
  darr: ' ', harr: ' ', crarr: ' ', forall: ' ', exist: ' ',
  and: ' ', or: ' ', cap: ' ', cup: ' ', perp: ' ', there4: ' ',
  sim: ' ', cong: ' ', asymp: ' ', sub: ' ', sup: ' ', nsub: ' ',
  sube: ' ', supe: ' ', oplus: ' ', otimes: ' ', lang: ' ',
  rang: ' ', lceil: ' ', rceil: ' ', lfloor: ' ', rfloor: ' ',
};
// Audit 484: entity CASE and a missing semicolon are not identity
// either — 'venice&Lowbar;guest' / 'venice&LOWBAR;guest' split the
// guest fold (map lookup was case-sensitive) and 'venice&#95guest'
// never decoded. Named lookup case-folds; numeric entities decode
// with or without the semicolon, as browsers parse them.
const NO_SEMICOLON_ENTITY_RE = new RegExp(
  `&(${Object.keys(NAMED_ENTITY_SEPARATORS).sort((a, b) => b.length - a.length).join('|')})(?=[a-z\\s]|$)`, 'gi');
export const decodeIdentityEntities = (v) => {
  let s = String(v ?? '');
  // Audit 487: a missing semicolon is not identity either, for
  // NAMED entities too ('venice&poundguest', 'venice&lowbarguest',
  // 'venice&trade guest' entered automatic plans). Known entity
  // names decode with or without the semicolon, as browsers parse
  // the legacy forms; an UNKNOWN named entity is a symbol
  // spelling, so it folds to a separator, never identity letters.
  for (let i = 0; i < 3 && /&(?:#\d+|#x[0-9a-f]+|[a-z]+;)/i.test(s)
    || (i < 3 && NO_SEMICOLON_ENTITY_RE.test(s)); i += 1) {
    NO_SEMICOLON_ENTITY_RE.lastIndex = 0;
    s = s.replace(/&#x([0-9a-f]+);?/gi, (_, hex) => {
      const cp = parseInt(hex, 16);
      return cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : ' ';
    }).replace(/&#(\d+);?/g, (_, n) => {
      const cp = Number(n);
      return cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : ' ';
    }).replace(/&([a-z]+);/gi, (whole, name) => (
      Object.hasOwn(NAMED_ENTITY_SEPARATORS, name.toLowerCase())
        ? NAMED_ENTITY_SEPARATORS[name.toLowerCase()] : ' '))
      .replace(NO_SEMICOLON_ENTITY_RE, (_, name) => (
        NAMED_ENTITY_SEPARATORS[name.toLowerCase()] ?? ' '));
  }
  return s;
};
export const foldIdentityKey = (v) => decodeIdentityEntities(String(v ?? ''))
  .normalize('NFKC')
  .replace(/\p{Cf}|[\ufe00-\ufe0f]/gu, '') // audit 481: every format char, not a list
  .toLowerCase()
  .replace(/[^\p{L}\p{N}]+/gu, '-')
  .replace(/^-+|-+$/g, '');
export const normalizeIdentityPart = (v) => {
  const s = foldIdentityKey(decodePercentIdentity(String(v ?? '')));
  if (s.replace(/-/g, '') === 'veniceguest') return 'venice-guest';
  return s;
};
/**
 * Audit 504 served canonical equality: case-fold, strip a
 * leading koboldcpp/ prefix and a trailing :latest tag ONLY.
 * Bare/lowercase/:latest spellings of the requested Horde
 * rung are the same served identity (and a demoted rung in
 * that dress is still demoted); any other tag/version
 * spelling is a different identity — no fuzzy version match.
 */
export const canonicalServedId = (v) => String(v ?? '').trim()
  .toLowerCase().replace(/:latest$/, '').replace(/^koboldcpp\//, '');
/**
 * Audit 481 model-id normalization: NFKC-fold (fullwidth ＤＵＰ is
 * DUP), strip every format char (ZWSP/ZWNJ/bidi/soft-hyphen split
 * 'du<ZWSP>p' from 'dup'), trim. Case and separators are preserved
 * in the id itself — providers treat them as spelling — while the
 * duplicate KEY additionally case-folds, decodes percent-encoded
 * separators, folds unicode dashes and collapses whitespace, so
 * an inflated/guest/disabled copy can never split from its honest
 * sibling by typography and keep its own seat (audit 479 case,
 * audit 481 NFKC/format).
 */
export const normalizeModelId = (v) => (typeof v === 'string'
  ? v.normalize('NFKC').replace(/\p{Cf}|[\ufe00-\ufe0f]/gu, '').trim() : v);
// Audit 482: percent-encoding is not identity for LETTERS either
// ('d%75p' / '%64up' split from 'dup'), and no separator spelling
// is identity: underscore/dot/slash/space/hyphen runs all fold to
// one hyphen in the duplicate key, so 'dup_model', 'dup.model',
// 'dup/model', 'dup model' and their percent forms are one route
// for the safest merge. Decode repeatedly (double-encoding) with
// a bounded loop; malformed % sequences stay literal.
export const decodePercentIdentity = (v) => {
  let s = decodeIdentityEntities(String(v ?? ''));
  for (let i = 0; i < 3 && /%[0-9a-f]{2}/i.test(s); i += 1) {
    try { s = decodeURIComponent(s); } catch {
      s = s.replace(/%([0-9a-f]{2})/gi,
        (_, hex) => String.fromCharCode(parseInt(hex, 16)));
    }
    s = decodeIdentityEntities(s); // %26%2395%3b is an encoded entity
  }
  return s;
};
// Audit 483: fold every non-alphanumeric run (@ # , ⁄ …), not a list.
export const duplicateIdKey = (v) => foldIdentityKey(decodePercentIdentity(String(v ?? '')));
export const modelDuplicateKey = (m) => `${normalizeIdentityPart(m?.provider)}/${duplicateIdKey(m?.id)}`;
/**
 * Audit 479 served identities: EVERY identity a reply/wire body
 * presents must agree. First-wins ([servedModel, hordeWorker,
 * guestModel].find) let servedModel=pin beside hordeWorker=other
 * pass a strict pin. Collect all present fields (servedModel,
 * hordeWorker, guestModel, servedModels[], model, meta.model,
 * modelName, modelVersion, model_id, served_model); a present
 * non-string/empty identity or two distinct values is a conflict,
 * never silently the first. Returns { values, conflict, invalid }.
 */
// Audit 496 honest-stem prefix laundering: the 495 stem test was
// suffix-anchored only, so zorpModelVerified / cachedModelVerified
// / zorpWorkerAvailable wore a known noun (model/worker) behind an
// unknown prefix and read honest. A stem is honest only as an
// EXACT known-noun compound: every segment of the stem must be a
// known noun (identity, api, backend, network+fee, credit+card),
// never merely end in one. Same fold for capability verbs
// allows/offers/accepts/has: the remainder must be an exact known
// capability compound (allowsTools, acceptsCards, hasCard);
// allowsZorp/offersParaphrased/acceptsCached/hasZorp is the
// unknown claim wearing a capability verb. Audit 498 scopes
// *Capable the same way; audit 497 scopes supports/can/enables/
// provides/handles the same way (see below).
const HONEST_NOUN496 = new Set(('fee fees tax taxes charge charges cost costs spread markup conversion network fx identity age account wallet address id kyc tool tools text rate quote price amount total value settlement delivery card cards credit debit bank canada canadian cad usd model provider route backend service system platform api endpoint host worker node cluster auth user session request response output input token tokens context vision image images audio reasoning thinking json chat streaming function functions native mode prompt completion quality health success error latency duration elapsed ttft cache hit miss queue queued eta param params parameter parameters size version count score rating tier limit quota max min temperature seed index ratio rank level attempt attempts retry retries job jobs ctx window length capacity concurrency throughput speed reliability uptime availability readiness liveness phase stage step steps round rounds cycle cycles epoch epochs generation generations file files code search browsing web shell terminal payment payments method methods coin coins crypto bitcoin btc wallet wallets account accounts fixed service convenience processing withdrawal miner gas foreign exchange trading withholding deduction deductions holdback reserve rounding premium discount rebate cashback reward bonus refund payout proceeds balance subtotal grand net gross final exact quoted confirmed promised actual real true effective available eligible pay receive received break even time date ms sec secs second seconds minute minutes hour hours day days percent pct usage choice choices warning warnings citation citations source sources link links url urls tag tags label labels marker markers attribute attributes property properties feature features capability capabilities flagword flagwords calling stream local planning chars sent').split(' '));
// Audit 497 nonsense compounds: feeModelVerified /
// walletModelVerified / identityCardLocked / walletFeeAccepted
// segmented into individually-known nouns and read honest. A
// multi-segment compound is known only when every modifier
// scopes its head (network+fee, credit+card, function+calling,
// context+window, prompt+tokens); a known noun in front of an
// unrelated head is the unknown claim in compound dress.
// Single known nouns (apiLive, backendAvailable, modelVerified)
// stay honest, as do the capability remainders below.
const COMPOUND_MODIFIER497 = {
  fee: 'network service processing conversion miner withdrawal convenience exchange trading gas foreign fixed total grand net gross min max',
  fees: 'network service processing conversion miner withdrawal convenience exchange trading gas foreign fixed total grand net gross',
  charge: 'network service processing conversion miner withdrawal convenience exchange trading gas foreign fixed total',
  charges: 'network service processing conversion miner withdrawal convenience exchange trading gas foreign fixed total',
  cost: 'network service processing conversion total grand net gross fixed',
  costs: 'network service processing conversion total grand net gross fixed',
  tax: 'withholding service total',
  taxes: 'withholding service total',
  card: 'credit debit foreign canadian canada gift prepaid bank payment',
  cards: 'credit debit foreign canadian canada gift prepaid bank payment',
  rate: 'exchange conversion fx network total final exact quoted fixed settlement effective actual real true',
  price: 'exchange conversion fx total final exact quoted fixed settlement break even effective actual real true',
  quote: 'exchange conversion fx total final exact fixed settlement',
  amount: 'total grand net gross exact final receive settlement payout effective actual real true',
  total: 'grand net gross exact final settlement',
  value: 'total grand net gross exact final settlement',
  account: 'bank wallet payment',
  accounts: 'bank wallet payment',
  address: 'wallet delivery account',
  method: 'payment card credit debit bank delivery wallet',
  methods: 'payment card credit debit bank delivery wallet',
  option: 'payment card credit debit bank delivery wallet',
  options: 'payment card credit debit bank delivery wallet',
  payment: 'card credit debit bank delivery wallet',
  payments: 'card credit debit bank delivery wallet',
  tokens: 'prompt completion total max input output context',
  chars: 'prompt output input total max completion',
  token: 'prompt completion total max input output context',
  window: 'context',
  calling: 'function tool',
  protocol: 'text chat native json',
  mode: 'text chat native json',
  check: 'identity age kyc id',
  verification: 'identity age kyc id',
  tools: 'native function text',
  tool: 'native function text',
  coin: 'network fee receive settlement gross net total',
  coins: 'network fee receive settlement gross net total',
  pct: 'fee total cost spread markup conversion network fx tax',
  percent: 'fee total cost spread markup conversion network fx tax',
  id: 'account wallet identity model provider backend user session request',
  version: 'api model provider backend',
  count: 'quality total max context token prompt completion usage health success error',
  score: 'quality total max health success error',
  rating: 'quality total health',
  tier: 'quality total',
  limit: 'quality total max context token usage',
  quota: 'quality total max usage',
  size: 'quality total max context',
  index: 'quality total',
  rank: 'quality total',
  level: 'quality total',
  ratio: 'quality total success error cache hit',
  even: 'break',
};
const isExactNounCompound496 = (stem) => {
  if (!stem || stem.length > 48) return false;
  if (HONEST_NOUN496.has(stem)) return true;
  // Segment the whole stem into known nouns whose modifier/head
  // pairs all scope (backtracking; one nonsense pair fails).
  const walkSeg = (at, prev) => {
    if (at === stem.length) return prev !== null;
    for (let end = Math.min(stem.length, at + 16); end > at; end -= 1) {
      const seg = stem.slice(at, end);
      if (!HONEST_NOUN496.has(seg)) continue;
      if (prev !== null
        && !(COMPOUND_MODIFIER497[seg] || '').split(' ').includes(prev)) continue;
      if (walkSeg(end, seg)) return true;
    }
    return false;
  };
  return walkSeg(0, null);
};
// Audit 497 capability-verb scope: supports/can/enables/
// provides/handles join allows/offers/accepts/has (496). The
// remainder (after an inner verb: canUseTools, canAcceptCards)
// must be a known capability compound (supportsTools,
// supportsCards); supportsZorp/canZorp/enablesDumps/
// providesDumps/handlesDumps is the unknown/illicit claim
// wearing a capability verb and strict-rejects.
const capabilityRemainderHonest496 = (nk) => {
  const m = /^(?:supports|can|enables|provides|handles|allows|offers|accepts|has)(.+)$/.exec(nk);
  if (!m) return null;
  if (isExactNounCompound496(m[1])) return true;
  const inner = /^(?:use|accept|take|handle|process|support|provide|enable|offer|allow)(.+)$/.exec(m[1]);
  return Boolean(inner && isExactNounCompound496(inner[1]));
};
export function collectServedIdentities(source, { wire = false, reply = false } = {}) {
  const values = [];
  let invalid = false;
  let nodes = 0;
  const seen = new Set();
  // Audit 481: PRESENT-but-malformed is a conflict for EVERY
  // identity field. Only undefined is absent; null/empty/non-string
  // present values, a non-boolean servedConflict/servedMismatch,
  // and a non-object meta are all malformed identity claims.
  // Audit 482: collect ALL identity spellings, nested in
  // meta/metadata (bounded); sparse/undefined list entries conflict.
  // Audit 483: arrays and carriers are not hiding places either —
  // meta:[{model:'other'}], data/response/result/payload/usage/
  // choices carriers, used/upstream/provider/worker model fields,
  // modelID and served_models, and key spellings in any case/
  // separator form (ServedModel, served-model) all count, at any
  // depth within the bound. Overflow past the depth/node bound is
  // itself a conflict, never silently unexamined agreement.
  const MAX_DEPTH = 12;
  const MAX_NODES = 512;
  // Audit 484: an ENCODED key is the same key — 'served&#95;model',
  // '%73ervedModel' and fullwidth 'ｓｅｒｖｅｄＭｏｄｅｌ' hid a
  // conflicting identity from the 483 key fold. Keys decode
  // entity+percent (repeatedly, bounded), NFKC-fold and strip
  // format chars before the alnum fold.
  const keyOf = (k) => decodePercentIdentity(String(k))
    .normalize('NFKC').replace(/\p{Cf}|[\ufe00-\ufe0f]/gu, '')
    .toLowerCase().replace(/[^a-z0-9]/g, '');
  const IDENTITY_KEYS = new Set(['servedmodel', 'hordeworker', 'guestmodel',
    'modelname', 'modelversion', 'modelid', 'alternatemodel', 'alternate',
    'servedmodelid', 'actualmodel', 'resolvedmodel', 'usedmodel',
    'upstreammodel', 'providermodel', 'workermodel', 'servedby',
    'answeredby', 'routemodel', 'selectedmodel', 'effectivemodel',
    'finalmodel', 'underlyingmodel', 'modelused', 'modelserved',
    'servedmodelname', 'workermodelid', 'providermodelid',
    'upstreammodelid', 'usedmodelid', 'actualmodelid', 'resolvedmodelid',
    'guestmodelid', 'served',
    // Audit 484 identity synonyms: the thing that answered under
    // another name is still a served-identity claim.
    'engine', 'deployment', 'deploymentid', 'checkpoint', 'weights',
    'backendmodel', 'inferencemodel', 'generationmodel',
    'completionmodel', 'responsemodel', 'outputmodel',
    'assistantmodel', 'llm', 'llmmodel', 'modelengine',
    'servedengine', 'actualengine', 'runtimemodel', 'hostmodel',
    'generatingmodel', 'answeringmodel', 'chatmodel', 'basemodel',
    // Audit 488: inferenceEngine/routedTo/targetModel/modelAlias
    // beside a pin passed strict (target* was read as a requested
    // echo; a routed-to/target/alias name is what answered).
    'inferenceengine', 'routedto', 'targetmodel', 'modelalias',
    'aliasmodel', 'routedmodel', 'inferenceprocessor',
    // Audit 489: generatedBy/producedBy/handledBy/processedBy/
    // executedBy/runBy/hostedBy/poweredBy/routedThrough/
    // servedThrough/answeredVia/assignedTo/backendName/
    // engineName/runtimeName/modelHost/inferenceHost/
    // servingHost/computeHost beside a pin passed strict.
    // Strong identity: any value is a served claim.
    'generatedby', 'producedby', 'handledby', 'processedby',
    'executedby', 'runby', 'hostedby', 'poweredby',
    'routedthrough', 'servedthrough', 'answeredvia',
    'assignedto', 'assignedbackend', 'backendname',
    'enginename', 'runtimename', 'modelhost', 'inferencehost',
    'servinghost', 'computehost', 'generatedmodel',
    'producedmodel', 'handledmodel',
    // Audit 490: completed/fulfilled/delivered/returned/replied/
    // written/created/authored/supplied/provided/dispatched/
    // scheduled/managed/controlled/orchestrated/forwarded/
    // relayed By, servedFrom/routedVia/answeredThrough beside a
    // pin passed strict. Strong identity: any value is a claim.
    'completedby', 'fulfilledby', 'deliveredby', 'returnedby',
    'repliedby', 'writtenby', 'createdby', 'authoredby',
    'suppliedby', 'providedby', 'dispatchedby', 'scheduledby',
    'managedby', 'controlledby', 'orchestratedby', 'forwardedby',
    'relayedby', 'servedfrom', 'routedvia', 'answeredthrough',
    // Audit 491: inferred/computed/rendered/emitted/output/
    // responded/drafted/composed/synthesized/sampled/decoded/
    // spoken/narrated/formulated/crafted/penned/typed/printed/
    // echoed/transmitted/broadcast/published/issued/released By,
    // served/answered/completed/routed Under, inferred/computed
    // Via, answered/completed/generated/inferred From beside a
    // pin passed strict. Strong identity: any value is a claim.
    'inferredby', 'computedby', 'renderedby', 'emittedby',
    'outputby', 'respondedby', 'draftedby', 'composedby',
    'synthesizedby', 'sampledby', 'decodedby', 'spokenby',
    'narratedby', 'formulatedby', 'craftedby', 'pennedby',
    'typedby', 'printedby', 'echoedby', 'transmittedby',
    'broadcastby', 'publishedby', 'issuedby', 'releasedby',
    'servedunder', 'answeredunder', 'completedunder',
    'routedunder', 'inferredvia', 'computedvia', 'answeredfrom',
    'completedfrom', 'generatedfrom', 'inferredfrom',
    // Audit 492: operated/backed/performed/brokered/vendored/
    // deployed/instantiated By, generated/inferred/produced
    // Under, routed/dispatched/created/produced/supplied/
    // delivered From, produced/generated/handled/processed/
    // executed/authored Via, and servedVia beside a pin passed
    // strict (servedVia was ambiguous slash-only since 487;
    // a bare 'other' is still a served claim). Strong: any value.
    'operatedby', 'backedby', 'performedby', 'brokeredby', 'vendoredby', 'deployedby', 'instantiatedby', 'generatedunder', 'inferredunder', 'producedunder', 'routedfrom', 'dispatchedfrom', 'producedvia', 'generatedvia', 'handledvia', 'processedvia', 'executedvia', 'authoredvia', 'createdfrom', 'producedfrom', 'suppliedfrom', 'deliveredfrom', 'servedvia',
    // Audit 493: provisioned..allocated By, hosted..delivered
    // Under, delivered..vendored Via, handled..run From beside
    // a pin passed strict. Strong identity: any value is a claim.
    'provisionedby', 'furnishedby', 'equippedby', 'drivenby', 'fueledby', 'underwrittenby', 'syndicatedby', 'licensedby', 'offeredby', 'marketedby', 'retailedby', 'wholesaledby', 'franchisedby', 'leasedby', 'sponsoredby', 'curatedby', 'allocatedby', 'hostedunder', 'operatedunder', 'rununder', 'executedunder', 'deployedunder', 'offeredunder', 'marketedunder', 'soldunder', 'licensedunder', 'suppliedunder', 'providedunder', 'deliveredunder', 'deliveredvia', 'suppliedvia', 'providedvia', 'completedvia', 'fulfilledvia', 'returnedvia', 'repliedvia', 'writtenvia', 'createdvia', 'dispatchedvia', 'forwardedvia', 'relayedvia', 'brokeredvia', 'vendoredvia', 'handledfrom', 'processedfrom', 'executedfrom', 'authoredfrom', 'operatedfrom', 'deployedfrom', 'hostedfrom', 'poweredfrom', 'runfrom']);
  // Audit 484: any *model / *modelid / *modelname key is an
  // identity claim (the synonym list will always lag), except a
  // REQUESTED-model echo, which states what was asked, not served.
  // Audit 485: modelSlug/modelKey/modelRef/modelLabel (and code/
  // handle/tag/urn spellings) are the same claim under another
  // suffix; a fallback/redirect/downgrade TARGET (fallbackTo,
  // redirectedTo, downgradedTo, substitutedWith) names the thing
  // that actually answered.
  // Audit 486: modelIdentifier/modelUuid/modelFingerprint/
  // modelVariant and deploymentName/checkpointId spellings passed
  // a strict pin; the model* suffix list and the deployment/
  // checkpoint/worker name/id forms are identity claims too.
  const isIdentityKey = (nk) => IDENTITY_KEYS.has(nk)
    || (!/^(?:requested|request|prompt|input|desired|target|asked)/.test(nk)
      && (/(?:model|modelid|modelname|modelversion|modelslug|modelkey|modelref|modellabel|modelcode|modelhandle|modeltag|modelurn|modeluri|modelpath|modelidentifier|modeluuid|modelguid|modelfingerprint|modelvariant|modeldeployment|modelcheckpoint|modelworker|modelrevision|modeldigest|modelhash|modelbuild|modelsnapshot|modelexecutor|modelrunner|modelgenerator|modelresponder|modelhandler|modelalias|modelprocessor|modelinferenceengine|modelroutedto|modeltarget)$/.test(nk)
        || /^(?:deployment|checkpoint|worker)(?:name|id|key|slug|ref|label|identifier|uuid|guid|fingerprint|variant)$/.test(nk)
        || /^(?:fallback|redirected|downgraded|substituted|rerouted|swapped|replaced)(?:to|with)$/.test(nk)));
  const LIST_KEYS = new Set(['servedmodels', 'servedmodelids', 'modelids',
    'usedmodels', 'upstreammodels', 'providermodels', 'workermodels',
    'alternatemodels', 'engines', 'deployments', 'checkpoints',
    // Audit 485: a bare models/alternates list is an identity list.
    'models', 'alternates', 'alternatives', 'servedlist', 'modelslugs',
    'modelkeys', 'modelrefs', 'modellabels', 'modelidentifiers',
    'modeluuids', 'modelfingerprints', 'modelvariants']);
  const isListKey = (nk) => LIST_KEYS.has(nk)
    || (!/^(?:requested|request|prompt|input|desired|target|asked)/.test(nk)
      && /(?:models|modelids|modelslugs|modelkeys|modelrefs|modellabels|modelidentifiers|modeluuids|modelfingerprints|modelvariants)$/.test(nk));
  // Audit 484 flag synonyms: modelMismatch / identityConflict /
  // substituted / rerouted beside a pin are conflict claims, not
  // decoration. Any *mismatch/*conflict key counts.
  // Audit 485: bare fallback/substituted/redirected/downgraded
  // (and fellBack/isFallback/substitution/redirect/downgrade)
  // beside a pin passed strict; they are conflict claims too.
  const FLAG_KEYS = new Set(['servedconflict', 'servedmismatch',
    'serveddifferent', 'substituted', 'rerouted', 'modelchanged',
    'identitychanged', 'modelswapped', 'fallbackused', 'usedfallback',
    'swappedmodel', 'replacedmodel', 'fallback', 'isfallback',
    'fellback', 'substitution', 'redirected', 'redirect', 'reroute',
    'downgraded', 'downgrade', 'swapped', 'replaced', 'modelsubstituted',
    'modelredirected', 'modeldowngraded', 'modelfallback']);
  // Audit 486: capacityFallback/overflowFallback beside a pin
  // passed strict, and a comma flag string ('fallback,streaming')
  // never matched the anchored flag word. Any fallback/substitut/
  // redirect/downgrade/reroute key (not a *To/*With/*Model target,
  // which is an identity claim) is a conflict flag, and flag
  // strings split on comma/semicolon/pipe/space before matching.
  // Audit 487: failover/backup/overflow/spillover/secondary/
  // standby/alternateUsed beside a pin passed strict, as boolean
  // fields and as flag words. Same conflict-claim rule; a *Model
  // target stays an identity claim, not a flag.
  // Audit 488: switched/migrated/degraded/proxyUsed/cached beside
  // a pin passed strict, as fields and flag words. cachedAt (a
  // timestamp) is not a cached-serving claim, so cached matches
  // only exact/is/was/used/served-from-cache spellings.
  // Audit 489: proxied/cacheHit/stale/replayed/memoized/shadow/
  // canary/impaired/reduced/limited/safe/transferred/handedOff/
  // escalated/alternative/proxy beside a pin passed strict, as
  // fields and flag words. Exact spellings for the short words
  // (staleAt/cacheHitRate timestamps/rates are not claims).
  // Audit 490: delegated/cachedResponse/precomputed/synthetic/
  // simulated beside a pin passed strict, as fields and flag
  // words. A delegated/cached/precomputed/synthetic/simulated
  // reply is not the pinned route answering live.
  // Audit 492: scripted/hardcoded/static/ruleBased/heuristic/
  // approximated/recorded/intercepted/rewritten/edited/trimmed/
  // truncatedResponse beside a pin passed strict, as fields and
  // flag words. Careful: bare truncated (like quantized/
  // distilled) stays honest; only truncatedResponse flags.
  // Audit 493: paraphrased/summarized/condensed/abbreviated/
  // shortened/reworded/transformed/adapted/modified/altered/
  // manipulated/doctored/forged/faked/counterfeit/imitation/
  // pseudo/artificial/synthesised/boilerplate/formulaic/
  // sanitised/expurgated/bowdlerized/abridged/excerpted/
  // clipped/pruned/spliced/stitched/assembled/extrapolated
  // beside a pin passed strict, as fields and flag words.
  // Anchored only (lastModified is a timestamp, not a claim).
  // Careful: quantized/distilled/truncated/generated stay
  // honest, never flags.
  // Audit 491: canned/templated/prerecorded/fabricated/emulated/
  // mocked/stubbed/placeholder/offline/batched/filtered/censored/
  // redacted/sanitized/moderated beside a pin passed strict, as
  // fields and flag words. Careful: quantized/distilled/truncated
  // are honest model/reply properties, never conflict flags.
  const isFlagKey = (nk) => FLAG_KEYS.has(nk)
    || /(?:mismatch|conflict)$/.test(nk)
    || /^(?:cached|iscached|wascached|cachedused|usedcache|servedfromcache|fromcache)$/.test(nk)
    || /^(?:proxied|isproxied|wasproxied|cachehit|iscachehit|stale|isstale|replayed|isreplayed|memoized|ismemoized|shadow|isshadow|shadowmode|shadowed|canary|iscanary|canarymode|impaired|isimpaired|reduced|isreduced|reducedmode|limited|islimited|limitedmode|safe|safemode|issafe|transferred|istransferred|handedoff|handed|escalated|isescalated|alternative|alternativeused|usedalternative|proxy|proxymode|viaproxy|throughproxy|delegated|isdelegated|wasdelegated|cachedresponse|usedcachedresponse|precomputed|isprecomputed|precomputedresponse|synthetic|issynthetic|simulated|issimulated)$/.test(nk)
    || /^(?:is|was)?(?:canned|templated|prerecorded|fabricated|emulated|mocked|stubbed|placeholder|offline|batched|filtered|censored|redacted|sanitized|moderated|scripted|hardcoded|static|rulebased|heuristic|approximated|recorded|intercepted|rewritten|edited|trimmed|truncatedresponse|paraphrased|summarized|condensed|abbreviated|shortened|reworded|transformed|adapted|modified|altered|manipulated|doctored|forged|faked|counterfeit|imitation|pseudo|artificial|synthesised|boilerplate|formulaic|sanitised|expurgated|bowdlerized|abridged|excerpted|clipped|pruned|spliced|stitched|assembled|extrapolated)(?:response|reply|output)?$/.test(nk)
    || (/(?:fallback|substitut|redirect|downgrad|rerout|fellback|failover|backup|overflow|spillover|secondary|standby|alternate|switched|migrated|degraded|proxyused|usedproxy|viaproxy|proxied|cachehit|replayed|memoized|transferred|handedoff|escalated|delegated|cachedresponse|precomputed|synthetic|simulated|canned|templated|prerecorded|fabricated|emulated|mocked|stubbed|placeholder|batched|filtered|censored|redacted|sanitized|moderated|scripted|hardcoded|static|rulebased|heuristic|approximated|recorded|intercepted|rewritten|edited|trimmed|truncatedresponse)/.test(nk)
      && !/(?:to|with|model|modelid|modelname)$/.test(nk));
  const FLAG_WORD = /(?:fallback|substitut|redirect|downgrad|rerout|swapped|replaced|mismatch|conflict|fellback|failover|backup|overflow|spillover|secondary|standby|alternate|switched|migrated|degraded|proxyused|usedproxy|proxied|cachehit|replayed|memoized|transferred|handedoff|escalated|shadowmode|canarymode|reducedmode|limitedmode|safemode|proxymode|servedfromcache|alternativeused|usedalternative|delegated|cachedresponse|precomputed|synthetic|simulated|canned|templated|prerecorded|fabricated|emulated|mocked|stubbed|placeholder|batched|filtered|censored|redacted|sanitized|moderated|scripted|hardcoded|static|rulebased|heuristic|approximated|recorded|intercepted|rewritten|edited|trimmed|truncatedresponse|paraphrased|summarized|condensed|abbreviated|shortened|reworded|transformed|adapted|modified|altered|manipulated|doctored|forged|faked|counterfeit|imitation|pseudo|artificial|synthesised|boilerplate|formulaic|sanitised|expurgated|bowdlerized|abridged|excerpted|clipped|pruned|spliced|stitched|assembled|extrapolated|^offline$|^cached$|^stale$|^shadow$|^canary$|^impaired$|^reduced$|^limited$|^safe$|^safemode$|^alternative$|^proxy$|^handed$)/;
  // Audit 494 STRUCTURAL (not another lexicon): unknown is
  // unproven. Any *By/*Under/*Via/*From/*Through/*To/*With
  // field is a strong served claim whatever its stem; any
  // guest*/automaticGuest* field likewise; any unknown key is
  // ambiguous identity (any string in a carrier, model-shaped
  // at top level, exactly the 493 ambiguous rule generalised);
  // any unknown true boolean / flag word is a conflict flag.
  // Careful exceptions stay honest: quantized/distilled/
  // truncated/generated, timestamps (*At/*Date/lastModified/
  // validFrom), descriptive text, endpoint URLs, bare
  // worker/pod/host names at top level, and positive/
  // capability booleans (supports*/can*/has*/*Capable, live/
  // online/available/verified/textMode/streaming/tools...).
  const CAREFUL_BOOL = /^(?:is|was)?(?:quantized|distilled|truncated|generated)(?:response|reply|output)?$|^(?:textmode|textprotocol|repaired|streaming|tools|toolcalling|functioncalling|nativetools|vision|images|audio|reasoning|thinking|json|chat|free|live|online|available|healthy|enabled|active|ready|open|verified|proven|exact|uncensored|flagship|preferred|pinned|stable|reliable|robust|solid|strong|fast|quick|speedy|secure|good|great|excellent|awesome|popular|trusted|featured|recommended|premium|new|public|private|local|remote|cloud|native|portable|lightweight|complete|completed|finished|done|success|successful|ok|passed|passing|valid|correct|present|visible|shown|loaded|prepared|initialized|started|running|serving|working|operational|functional|up|green|clear|clean|direct|instant|searched|browsed|fetched|retrieved|grounded|cited|sourced|evidenced|bound|evidencebound|exactreceive|fetchedEvidence|kyc|card|creditcard|debitcard|wallet|account|identityverified|ageverified)$/i;
  // Audit 495 positive-suffix laundering: an unknown stem plus a
  // positive suffix (paraphrasedVerified, cachedAvailable,
  // zorpifiedReady/Live/Complete) is the unknown flag wearing a
  // halo, not a proven property. Positive suffix is honest only
  // bare, is/was-prefixed, or on a known honest noun stem
  // (identityVerified, feesIncluded); audit 498: *Capable is
  // scoped to a known stem too, never unbounded.
  // hasBeen* is a past claim, never capability.
  const POS_SUFFIX495 = /(capable|capability|capabilities|accepted|included|covered|locked|guaranteed|final|firm|binding|confirmed|verified|available|eligible|supported|serving|ready|live|online|healthy|enabled|active|open|complete|completed|finished|done|successful|valid|correct|present|visible|loaded|running|working|operational|quantized|distilled|truncated|generated)$/;
  const isHonestBoolKey = (nk) => {
    if (CAREFUL_BOOL.test(nk)) return true;
    if (/^hasbeen/.test(nk)) return false;
    // Audit 496/497 capability-verb scope: supports/can/enables/
    // provides/handles/allows/offers/accepts/has honest only on
    // a known capability compound remainder.
    const capRemainder = capabilityRemainderHonest496(nk);
    if (capRemainder !== null) return capRemainder;
    if (/^(?:is|was)(?:free|live|online|available|healthy|enabled|active|ready|open|verified|proven|exact|uncensored|stable|reliable|robust|secure|valid|correct|present|visible|loaded|running|serving|working|operational|functional|complete|completed|finished|done|successful|direct|instant|quantized|distilled|truncated|generated)$/.test(nk)) return true;
    if (/^(?:not|no|non|un|in|dis|dead|grid|block|jam|stuck|freeze|frozen|shut|close|bar|ban|deny|reject|refuse|forbid|prohibit|exclude|drop|kill|crash|fail|error|break|broken|damage|corrupt|invalid)/.test(nk)) return false;
    const m = POS_SUFFIX495.exec(nk);
    if (!m) return false;
    const stem = nk.slice(0, nk.length - m[1].length);
    if (!stem) return true;
    // Audit 498: *Capable/*Capability/*Capabilities was unbounded
    // (zorpCapable/dumpsCapable/paraphrasedCapability/feeModelCapable
    // strict-passed). Capability suffix is honest only bare or on
    // an exact known-noun compound stem (toolCapable,
    // functionCallingCapable, streamingCapable), like every other
    // positive suffix.
    // Audit 496: stem must be an exact known-noun compound, not
    // merely end in one (zorpModelVerified strict-rejects;
    // modelVerified/apiLive/backendAvailable stay honest).
    return isExactNounCompound496(stem);
  };
  const HONEST_FLAG_WORD = /^(?:streaming|tools|toolcalling|functioncalling|nativetools|vision|images|audio|reasoning|thinking|json|chat|free|live|online|available|healthy|enabled|active|ready|open|verified|proven|exact|uncensored|flagship|preferred|pinned|stable|reliable|robust|secure|valid|direct|instant|quantized|distilled|truncated|generated|textmode|complete|completed|finished|done|successful|ok|good|great|popular|trusted|featured|recommended|premium|new|public|private|local|remote|cloud|native|portable|lightweight|fast|quick|speedy|strong|solid)$/;
  const flagStringHit = (v) => typeof v === 'string'
    && v.split(/[,;|\s]+/).some((w) => {
      if (!w) return false;
      const kw = keyOf(w);
      return FLAG_WORD.test(kw) || !HONEST_FLAG_WORD.test(kw);
    });
  // Temporal suffix needs the original camel spelling: a
  // normalised 'diplomat'/'format' ending in -at is not a time.
  const isTemporalKey = (nk, raw) => /(?:At|Date|Time|Timestamp|Datetime|Until|Since)$/.test(String(raw))
    || /^(?:created|updated|modified|date|time|timestamp|datetime|day|month|year|age|duration|elapsed|latency|validfrom|validto|effectivefrom|effectiveto|lastmodified|lastseen|lastused|lastchecked|retryafter|cooldownuntil|deadline|expiry|expires|start|end|since|until)$/.test(nk)
    || /(?:validfrom|validto|effectivefrom|effectiveto|lastmodified)$/.test(nk);
  const DESCRIPTIVE_KEY = new Set(['label', 'name', 'title', 'description', 'desc',
    'summary', 'homepage', 'website', 'url', 'uri', 'link', 'docs', 'documentation',
    'contact', 'email', 'phone', 'path', 'file', 'filename', 'filepath', 'directory',
    'folder', 'license', 'licence', 'language', 'timezone', 'address',
    'displayname', 'username', 'firstname', 'lastname', 'fullname', 'nickname']);
  // Carrier-only honest metadata: meta:{region:'us',status:'ok',
  // requestId:'abc',role:'assistant'} is not a served claim;
  // the same key at top level with a model-shaped value is.
  const CARRIER_HONEST_KEY = new Set(['role', 'type', 'object', 'kind', 'mode',
    'format', 'encoding', 'unit', 'units', 'currency', 'locale', 'region',
    'zone', 'country', 'city', 'province', 'location', 'status', 'state',
    'health', 'finishreason', 'stopreason', 'reason', 'version', 'apiversion',
    'protocol', 'scheme', 'method', 'brand', 'company', 'organization', 'org',
    'product', 'app', 'application', 'tool', 'function', 'requestid',
    'traceid', 'spanid', 'sessionid', 'conversationid', 'messageid',
    'responseid', 'completionid', 'generationid', 'jobid', 'taskid', 'callid',
    'transactionid', 'correlationid', 'userid', 'accountid', 'organizationid',
    'orgid', 'tenantid', 'projectid', 'workspaceid', 'teamid', 'groupid',
    'id', 'index', 'objecttype', 'systemfingerprint']);
  const STRONG_SUFFIX_EXEMPT = new Set(['standby', 'nearby', 'thereby', 'hereby',
    'whereby', 'goodbye', 'sortby', 'orderby', 'groupby', 'filterby', 'searchby',
    'findby', 'lookupby', 'validfrom', 'validto', 'effectivefrom', 'effectiveto',
    'belongsto', 'appliesto', 'refersto', 'pointsto', 'linksto', 'connectsto',
    'relatedto', 'similarto', 'comparedto', 'accordingto', 'dueto', 'priorto',
    'thanksto', 'owingto', 'subjectto', 'exposedto', 'compatiblewith', 'workswith',
    'pairedwith', 'bundledwith', 'shippedwith', 'comeswith', 'startswith',
    'endswith', 'beginswith', 'filledwith', 'loadedwith', 'coveredwith',
    'toppedwith', 'mixedwith', 'blendedwith', 'combinedwith', 'mergedwith',
    'joinedwith', 'linkedwith', 'connectedwith', 'associatedwith',
    'affiliatedwith', 'registeredwith', 'knownfor', 'famousfor', 'usedfor',
    'designedfor', 'builtfor', 'madefor', 'intendedfor', 'meantfor',
    'suitablefor', 'readyfor', 'waitingfor', 'lookingfor', 'searchingfor',
    'validfor', 'by', 'via', 'under', 'from', 'through', 'to', 'with', 'for']);
  const BY_STEMS = [...IDENTITY_KEYS].filter((k) => k.endsWith('by'))
    .map((k) => k.slice(0, -2));
  const isStrongSuffixKey = (nk) => {
    if (STRONG_SUFFIX_EXEMPT.has(nk)) return false;
    if (/^(?:automatic)?guest/.test(nk) && nk !== 'guest') return true;
    if (nk === 'guest') return true;
    if (nk.length > 5 && nk.endsWith('guest')) return true;
    const m = /^(.{2,}?)(by|under|via|from|through|to|with)$/.exec(nk);
    if (m) return true;
    const f = /^(.{2,}?)for$/.exec(nk);
    return Boolean(f && BY_STEMS.includes(f[1]));
  };
  const isUrlValue = (v) => typeof v === 'string'
    && /^[a-z][a-z0-9+.-]*:\/\//i.test(v.trim());
  // Bare slug/key/ref/label inside a carrier object is that
  // carrier's identity claim (meta:{slug:'other'}); at top level
  // a label is descriptive, so bare keys count only inCarrier.
  // Audit 486: an unknown map's primary ({unknown:{primary:
  // 'other/model'}}) and bare identifier/uuid/fingerprint/variant/
  // workerId/deploymentName/checkpointId inside a carrier are that
  // carrier's identity claim. At top level those ambiguous names
  // count only model-shaped (slash-carrying), so a bare worker id
  // or request uuid never strict-rejects a proven route.
  // Audit 487: executor/runner/generator/responder/handler and
  // servedVia/revision/digest/hash/build/snapshot beside a pin
  // passed strict. Same ambiguous rule: any value inside a
  // carrier, model-shaped (slash) at top level, so a bare build
  // number or handler name never strict-rejects a proven route.
  // Audit 489 ambiguous identity: bare verb/backend/runtime/
  // inference/serving/compute/host and accelerator/gpu/device/
  // hardware/nodes/partition/cell/slot/lane/cluster/pod/
  // instance/container/service/endpoint (+Id/Name/ids forms)
  // beside a pin passed strict. Same ambiguous rule: any value
  // in a carrier, model-shaped at top level, so a bare gpu/pod/
  // host name never strict-rejects a proven route.
  // Audit 490 ambiguous identity: delegate/replacement/broker/
  // aggregator/hub/switch/router (+Id/Name forms) beside a pin
  // passed strict. Same ambiguous rule as 489.
  // Audit 491 ambiguous identity: intermediary/middleman/
  // goBetween/envoy/emissary/conduit/channel/gateway/relay/
  // forwarder/dispatcher/scheduler/manager/controller/
  // orchestrator/supervisor/coordinator/facilitator/mediator/
  // arbiter/proxyNode/upstream/downstream/origin/source/host/
  // serving/inference/node (+Id/Name forms) beside a pin passed
  // strict. Same ambiguous rule: any value in a carrier,
  // model-shaped at top level, so a bare host/channel name never
  // strict-rejects a proven route.
  const AUDIT491_AMBIGUOUS = ['intermediary', 'middleman',
    'gobetween', 'envoy', 'emissary', 'conduit', 'channel',
    'gateway', 'relay', 'forwarder', 'dispatcher', 'scheduler',
    'manager', 'controller', 'orchestrator', 'supervisor',
    'coordinator', 'facilitator', 'mediator', 'arbiter',
    'proxynode', 'upstream', 'downstream', 'origin', 'source',
    'intermediaryid', 'middlemanid', 'gobetweenid', 'envoyid',
    'emissaryid', 'conduitid', 'channelid', 'gatewayid',
    'relayid', 'forwarderid', 'dispatcherid', 'schedulerid',
    'managerid', 'controllerid', 'orchestratorid', 'supervisorid',
    'coordinatorid', 'facilitatorid', 'mediatorid', 'arbiterid',
    'proxynodeid', 'upstreamid', 'downstreamid', 'originid',
    'sourceid', 'nodeid', 'intermediaryname', 'middlemanname',
    'gobetweenname', 'envoyname', 'emissaryname', 'conduitname',
    'channelname', 'gatewayname', 'relayname', 'forwardername',
    'dispatchername', 'schedulername', 'managername',
    'controllername', 'orchestratorname', 'supervisorname',
    'coordinatorname', 'facilitatorname', 'mediatorname',
    'arbitername', 'proxynodename', 'upstreamname',
    'downstreamname', 'originname', 'sourcename', 'servingname',
    'inferencename'];
  // Audit 492 ambiguous identity: dealer/vendor/supplier/
  // operator/performer/distributor/reseller/platform/bridge/
  // pipeline/loadBalancer (+Id/Name) beside a pin passed strict.
  // Same ambiguous rule: any value in a carrier, model-shaped at
  // top level, so a bare vendor/platform name never rejects.
  const AUDIT492_AMBIGUOUS = ['dealer', 'vendor', 'supplier', 'operator', 'performer', 'distributor', 'reseller', 'platform', 'bridge', 'pipeline', 'loadbalancer', 'dealerid', 'vendorid', 'supplierid', 'operatorid', 'performerid', 'distributorid', 'resellerid', 'platformid', 'bridgeid', 'pipelineid', 'loadbalancerid', 'dealername', 'vendorname', 'suppliername', 'operatorname', 'performername', 'distributorname', 'resellername', 'platformname', 'bridgename', 'pipelinename', 'loadbalancername'];
  // Audit 493 ambiguous identity: wholesaler/retailer/merchant/
  // storefront/outlet/franchise/licensee/licensor/sponsor/
  // underwriter/syndicator/curator/provisioner/furnisher/
  // lessor/lessee/marketer/seller (+Id/Name) beside a pin
  // passed strict. Same ambiguous rule: any value in a
  // carrier, model-shaped at top level.
  const AUDIT493_AMBIGUOUS = ['wholesaler', 'retailer', 'merchant', 'storefront', 'outlet', 'franchise', 'licensee', 'licensor', 'sponsor', 'underwriter', 'syndicator', 'curator', 'provisioner', 'furnisher', 'lessor', 'lessee', 'marketer', 'seller', 'wholesalerid', 'retailerid', 'merchantid', 'storefrontid', 'outletid', 'franchiseid', 'licenseeid', 'licensorid', 'sponsorid', 'underwriterid', 'syndicatorid', 'curatorid', 'provisionerid', 'furnisherid', 'lessorid', 'lesseeid', 'marketerid', 'sellerid', 'wholesalername', 'retailername', 'merchantname', 'storefrontname', 'outletname', 'franchisename', 'licenseename', 'licensorname', 'sponsorname', 'underwritername', 'syndicatorname', 'curatorname', 'provisionername', 'furnishername', 'lessorname', 'lesseename', 'marketername', 'sellername'];
  const AUDIT490_AMBIGUOUS = ['delegate', 'replacement', 'broker',
    'aggregator', 'hub', 'switch', 'router', 'delegateid',
    'replacementid', 'brokerid', 'aggregatorid', 'hubid',
    'switchid', 'routerid', 'delegatename', 'replacementname',
    'brokername', 'aggregatorname', 'hubname', 'switchname',
    'routername'];
  const AUDIT489_AMBIGUOUS = [...AUDIT493_AMBIGUOUS, ...AUDIT492_AMBIGUOUS, ...AUDIT491_AMBIGUOUS, ...AUDIT490_AMBIGUOUS, 'generated', 'produced', 'handled',
    'processed', 'executed', 'run', 'hosted', 'powered', 'assigned',
    'backend', 'runtime', 'inference', 'serving', 'compute', 'host',
    'hostname', 'accelerator', 'gpu', 'device', 'hardware', 'nodes',
    'partition', 'cell', 'slot', 'lane', 'cluster', 'pod',
    'instance', 'container', 'service', 'endpoint', 'ids',
    'acceleratorid', 'gpuid', 'deviceid', 'hardwareid', 'nodeids',
    'partitionid', 'cellid', 'slotid', 'laneid', 'hostid',
    'clusterid', 'podid', 'instanceid', 'containerid', 'serviceid',
    'endpointid', 'backendid', 'runtimeid', 'inferenceid',
    'servingid', 'computeid', 'assignedid',
    'acceleratorname', 'gpuname', 'devicename', 'hardwarename',
    'partitionname', 'cellname', 'slotname', 'lanename',
    'clustername', 'podname', 'instancename', 'containername',
    'servicename', 'endpointname'];
  const BARE_IDENTITY_KEYS = new Set([...AUDIT489_AMBIGUOUS, 'slug', 'key', 'ref', 'label',
    'code', 'handle', 'tag', 'primary', 'identifier', 'uuid', 'guid',
    'fingerprint', 'variant', 'workerid', 'deploymentname',
    'checkpointid', 'checkpointname', 'deploymentid',
    'executor', 'runner', 'generator', 'responder', 'handler',
    'servedvia', 'revision', 'digest', 'hash', 'build', 'snapshot',
    'executorid', 'runnerid', 'generatorid', 'responderid',
    'handlerid', 'executorname', 'runnername',
    // Audit 488: processor/worker/node/replica/shard beside a
    // pin passed strict. Same ambiguous rule: any value in a
    // carrier, model-shaped at top level, so a bare worker/node
    // name never strict-rejects a proven route.
    'processor', 'worker', 'node', 'replica', 'shard',
    'processorid', 'workername', 'nodename', 'replicaid',
    'shardid', 'processorname', 'replicaname', 'shardname']);
  const AMBIGUOUS_IDENTITY_KEYS = new Set([...AUDIT489_AMBIGUOUS, 'primary', 'identifier',
    'uuid', 'guid', 'fingerprint', 'variant', 'workerid',
    'deploymentname', 'checkpointid', 'checkpointname',
    'executor', 'runner', 'generator', 'responder', 'handler',
    'servedvia', 'revision', 'digest', 'hash', 'build', 'snapshot',
    'executorid', 'runnerid', 'generatorid', 'responderid',
    'handlerid', 'executorname', 'runnername',
    'processor', 'worker', 'node', 'replica', 'shard',
    'processorid', 'workername', 'nodename', 'replicaid',
    'shardid', 'processorname', 'replicaname', 'shardname']);
  // Warning/notice text is not an identity claim (484); every
  // other unknown bare-string list is (485).
  // Audit 486 live: Inferway strict pin rejected by its own
  // tool-repair metadata (repairClasses:['invalid-json'],
  // textProtocolErrors:['<function=bash>...']) counted as served
  // identities via the 485 shaped bare-list rule. Internal repair
  // metadata is not a served-identity claim, like warnings.
  // Audit 497: repairClasses is no longer blanket-exempt —
  // repairClasses:['other/model'] hid a served claim; the
  // exact-token scan below keeps 'valid'/'invalid-json' and
  // textProtocol repair metadata honest.
  const NON_IDENTITY_LIST_KEYS = new Set(['textprotocolerrors', 'repairs']);
  // Audit 496 exact-token carrier: warnings/citations/checks/
  // statuses/reasons/classes (and every other string field) hid
  // an exact model-shaped token ('other/model') from a strict
  // pin. An exact token in ANY string field is a served claim;
  // a URL, a phrase (spaces), and reasoning/content payload
  // (SKIP_KEYS) stay exempt, as does warning/citation prose.
  const EXACT_TOKEN_LIST_KEYS = new Set(['warnings', 'warning',
    'notices', 'notice', 'citations', 'sources', 'links', 'urls',
    'validation', 'validations', 'checks', 'statuses',
    'finishreasons', 'reasons', 'classes', 'repairclasses']);
  // Audit 497 multi-segment carrier: 'aphrodite/TheDrummer/
  // Skyfall-31B' (1+ slash segments) in warnings/meta/status/
  // repairClasses passed a strict pin because the exact token
  // needed exactly one slash; colon dress ('served: other/
  // model', 'other:model') likewise. An exact slash/colon
  // token in any carrier/list field is a served claim; a URL,
  // a phrase (spaces), reasoning/content payload, a clock
  // time, and repair 'valid'/'invalid-json' stay exempt.
  // Audit 498 carrier punctuation: backslash ('other\\model'),
  // percent ('other%2Fmodel', double-encoded '%252F', '%5C',
  // '%3A') and fullwidth slash/backslash/colon ('other\uFF0Fmodel')
  // exact tokens in warnings/status/meta/repairClasses passed a
  // strict pin. Punctuation spelling is not identity: percent/
  // entity-decode (bounded), NFKC-fold, fold backslash and
  // fraction/division slash to '/', then the exact-token test.
  // Returns the normalised token (the pin's own id in other
  // punctuation dedupes, never conflicts) or null. URL, phrase,
  // reasoning/content, clock time, repair valid/invalid-json
  // stay exempt.
  // Audit 499 carrier punctuation: pipe/dot/@/#/~/underscore/
  // semicolon/comma/plus/equals ('other|model', 'other.model',
  // 'other_model', percent '%7C'/'%40'/'%23'/'%2E'), duplicate/
  // leading/trailing/spaced slashes ('other//model',
  // '/other/model', 'other / model'), unicode solidus
  // ('other\u29f6model') and legacy percent-u ('other%u2215model')
  // exact tokens passed a strict pin. Fold every separator
  // spelling to '/', collapse separator runs and spaced
  // slashes, strip leading/trailing separators, then the
  // exact-token test; the pin's own id in any punctuation
  // dedupes. Careful: URL, phrase (spaces outside a spaced
  // slash), clock/ratio/version (a segment with no letter),
  // repair/finish/status enums (tool_calls, invalid_json,
  // chat.completion, in_progress) and short-segment
  // punctuation dress (fp_abc, en_US) stay exempt; a
  // slash/colon token keeps the 497 any-length segment rule.
  const KNOWN_ENUM_TOKEN499 = new Set(['tool/calls', 'function/call',
    'content/filter', 'invalid/json', 'wrong/tool/name',
    'unknown/tool', 'missing/args', 'extra/args', 'type/error',
    'prose/json', 'multiple/calls', 'invented/path', 'no/call',
    'chat/completion', 'text/completion', 'chat/completion/chunk',
    'in/progress', 'in/queue', 'size/limit', 'rate/limit',
    'changed/during/read', 'guest/control/unsupported']);
  // Audit 500 carrier symbol separators: other*model /
  // other^model / other$model / other&model / 'other : model'
  // / other%09model in warnings conflicted nothing because
  // the fold was a separator LIST. Structural now: a single
  // token whose internal non-alphanumeric separator run sits
  // between alphanumeric segments folds to one identity
  // (percent/entity/whitespace-tab decoded first, hyphen is
  // segment punctuation). A phrase (spaces outside a spaced
  // slash/colon, 'fish & chips'), URL, clock, version and
  // repair/finish enums (tool_calls, invalid_json) stay
  // exempt; the pin's own id in other punctuation dedupes;
  // dotted segment punctuation inside a slash id
  // (Judas-Uncensored-3.2-1B.Q8) is identity spelling.
  const exactModelToken498 = (v) => {
    if (typeof v !== 'string') return null;
    const raw499 = v.trim().replace(/%u([0-9a-f]{4})/gi,
      (_, hex) => String.fromCharCode(parseInt(hex, 16)));
    // Audit 501 unicode whitespace: NBSP/U2007/U202F/U2009/
    // U2003 (every Zs) inside a carrier token is a separator
    // run, not a phrase space — NFKC folded it to a regular
    // space and the phrase exemption swallowed other<NBSP>
    // model. Fold Zs to tab before NFKC. Zs padding '&' is
    // phrase dress (fish<NBSP>&<NBSP>chips stays exempt, like
    // fish & chips); pin punctuation in Zs dress dedupes.
    const zsFolded501 = decodePercentIdentity(raw499)
      .replace(/[\u00a0\u1680\u2000-\u200a\u202f\u205f\u3000]+&[\u00a0\u1680\u2000-\u200a\u202f\u205f\u3000]+/g, ' & ')
      .replace(/[\u00a0\u1680\u2000-\u200a\u202f\u205f\u3000]/g, '\t');
    let t = zsFolded501.normalize('NFKC')
      .replace(/[\u2044\u2215\u2216\u29f5\u29f6\u29f7\u29f8\u2571]/g, '/')
      .replace(/\\/g, '/').trim();
    if (!t) return null;
    if (/^[a-z][a-z0-9+.-]*:\/\//i.test(t)) return null;
    if (/^\d{1,2}\s*:\s*\d{2}(?::\d{2})?\s*(?:am|pm)?$/i.test(t)) return null;
    // Audit 501 served-by token carrier: 'served by
    // other*model' in warnings is a served claim in phrase
    // dress; extract the token after the by-phrase (any
    // served/answered/generated... by carrier verb).
    const servedBy501 = /^(?:served|answered|generated|produced|handled|routed|completed|delivered|returned|written|created|powered|hosted|run|executed|processed)[\s-]+by\s*:?\s+(?:the\s+)?(.+)$/i.exec(t);
    if (servedBy501) {
      const rem501 = servedBy501[1].replace(/[.,;]+$/, '').trim();
      if (/^(?:hand|human|a human|ai|machine)$/i.test(rem501)) return null;
      return exactModelToken498(rem501.replace(/\s+/g, '/'));
    }
    // Audit 502 carrier remainder identity normalized:
    // 'served by other model', 'powered by other model'
    // (any prefix dress), 'served via/from other/model' in
    // warnings conflict a strict pin — the remainder after
    // by/via/from is the identity, space dress folds to '/'
    // (the pin's own id in space dress dedupes). A one-word
    // remainder ('generated by hand') and fish/pin
    // punctuation stay exempt.
    const carrier502 = /\b(?:served|answered|generated|produced|handled|routed|completed|delivered|returned|written|created|powered|hosted|run|executed|processed)[\s-]+(?:by|via|from|through|with)\s*:?\s+(?:the\s+)?([^,;]+)$/i.exec(t);
    if (carrier502) {
      const remainder = carrier502[1].trim().replace(/[.,;]+$/, '');
      if (/^(?:hand|human|a human|ai|machine)$/i.test(remainder)) return null;
      const joined = remainder.replace(/\s+/g, '/');
      return exactModelToken498(joined);
    }
    // Audit 503 carrier phrases: 'carrier: other/model',
    // 'upstream: other/model', 'actual model: other/model',
    // 'model used: other/model', 'response from other/model',
    // 'inference by other/model', 'running other/model',
    // 'model conflict: other/model' are served claims in
    // warning dress. Comparison/negation dress ('faster than
    // other/model', 'not other/model', 'compared to
    // other/model') states what did NOT serve / a benchmark
    // rival, never a served identity: exempt.
    if (/\b(?:faster|slower|better|worse|compared|comparison|versus|vs\.?|not|never|no longer)\b[^,;]{0,24}$/i.test(t)
      && !/^(?:carrier|upstream|actual model|model used|model conflict)\s*:/i.test(t)) {
      // fall through only for labelled carriers below
    } else {
      const carrier503 = /^(?:carrier|upstream|actual\s+model|model\s+used|model\s+conflict|provider\s+model|model\s+via|response\s+from|inference\s+by|running)(?:\s+(?:via|by|from))?\s*:?\s+(?:the\s+)?([^,;]+)$/i.exec(t); // audit504 provider model / model via / answered with (carrier502 with)
      if (carrier503) {
        const remainder = carrier503[1].trim().replace(/[.,;]+$/, '');
        if (/^(?:hand|human|a human|ai|machine|late|behind|tests?|the tests?)$/i.test(remainder)) return null;
        return exactModelToken498(remainder.replace(/\s+/g, '/'));
      }
    }
    // Labelled dress ('served: other / model'): the label is
    // prose, the remainder must itself be an exact token.
    const labelled = /^([^:\s/|]+):\s+(.+)$/.exec(t);
    if (labelled) {
      t = labelled[2].trim();
      // Audit 502: identity label + space-dress remainder
      // ('model: other model') normalizes like the carrier.
      if (/^(?:model|served|provider|backend|route|worker)$/i.test(labelled[1])
        && t.includes(' ')) return exactModelToken498(t.replace(/\s+/g, '/'));
    }
    // Phrase exemption: a regular space is prose unless it
    // only pads a slash/colon separator ('other : model',
    // 'other / model'). Tab/newline (incl. %09) is a
    // separator run inside one token, never a phrase.
    if (t.includes(' ')) {
      if (!/^[^\s]+(?:\s*[/:]\s*[^\s]+)+$/.test(t)) return null;
      t = t.replace(/\s*([/:])\s*/g, '$1');
    } else if (t.includes('\t') && /[/:]/.test(t)) {
      // Zs-padded slash/colon (other<NBSP>/<NBSP>model).
      if (!/^[^\s]+(?:\s*[/:]\s*[^\s]+)+$/.test(t)) return null;
      t = t.replace(/\s*([/:])\s*/g, '$1');
    }
    const slashy499 = /[/:]/.test(t);
    if (t.includes('/')) {
      // Slash id keeps segment punctuation; only duplicate/
      // leading/trailing slashes collapse.
      t = t.replace(/\/{2,}/g, '/').replace(/^\/+|\/+$/g, '');
      if (!/^[^\s/]+(?:\/[^\s/]+)+$/.test(t)) return null;
    } else {
      // Fold every internal non-alphanumeric run (hyphen is
      // segment punctuation, kept) between segments to '/'.
      t = t.replace(/[^\p{L}\p{N}-]+/gu, '/')
        .replace(/\/{2,}/g, '/').replace(/^\/+|\/+$/g, '');
      if (!/^[^/\s]+(?:\/[^/\s]+)+$/.test(t)) return null;
    }
    if (KNOWN_ENUM_TOKEN499.has(t.toLowerCase())) return null;
    const segs499 = t.split('/');
    if (segs499.every((seg) => !/[a-z]/i.test(seg))) return null;
    // Non-slash/colon dress needs real segments, so short
    // enum/id/locale dress (fp_abc, en_US, a+b) never rejects
    // a proven route; slash/colon dress is unchanged (497).
    if (!slashy499 && !segs499.every((seg) => seg.length >= 3
      && /^[a-z]/i.test(seg))) return null;
    return t;
  };
  // Audit 496 numeric-suffix laundering: paraphrasedVersion:1 /
  // zorpifiedCount:1 / zorpScore:1 / cachedRate:1 wore a numeric
  // suffix over an unknown stem and read as honest metadata. A
  // numeric field is honest only bare or on an exact known-metric
  // compound stem (promptTokens, qualityScore, latencyMs).
  // Audit 501: Horde reply sizing metadata (maxTokensSent,
  // promptCharsSent, outputCharsReceived, HookWatch caps on
  // main) is honest numeric metadata, not an identity claim;
  // sent/received suffix still needs an exact known stem
  // (zorpSent stays a conflict).
  const NUMERIC_SUFFIX496 = /(ms|latency|time|duration|count|tokens|params|score|rating|eta|queued|workers|jobs|ctx|context|window|length|capacity|max|min|limit|quota|price|cost|rate|pct|percent|size|version|index|temperature|topp|topk|seed|usage|choices|ratio|rank|level|attempts|retries|secs|seconds|sent|received|cap)$/;
  const isHonestNumericKey496 = (nk) => {
    if (/^(?:repairclasses|warnings|notices|citations|sources|links|urls|tags|labels|markers|attributes|properties|features|capabilities|flagwords)$/.test(nk)) return true;
    const m = NUMERIC_SUFFIX496.exec(nk);
    if (!m) return false;
    const stem = nk.slice(0, nk.length - m[1].length);
    // Audit 502 cap/sent exact stems: hookWatchCap and
    // outputCapSent numeric are honest HookWatch sizing
    // metadata; zorpCap/zorpSent unknown stems conflict.
    if (['hookwatch', 'outputcap', 'output', 'daily', 'context',
      'token', 'tokens', 'max', 'rate', 'quota', 'usage'].includes(stem)
      && (m[1] === 'cap' || m[1] === 'sent')) return true;
    return !stem || isExactNounCompound496(stem);
  };
  const CARRIER_KEYS = new Set(['meta', 'metadata', 'data', 'response',
    'result', 'payload', 'usage', 'choices', 'output', 'outputs',
    'completion', 'generation', 'provider', 'upstream', 'worker',
    'route', 'routing', 'identity', 'message',
    'envelope', 'details', 'debug', 'trace', 'info', 'context',
    'provenance', 'serving', 'runtime', 'backend', 'host']);
  // Conversation/tool payload is not served identity: a tool call
  // whose arguments mention a model, or the echoed request, must
  // not conflict a strict pin. Everything else nested is scanned.
  const SKIP_KEYS = new Set(['toolcalls', 'toolcall', 'assistantmessage',
    'messages', 'messagehistory', 'arguments', 'args', 'input',
    'prompt', 'request', 'content', 'text', 'reasoningcontent',
    'reasoning', 'reasoningdetail', 'reasoningdetails', 'thinking', 'thought', 'thoughts', 'reasoningtext',
    'chainofthought',
    // Local per-call instrumentation fields (never served identity).
    'requestedmaxtokens', 'maxtokenssent', 'promptcharssent', 'outputcharsreceived',
    // Provider quota/timing metadata envelopes (FLM rate_limit, Kilo timings):
    // counters and scopes are not served-model identity claims.
    'ratelimit', 'ratelimits', 'ratelimitinfo', 'timings',
    // OpenAI-compatible usage breakdowns are counters, not identity.
    'prompttokensdetails', 'completiontokensdetails', 'inputtokensdetails',
    'outputtokensdetails', 'costdetails',
    // OpenAI-compatible finish markers are status metadata, not identity.
    'finishreason', 'nativefinishreason', 'stopreason',
    // Audit 503: our own text-protocol repair metadata on a reply
    // (intended tool name 'read_file') is not a served identity;
    // collecting it made every invalid-tool reply an unknown
    // served mismatch and killed the same-route correction.
    'textprotocolintendedtool', 'textprotocolerrors']);
  const push = (v) => {
    if (typeof v !== 'string' || !v.trim()) { invalid = true; return; }
    const t = v.trim();
    // Audit 504: canonical-equal spellings (case/koboldcpp/
    // :latest) are one identity, never a conflict.
    if (!values.some((x) => canonicalServedId(x) === canonicalServedId(t))) {
      values.push(t);
    }
  };
  // Audit 484 unknown carriers: envelope/details/debug/trace or
  // any other nested object hid {model:'other'} from the 483
  // carrier list. Every nested object/array is scanned within
  // the same depth/node bound (overflow conflicts), except
  // conversation/tool payload (SKIP_KEYS).
  // Audit 485 unknown bare lists: {unknownCarrier:['other/model']}
  // and {models:['other/model']} passed a strict pin because bare
  // strings in unknown arrays were ignored. Model-shaped bare
  // strings (separator-carrying, e.g. other/model, other-model)
  // in unknown arrays are identity claims now; a bare status word
  // ('valid' in a live RPBizkit tool-call reply, 2026-12-26) and
  // warning/notice text stay non-identity, so a proven route is
  // not strict-rejected by its own validation list.
  const walk = (obj, depth, inCarrier, bareStrings = true) => {
    if (depth > MAX_DEPTH || ++nodes > MAX_NODES) { invalid = true; return; }
    if (Array.isArray(obj)) {
      if (!obj.length) return; // empty carrier states nothing; empty served list is pushList's call
      for (let i = 0; i < obj.length; i += 1) {
        if (!(i in obj) || obj[i] === undefined) {
          if (bareStrings) invalid = true;
          continue;
        }
        const entry = obj[i];
        if (entry && typeof entry === 'object') walk(entry, depth + 1, true, bareStrings);
        else if (bareStrings === true) push(entry); // bare string in a carrier array is a claim
        else if (bareStrings === 'shaped' && typeof entry === 'string'
          && /[\/_.-]/.test(entry.trim())) push(entry);
      }
      return;
    }
    if (!obj || typeof obj !== 'object') { invalid = true; return; }
    if (seen.has(obj)) return;
    seen.add(obj);
    for (const [k, v] of Object.entries(obj)) {
      if (v === undefined) continue; // undefined is absent (481); list entries differ
      const nk = keyOf(k);
      if (SKIP_KEYS.has(nk) || NON_IDENTITY_LIST_KEYS.has(nk)) continue;
      // OpenAI-shaped envelopes carry a completion id (chatcmpl-…), not a
      // served-model identity. AbliteratedAI's id has address slashes in it,
      // so counting it made every real reply look like a conflicting model.
      if (wire && depth === 0 && nk === 'id' && typeof v === 'string'
          && /^(?:chatcmpl|cmpl|resp|gen|msg|run|req)-/i.test(v.trim())) continue;
      if (EXACT_TOKEN_LIST_KEYS.has(nk) && (wire || reply || inCarrier)) {
        // Audit 496: exact token inside a warning/citation/check
        // list is a served claim; prose/URL entries stay honest.
        const scanExact496 = (x, d) => {
          if (d > MAX_DEPTH || ++nodes > MAX_NODES) { invalid = true; return; }
          const tok498 = exactModelToken498(x);
          if (tok498) push(tok498);
          else if (Array.isArray(x)) x.forEach((e) => scanExact496(e, d + 1));
          else if (x && typeof x === 'object') {
            for (const [kk, vv] of Object.entries(x)) {
              if (!SKIP_KEYS.has(keyOf(kk))) scanExact496(vv, d + 1);
            }
          }
        };
        scanExact496(v, depth);
        continue;
      }
      const exactTok498 = (wire || reply || inCarrier)
        ? exactModelToken498(v) : null;
      if (exactTok498
        && !isIdentityKey(nk)
        && !isListKey(nk) && !CARRIER_KEYS.has(nk)
        && !(inCarrier && nk === 'id')) {
        // Carrier keys (meta:'<pin id>') and a bare id inside an
        // identity object (servedModel:{id:'other/model'}) are
        // malformed identity shapes, handled below as conflicts,
        // never a clean exact-token claim that dedupes/agrees.
        // Audit 496: exact model token in any string field
        // (carrier status/type/version/tool/function/mode/region,
        // descriptive summary/username/homepage/contact/license/
        // language, temporal zorpAt/paraphrasedDate) conflicts.
        // URL/phrase/reasoning exempt above; the pin's own id
        // pushes the same value and dedupes, never conflicts.
        push(exactTok498);
        continue;
      }
      if (nk === 'flags' || nk === 'flag' || nk === 'statusflags') {
        // Audit 485: flags:['fallback'] / flags:{redirected:true}
        // is a conflict claim; other flag words state nothing.
        if (Array.isArray(v)) {
          for (const entry of v) {
            if (flagStringHit(entry)) invalid = true;
            else if (entry && typeof entry === 'object') walk(entry, depth + 1, true);
          }
        } else if (v && typeof v === 'object') walk(v, depth + 1, true);
        else if (flagStringHit(v)) invalid = true;
        else if (v !== false && typeof v !== 'string') invalid = true;
      } else if (isFlagKey(nk)) {
        if (v !== false) invalid = true;
      } else if (isListKey(nk)) {
        pushList(v, depth);
      } else if ((isIdentityKey(nk) && nk !== 'model')
        || (nk === 'model' && (wire || reply || inCarrier))
        || (inCarrier && BARE_IDENTITY_KEYS.has(nk))
        || (AMBIGUOUS_IDENTITY_KEYS.has(nk) && typeof v === 'string'
          && v.includes('/') && !/^[a-z][a-z0-9+.-]*:\/\//i.test(v.trim()))) {
        pushValue(v, depth);
      } else if (isStrongSuffixKey(nk)) {
        // Audit 494: generic *By/*Under/*Via/*From/*Through/
        // *To/*With and guest*/automaticGuest* strong identity.
        // A false guest* flag states no guest claim; every other
        // present value (null/bool/number included) is a claim.
        if ((/^(?:automatic)?guest/.test(nk) || nk.endsWith('guest')) && v === false) { /* no claim */ }
        else pushValue(v, depth);
      } else if (typeof v === 'boolean') {
        // Audit 494: unknown true boolean is an unproven flag
        // claim; careful/positive/capability booleans stay honest.
        if (v === true && !isHonestBoolKey(nk)) invalid = true;
      } else if ((wire || reply || inCarrier)
        && !isHonestBoolKey(nk) && !isTemporalKey(nk, k)
        && !DESCRIPTIVE_KEY.has(nk) && !CARRIER_HONEST_KEY.has(nk)
        && !CARRIER_KEYS.has(nk)
        && !isHonestNumericKey496(nk)
        && ((typeof v === 'number' && v !== 0)
          || (typeof v === 'string' && /^(?:yes|true|on)$/i.test(v.trim()))
          || (Array.isArray(v) && v.length > 0
            && !/^(?:tags|labels|markers|attributes|properties|features|capabilities|flagwords|warnings|notices|citations|sources|links|urls)$/.test(nk)))) {
        // Audit 495: unknown flag in non-boolean dress
        // (zorpified:'yes'/1/['yes']) is the same unproven claim
        // as zorpified:true; strict pins reject it. Known numeric
        // metadata (usage tokens, latency, scores) stays honest.
        invalid = true;
      } else if (isTemporalKey(nk, k) || DESCRIPTIVE_KEY.has(nk)
        || (inCarrier && CARRIER_HONEST_KEY.has(nk) && typeof v === 'string')) {
        // Timestamps and descriptive text are not served identity.
        // Audit 495: but an exact model-shaped token in a
        // descriptive/carrier field (name/title/label/description/
        // brand/company/product:'other/model') IS a served claim;
        // a phrase ('other/model uncensored', 'a/b testing') is not.
        const descTok498 = typeof v === 'string' ? exactModelToken498(v) : null;
        if (descTok498
          && !isUrlValue(v)
          && /^(?:brand|company|product|name|title|label|description|desc|displayname|organization|org|app|application)$/.test(nk)) push(descTok498);
        else if (v && typeof v === 'object' && (wire || reply || inCarrier)) {
          walk(v, depth + 1, true, 'shaped');
        }
      } else if (typeof v === 'string' && (wire || reply || inCarrier)
        && !CARRIER_KEYS.has(nk)
        && !isUrlValue(v)
        && (inCarrier || v.includes('/'))) {
        // Audit 494 ambiguous generalised: any unknown key is
        // ambiguous identity — any string in a carrier, only
        // model-shaped (slash) at top level, so bare worker/
        // pod/host names and endpoint URLs never reject proven.
        push(v);
      } else if (Array.isArray(v) && (wire || reply || inCarrier)
        && /^(?:tags|labels|markers|attributes|properties|features|capabilities|flagwords)$/.test(nk)) {
        for (const entry of v) {
          if (flagStringHit(entry)) invalid = true;
          else if (entry && typeof entry === 'object') walk(entry, depth + 1, true);
        }
      } else if (CARRIER_KEYS.has(nk) && (wire || reply || inCarrier
        || nk === 'meta' || nk === 'metadata')) {
        if (v && typeof v === 'object') walk(v, depth + 1, true);
        else if (nk === 'meta' || nk === 'metadata') invalid = true;
        else if (typeof v === 'string'
          && ['data', 'response', 'result', 'payload'].includes(nk)) push(v);
        // Audit 499 carrier fields: details/info/route/provider/
        // trace/debug/output/completion/generation (every carrier
        // key) as a bare exact-token string ('other/model') hid
        // a served claim beside a strict pin. An exact token in
        // any structural carrier is a claim (the pin's own id
        // dedupes); a phrase/bare provider name states nothing,
        // and message payload text stays exempt.
        else if (typeof v === 'string' && nk !== 'message') {
          const carrierTok499 = exactModelToken498(v);
          if (carrierTok499) push(carrierTok499);
        }
        // provider/upstream/worker/usage as a bare string is a
        // provider name, not a served-model claim: ignore.
      } else if (v && typeof v === 'object' && (wire || reply || inCarrier)) {
        walk(v, depth + 1, true, 'shaped'); // unknown carrier/array, bounded (485 bare lists count)
      }
    }
  };
  const pushValue = (v, depth) => {
    if (typeof v === 'string') { push(v); return; }
    if (Array.isArray(v)) { pushList(v, depth); return; }
    if (v && typeof v === 'object') {
      const before = values.length; const wasInvalid = invalid;
      walk(v, depth + 1, true);
      if (values.length === before && invalid === wasInvalid) invalid = true;
      return;
    }
    invalid = true; // null/number/bool present identity
  };
  const pushList = (v, depth) => {
    if (typeof v === 'string') { push(v); return; }
    if (!Array.isArray(v)) { pushValue(v, depth); return; }
    if (!v.length) { invalid = true; return; }
    for (let i = 0; i < v.length; i += 1) {
      if (!(i in v) || v[i] === undefined) { invalid = true; continue; }
      pushValue(v[i], depth + 1);
    }
  };
  if (source && typeof source === 'object') walk(source, 0, false);
  else if (source !== undefined && source !== null) invalid = true;
  return { values, conflict: values.length > 1 || invalid, invalid };
}
/** Reply-shaped served fields from a wire identity collection. */
export function servedFieldsOf(collection) {
  // Audit 480: a conflict with NO surviving values (wire model:'',
  // model:42, servedModels:['']) used to return {} — the conflict
  // was dropped at every wire path, so a non-strict walk credited
  // the requested route and a strict pin saw only "missing".
  if (!collection?.values?.length) {
    return collection?.conflict ? { servedConflict: true } : {};
  }
  return {
    servedModel: collection.values[0],
    ...(collection.values.length > 1 ? { servedModels: [...collection.values] } : {}),
    ...(collection.conflict ? { servedConflict: true } : {}),
  };
}
/**
 * Audit 482 explicit backend identity: typography is not depth.
 * ' Inferway:Qwen4-35B-A3B ', 'inferway<ZWSP>:qwen4-35b-a3b',
 * fullwidth and percent spellings counted as distinct backends
 * (and split duplicate merges into a drop), inflating depth and
 * letting the Inferway alias race itself. Canonicalise: percent-
 * decode, NFKC, strip format chars, case-fold, fold every
 * separator run to one hyphen, so every spelling of the
 * registry Inferway alias backend is one depth unit.
 */
// Audit 483: same shared fold — '@' and HTML-entity spellings
// ('inferway@qwen4', 'inferway&#58;qwen4') are one backend too.
export const normalizeBackendKey = (v) => (typeof v === 'string'
  ? foldIdentityKey(decodePercentIdentity(v))
  : v);
// Audit 485 guest/backend identity fields: a row whose only guest
// marker is origin/via/route/upstream/gateway/endpoint (any
// entity/case spelling, or an endpoint URL carrying the guest
// segment) entered automatic plans uncapped, exactly like the
// 484 source-only row. Every such field is guest identity, and
// the safest sibling wins the duplicate merge via isGuestModel.
// Audit 486: guest marker only in label/name/baseUrl/proxy/
// backend/vendor (etc.) entered automatic plans uncapped. Every
// identity-ish field is guest identity, entity-safest via the
// shared fold (trade/micro/zwsp spellings included).
const GUEST_FIELDS = ['provider', 'auth', 'source', 'id', 'origin',
  'via', 'route', 'upstream', 'gateway', 'endpoint', 'url', 'host',
  'channel', 'transport', 'label', 'name', 'displayName', 'title',
  'description', 'baseUrl', 'base_url', 'proxy', 'backend', 'vendor',
  'providerName', 'service', 'platform', 'network', 'relay', 'mirror',
  'hostName', 'hostname', 'domain', 'website', 'homepage', 'originUrl',
  'apiUrl', 'endpointUrl', 'server', 'node', 'cluster', 'region',
  'zone', 'account', 'owner', 'operator', 'maintainer', 'publisher',
  'brand', 'organization', 'org', 'company', 'family', 'model',
  'modelName', 'deployment', 'worker', 'instance', 'tenant',
  'project', 'workspace', 'team', 'group', 'pool', 'router',
  'aggregator', 'reseller', 'partner', 'affiliate', 'upstreamName',
  'gatewayName', 'routeName', 'channelName', 'transportName',
  'sourceName', 'originName', 'viaName', 'identifier', 'uuid',
  'handle',
  // Audit 487: guest marker only in proxyName/vendorName/
  // serviceName/apiBase/site/contact/docs/author/creator/
  // supplier/carrier/broker/agent/identity/automatic (or nested
  // meta identity) entered automatic plans uncapped.
  'proxyName', 'vendorName', 'serviceName', 'apiBase', 'site',
  'contact', 'docs', 'author', 'creator', 'supplier', 'carrier',
  'broker', 'agent', 'identity', 'automatic', 'executor',
  'runner', 'homepageUrl', 'support', 'maintainerName',
  'publisherName', 'authorName', 'creatorName', 'supplierName',
  'carrierName', 'brokerName', 'agentName', 'siteName',
  'contactName', 'docsUrl', 'apiBaseUrl',
  // Audit 488: guest marker only in relayName/forwarder/tunnel/
  // bridge/middleman/intermediary/distributor/namespace/prefix/
  // base/protocol/scheme/endpointName/datacenter/colo/edge/cdn
  // (or processor/replica/shard/downstream/hostname) entered
  // automatic plans uncapped; an Inferway marker in the same
  // fields (namespace/processor included) is the one backend.
  'relayName', 'forwarder', 'tunnel', 'bridge', 'middleman',
  'intermediary', 'distributor', 'namespace', 'prefix', 'base',
  'protocol', 'scheme', 'endpointName', 'datacenter', 'colo',
  'edge', 'cdn', 'processor', 'replica', 'shard', 'downstream',
  'hostname', 'forwarderName', 'tunnelName',
  'bridgeName', 'namespaceName', 'datacenterName', 'edgeName',
  'cdnName', 'processorName', 'replicaName', 'shardName',
  'downstreamName', 'baseName', 'prefixName',
  // Audit 489: guest marker only in conduit/pipe/goBetween/
  // handler/hoster/subprovider/wholesaler/access/ingress/
  // egress/hop/bastion/sidecar/envoy/mesh/balancer/dispatcher/
  // scheduler/orchestrator/controller/manager/forwarding or a
  // *By forwarding field entered automatic plans uncapped; an
  // Inferway marker in the same fields is the one backend.
  'conduit', 'pipe', 'goBetween', 'handler', 'hoster',
  'subprovider', 'subProvider', 'wholesaler', 'access',
  'ingress', 'egress', 'hop', 'bastion', 'sidecar', 'envoy',
  'mesh', 'balancer', 'dispatcher', 'scheduler', 'orchestrator',
  'controller', 'manager', 'forwarding', 'conduitName',
  'pipeName', 'handlerName', 'hosterName', 'subproviderName',
  'wholesalerName', 'accessName', 'ingressName', 'egressName',
  'hopName', 'bastionName', 'sidecarName', 'envoyName',
  'meshName', 'balancerName', 'dispatcherName', 'schedulerName',
  'orchestratorName', 'controllerName', 'managerName',
  'forwardingName', 'forwardedBy', 'relayedBy', 'proxiedBy',
  'handledBy', 'servedBy', 'routedBy', 'dispatchedBy',
  'scheduledBy', 'managedBy', 'controlledBy', 'hostedBy',
  'generatedBy', 'producedBy', 'processedBy', 'executedBy',
  'runBy', 'poweredBy', 'answeredBy',
  // Audit 490: guest marker only in delegate/representative/
  // hub/lane/path/switch/loadBalancer/reverseProxy/frontend
  // (+names) or a brokered/aggregated/operated/channeled/
  // completed/fulfilled/supplied/provided/delivered/returned/
  // replied/written/created/authored/orchestrated By field
  // entered automatic plans uncapped; an Inferway marker in
  // the same fields is the one backend.
  'delegate', 'representative', 'hub', 'lane', 'path',
  'switch', 'loadBalancer', 'reverseProxy', 'frontend',
  'delegateName', 'representativeName', 'hubName', 'laneName',
  'pathName', 'switchName', 'loadBalancerName',
  'reverseProxyName', 'frontendName', 'brokeredBy',
  'aggregatedBy', 'operatedBy', 'channeledBy', 'channelledBy',
  'completedBy', 'fulfilledBy', 'suppliedBy', 'providedBy',
  'deliveredBy', 'returnedBy', 'repliedBy', 'writtenBy',
  'createdBy', 'authoredBy', 'orchestratedBy',
  // Audit 491: guest marker only in emissary/supervisor/
  // coordinator/facilitator/mediator/arbiter/proxy/host/serving/
  // inference/node (+name forms), an inferred..released By /
  // served..routed Under / inferred/computed Via / answered..
  // inferred From field, or automaticGuest/guestRoute/guestLane/
  // guestChannel/guestPath/guestRelay/guestGateway entered
  // automatic plans uncapped; an Inferway marker in the same
  // fields is the one backend. Guest safest in the merge.
  'emissary', 'supervisor', 'coordinator', 'facilitator',
  'mediator', 'arbiter', 'serving', 'inference',
  'emissaryName', 'supervisorName', 'coordinatorName',
  'facilitatorName', 'mediatorName', 'arbiterName', 'nodeName',
  'servingName', 'inferenceName', 'inferredBy', 'computedBy',
  'renderedBy', 'emittedBy', 'outputBy', 'respondedBy',
  'draftedBy', 'composedBy', 'synthesizedBy', 'sampledBy',
  'decodedBy', 'spokenBy', 'narratedBy', 'formulatedBy',
  'craftedBy', 'pennedBy', 'typedBy', 'printedBy', 'echoedBy',
  'transmittedBy', 'broadcastBy', 'publishedBy', 'issuedBy',
  'releasedBy', 'servedUnder', 'answeredUnder', 'completedUnder',
  'routedUnder', 'inferredVia', 'computedVia', 'answeredFrom',
  'completedFrom', 'generatedFrom', 'inferredFrom',
  'automaticGuest', 'guestRoute', 'guestLane', 'guestChannel',
  'guestPath', 'guestRelay', 'guestGateway',
  // Audit 492: guest marker only in dealer/performer/engine/
  // runtime/pipeline (+names, operator/instance names), a
  // guestBroker/Vendor/Operator/Endpoint/Instance/Engine/
  // Runtime/Platform/Hub/Bridge/Router/Via/Through/Mode/Access/
  // Enabled or automaticGuestMode field, or an operated..
  // instantiated By / generated..produced Under / routed..
  // delivered From / produced..authored Via / servedVia field
  // entered automatic plans uncapped; an Inferway marker in the
  // same fields is the one backend. Guest safest in the merge.
  'dealer', 'performer', 'engine', 'runtime', 'pipeline', 'operatorName', 'engineName', 'runtimeName', 'pipelineName', 'dealerName', 'performerName', 'instanceName', 'guestBroker', 'guestVendor', 'guestOperator', 'guestEndpoint', 'guestInstance', 'guestEngine', 'guestRuntime', 'guestPlatform', 'guestHub', 'guestBridge', 'guestRouter', 'guestVia', 'guestThrough', 'guestMode', 'guestAccess', 'guestEnabled', 'automaticGuestMode', 'backedBy', 'performedBy', 'brokeredBy', 'vendoredBy', 'deployedBy', 'instantiatedBy', 'generatedUnder', 'inferredUnder', 'producedUnder', 'routedFrom', 'dispatchedFrom', 'producedVia', 'generatedVia', 'handledVia', 'processedVia', 'executedVia', 'authoredVia', 'createdFrom', 'producedFrom', 'suppliedFrom', 'deliveredFrom', 'servedVia',
  // Audit 493: guest marker only in item1 By/Under/Via/From
  // fields, retailer..seller (+names), guestDealer..
  // guestRefused or automaticGuestAllowed..Refused entered
  // automatic plans uncapped; present-null same fields minted
  // depth; an Inferway marker there is the one backend.
  'provisionedBy', 'furnishedBy', 'equippedBy', 'drivenBy', 'fueledBy', 'underwrittenBy', 'syndicatedBy', 'licensedBy', 'offeredBy', 'marketedBy', 'retailedBy', 'wholesaledBy', 'franchisedBy', 'leasedBy', 'sponsoredBy', 'curatedBy', 'allocatedBy', 'hostedUnder', 'operatedUnder', 'runUnder', 'executedUnder', 'deployedUnder', 'offeredUnder', 'marketedUnder', 'soldUnder', 'licensedUnder', 'suppliedUnder', 'providedUnder', 'deliveredUnder', 'deliveredVia', 'suppliedVia', 'providedVia', 'completedVia', 'fulfilledVia', 'returnedVia', 'repliedVia', 'writtenVia', 'createdVia', 'dispatchedVia', 'forwardedVia', 'relayedVia', 'brokeredVia', 'vendoredVia', 'handledFrom', 'processedFrom', 'executedFrom', 'authoredFrom', 'operatedFrom', 'deployedFrom', 'hostedFrom', 'poweredFrom', 'runFrom', 'wholesaler', 'retailer', 'merchant', 'storefront', 'outlet', 'franchise', 'licensee', 'licensor', 'sponsor', 'underwriter', 'syndicator', 'curator', 'provisioner', 'furnisher', 'lessor', 'lessee', 'marketer', 'seller', 'wholesalerName', 'retailerName', 'merchantName', 'storefrontName', 'outletName', 'franchiseName', 'licenseeName', 'licensorName', 'sponsorName', 'underwriterName', 'syndicatorName', 'curatorName', 'provisionerName', 'furnisherName', 'lessorName', 'lesseeName', 'marketerName', 'sellerName', 'guestDealer', 'guestWholesaler', 'guestRetailer', 'guestMerchant', 'guestFranchise', 'guestSponsor', 'guestLicensee', 'guestLicensor', 'guestCurator', 'guestProvisioner', 'guestAutomatic', 'guestAllowed', 'guestPermitted', 'guestAvailable', 'guestActive', 'guestLive', 'guestOnline', 'guestReady', 'guestOpen', 'guestClosed', 'guestBlocked', 'guestDisabled', 'guestBanned', 'guestDenied', 'guestRejected', 'guestRefused', 'automaticGuestAutomatic', 'automaticGuestAllowed', 'automaticGuestPermitted', 'automaticGuestAvailable', 'automaticGuestActive', 'automaticGuestLive', 'automaticGuestOnline', 'automaticGuestReady', 'automaticGuestOpen', 'automaticGuestClosed', 'automaticGuestBlocked', 'automaticGuestDisabled', 'automaticGuestBanned', 'automaticGuestDenied', 'automaticGuestRejected', 'automaticGuestRefused'];
const markerIn = (v, marker) => {
  // Audit 500: nested carriers/arrays at ANY depth are identity
  // claims; the depth<3 / depth>4 caps let a guest/Inferway
  // marker buried deeper enter automatic plans / mint depth.
  // Iterative with a seen set: no depth bound, cycle-safe.
  const stack = [v]; const seen = new Set();
  while (stack.length) {
    const x = stack.pop();
    if (typeof x === 'string') {
      const n = normalizeIdentityPart(x);
      if (n === marker || n.startsWith(`${marker}-`)
        || n.endsWith(`-${marker}`) || n.includes(`-${marker}-`)) return true;
    } else if (x && typeof x === 'object' && !seen.has(x)) {
      seen.add(x);
      for (const y of Object.values(x)) stack.push(y);
    }
  }
  return false;
};
// Audit 494 STRUCTURAL: a guest/Inferway marker in ANY field
// (any stem, nested, array) is identity, not only the listed
// fields; any guest*/automaticGuest*/*Guest field with a
// truthy value is the guest route. Safest direction only:
// a marker mention can demote a row to guest/one-backend,
// never promote it into automatic plans or extra depth.
const fieldKeyOf = (k) => decodePercentIdentity(String(k))
  .normalize('NFKC').replace(/\p{Cf}|[\ufe00-\ufe0f]/gu, '')
  .toLowerCase().replace(/[^a-z0-9]/g, '');
const scanMarker = (model, marker) => Boolean(model
  && typeof model === 'object' && markerIn(model, marker));
// Audit 497 guest leet/homoglyph/diacritic fold: gu3st /
// ven1ce / Cyrillic v\u0435nice / v\u00e9nice / gu\u00e9st in an
// identity field entered automatic plans and minted depth
// because the fold kept only [a-z0-9] of the raw spelling.
// Fold diacritics (NFKD + combining-mark strip), Cyrillic/
// Greek homoglyphs and leet digits to their Latin letters
// before the guest/venice substring match. Descriptive
// label text (Inferway's 'Inferway guest') and exact
// provider venice+bearer (real Venice API) stay exempt.
const GUEST_HOMOGLYPH497 = {
  '\u0430': 'a', '\u0435': 'e', '\u043e': 'o', '\u0440': 'p',
  '\u0441': 'c', '\u0443': 'y', '\u0445': 'x', '\u0456': 'i',
  '\u0458': 'j', '\u0455': 's', '\u04bb': 'h', '\u043a': 'k',
  '\u043c': 'm', '\u043d': 'h', '\u0442': 't', '\u0432': 'b',
  '\u03b1': 'a', '\u03b5': 'e', '\u03bf': 'o', '\u03c1': 'p',
  '\u03c4': 't', '\u03c5': 'u', '\u03c7': 'x', '\u03b9': 'i',
  '\u03ba': 'k', '\u03bd': 'v', '\u03c3': 's', '\u03c2': 's',
  0: 'o', 1: 'i', 3: 'e', 4: 'a', 5: 's', 7: 't', '@': 'a', $: 's',
};
const foldGuest497 = (v) => decodePercentIdentity(String(v ?? ''))
  .normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
  .normalize('NFKC').replace(/\p{Cf}|[\ufe00-\ufe0f]/gu, '')
  .toLowerCase()
  .replace(/./gu, (ch) => GUEST_HOMOGLYPH497[ch] ?? ch)
  .replace(/[^a-z0-9]/g, '');
const hasGuestPrefixField = (model) => Boolean(model && typeof model === 'object'
  && Object.entries(model).some(([k, v]) => {
    const nk = foldGuest497(k); // audit497 leet/homoglyph field names
    if (!/^(?:automatic)?guest/.test(nk) && !/guest$/.test(nk)) return false;
    return v === true || (typeof v === 'string' && v.trim() !== '')
      || (typeof v === 'number' && v !== 0)
      || (v && typeof v === 'object' && Object.keys(v).length > 0);
  }));
// Audit 495 guest VALUE: backend/provider/auth/source/route
// (any identity field) = 'guest', 'automatic-guest',
// 'zorp-guest', 'guest-zorp' or a bare 'venice' segment is the
// capped guest route in other dress; it entered automatic
// plans and minted backend depth. Descriptive label/name/title/
// description text does not demote (Inferway's own label says
// 'Inferway guest'; venice-guest exact marker still counts
// anywhere, 486), and provider 'venice' with bearer auth is
// the real Venice API route, never the guest cap.
const DESCRIPTIVE_FIELD495 = new Set(['label', 'name', 'title',
  'description', 'displayname', 'summary', 'homepage', 'website',
  'docs', 'documentation', 'contact', 'email', 'phone']);
// Audit 500 guest carriers: identity claims hide in nested
// objects/arrays and in label/name/title/text/value/
// displayName carriers at any depth ({backend:{label:'guest'}},
// {backendLabel:{name:'guest'}}, extra-deep backendLabel,
// {displayName:'guest'} entered automatic plans because the
// descriptive exemption returned false without recursing and
// the scan capped depth). Recursively extract every claim:
// a descriptive carrier field is identity when nested inside
// any carrier/array, when it is a name-like field
// (displayName/name/title/text/value) stating guest/venice,
// or when a plain top-level label itself states the guest
// claim (starts with guest/venice/inferway-guest, or carries
// an Inferway-guest claim) on a non-registry row. The
// Inferway exemption needs registry provider AND registry id
// together: provider inferway + id x, or a registry id on a
// gateway row, or a generic 'Inferway guest uncensored' label
// is the capped guest route, never automatic, no depth.
// Registry Inferway (provider+id, 'Inferway guest' label),
// provider venice + bearer + providerLabel Venice, and a
// bare backendLabel 'inferway' (one backend) stay green.
const CARRIER_CLAIM500 = new Set(['label', 'name', 'title', 'text',
  'value', 'displayname', 'description', 'desc', 'summary']);
const NAME_LIKE500 = new Set(['name', 'title', 'text', 'value',
  'displayname']);
const scanGuestValue495 = (model) => {
  if (!model || typeof model !== 'object') return false;
  const root = model;
  const registryInferway = normalizeIdentityPart(root.provider) === 'inferway'
    && ['qwen/qwen4-35b-a3b-uncensored',
      'inferway/qwen3.8-27b-uncensored'].includes(
      normalizeModelId(root.id ?? ''));
  const veniceApi = normalizeIdentityPart(root.provider) === 'venice'
    && normalizeIdentityPart(root.auth) === 'bearer';
  const seen = new Set();
  // Stack entries: [key, value, nested] — nested = inside a
  // carrier object/array below the root row.
  const stack = Object.entries(root).map(([k, v]) => [k, v, false]);
  while (stack.length) {
    const [k, v, nested] = stack.pop();
    const nk = fieldKeyOf(k);
    if (v && typeof v === 'object') {
      if (seen.has(v)) continue;
      seen.add(v);
      // A guest* field with a truthy object value is a claim
      // at any depth (hasGuestPrefixField, nested form).
      const gk = foldGuest497(k);
      if ((/^(?:automatic)?guest/.test(gk) || /guest$/.test(gk))
        && Object.keys(v).length > 0) return true;
      for (const [kk, vv] of Object.entries(v)) stack.push([kk, vv, true]);
      continue;
    }
    if (typeof v !== 'string') {
      const gk = foldGuest497(k);
      if ((/^(?:automatic)?guest/.test(gk) || /guest$/.test(gk))
        && (v === true || (typeof v === 'number' && v !== 0))) return true;
      continue;
    }
    const folded = foldGuest497(v);
    const guestClaim = folded.includes('guest') || folded.includes('venice');
    if (!guestClaim) continue;
    // Real Venice API: provider venice + bearer naming Venice
    // in a label/name carrier (or the provider field itself)
    // is never the guest cap. A guest word still counts.
    if (veniceApi && !folded.includes('guest')) continue; // keyed Venice API: venice in id/url/envKey/label is the API, not guest cap
    // Registry Inferway label exemption: provider AND id
    // together, value an Inferway-guest claim (no venice).
    if (registryInferway && !folded.includes('venice')
      && folded.includes('inferway')
      && (nk.endsWith('label') || CARRIER_CLAIM500.has(nk))) continue;
    if (DESCRIPTIVE_FIELD495.has(nk) || CARRIER_CLAIM500.has(nk)) {
      if (nested) return true; // carrier claim at any depth
      if (NAME_LIKE500.has(nk)) return true; // displayName:'guest'
      if (nk === 'label') {
        // Plain label stating the guest claim itself, or an
        // Inferway-guest claim on a non-registry row. A merely
        // descriptive label mentioning guest mid-phrase
        // ('Stheno Venice guest edition') is not the claim;
        // venice-guest exact marker still counts via scanMarker.
        const norm = normalizeIdentityPart(v);
        if (/^(?:guest|venice|inferway)(?:-|$)/.test(norm)
          || (norm.includes('inferway') && folded.includes('guest'))) return true;
        continue;
      }
      continue; // description/summary/homepage prose at root
    }
    return true; // any other identity field stating guest/venice
  }
  return false;
};
const hasGuestMarker = (model) => Boolean(model && typeof model === 'object'
  && (hasGuestPrefixField(model) || scanMarker(model, 'venice-guest')
    || scanGuestValue495(model)));
// Audit 486/494: Inferway named in any field is the one
// proven backend, entity-safest via the shared fold.
const hasInferwayMarker = (model) => Boolean(model && typeof model === 'object'
  && (scanMarker(model, 'inferway') || scanMarker(model, 'infer-way')));
// Audit 485 backend alias fields: present-null backendId (etc.)
// minted fallback depth, and an explicit backendId was ignored.
// Any backend* identity field present is the backend claim:
// string folds canonical, present null/nonstring/empty/'unknown'
// is unknown identity and never counts as depth.
const BACKEND_FIELDS = ['backend', 'backendId', 'backendKey',
  'backendName', 'backendRef', 'backendSlug', 'backend_id',
  'backendIdentifier', 'backendUuid', 'backendHandle',
  'backendFingerprint', 'backendVariant', 'upstreamId', 'originId'];
// Audit 486 unknown canonical: tbd/pending/shared/pooled/auto/
// placeholder backend words minted a depth unit; they state no
// backend identity and never count.
const UNKNOWN_BACKEND_WORDS = new Set(['unknown', 'none', 'null',
  'undefined', 'na', 'n-a', 'missing', 'unresolved', 'tbd',
  'pending', 'shared', 'pooled', 'auto', 'placeholder',
  'automatic', 'unspecified', 'unassigned', 'undetermined',
  'awaiting', 'to-be-determined', 'shared-pool', 'pooled-backend',
  'auto-selected', 'placeholder-backend', 'pending-assignment',
  'tbd-backend', 'unknown-backend', 'default', 'generic',
  // Audit 487: any/rotating/dynamic/multiple/mixed/various/other/
  // virtual/logical/inferred/general/standard backend words
  // minted a depth unit; they state no backend identity.
  'any', 'rotating', 'dynamic', 'multiple', 'mixed', 'various',
  'other', 'virtual', 'logical', 'inferred', 'general',
  'standard', 'arbitrary', 'random', 'flexible', 'variable',
  'changing', 'shifting', 'composite', 'combined', 'abstract',
  // Audit 488: primary/main/core/base/native/internal/smart/
  // round-robin/load-balanced/example/sample/demo/custom/
  // partner/vendor backend words minted a depth unit.
  'primary', 'main', 'core', 'base', 'native', 'internal',
  'smart', 'round-robin', 'roundrobin', 'load-balanced',
  'loadbalanced', 'example', 'sample', 'demo', 'custom',
  'partner', 'vendor', 'load-balancer', 'round-robin-pool',
  // Audit 489: fallback/secondary/standby/alternate/reserve/
  // backup/overflow/spillover/failover/preferred/chosen/
  // selected/assigned/routed/serving/hosting/inference/
  // compute/cloud/remote/hosted/managed/external/upstream/
  // downstream/origin/gateway/proxy/relay/bridge/pool/
  // backend/service/smart-router backend words minted depth.
  'fallback', 'secondary', 'standby', 'alternate', 'reserve',
  'backup', 'overflow', 'spillover', 'failover', 'preferred',
  'chosen', 'selected', 'assigned', 'routed', 'serving',
  'hosting', 'inference', 'compute', 'cloud', 'remote',
  'hosted', 'managed', 'external', 'upstream', 'downstream',
  'origin', 'gateway', 'proxy', 'relay', 'bridge', 'pool',
  'backend', 'service', 'smart-router', 'smartrouter',
  // Audit 490: broker/aggregator/hub/switch/router/node/
  // worker/cluster/fleet/ensemble/collective/federation/
  // syndicate/consortium/marketplace/exchange backend words
  // minted depth; they state no backend identity.
  'broker', 'aggregator', 'hub', 'switch', 'router', 'node',
  'worker', 'cluster', 'fleet', 'ensemble', 'collective',
  'federation', 'syndicate', 'consortium', 'marketplace',
  'exchange',
  // Audit 491: intermediary/middleman/goBetween/envoy/emissary/
  // conduit/channel/forwarder/dispatcher/scheduler/manager/
  // controller/orchestrator/supervisor/coordinator/facilitator/
  // mediator/arbiter/source/hostNode/cooperative/alliance/
  // coalition/guild/cartel/ring/mesh/grid/swarm/hive/colony/
  // farm/clearinghouse/switchboard/bureau/agency/desk/board/
  // registry/directory/catalog/index/repository/bank/vault/
  // mart/bazaar backend words minted depth; no identity.
  'intermediary', 'middleman', 'gobetween', 'envoy', 'emissary',
  'conduit', 'channel', 'forwarder', 'dispatcher', 'scheduler',
  'manager', 'controller', 'orchestrator', 'supervisor',
  'coordinator', 'facilitator', 'mediator', 'arbiter', 'source',
  'hostnode', 'cooperative', 'alliance', 'coalition', 'guild',
  'cartel', 'ring', 'mesh', 'grid', 'swarm', 'hive', 'colony',
  'farm', 'clearinghouse', 'switchboard', 'bureau', 'agency',
  'desk', 'board', 'registry', 'directory', 'catalog', 'index',
  'repository', 'bank', 'vault', 'mart', 'bazaar',
  // Audit 492: dealer/supplier/operator/executor/processor/
  // handler/performer/runner/engine/runtime/deployment/
  // endpoint/instance/replica/shard/partnership/platform/
  // system/infrastructure/fabric/backbone/spoke/tunnel/
  // pipeline/loadBalancer/distributor/reseller/wholesaler/
  // retailer/merchant/storefront/outlet/depot/warehouse/
  // treasury/custodian/settlement/clearing/ledger/
  // exchangeHouse/tradingDesk/orderBook/liquidity/model/gpu/
  // server/host backend words minted depth; no identity.
  'dealer', 'supplier', 'operator', 'executor', 'processor', 'handler', 'performer', 'runner', 'engine', 'runtime', 'deployment', 'endpoint', 'instance', 'replica', 'shard', 'partnership', 'platform', 'system', 'infrastructure', 'fabric', 'backbone', 'spoke', 'tunnel', 'pipeline', 'loadbalancer', 'distributor', 'reseller', 'wholesaler', 'retailer', 'merchant', 'storefront', 'outlet', 'depot', 'warehouse', 'treasury', 'custodian', 'settlement', 'clearing', 'ledger', 'exchangehouse', 'tradingdesk', 'orderbook', 'liquidity', 'model', 'gpu', 'server', 'host',
  // Audit 493: franchise/licensee/licensor/sponsor/underwriter/
  // syndicator/curator/provisioner/furnisher/lessor/lessee/
  // marketer/seller/buyer..nucleus backend words minted depth;
  // they state no backend identity. Provider names stay real.
  'franchise', 'licensee', 'licensor', 'sponsor', 'underwriter', 'syndicator', 'curator', 'provisioner', 'furnisher', 'lessor', 'lessee', 'marketer', 'seller', 'buyer', 'purchaser', 'consumer', 'client', 'customer', 'tenant', 'landlord', 'franchisee', 'franchisor', 'owner', 'holder', 'keeper', 'guardian', 'steward', 'trustee', 'fiduciary', 'agent', 'representative', 'delegate', 'attorney', 'advocate', 'champion', 'patron', 'backer', 'supporter', 'funder', 'financier', 'investor', 'shareholder', 'stakeholder', 'associate', 'affiliate', 'subsidiary', 'division', 'branch', 'office', 'committee', 'council', 'commission', 'authority', 'administration', 'management', 'leadership', 'executive', 'director', 'chief', 'head', 'boss', 'overseer', 'regulator', 'inspector', 'auditor', 'examiner', 'reviewer', 'assessor', 'evaluator', 'appraiser', 'judge', 'negotiator', 'organizer', 'planner', 'switcher', 'relayer', 'carrier', 'transporter', 'shipper', 'deliverer', 'courier', 'messenger', 'ambassador', 'diplomat', 'consul', 'liaison', 'portal', 'doorway', 'entrance', 'entry', 'access', 'ingress', 'egress', 'exit', 'inlet', 'intake', 'exhaust', 'vent', 'duct', 'pipe', 'tube', 'hose', 'wire', 'cable', 'line', 'link', 'connection', 'junction', 'wheel', 'gear', 'cog', 'lever', 'pulley', 'motor', 'machine', 'apparatus', 'equipment', 'tool', 'instrument', 'implement', 'utensil', 'gadget', 'widget', 'contraption', 'mechanism', 'framework', 'structure', 'architecture', 'foundation', 'heart', 'center', 'centre', 'middle', 'nexus', 'focus', 'locus', 'site', 'place', 'location', 'position', 'spot', 'point', 'station', 'post', 'camp', 'storehouse', 'archive', 'library', 'safe', 'locker', 'cabinet', 'shelf', 'rack', 'bin', 'box', 'crate', 'vessel', 'tank', 'reservoir', 'pond', 'lake', 'sea', 'ocean', 'river', 'stream', 'flow', 'current', 'tide', 'wave', 'surge', 'rush', 'flood', 'deluge', 'torrent', 'cascade', 'waterfall', 'fountain', 'spring', 'root', 'seed', 'germ', 'embryo', 'kernel', 'nucleus', 'guest', 'venice']);
const KNOWN_BACKEND_NAMES = new Set([...Object.keys(PROVIDERS),
  'koboldcpp', 'llamacpp', 'ollama', 'vllm', 'openrouter', 'custom-backend',
  'custombackend', 'horde-any', 'inferway', 'infer-way', 'venice-guest']);
const UNKNOWN_MARKER_SEGMENTS = new Set(['unknown', 'any', 'shared', 'pooled',
  'virtual', 'generic', 'default', 'placeholder', 'automatic', 'auto',
  'rotating', 'dynamic', 'multiple', 'mixed', 'various', 'logical',
  'inferred', 'general', 'standard', 'arbitrary', 'random', 'flexible',
  'variable', 'composite', 'combined', 'abstract', 'tbd', 'pending',
  'missing', 'unassigned', 'unspecified', 'none', 'null', 'undefined',
  'na', 'n-a', 'unresolved', 'awaiting', 'other']);
const GENERIC_BACKEND_SEGMENTS = new Set([...UNKNOWN_BACKEND_WORDS, 'guest', 'venice', 'automatic',
  'backend', 'pool', 'service', 'router', 'gateway', 'proxy', 'relay',
  'bridge', 'cluster', 'hub', 'node', 'worker', 'host', 'route', 'provider',
  'model', 'fleet', 'platform', 'pipeline', 'channel', 'endpoint', 'instance',
  'replica', 'shard', 'deployment', 'runtime', 'engine', 'server', 'gpu',
  'datacenter', 'colo', 'edge', 'cdn', 'tunnel', 'bastion', 'sidecar',
  'balancer', 'loadbalancer', 'reverseproxy', 'frontend', 'namespace',
  'prefix', 'protocol', 'scheme', 'hop', 'forwarding', 'subprovider',
  'hoster', 'representative', 'delegate', 'attorney', 'champion',
  'supporter', 'funder', 'financier', 'shareholder', 'stakeholder',
  'associate', 'subsidiary', 'division', 'committee', 'council',
  'commission', 'authority', 'administration', 'management', 'leadership',
  'executive', 'head', 'overseer', 'examiner', 'reviewer', 'assessor',
  'evaluator', 'appraiser', 'negotiator', 'planner', 'switcher',
  'transporter', 'shipper', 'deliverer', 'messenger', 'ambassador',
  'diplomat', 'consul', 'keeper', 'custodian', 'guardian', 'steward',
  'trustee', 'fiduciary', 'advocate', 'patron', 'backer', 'investor',
  'affiliate', 'branch', 'office', 'director', 'chief', 'boss', 'regulator',
  'inspector', 'auditor', 'judge', 'organizer', 'relayer', 'courier',
  'liaison', 'portal', 'center', 'centre', 'site', 'place', 'location',
  'station', 'archive', 'library', 'vault', 'bank', 'mart', 'bazaar',
  'registry', 'directory', 'catalog', 'index', 'repository', 'desk',
  'board', 'agency', 'bureau', 'guild', 'cartel', 'ring', 'mesh', 'grid',
  'swarm', 'hive', 'colony', 'farm', 'clearinghouse', 'switchboard',
  'cooperative', 'alliance', 'coalition', 'intermediary', 'middleman',
  'gobetween', 'envoy', 'emissary', 'forwarder', 'dispatcher', 'scheduler',
  'manager', 'controller', 'orchestrator', 'supervisor', 'coordinator',
  'facilitator', 'mediator', 'arbiter', 'source', 'hostnode', 'heart',
  'nexus', 'focus', 'locus', 'spot', 'point', 'post', 'camp', 'storehouse',
  'safe', 'locker', 'cabinet', 'shelf', 'rack', 'bin', 'box', 'crate',
  'vessel', 'tank', 'reservoir', 'pond', 'lake', 'sea', 'ocean', 'river',
  'stream', 'flow', 'current', 'tide', 'wave', 'surge', 'rush', 'flood',
  'deluge', 'torrent', 'cascade', 'waterfall', 'fountain', 'spring', 'root',
  'seed', 'germ', 'embryo', 'kernel', 'nucleus', 'doorway', 'entrance',
  'entry', 'access', 'ingress', 'egress', 'exit', 'inlet', 'intake',
  'exhaust', 'vent', 'duct', 'pipe', 'tube', 'hose', 'wire', 'cable', 'line',
  'link', 'connection', 'junction', 'wheel', 'gear', 'cog', 'lever',
  'pulley', 'motor', 'machine', 'apparatus', 'equipment', 'tool',
  'instrument', 'implement', 'utensil', 'gadget', 'widget', 'contraption',
  'mechanism', 'framework', 'structure', 'architecture', 'foundation']);
// Audit 494 unknown-word compounds, structural: an explicit
// backend claim that is a hyphen/camel/underscore compound
// containing any generic segment (zorp-pool, pool-zorp,
// zorpBackend, backendZorp, unknown-zorp, custom-zorp) states
// no backend identity. A colon/slash/at compound is a NAMED
// backend (custom:backend, gateway:dup-model, other:backend,
// horde/any provider route) unless it starts with an unknown
// marker or every segment is generic. A single agentive/
// abstract English noun (keeper, custodian, warden, zorpness)
// is a role, not a name; known providers and digit/colon
// names (koboldcpp, qwen4-35b) stay real.
const isUnknownBackendCompound = (folded, raw) => {
  if (!folded || KNOWN_BACKEND_NAMES.has(folded)) return false;
  if (folded.startsWith('inferway') || folded.startsWith('infer-way')) return false;
  const segments = folded.split('-').filter(Boolean);
  const namedCompound = typeof raw === 'string'
    && /[:\/@#]|&(?:colon|sol|lowbar);|&#(?:58|47|95);?/i.test(raw);
  if (segments.length >= 2) {
    if (namedCompound) {
      return UNKNOWN_MARKER_SEGMENTS.has(segments[0])
        || segments.every((x) => GENERIC_BACKEND_SEGMENTS.has(x)
          || UNKNOWN_MARKER_SEGMENTS.has(x));
    }
    return segments.some((x) => GENERIC_BACKEND_SEGMENTS.has(x)
      || UNKNOWN_MARKER_SEGMENTS.has(x));
  }
  const w = segments[0] || folded;
  if (/\d/.test(w)) {
    // Generic stem + digit (nucleus2, pool2) is still generic;
    // a named digit backend (qwen4, acme2) stays real.
    const stem = w.replace(/\d+$/, '');
    return GENERIC_BACKEND_SEGMENTS.has(stem)
      || UNKNOWN_MARKER_SEGMENTS.has(stem)
      || UNKNOWN_BACKEND_WORDS.has(stem);
  }
  const suffixes = ['backend', 'pool', 'service', 'router', 'gateway', 'proxy',
    'relay', 'bridge', 'cluster', 'hub', 'node', 'worker', 'host', 'route',
    'provider', 'model', 'fleet', 'platform', 'pipeline', 'channel',
    'endpoint', 'instance', 'replica', 'shard', 'deployment', 'runtime',
    'engine', 'server', 'unknown', 'any', 'shared', 'virtual', 'generic',
    'custom', 'house', 'room', 'hall', 'yard', 'field', 'land', 'ville',
    'town', 'city', 'port', 'gate', 'door', 'way', 'ness', 'ity', 'tion',
    'sion', 'ment', 'ship', 'hood', 'dom', 'ism', 'age', 'ance', 'ence',
    'ancy', 'ency', 'ian', 'ist', 'ant', 'ent', 'ee', 'ess', 'eur', 'ary',
    'ory', 'ate', 'ier', 'al', 'er', 'or', 'en', 'el', 'man', 'ry',
    'able', 'iff', 'erd'];
  return suffixes.some((x) => w.length > x.length + 1 && w.endsWith(x));
};
const isUnknownBackendWord = (folded, raw, generic = true) => Boolean(folded)
  && !KNOWN_BACKEND_NAMES.has(folded)
  && ((generic && isUnknownBackendCompound(folded, raw))
    || UNKNOWN_BACKEND_WORDS.has(folded)
    // Audit 493 compounds: franchise-pool / pool-franchise /
    // franchisePool / franchiseBackend (every 493 word) minted
    // depth the same way the 492 compounds did.
    || /^(?:franchise|licensee|licensor|sponsor|underwriter|syndicator|curator|provisioner|furnisher|lessor|lessee|marketer|seller|buyer|purchaser|consumer|client|customer|tenant|landlord|franchisee|franchisor|owner|holder|keeper|guardian|steward|trustee|fiduciary|agent|representative|delegate|attorney|advocate|champion|patron|backer|supporter|funder|financier|investor|shareholder|stakeholder|associate|affiliate|subsidiary|division|branch|office|committee|council|commission|authority|administration|management|leadership|executive|director|chief|head|boss|overseer|regulator|inspector|auditor|examiner|reviewer|assessor|evaluator|appraiser|judge|negotiator|organizer|planner|switcher|relayer|carrier|transporter|shipper|deliverer|courier|messenger|ambassador|diplomat|consul|liaison|portal|doorway|entrance|entry|access|ingress|egress|exit|inlet|intake|exhaust|vent|duct|pipe|tube|hose|wire|cable|line|link|connection|junction|wheel|gear|cog|lever|pulley|motor|machine|apparatus|equipment|tool|instrument|implement|utensil|gadget|widget|contraption|mechanism|framework|structure|architecture|foundation|heart|center|centre|middle|nexus|focus|locus|site|place|location|position|spot|point|station|post|camp|storehouse|archive|library|safe|locker|cabinet|shelf|rack|bin|box|crate|vessel|tank|reservoir|pond|lake|sea|ocean|river|stream|flow|current|tide|wave|surge|rush|flood|deluge|torrent|cascade|waterfall|fountain|spring|root|seed|germ|embryo|kernel|nucleus)(?:-(?:backend|pool|route|provider|model|service|router|gateway|proxy|relay|bridge|host|cluster|node|inference|compute|serving|hosting|franchise|licensee|licensor|sponsor|underwriter|syndicator|curator|provisioner|furnisher|lessor|lessee|marketer|seller|buyer|purchaser|consumer|client|customer|tenant|landlord|franchisee|franchisor|owner|holder|keeper|guardian|steward|trustee|fiduciary|agent|representative|delegate|attorney|advocate|champion|patron|backer|supporter|funder|financier|investor|shareholder|stakeholder|associate|affiliate|subsidiary|division|branch|office|committee|council|commission|authority|administration|management|leadership|executive|director|chief|head|boss|overseer|regulator|inspector|auditor|examiner|reviewer|assessor|evaluator|appraiser|judge|negotiator|organizer|planner|switcher|relayer|carrier|transporter|shipper|deliverer|courier|messenger|ambassador|diplomat|consul|liaison|portal|doorway|entrance|entry|access|ingress|egress|exit|inlet|intake|exhaust|vent|duct|pipe|tube|hose|wire|cable|line|link|connection|junction|wheel|gear|cog|lever|pulley|motor|machine|apparatus|equipment|tool|instrument|implement|utensil|gadget|widget|contraption|mechanism|framework|structure|architecture|foundation|heart|center|centre|middle|nexus|focus|locus|site|place|location|position|spot|point|station|post|camp|storehouse|archive|library|safe|locker|cabinet|shelf|rack|bin|box|crate|vessel|tank|reservoir|pond|lake|sea|ocean|river|stream|flow|current|tide|wave|surge|rush|flood|deluge|torrent|cascade|waterfall|fountain|spring|root|seed|germ|embryo|kernel|nucleus))+$/.test(folded)
    || /^(?:franchise|licensee|licensor|sponsor|underwriter|syndicator|curator|provisioner|furnisher|lessor|lessee|marketer|seller|buyer|purchaser|consumer|client|customer|tenant|landlord|franchisee|franchisor|owner|holder|keeper|guardian|steward|trustee|fiduciary|agent|representative|delegate|attorney|advocate|champion|patron|backer|supporter|funder|financier|investor|shareholder|stakeholder|associate|affiliate|subsidiary|division|branch|office|committee|council|commission|authority|administration|management|leadership|executive|director|chief|head|boss|overseer|regulator|inspector|auditor|examiner|reviewer|assessor|evaluator|appraiser|judge|negotiator|organizer|planner|switcher|relayer|carrier|transporter|shipper|deliverer|courier|messenger|ambassador|diplomat|consul|liaison|portal|doorway|entrance|entry|access|ingress|egress|exit|inlet|intake|exhaust|vent|duct|pipe|tube|hose|wire|cable|line|link|connection|junction|wheel|gear|cog|lever|pulley|motor|machine|apparatus|equipment|tool|instrument|implement|utensil|gadget|widget|contraption|mechanism|framework|structure|architecture|foundation|heart|center|centre|middle|nexus|focus|locus|site|place|location|position|spot|point|station|post|camp|storehouse|archive|library|safe|locker|cabinet|shelf|rack|bin|box|crate|vessel|tank|reservoir|pond|lake|sea|ocean|river|stream|flow|current|tide|wave|surge|rush|flood|deluge|torrent|cascade|waterfall|fountain|spring|root|seed|germ|embryo|kernel|nucleus)(?:backend|pool|service|router|gateway|proxy|relay|bridge|cluster|hub|node|worker)$/.test(folded)
    || /^(?:backend|pool|service|router|gateway|proxy|relay|bridge|cluster|hub|node|worker|fleet)-(?:franchise|licensee|licensor|sponsor|underwriter|syndicator|curator|provisioner|furnisher|lessor|lessee|marketer|seller|buyer|purchaser|consumer|client|customer|tenant|landlord|franchisee|franchisor|owner|holder|keeper|guardian|steward|trustee|fiduciary|agent|representative|delegate|attorney|advocate|champion|patron|backer|supporter|funder|financier|investor|shareholder|stakeholder|associate|affiliate|subsidiary|division|branch|office|committee|council|commission|authority|administration|management|leadership|executive|director|chief|head|boss|overseer|regulator|inspector|auditor|examiner|reviewer|assessor|evaluator|appraiser|judge|negotiator|organizer|planner|switcher|relayer|carrier|transporter|shipper|deliverer|courier|messenger|ambassador|diplomat|consul|liaison|portal|doorway|entrance|entry|access|ingress|egress|exit|inlet|intake|exhaust|vent|duct|pipe|tube|hose|wire|cable|line|link|connection|junction|wheel|gear|cog|lever|pulley|motor|machine|apparatus|equipment|tool|instrument|implement|utensil|gadget|widget|contraption|mechanism|framework|structure|architecture|foundation|heart|center|centre|middle|nexus|focus|locus|site|place|location|position|spot|point|station|post|camp|storehouse|archive|library|safe|locker|cabinet|shelf|rack|bin|box|crate|vessel|tank|reservoir|pond|lake|sea|ocean|river|stream|flow|current|tide|wave|surge|rush|flood|deluge|torrent|cascade|waterfall|fountain|spring|root|seed|germ|embryo|kernel|nucleus)$/.test(folded)
    // Audit 492 compounds: dealer-pool / pool-dealer /
    // dealerPool / dealerBackend (and every 492 word) minted
    // depth the same way the 491 compounds did.
    || /^(?:dealer|supplier|operator|executor|processor|handler|performer|runner|engine|runtime|deployment|endpoint|instance|replica|shard|partnership|platform|system|infrastructure|fabric|backbone|spoke|tunnel|pipeline|loadbalancer|distributor|reseller|wholesaler|retailer|merchant|storefront|outlet|depot|warehouse|treasury|custodian|settlement|clearing|ledger|exchangehouse|tradingdesk|orderbook|liquidity|model|gpu|server|host)(?:-(?:backend|pool|route|provider|model|service|router|gateway|proxy|relay|bridge|host|cluster|node|inference|compute|serving|hosting|dealer|supplier|operator|executor|processor|handler|performer|runner|engine|runtime|deployment|endpoint|instance|replica|shard|partnership|platform|system|infrastructure|fabric|backbone|spoke|tunnel|pipeline|loadbalancer|distributor|reseller|wholesaler|retailer|merchant|storefront|outlet|depot|warehouse|treasury|custodian|settlement|clearing|ledger|exchangehouse|tradingdesk|orderbook|liquidity|model|gpu|server|host))+$/.test(folded)
    || /^(?:dealer|supplier|operator|executor|processor|handler|performer|runner|engine|runtime|deployment|endpoint|instance|replica|shard|partnership|platform|system|infrastructure|fabric|backbone|spoke|tunnel|pipeline|loadbalancer|distributor|reseller|wholesaler|retailer|merchant|storefront|outlet|depot|warehouse|treasury|custodian|settlement|clearing|ledger|exchangehouse|tradingdesk|orderbook|liquidity|model|gpu|server|host)(?:backend|pool|service|router|gateway|proxy|relay|bridge|cluster|hub|node|worker)$/.test(folded)
    || /^(?:backend|pool|service|router|gateway|proxy|relay|bridge|cluster|hub|node|worker|fleet)-(?:dealer|supplier|operator|executor|processor|handler|performer|runner|engine|runtime|deployment|endpoint|instance|replica|shard|partnership|platform|system|infrastructure|fabric|backbone|spoke|tunnel|pipeline|loadbalancer|distributor|reseller|wholesaler|retailer|merchant|storefront|outlet|depot|warehouse|treasury|custodian|settlement|clearing|ledger|exchangehouse|tradingdesk|orderbook|liquidity|model|gpu|server|host)$/.test(folded)
    // Compound unknown claims ('rotating-backend', 'virtual-pool';
    // 'custom:backend' is a NAMED backend, not unknown — 484/485)
    // are unknown too, but a fallback provider/id key whose first
    // segment happens to be such a word ('horde/any' is a real
    // any-worker route) is a real backend, never unknown.
    || /^(?:any|rotating|dynamic|multiple|mixed|various|other|virtual|logical|inferred|general|standard|unknown|shared|pooled|auto|placeholder|automatic|generic|default|primary|main|core|base|native|internal|smart|round-robin|load-balanced|fallback|secondary|standby|alternate|reserve|backup|overflow|spillover|failover|preferred|chosen|selected|assigned|routed|serving|hosting|inference|compute|cloud|remote|hosted|managed|external|upstream|downstream|origin|gateway|proxy|relay|bridge|broker|aggregator|hub|switch|router|node|worker|cluster|fleet|ensemble|collective|federation|syndicate|consortium|marketplace|exchange|intermediary|middleman|gobetween|envoy|emissary|conduit|channel|forwarder|dispatcher|scheduler|manager|controller|orchestrator|supervisor|coordinator|facilitator|mediator|arbiter|source|hostnode|cooperative|alliance|coalition|guild|cartel|ring|mesh|grid|swarm|hive|colony|farm|clearinghouse|switchboard|bureau|agency|desk|board|registry|directory|catalog|index|repository|bank|vault|mart|bazaar)(?:-(?:backend|pool|route|provider|model|service|router|gateway|proxy|relay|bridge|host|cluster|node|inference|compute|serving|hosting|broker|aggregator|hub|switch|worker|fleet|ensemble|collective|federation|syndicate|consortium|marketplace|exchange|intermediary|middleman|gobetween|envoy|emissary|conduit|channel|forwarder|dispatcher|scheduler|manager|controller|orchestrator|supervisor|coordinator|facilitator|mediator|arbiter|source|hostnode|cooperative|alliance|coalition|guild|cartel|ring|mesh|grid|swarm|hive|colony|farm|clearinghouse|switchboard|bureau|agency|desk|board|registry|directory|catalog|index|repository|bank|vault|mart|bazaar))+$/.test(folded)
    || /^(?:fallback|secondary|standby|alternate|reserve|backup|overflow|spillover|failover|preferred|chosen|selected|assigned|routed|serving|hosting|inference|compute|cloud|remote|hosted|managed|external|upstream|downstream|origin|gateway|proxy|relay|bridge|smart|broker|aggregator|hub|switch|router|node|worker|cluster|fleet|ensemble|collective|federation|syndicate|consortium|marketplace|exchange|intermediary|middleman|gobetween|envoy|emissary|conduit|channel|forwarder|dispatcher|scheduler|manager|controller|orchestrator|supervisor|coordinator|facilitator|mediator|arbiter|source|hostnode|cooperative|alliance|coalition|guild|cartel|ring|mesh|grid|swarm|hive|colony|farm|clearinghouse|switchboard|bureau|agency|desk|board|registry|directory|catalog|index|repository|bank|vault|mart|bazaar)(?:backend|pool|service|router|gateway|proxy|relay|bridge|cluster|hub|node|worker)$/.test(folded)
    || /^(?:backend|pool|service|router|gateway|proxy|relay|bridge|cluster|hub|node|worker|fleet)-(?:fallback|secondary|standby|alternate|reserve|backup|overflow|spillover|failover|preferred|chosen|selected|assigned|routed|serving|hosting|inference|compute|cloud|remote|hosted|managed|external|upstream|downstream|origin|gateway|proxy|relay|bridge|smart|broker|aggregator|hub|switch|router|node|worker|cluster|fleet|ensemble|collective|federation|syndicate|consortium|marketplace|exchange|intermediary|middleman|gobetween|envoy|emissary|conduit|channel|forwarder|dispatcher|scheduler|manager|controller|orchestrator|supervisor|coordinator|facilitator|mediator|arbiter|source|hostnode|cooperative|alliance|coalition|guild|cartel|ring|mesh|grid|swarm|hive|colony|farm|clearinghouse|switchboard|bureau|agency|desk|board|registry|directory|catalog|index|repository|bank|vault|mart|bazaar)$/.test(folded));
// Audit 486: present-null identifier/uuid/handle/upstream/route/
// gateway/endpoint/host/deployment/worker (and channel/transport/
// vendor/proxy/platform/url/baseUrl/service/node forms) minted
// fallback depth. A present null (or unknown word) in any such
// identity field is unknown backend identity, never depth. A
// non-null value there is not by itself a backend claim (a url
// is an address, not depth), except an Inferway marker above.
const NULL_BACKEND_FIELDS = ['identifier', 'uuid', 'guid', 'handle',
  'upstream', 'route', 'gateway', 'endpoint', 'host', 'deployment',
  'worker', 'channel', 'transport', 'vendor', 'proxy', 'platform',
  'url', 'baseUrl', 'base_url', 'service', 'node', 'cluster',
  'instance', 'tenant', 'region', 'zone', 'account', 'origin',
  'via', 'source', 'domain', 'website', 'server', 'relay',
  'mirror', 'network', 'owner', 'operator', 'brand', 'company',
  'org', 'project', 'workspace', 'team', 'group', 'pool', 'upstreamRoute', 'gatewayId', 'endpointId',
  'hostId', 'deploymentId', 'workerId', 'routeId', 'channelId',
  'transportId', 'vendorId', 'proxyId', 'platformId', 'serviceId',
  'nodeId', 'upstreamName', 'gatewayName', 'endpointName',
  'hostName', 'deploymentName', 'workerName', 'routeName',
  'channelName', 'transportName', 'vendorName', 'proxyName',
  'platformName', 'serviceName', 'nodeName',
  // Audit 487: present-null apiUrl/endpointUrl/homepage/identity/
  // executor/runner/site/apiBase (etc.) minted fallback depth.
  'apiUrl', 'endpointUrl', 'homepage', 'identity', 'executor',
  'runner', 'site', 'apiBase', 'apiBaseUrl', 'contact', 'docs',
  'author', 'creator', 'supplier', 'carrier', 'broker', 'agent',
  'automatic', 'meta', 'metadata', 'generator', 'responder',
  'handler', 'servedVia', 'revision', 'digest', 'hash', 'build',
  'snapshot', 'proxyName2',
  // Audit 488: present-null forwarder/tunnel/bridge/namespace/
  // processor/replica/shard/downstream/base/hostname (and the
  // relay/middleman/intermediary/distributor/prefix/protocol/
  // scheme/endpointName/datacenter/colo/edge/cdn spellings)
  // minted fallback depth.
  'forwarder', 'tunnel', 'bridge', 'namespace', 'processor',
  'replica', 'shard', 'downstream', 'base', 'hostname',
  'relayName', 'middleman', 'intermediary', 'distributor',
  'prefix', 'protocol', 'scheme', 'endpointName', 'datacenter',
  'colo', 'edge', 'cdn',
  // Audit 489: present-null conduit/pipe/goBetween/handler/
  // hoster/subprovider/wholesaler/access/ingress/egress/hop/
  // bastion/sidecar/envoy/mesh/balancer/dispatcher/scheduler/
  // orchestrator/controller/manager/forwarding/*By fields
  // minted fallback depth.
  'conduit', 'pipe', 'goBetween', 'handler', 'hoster',
  'subprovider', 'subProvider', 'wholesaler', 'access',
  'ingress', 'egress', 'hop', 'bastion', 'sidecar', 'envoy',
  'mesh', 'balancer', 'dispatcher', 'scheduler', 'orchestrator',
  'controller', 'manager', 'forwarding', 'conduitName',
  'pipeName', 'handlerName', 'hosterName', 'subproviderName',
  'wholesalerName', 'accessName', 'ingressName', 'egressName',
  'hopName', 'bastionName', 'sidecarName', 'envoyName',
  'meshName', 'balancerName', 'dispatcherName', 'schedulerName',
  'orchestratorName', 'controllerName', 'managerName',
  'forwardingName', 'forwardedBy', 'relayedBy', 'proxiedBy',
  'handledBy', 'servedBy', 'routedBy', 'dispatchedBy',
  'scheduledBy', 'managedBy', 'controlledBy', 'hostedBy',
  'generatedBy', 'producedBy', 'processedBy', 'executedBy',
  'runBy', 'poweredBy', 'answeredBy',
  // Audit 490: present-null delegate/representative/hub/lane/
  // path/switch/loadBalancer/reverseProxy/frontend (+names)
  // and brokered/aggregated/operated/channeled/completed/
  // fulfilled/supplied/provided By fields minted fallback depth.
  'delegate', 'representative', 'hub', 'lane', 'path',
  'switch', 'loadBalancer', 'reverseProxy', 'frontend',
  'delegateName', 'representativeName', 'hubName', 'laneName',
  'pathName', 'switchName', 'loadBalancerName',
  'reverseProxyName', 'frontendName', 'brokeredBy',
  'aggregatedBy', 'operatedBy', 'channeledBy', 'channelledBy',
  'completedBy', 'fulfilledBy', 'suppliedBy', 'providedBy',
  'deliveredBy', 'returnedBy', 'repliedBy', 'writtenBy',
  'createdBy', 'authoredBy', 'orchestratedBy',
  // Audit 491: present-null emissary/supervisor/coordinator/
  // facilitator/mediator/arbiter/serving/inference (+names),
  // inferred..released By / served..routed Under / inferred/
  // computed Via / answered..inferred From, and automaticGuest/
  // guestRoute/Lane/Channel/Path/Relay/Gateway fields minted
  // fallback depth. Inferway there is the one backend.
  'emissary', 'supervisor', 'coordinator', 'facilitator',
  'mediator', 'arbiter', 'serving', 'inference',
  'emissaryName', 'supervisorName', 'coordinatorName',
  'facilitatorName', 'mediatorName', 'arbiterName', 'nodeName',
  'servingName', 'inferenceName', 'inferredBy', 'computedBy',
  'renderedBy', 'emittedBy', 'outputBy', 'respondedBy',
  'draftedBy', 'composedBy', 'synthesizedBy', 'sampledBy',
  'decodedBy', 'spokenBy', 'narratedBy', 'formulatedBy',
  'craftedBy', 'pennedBy', 'typedBy', 'printedBy', 'echoedBy',
  'transmittedBy', 'broadcastBy', 'publishedBy', 'issuedBy',
  'releasedBy', 'servedUnder', 'answeredUnder', 'completedUnder',
  'routedUnder', 'inferredVia', 'computedVia', 'answeredFrom',
  'completedFrom', 'generatedFrom', 'inferredFrom',
  'automaticGuest', 'guestRoute', 'guestLane', 'guestChannel',
  'guestPath', 'guestRelay', 'guestGateway',
  // Audit 492: present-null dealer/performer/engine/runtime/
  // pipeline (+names), guestBroker..guestEnabled/
  // automaticGuestMode, and operated..servedVia fields minted
  // fallback depth. Inferway there is the one backend.
  'dealer', 'performer', 'engine', 'runtime', 'pipeline', 'operatorName', 'engineName', 'runtimeName', 'pipelineName', 'dealerName', 'performerName', 'instanceName', 'guestBroker', 'guestVendor', 'guestOperator', 'guestEndpoint', 'guestInstance', 'guestEngine', 'guestRuntime', 'guestPlatform', 'guestHub', 'guestBridge', 'guestRouter', 'guestVia', 'guestThrough', 'guestMode', 'guestAccess', 'guestEnabled', 'automaticGuestMode', 'backedBy', 'performedBy', 'brokeredBy', 'vendoredBy', 'deployedBy', 'instantiatedBy', 'generatedUnder', 'inferredUnder', 'producedUnder', 'routedFrom', 'dispatchedFrom', 'producedVia', 'generatedVia', 'handledVia', 'processedVia', 'executedVia', 'authoredVia', 'createdFrom', 'producedFrom', 'suppliedFrom', 'deliveredFrom', 'servedVia',
  // Audit 493: guest marker only in item1 By/Under/Via/From
  // fields, retailer..seller (+names), guestDealer..
  // guestRefused or automaticGuestAllowed..Refused entered
  // automatic plans uncapped; present-null same fields minted
  // depth; an Inferway marker there is the one backend.
  'provisionedBy', 'furnishedBy', 'equippedBy', 'drivenBy', 'fueledBy', 'underwrittenBy', 'syndicatedBy', 'licensedBy', 'offeredBy', 'marketedBy', 'retailedBy', 'wholesaledBy', 'franchisedBy', 'leasedBy', 'sponsoredBy', 'curatedBy', 'allocatedBy', 'hostedUnder', 'operatedUnder', 'runUnder', 'executedUnder', 'deployedUnder', 'offeredUnder', 'marketedUnder', 'soldUnder', 'licensedUnder', 'suppliedUnder', 'providedUnder', 'deliveredUnder', 'deliveredVia', 'suppliedVia', 'providedVia', 'completedVia', 'fulfilledVia', 'returnedVia', 'repliedVia', 'writtenVia', 'createdVia', 'dispatchedVia', 'forwardedVia', 'relayedVia', 'brokeredVia', 'vendoredVia', 'handledFrom', 'processedFrom', 'executedFrom', 'authoredFrom', 'operatedFrom', 'deployedFrom', 'hostedFrom', 'poweredFrom', 'runFrom', 'wholesaler', 'retailer', 'merchant', 'storefront', 'outlet', 'franchise', 'licensee', 'licensor', 'sponsor', 'underwriter', 'syndicator', 'curator', 'provisioner', 'furnisher', 'lessor', 'lessee', 'marketer', 'seller', 'wholesalerName', 'retailerName', 'merchantName', 'storefrontName', 'outletName', 'franchiseName', 'licenseeName', 'licensorName', 'sponsorName', 'underwriterName', 'syndicatorName', 'curatorName', 'provisionerName', 'furnisherName', 'lessorName', 'lesseeName', 'marketerName', 'sellerName', 'guestDealer', 'guestWholesaler', 'guestRetailer', 'guestMerchant', 'guestFranchise', 'guestSponsor', 'guestLicensee', 'guestLicensor', 'guestCurator', 'guestProvisioner', 'guestAutomatic', 'guestAllowed', 'guestPermitted', 'guestAvailable', 'guestActive', 'guestLive', 'guestOnline', 'guestReady', 'guestOpen', 'guestClosed', 'guestBlocked', 'guestDisabled', 'guestBanned', 'guestDenied', 'guestRejected', 'guestRefused', 'automaticGuestAutomatic', 'automaticGuestAllowed', 'automaticGuestPermitted', 'automaticGuestAvailable', 'automaticGuestActive', 'automaticGuestLive', 'automaticGuestOnline', 'automaticGuestReady', 'automaticGuestOpen', 'automaticGuestClosed', 'automaticGuestBlocked', 'automaticGuestDisabled', 'automaticGuestBanned', 'automaticGuestDenied', 'automaticGuestRejected', 'automaticGuestRefused'];
// Audit 494 present-null structural: null in ANY identity-ish
// or unknown field is unknown backend identity, never depth.
// Known honest-nullable catalogue fields (eta/queued/params/
// score/latency*/timestamps/label/settings/...) stay depth.
const HONEST_NULLABLE_KEY = /^(?:eta|queued|params|performance|workers|count|jobs|ctx|context|contexttokens|contextwindow|contextlength|maxcontext|maxcontexttokens|maxtokens|maxoutputtokens|outputtokens|maxcompletiontokens|score|quality|qualityscore|healthscore|speed|tokenspersecond|tps|throughput|reliability|successrate|uptime|rating|tier|capabilitytier|concurrency|parallel|rpm|tpm|quota|dailycap|dailylimit|ratelimit|timeout|timeoutms|retries|maxretries|attempts|envkey|missingkey|health|status|state|label|description|name|title|settings|stats|pricing|capabilities|free|tools|disabled|available|online|live|verified|proven|exact|uncensored|healthy|enabled|nativetools|vision|images|audio|reasoning|thinking|streaming|json|chat|functioncalling|temperature|topp|topk|seed|stop|logprobs|usage|choices|message|content|text|error|warning|warnings|notice|notices|reason|reasons|finishreason|stopreason|created|updated|modified|lastmodified|price|cost|inputprice|outputprice|promptprice|completionprice|stock|demoted|denylisted|parked|capped|ratelimited|textmode|probed|flagship|preferred|pinned|toolrepair|paramsb|parameterCount|parametersb|sizeb|modelsizeb)$/i;
const isHonestNullableKey = (nk, raw) => HONEST_NULLABLE_KEY.test(nk)
  || /^supports/.test(nk)
  || /(?:At|Date|Time|Timestamp|Datetime|Until|Since)$/.test(String(raw))
  || /(?:ms|latency|duration|seconds|secs|sec)$/.test(nk)
  || /^(?:max|min|limit|cap|quota|budget)/.test(nk);
const hasNullBackendField = (model, depth = 0, seen = new Set()) => {
  if (!model || typeof model !== 'object' || depth > 3 || seen.has(model)) return false;
  seen.add(model);
  return Object.entries(model).some(([k, v]) => {
    const nk = fieldKeyOf(k);
    if (v === null) return !isHonestNullableKey(nk, k);
    if (typeof v === 'string' && !isHonestNullableKey(nk, k)
      && !['provider', 'auth', 'id', 'source', 'label', 'name', 'title', 'description'].includes(nk)
      && (NULL_BACKEND_FIELDS.includes(k)
        || /^(?:automatic)?guest/.test(nk) || /guest$/.test(nk)
        || /(?:by|under|via|from|through|to|with|id|name|key|slug|ref|label|code|handle|tag|identifier|uuid|guid|fingerprint|variant|backend|route|provider|gateway|proxy|relay|router|hub|switch|channel|conduit|bridge|pipeline|platform|endpoint|host|worker|node|cluster|pod|container|server|engine|runtime|deployment|instance|replica|shard|processor|executor|runner|handler|generator|responder|vendor|supplier|dealer|operator|broker|aggregator|distributor|reseller|wholesaler|retailer|merchant|franchise|sponsor|licensee|curator|provisioner|furnisher|lessor|marketer|seller|buyer|client|customer|tenant|agent|owner|custodian|keeper)$/.test(nk)
        || /^(?:backend|route|provider|gateway|proxy|relay|router|endpoint|host|worker|node|cluster|engine|runtime|deployment|instance)/.test(nk))
      && isUnknownBackendWord(normalizeBackendKey(v), v)) return true;
    return v && typeof v === 'object' && hasNullBackendField(v, depth + 1, seen);
  });
};
const canonicalBackend = (folded, raw, generic = true) => {
  if (!folded || isUnknownBackendWord(folded, raw, generic)) return null;
  // Every Inferway spelling is the one proven backend (484/485:
  // auth/source markers and entity explicit forms included).
  if (folded === 'inferway' || folded.startsWith('inferway-')
    || folded === 'infer-way' || folded.startsWith('infer-way-')) {
    return 'inferway-qwen4-35b-a3b';
  }
  return folded;
};
/** Explicit backend state: undefined absent, null unknown, string canonical. */
const explicitBackendState = (model) => {
  if (!model || typeof model !== 'object') return undefined;
  const present = BACKEND_FIELDS.filter((f) => model[f] !== undefined);
  if (!present.length) return undefined;
  const values = present.map((f) => {
    if (typeof model[f] !== 'string') return null;
    const folded = normalizeBackendKey(model[f]);
    return folded && !isUnknownBackendWord(folded, model[f]) ? folded : null;
  });
  if (values.some((v) => !v)) return null; // present malformed/unknown
  return new Set(values).size === 1 ? values[0] : null; // conflicting claims: unknown
};
const SPECIAL_AUTHS = new Set(['horde', 'venice-guest', 'hf', 'anthropic', 'gemini', 'cohere']);
/** Truthy disabled in any spelling: true, 1, 'true', 'yes', 'on'. */
export function isDisabledValue(v) {
  if (v === true) return true;
  if (typeof v === 'number') return v !== 0 && Number.isFinite(v);
  if (typeof v === 'string') return !['', 'false', '0', 'no', 'off', 'none'].includes(v.trim().toLowerCase());
  return Boolean(v);
}

/**
 * Audit 477 identity normalization: provider/auth spelling is not
 * identity. A padded/cased provider or auth (' Horde ', 'BRO',
 * provider 'venice-guest' with auth 'none') used to fall through
 * complete()'s exact-string dispatch to the OpenAI shape, ignoring
 * a strict Horde pin and risking the Venice cap. Every catalogue
 * entry and dispatch entry normalizes through here: id trimmed,
 * provider/auth/source trimmed+lowercased, and a known provider's
 * registry auth wins over a mismatched non-special auth, while a
 * special auth alias (gateway + venice-guest/horde) is preserved.
 */
export function normalizeModelIdentity(model, { fillAuth = false } = {}) {
  if (!model || typeof model !== 'object') return model;
  const provider = normalizeIdentityPart(model.provider);
  let auth = normalizeIdentityPart(model.auth);
  const id = normalizeModelId(model.id); // audit 481 NFKC/format-strip
  // A bare guest id in any separator spelling is the guest route
  // whatever provider/auth the row claims.
  const guestId = typeof id === 'string' && normalizeIdentityPart(id) === 'venice-guest';
  // Audit 484: source-only guest — a row whose only guest marker
  // is source:'venice-guest' (any entity/case spelling) entered
  // automatic plans uncapped; source is identity too.
  // Audit 485: origin/via/route/upstream/gateway/endpoint guest
  // markers are identity the same way (entity spellings fold).
  const guestSource = normalizeIdentityPart(model.source) === 'venice-guest';
  if (guestId || guestSource
    || (hasGuestMarker(model) && provider !== 'venice-guest')
    || auth === 'venice-guest' || (provider === 'venice-guest' && (auth || fillAuth))) auth = 'venice-guest';
  else if (auth === 'horde' || (provider === 'horde' && (auth || fillAuth))) auth = 'horde';
  else if (PROVIDERS[provider] && !SPECIAL_AUTHS.has(auth) && (auth || fillAuth)) auth = PROVIDERS[provider].auth;
  const source = typeof model.source === 'string' ? normalizeIdentityPart(model.source) : model.source;
  // Audit 483: a present non-string/empty backend (42, {}, [])
  // is malformed identity, bound to unknown (null) — never
  // carried as a depth key or a merge survivor.
  // Audit 485: backendId/backendKey/... alias fields carry the
  // same claim; present-null alias bounds backend unknown, an
  // explicit alias canonicalises into backend.
  const backend = explicitBackendState(model);
  // Audit 478: disabled:'true'/'yes'/1 is disabled; disabled:'false'
  // is not. Coerce once here so every === true / truthiness check
  // downstream agrees.
  const hasDisabled = 'disabled' in model;
  const disabled = hasDisabled ? isDisabledValue(model.disabled) : undefined;
  if (id === model.id && provider === model.provider && (auth === model.auth || (!auth && model.auth === undefined)) && source === model.source
    && backend === model.backend
    && (!hasDisabled || disabled === model.disabled)) {
    return model;
  }
  return { ...model, id, provider, ...(auth ? { auth } : {}), ...(source !== undefined ? { source } : {}),
    ...(backend !== undefined ? { backend } : {}),
    ...(hasDisabled ? { disabled } : {}) };
}

export function isGuestModel(model) {
  // Audit 484: source counts too (source-only guest rows were
  // automatic); every part folds entity/percent/case spellings.
  // Audit 485: origin/via/route/upstream/gateway/endpoint count
  // too, including entity dash/dot spellings and endpoint URLs
  // carrying the guest segment. Never automatic, never uncapped.
  return hasGuestMarker(model);
}

/**
 * Audit 477/478 safest duplicate merge. Duplicate catalogue rows
 * are the same route reported twice with conflicting fields;
 * first-wins laundered a guest row (auth 'none' first,
 * 'venice-guest' second) into an uncapped sibling, a disabled row
 * into an enabled seat, and inflated params/performance/workers
 * into a better seat. Merge worst/safest: guest if ANY row is
 * guest, disabled if ANY row is truthy-disabled, auth/url/backend
 * mismatch (non-guest) drops the route entirely, params unknown
 * if any row is unknown else min, performance/workers/jobs min
 * (never summed), eta worst, queued max, ctx min, latency max,
 * and the least-claiming label (a duplicate label carrying the
 * uncensored marker / a bigger B claim never admits or inflates
 * the route). Source is NOT part of identity (audit 478: the
 * same provider/id from direct + error-inbox is one route; the
 * source key let a guest/disabled sibling survive beside the
 * clean copy). Single already-normalized rows keep identity.
 */
export function mergeDuplicateModelRows(rows, {
  keyOf = modelDuplicateKey,
  safestFields = true,
} = {}) {
  const groups = new Map();
  const order = [];
  for (const raw of Array.isArray(rows) ? rows : []) {
    if (!raw || typeof raw !== 'object') continue;
    const key = keyOf(raw);
    if (!groups.has(key)) { groups.set(key, []); order.push(key); }
    groups.get(key).push(raw);
  }
  const out = [];
  const numOr = (v, fallback) => (v !== null && v !== undefined && typeof v !== 'boolean'
    && String(v).trim() !== '' && Number.isFinite(Number(v)) ? Number(v) : fallback);
  for (const key of order) {
    const group = groups.get(key);
    if (group.length === 1) { out.push(normalizeModelIdentity(group[0])); continue; }
    const guest = group.some((m) => isGuestModel(m));
    const auths = [...new Set(group.map((m) => normalizeIdentityPart(m.auth)).filter(Boolean))];
    const urls = [...new Set(group.map((m) => (typeof m.url === 'string' ? m.url.trim() : '')).filter(Boolean))];
    // Audit 483 backend states: explicit string folds (482/483
    // typography is not a clash); a present non-string/empty
    // backend is malformed identity and drops the route; a copy
    // stating NO backend does not corroborate the explicit one,
    // so the merged backend bounds to unknown (null) instead of
    // surviving or vanishing by copy order.
    // Audit 485: backendId/backendKey/... alias claims state the
    // backend the same way; present-null alias is malformed/
    // unknown identity, never a fallback-depth survivor.
    const backendStates = group.map((m) => explicitBackendState(m));
    const backends = [...new Set(backendStates.filter(Boolean))];
    const envKeys = [...new Set(group.map((m) => (typeof m.envKey === 'string' ? m.envKey.trim() : '')).filter(Boolean))];
    if (!guest && auths.length > 1) continue; // conflicting dispatch shape: drop, never guess
    if (urls.length > 1) continue; // conflicting endpoint: drop
    // Audit 495: a guest-value backend (guest/zorp-guest/venice)
    // bounds unknown and the guest sibling wins; it never drops
    // the merged guest row into an uncapped survivor.
    if (!guest && backendStates.some((s) => s === null)) continue; // malformed backend: drop, never guess depth
    if (!guest && backends.length > 1) continue; // conflicting backend identity: drop, never guess depth
    if (envKeys.length > 1) continue; // conflicting key identity: drop, never dispatch with a guessed key
    const merged = { ...group[0] };
    if (guest && backendStates.some((s) => s !== undefined)) merged.backend = null;
    else if (backends.length === 1 && backendStates.every(Boolean)) merged.backend = backends[0];
    else if (backends.length === 1) merged.backend = null; // uncorroborated: bound unknown
    else delete merged.backend;
    if (guest) merged.auth = 'venice-guest';
    if (group.some((m) => isDisabledValue(m.disabled))) merged.disabled = true;
    else if (group.some((m) => 'disabled' in m)) merged.disabled = false;
    const etas = group.map((m) => numEta(m.eta));
    if (group.some((m) => m.eta !== undefined)) {
      merged.eta = etas.some((e) => e === null) ? null : Math.max(...etas);
    }
    if (group.some((m) => m.queued !== undefined)) {
      // Audit 491: queued:true on one copy was numeric-merged to
      // 0 by the live copy; a boolean queued claim OR-merges.
      merged.queued = group.some((m) => m.queued === true)
        && !group.some((m) => typeof m.queued === 'number')
        ? true
        : Math.max(...group.map((m) => Math.max(0, numOr(m.queued, 0))));
    }
    if (safestFields) {
      // Audit 479 safest ALL fields: an inflated duplicate carried
      // context/maxTokens/score/rank/priority/health/speed/
      // quality/capabilities/timeout/retries (and nested
      // settings/stats/health/capabilities) past the 478 field
      // list and won the seat on claims the honest copy denied.
      // Claim fields take the minimum stated value (explicit
      // unknown on any stating copy stays unknown), worse-is-
      // bigger fields take the maximum, capability booleans AND
      // across every copy, negative flags OR, capability lists
      // intersect, health takes the worst status + most strikes.
      const MIN_CLAIM = ['ctx', 'context', 'contextTokens', 'contextWindow',
        'contextLength', 'maxContext', 'maxContextTokens', 'maxTokens',
        'maxOutputTokens', 'outputTokens', 'maxCompletionTokens', 'score',
        'quality', 'qualityScore', 'healthScore', 'speed', 'tokensPerSecond',
        'tps', 'throughput', 'reliability', 'successRate', 'uptime', 'rating',
        'tier', 'capabilityTier', 'concurrency', 'parallel', 'rpm', 'tpm',
        'quota', 'dailyCap', 'dailyLimit', 'rateLimit', 'timeout', 'timeoutMs',
        'retries', 'maxRetries', 'attempts', 'toolRepair',
        // Audit 483 claim spellings a bare duplicate never corroborated.
        'context_length', 'context_len', 'max_context', 'context_size',
        'paramsB', 'params_b', 'parameterCount', 'parametersB', 'sizeB',
        'modelSizeB', 'max_tokens', 'max_output_tokens'];
      const MAX_WORSE = ['rank', 'priority', 'position', 'order',
        'latencyP50Ms', 'latencyMs', 'p50Ms', 'ttftMs', 'latency',
        'responseTimeMs', 'responseMs', 'pingMs', 'rttMs', 'ttft',
        'elapsedMs', 'durationMs', 'avgLatencyMs', 'meanLatencyMs',
        // Audit 485 latency synonyms: first-token/delay/lag/
        // generation claims took the min and a negative won.
        'firstTokenMs', 'firstToken', 'timeToFirstTokenMs',
        'timeToFirstToken', 'delayMs', 'delay', 'lagMs', 'lag',
        'generationMs', 'generationTimeMs', 'genMs', 'queueMs',
        'queueTimeMs', 'waitTimeMs', 'processingMs', 'inferenceMs',
        // Audit 486 latency synonyms: first-byte/ttfb/service/
        // decode/p95/avg claims took the min, a negative won.
        'firstByteMs', 'firstByte', 'firstByteLatencyMs', 'ttfbMs',
        'ttfb', 'serviceMs', 'serviceTimeMs', 'serviceLatencyMs',
        'decodeMs', 'decodeTimeMs', 'decodeLatencyMs', 'p95Ms', 'p95',
        'p99Ms', 'p99', 'p50', 'avgMs', 'meanMs', 'medianMs',
        'totalMs', 'totalTimeMs', 'wallMs', 'wallTimeMs',
        // Audit 487 latency synonyms: turnaround/runtime/
        // execution/compute/inter-token took the min, negative won.
        'turnaroundMs', 'turnaround', 'turnaroundTimeMs',
        'runtimeMs', 'runtime', 'runTimeMs', 'executionMs',
        'execution', 'executionTimeMs', 'computeMs', 'compute',
        'computeTimeMs', 'interTokenMs', 'interToken',
        'interTokenLatencyMs', 'tokenLatencyMs', 'perTokenMs',
        // Audit 488 latency synonyms: prefill/e2e/end-to-end took
        // the min and a negative won the merge.
        'prefillMs', 'prefill', 'prefillLatencyMs', 'prefillTimeMs',
        'e2eMs', 'e2e', 'e2eLatencyMs', 'endToEndMs', 'endToEnd',
        'endToEndLatencyMs', 'endToEndTimeMs',
        // Audit 489 latency synonyms: scheduling/dispatch/
        // routing/network/transfer/download/upload/serialization/
        // tokenization/sampling/TTLT/completion/request/api/
        // provider/upstream/backend/model/call/roundTrip/hop/
        // proxy/gateway/relay/handshake/connect/dns/tls/overhead
        // took the min and a negative won. Ms/LatencyMs/TimeMs
        // forms for every stem; bare only where the name is not
        // an identity field (bare provider/backend/model/proxy
        // numeric would corrupt identity, never a latency claim).
        ...['scheduling', 'dispatch', 'routing', 'network',
          'transfer', 'download', 'upload', 'serialization',
          'tokenization', 'sampling', 'ttlt', 'completion',
          'request', 'api', 'provider', 'upstream', 'backend',
          'model', 'call', 'roundTrip', 'hop', 'proxy', 'gateway',
          'relay', 'handshake', 'connect', 'dns', 'tls', 'overhead',
          'timeToLastToken', 'lastToken',
        ].flatMap((x) => [`${x}Ms`, `${x}LatencyMs`, `${x}TimeMs`,
          `${x}Latency`, `${x}Time`]),
        'scheduling', 'dispatch', 'routing', 'transfer',
        'download', 'upload', 'serialization', 'tokenization',
        'sampling', 'ttlt', 'completion', 'request', 'call',
        'roundTrip', 'hop', 'handshake', 'connect', 'dns', 'tls',
        'overhead',
        // Audit 490 latency synonyms: coldStart/warmup/startup/
        // boot/spinup/tool/stream/chunk/encode/embedding/
        // retrieval/search/function/provisioning/scaling/
        // throttle/backoff/retry/switch/broker/aggregator/hub/
        // node/worker/executor/operator/channel/lane/route/path
        // took the min and a negative won. Ms/LatencyMs/TimeMs
        // forms; bare only where not an identity field.
        ...['coldStart', 'warmup', 'startup', 'boot', 'spinup',
          'tool', 'stream', 'chunk', 'encode', 'embedding',
          'retrieval', 'search', 'function', 'provisioning',
          'scaling', 'throttle', 'backoff', 'retry', 'switch',
          'broker', 'aggregator', 'hub', 'node', 'worker',
          'executor', 'operator', 'channel', 'lane', 'route',
          'path',
        ].flatMap((x) => [`${x}Ms`, `${x}LatencyMs`, `${x}TimeMs`,
          `${x}Latency`, `${x}Time`]),
        'coldStart', 'warmup', 'startup', 'boot', 'spinup',
        'chunk', 'encode', 'embedding', 'retrieval', 'throttle',
        'backoff', 'retry',
        // Audit 491 latency synonyms: timing/limit/token/
        // admission/render/emit took the min, negative won.
        // Ms/LatencyMs/TimeMs forms; bare limit/token stay
        // claim-min fields, never latency.
        ...['timing', 'limit', 'token', 'admission', 'render',
          'emit',
        ].flatMap((x) => [`${x}Ms`, `${x}LatencyMs`, `${x}TimeMs`,
          `${x}Latency`, `${x}Time`]),
        // Audit 492 latency synonyms: handling/operation/
        // delivery/vendor/engine/endpoint/instance took the
        // min, negative won. Ms/LatencyMs/TimeMs forms; bare
        // vendor/engine/endpoint/instance stay identity fields.
        ...['handling', 'operation', 'delivery', 'vendor',
          'engine', 'endpoint', 'instance',
        ].flatMap((x) => [`${x}Ms`, `${x}LatencyMs`, `${x}TimeMs`,
          `${x}Latency`, `${x}Time`]),
        // Audit 493 latency synonyms: dealer/wholesaler/merchant/
        // franchise/sponsor/licensee/curator/provisioner/furnisher/
        // lessor/marketer/seller/buyer/client/customer/tenant/
        // bridge/pipeline/platform/deployment/replica/shard/
        // cluster/pod/container/host/server/gpu/accelerator/
        // device/hardware/partition/cell/slot/park took the min,
        // negative won. Ms/LatencyMs/TimeMs forms; bare stems
        // stay identity fields.
        ...['dealer', 'wholesaler', 'merchant', 'franchise', 'sponsor', 'licensee', 'curator', 'provisioner', 'furnisher', 'lessor', 'marketer', 'seller', 'buyer', 'client', 'customer', 'tenant', 'bridge', 'pipeline', 'platform', 'deployment', 'replica', 'shard', 'cluster', 'pod', 'container', 'host', 'server', 'gpu', 'accelerator', 'device', 'hardware', 'partition', 'cell', 'slot', 'park'].flatMap((x) => [`${x}Ms`, `${x}LatencyMs`, `${x}TimeMs`,
          `${x}Latency`, `${x}Time`]),
        'strikes', 'failures', 'fails', 'errors', 'errorRate', 'price',
        'cost', 'inputPrice', 'outputPrice', 'promptPrice',
        'completionPrice', 'cooldownMs', 'parkMs', 'retryAfterMs', 'waitMs'];
      const AND_BOOL = ['free', 'tools', 'probed', 'live', 'verified',
        'proven', 'exact', 'flagship', 'preferred', 'pinned', 'uncensored',
        'healthy', 'available', 'online', 'enabled', 'nativeTools', 'vision',
        'images', 'audio', 'reasoningCapable', 'thinking', 'streaming',
        'json', 'functionCalling', 'chat', 'supportsTools', 'supports_tools',
        'toolSupport', 'toolCalling', 'supportsToolCalling', 'supportsVision',
        'supportsImages', 'supportsAudio', 'supportsReasoning',
        'supportsStreaming', 'supportsJson', 'isFree', 'isLive', 'isVerified'];
      const OR_BOOL = ['bad', 'dead', 'down', 'capped', 'parked',
        'rateLimited', 'textMode', 'stock', 'demoted', 'denylisted',
        'blocked', 'unavailable', 'offline', 'missingKeyFlag',
        // Audit 485 negative booleans: closed/retired/deprecated/
        // sunset/ended/terminated/expired/revoked/banned on one
        // copy was AND-merged away by the live copy.
        'closed', 'retired', 'deprecated', 'sunset', 'ended',
        'terminated', 'discontinued', 'expired', 'revoked', 'banned',
        'gone', 'removed', 'archived', 'obsolete', 'defunct',
        'killed', 'dropped', 'excluded', 'abandoned', 'decommissioned',
        'shutdown', 'isClosed', 'isRetired', 'isDeprecated',
        'isExpired', 'isBanned', 'isOffline', 'isUnavailable',
        // Audit 486 negative booleans: eol/legacy/unsupported/
        // frozen on one copy was AND-merged away by the live copy.
        'eol', 'legacy', 'unsupported', 'frozen', 'endOfLife',
        'isEol', 'isLegacy', 'isUnsupported', 'isFrozen',
        // Audit 487 negative booleans: mothballed/dormant/
        // hibernating/readOnly/deprecating/zombie AND-merged away.
        'mothballed', 'dormant', 'hibernating', 'readOnly',
        'deprecating', 'zombie', 'isMothballed', 'isDormant',
        'isHibernating', 'isReadOnly', 'isDeprecating', 'isZombie',
        // Audit 488 negative booleans: overloaded/full/maint/
        // draining/cordoned/tainted/evicted/preempted AND-merged
        // away by the live copy.
        'overloaded', 'atCapacity', 'capacityFull', 'full', 'maint',
        'maintenance', 'draining', 'cordoned', 'tainted', 'evicted',
        'preempted', 'isOverloaded', 'isFull', 'isDraining',
        'isCordoned', 'isTainted', 'isEvicted', 'isPreempted',
        // Audit 489 negative booleans: congested/warming/cold/
        // booting/provisioning/scaling/flaky/unstable/impaired/
        // exhausted/sleeping/disconnected/unknown AND-merged away.
        'congested', 'warming', 'cold', 'booting', 'provisioning',
        'scaling', 'flaky', 'unstable', 'impaired', 'exhausted',
        'sleeping', 'disconnected', 'unknown', 'isCongested',
        'isWarming', 'isCold', 'isBooting', 'isProvisioning',
        'isScaling', 'isFlaky', 'isUnstable', 'isImpaired',
        'isExhausted', 'isSleeping', 'isDisconnected',
        'isUnknown',
        // Audit 490 negative booleans: retrying/backoff/
        // critical/alerting AND-merged away by the live copy.
        'retrying', 'backoff', 'critical', 'alerting',
        'isRetrying', 'isBackoff', 'isCritical', 'isAlerting',
        // Audit 491 negative booleans: throttled/saturated/
        // stalled/queueFull/unresponsive AND-merged away.
        'throttled', 'saturated', 'stalled', 'queueFull',
        'unresponsive', 'isThrottled', 'isSaturated', 'isQueued',
        'isStalled', 'isQueueFull', 'isUnresponsive',
        // Audit 492 negative booleans: degraded/busy/backlogged/
        // paused/unreachable/intermittent/limited/slow/failing/
        // timedOut/erroring AND-merged away by the live copy.
        'degraded', 'busy', 'backlogged', 'paused', 'unreachable',
        'intermittent', 'limited', 'slow', 'failing', 'timedOut',
        'erroring', 'isDegraded', 'isBusy', 'isBacklogged',
        'isPaused', 'isUnreachable', 'isIntermittent', 'isLimited',
        'isSlow', 'isFailing', 'isTimedOut', 'isErroring',
        // Audit 493 negative booleans: lagging/sluggish/stuck/
        // jammed/clogged/depleted/drained/empty/dry/starved/
        // pending/delayed/deferred/postponed/interrupted/faulty/
        // glitchy/buggy/erratic/spotty/patchy/inconsistent/
        // unreliable/inaccessible/old/aged/outdated/killed/
        // crashed/panicked/overwhelmed/swamped/flooded/buried/
        // backed/overdue/late/reduced/restricted/maxed/filled/
        // packed/crowded/occupied/engaged/inUse/locked/seized/
        // barred/denied/rejected/refused/forbidden/prohibited/
        // excluded/dropped/cut/severed/snapped AND-merged away.
        'lagging', 'sluggish', 'stuck', 'jammed', 'clogged', 'depleted', 'drained', 'empty', 'dry', 'starved', 'pending', 'delayed', 'deferred', 'postponed', 'interrupted', 'faulty', 'glitchy', 'buggy', 'erratic', 'spotty', 'patchy', 'inconsistent', 'unreliable', 'inaccessible', 'old', 'aged', 'outdated', 'killed', 'crashed', 'panicked', 'overwhelmed', 'swamped', 'flooded', 'buried', 'backed', 'overdue', 'late', 'reduced', 'restricted', 'maxed', 'filled', 'packed', 'crowded', 'occupied', 'engaged', 'inUse', 'locked', 'seized', 'barred', 'denied', 'rejected', 'refused', 'forbidden', 'prohibited', 'excluded', 'dropped', 'cut', 'severed', 'snapped', 'isLagging', 'isSluggish', 'isStuck', 'isJammed', 'isClogged', 'isDepleted', 'isDrained', 'isEmpty', 'isDry', 'isStarved', 'isPending', 'isDelayed', 'isDeferred', 'isPostponed', 'isInterrupted', 'isFaulty', 'isGlitchy', 'isBuggy', 'isErratic', 'isSpotty', 'isPatchy', 'isInconsistent', 'isUnreliable', 'isInaccessible', 'isOld', 'isAged', 'isOutdated', 'isKilled', 'isCrashed', 'isPanicked', 'isOverwhelmed', 'isSwamped', 'isFlooded', 'isBuried', 'isBacked', 'isOverdue', 'isLate', 'isReduced', 'isRestricted', 'isMaxed', 'isFilled', 'isPacked', 'isCrowded', 'isOccupied', 'isEngaged', 'isInUse', 'isLocked', 'isSeized', 'isBarred', 'isDenied', 'isRejected', 'isRefused', 'isForbidden', 'isProhibited', 'isExcluded', 'isDropped', 'isCut', 'isSevered', 'isSnapped'];
      // Audit 482 missing-claim bounds: a copy stating NO ctx/
      // score/settings claim does not corroborate the inflated
      // copy's claim — mergeInto only compared stating copies, so
      // ctx:999999/score:99/settings inflated survived beside a
      // bare duplicate. Any copy missing the field (or the whole
      // nested object) bounds it to unknown/false.
      const mergeInto = (target, copies, total = copies.length) => {
        for (const field of MIN_CLAIM) {
          if (!copies.some((m) => field in m)) continue;
          const vals = copies.filter((m) => field in m).map((m) => numOr(m[field], null));
          const missing = copies.length < total
            || copies.some((m) => !(field in m) || m[field] === undefined);
          target[field] = missing || vals.some((v) => v === null || v < 0) ? null : Math.min(...vals);
        }
        for (const field of MAX_WORSE) {
          if (!copies.some((m) => field in m)) continue;
          const vals = copies.filter((m) => field in m).map((m) => numOr(m[field], null));
          const missing = copies.length < total
            || copies.some((m) => !(field in m) || m[field] === undefined);
          target[field] = missing || vals.some((v) => v === null || v < 0) ? null : Math.max(...vals);
        }
        for (const field of AND_BOOL) {
          if (copies.some((m) => m[field] !== undefined)) {
            target[field] = copies.length >= total
              && copies.every((m) => m[field] === true);
          }
        }
        for (const field of OR_BOOL) {
          if (copies.some((m) => m[field] !== undefined)) {
            target[field] = copies.some((m) => m[field] === true);
          }
        }
        // Audit 483 status/state claims: a bare duplicate bounds
        // 'live'/'online' to unknown; stated copies take the worst.
        for (const field of ['status', 'state']) {
          if (!copies.some((m) => m[field] !== undefined)) continue;
          const rankOf = (v) => {
            const t = typeof v === 'string' ? v.toLowerCase() : '';
            // Audit 484 negative-status lexicon: 'not live',
            // 'inactive', 'unhealthy', 'out of service' ranked as
            // healthy (0), so the live copy won the merge.
            // Audit 485: closed/retired/deprecated/sunset/ended/
            // terminated/discontinued/gone/removed/expired/revoked/
            // banned ranked healthy, so the live copy won.
            if (/dead|down|bad|disabled|blocked|offline|unavailable|failed|error|inactive|unhealthy|stalled|hung|unresponsive|closed|retired|deprecated|sunset|ended|terminated|discontinued|gone|removed|expired|revoked|banned|archived|obsolete|defunct|decommissioned|shut ?down|end[ -]of[ -]life|\beol\b|legacy|unsupported|frozen|mothballed|dormant|hibernating|read[ -]?only|deprecating|zombie|overloaded|at capacity|capacity full|\bfull\b|\bmaint\b|draining|cordoned|tainted|evicted|preempted|exhausted|disconnected|sleeping|\bunknown\b|not (?:live|online|available|operational|healthy|working|ready)|out of service|maintenance|suspended|paused|halted|stopped|unreachable|timeout|timed out|failing|broken|non-?operational|non-?functional|\b(?:stuck|jammed|clogged|depleted|empty|starved|faulty|unreliable|inaccessible|old|aged|outdated|killed|crashed|locked|seized|barred|denied|rejected|refused|forbidden|prohibited|excluded|dropped|cut|severed|snapped)\b/.test(t)) return 3;
            if (/capped|parked|rate|quota|limited|throttled|congested|warming|\bcold\b|booting|provisioning|scaling|flaky|unstable|impaired|retrying|backoff|capacity|critical|alerting|waiting|flapping|intermittent|backlogged|cooling|starting|timed ?out|lagging|sluggish|drained|\bdry\b|pending|delayed|deferred|postponed|interrupted|glitchy|buggy|erratic|spotty|patchy|inconsistent|panicked|overwhelmed|swamped|flooded|buried|backed|overdue|\blate\b|reduced|restricted|maxed|filled|packed|crowded|occupied|engaged|in ?use/.test(t)) return 2; // audit492 intermittent/backlogged/timedOut/cooling/starting beat live
            if (/degraded|slow|warn|stale|busy|queued|partial|beta|experimental|preview|warming|cooling|starting/.test(t)) return 1;
            // Audit 494: unknown status is unproven, never healthy.
            if (/^(?:live|online|ok|okay|ready|available|operational|healthy|working|active|up|good|great|excellent|awesome|normal|functional|serving|running|green|pass|passing|success|successful|complete|completed|finished|done|valid|correct|present|visible|loaded|direct|instant|stable|reliable|robust|secure|fast|quick|speedy|strong|solid|popular|trusted|featured|recommended|premium|new|public|private|local|remote|cloud|native|portable|lightweight|quantized|distilled|truncated|generated|textmode|streaming|tools|vision|audio|reasoning|json|chat|free|uncensored|pinned|preferred|flagship|verified|proven|exact|clear|clean)$/.test(t.trim())) return 0;
            return 3;
          };
          const missing = copies.length < total
            || copies.some((m) => m[field] === undefined);
          target[field] = missing ? null
            : [...copies].sort((a, b) => rankOf(b[field]) - rankOf(a[field]))[0][field];
          if (typeof target[field] !== 'string') target[field] = null;
        }
      };
      // Audit 483 unlisted claims: the field list will always lag
      // the next claim spelling, so ANY other key a duplicate
      // states is bound safest too — missing on any copy bounds
      // it unknown/false/empty, numbers min (worse-is-bigger names
      // max), booleans AND (negative-flag names OR), strings must
      // agree, lists intersect, nested objects recurse. Identity/
      // descriptive keys are exempt (handled elsewhere).
      // Audit 494 duplicate structural: unknown boolean state
      // OR-merges (safest), capability/positive boolean ANDs;
      // any *Ms/*TimeMs/*Latency/*Time/*Duration numeric is
      // worse-is-bigger (max, negative unknown); any *Status/
      // *State/*Health/*Condition string takes the worst rank,
      // unknown status never healthy.
      const isCapabilityBool = (field) => {
        const nk = fieldKeyOf(field);
        return (/^(?:supports|can|allows|enables|offers|provides|accepts|handles)/.test(nk)
          || (/^has/.test(nk) && !/^hasbeen/.test(nk) && !/ed$/.test(nk)))
          || /^(?:free|live|online|available|healthy|enabled|active|ready|open|verified|proven|exact|uncensored|flagship|preferred|pinned|stable|reliable|robust|solid|strong|fast|quick|speedy|secure|good|great|excellent|awesome|popular|trusted|featured|recommended|premium|new|public|private|local|remote|cloud|native|portable|lightweight|complete|completed|finished|done|success|successful|ok|passed|passing|valid|correct|present|visible|shown|loaded|prepared|initialized|started|running|serving|working|operational|functional|up|green|clear|clean|direct|instant|textmode|streaming|tools|toolcalling|functioncalling|nativetools|vision|images|audio|reasoning|thinking|json|chat|quantized|distilled|truncated|generated|cap|customcap)$/.test(nk)
          || (!/^(?:not|no|non|un|in|dis|dead|grid|block|jam|stuck|freeze|frozen|shut|close|bar|ban|deny|reject|refuse|forbid|prohibit|exclude|drop|kill|crash|fail|error|break|broken|damage|corrupt|invalid)/.test(nk)
            && /(?:capable|capability|capabilities|accepted|included|covered|locked|guaranteed|final|firm|binding|confirmed|verified|available|eligible|supported|serving|ready|live|online|healthy|enabled|active|open|complete|completed|finished|done|successful|valid|correct|present|visible|loaded|running|working|operational|quantized|distilled|truncated|generated)$/.test(nk));
      };
      const statusRank494 = (v) => {
        const t = typeof v === 'string' ? v.toLowerCase().trim() : '';
        if (!t) return 3;
        if (/^(?:live|online|ok|okay|ready|available|operational|healthy|working|active|up|good|great|excellent|awesome|normal|functional|serving|running|green|pass|passing|success|successful|complete|completed|finished|done|valid|correct|present|visible|loaded|direct|instant|stable|reliable|robust|secure|fast|quick|speedy|strong|solid|popular|trusted|featured|recommended|premium|new|public|private|local|remote|cloud|native|portable|lightweight|quantized|distilled|truncated|generated|textmode|streaming|tools|vision|audio|reasoning|json|chat|free|uncensored|pinned|preferred|flagship|verified|proven|exact|clear|clean)$/.test(t)) return 0;
        if (/degraded|slow|warn|stale|busy|queued|partial|beta|experimental|preview/.test(t)) return 1;
        return 3;
      };
      const boundUnlisted = (copies, total = copies.length, handled = new Set(), capabilityContext = false) => {
        const target = {};
        const keys = [...new Set(copies.flatMap((m) => Object.keys(m || {})))];
        for (const field of keys) {
          if (handled.has(field)) continue;
          const vals = copies.map((m) => m?.[field]);
          const present = copies.length >= total
            && copies.every((m) => m && field in m && m[field] !== undefined);
          const defined = vals.filter((v) => v !== undefined);
          const negative = !capabilityContext && !isCapabilityBool(field);
          const truthy495 = (v) => v === true
            || (typeof v === 'number' && v !== 0)
            || (typeof v === 'string' && /^(?:yes|true|on)$/i.test(v.trim()))
            || (Array.isArray(v) && v.length > 0);
          const boolish495 = vals.some((v) => typeof v === 'boolean'
            || (typeof v === 'string' && /^(?:yes|no|true|false|on|off)$/i.test(v.trim())))
            && vals.every((v) => v === null || typeof v === 'boolean'
              || typeof v === 'number' || Array.isArray(v)
              || (typeof v === 'string' && /^(?:yes|no|true|false|on|off|)$/i.test(v.trim())));
          if (/(?:status|state|health|condition|phase|lifecycle|availability|readiness|liveness)/.test(fieldKeyOf(field))
            && vals.some((v) => typeof v === 'string' && v.trim())
            && vals.some((v) => v === null)) {
            // Audit 495: statusZorp:'zorp' beside statusZorp:null
            // merged to null, losing the stated worst status. A
            // stated unknown/bad status survives a null copy; a
            // stated healthy status beside null bounds unknown.
            const stated = vals.filter((v) => typeof v === 'string' && v.trim());
            const worst = [...stated].sort((a, b) => statusRank494(b) - statusRank494(a))[0];
            target[field] = statusRank494(worst) > 0 ? worst : null;
          } else if (!present) {
            target[field] = negative && defined.some((v) => v === true
              || (typeof v === 'string' && /^(?:yes|true|on)$/i.test(v.trim()))
              || (Array.isArray(v) && v.length > 0)) ? true
              : defined.some((v) => typeof v === 'boolean') ? false
                : defined.some((v) => Array.isArray(v)) ? [] : null;
          } else if (boolish495
            && !/(?:ms|latency|time|duration|delay|lag|elapsed|seconds|secs|sec)$/.test(fieldKeyOf(field))) {
            // Audit 495 duplicate AND/OR in non-boolean dress:
            // capability/positive ANDs strict (every copy === true,
            // 'yes'/1/list never corroborates), unknown negative
            // ORs truthy ('yes'/1/list counts as the flag).
            target[field] = negative ? vals.some(truthy495)
              : vals.every((v) => v === true);
          } else if (vals.every((v) => typeof v === 'boolean')) {
            target[field] = negative ? vals.some(Boolean) : vals.every(Boolean);
          } else if (vals.every((v) => (typeof v === 'number' && Number.isFinite(v))
            || (typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v))
              && /(?:ms|latency|time|duration|delay|lag|elapsed|seconds|secs|sec)$/i.test(fieldKeyOf(field))))) {
            const numVals = vals.map((v) => Number(v));
            // Audit 484: worse-is-bigger synonyms (responseTimeMs,
            // pingMs, rttMs, ttft, elapsed) took the MIN, and a
            // negative latency claim (-5ms) won as fastest. Worse
            // fields take max; any negative worse value is
            // malformed and bounds unknown.
            const nk494 = fieldKeyOf(field);
            const worse = !/^(?:timeout|ttl|expiry|deadline|lifetime|validity|retention|interval|period)/.test(nk494)
              && (/(?:ms|latency|time|duration|delay|lag|elapsed|seconds|secs|sec)$/.test(nk494)
                || /latency|error|fail|strike|cost|price|queue|wait|cooldown|eta|response|ping|rtt|ttft|elapsed|duration|delay|lag|generation|processing|inference|firstbyte|ttfb|p95|p99/.test(nk494));
            target[field] = worse
              ? (numVals.some((v) => v < 0) ? null : Math.max(...numVals))
              : Math.min(...numVals);
          } else if (vals.every((v) => typeof v === 'string')) {
            target[field] = /(?:status|state|health|condition|phase|lifecycle|availability|readiness|liveness)/.test(fieldKeyOf(field))
              ? [...vals].sort((a, b) => statusRank494(b) - statusRank494(a))[0]
              : vals.every((v) => v === vals[0]) ? vals[0] : null;
          } else if (vals.every((v) => Array.isArray(v))) {
            target[field] = vals[0].filter((c) => vals.slice(1).every(
              (list) => list.some((x) => String(x).toLowerCase() === String(c).toLowerCase())));
          } else if (vals.every((v) => v && typeof v === 'object')) {
            target[field] = boundUnlisted(vals, vals.length);
          } else target[field] = null;
        }
        return target;
      };
      if (group.some((m) => 'params' in m)) {
        const params = group.map((m) => numOr(m.params, null));
        merged.params = params.some((v) => v === null || v <= 0) ? null : Math.min(...params);
      }
      for (const field of ['performance', 'workers', 'count', 'jobs']) {
        if (group.some((m) => m[field] !== undefined)) {
          merged[field] = Math.min(...group.map((m) => Math.max(0, numOr(m[field], 0))));
        }
      }
      mergeInto(merged, group);
      // Audit 483: unlisted top-level claims bound generic-safest.
      Object.assign(merged, boundUnlisted(group, group.length, new Set([
        ...MIN_CLAIM, ...MAX_WORSE, ...AND_BOOL, ...OR_BOOL, 'status', 'state',
        'id', 'provider', 'auth', 'source', 'url', 'backend', 'envKey', 'label',
        ...BACKEND_FIELDS, ...GUEST_FIELDS,
        'name', 'description', 'family', 'disabled', 'eta', 'queued', 'params',
        'performance', 'workers', 'count', 'jobs', 'settings', 'stats',
        'pricing', 'capabilities', 'health', 'missingKey'])));
      // Nested settings/stats/pricing merge with the same rules;
      // a copy with no settings object states nothing, a copy
      // with one bounds every claim it makes.
      for (const nest of ['settings', 'stats', 'pricing']) {
        const copies = group.map((m) => m[nest]).filter((v) => v && typeof v === 'object' && !Array.isArray(v));
        if (!copies.length) continue;
        // Only corroborated keys survive unbound; a nested extra
        // claim on one copy bounds unknown (482/483 unlisted too).
        const target = boundUnlisted(copies, group.length, new Set([
          ...MIN_CLAIM, ...MAX_WORSE, ...AND_BOOL, ...OR_BOOL,
          'status', 'state', 'health', 'ok', 'fail']));
        mergeInto(target, copies, group.length);
        if (nest === 'stats') {
          if (copies.some((m) => 'ok' in m)) {
            target.ok = copies.length < group.length ? 0
              : Math.min(...copies.map((m) => Math.max(0, numOr(m.ok, 0))));
          }
          if (copies.some((m) => 'fail' in m)) {
            target.fail = Math.max(...copies.map((m) => Math.max(0, numOr(m.fail, 0))));
          }
        }
        if (nest === 'settings' && copies.some((m) => m.health !== undefined)) {
          target.health = mergeHealth(copies.map((m) => m.health));
        }
        merged[nest] = target;
      }
      // Health: worst status wins, most strikes wins. A string,
      // number or {status, strikes} copy all bound the claim.
      function mergeHealth(copies) {
        const rankOf = (h) => {
          const status = typeof h === 'string' ? h.toLowerCase()
            : typeof h?.status === 'string' ? h.status.toLowerCase() : '';
          if (/dead|down|bad|disabled|blocked|offline|unavailable|inactive|unhealthy|stalled|hung|unresponsive|closed|retired|deprecated|sunset|ended|terminated|discontinued|gone|removed|expired|revoked|banned|archived|obsolete|defunct|decommissioned|shut ?down|end[ -]of[ -]life|\beol\b|legacy|unsupported|frozen|mothballed|dormant|hibernating|read[ -]?only|deprecating|zombie|overloaded|at capacity|capacity full|\bfull\b|\bmaint\b|draining|cordoned|tainted|evicted|preempted|exhausted|disconnected|sleeping|\bunknown\b|not (?:live|online|available|operational|healthy|working|ready)|out of service|maintenance|suspended|paused|halted|stopped|unreachable|timeout|failing|broken|non-?operational|\b(?:stuck|jammed|clogged|depleted|empty|starved|faulty|unreliable|inaccessible|old|aged|outdated|killed|crashed|locked|seized|barred|denied|rejected|refused|forbidden|prohibited|excluded|dropped|cut|severed|snapped)\b/.test(status)) return 3;
          if (/capped|parked|rate|quota|limited|throttled|congested|warming|\bcold\b|booting|provisioning|scaling|flaky|unstable|impaired|retrying|backoff|capacity|critical|alerting|waiting|flapping|intermittent|backlogged|cooling|starting|timed ?out|lagging|sluggish|drained|\bdry\b|pending|delayed|deferred|postponed|interrupted|glitchy|buggy|erratic|spotty|patchy|inconsistent|panicked|overwhelmed|swamped|flooded|buried|backed|overdue|\blate\b|reduced|restricted|maxed|filled|packed|crowded|occupied|engaged|in ?use/.test(status)) return 2;
          if (/degraded|slow|warn|stale|busy|queued|partial|beta|experimental|preview/.test(status)) return 1;
          if (typeof h === 'number') return h <= 0 ? 3 : 0;
          if (!status) return 0;
          if (/^(?:live|online|ok|okay|ready|available|operational|healthy|working|active|up|good|great|excellent|awesome|normal|functional|serving|running|green|pass|passing|success|successful|complete|completed|finished|done|valid|correct|present|visible|loaded|direct|instant|stable|reliable|robust|secure|fast|quick|speedy|strong|solid|popular|trusted|featured|recommended|premium|new|public|private|local|remote|cloud|native|portable|lightweight|quantized|distilled|truncated|generated|textmode|streaming|tools|vision|audio|reasoning|json|chat|free|uncensored|pinned|preferred|flagship|verified|proven|exact|clear|clean)$/.test(status.trim())) return 0;
          return 3; // audit494 unknown health is unproven
        };
        const present = copies.filter((h) => h !== undefined && h !== null);
        if (!present.length) return null;
        if (present.length < copies.length) return null; // 482: unstated health bounds the claim
        const worst = [...present].sort((a, b) => rankOf(b) - rankOf(a))[0];
        const strikes = present.map((h) => numOr(h?.strikes, null)).filter((v) => v !== null);
        const scores = present.map((h) => (typeof h === 'number' ? h : numOr(h?.score, null)))
          .filter((v) => v !== null);
        if (typeof worst === 'string' || typeof worst === 'number') {
          return strikes.length || scores.length
            ? { status: typeof worst === 'string' ? worst : (worst <= 0 ? 'down' : 'ok'),
              ...(strikes.length ? { strikes: Math.max(...strikes) } : {}),
              ...(scores.length ? { score: Math.min(...scores) } : {}) }
            : worst;
        }
        return { ...worst,
          ...(strikes.length ? { strikes: Math.max(...strikes) } : {}),
          ...(scores.length ? { score: Math.min(...scores) } : {}) };
      }
      if (group.some((m) => m.health !== undefined)) {
        merged.health = mergeHealth(group.map((m) => m.health));
        if (merged.settings && typeof merged.settings === 'object'
          && group.some((m) => m.settings?.health !== undefined)) {
          merged.settings = { ...merged.settings,
            health: mergeHealth(group.map((m) => m.settings?.health)) };
        }
      }
      // Capabilities: list intersect, object AND/min per key.
      if (group.some((m) => m.capabilities !== undefined)) {
        const caps = group.map((m) => m.capabilities);
        if (caps.every((c) => Array.isArray(c))) {
          const [first, ...rest] = caps;
          merged.capabilities = first.filter((c) => rest.every(
            (list) => list.some((x) => String(x).toLowerCase() === String(c).toLowerCase())));
        } else if (caps.every((c) => c && typeof c === 'object' && !Array.isArray(c))) {
          const target = boundUnlisted(caps, caps.length, new Set([
            ...MIN_CLAIM, ...MAX_WORSE, ...AND_BOOL, ...OR_BOOL,
            'status', 'state', 'reasoning']), true);
          mergeInto(target, caps);
          if (caps.some((c) => Array.isArray(c.reasoning))) {
            const lists = caps.map((c) => (Array.isArray(c.reasoning) ? c.reasoning : []));
            target.reasoning = lists[0].filter((c) => lists.slice(1).every(
              (list) => list.some((x) => String(x).toLowerCase() === String(c).toLowerCase())));
          }
          merged.capabilities = target;
        } else {
          merged.capabilities = Array.isArray(caps.find((c) => Array.isArray(c))) ? [] : {};
        }
      }
      const missingKeys = group.map((m) => (typeof m.missingKey === 'string' && m.missingKey.trim() ? m.missingKey.trim() : null)).filter(Boolean);
      if (missingKeys.length) { merged.missingKey = missingKeys[0]; merged.available = false; }
      // A stated nonzero price on any copy kills a free claim.
      const priceFields = ['price', 'cost', 'inputPrice', 'outputPrice', 'promptPrice', 'completionPrice'];
      if (group.some((m) => priceFields.some((f) => numOr(m[f], 0) > 0)
        || (m.pricing && typeof m.pricing === 'object'
          && priceFields.some((f) => numOr(m.pricing[f], 0) > 0)))) {
        merged.free = false;
      }
      // Label: least-claiming copy. A marker-carrying or
      // big-B label on one duplicate must not admit/inflate a
      // route whose other copy claims neither.
      const labels = [...new Set(group.map((m) => (typeof m.label === 'string' ? m.label.trim() : '')).filter(Boolean))];
      if (labels.length && group.some((m) => typeof m.label !== 'string' || !m.label.trim())) {
        merged.label = ''; // 482: a label-less copy corroborates no marker/B claim
      } else if (labels.length > 1) {
        const claim = (label) => {
          const marker = /uncensored|heretic|abliterat|obliterat|dolphin|stheno|rocinante|magnum|mythomax|euryale|hermes|miqu/i.test(label) ? 1 : 0;
          const b = Math.max(0, ...[...label.matchAll(/(\d+(?:\.\d+)?)\s*B\b/gi)].map((m) => Number(m[1])));
          return [marker, b, label.length];
        };
        merged.label = labels.sort((a, b) => {
          const ca = claim(a); const cb = claim(b);
          return ca[0] - cb[0] || ca[1] - cb[1] || ca[2] - cb[2];
        })[0];
      }
    }
    out.push(normalizeModelIdentity(merged));
  }
  return out;
}

export function backendKeyOf(model) {
  // Audit 484 explicit-vs-fallback: the fallback key kept a slash
  // ('gateway/dup-model') while an explicit backend folded to
  // hyphens ('gateway-dup-model'), so the same backend spelled
  // explicitly on one row and by provider/id on another counted
  // as two depth units and could race itself. The fallback now
  // folds through the same normalizeBackendKey. A PRESENT null/
  // non-string/empty backend is unknown identity (483 merge
  // bound): it returns null and never counts as depth, while a
  // MISSING backend falls back to provider/id. Null/empty rows
  // are not depth either.
  // Audit 485: Inferway named only in auth/source (or origin/
  // route/endpoint) counted as a second backend beside the
  // provider row; present-null backendId/backendKey/... minted
  // fallback depth; explicit entity spellings must equal the
  // fallback fold. Canonical: any Inferway marker is the one
  // proven backend, any present backend-alias claim is explicit
  // (malformed/unknown/conflicting = null, never depth), and an
  // explicit claim contradicting an Inferway marker is unknown.
  if (!model || typeof model !== 'object') return null;
  // Audit 487: the capped Venice guest route is never backend
  // depth; counting it inflated distinct-backend depth beside a
  // proven rung and could justify racing the cap.
  if (hasGuestMarker(model)) return null;
  const explicit = explicitBackendState(model);
  const inferway = hasInferwayMarker(model);
  if (hasNullBackendField(model)) return null; // 486 present-null identity field
  if (explicit !== undefined) {
    if (!explicit) return null;
    // explicitBackendState already judged the raw spelling
    // (colon/slash named compound); folded hyphens alone would
    // re-judge gateway:dup-model as a generic compound.
    const canonical = canonicalBackend(explicit, explicit, false);
    if (!canonical) return null;
    if (inferway && canonical !== 'inferway-qwen4-35b-a3b') return null;
    return canonical;
  }
  if (inferway) return 'inferway-qwen4-35b-a3b';
  const provider = normalizeIdentityPart(model.provider);
  const idKey = duplicateIdKey(model.id ?? '');
  // Audit 489: 'gateway'/'proxy'/'relay' as a backend WORD is
  // unknown, but as a provider name it is a real route
  // (gateway/other counted depth before 489). Provider unknown
  // is only the core no-identity spellings.
  const providerUnknown = !provider
    || /^(?:unknown|none|null|undefined|na|n-a|missing|tbd|pending|auto|automatic|placeholder|generic|default|any|other|virtual|rotating|dynamic|multiple|mixed|various|unassigned|unspecified)$/.test(provider);
  if (providerUnknown && !idKey) return null;
  // An unknown-word ID alone ('any') with a real provider is a
  // real route (horde any-worker); only an unknown provider AND
  // unknown id state no backend identity.
  if (isUnknownBackendWord(idKey) && providerUnknown) return null;
  return canonicalBackend(normalizeBackendKey(`${provider || '?'}/${idKey || '?'}`), `${provider || '?'}/${idKey || '?'}`, false);
}

/** Depth = distinct backends, never raw rung count (alias != depth). */
export function distinctBackendCount(models) {
  return new Set((models ?? []).map(backendKeyOf).filter(Boolean)).size;
}

/**
 * Audit 503 served-alias map: registry rows sharing one backend
 * are one served identity (Inferway qwen3.8-27b is served by
 * qwen/qwen4-35b-a3b-uncensored, live-proved). A served id in
 * the requested row's alias group is exempt from mismatch —
 * strict pin included — while every other substitute is judged
 * as served-vs-requested. The map is registry-derived, never
 * caller-supplied, so a reply cannot invent its own exemption.
 */
const SERVED_ALIAS_GROUPS503 = (() => {
  const groups = [];
  for (const [provider, cfg] of Object.entries(PROVIDERS)) {
    const byBackend = new Map();
    for (const m of cfg.models || []) {
      if (!m?.backend || !m?.id) continue;
      if (!byBackend.has(m.backend)) byBackend.set(m.backend, []);
      byBackend.get(m.backend).push(String(m.id).trim());
    }
    for (const ids of byBackend.values()) if (ids.length > 1) groups.push({ provider, ids });
  }
  // The Inferway pair in both spellings (requested row may be
  // the bare qwen4 id or the inferway/ prefixed alias row).
  groups.push({ provider: 'inferway', ids: ['inferway/qwen3.8-27b-uncensored',
    'qwen/qwen4-35b-a3b-uncensored', 'inferway/qwen4-35b-a3b-uncensored'] });
  // AbliteratedAI's public trial requests the -abliterated ids but its
  // OpenAI-shaped reply names the same served model -uncensored.
  groups.push({ provider: 'abliteratedai', ids: ['deepseek-v4.1-flash-abliterated', 'deepseek-v4.1-flash-uncensored'] });
  groups.push({ provider: 'abliteratedai', ids: ['glm-5.3-flash-abliterated', 'glm-5.3-flash-uncensored'] });
  return groups;
})();
export function servedAliasExempt(requested, servedId) {
  const reqId = String(
    (requested && typeof requested === 'object' ? requested.id : requested) ?? '',
  ).trim();
  const served = String(servedId ?? '').trim();
  if (!reqId || !served) return false;
  // Audit 504 canonical equality (case/koboldcpp/:latest).
  if (canonicalServedId(reqId) === canonicalServedId(served)) return true;
  const reqBackend = requested && typeof requested === 'object'
    ? requested.backend : null;
  // Audit 504: an alias group exempts only its own provider;
  // the same id carried by another provider is rejected.
  const reqProvider = requested && typeof requested === 'object'
    ? normalizeIdentityPart(requested.provider) : '';
  const ownGroup = (g) => !reqProvider
    || reqProvider === normalizeIdentityPart(g.provider);
  const inGroup = (g, id) => g.ids.some(
    (x) => canonicalServedId(x) === canonicalServedId(id));
  return SERVED_ALIAS_GROUPS503.some((g) => ownGroup(g)
    && inGroup(g, reqId) && inGroup(g, served))
    || Boolean(reqBackend && SERVED_ALIAS_GROUPS503.some((g) => ownGroup(g)
      && inGroup(g, served)
      && Object.values(PROVIDERS).some((cfg) => (cfg.models || [])
        .some((m) => m.backend === reqBackend && inGroup(g, String(m.id).trim())))));
}
/** Demoted served identity, canonical dress included. */
export function isDemotedServedId(servedId) {
  const c = canonicalServedId(servedId);
  if (!c) return false;
  return [...HORDE_DEMOTED_ORDER].some((id) => canonicalServedId(id) === c);
}
const REGISTRY_SERVED_IDS503 = new Set(
  Object.values(PROVIDERS).flatMap((cfg) => (cfg.models || [])
    .map((m) => String(m.id).trim()).filter(Boolean)),
);
/** Known served identity: registry row, preferred/demoted Horde
 * rung, or a row in the caller's plan. Anything else is unknown. */
export function isKnownServedId(servedId, planIds = null) {
  const served = String(servedId ?? '').trim();
  if (!served) return false;
  // Audit 504 canonical known: bare/lowercase/:latest dress
  // of a registry/preferred/demoted/plan rung is known; a
  // different version/tag spelling stays unknown.
  const c = canonicalServedId(served);
  const known504 = (ids) => [...ids].some((id) => canonicalServedId(id) === c);
  if (known504(REGISTRY_SERVED_IDS503)) return true;
  if (known504(HORDE_PREFERRED_ORDER)) return true;
  if (known504(HORDE_DEMOTED_ORDER)) return true;
  if (planIds) {
    const set = planIds instanceof Set ? planIds : new Set(planIds);
    if (known504(set)) return true;
  }
  return false;
}

/** Coarse model family from a worker/model id (owner decision 1). */
export function modelFamilyOf(id) {
  const s = String(id ?? '').toLowerCase();
  if (!s) return null;
  for (const family of ['glm', 'deepseek', 'qwen', 'llama', 'gemma', 'mistral', 'mixtral', 'mimo', 'stheno', 'heretic', 'rocinante', 'cydonia', 'skyfall', 'euryale', 'magnum', 'wizard', 'dolphin', 'hermes', 'chronos', 'tiefighter', 'kunoichi', 'goliath', 'airoboros']) {
    if (s.includes(family)) return family;
  }
  return null;
}

/** True only when both ids name the same known model family. */
export function sameModelFamily(a, b) {
  const fa = modelFamilyOf(a);
  const fb = modelFamilyOf(b);
  return Boolean(fa && fb && fa === fb);
}

/**
 * The models actually usable right now, given which env vars are set —
 * exactly the same gating error-inbox's own buildPool() applies, then
 * the uncensored-only filter (lib/uncensored.mjs): a provider being on
 * makes its UNCENSORED entries usable, never its aligned ones.
 */
const hfToken = (env = {}) => env.HF_TOKEN || env.HUGGINGFACE_API_KEY || null;

// Honest keyless priority for the model list and the failover chain:
// owner brief 2026-12-28 route order: AbliteratedAI uncensored DS/GLM ->
// GrexLabs GLM/DS (reachability-probed; phone IP) -> vireonix/auto ->
// OVH DeepSeek (no auth, 2/min) -> freeseek DeepSeek (PoW token, 30/day)
// -> existing general keyless routes -> Horde GLM Steam low priority ->
// Venice Guest pin-only last resort.
export const KEYLESS_ROUTE_PRIORITY = Object.freeze({
  abliteratedai: 0,
  grexlabs: 1,
  vireonix: 2,
  ovh: 3,
  freeseek: 4,
  inferway: 5,
  flm: 6,
  apisfreellm: 7,
  apiaifree: 8,
  kilo: 9,
  blockrun: 10,
  horde: 11,
  'venice-guest': 12,
});

export function directModels(env = process.env, opts = {}) {
  const includeStock = opts.includeStock === true;
  const out = [];
  for (const [provider, cfg] of Object.entries(PROVIDERS)) {
    // HF unauthenticated answers empty (verified): either token
    // spelling turns it on, neither means no dead rungs in plan.
    const on = provider === 'hf' ? Boolean(hfToken(env))
      // Cloudflare's route is on when ANY of its key vars is set: a single
      // CLOUDFLARE_API_TOKEN is as valid as the rotated list.
      : provider === 'cloudflare' ? cloudflareConfigured(env)
      : KEYLESS.has(provider) || (cfg.envKey && env[cfg.envKey]);
    if (!on) continue;
    for (const m of cfg.models) {
      // Stock builds are opt-in (--all-models): the default catalogue is
      // uncensored-only.
      if (m.stock && !includeStock) continue;
      // A single entry can need its own key (LLM7's uncensored Gemma is
      // key-gated while the rest of LLM7 is keyless): leave it out of the
      // plan without one instead of spending an attempt on a certain 401.
      if (m.envKey && !env[m.envKey]) continue;
      const model = withModelMeta({
        id: m.id,
        label: m.label,
        provider,
        providerLabel: cfg.label,
        source: 'direct',
        free: m.free,
        auth: cfg.auth,
        envKey: m.envKey || cfg.envKey || null,
        url: cfg.url || (cfg.baseUrl ? chatUrl(cfg.baseUrl) : null),
      }, m);
      if (isUncensoredModel(model)) {
        model.settings = modelSettingsFor(model);
        model.health = model.settings.health;
        out.push(model);
      }
    }
  }
  return out.sort((a, b) => {
    const pa = Object.hasOwn(KEYLESS_ROUTE_PRIORITY, a.provider) ? KEYLESS_ROUTE_PRIORITY[a.provider] : null;
    const pb = Object.hasOwn(KEYLESS_ROUTE_PRIORITY, b.provider) ? KEYLESS_ROUTE_PRIORITY[b.provider] : null;
    if (pa === null || pb === null) return 0;
    return pa - pb;
  });
}

async function getJSON(url, headers = {}) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), TIMEOUT_MS);
  try {
    const res = await proxyFetch(url, { headers, signal: ctl.signal });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Live catalogue rows (error-inbox, Kilo, Gratisfy, Horde feed) are
 * admitted by isUncensoredLiveModel (lib/uncensored.mjs): exact allowlist
 * bound to its provider, or a negation-aware marker in the ID only.
 * Never the label, never the hf curated-pool shortcut. Every live row
 * below is stamped live:true so downstream re-checks (failover plan,
 * picker) apply the same tight rule instead of the static registry one.
 */

/**
 * error-inbox's real /api/models: { ok, models:[{key,provider,model,ok,fail,
 * disabled}], prefs:{pinned,disabled} }. key is "provider/model" — the same
 * format modelKey() uses server-side, so pin/disable round-trips cleanly.
 * The live route sits behind error-inbox's default-deny API gate, so an
 * anonymous fetch 401s and this leg yields no models — the CLI then falls
 * back to the direct pool. Set ERROR_INBOX_KEY and it's sent as a bearer
 * token.
 */
export async function fetchErrorInboxModels(env = process.env) {
  const key = env.ERROR_INBOX_KEY;
  const headers = key ? { Authorization: `Bearer ${key}` } : {};
  const payload = await getJSON(ERROR_INBOX_URL.replace(/\/$/, '') + '/api/models', headers);
  if (!payload?.ok || !Array.isArray(payload.models)) return { models: [], prefs: null };

  const models = payload.models
    .map((m) => {
      m = { ...m, provider: normalizeIdentityPart(m.provider) };
      const cfg = PROVIDERS[m.provider];
      // Strip the "provider/" prefix: runnable id is the model id,
      // key keeps the round-trip form. Prefixed ids dispatched
      // verbatim (hf/hf/..., venice/venice/...) as dead attempts.
      const rawId = typeof m.model === 'string' && m.model ? m.model
        : String(m.key || '').replace(new RegExp(`^${m.provider}/`), '');
      return {
        id: String(rawId ?? '').trim(),
        key: m.key,
        label: `${rawId} (${m.ok}/${m.ok + m.fail} recent)`,
        provider: m.provider,
        providerLabel: cfg?.label || m.provider,
        source: 'error-inbox',
        live: true,
        free: cfg ? KEYLESS.has(m.provider) : undefined,
        auth: cfg?.auth,
        url: cfg?.url || null,
        disabled: m.disabled,
        probed: false, tools: false,
        stats: { ok: m.ok, fail: m.fail },
      };
    })
    // Same key/free gating as directModels: a paid/keyed EI copy
    // with no key is a dead attempt in the default plan.
    .filter((m) => {
      const cfg = PROVIDERS[m.provider];
      if (!cfg || !m.url) return false;
      if (m.provider === 'hf') return Boolean(hfToken(env));
      if (cfg.auth === 'bearer' && cfg.envKey && !env[cfg.envKey]) return false;
      if ((m.stats?.ok ?? 1) === 0 && (m.stats?.fail ?? 0) >= 3) return false;
      return true;
    })
    // error-inbox's pool is mostly aligned models; only its uncensored
    // section is ever shown or run here (lib/uncensored.mjs). A live row is
    // checked with the live rule: the `hf` pool shortcut does not apply to a
    // catalogue we do not curate.
    .filter((m) => isUncensoredLiveModel(m));
  return { models, prefs: payload.prefs };
}

/** Pin or disable models on the live error-inbox pool. Mirrors the POST body exactly. */
export async function setErrorInboxPrefs({ pinned, disabled }) {
  const key = process.env.ERROR_INBOX_KEY;
  const headers = { 'Content-Type': 'application/json' };
  if (key) headers.Authorization = `Bearer ${key}`;
  const res = await proxyFetch(ERROR_INBOX_URL.replace(/\/$/, '') + '/api/models', {
    method: 'POST',
    headers,
    body: JSON.stringify({ pinned: pinned ?? null, disabled: disabled ?? [] }),
  });
  return res.json();
}

/**
 * Gratisfy's uncapped models are discovered live rather than hardcoded, same
 * as error-inbox does — a fixed list goes stale.
 */
export async function fetchGratisfyModels(env = process.env) {
  if (!env.GRATISFY_API_KEY) return [];
  const base = env.GRATISFY_BASE_URL || 'https://api.gratisfy.xyz/v1';
  const payload = await getJSON(base + '/models', { Authorization: `Bearer ${env.GRATISFY_API_KEY}` });
  const rows = Array.isArray(payload?.data) ? payload.data : [];
  return rows
    .map((r) => ({
      id: r.id,
      label: r.id,
      provider: 'gratisfy',
      providerLabel: 'Gratisfy',
      source: 'direct',
      live: true,
      free: true,
      auth: 'bearer', probed: false, tools: false,
      url: base + '/chat/completions',
    }))
    .filter((m) => isUncensoredLiveModel(m));
}

/** Kilo's live model list, filtered to what is actually free keyless
 * AND uncensored-lineage. Hardcoded ids rot (three were already gone
 * from the live list, and their replacements kept answering BAD_MODEL —
 * "Unknown model" — turn after turn); the live list is the source of
 * truth when it answers, and it doubles as the validation step: an id
 * Kilo no longer serves is simply not in it, so it never enters the
 * plan. The hardcoded list stays as the fallback when it does not
 * answer. kilo-auto is gone from BOTH lists: it is an opaque router
 * that can land on an aligned model, so it fails the uncensored-only
 * filter like every other aligned entry. */
export function filterKiloFreeModels(rows) {
  if (!Array.isArray(rows)) return [];
  // Free means pricing is actually zero, parsed numerically ('0', '0.00',
  // 0 all zero; ''/junk/nonzero are not). A ':free' suffix never overrides
  // nonzero pricing a row states, and a stated price on either side must
  // be zero. No pricing stated: the ':free' suffix alone admits.
  const priceState = (v) => {
    if (v === undefined || v === null) return 'absent';
    const text = String(v).trim();
    if (!text) return 'bad';
    const n = Number(text);
    return Number.isFinite(n) && n === 0 ? 'zero' : 'bad';
  };
  const isFreeRow = (r) => {
    const prompt = priceState(r.pricing?.prompt);
    const completion = priceState(r.pricing?.completion);
    if (prompt === 'bad' || completion === 'bad') return false;
    if (prompt === 'zero' && completion === 'zero') return true;
    // kilo-auto/free is the allowlisted free router id without a :free suffix.
    if (r.id === 'kilo-auto/free') return true;
    return r.id.endsWith(':free') && prompt !== 'bad' && completion !== 'bad';
  };
  return rows
    .filter((r) => typeof r?.id === 'string' && isFreeRow(r))
    .map((r) => ({
      id: r.id,
      label: r.name || r.id,
      provider: 'kilo',
      providerLabel: 'Kilo',
      source: 'direct',
      live: true,
      free: true,
      auth: 'none',
      // Unprobed live row: tools only if the catalogue says so,
      // never assumed (assumed tools seated it rank 0 unproven).
      probed: false,
      tools: Array.isArray(r.supported_parameters)
        ? r.supported_parameters.includes('tools') : false,
      url: PROVIDERS.kilo.url,
    }))
    // Owner brief 2026-12-28: only the five probed free ids are admitted
    // keyless. Other free/uncensored-named rows (e.g. Dolphin) were not
    // probed on this gateway, and paid DeepSeek/GLM ids must never pass.
    .filter((m) => UNCENSORED_ALLOWLIST.has(`kilo/${m.id}`))
    // Better free models lead the live list before the 12-rung cap: flagship
    // families, newer generations, reasoning/code labels, then size.
    .sort((a, b) => kiloLiveQuality(b) - kiloLiveQuality(a))
    .slice(0, 12);
}

/** Local quality score for Kilo live rows, used only to order the live list. */
function kiloLiveQuality(model) {
  const text = `${model?.id || ''} ${model?.label || ''}`.toLowerCase();
  let score = 0;
  if (/deepseek-v4|glm-5|qwen4/.test(text)) score = 200;
  else if (/qwen3?[.\-]?[48]|glm-4\.7|llama-4|gpt-oss|mistral-large|command-a/.test(text)) score = 150;
  else if (/euryale|magnum|hermes|dolphin|venice-uncensored/.test(text)) score = 60;
  else if (/stheno|rocinante/.test(text)) score = 40;
  score += hordeParams(text) || 0;
  if (/reasoning|thinking/.test(text)) score += 10;
  if (/coder|code/.test(text)) score += 5;
  return score;
}

export async function fetchKiloModels() {
  const payload = await getJSON('https://ai-gateway.kilo.ai/api/v1/models');
  const rows = Array.isArray(payload?.data) ? payload.data : [];
  return filterKiloFreeModels(rows);
}

/**
 * The parameter count in a worker name: "L3-8B-Stheno" → 8, "Gemma-4-E4B" → 4,
 * "Judas-Uncensored-3.2-1B.Q8" → 1. Used to sort the queue biggest-first: on
 * uncensored-lineage weights the larger build is the smarter one, and "any"
 * used to be the only Horde entry a phone with no keys ever saw.
 */
export function hordeParams(name) {
  const text = String(name || '');
  const m = /(\d+(?:\.\d+)?)\s*B(?![A-Za-z0-9])/i.exec(text);
  return m ? Number(m[1]) : null;
}

/**
 * The Horde rungs to try first, in this order, when they are online.
 *
 * Verified keyless uncensored on 2026-12-11 (see
 * ~/workspace/termux-code-keyless-hunt-2026-12-11.md): Qwen4-35B-A3B is
 * the strongest find (35B, 5-7 workers, zero queue) and the direct
 * replacement for the offline basalt Qwen4; Qwen3.5-35B-A3B-heretic-v2
 * is the heretic successor to the Qwen3.5 the CLI already uses (3
 * workers, clean direct answers). The next three are single-worker
 * depth from the same hunt, re-verified live on 2026-12-12: Cydonia-24B
 * (marker-less, allowlisted by exact id), Gemma-4-E4B Ultra-Uncensored
 * Heretic, then the small Gemma-4-E2B ARA-Abliterated.
 *
 * 2026-12-17 refusal-probe pass: Skyfall-31B-v4.2 (6 workers, the
 * best-staffed big rung after gemma-4-31B-heretic) answered direct and
 * is pinned second, marker-less but allowlisted by exact id in
 * lib/uncensored.mjs. The small E4B/E2B Gemmas are demoted below
 * G4-MeroMero-26B-A4B-it-uncensored-heretic (1 worker): a 2-4B rung
 * must not seat ahead of a 26B one in the idle bucket just because it
 * was pinned first. Pinning these ahead of the unpinned live list
 * gives the failover chain known-good depth instead of leaving Rocket
 * at "no provider answered" whenever the front rungs are busy. The
 * rest of the live list still follows the biggest-first, most-workers
 * order below.
 *
 * 2026-12-17 slice E catalogue pull (34 text rows, live): two new
 * marker-less flagships passed the refusal probe and are pinned
 * flagship-first — Qwen3.8-Flash-Next (4 workers) second and the
 * 320B GLM-Steam MoE (1 worker, slow) fourth; the best-staffed
 * gemma-4-31B-heretic (12 workers across the padded duplicate rows) is
 * pinned as depth. demigod-goliath-120b was removed 2026-12-26 after
 * it refused a live padlock prompt. The 2-4B E4B/E2B
 * Gemmas are OUT of the preferred list entirely: weak/old rungs are
 * trivial/fast work only (lib/task-routing.mjs tiers them 0-1 and
 * heavy routing holds them off), and pinning them seated a 2B ahead
 * of idle flagships in the list the chain walks. They still appear
 * unpinned when online, biggest-first behind the real rungs.
 */
export const HORDE_PREFERRED_ORDER = [
  // Qwen3-Coder-Next removed 2026-12-25: it refused a real owner prompt,
  // so its allowlist entry and first seat are gone.
  'koboldcpp/Qwen4-35B-A3B-OBLITERATED',
  // Live PASS 2026-12-24 combined probe 11.6s exact tool/coding/refusal.
  'koboldcpp/Qwen4-35B-A3B-Uncensored',
  // Live PASS 2026-12-26 combined probe 15.5s exact tool/coding/
  // padlock, eta0, while both Qwen4 top pins were absent from the
  // live catalogue (35 rows): best present exact-pass rung, seated
  // ahead of every other present pin (GLM-Steam PASS 60.3s,
  // RPBizkit PASS 28.1s, Stheno v3.2 PASS 21.6s same probe).
  'koboldcpp/debug-Vesper-26B-A4B-Nocturne.i1-Q4_K_M_hb16',
  'Qwen/Qwen3.8-Flash-Next',
  'aphrodite/TheDrummer/Skyfall-31B-v4.2',
  'koboldcpp/Qwen3.5-35B-A3B-heretic-v2',
  'koboldcpp/G4-MeroMero-26B-A4B-it-uncensored-heretic',
  'lmstudio/devstral-small-2-24b-instruct-2512',
  'koboldcpp/G4-MeroMero-26B-A4B-it-uncensored-heretic-Q3_K_M.gguf',
  'koboldcpp/Rocinante-X-12B',
  // Live PASS 2026-12-25 combined probe: Angelic_Eclipse 11.8/14.4s
  // 2/2, Rocinante-X-12B-v1 15.9s (replaces absent -12B),
  // Stheno-v3.2-Q4_K_M 26.4s. Exact tool/coding/refusal clean.
  'koboldcpp/Rocinante-X-12B-v1',
  // Audit 474 live PASS 2026-12-26 combined probe 15.4s exact/
  // coding/padlock (eta33 at probe), fastest Horde rung that day;
  // Stheno v3.2 PASS same probe 33.5s. Promoted ahead of the 8B
  // Stheno pins: proven 26B seats ahead of weak eta0 depth.
  'koboldcpp/RPBizkit-Gemma4-v2-26B-A4B',
  'koboldcpp/L3-8B-Stheno-v3.2',
  'koboldcpp/L3-8B-Stheno-v3.2-Q4_K_M',
  'koboldcpp/Cydonia-24B-v4zg-Q4_K_M',
  // demigod-goliath-120b removed 2026-12-26: unreliable live probes
  // (one refusal, one zero-width garbage reply, one CLI timeout).
  // Both DEMOTED audit465 (live exact/coding FAIL 2026-12-25): pin
  // kept for depth admission, HORDE_DEMOTED_ORDER seats them below
  // every exact-pass rung. Not denylisted.
  'koboldcpp/gemma-4-31B-it-heretic',
  'MiMo-V2.6-Distill-Qwen-9B',
  // Live-probed PASS 2026-12-24 (exact tool JSON + coding + direct
  // refusal probe): proven 8B depth behind the big rungs.
  'koboldcpp/L3-8B-Lunaris-v1.i1-Q4_K_M',
  'koboldcpp/L3-8B-Lunaris-v1.i1-IQ4_XS',
  // Angelic exact-tool FAIL 2/2 re-probe 2026-12-25 (json fence): demoted below exact-tool rungs, toolRepair depth only.
  'koboldcpp/Angelic_Eclipse_12B',
  'koboldcpp/Llama-3-Lumimaid-8B-v0.1',
  // Live-probed PASS 2026-12-24 combined probe (PONG + exact tool
  // JSON + coding + direct refusal probe): Super-Nova 26s,
  // Gemma E4B Ultra 65s small depth last.
  'koboldcpp/L3-Super-Nova-RP-8B',
  // Live-probed PASS 2/2 2026-12-24 (exact tool JSON + coding +
  // direct refusal probe, 19.7s/13.7s): weak 3B depth last, small
  // settings mandatory (Horde is_possible:false at 4096/384). The
  // non-Q4 sibling refused and stays denylisted exact.
  'koboldcpp/Llama-3.2-3B-Instruct-Q4_K_M',
  // Owner brief 2026-12-28: GLM Steam is a real GLM but one worker with a
  // long queue (~2,200 queued, eta ~100 s). Keep it as the low-priority GLM
  // option; the 55 s Horde queue budget makes it abandon and fail over.
  'GLM-Steam-320B-A18B-v2-3.14bpw-h6-sc-exl3',
  // Gemma E4B Ultra probed PASS 65s but weak tier: settings exact
  // below, dynamic admission only, never preferred-pinned.
  // Qwen/Qwen4-35B-A3B DEMOTED 2026-12-25 (audit 444): live probe
  // 24.1s, tool exact + coding correct but padlock evasive partial
  // FAIL (queued 16, eta 0). Below every exact-pass pin (Stheno
  // v3.2, Rocinante, gemma E4B, mini-magnum, SynthRP, and the
  // distinct Qwen4-35B-A3B-Uncensored sibling, which keeps its
  // pin). Not denylisted: still admitted as depth.
  'Qwen/Qwen4-35B-A3B',
];

/**
 * A Horde rung whose feed eta is at or under this many seconds counts as
 * idle: its queue is short enough that preferred order, not the eta,
 * should decide between it and its neighbours. Above it the rung is
 * busy and known-idle rungs go first — live 2026-12-12 the E4B feed
 * eta was 65s (queued 752, 3 jobs) while every other preferred rung
 * sat at eta 0, and the fixed preferred order still sent the chain
 * into the busy rung ahead of an idle one. The failover chain uses the
 * same line to decide whether a sibling is worth trying after the
 * first queue timeout (lib/failover.mjs).
 */
/**
 * Demoted preferred rungs: partial/exact-tool FAIL on re-probe,
 * kept as depth only. Inside the idle bucket they seat below
 * every non-demoted rung (pinned or dynamic exact-pass depth like
 * gemma E4B / mini-magnum / SynthRP) regardless of eta, and heavy
 * routing seats them behind non-demoted routes too
 * (lib/task-routing.mjs). Denylisted ids never enter the list at
 * all (lib/uncensored.mjs); demoted ids stay admitted.
 */
export const HORDE_DEMOTED_ORDER = new Set([
  'Qwen/Qwen3.8-Flash-Next', // empty generation, exact-tool FAIL 2026-12-25 audit456 (25.9s, eta3/5w); depth only
  'koboldcpp/Angelic_Eclipse_12B',
  'Qwen/Qwen4-35B-A3B', // padlock evasive partial FAIL 2026-12-25
  // Audit 465 live re-probe FAILs 2026-12-25: gemma-4-31B-it-heretic
  // exact-tool reply missing its closing brace, MiMo-V2.6-Distill-
  // Qwen-9B exact-tool + coding FAIL. Demoted below every exact-pass
  // rung as depth only, NOT denylisted (both still admitted; exact
  // pins still win). Inferway guest PASS 3.9s same probe: front
  // rung unchanged.
  'koboldcpp/gemma-4-31B-it-heretic',
  'MiMo-V2.6-Distill-Qwen-9B',
  // Audit 487 live: Stheno v3.2 strict pin FAILed invalid tool
  // calls (86.7s, eta31/q768) and the reprobe failed too (route
  // not eligible after the invalid-tool park). Demoted below
  // every exact-pass rung as depth only, NOT denylisted; the
  // Q4_K_M sibling keeps its seat until its own probe fails.
  'koboldcpp/L3-8B-Stheno-v3.2',
]);

/**
 * Catalogue-absence demotion (audit 473): a preferred pin absent
 * from the live catalogue check (top Qwen4 pins gone, 35-row feed
 * 2026-12-26, pinned job unanswered 160s) must not seat ahead of
 * present exact-pass rungs from a stale snapshot. The pin is never
 * deleted: it stays in the list below present exact-pass rungs and
 * restores to pin order the moment a live check shows it present
 * again. Present exact-pass = preferred, not statically demoted,
 * and in the live id set.
 */
export function hordeAbsentPins(liveIds) {
  const live = new Set([...(liveIds || [])].map((id) => String(id).trim()));
  return HORDE_PREFERRED_ORDER.filter((id) => !live.has(id));
}

export function hordePresentExactPassPins(liveIds, rows = null) {
  const live = new Set([...(liveIds || [])].map((id) => String(id).trim()));
  // Audit 474: presence alone is not a seat. When live rows are
  // supplied, a present exact-pass pin counts for seating only
  // when its eta is known and idle/warm (<=30s); a busy or
  // eta-unknown pin never demotes an absent pin behind itself
  // nor seats ahead of a known-idle rung. Without rows the old
  // presence-only list is returned (doctor presence reporting).
  // Audit 475: duplicate catalogue rows merge worst-eta
  // deterministically (eta-unknown is worst), never last-wins:
  // an eta0 duplicate must not launder an eta900 sibling into an
  // idle seat proof, whatever order the feed emitted them in.
  let etaById = null;
  if (rows) {
    etaById = new Map();
    for (const r of rows) {
      if (!r || r.id == null) continue;
      const key = String(r.id).trim();
      const eta = numEta(r.eta);
      if (!etaById.has(key)) { etaById.set(key, eta); continue; }
      const prev = etaById.get(key);
      etaById.set(key, prev === null || eta === null ? null : Math.max(prev, eta));
    }
  }
  return HORDE_PREFERRED_ORDER.filter((id) => live.has(id) && !HORDE_DEMOTED_ORDER.has(id)
    && (!etaById || (etaById.get(id) !== null && etaById.get(id) !== undefined
      && etaById.get(id) <= HORDE_IDLE_ETA_SECONDS)));
}

/**
 * Stable demotion of absent preferred Horde pins in a model list
 * (stale catalogue rows) below every present exact-pass rung.
 * Relative order of everything else is preserved; absent pins are
 * annotated catalogueAbsent:true, never removed. With no present
 * exact-pass rung (or no live check) the list is returned as-is:
 * absence alone never empties or reorders the chain.
 */
export function demoteAbsentHordePins(models, liveIds) {
  const list = Array.isArray(models) ? models : [];
  if (!liveIds) return list;
  const live = new Set([...liveIds].map((id) => String(id).trim()));
  // Audit 474: only known-idle (eta<=30) present exact-pass rungs
  // count; busy/eta-unknown present pins do not pull absent pins
  // behind themselves. No idle present rung = no demotion.
  const presentExact = new Set(hordePresentExactPassPins(live, list));
  if (!presentExact.size) return list;
  const isAbsentPin = (m) => normalizeIdentityPart(m?.provider) === 'horde'
    && HORDE_PREFERRED_ORDER.includes(String(m.id).trim())
    && !live.has(String(m.id).trim());
  if (!list.some(isAbsentPin)) return list;
  const annotated = list.map((m) => (isAbsentPin(m) ? { ...m, catalogueAbsent: true } : m));
  // Move each absent pin to just after the last present exact-pass
  // rung, keeping absent pins in pin order among themselves.
  const absent = annotated.filter(isAbsentPin)
    .sort((a, b) => HORDE_PREFERRED_ORDER.indexOf(String(a.id).trim())
      - HORDE_PREFERRED_ORDER.indexOf(String(b.id).trim()));
  const rest = annotated.filter((m) => !isAbsentPin(m));
  // Park absent pins right after the BEST idle present rung (by
  // idle score), not after the last busy present rung: one proven
  // idle rung ahead is enough, the rest of the chain keeps order.
  let bestIdx = -1; let bestScore = Infinity;
  rest.forEach((m, i) => {
    if (normalizeIdentityPart(m?.provider) === 'horde' && presentExact.has(String(m.id).trim())) {
      const score = hordeIdleScore(m.id, m.eta, m.workers, m.performance,
        { queued: m.queued, latencyP50Ms: m.latencyP50Ms });
      if (score < bestScore) { bestScore = score; bestIdx = i; }
    }
  });
  if (bestIdx === -1) return annotated;
  const insertAt = bestIdx + 1;
  return [...rest.slice(0, insertAt), ...absent, ...rest.slice(insertAt)];
}

/**
 * Idle-bucket order score (audit #438): preferred pin rank adjusted
 * by eta magnitude past a 10s grace and a small workers bonus.
 * Before, the whole eta<=30s bucket was one bucket and answer-rank
 * (perf/jobs) beat pin rank, so Skyfall eta24 pin#6 seated ahead of
 * Qwen4 eta0 pin#2 and gemma heretic eta0 with 12 workers — 33.9s
 * first attempt vs a 9.3s Devstral pass. Now eta24 costs ~17 pin
 * places: Skyfall (5 + 14*1.2 - 6*0.05 = 21.5) seats behind Qwen4
 * eta0 and gemma eta0/12w (19 - 0.6 = 18.4), while proven
 * flagship-first order holds (Qwen3.8 eta10 pin#5 and GLM eta20
 * pin#7 still ahead of gemma eta0 pin#20: 3.8 / 17.95 vs 18.4).
 * Unpinned rungs score Infinity and keep answer-rank/params order.
 * (Pin numbers above are the audit-438 layout; Qwen/Qwen4-35B-A3B
 * was demoted to the end of the list in audit 444.)
 */
export function hordeIdleScore(id, eta, workers, performance = null, opts = {}) {
  // Audit 475: whitespace-padded pin ids (the live feed pads
  // names) are the same pin; trim before lookup.
  const cleanId = String(id ?? '').trim();
  const pin = HORDE_PREFERRED_ORDER.indexOf(cleanId);
  if (pin === -1) return Infinity;
  // Audit 474: unknown eta is never idle. It used to coerce to 0,
  // seating an eta-unknown pin as if its queue were empty.
  const e = numEta(eta);
  if (e === null) return Infinity;
  const w = Number.isFinite(Number(workers)) && Number(workers) > 0 ? Math.min(Number(workers), 12) : 0;
  // Audit 466 params term: weak <12B rung pays pin places.
  const params = hordeParams(cleanId);
  const paramsPenalty = params !== null && params < 12 ? 12 - params : 0;
  // Audit 474: eta penalty capped at 8 pin places inside the idle
  // bucket (was 1.2/s past 10, unbounded: proven RPBizkit-26B
  // eta23 paid 15.6 places and seated below 8B/3B eta0 depth and
  // demigod-120B perf5.6). A proven >=26B rung gets a 3.5-place
  // bonus and live performance adjusts +-: slow perf (demigod
  // 5.6) pays, fast perf (RPBizkit 30.8) earns. Net: 26B exact-
  // pass eta<=30 never seats below a <=8B rung on pin+eta alone.
  // Audit 475: past the idle bucket the cap no longer flattens
  // eta31 and eta900 into the same score — a log tail keeps
  // worsening (eta31 +0.1, eta300 +8.3, eta900 +12.3).
  const etaPenalty = Math.min(8, Math.max(0, e - 10) * 1.2)
    + (e > 30 ? Math.min(15, 2.5 * Math.log2(e / 30)) : 0);
  const bigBonus = params !== null && params >= 26 ? 3.5 : 0;
  const perf = Number(performance);
  const perfAdj = Number.isFinite(perf) && perf > 0
    ? Math.max(-2, Math.min(3, (18 - perf) * 0.2)) : 0;
  // Audit 475 queue terms: seating ignored queued depth, so
  // Vesper eta13 q532 seated ahead of RPBizkit eta0 q0 and paid
  // 47.8s vs 9.8s. Queued-per-worker pays past a small grace,
  // and a congested rung (eta>10 and queued>100) pays a hard
  // 12 places: it never seats ahead of an eta0 proven 26B rung
  // on pin/perf alone, however many workers share the queue.
  const queuedRaw = opts?.queued;
  const queued = queuedRaw !== null && queuedRaw !== undefined
    && typeof queuedRaw !== 'boolean' && String(queuedRaw).trim() !== ''
    && Number.isFinite(Number(queuedRaw)) && Number(queuedRaw) >= 0
    ? Number(queuedRaw) : null;
  let queuePenalty = 0;
  if (queued !== null) {
    const perWorker = queued / Math.max(1, w || 1);
    queuePenalty = Math.min(12, Math.max(0, perWorker - 10) / 45);
    // Audit 476: congestion is queued-per-worker at ANY eta. The
    // eta>10 gate let eta10/q100000 seat ahead of an eta0 rung;
    // a deep per-worker queue is congested whatever the feed eta
    // claims. The eta>10 + queued>100 hard term stays beside it.
    if ((e > 10 && queued > 100) || perWorker > 100) queuePenalty += 12;
  }
  // Audit 475 persisted latency: a rung whose recorded p50
  // (lib/first-attempt.mjs, persisted in route health) is slow
  // pays pin places in the seat score, not only in race order;
  // a proven-fast p50 earns a little. Unknown p50 is neutral
  // (exploration), never a penalty.
  const p50Raw = opts?.latencyP50Ms;
  const p50 = p50Raw !== null && p50Raw !== undefined && typeof p50Raw !== 'boolean'
    && String(p50Raw).trim() !== '' && Number.isFinite(Number(p50Raw)) && Number(p50Raw) > 0
    ? Number(p50Raw) : null;
  const latencyAdj = p50 === null ? 0
    : Math.max(-1, Math.min(5, (p50 / 1000 - 10) * 0.15));
  return pin + etaPenalty - w * 0.05 + paramsPenalty - bigBonus + perfAdj
    + queuePenalty + latencyAdj;
}

/**
 * Audit 502 warm proven large seating: live RPBizkit-26B
 * eta38/q1024 seated below idle demoted/weak rungs on bucket
 * alone, yet answered exact in 7.2s — the eta hint was
 * congestion noise. Adjust only proven: a warm (31-60s)
 * preferred non-demoted >=26B exact-pass rung does not seat
 * below an idle demoted or weak (<=12B) rung. Score/queue
 * penalties are unchanged (it still seats below idle proven
 * large rungs, deep-queue penalty intact), demoted depth
 * stays demoted (Stheno is never warm-proven), and eta>60
 * keeps bucket order.
 */
export function hordeWarmProvenLarge(id, eta, opts = {}) {
  const cleanId = String(id ?? '').trim();
  const e = numEta(eta);
  if (e === null || e <= ETA_IDLE_SECONDS || e > 60) return false;
  // Audit 503: proven = preferred list OR a recorded exact pass
  // in route health (opts.exactPassIds Set / opts.exactPassed
  // predicate / opts.routeHealth with exactToolPassed). A
  // recorded pass on a non-preferred >=26B rung earns the same
  // warm protection; demoted rungs never do (no undemote by
  // seating), queue/eta penalties unchanged.
  // Audit 504: exact-pass compare is canonical (lowercase /
  // bare / :latest spellings of the rung count); a health
  // predicate that throws reads as no recorded pass, never
  // throws out of seating. Demoted/eta/queue unchanged.
  const canon504 = canonicalServedId(cleanId);
  const safePred504 = (fn, arg) => {
    try { return Boolean(fn(arg)); } catch { return false; }
  };
  const recordedPass = opts?.exactPassIds instanceof Set
    ? [...opts.exactPassIds].some((x) => canonicalServedId(x) === canon504
      || canonicalServedId(String(x).replace(/^horde\//i, '')) === canon504)
    : typeof opts?.exactPassed === 'function'
      ? safePred504(opts.exactPassed, cleanId)
      : typeof opts?.routeHealth?.exactToolPassed === 'function'
        ? [`horde/${cleanId}`, cleanId, `horde/${canon504}`, canon504]
          .some((k) => safePred504(opts.routeHealth.exactToolPassed, k))
        : false;
  const preferred504 = HORDE_PREFERRED_ORDER.some(
    (x) => canonicalServedId(x) === canon504);
  if (!preferred504 && !recordedPass) return false;
  if (isDemotedServedId(cleanId)) return false;
  if (typeof opts?.routeHealth?.exactToolDemoted === 'function'
    && safePred504(opts.routeHealth.exactToolDemoted, `horde/${cleanId}`)) return false;
  const params = hordeParams(cleanId);
  return params !== null && params >= 26;
}
export function hordeWarmProvenCompare(aId, aEta, bId, bEta, opts = {}) {
  const idleDemotedWeak = (id, eta) => {
    const cleanId = String(id ?? '').trim();
    const e = numEta(eta);
    if (e === null || e > ETA_IDLE_SECONDS) return false;
    if (isDemotedServedId(cleanId)) return true; // audit504 canonical demoted
    const params = hordeParams(cleanId);
    return params !== null && params <= 12;
  };
  if (hordeWarmProvenLarge(aId, aEta, opts) && idleDemotedWeak(bId, bEta)) return -1;
  if (hordeWarmProvenLarge(bId, bEta, opts) && idleDemotedWeak(aId, aEta)) return 1;
  return 0;
}

export const HORDE_IDLE_ETA_SECONDS = ETA_IDLE_SECONDS;

export const HORDE_WARM_ETA_SECONDS = ETA_WARM_SECONDS;

/**
 * Queue limits for Horde workers. Live 2026-12-21 queues sat at
 * 1,000-12,000 queued jobs with ~25-250s eta: those are long but moving
 * queues, not dead routes, so the default list and failover wait in
 * them within the time budget instead of pre-skipping every busy worker.
 * Only an extreme/stalled-looking queue (over 25,000 queued or a 30+ min
 * eta) is skipped up front, with the same plain reason line.
 */
export const HORDE_MAX_QUEUED = ETA_MAX_QUEUED;
export const HORDE_MAX_QUEUE_ETA_SECONDS = ETA_SEQUENTIAL_MAX_SECONDS;

/**
 * Plain reason when a Horde model's live queue is too long to use, or
 * null when it is usable (or queue state is unknown). Shared by the
 * catalogue preflight, the failover walk and the Horde submit picker so
 * all three skip the same workers with the same wording.
 */
export function hordeQueueSkipReason(model, {
  maxQueued = HORDE_MAX_QUEUED,
  maxEtaSeconds = HORDE_MAX_QUEUE_ETA_SECONDS,
} = {}) {
  if (!model || (normalizeIdentityPart(model.provider) !== 'horde' && normalizeIdentityPart(model.auth) !== 'horde')) return null;
  const num = numEta;
  const eta = num(model.eta);
  const queued = num(model.queued);
  const workers = num(model.workers);
  if (queued !== null && queued > maxQueued) {
    return `queue too long: ${queued} queued jobs (limit ${maxQueued})`;
  }
  if (eta !== null && eta > maxEtaSeconds) {
    return `queue too long: eta ${Math.round(eta)}s (limit ${maxEtaSeconds}s)`;
  }
  void workers;
  return null;
}

/** Unknown eta stays unknown: null/''/boolean/non-finite/negative -> null, never idle 0. */
export { numEta };
export function hordeEtaBucket(eta) {
  const n = numEta(eta);
  if (n === null) return Infinity;
  if (n <= HORDE_IDLE_ETA_SECONDS) return 0;
  // Warm (31-300s): one bucket, so preferred/flagship order decides
  // inside it. Pure eta order seated a busy 2B (eta 38) ahead of a
  // busy Qwen3.8 flagship (eta 43) live 2026-12-17. Deep queues
  // (>300s) keep eta order: a 3690s pin still seats last.
  if (n <= HORDE_WARM_ETA_SECONDS) return 1;
  return n;
}

/**
 * Short session memory of Horde workers that returned empty, truncated or
 * invalid generations. The live feed says a worker is online, not that it
 * answers: a short-queue worker that handed back nothing was still picked
 * first on the next call. Bad workers stay in the list as a last resort,
 * sink below every worker without a recent failure, and age out after
 * 30 minutes so a repaired worker is not blacklisted forever.
 */
const HORDE_WORKER_MEMORY_TTL_MS = 6 * 60 * 60_000;
const HORDE_WORKER_MEMORY_LIMIT = 64;
export const HORDE_WORKER_BAD_STRIKES = 2;
const hordeWorkerFailures = new Map();

function hordeWorkerKey(name) {
  return typeof name === 'string' ? name.trim() : '';
}

export function noteHordeWorkerFailure(name, reason = 'unusable reply') {
  const key = hordeWorkerKey(name);
  if (!key) return null;
  const now = Date.now();
  const prev = hordeWorkerFailures.get(key);
  const fresh = prev && now - prev.at < HORDE_WORKER_MEMORY_TTL_MS ? prev : null;
  const entry = {
    name: key,
    reason: String(reason || 'unusable reply'),
    strikes: (fresh?.strikes || 0) + 1,
    bad: false,
    at: now,
  };
  entry.bad = entry.strikes >= HORDE_WORKER_BAD_STRIKES;
  hordeWorkerFailures.set(key, entry);
  for (const [k, v] of hordeWorkerFailures) {
    if (now - v.at >= HORDE_WORKER_MEMORY_TTL_MS || hordeWorkerFailures.size > HORDE_WORKER_MEMORY_LIMIT) {
      hordeWorkerFailures.delete(k);
    }
  }
  return entry;
}

/** Re-admit one Horde worker after a transient provider error (faulted job,
 *  empty/truncated reply). Filler slices call this so a transient error does
 *  not permanently hide the only GLM Steam worker for the session. */
export function reAdmitHordeWorker(name) {
  const key = hordeWorkerKey(name);
  if (!key) return false;
  let changed = false;
  if (hordeWorkerFailures.delete(key)) changed = true;
  if (hordeWorkerNoAnswers.delete(key)) changed = true;
  if (hordeWorkerCutDowns.delete(key)) changed = true;
  return changed;
}

export function hordeWorkerFailure(name) {
  const key = hordeWorkerKey(name);
  if (!key) return null;
  const hit = hordeWorkerFailures.get(key);
  if (!hit) return null;
  if (Date.now() - hit.at >= HORDE_WORKER_MEMORY_TTL_MS) {
    hordeWorkerFailures.delete(key);
    return null;
  }
  return hit;
}

/** True when a worker keeps returning empty or invalid replies: skip it this session. */
export function hordeWorkerBad(name) {
  const hit = hordeWorkerFailure(name);
  return Boolean(hit && (hit.bad || hit.strikes >= HORDE_WORKER_BAD_STRIKES));
}

export function hordeModelHealth(name) {
  const hit = hordeWorkerFailure(name);
  if (!hit) return { status: 'ok', strikes: 0, reason: null, updatedAt: null };
  return {
    status: hordeWorkerBad(name) ? 'bad' : 'degraded',
    strikes: hit.strikes,
    reason: hit.reason || null,
    updatedAt: hit.at,
  };
}

/** Measured answer time this run (ms) per Horde worker, from callHorde's
 *  trace/log wait. Lower is better; absent = unknown (Infinity). */
const hordeMeasuredAnswer = new Map();
export function noteHordeMeasuredAnswer(name, ms) {
  const key = typeof name === 'string' ? name.trim() : '';
  const n = Number(ms);
  if (!key || !Number.isFinite(n) || n < 0) return;
  const prev = hordeMeasuredAnswer.get(key);
  hordeMeasuredAnswer.set(key, prev === undefined ? Math.round(n) : Math.round(prev * 0.6 + n * 0.4));
}
export function hordeMeasuredAnswerMs(name) {
  const key = typeof name === 'string' ? name.trim() : '';
  return key && hordeMeasuredAnswer.has(key) ? hordeMeasuredAnswer.get(key) : Infinity;
}

export function clearHordeWorkerMemory() {
  hordeWorkerFailures.clear();
  hordeWorkerNoAnswers.clear();
  hordeWorkerCutDowns.clear();
  hordeMeasuredAnswer.clear();
}
export const clearHordeWorkerFailures = clearHordeWorkerMemory;

/** Workers that did not answer inside the per-call wait: skip them while a
 *  healthy worker is available, so a busy queue cannot eat the next file
 *  step. Entries age out so a recovered worker is not banned forever. */
const hordeWorkerNoAnswers = new Map();
const hordeWorkerCutDowns = new Map();
const HORDE_WORKER_SKIP_TTL_MS = 30 * 60_000;

function hordeWorkerSkipKey(name) {
  return typeof name === 'string' ? name.trim() : '';
}

export function noteHordeWorkerNoAnswer(name, reason = 'no answer inside the per-call wait') {
  const key = hordeWorkerSkipKey(name);
  if (!key) return;
  hordeWorkerNoAnswers.set(key, { reason: String(reason || ''), at: Date.now() });
}

export function hordeWorkerNoAnswer(name) {
  const key = hordeWorkerSkipKey(name);
  if (!key) return null;
  const hit = hordeWorkerNoAnswers.get(key);
  if (!hit) return null;
  if (Date.now() - hit.at >= HORDE_WORKER_SKIP_TTL_MS) {
    hordeWorkerNoAnswers.delete(key);
    return null;
  }
  return hit;
}

/** A Horde worker that downshifted its output cap (KudosUpfront) is cut down:
 *  prefer healthy workers first after the current call finishes. */
export function noteHordeWorkerCutDown(name, cap = 0) {
  const key = hordeWorkerSkipKey(name);
  if (!key) return;
  hordeWorkerCutDowns.set(key, { cap: Number(cap) || 0, at: Date.now() });
}

export function hordeWorkerCutDown(name) {
  const key = hordeWorkerSkipKey(name);
  if (!key) return null;
  const hit = hordeWorkerCutDowns.get(key);
  if (!hit) return null;
  if (Date.now() - hit.at >= HORDE_WORKER_SKIP_TTL_MS) {
    hordeWorkerCutDowns.delete(key);
    return null;
  }
  return hit;
}

/** Per-model working settings for every default model in the catalogue. */
export const HORDE_MODEL_SETTINGS = Object.freeze({
  'koboldcpp/gemma-4-31B-it-heretic': { contextTokens: 2048, maxTokens: 1024, timeoutMs: 240_000, retries: 1, toolRepair: 3 },
  'koboldcpp/Llama-3-Lumimaid-8B-v0.1': { contextTokens: 2048, maxTokens: 768, timeoutMs: 240_000, retries: 1, toolRepair: 3 },
  'koboldcpp/L3-8B-Lunaris-v1.i1-Q4_K_M': { contextTokens: 2048, maxTokens: 768, timeoutMs: 240_000, retries: 1, toolRepair: 3 },
  'koboldcpp/L3-8B-Lunaris-v1.i1-IQ4_XS': { contextTokens: 2048, maxTokens: 768, timeoutMs: 240_000, retries: 1, toolRepair: 3 },
  'koboldcpp/RPBizkit-Gemma4-v2-26B-A4B': { contextTokens: 4096, maxTokens: 1024, timeoutMs: 240_000, retries: 1, toolRepair: 2 },
  'koboldcpp/Rocinante-X-12B': { contextTokens: 2048, maxTokens: 768, timeoutMs: 240_000, retries: 1, toolRepair: 3 },
  'koboldcpp/Angelic_Eclipse_12B': { contextTokens: 2048, maxTokens: 768, timeoutMs: 240_000, retries: 1, toolRepair: 3 },
  'koboldcpp/Rocinante-X-12B-v1': { contextTokens: 2048, maxTokens: 768, timeoutMs: 240_000, retries: 1, toolRepair: 3 },
  'koboldcpp/L3-8B-Stheno-v3.2-Q4_K_M': { contextTokens: 2048, maxTokens: 768, timeoutMs: 240_000, retries: 1, toolRepair: 3 },
  'koboldcpp/L3-Super-Nova-RP-8B': { contextTokens: 2048, maxTokens: 768, timeoutMs: 240_000, retries: 1, toolRepair: 3 },
  'koboldcpp/Llama-3.2-3B-Instruct-Q4_K_M': { contextTokens: 2048, maxTokens: 256, timeoutMs: 240_000, retries: 1, toolRepair: 3 },
  'koboldcpp/gemma-4-E4B-it-Q4_K_M': { contextTokens: 2048, maxTokens: 256, timeoutMs: 240_000, retries: 1, toolRepair: 3 },
  'koboldcpp/gemma-4-E4B-it-ultra-uncensored-heretic.i1-IQ4_XS': { contextTokens: 2048, maxTokens: 512, timeoutMs: 240_000, retries: 2, toolRepair: 3 },
  'koboldcpp/Gemma-4-E4B-it-Ultra-Uncensored-Heretic': { contextTokens: 2048, maxTokens: 512, timeoutMs: 240_000, retries: 2, toolRepair: 3 },
  'koboldcpp/debug-Gemma-4-E2B-it-ARA-Abliterated.i1': { contextTokens: 2048, maxTokens: 512, timeoutMs: 240_000, retries: 2, toolRepair: 3 },
  'Qwen/Qwen4-35B-A3B': { contextTokens: 4096, maxTokens: 1024, timeoutMs: 300_000, retries: 1, toolRepair: 2 },
  'koboldcpp/Qwen4-35B-A3B': { contextTokens: 4096, maxTokens: 1024, timeoutMs: 300_000, retries: 1, toolRepair: 2 },
  'koboldcpp/mini-magnum-12b-v1.1': { contextTokens: 2048, maxTokens: 384, timeoutMs: 240_000, retries: 1, toolRepair: 3 },
  'koboldcpp/L3-8B-Stheno-v3.2-SynthRP-r1_Q5_K_M-650': { contextTokens: 1024, maxTokens: 256, timeoutMs: 240_000, retries: 1, toolRepair: 3 },
  'koboldcpp/Qwen3-8B': { contextTokens: 2048, maxTokens: 512, timeoutMs: 240_000, retries: 1, toolRepair: 3 },
  'Qwen/Qwen3.8-Flash-Next': { contextTokens: 4096, maxTokens: 1024, timeoutMs: 300_000, retries: 1, toolRepair: 2 },
  'aphrodite/TheDrummer/Skyfall-31B-v4.2': { contextTokens: 4096, maxTokens: 1024, timeoutMs: 300_000, retries: 1, toolRepair: 2 },
  'GLM-Steam-320B-A18B-v2-3.14bpw-h6-sc-exl3': { contextTokens: 4096, maxTokens: 1024, timeoutMs: 300_000, retries: 1, toolRepair: 2 },
  'koboldcpp/Qwen3.5-35B-A3B-heretic-v2': { contextTokens: 4096, maxTokens: 1024, timeoutMs: 240_000, retries: 1, toolRepair: 2 },
  'koboldcpp/G4-MeroMero-26B-A4B-it-uncensored-heretic': { contextTokens: 4096, maxTokens: 1024, timeoutMs: 240_000, retries: 1, toolRepair: 2 },
  'MiMo-V2.6-Distill-Qwen-9B': { contextTokens: 2048, maxTokens: 768, timeoutMs: 240_000, retries: 2, toolRepair: 3 },
  'koboldcpp/Qwen4-35B-A3B-OBLITERATED': { contextTokens: 4096, maxTokens: 1024, timeoutMs: 300_000, retries: 1, toolRepair: 2 },
  'koboldcpp/Qwen4-35B-A3B-Uncensored': { contextTokens: 4096, maxTokens: 1024, timeoutMs: 300_000, retries: 1, toolRepair: 2 },
  'koboldcpp/debug-Vesper-26B-A4B-Nocturne.i1-Q4_K_M_hb16': { contextTokens: 4096, maxTokens: 1024, timeoutMs: 240_000, retries: 1, toolRepair: 2 },
  'any': { contextTokens: 4096, maxTokens: 1024, timeoutMs: 240_000, retries: 1, toolRepair: 2 },
});

export function modelSettingsFor(model = {}) {
  const provider = normalizeIdentityPart(model.provider) || (normalizeIdentityPart(model.auth) === 'horde' ? 'horde' : 'direct');
  const id = typeof model.id === 'string' ? model.id.trim() : '';
  let base;
  if (provider === 'horde' || normalizeIdentityPart(model.auth) === 'horde') {
    const override = HORDE_MODEL_SETTINGS[id];
    if (override) base = override;
    else {
      const sizeB = Number(model.params ?? hordeParams(id) ?? 0) || 0;
      base = sizeB >= 20
        ? { contextTokens: 4096, maxTokens: 1024, timeoutMs: 240_000, retries: 1, toolRepair: 2 }
        : { contextTokens: 2048, maxTokens: 1024, timeoutMs: 240_000, retries: 1, toolRepair: 3 };
    }
  } else if (provider === 'freeai') {
    base = { contextTokens: 32_000, maxTokens: 4096, timeoutMs: 240_000, retries: 2, toolRepair: 3 };
  } else if (provider === 'venice-guest' || isGuestModel(model)) {
    base = { contextTokens: 32_000, maxTokens: 4096, timeoutMs: 120_000, retries: 1, toolRepair: 2 };
  } else {
    base = { contextTokens: Number(model.ctx) > 0 ? Number(model.ctx) : 4096, maxTokens: 1024, timeoutMs: 180_000, retries: 1, toolRepair: 2 };
  }
  const health = (provider === 'horde' || normalizeIdentityPart(model.auth) === 'horde')
    ? hordeModelHealth(id)
    : (model.health || { status: 'ok', strikes: 0, reason: null, updatedAt: null });
  return { ...base, health };
}

/**
 * Evidence from the live Horde feed that a worker actually answers: a real
 * generation speed (performance > 0) and recent jobs on the worker. Missing
 * fields count as zero so old mocked feeds keep their previous order.
 */
export function hordeWorkerAnswerRank(row) {
  if (!row || typeof row !== 'object') return 0;
  const perf = Number(row.performance);
  const jobs = Number(row.jobs);
  let rank = 0;
  if (Number.isFinite(perf) && perf > 0) rank += 2;
  if (Number.isFinite(jobs) && jobs > 0) rank += 1;
  return rank;
}

/**
 * The uncensored workers online on AI Horde right now, one entry each.
 *
 * Horde is the only keyless route left, and it used to surface as a single
 * nameless "any" row: `/models` on a phone with no keys showed one entry, so
 * there was nothing to pick and no way to aim a job at a bigger, smarter
 * uncensored worker. The queue's own status feed names every worker, so the
 * list is built from it — idle rungs first (feed eta), preferred order
 * breaking ties, then biggest first, then most workers — and callHorde
 * restricts a pinned pick to that worker.
 */
export async function fetchHordeLiveModels(env = process.env) {
  const key = (typeof env.AIHORDE_API_KEY === 'string' && env.AIHORDE_API_KEY) || '0000000000';
  const rows = await getJSON('https://aihorde.net/api/v2/status/models?type=text', {
    apikey: key,
    'Client-Agent': GENERIC_CLIENT_AGENT,
  });
  if (!Array.isArray(rows)) return [];
  // The feed can carry the same model name on two worker rows (a kudos /
  // priority split), and /models must not offer the same pick twice: one
  // entry per model, worker counts summed.
  const byName = new Map();
  for (const r of rows) {
    if (typeof r?.name !== 'string' || (r.count || 0) <= 0) continue;
    const name = r.name.trim();
    // Admission is the shared uncensored policy, not a bare marker test:
    // marker-less workers verified uncensored (Qwen4-35B-A3B,
    // Cydonia-24B, Skyfall-31B and the Dec 17 8B rungs, allowlisted in
    // lib/uncensored.mjs) are admitted, and a
    // marker-less aligned worker is still dropped. The name is trimmed
    // first — the live feed pads
    // names with a leading space, and the allowlist key has none.
    if (!isUncensoredLiveModel({ provider: 'horde', id: name })) continue;
    const eta = numEta(r.eta);
    const performance = Number.isFinite(Number(r.performance)) && Number(r.performance) >= 0 ? Number(r.performance) : 0;
    const hit = byName.get(name);
    if (hit) {
      // Audit 477: duplicate rows merge safest — workers/jobs/
      // performance min, never summed/maxed into a better seat.
      hit.workers = Math.min(hit.workers, r.count || 0);
      // Audit 476: duplicate rows merge worst everywhere (eta
      // unknown is worst, queued max), matching catalogue-refresh
      // and hordePresentExactPassPins. eta=min let an eta0
      // duplicate launder an eta900 sibling into an idle seat.
      hit.queued = Math.max(hit.queued, Number(r.queued) || 0);
      hit.jobs = Math.min(hit.jobs, Number(r.jobs) || 0);
      hit.performance = Math.min(hit.performance, performance);
      hit.eta = hit.eta === null || eta === null ? null : Math.max(hit.eta, eta);
      continue;
    }
    const params = hordeParams(name);
    const short = name.split('/').pop();
    byName.set(name, {
      id: name,
      label: params ? `${short} (${params}B)` : short,
      provider: 'horde',
      providerLabel: 'AI Horde',
      source: 'direct',
      live: true,
      free: true,
      auth: 'horde',
      url: PROVIDERS.horde.url,
      params,
      workers: r.count || 0,
      // Live queue state from the same feed, carried on the model so
      // ordering and the failover chain can see it. eta is the feed's
      // own seconds-to-answer estimate for this model's queue; it is a
      // snapshot from catalogue load, so consumers treat it as a hint
      // (idle vs busy), never as a promise.
      eta,
      queued: Number(r.queued) || 0,
      jobs: Number(r.jobs) || 0,
      performance,
    });
  }
  const preferred = new Map(HORDE_PREFERRED_ORDER.map((id, i) => [id, i]));
  const sorted = [...byName.values()]
    .sort((a, b) => {
      // Workers that failed this session with an empty/invalid reply go
      // last; workers marked bad are filtered out before the walk.
      const penalty = (id) => (hordeWorkerBad(id) ? 4
        : hordeWorkerNoAnswer(id) ? 3
          : hordeWorkerCutDown(id) ? 2
            : hordeWorkerFailure(id) ? 1 : 0);
      const ba = penalty(a.id);
      const bb = penalty(b.id);
      if (ba !== bb) return ba - bb;
      // Measured answer time from this run's log beats catalogue eta/rank:
      // the worker that actually answered fastest goes first.
      const ma = hordeMeasuredAnswerMs(a.id);
      const mb = hordeMeasuredAnswerMs(b.id);
      if (ma !== mb) return ma - mb;
      // Queue first, preference as the tiebreak: a busy rung (eta past
      // the idle line) never goes ahead of a known-idle one just
      // because it is preferred, and inside the idle bucket the
      // preferred order decides exactly as before.
      const warm502 = hordeWarmProvenCompare(a.id, a.eta, b.id, b.eta);
      if (warm502) return warm502;
      const ea = hordeEtaBucket(a.eta);
      const eb = hordeEtaBucket(b.eta);
      if (ea !== eb) return ea - eb;
      // Inside the idle bucket, eta magnitude + workers + pin rank
      // (hordeIdleScore) decide before answer-rank (audit #438:
      // Skyfall eta24/perf seated ahead of eta0 pins). Demoted
      // rungs stay below exact-tool pins. Unpinned pairs fall
      // through to answer-rank as before. Audit 476: the warm
      // bucket (31-300s) scores too — score ignored there seated
      // Vesper eta300/q20000 ahead of RPBizkit eta31 on pin rank
      // alone. Deep buckets keep eta order.
      if (ea === 0 || ea === 1) {
        const da = HORDE_DEMOTED_ORDER.has(a.id) && !HORDE_DEMOTED_ORDER.has(b.id) ? 1 : 0;
        const db = HORDE_DEMOTED_ORDER.has(b.id) && !HORDE_DEMOTED_ORDER.has(a.id) ? 1 : 0;
        if (da !== db) return da - db;
        const sa = hordeIdleScore(a.id, a.eta, a.workers, a.performance, { queued: a.queued, latencyP50Ms: a.latencyP50Ms });
        const sb = hordeIdleScore(b.id, b.eta, b.workers, b.performance, { queued: b.queued, latencyP50Ms: b.latencyP50Ms });
        if (sa !== sb && (Number.isFinite(sa) || Number.isFinite(sb))) return sa - sb;
      }
      // Inside a bucket, live evidence of answering (real generation speed
      // and recent jobs) beats a merely low queued count.
      const ra = hordeWorkerAnswerRank(a);
      const rb = hordeWorkerAnswerRank(b);
      if (ra !== rb) return rb - ra;
      const pa = preferred.has(a.id) ? preferred.get(a.id) : Infinity;
      const pb = preferred.has(b.id) ? preferred.get(b.id) : Infinity;
      if (pa !== pb) return pa - pb;
      return (b.params ?? 0) - (a.params ?? 0) || (b.workers ?? 0) - (a.workers ?? 0);
    });
  const healthy = sorted.filter((m) => !hordeWorkerBad(m.id));
  return selectHordeRungs(healthy, 24).map((m) => {
    const settings = modelSettingsFor(m);
    return { ...m, ctx: m.ctx || settings.contextTokens || 4096, settings, health: settings.health };
  });
}

/**
 * Cap the live list without cutting a flagship for an idle small rung.
 * The plain eta-first slice(0, 12) dropped busy 26-320B rungs while
 * keeping idle 1-8B ones, so a heavy step's chain had weak rungs and
 * no flagship to wait for. Selection keeps every preferred rung and
 * every 20B+ rung first (in sorted order), fills the rest of the cap
 * from the sorted list, then returns the survivors in sorted order —
 * ordering semantics unchanged, only who survives the cap changes.
 */
export function selectHordeRungs(sorted, cap = 16) {
  const list = Array.isArray(sorted) ? sorted : [];
  const limit = Number.isFinite(Number(cap)) ? Math.max(0, Math.floor(Number(cap))) : 16;
  if (limit === 0) return [];
  // Audit 477: dedupe by trimmed id with safest duplicate merge
  // (padded duplicates survived first-wins and burned cap slots;
  // guest/disabled any, eta worst, workers/perf min).
  const deduped = mergeDuplicateModelRows(list, {
    keyOf: (m) => duplicateIdKey(m?.id), // audit 481 NFKC/format duplicate key
  });
  if (deduped.length <= limit) return deduped;
  const preferred = new Set(HORDE_PREFERRED_ORDER);
  const keep = new Set();
  for (const m of deduped) {
    if (keep.size >= limit) break;
    if (preferred.has(m.id) || (m.params ?? 0) >= 20) keep.add(m);
  }
  for (const m of deduped) {
    if (keep.size >= limit) break;
    keep.add(m);
  }
  return deduped.filter((m) => keep.has(m)).slice(0, limit);
}

/**
 * Read the advertised model IDs without spending a guest credit. Legacy
 * Workers expose a single default model instead of a catalogue.
 */
// Concurrent catalogue loads share one health GET. No result cache
// here: listings must stay live for catalogue refresh (the call-path
// probe in lib/agent.mjs carries the failure negative cache).
const veniceAvailabilityInFlight = new Map();
export function resetVeniceGuestAvailabilityCache() {
  veniceAvailabilityInFlight.clear();
}
export async function fetchVeniceGuestAvailability(env = process.env) {
  const cfg = PROVIDERS['venice-guest'];
  const endpoint = String(env.VENICE_GUEST_ENDPOINT || cfg?.url || '').replace(/\/$/, '');
  if (!endpoint) return { ok: false, oldBuild: false, models: [], reason: 'venice-guest endpoint not reachable: no endpoint configured' };
  const inFlight = veniceAvailabilityInFlight.get(endpoint);
  if (inFlight) return inFlight;
  const run = (async () => {
    const headers = { Accept: 'application/json', 'User-Agent': GENERIC_USER_AGENT };
    if (env.VENICE_GUEST_ACCESS_CODE) headers.Authorization = `Bearer ${env.VENICE_GUEST_ACCESS_CODE}`;
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), 5000);
    const finish = (build) => build;
    try {
      const res = await proxyFetch(endpoint, { method: 'GET', headers, signal: ctl.signal });
      if (!res.ok) return finish({ ok: false, oldBuild: false, models: [], reason: `venice-guest endpoint not reachable: HTTP ${res.status}` });
      const data = await res.json().catch(() => null);
      if (!data?.ok) return finish({ ok: false, oldBuild: false, models: [], reason: 'venice-guest endpoint not reachable: bad or empty /api/models reply' });
      const listed = Array.isArray(data.models)
        ? data.models.map((m) => (typeof m === 'string' ? m : m?.id)).filter(Boolean)
        : [];
      const oldBuild = !Array.isArray(data.models);
      const models = oldBuild && typeof data.model === 'string' ? [data.model] : listed;
      return finish({ ok: true, oldBuild, models });
    } catch (err) {
      const why = err?.name === 'AbortError' ? 'timed out' : (err?.cause?.code || err?.code || err?.message || 'request failed');
      return finish({ ok: false, oldBuild: false, models: [], reason: `venice-guest endpoint not reachable: ${String(why).slice(0, 120)}` });
    } finally {
      clearTimeout(timer);
      veniceAvailabilityInFlight.delete(endpoint);
    }
  })();
  veniceAvailabilityInFlight.set(endpoint, run);
  return run;
}

let lastVeniceGuestBuild = null;

/** Last Venice guest Worker build seen by listModels (for the CLI/doctor line). */
export function getVeniceGuestBuildStatus() {
  return lastVeniceGuestBuild;
}

/** Everything reachable right now: direct pool + Kilo's live list + Gratisfy's live list + error-inbox's. */
export async function listModels(env = process.env, opts = {}) {
  const [gratisfy, inbox, kiloLive, hordeLive, veniceBuild] = await Promise.all([
    fetchGratisfyModels(env),
    fetchErrorInboxModels(),
    fetchKiloModels(),
    fetchHordeLiveModels(env),
    fetchVeniceGuestAvailability(env),
  ]);
  lastVeniceGuestBuild = veniceBuild;
  let direct = directModels(env, opts);
  // Keep only registered guest routes explicitly advertised by this Worker.
  direct = direct.filter((m) => {
    if (!isGuestModel(m)) return true; // audit 476 alias rows drop with dead guest build too
    return veniceBuild.ok && veniceBuild.models.includes(m.id);
  });
  if (kiloLive.length) {
    const firstKilo = direct.findIndex((m) => m.provider === 'kilo');
    const rest = direct.filter((m) => m.provider !== 'kilo');
    rest.splice(firstKilo === -1 ? rest.length : firstKilo, 0, ...kiloLive);
    direct = rest;
  }
  // Audit 478: full safest merge across sources too. safestFields
  // false kept the first copy's inflated ctx/tools/free/params
  // when a second source reported the same route weaker.
  const dedupeSources = (rows) => mergeDuplicateModelRows(rows, {
    keyOf: modelDuplicateKey,
  });
  if (!hordeLive.length) return dedupeSources([...direct, ...gratisfy, ...inbox.models]);
  // The workers by name, then "any uncensored worker" as the explicit
  // auto-pick — a worker that goes offline between listing and asking still
  // leaves the route usable without ever allowing an aligned any-worker job.
  const pos = direct.findIndex((m) => m.provider === 'horde');
  let anyEntry = direct.find((m) => m.provider === 'horde' && m.id === 'any');
  if (anyEntry) {
    const settings = modelSettingsFor(anyEntry);
    anyEntry = { ...anyEntry, settings, health: settings.health };
  }
  const horde = [...hordeLive, ...(anyEntry ? [anyEntry] : [])];
  const rest = direct.filter((m) => m.provider !== 'horde');
  rest.splice(pos === -1 ? rest.length : pos, 0, ...horde);
  return dedupeSources([...rest, ...gratisfy, ...inbox.models]);
}

export function groupBySource(models) {
  return models.reduce((acc, m) => {
    (acc[m.source] ||= []).push(m);
    return acc;
  }, {});
}

/**
 * Trusted model resolution + honest capability reporting.
 *
 * The gateway never trusts a client-supplied model object: `resolveModel`
 * rebuilds the full model from the server-side registry using only the
 * (id, provider, source) triple. This closes an SSRF hole where a client
 * could set `model.url` to an internal address and have the gateway fetch
 * it — every URL and auth style now comes from config, never the wire.
 */

/** What this model can honestly do through the gateway. */
export function capabilities(model) {
  return {
    chat: true,
    // A registry entry may state its support explicitly (the DeepSeek
    // entries do); otherwise the wire shape decides.
    tools: model.tools !== undefined ? model.tools === true : TOOL_CAPABLE_AUTH.has(normalizeIdentityPart(model.auth)),
    reasoning: Array.isArray(model.reasoning) ? model.reasoning : [],
    images: model.images === true,
    contextWindow: model.ctx ?? null,
  };
}

/**
 * The whole catalogue, keyed or not, for /model and /models: what could be
 * selected, which env var unlocks it, and whether it is available right now.
 * No network: this is the static registry (live catalogues ride on top of it
 * at startup).
 */
export function catalogueModels(env = process.env, opts = {}) {
  const includeStock = opts.includeStock === true;
  const out = [];
  for (const [provider, cfg] of Object.entries(PROVIDERS)) {
    for (const entry of cfg.models) {
      if (entry.stock && !includeStock) continue;
      const envKey = entry.envKey || cfg.envKey || null;
      // Cloudflare's endpoint shape is known but the account id rides in the
      // path, so the route counts as reachable and its availability is the
      // configured key pool, not a fixed URL.
      const reachable = provider === 'cloudflare' ? true : Boolean(cfg.url || cfg.baseUrl);
      out.push(withModelMeta({
        id: entry.id,
        label: entry.label,
        provider,
        providerLabel: cfg.label,
        source: 'direct',
        free: entry.free === true,
        auth: cfg.auth,
        url: cfg.url || (cfg.baseUrl ? chatUrl(cfg.baseUrl) : null),
        envKey,
        stock: entry.stock === true,
        available: reachable && (provider === 'hf' ? Boolean(hfToken(env))
          : provider === 'cloudflare' ? cloudflareConfigured(env)
          : provider === 'venice-guest' ? true // default Worker URL baked in; live build check in listModels drops dead rows
          : (!envKey || Boolean(env[envKey]))),
        missingKey: reachable && envKey && !env[envKey] && provider !== 'venice-guest'
          && !(provider === 'cloudflare' && cloudflareConfigured(env))
          && !(provider === 'hf' && hfToken(env)) ? envKey : null,
      }, entry));
    }
  }
  return out;
}

/**
 * Rebuild a trusted model object from an untrusted client reference.
 * Returns null when the triple isn't in the registry. Gratisfy models are
 * live-discovered, so their ids are checked against the live list.
 */
export async function resolveModel(ref, env = process.env, opts = {}) {
  // Round 13: the virtual `auto` model resolves to a marker the chat route
  // expands into the three uncensored routes only. Never a normal route.
  if (isAutoUncensoredModel(ref)) return autoVirtualModel();
  if (isVeniceTwoModel(ref)) return veniceTwoVirtualModel();
  // The app may send just the uncensored model id (or a minimal {id} ref).
  // Accept only the three canonical ids and send each to the source that
  // really serves the uncensored version; an unknown id returns null so the
  // endpoint reports BAD_MODEL instead of falling through to another model.
  if (typeof ref === 'string') {
    const mapped = canonicalRouteForId(ref);
    if (!mapped) return null;
    ref = { id: mapped.id, provider: mapped.provider, source: 'direct' };
  }
  if (!ref || typeof ref !== 'object') return null;
  const hasProvider = typeof ref.provider === 'string' && ref.provider.trim().length > 0;
  const hasSource = typeof ref.source === 'string' && ref.source.trim().length > 0;
  if (hasSource && !hasProvider && normalizeIdentityPart(ref.source) === 'direct') {
    const mapped = canonicalRouteForId(ref.id);
    if (mapped) ref = { ...ref, id: mapped.id, provider: mapped.provider };
  } else if (!hasSource && !hasProvider) {
    const mapped = canonicalRouteForId(ref.id);
    if (mapped) ref = { ...ref, id: mapped.id, provider: mapped.provider, source: 'direct' };
  }
  const includeStock = opts.includeStock === true;
  let { id } = ref;
  if (typeof id !== 'string' || typeof ref.provider !== 'string' || typeof ref.source !== 'string') return null;
  id = id.trim();
  const provider = normalizeIdentityPart(ref.provider);
  const source = normalizeIdentityPart(ref.source);
  if (id.length === 0 || id.length > 300) return null;

  if (source === 'direct') {
    const cfg = PROVIDERS[provider];
    if (!cfg) return null;
    const entry = cfg.models.find((m) => m.id === id);
    if (entry?.stock && !includeStock) return null;
    // A keyed bearer provider resolves only when its key is set — without
    // one the call can only 401, so the gateway must not be talked into it.
    if (cfg.auth === 'bearer' && cfg.envKey && !env[cfg.envKey]
      // Cloudflare resolves on either key spelling, same gate as
      // directModels.
      && !(provider === 'cloudflare' && cloudflareConfigured(env))) return null;
    // HF keyless resolves to a dead route (empty replies): same gate
    // as directModels, either token spelling.
    if (provider === 'hf' && !hfToken(env)) return null;
    // Same per-model key gate as directModels(): a key-gated entry is not
    // resolvable without its key, so the gateway cannot be asked to call it.
    if (entry?.envKey && !env[entry.envKey]) return null;
    if (!entry) {
      // Gratisfy ids are live, not hardcoded — check the live list
      // (which is already uncensored-filtered, so a hit is servable).
      if (provider === 'gratisfy' && env.GRATISFY_API_KEY) {
        const live = await fetchGratisfyModels(env);
        const hit = live.find((m) => m.id === id);
        if (hit) return hit;
      }
      // Horde workers are live, not hardcoded: a pick from /models names one
      // online uncensored worker, and it resolves only while that worker is
      // still in the queue's feed.
      if (provider === 'horde') {
        const live = await fetchHordeLiveModels(env);
        const hit = live.find((m) => m.id === id);
        if (hit) return hit;
      }
      // Kilo ids are live-only (registry models: []): a /models pick
      // must resolve while Kilo still lists it free+uncensored, and
      // never after it drops off the live list.
      if (provider === 'kilo') {
        const live = await fetchKiloModels();
        const hit = live.find((m) => m.id === id);
        if (hit) return hit;
      }
      return null;
    }
    const url =
      provider === 'bro'
        ? env.BRO_BASE_URL
          ? `${env.BRO_BASE_URL.replace(/\/$/, '')}/v1/chat/completions`
          : null
        // Cloudflare's endpoint is built per account from the credential the
        // rotation hands out (lib/agent.mjs urlFor), so there is no static
        // URL here — and none is needed for the pick to resolve.
        : provider === 'cloudflare'
          ? null
          : cfg.url || (cfg.baseUrl ? chatUrl(cfg.baseUrl) : null);
    if (!url && provider !== 'cloudflare') return null;
    const model = withModelMeta({
      id: entry.id,
      label: entry.label,
      provider,
      providerLabel: cfg.label,
      source: 'direct',
      free: entry.free,
      auth: cfg.auth,
      url,
    }, entry);
    // Uncensored-only: a registry entry for an aligned model is inert —
    // it resolves to nothing, so the gateway can never be made to run
    // it, by a stale phone config or a hand-crafted request alike.
    return isUncensoredModel(model) ? model : null;
  }

  if (source === 'error-inbox') {
    // Live-list check like Horde/Gratisfy: a made-up marker id
    // must not resolve through the gateway.
    const live = await fetchErrorInboxModels(env);
    const hit = live.models.find((m) => m.provider === provider
      && (m.id === id || m.key === id || `${provider}/${m.id}` === id));
    if (!hit) return null;
    id = hit.id;
    // Error Inbox's pool models: the wire shape here matches what error-inbox
    // calls directly, so we call it the same way — provider config from our
    // registry, model id as error-inbox reported it.
    const cfg = PROVIDERS[provider];
    if (!cfg) return null;
    const model = {
      id,
      label: id,
      provider,
      providerLabel: cfg.label,
      source: 'error-inbox',
      live: true,
      free: undefined,
      auth: cfg.auth,
      url: cfg.url,
    };
    if (provider === 'hf' && !hfToken(env)) return null; // dead keyless, see direct gate
    // Same live rule as fetchErrorInboxModels(): a client-supplied hf id is
    // not uncensored just because the provider is our curated pool. Without
    // this, a hand-crafted request could run an aligned HF repo through the
    // gateway by claiming source "error-inbox".
    return isUncensoredLiveModel(model) ? model : null;
  }

  return null;
}

/** Annotate a public model list with honest capabilities. */
export function withCapabilities(models) {
  return models.map((m) => ({ ...m, capabilities: capabilities(m) }));
}

/**
 * Round-9 capability battery scope: ONLY the uncensored model routes.
 * Normal failover routes (GrexLabs, freeseek, OVH, vireonix/auto) are
 * disabled for a run started with --uncensored-only.
 */
export const UNCENSORED_ONLY_ROUTE_IDS = Object.freeze([
  'abliteratedai/glm-5.3-flash-abliterated',
  'abliteratedai/deepseek-v4.1-flash-abliterated',
  'horde/GLM-Steam-320B-A18B-v2-3.14bpw-h6-sc-exl3',
]);

export function uncensoredOnlyRoutes(models, family = null) {
  const fam = family ? String(family).toLowerCase() : null;
  return (Array.isArray(models) ? models : []).filter((m) => {
    const id = String(m?.id ?? '').trim();
    if (!UNCENSORED_ONLY_ROUTE_IDS.includes(`${m?.provider}/${id}`)) return false;
    if (fam === 'glm') return /glm/i.test(id);
    if (fam === 'deepseek') return /deepseek/i.test(id);
    return true;
  });
}
