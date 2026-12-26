/**
 * Catalogue freshness for a long session.
 *
 * The model catalogue used to load once at startup (and again only on
 * /key), so an interactive session open for an hour walked a frozen
 * snapshot: Horde eta/worker counts from startup decided idle-vs-busy
 * ordering and the congested-family skip, workers that came online
 * never joined the chain, and workers that left stayed at the front
 * burning queue-timeout budgets. The outage re-walk had the same hole:
 * it re-walked the identical stale chain for up to 30 minutes.
 *
 * The caller refreshes when the snapshot is older than the TTL —
 * before a turn, before /model(s), at an autopilot cycle, and between
 * outage re-walks — and merges the result through here. The merge
 * rules are the safety part:
 *
 * - An empty or bogus refresh keeps the current catalogue. A flaky
 *   fetch must never shrink the chain to nothing.
 * - A seat still in the fresh list re-seats on the fresh entry, so
 *   its eta/workers are current.
 * - A manual /model (or --model) pin that dropped out of the fresh
 *   list is kept as the seat, ahead of the fresh chain. Refreshing
 *   must never silently move the user's pick; if that worker is
 *   really gone the failover walk moves on and says so. One
 *   exception (audit 473): a preferred Horde pin absent from the
 *   live catalogue demotes below present exact-pass rungs and the
 *   best present rung seats instead (pin kept in the list, never
 *   deleted; it restores to pin order when present again). A
 *   pinned job to an absent worker sat unanswered 160s.
 * - A non-manual seat that dropped out re-seats through the caller's
 *   default picker; if the picker finds nothing the old seat is kept
 *   ahead of the fresh chain, so the seat is never empty.
 */

import { demoteAbsentHordePins, HORDE_PREFERRED_ORDER, HORDE_DEMOTED_ORDER, hordeIdleScore, numEta, HORDE_IDLE_ETA_SECONDS } from './models.mjs';

export const CATALOGUE_TTL_MS = 5 * 60_000;
const MIN_CATALOGUE_TTL_MS = 30_000;

/** TTL from the environment, clamped so a typo cannot fetch per turn. */
export function catalogueTtlMs(env = process.env) {
  const raw = Number(env?.TERMUX_CODE_CATALOGUE_TTL_MS);
  if (!Number.isFinite(raw) || raw <= 0) return CATALOGUE_TTL_MS;
  return Math.max(MIN_CATALOGUE_TTL_MS, Math.floor(raw));
}

/** True when the snapshot is old enough to refresh. No snapshot = stale. */
export function isCatalogueStale(loadedAt, now = Date.now(), ttlMs = CATALOGUE_TTL_MS) {
  if (!Number.isFinite(loadedAt) || loadedAt <= 0) return true;
  if (!Number.isFinite(now)) return true;
  return now - loadedAt >= ttlMs;
}

const modelKey = (m) => `${m?.provider ?? ''}/${m?.id ?? ''}/${m?.source ?? ''}`;

/**
 * Merge a freshly loaded catalogue into the session.
 * Returns { models, seat, refreshed, seatKept } — when refreshed is
 * false the caller keeps its current models/seat untouched.
 */
export function mergeCatalogueRefresh({ current, fresh, seat, manual = false, pickDefault = null } = {}) {
  const currentList = Array.isArray(current) ? current : [];
  if (!Array.isArray(fresh) || !fresh.length) {
    return { models: currentList, seat: seat ?? null, refreshed: false, seatKept: false };
  }
  const seen = new Set();
  const deduped = [];
  for (const m of fresh) {
    if (!m || typeof m.id !== 'string' || typeof m.provider !== 'string') continue;
    const key = modelKey(m);
    if (seen.has(key)) continue;
    seen.add(key);
    deduped.push(m);
  }
  if (!deduped.length) {
    return { models: currentList, seat: seat ?? null, refreshed: false, seatKept: false };
  }
  if (!seat) {
    const picked = pickDefault?.(deduped) || deduped[0];
    return { models: deduped, seat: picked, refreshed: true, seatKept: false };
  }
  const freshSeat = deduped.find((m) => modelKey(m) === modelKey(seat));
  if (freshSeat) {
    // Audit 474: a returning preferred pin re-enters by idle
    // score, not straight into the seat. If it came back busy
    // (eta>30) or eta-unknown while a known-idle exact-pass rung
    // scores better, that rung seats and the pin keeps its list
    // place. A returning pin that is itself idle and best-scoring
    // seats as before (pin order restores).
    if (freshSeat.provider === 'horde'
      && HORDE_PREFERRED_ORDER.includes(String(freshSeat.id).trim())) {
      const seatEta = numEta(freshSeat.eta);
      const returning = seat.catalogueAbsent === true
        || currentList.some((m) => modelKey(m) === modelKey(seat) && m.catalogueAbsent === true);
      if (returning || seatEta === null || seatEta > HORDE_IDLE_ETA_SECONDS) {
        const seatScore = hordeIdleScore(freshSeat.id, freshSeat.eta, freshSeat.workers, freshSeat.performance);
        const bestIdle = deduped
          .filter((m) => m.provider === 'horde' && m !== freshSeat
            && HORDE_PREFERRED_ORDER.includes(String(m.id).trim())
            && !HORDE_DEMOTED_ORDER.has(String(m.id).trim())
            && numEta(m.eta) !== null && numEta(m.eta) <= HORDE_IDLE_ETA_SECONDS)
          .sort((a, b) => hordeIdleScore(a.id, a.eta, a.workers, a.performance)
            - hordeIdleScore(b.id, b.eta, b.workers, b.performance))[0];
        if (bestIdle && hordeIdleScore(bestIdle.id, bestIdle.eta, bestIdle.workers, bestIdle.performance) < seatScore) {
          return { models: deduped, seat: bestIdle, refreshed: true, seatKept: false, seatDemotedBusy: true };
        }
      }
    }
    return { models: deduped, seat: freshSeat, refreshed: true, seatKept: false };
  }
  if (!manual) {
    const picked = pickDefault?.(deduped) || null;
    if (picked) return { models: deduped, seat: picked, refreshed: true, seatKept: false };
  }
  // Availability-filtered providers: fresh list excluded the seat
  // because the route is dead/unavailable (venice old build, kilo
  // dropped, hf keyless). Keeping it resurrects a dead attempt
  // every TTL. Horde offline-worker grace stays.
  if (['venice-guest', 'kilo', 'hf'].includes(seat.provider)) {
    const picked = pickDefault?.(deduped) || deduped[0];
    return { models: deduped, seat: picked, refreshed: true, seatKept: false };
  }
  // Audit 473 catalogue-absence demotion: a preferred Horde pin
  // absent from the fresh live list seats below present exact-pass
  // rungs; the best present rung (picker, else first demoted-order
  // entry) becomes the seat. Pin stays in the list annotated
  // catalogueAbsent and restores when a later check shows it.
  if (seat.provider === 'horde' && HORDE_PREFERRED_ORDER.includes(String(seat.id).trim())) {
    const liveIds = deduped.filter((m) => m.provider === 'horde').map((m) => m.id);
    const models = demoteAbsentHordePins([seat, ...deduped], liveIds);
    if (models[0] !== seat) {
      const picked = pickDefault?.(models) || models[0];
      return { models, seat: picked, refreshed: true, seatKept: false, seatDemotedAbsent: true };
    }
  }
  // Manual pin (or no default to fall to): keep the seat ahead of the
  // fresh chain rather than moving it silently or seating nothing.
  return { models: [seat, ...deduped], seat, refreshed: true, seatKept: true };
}
