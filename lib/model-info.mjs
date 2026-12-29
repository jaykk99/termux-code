/**
 * Honest route capability lines for /model-info and /model.
 * Registry entries that declare tools:false (all text-protocol routes)
 * never claim native function calling.
 */
import { capacityTodayLine } from './model-capacity.mjs';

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
export const FREE_ROUTE_ORDER_LINE =
  'Free route order: AbliteratedAI uncensored DeepSeek/GLM (when the IP is verified) → '
  + 'GrexLabs standard GLM/DeepSeek fallback (reachability probe; phone IP only, cloud VM gets Cloudflare 403 and is skipped fast) → '
  + 'Vireonix auto (vireonix/auto; pool includes GLM per owner brief, live /v1/models says MiniMax M3.1 Flash + M3 fallback and local models, not always GLM) → '
  + 'OVH AI Endpoints standard (last fallback) DeepSeek (no auth header, 2/min, no advertised daily cap) → '
  + 'freeseek deepseek-flash (PoW enrolment, one token per install, 30/day, shared pool may be out of credit HTTP 402) → '
  + 'Inferway guest → FLM (auto; host-chosen model, answered as NVIDIA Nemotron) → '
  + 'APIsFreeLLM (apisfreellm.com, then api.apiaifree.com) → Kilo free ids (Nemotron/Particle/Flint; paid ids never called) → '
  + 'BlockRun free ids (Nemotron/Laguna/Step/Inkling/MiniMax; paid ids never called) → '
  + 'AI Horde uncensored (GLM Steam low priority filler when faster GLM sources are used up/parked and GLM used < 200; max 3 concurrent, separate Horde job ids, anonymous, no fake kudos) → Venice Guest pin-only last resort. '
  + 'Limits are reported by each provider; free caps reset at 00:00 UTC where the provider reports a UTC day. '
  + 'GLM 5.3 Flash and DeepSeek V4.1 Flash show used today, each real source with its cap, and what is left to 200 in /routes usage; shared AbliteratedAI/GrexLabs pools are one cap total across GLM and DeepSeek; vireonix/auto is MiniMax M3.1 Flash and never counted; OVH 2/min is paced 31s apart and parks on 429 for its reset window.';

export function modelInfoLines(model = {}) {
  const lines = [
    `Selected: ${model.provider}/${model.id} (${model.source || 'direct'})`,
    modelToolsLine(model),
  ];
  if (model.quota) lines.push(`  Limits (reported by provider): ${String(model.quota).replace(/^reported by provider:\s*/i, '')}`);
  lines.push(`  ${FREE_ROUTE_ORDER_LINE}`);
  lines.push(`  ${capacityTodayLine()}`);
  lines.push('  Classification: model name/provider allowlist. This is not proof that a hosted model is unfiltered; providers can change routing and models may decline requests.');
  return lines;
}
