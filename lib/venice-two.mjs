/**
 * Venice two-model mode (J, 2026-12-29): ONLY GLM uncensored and
 * DeepSeek uncensored on the Venice guest endpoint, hedged race,
 * streaming first token wins.
 *
 * Cap truth: the Venice guest budget (~8 replies/day, shared) is
 * upstream and stays. No IP/browser/fingerprint/session rotation,
 * no cap removal. On cap both routes park; with no fallback in
 * this mode it is dead until reset unless J exits the mode
 * (/model auto or /model all). A hedged race can spend a second
 * guest reply when the lead is slow, so cap can hit faster.
 */
export const VENICE_TWO_ID = 'venice-two';
export const VENICE_TWO_LABEL = 'Venice two (GLM + DeepSeek uncensored only)';
export const VENICE_TWO_WARNING =
  'Venice two mode: only GLM uncensored + DeepSeek uncensored on the Venice guest endpoint. '
  + 'Guest cap (~8 replies/day shared) still applies, no rotation. When cap hits both park '
  + 'and this mode is dead until reset unless you exit it (/model auto). '
  + 'Hedged race may spend a second guest reply on slow turns.';
export const VENICE_TWO_DEFS = Object.freeze([
  Object.freeze({ family: 'deepseek', provider: 'venice-guest', id: 'deepseek-v4-1-flash-uncensored', label: 'DeepSeek V4.1 Flash Uncensored (Venice guest)' }),
  Object.freeze({ family: 'glm', provider: 'venice-guest', id: 'olafangensan-glm-4.7-flash-heretic', label: 'GLM 4.7 Flash Heretic (Venice guest)' }),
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
export function veniceTwoAllOutText(plan) {
  const lines = (plan?.rows || []).map((r) => `${r.def.label} — ${!r.model ? 'not in catalogue' : r.parked ? 'parked / cap' : 'no answer'}`);
  return ['Venice two mode is out. No other model was used.', ...lines, VENICE_TWO_WARNING].join(' ');
}
const isCapError = (e) => Boolean(e?.capped || e?.code === 'NO_SIGNUP_DAILY_CAP'
  || /daily (?:limit|cap)|guest.*cap|cap.*reached|rate.?limit|429/i.test(String(e?.message ?? e ?? '')));
/**
 * Hedged first-token race over exactly the two routes.
 * call(model, {signal, onToken}) -> reply. Lead starts now; sibling
 * starts only after hedgeMs with no token (saves cap on fast turns).
 * First token locks the winner, loser aborts. Cap error stops the
 * race: sibling shares the same guest budget, never re-burned.
 */
export async function raceVeniceTwo(routes, call, { hedgeMs = 8000, onToken = null, signal = null } = {}) {
  const list = (Array.isArray(routes) ? routes : []).filter(isVeniceTwoRoute).slice(0, 2);
  if (!list.length) throw new Error(veniceTwoAllOutText({ rows: VENICE_TWO_DEFS.map((def) => ({ def, model: null })) }));
  return new Promise((resolve, reject) => {
    let settled = false; let winner = null; let started = 0; let failed = 0; let lastErr = null; let hedgeTimer = null;
    const controllers = list.map(() => new AbortController());
    const onAbort = () => controllers.forEach((c) => c.abort(signal?.reason));
    signal?.addEventListener?.('abort', onAbort, { once: true });
    const finish = (fn, val) => {
      if (settled) return; settled = true;
      if (hedgeTimer) clearTimeout(hedgeTimer);
      signal?.removeEventListener?.('abort', onAbort);
      fn(val);
    };
    const start = (i) => {
      if (settled || i >= list.length || winner) return;
      started += 1;
      const model = list[i];
      Promise.resolve()
        .then(() => call(model, {
          signal: controllers[i].signal,
          onToken: (chunk) => {
            if (!winner && chunk) {
              winner = model;
              controllers.forEach((c, j) => { if (j !== i) c.abort(new Error('sibling won first token')); });
            }
            if (winner === model) onToken?.(chunk, model);
          },
        }))
        .then((reply) => {
          if (!winner) winner = model;
          if (winner === model) finish(resolve, { reply, model, raced: started });
        })
        .catch((err) => {
          if (settled || winner === model && controllers[i].signal.aborted) return;
          if (winner && winner !== model) return;
          failed += 1; lastErr = err;
          if (isCapError(err)) { finish(reject, err); return; }
          if (started < list.length) start(started);
          else if (failed >= started) finish(reject, lastErr);
        });
      if (i === 0 && list.length > 1) {
        hedgeTimer = setTimeout(() => { if (!winner && !settled) start(1); }, Math.max(0, hedgeMs));
        hedgeTimer.unref?.();
      }
    };
    start(0);
  });
}
