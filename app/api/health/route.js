import { createRequire } from 'node:module';
import { listModels } from '../../../lib/models.mjs';
import { logRequest } from '../../../lib/http.mjs';

// Single source of truth for the version: package.json. The route used to
// hardcode '0.2.0' while package.json said 0.1.0. In the Pages Functions
// bundle package.json may not be present at this path, so a failed read must
// not take the route down: fall back to the last known version instead.
let APP_VERSION = '0.2.0';
try {
  APP_VERSION = createRequire(import.meta.url)('../../../package.json').version ?? APP_VERSION;
} catch {
  /* bundled without package.json; keep the fallback version */
}

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const STARTED_AT = Date.now();

/** Liveness + readiness in one cheap call. No keys, no upstream fan-out. */
export async function GET(req) {
  const started = Date.now();
  let modelCount = null;
  try {
    modelCount = (await listModels()).length;
  } catch {
    /* health still reports; the count is best-effort */
  }
  const payload = {
    ok: true,
    service: 'termux-code-gateway',
    version: APP_VERSION,
    uptimeSeconds: Math.round((Date.now() - STARTED_AT) / 1000),
    modelCount,
    node: process.version,
  };
  logRequest(req, 200, Date.now() - started);
  return Response.json(payload);
}
