import { createRequire } from 'node:module';
import { directModels } from '../../../lib/models.mjs';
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

/** Process liveness only. Never wait for upstream catalogues or inference. */
export async function GET(req) {
  const started = Date.now();
  let modelCount = null;
  try {
    modelCount = directModels().length;
  } catch {
    /* Liveness is independent of catalogue configuration. */
  }
  const payload = {
    ok: true,
    service: 'termux-code-gateway',
    version: APP_VERSION,
    uptimeSeconds: Math.round((Date.now() - STARTED_AT) / 1000),
    modelCount,
    modelCountSource: 'configured_catalogue',
    inferenceStatus: 'not_checked',
    node: process.version,
  };
  logRequest(req, 200, Date.now() - started);
  return Response.json(payload);
}
