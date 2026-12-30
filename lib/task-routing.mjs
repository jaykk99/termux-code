/**
 * Task-based model routing for termux-code.
 *
 * The failover chain (lib/failover.mjs) used to walk one fixed order for
 * every task: keyless tool-capable first, then keyed, then chat-only.
 * That order is task-blind — a one-line question paid the same queue
 * wait as a multi-file refactor, and a refactor could start on a 1B
 * worker with a 512-token output cap while a stronger route sat idle
 * further down the chain.
 *
 * Routing is a chain-order PREFERENCE, not a pin:
 *   - classifyTaskRoute() reads the task text (reusing the effort /
 *     reasoning classification in lib/effort.mjs and lib/reasoning.mjs,
 *     extended where it cannot tell the cases apart) and returns a
 *     route class: 'heavy', 'balanced', or 'fast'.
 *   - orderRoutes() re-sorts the already-built failover plan for that
 *     run: strongest routes first for a heavy task, smallest/fastest
 *     first for a fast one, untouched for balanced. It never drops a
 *     route, so a preferred route being down, slow, or out of quota
 *     still falls through to the normal order, and the chain's own
 *     retry/backoff/skip/quota logic is untouched.
 *   - A manual --model or /model choice always wins: the CLI only
 *     passes a route class when the seat is the default model, and
 *     completeWithFailover() never applies routing under a pinFirst.
 *
 * UNCENSORED-ONLY (Jay's order): routing only ever reorders models
 * already in the uncensored pool (lib/models.mjs, lib/uncensored.mjs).
 * It never adds a model, never names one outside the pool, and never
 * routes to an aligned model. No new API keys: only routes already
 * gated on in the user's config are in the plan to reorder.
 *
 * Route classes, from the actual pool (lib/models.mjs) and evidence in
 * the repo, not guesses:
 *   heavy — the strongest available uncensored backends. Ranked by
 *     model size (the Horde feed's own biggest-first order, and the
 *     registry's 1M-context flagship builds: DeepSeek V4.1 Flash and
 *     GLM-5.3 Flash, both tool-capable with reasoning), tools first,
 *     Horde after non-Horde at the same size (Horde workers carry a
 *     512-token output cap — README and bin/termux-code.mjs defaultModel
 *     — so a long refactor truncates on them). Evidence: the Dec 10
 *     stress test — a multi-file edit passes on Qwen3.5-35B Heretic and
 *     fails on gemma-4-31B Heretic — and the Dec 9 live Horde check
 *     (Skyfall-31B best availability, Qwen4-35B newest).
 *   fast — the smallest/fastest endpoints: small Horde workers (1B-8B),
 *     the 20B Heretic HF builds, LLM7's Gemma 4. Short outputs fit
 *     their caps, and a one-line question should not wait on a flagship
 *     queue.
 *   balanced — the existing failover order, unchanged.
 * Venice guest stays last in every class: it is slow (~1 min/call)
 * and capped (~8 prompts/day), so it is a last-resort rung, never a
 * routed first attempt (same rule buildFailoverPlan already applies).
 * A provider the circuit breaker has cooling down stays demoted in
 * every class: a known-bad route is not promoted by being strong.
 */
import { numEta, ETA_IDLE_SECONDS } from './eta-policy.mjs';

import { capabilities, hordeParams, HORDE_DEMOTED_ORDER, isGuestModel } from './models.mjs';
import { chooseEffort } from './reasoning.mjs';
import { buildTaskNeed } from './research-how.mjs';
import { detectBigBuild } from './big-build.mjs';
import { classifyChatIntent } from './chat-intent.mjs';
import { detectMoneyTask } from './money.mjs';

export const ROUTE_CLASSES = ['heavy', 'balanced', 'fast'];

/**
 * The deliverable is short text whatever the subject is: a commit
 * message or a summary. Checked first so "write a commit message for
 * the refactor" routes fast, not heavy.
 */
const SHORT_OUTPUT = /\bcommit (?:message|msg)\b|\bsummari[sz]e\b|\bsummary\b/i;

/**
 * Heavy work: multi-file refactors and rewrites, migrations,
 * architecture, end-to-end builds, audits, deploys, and deep
 * debugging (a crash / flake / race across files, not one syntax
 * error). A heavy plan/design names the thing being designed.
 */
const HEAVY =
  /\b(?:refactor\w*|rewrit\w*|migrat\w*|architect\w*|redesign\w*|multi[- ]file|multiple files|entire (?:codebase|repo\w*|project|app\w*)|whole (?:codebase|repo\w*|project|app\w*)|end[- ]to[- ]end|full[- ]stack|fix all|audit\w*|production|deploy\w*|race condition|across (?:all|multiple)|deep[- ]debug|debugg?\w*(?: the| a)? (?:crash|intermittent|flaky|failing|hang))\b/i;
const HEAVY_PLAN =
  /\b(?:plan|design)\b[^.;]{0,60}\b(?:architect\w*|system|module|migration|refactor\w*|integrat\w*|feature|api|database|schema)\b/i;
/**
 * Research and diagnosis work is reasoning-heavy even when short:
 * comparing options, investigating a failure, optimising. A small
 * model guessing here is how shallow research and weak fixes happen.
 */
const HEAVY_RESEARCH =
  /\b(?:research|compare|analy[sz]e|investigate|optimi[sz]e|why (?:does|is|did)|root cause)\b/i;
const HEAVY_DEBUG =
  /\b(?:debug|fix)\b[^.;]{0,40}\b(?:bug|crash|error|failure|failing|hang|leak|race)\b/i;
/**
 * Ordinary coding/research steps are heavy too. The keyword classes
 * above only caught the dramatic end (refactor, research, crash), so
 * "update the parser to handle empty input", "add tests for the
 * store module" and "edit src/store.mjs to add deleteJob" fell to
 * balanced/fast — where weak-rung deferral does not apply and a
 * small rung could answer a coding step while a flagship sat in the
 * chain (audited 2026-12-17). An action verb aimed at code, a named
 * source file, or a diagnosis ask ("look into why…") is coding or
 * research work and routes strongest-first. Short-output and
 * syntax/typo asks still win fast above.
 */
const CODING_STEP =
  /\b(?:add|implement|edit|update|change|modify|write|create|build|fix|patch|extend|wire|hook up|port|convert|rename|remove|delete|replace|handle|support)\b[^.;]{0,80}\b(?:function|method|class|module|component|parser|handler|endpoint|route|api|cli|script|app|feature|toggle|logic|retry|cache|store|database|schema|test|tests|bug|code|file|config|command|tool|server|client|ui|page|form|button|login|auth|session|queue|worker|build|deploy|src|lib|bin)\b/i;
const SOURCE_FILE =
  /\b[\w./-]+\.(?:mjs|cjs|js|ts|tsx|jsx|py|rs|go|java|rb|php|c|cpp|h|css|html|json|ya?ml|toml|sh)\b/i;
const DIAGNOSIS =
  /\b(?:look into|figure out|find out|track down|diagnos\w*|troubleshoot\w*)\b[^.;]{0,60}\b(?:why|bug|crash|error|failure|failing|hang|leak|broken|disappear\w*|wrong)\b/i;

/** Small work: a syntax fix, a typo, a one-liner, a short question. */
const FAST_TASK =
  /\bsyntax\b|\btypo\b|\bone[- ]lin\w*\b|^(?:what (?:is|does|are)|define |how do i |list |tell me )/i;

/**
 * Classify one task into a route class, with the reason named so a
 * bad routing decision is diagnosable from the run's own output.
 * Returns { routeClass, reason }. The explicit patterns above run
 * first; anything they miss falls back to the effort classification
 * (deep -> heavy, balanced -> balanced, fast -> fast).
 */
export function classifyTaskRoute(prompt) {
  const text = String(prompt ?? '').trim();
  if (!text) return { routeClass: 'fast', reason: 'empty prompt' };
  // Plain chat / exact-reply (live battery 2026-12-18 case 1): the
  // fast class seated weak 8B rungs first and one spent 205s writing
  // files for a one-word chat prompt. Chat answers in text only
  // (lib/chat-intent.mjs) and routes balanced, where a weak seat or
  // sticky rung cannot jump the stronger routes.
  const chat = classifyChatIntent(text);
  if (chat.chat) return { routeClass: 'balanced', reason: `plain chat (${chat.reason})` };
  const short = SHORT_OUTPUT.exec(text);
  if (short) return { routeClass: 'fast', reason: `short output (${short[0].toLowerCase()})` };
  // Huge prompts and multi-file deliverable contracts are heavy work even
  // when the body mentions a word like "syntax" (prompt 06: 102,550 chars,
  // ten deliverables, was routed fast by the syntax/typo rule and given to
  // weak 1B-8B workers). Small "fix the syntax error" asks stay fast below.
  const namedFiles = new Set([...text.matchAll(/\b[A-Za-z0-9_][A-Za-z0-9_./-]*\.(?:mjs|cjs|js|json|md|txt|tsv|csv|patch|py|sh)\b/g)].map((m) => m[0].toLowerCase()));
  if (text.length >= 12_000 || (/^\s*DELIVERABLE:/mi.test(text) && namedFiles.size >= 2)) {
    return { routeClass: 'heavy', reason: 'huge/multi-file deliverable contract' };
  }
  // A syntax/typo fix is small work even though it says "fix ... error".
  if (/\b(?:syntax|typo)\b/i.test(text)) return { routeClass: 'fast', reason: 'keyword "syntax/typo"' };
  // CC-to-crypto / money reasoning seats flagship (100B+ when idle):
  // deterministic money tool does numbers, model synthesis is heavy.
  if (detectMoneyTask(text).kind === 'cc-to-crypto') return { routeClass: 'heavy', reason: 'cc-to-crypto money task' };
  const heavy = HEAVY.exec(text) || HEAVY_PLAN.exec(text) || HEAVY_RESEARCH.exec(text) || HEAVY_DEBUG.exec(text);
  if (heavy) return { routeClass: 'heavy', reason: `keyword "${heavy[0].toLowerCase()}"` };
  // A non-trivial build task researches how first and builds to a
  // quality bar (lib/research-how.mjs); that is heavy work and belongs
  // on the strongest rungs, not balanced. Trivial edits never trip
  // buildTaskNeed, so small work stays fast.
  const build = buildTaskNeed(text);
  if (build.needed) return { routeClass: 'heavy', reason: `build task (${build.topic})` };
  // A big build (thousands of lines / many modules) is heavy in every
  // phase — architecture, coding, search, debug — so the strongest
  // uncensored routes lead and weaker rungs are last resort only.
  const big = detectBigBuild(text);
  if (big.needed) return { routeClass: 'heavy', reason: `big build (${big.reason})` };
  const coding = CODING_STEP.exec(text) || DIAGNOSIS.exec(text);
  if (coding) return { routeClass: 'heavy', reason: `coding/research step (${coding[0].toLowerCase().slice(0, 40)})` };
  if (SOURCE_FILE.test(text) && /\b(?:add|implement|edit|update|change|fix|write|create|remove|delete|rename|patch)\b/i.test(text)) {
    return { routeClass: 'heavy', reason: 'coding step (named source file)' };
  }
  const fast = FAST_TASK.exec(text);
  if (fast) return { routeClass: 'fast', reason: `keyword "${String(fast[0]).toLowerCase().trim()}"` };
  const effort = chooseEffort(text);
  return {
    routeClass: effort === 'deep' ? 'heavy' : effort,
    reason: `effort=${effort}`,
  };
}

/**
 * Capability tier of one pool model, 0 (smallest) to 3 (strongest for
 * coding/planning/debug). Generation and documented capability outrank
 * raw size: the registry's newest flagships (DeepSeek V4.1 Flash,
 * GLM-5.3 Flash, Qwen3.8-27B — 262k-1M context, native tools,
 * reasoning, all recorded in lib/models.mjs) are tier 3, while the
 * older Llama-3.1-era roleplay lineages (Euryale 70B, Magnum 72B,
 * Hermes 405B, Dolphin) cap at tier 2 however big their B-number is:
 * size alone used to seat a 405B RP fine-tune ahead of the flagship
 * coding routes on every heavy task (stale ranking, audited
 * 2026-12-17 against the inventory build that stranded at 91 lines).
 * Within a generation, parameter count from the id/label still ranks
 * (the Horde feed's biggest-first order uses the same number). A model
 * with no size/capability evidence (Bro, Venice's own line, opaque
 * live ids) is medium: never promoted or demoted on evidence it does
 * not declare. Metadata counts as evidence: a live-catalogue entry
 * declaring >=262k context + tools + reasoning is a flagship whatever
 * its name.
 */
export function modelTier(model) {
  const id = `${model?.id || ''} ${model?.label || ''}`;
  // Known weak lineages for heavy work, whatever their size label says:
  // live 2026-12-16 mini-magnum/Stheno/Rocinante answered heavy steps
  // when strong rungs flapped and drifted off-spec (jest/babel on a
  // node:test ask, 43 steps, test failing). MythoMax is the same
  // L2-era RP class. "magnum" used to promote mini-magnum to tier 2
  // on the family name alone. These cap at tier 1: fine for
  // chat/fast/trivial, never a heavy first choice.
  if (/\bmini[-_ ]?magnum\b|stheno|rocinante|mythomax/i.test(id)) return 1;
  // gemma-4-31B heretic by size reads tier 2, but the evidence says
  // otherwise for heavy work: Dec 10 multi-file edit fails on it and
  // passes on Qwen3.5-35B, and 2026-12-17 it carried a heavy tracker
  // build into fs_utils.mjs drift for 25 steps while Qwen rungs
  // flapped. Cap it weak for heavy routing/stickiness; balanced and
  // fast work still uses it (live paygate/node passes same day).
  if (/gemma-4-31b/i.test(id)) return 1;
  const params = hordeParams(model?.id) ?? hordeParams(model?.label);
  // A small named size is small whatever family name it borrows
  // (deepseek-v4-pro-qwen3.5-9b is a 9B, not the V4.1 flagship).
  if (params != null && params < 20) return params >= 8 ? 1 : 0;
  // Newest flagship generation, by family or by declared metadata.
  const caps = capabilities(model || {});
  if (/deepseek-v4|glm-4\.7|glm-5|qwen3\.8|qwen4/i.test(id)) return 3;
  if ((caps.contextWindow ?? 0) >= 262_144 && caps.tools && caps.reasoning.length) return 3;
  // Older big RP/general lineages: strong, but never ahead of the
  // flagships above on size alone.
  if (/euryale|magnum|hermes|dolphin/i.test(id)) return 2;
  if (params != null) {
    if (params >= 70) return 3;
    if (params >= 20) return 2;
    return 1;
  }
  if (/gpt-oss-20b/i.test(id)) return 2;
  return 1;
}

/** 100B+ flagship promotion (J 2026-12-18: get 100B uncensored,
 * top tier). GLM-Steam-320B and demigod-goliath-120b already sit in
 * the Horde pool; nothing seated them first and the 105s stall cap
 * killed the 120B before first token. Promote only tier-3 100B+
 * (Hermes-405B tier-2 RP cap keeps winning over size) and only when
 * the queue will not eat the task: eta idle (<=30s), workers>=2, or
 * non-Horde. Busy 100B+ stays depth behind faster flagships. */
export function isBigFlagship(model) {
  // demigod-goliath-120b live probe 2026-12-18: zero-width garbage +
  // truncated JSON at 107s. 120B but not tool-usable; never promote
  // until re-probed clean. GLM-Steam-320B answered exact JSON 131s.
  if (/demigod-goliath/i.test(String(model?.id ?? ''))) return false;
  const params = model?.params ?? hordeParams(model?.id) ?? hordeParams(model?.label);
  if (!(params >= 100) || modelTier(model) < 3) return false;
  const horde = model?.auth === 'horde' || model?.provider === 'horde';
  if (!horde) return true;
  if ((model?.workers ?? 0) >= 2) return true;
  const eta = numEta(model?.eta); return eta !== null && eta <= ETA_IDLE_SECONDS;
}
export function modelParams(model) {
  return model?.params ?? hordeParams(model?.id) ?? hordeParams(model?.label) ?? 0;
}

/** A rung with live evidence of being slow, whatever its size.
 * Skyfall-31B: 6 workers on 2026-12-17, down to 1 slow worker by
 * 2026-12-18 — the battery case 6 stall switch fired at 105s on it
 * and the task still timed out, same on J's phone. It stays in the
 * pool (uncensored, direct answers) but heavy/coding steps seat it
 * behind the faster flagships of its tier, and lib/failover.mjs
 * gives it a shorter stall threshold. */
export function isSlowRung(model) {
  return /skyfall/i.test(String(model?.id ?? ''));
}

/** A rung too weak to trust with a heavy step when a strong rung exists. */
export function isWeakRung(model) {
  return !isGuestModel(model) && modelTier(model) < 2;
}

/**
 * Reorder an already-built failover plan for one run. Pure: never
 * mutates the input, never drops a route, never adds one. 'balanced'
 * (and anything unknown) returns the plan unchanged.
 *
 * Sort keys, in order:
 *   venice-guest last — slow (~1 min) and capped (~8/day), a
 *     last-resort rung in every class.
 *   cooling-down providers demoted — the circuit breaker's verdict
 *     outranks capability: a strong route that just failed three
 *     times is not tried first.
 *   heavy: biggest tier first, slow-evidence rungs (Skyfall) behind
 *     the faster flagships of their tier, tool-capable before
 *     chat-only, then non-Horde before Horde at the same size (the
 *     512-token output cap), then keyless before keyed.
 *   fast: smallest tier first, tool-capable before chat-only, then
 *     keyless before keyed.
 * Equal keys keep the plan's own order (stable sort), so inside a
 * tier the chain's rank and free-first rules still decide.
 */
export function orderRoutes(plan, routeClass, tracker = null) {
  if (routeClass !== 'heavy' && routeClass !== 'fast') return [...plan];
  const key = (m) => {
    const guest = isGuestModel(m) ? 1 : 0; // audit 476: auth alias + padded/case spelling last too
    const cooling = tracker?.isCoolingDown?.(m.provider) ? 1 : 0;
    const tier = modelTier(m);
    const tools = capabilities(m).tools ? 0 : 1;
    const horde = m.auth === 'horde' || m.provider === 'horde' ? 1 : 0;
    const keyless = m.auth === 'none' || m.auth === 'horde' ? 0 : 1;
    const slow = isSlowRung(m) ? 1 : 0;
    // Demoted rungs (partial FAIL on re-probe, audit 444:
    // Qwen/Qwen4-35B-A3B padlock evasive) seat behind every
    // non-demoted route: tier alone would re-promote a demoted
    // 35B flagship ahead of exact-pass small rungs on heavy work.
    // Venice guest still last (guest key first); a manual pin
    // never reaches orderRoutes.
    const demoted = HORDE_DEMOTED_ORDER.has(String(m.id ?? '').trim()) ? 1 : 0;
    // Owner brief 2026-12-28 route order: AbliteratedAI uncensored DS/GLM ->
    // GrexLabs GLM/DS (reachability probe; phone IP) -> vireonix/auto ->
    // OVH DeepSeek (no auth, 2/min) -> freeseek DeepSeek (PoW token, 30/day)
    // -> existing general keyless routes -> Horde GLM Steam low priority ->
    // Venice Guest pin-only last resort. Unlisted routes (keyed and other
    // general keyless ones) tie with Horde at 11 so fast/heavy tier sizing
    // still decides among them, as before.
    const keylessEarly = {
      abliteratedai: 0,
      grexlabs: 1,
      vireonix: 2,
      ovh: 3,
      freeseek: 4,
      inferway: 5,
      apiaifree: 6,
      horde: 11,
      'venice-guest': 12,
    };
    const providerKey = String(m.provider ?? '').trim().toLowerCase();
    const earlyFree = Object.hasOwn(keylessEarly, providerKey)
      ? keylessEarly[providerKey]
      : 11;
    const effTier = providerKey === 'apiaifree' || providerKey === 'apisfreellm' ? 4 : tier;
    const big = isBigFlagship(m) ? 1 : 0;
    const busyQueue = m.provider === 'hf' || (numEta(m.eta) ?? 0) > ETA_IDLE_SECONDS ? 1 : 0; // HF unknown eta is not idle
    // 100B+ flagship is a planner/reviewer, not the driver: at
    // ~131s a step it must not pay that cost on every tool call
    // when a 26-35B tier-3 rung can drive (audit 2026-12-23). It
    // stays ahead of weaker tiers as the escalation rung.
    return routeClass === 'heavy'
      ? [guest, cooling, demoted, earlyFree, -effTier, big, busyQueue, slow, tools, horde, keyless]
      : [guest, cooling, demoted, earlyFree, tier, tools, keyless];
  };
  return [...plan].sort((a, b) => {
    const ka = key(a);
    const kb = key(b);
    for (let i = 0; i < ka.length; i++) {
      if (ka[i] !== kb[i]) return ka[i] - kb[i];
    }
    return 0;
  });
}

/**
 * Is task routing on? Config knob `taskRouting` in
 * ~/.termux-code/config.json (default on), with the env override
 * TERMUX_CODE_TASK_ROUTING winning over it: 'off' / '0' / 'false' /
 * 'no' turns it off, anything else truthy turns it on. No new keys,
 * no new files: the knob only ever reorders routes already in the
 * user's pool.
 */
export function routingEnabled(cfg = {}, env = process.env) {
  const raw = env?.TERMUX_CODE_TASK_ROUTING;
  if (typeof raw === 'string' && raw.trim()) {
    return !/^(0|off|false|no)$/i.test(raw.trim());
  }
  return cfg?.taskRouting !== false;
}
