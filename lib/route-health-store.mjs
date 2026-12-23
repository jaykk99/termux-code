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
    const now = JSON.stringify(health.toJSON());
    if (now !== last) { if (saveRouteHealth(health, file)) last = now; }
  };
  const timer = setInterval(flush, intervalMs);
  timer.unref?.();
  process.once('exit', flush);
  return flush;
}
