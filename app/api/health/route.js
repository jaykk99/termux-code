import { directModels } from '../../../lib/models.mjs';
import { logRequest } from '../../../lib/http.mjs';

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
    version: '0.2.0',
    uptimeSeconds: Math.round((Date.now() - STARTED_AT) / 1000),
    modelCount,
    modelCountSource: 'configured_catalogue',
    inferenceStatus: 'not_checked',
    node: process.version,
  };
  logRequest(req, 200, Date.now() - started);
  return Response.json(payload);
}
