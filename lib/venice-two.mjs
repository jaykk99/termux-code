/**
 * Venice two-model mode (J, 2026-12-29): ONLY GLM uncensored and
 * DeepSeek uncensored on the Venice guest endpoint, sequential
 * with streaming deltas. NOT a hedged race: both routes share one
 * Worker browser/page and one guest budget, so a sibling started
 * while the lead is live navigates the shared page and kills both
 * calls (live 2026-12-29: DeepSeek empty 84s, GLM 502). The sibling
 * runs only after the lead FAILS.
 *
 * Cap truth: the Venice guest budget (~8 replies/day, shared) is
 * upstream and stays. No IP/browser/fingerprint/session rotation,
 * no cap removal. On cap both routes park; with no fallback in
 * this mode it is dead until reset unless J exits the mode
 * (/model auto or /model all). The sibling runs only when the lead
 * failed before submit; after submit/first token no sibling retry
 * burns a second reply.
 */
export const VENICE_TWO_ID = 'venice-two';
export const VENICE_TWO_LABEL = 'Venice two (GLM + DeepSeek + Venice Unrestricted 1.2)';
export const VENICE_TWO_WARNING =
  'Venice two mode: GLM uncensored + DeepSeek uncensored + Venice Unrestricted 1.2 on the Venice guest endpoint. '
  + 'Guest cap (~8 replies/day shared) still applies, no rotation. When cap hits both park '
  + 'and this mode is dead until reset unless you exit it (/model auto). '
  + 'Sequential: the sibling model runs only if the first fails before submit; after submit no second guest reply is spent.';
export const VENICE_TWO_DEFS = Object.freeze([
  Object.freeze({ family: 'glm', provider: 'venice-guest', id: 'olafangensan-glm-4.7-flash-heretic', label: 'GLM 4.7 Flash Heretic (Venice guest)' }),
  Object.freeze({ family: 'deepseek', provider: 'venice-guest', id: 'deepseek-v4-1-flash-uncensored', label: 'DeepSeek V4.1 Flash Uncensored (Venice guest)' }),
  Object.freeze({ family: 'venice', provider: 'venice-guest', id: 'venice-uncensored-1-2', label: 'Venice Unrestricted 1.2 (Venice guest)' }),
]);
const keyOf = (m) => `${String(m?.provider ?? '').trim().toLowerCase()}/${String(m?.id ?? '').trim().toLowerCase()}`;
export const isVeniceTwoRoute = (m) => VENICE_TWO_DEFS.some((d) => keyOf(m) === `${d.provider}/${d.id}`);
export function isVeniceTwoPin(value) {
  const k = String(value ?? '').trim().toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  return k === 'venice two' || k === 'venice 2' || k === 'glm deepseek venice';
}
export function isVeniceTwoModel(value) {
  if (typeof value === 'string') return isVeniceTwoPin(value);
  return Boolean(value && String(value.id ?? '') === VENICE_TWO_ID
    && ['venice-two', ''].includes(String(value.provider ?? '').trim().toLowerCase()));
}
export function veniceTwoVirtualModel() {
  return {
    id: VENICE_TWO_ID, label: VENICE_TWO_LABEL, provider: 'venice-two',
    providerLabel: 'Venice Guest', source: 'venice-two', free: true, auth: 'venice-guest',
    tools: false, uncensored: true, uncensoredOnly: true, veniceTwo: true,
    usage: VENICE_TWO_WARNING, countText: VENICE_TWO_WARNING,
  };
}
/** Exact two routes from a pool, fastest measured first; nothing else ever. */
export function veniceTwoPlan(models, { routeHealth = null, tracker = null } = {}) {
  const list = Array.isArray(models) ? models : [];
  const rows = [];
  for (const def of VENICE_TWO_DEFS) {
    const model = list.find((m) => keyOf(m) === `${def.provider}/${def.id}` && !m.disabled) || null;
    const parked = Boolean(model && (tracker?.modelParked?.(def.provider, def.id)
      || tracker?.isQuotaBlocked?.(def.provider) || tracker?.isCoolingDown?.(def.provider)));
    const latency = Number(routeHealth?.latencyP50Ms?.(`${def.provider}/${def.id}`));
    rows.push({ def, model, parked, latencyMs: Number.isFinite(latency) && latency > 0 ? latency : null });
  }
  const eligible = rows.filter((r) => r.model && !r.parked)
    .sort((a, b) => (a.latencyMs ?? Infinity) - (b.latencyMs ?? Infinity));
  return { eligible, rows, warning: VENICE_TWO_WARNING };
}
/**
 * Slice-gate lease for a venice-two pin: exactly the two guest routes,
 * reserved without a gate probe. Probing the gate would burn a scarce
 * guest reply, and probing any other route would substitute a model
 * J did not pin. The first real slice request is the gate.
 */
export function veniceTwoGateLease(models, opts = {}) {
  const plan = veniceTwoPlan(models, opts);
  const rows = plan.eligible.map((r) => ({
    name: `${r.model.provider}/${r.model.id}`,
    model: r.model,
    ok: true,
    sentinel: false,
    validity: 1,
    ms: 0,
    status: 'reserved for real slice (venice-two pin, guest reply not burned on gate)',
    detail: 'venice-two pin: slice lease is GLM + DeepSeek guest only, no substitute route probed',
  }));
  return { ok: rows.length > 0, chosen: rows[0] || null, passers: rows, routes: rows, elapsedMs: 0, venicePinned: true, plan };
}

export function veniceTwoAllOutText(plan) {
  const lines = (plan?.rows || []).map((r) => `${r.def.label} — ${!r.model ? 'not in catalogue' : r.parked ? 'parked / cap' : 'no answer'}`);
  return ['Venice two mode is out. No other model was used.', ...lines, VENICE_TWO_WARNING].join(' ');
}
const isCapError = (e) => Boolean(e?.capped || e?.code === 'NO_SIGNUP_DAILY_CAP'
  || /daily (?:limit|cap)|guest.*cap|cap.*reached|rate.?limit|429/i.test(String(e?.message ?? e ?? '')));
/**
 * Sequential exact-two walk. Lead first; sibling ONLY after the lead
 * fails BEFORE it was submitted (never hedged into the shared Worker
 * page). Once the lead POST is dispatched (onSubmitted, a first
 * token, or err.submitted) a guest reply may already be spent from
 * the shared ~8/day budget, so a sibling retry would burn a second
 * reply for the same ask: the failure surfaces instead. Pre-submit
 * failures (no endpoint, launch cooldown, unsupported model, cap
 * park) spent nothing and may still run the sibling. Cap error
 * always stops the walk. hedgeMs is accepted and ignored.
 */
export async function raceVeniceTwo(routes, call, { onToken = null, signal = null } = {}) {
  const list = (Array.isArray(routes) ? routes : []).filter(isVeniceTwoRoute).slice(0, VENICE_TWO_DEFS.length);
  if (!list.length) throw new Error(veniceTwoAllOutText({ rows: VENICE_TWO_DEFS.map((def) => ({ def, model: null })) }));
  let lastErr = null;
  for (let i = 0; i < list.length; i += 1) {
    if (signal?.aborted) throw signal.reason || new Error('aborted');
    const model = list[i];
    let submitted = false;
    let firstToken = false;
    try {
      const reply = await call(model, {
        signal,
        onSubmitted: () => { submitted = true; },
        onToken: (chunk) => { if (chunk) { submitted = true; firstToken = true; onToken?.(chunk, model); } },
      });
      return { reply, model, raced: i + 1, submitted, firstToken };
    } catch (err) {
      lastErr = err;
      const spent = submitted || firstToken || err?.submitted === true
        || err?.firstToken === true || err?.partialTokens === true;
      if (spent && err && typeof err === 'object') {
        err.submitted = true;
        if (firstToken || err.firstToken) err.firstToken = true;
        err.siblingSkipped = 'submitted';
      }
      if (isCapError(err) || signal?.aborted || spent) throw err;
    }
  }
  throw lastErr || new Error(veniceTwoAllOutText({ rows: VENICE_TWO_DEFS.map((def) => ({ def, model: null })) }));
}
