/**
 * Persisted route health: the learning survives an Android kill.
 * RouteHealth scores already decay to neutral with a 30-minute
 * half-life, so a stale file is safe to load; a corrupt file is a
 * cold start, never a crash. Atomic write via tmp+rename.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { RouteHealth } from './first-attempt.mjs';

export function routeHealthPath(home = os.homedir()) {
  return path.join(home, '.termux-code', 'route-health.json');
}

export function loadRouteHealth(file = routeHealthPath()) {
  try {
    const state = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!state || typeof state !== 'object' || typeof state.routes !== 'object') return new RouteHealth();
    return RouteHealth.fromJSON(state);
  } catch { return new RouteHealth(); }
}

export function saveRouteHealth(health, file = routeHealthPath()) {
  try {
    // Never clobber another process's exact-tool verdicts with a
    // stale whole-file save (audit 466): merge disk events first.
    mergeExactToolFromDisk(health, file);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.tmp-${process.pid}`;
    fs.writeFileSync(tmp, JSON.stringify(health.toJSON()));
    fs.renameSync(tmp, file);
    return true;
  } catch { return false; }
}

/** Save when changed, on an unref'd timer plus process exit. */
export function persistRouteHealth(health, file = routeHealthPath(), intervalMs = 30_000) {
  let last = JSON.stringify(health.toJSON());
  const flush = () => {
    mergeExactToolFromDisk(health, file);
    const now = JSON.stringify(health.toJSON());
    if (now !== last) { if (saveRouteHealth(health, file)) last = now; }
  };
  const timer = setInterval(flush, intervalMs);
  timer.unref?.();
  process.once('exit', flush);
  return flush;
}

/* ---------------- provider parks (audit 456) ----------------
 * A 429 park used to live only in one process's FailureTracker:
 * restart, or a second parallel process, cleared it and re-burned
 * the front rung discovering the same 429. Parks now persist beside
 * route-health (provider-parks.json, same dir): provider name ->
 * expiry epoch ms ONLY. No keys, tokens, prompts, or error text —
 * nothing secret can land in this file. Persisting a park is
 * anti-burn, never cap evasion: it only makes every process honour
 * the wait the provider already imposed. Expired entries are
 * pruned on load and on every write, so an elapsed park resumes
 * the route with no manual clear. Corrupt file = no parks (cold
 * start), never a crash; the next write replaces it.
 */
export const MAX_PERSISTED_PARK_MS = 30 * 60 * 1000;
const PARK_KEY_RE = /^[a-z0-9][a-z0-9:_-]{0,63}$/i;

export function providerParksPath(home = os.homedir()) {
  return path.join(home, '.termux-code', 'provider-parks.json');
}

function cleanParks(raw, now) {
  const out = {};
  if (!raw || typeof raw !== 'object') return out;
  const src = raw.parks && typeof raw.parks === 'object' ? raw.parks : raw;
  for (const [provider, until] of Object.entries(src)) {
    const t = Number(until);
    if (!PARK_KEY_RE.test(provider) || !Number.isFinite(t) || t <= now) continue;
    // Cap far-future expiries (clock skew / hand-edited file): a
    // real park here is at most ~15 min; 30 bounds stale damage.
    out[provider] = Math.min(t, now + MAX_PERSISTED_PARK_MS);
  }
  return out;
}

/** Live parks as a Map provider -> expiry ms. Corrupt/missing = empty. */
export function loadProviderParks(file = providerParksPath(), now = Date.now()) {
  try {
    return new Map(Object.entries(cleanParks(JSON.parse(fs.readFileSync(file, 'utf8')), now)));
  } catch { return new Map(); }
}

function sleepSync(ms) {
  try { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); } catch { /* spin fallback */ }
}

/**
 * Merge one park into the store: lock (wx lockfile, stale-steal),
 * re-read inside the lock, latest expiry per provider wins, prune
 * expired, tmp+rename. Two processes parking different providers
 * (or the same one longer) never clobber each other.
 */
export function updateProviderPark(file, provider, until, now = Date.now()) {
  if (!file || !PARK_KEY_RE.test(String(provider ?? '')) || !(Number(until) > now)) return false;
  const capped = Math.min(Number(until), now + MAX_PERSISTED_PARK_MS);
  let lockFd = null;
  const lock = `${file}.lock`;
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    for (let i = 0; i < 50 && lockFd === null; i += 1) {
      try { lockFd = fs.openSync(lock, 'wx'); } catch {
        try {
          if (Date.now() - fs.statSync(lock).mtimeMs > 5_000) { fs.unlinkSync(lock); continue; }
        } catch { /* lock vanished; retry */ }
        sleepSync(10);
      }
    }
    // Fail closed: never write the store without holding the lock.
    if (lockFd === null) return false;
    const parks = cleanParks((() => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return {}; } })(), now);
    parks[provider] = Math.max(parks[provider] || 0, capped);
    const tmp = `${file}.tmp-${process.pid}-${Math.random().toString(36).slice(2, 8)}`;
    fs.writeFileSync(tmp, JSON.stringify({ parks }));
    fs.renameSync(tmp, file);
    return true;
  } catch { return false; } finally {
    if (lockFd !== null) { try { fs.closeSync(lockFd); } catch {} try { fs.unlinkSync(lock); } catch {} }
  }
}

/**
 * Wire a FailureTracker to the park store: load live parks now,
 * write through on every quota/park/cooldown-trip, and expose
 * refreshProviderParks() so race selection in a long-lived or
 * parallel process sees parks another process just earned —
 * without any network probe. Returns the tracker.
 */
export function attachProviderParks(tracker, file = providerParksPath(), { now = null } = {}) {
  if (!tracker || tracker.providerParkFile === file) return tracker;
  const clock = now || tracker.now || Date.now;
  tracker.providerParkFile = file;
  const refresh = () => {
    const t = clock();
    for (const [provider, until] of loadProviderParks(file, t)) {
      if (until > (tracker.quotaUntil.get(provider) || 0)) tracker.quotaUntil.set(provider, until);
    }
    // Expired parks clear themselves: quotaRemainingMs prunes on read.
    for (const provider of [...tracker.quotaUntil.keys()]) tracker.quotaRemainingMs(provider);
    return tracker;
  };
  tracker.refreshProviderParks = refresh;
  refresh();
  const persist = (provider) => {
    const until = tracker.quotaUntil.get(provider) || 0;
    if (until > clock()) updateProviderPark(file, provider, until, clock());
  };
  const origQuota = tracker.recordQuota.bind(tracker);
  tracker.recordQuota = (provider, err) => { origQuota(provider, err); persist(provider); };
  const origPark = tracker.parkProvider.bind(tracker);
  tracker.parkProvider = (provider, ms) => { origPark(provider, ms); persist(provider); };
  const origFailure = tracker.recordFailure.bind(tracker);
  tracker.recordFailure = (provider, modelId = null) => {
    const s = origFailure(provider, modelId);
    if (s?.cooledUntil > clock()) updateProviderPark(file, provider, s.cooledUntil, clock());
    return s;
  };
  return tracker;
}

/* ---------------- route/model parks (round 4) ----------------
 * A timed-out or denied model route is parked per provider/id so a
 * resumed slice or parallel process does not re-pick it immediately.
 * Keys are route names only (no prompts/errors), capped like provider
 * parks, and cleared on a real success.
 */
export function modelParksPath(home = os.homedir()) {
  return path.join(home, '.termux-code', 'model-parks.json');
}

const MODEL_PARK_KEY_RE = /^[a-z0-9][a-z0-9._/:@-]{1,240}$/i;

function cleanModelParks(raw, now) {
  const out = {};
  if (!raw || typeof raw !== 'object') return out;
  const src = raw.parks && typeof raw.parks === 'object' ? raw.parks : raw;
  for (const [key, until] of Object.entries(src)) {
    const t = Number(until);
    if (!MODEL_PARK_KEY_RE.test(key) || !key.includes('/') || !Number.isFinite(t) || t <= now) continue;
    out[key] = Math.min(t, now + MAX_PERSISTED_PARK_MS);
  }
  return out;
}

export function loadModelParks(file = modelParksPath(), now = Date.now()) {
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    return new Map(Object.entries(cleanModelParks(raw, now)));
  } catch { return new Map(); }
}

function updateModelPark(file, key, until, now = Date.now(), { remove = false } = {}) {
  if (!file || !MODEL_PARK_KEY_RE.test(String(key ?? '')) || !key.includes('/')) return false;
  const capped = Math.min(Number(until), now + MAX_PERSISTED_PARK_MS);
  if (!remove && !(capped > now)) return false;
  return withStoreLock(file, () => {
    const raw = (() => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return {}; } })();
    const parks = cleanModelParks(raw, now);
    if (remove) delete parks[key];
    else parks[key] = Math.max(parks[key] || 0, capped);
    const tmp = `${file}.tmp-${process.pid}-${Math.random().toString(36).slice(2, 8)}`;
    fs.writeFileSync(tmp, JSON.stringify({ parks }));
    fs.renameSync(tmp, file);
    return true;
  });
}

/** Load/write-through persisted per-route parks on a FailureTracker. */
export function attachModelParks(tracker, file = modelParksPath(), { now = null } = {}) {
  if (!tracker || tracker.modelParkFile === file) return tracker;
  const clock = now || tracker.now || Date.now;
  tracker.modelParkFile = file;
  const refresh = () => {
    if (!tracker.modelParks) tracker.modelParks = new Map();
    const t = clock();
    for (const [key, until] of loadModelParks(file, t)) {
      if (until > (tracker.modelParks.get(key) || 0)) tracker.modelParks.set(key, until);
    }
    for (const key of [...tracker.modelParks.keys()]) {
      if ((tracker.modelParks.get(key) || 0) <= t) tracker.modelParks.delete(key);
    }
    return tracker;
  };
  tracker.refreshModelParks = refresh;
  refresh();
  const persist = (provider, modelId, until, remove = false) => {
    const key = `${provider}/${modelId}`;
    updateModelPark(file, key, until, clock(), { remove });
  };
  const origPark = tracker.parkModel.bind(tracker);
  tracker.parkModel = (provider, modelId, ms = 3 * 60 * 1000) => {
    origPark(provider, modelId, ms);
    const until = tracker.modelParks?.get(`${provider}/${modelId}`) || 0;
    if (until > clock()) persist(provider, modelId, until);
  };
  const origClear = tracker.clearModelPark?.bind(tracker);
  tracker.clearModelPark = (provider, modelId) => {
    if (origClear) origClear(provider, modelId);
    else tracker.modelParks?.delete(`${provider}/${modelId}`);
    persist(provider, modelId, 0, true);
  };
  const origSuccess = tracker.recordSuccess.bind(tracker);
  tracker.recordSuccess = (provider, modelId = null, path = 'direct', tier = null) => {
    origSuccess(provider, modelId, path, tier);
    if (provider && modelId) persist(provider, modelId, 0, true);
  };
  return tracker;
}

/* ---------------- route timeout parks across slices/processes ----------------
 * A route that timed out (Horde queue timeout, 12s slow call) used to be
 * parked only in one process's sliceParks Map; a harness resume or a new
 * auto-continue slice cleared it and re-probed the same dead route for the
 * full timeout again (measured c2 wait waste). Timeout parks now persist by
 * route name with a short bounded TTL (90s); provider 429 parks stay in the
 * existing provider-parks store, and a route success clears its entry.
 */
const SLICE_ROUTE_PARK_MS = 90_000;
export function sliceParksPath(home = os.homedir()) {
  return path.join(home, '.termux-code', 'slice-parks.json');
}

function cleanSliceParks(raw, now) {
  const out = {};
  if (!raw || typeof raw !== 'object') return out;
  const src = raw.parks && typeof raw.parks === 'object' ? raw.parks : raw;
  for (const [key, until] of Object.entries(src)) {
    const t = Number(until);
    if (!MODEL_PARK_KEY_RE.test(key) || !key.includes('/') || !Number.isFinite(t) || t <= now) continue;
    out[key] = Math.min(t, now + SLICE_ROUTE_PARK_MS);
  }
  return out;
}

export function loadSliceParks(file = sliceParksPath(), now = Date.now()) {
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    return new Map(Object.entries(cleanSliceParks(raw, now)));
  } catch { return new Map(); }
}

function updateSlicePark(file, key, until, now = Date.now(), { remove = false } = {}) {
  if (!file || !MODEL_PARK_KEY_RE.test(String(key ?? '')) || !key.includes('/')) return false;
  const capped = Math.min(Number(until), now + SLICE_ROUTE_PARK_MS);
  if (!remove && !(capped > now)) return false;
  return withStoreLock(file, () => {
    const raw = (() => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return {}; } })();
    const parks = cleanSliceParks(raw, now);
    if (remove) delete parks[key];
    else parks[key] = Math.max(parks[key] || 0, capped);
    const tmp = `${file}.tmp-${process.pid}-${Math.random().toString(36).slice(2, 8)}`;
    fs.writeFileSync(tmp, JSON.stringify({ parks }));
    fs.renameSync(tmp, file);
    return true;
  });
}

/** Load/write-through persisted route timeout parks on a FailureTracker. */
export function attachSliceParks(tracker, file = sliceParksPath(), { now = null, ttlMs = SLICE_ROUTE_PARK_MS } = {}) {
  if (!tracker || tracker.sliceParkFile === file) return tracker;
  const clock = now || tracker.now || Date.now;
  tracker.sliceParkFile = file;
  const refresh = () => {
    if (!tracker.sliceParks) tracker.sliceParks = new Map();
    const t = clock();
    for (const [key, until] of loadSliceParks(file, t)) {
      const [provider, ...rest] = key.split('/');
      const modelId = rest.join('/');
      const prev = tracker.sliceParks.get(key);
      if (!prev || until > (prev.until || 0)) {
        tracker.sliceParks.set(key, { scope: 'route', provider, modelId, reason: 'parked from earlier slice (timeout)', at: t, until });
      }
    }
    for (const [key, rec] of [...tracker.sliceParks.entries()]) {
      if (Number(rec.until ?? 0) <= t) tracker.sliceParks.delete(key);
    }
    return tracker;
  };
  tracker.refreshSliceParks = refresh;
  refresh();
  const origRoute = tracker.parkRouteForSlice.bind(tracker);
  tracker.parkRouteForSlice = (provider, modelId, reason = 'timed out') => {
    origRoute(provider, modelId, reason);
    updateSlicePark(file, `${provider}/${modelId}`, clock() + ttlMs, clock());
  };
  const origSuccess = tracker.recordSuccess.bind(tracker);
  tracker.recordSuccess = (provider, modelId = null, path = 'direct', tier = null) => {
    origSuccess(provider, modelId, path, tier);
    if (provider && modelId) updateSlicePark(file, `${provider}/${modelId}`, 0, clock(), { remove: true });
  };
  tracker.clearPersistedSliceParks = () => {
    try { fs.unlinkSync(file); } catch { /* absent */ }
  };
  return tracker;
}

/* ---------------- exact-tool demotions (audit 466) ----------------
 * A production exact-tool failure (invalid tool calls) used to be
 * forgotten on restart: worker-failure memory is in-process and
 * static demotions only cover probed rungs, so a dynamic rung that
 * failed exact in a real turn re-seated high next process. The
 * verdict now rides route health (entry.exactTool, expiry in
 * lib/first-attempt.mjs) and is written through atomically under
 * the same lockfile pattern as provider parks: re-read inside the
 * lock, merge latest-event-wins per route, tmp+rename. Only route
 * names + timestamps land in the file, never prompts or errors.
 * A later exact pass overwrites the fail (restore); an expired
 * fail prunes on write. refreshExactTool() before selection makes
 * a parallel process's verdict visible with no network probe.
 */
function validExactEvent(ev) {
  return ev && (ev.status === 'fail' || ev.status === 'pass') && Number.isFinite(ev.at);
}

/** Merge exact-tool events from a routes object into health,
 *  latest event per route wins. Returns routes changed. */
export function mergeExactToolEvents(health, routes) {
  if (!health?.routes || !routes || typeof routes !== 'object') return 0;
  let changed = 0;
  for (const [key, entry] of Object.entries(routes)) {
    const ev = entry?.exactTool;
    if (!validExactEvent(ev)) continue;
    const route = key.slice(key.indexOf(':') + 1);
    if (!route || route.length > 200) continue;
    const cur = typeof health.exactToolEvent === 'function' ? health.exactToolEvent(route) : null;
    if (cur && cur.at >= ev.at) continue;
    const targetKey = health.routes[key] ? key : `general:${route}`;
    const target = health.routes[targetKey] ??= { attempts: 0, firstOk: 0, ok: 0, failures: {}, latencyEmaMs: null, etaEmaSeconds: null, queuedEma: null, score: 0.5, updatedAt: null };
    target.exactTool = { status: ev.status, at: ev.at, until: Number.isFinite(ev.until) ? ev.until : null };
    changed += 1;
  }
  return changed;
}

function readRoutes(file) {
  try {
    const state = JSON.parse(fs.readFileSync(file, 'utf8'));
    return state && typeof state.routes === 'object' ? state.routes : {};
  } catch { return {}; }
}

export function mergeExactToolFromDisk(health, file = routeHealthPath()) {
  try { return mergeExactToolEvents(health, readRoutes(file)); } catch { return 0; }
}

function withStoreLock(file, fn) {
  let lockFd = null;
  const lock = `${file}.lock`;
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    for (let i = 0; i < 50 && lockFd === null; i += 1) {
      try { lockFd = fs.openSync(lock, 'wx'); } catch {
        try {
          if (Date.now() - fs.statSync(lock).mtimeMs > 5_000) { fs.unlinkSync(lock); continue; }
        } catch { /* lock vanished; retry */ }
        sleepSync(10);
      }
    }
    // Fail closed: never run the store merge/write without the lock.
    if (lockFd === null) return false;
    return fn();
  } catch { return false; } finally {
    if (lockFd !== null) { try { fs.closeSync(lockFd); } catch {} try { fs.unlinkSync(lock); } catch {} }
  }
}

/**
 * Wire a RouteHealth to the store for exact-tool verdicts: load
 * live verdicts now, write through on every exact fail/pass, and
 * expose refreshExactTool() for selection-time visibility.
 */
export function attachExactToolStore(health, file = routeHealthPath()) {
  if (!health || health.exactToolFile === file) return health;
  health.exactToolFile = file;
  health.refreshExactTool = () => { mergeExactToolFromDisk(health, file); return health; };
  health.refreshExactTool();
  const origRecord = health.record.bind(health);
  health.record = (route, opts = {}) => {
    const entry = origRecord(route, opts);
    if (opts.exactTool === 'fail' || opts.exactTool === 'pass') {
      const ev = entry?.exactTool;
      if (validExactEvent(ev)) {
        withStoreLock(file, () => {
          const routes = readRoutes(file);
          const now = Date.now();
          // Prune expired fails so the file cannot bury a route
          // past its window; pass events stay as restore proof.
          for (const e of Object.values(routes)) {
            if (e?.exactTool?.status === 'fail' && !(Number(e.exactTool.until) > now)) delete e.exactTool;
          }
          const key = `${opts.taskKind || 'general'}:${route}`;
          const diskEntry = routes[key] ??= { attempts: 0, firstOk: 0, ok: 0, failures: {}, latencyEmaMs: null, etaEmaSeconds: null, queuedEma: null, score: 0.5, updatedAt: null };
          if (!validExactEvent(diskEntry.exactTool) || diskEntry.exactTool.at <= ev.at) {
            diskEntry.exactTool = { status: ev.status, at: ev.at, until: ev.until ?? null };
          }
          // Other processes' verdicts merge back into memory too.
          mergeExactToolEvents(health, routes);
          const tmp = `${file}.tmp-${process.pid}-${Math.random().toString(36).slice(2, 8)}`;
          fs.writeFileSync(tmp, JSON.stringify({ routes }));
          fs.renameSync(tmp, file);
          return true;
        });
      }
    }
    return entry;
  };
  return health;
}
