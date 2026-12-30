import { listModels, withCapabilities } from '../../../lib/models.mjs';
import { defaultModelRows, allModelRows } from '../../../lib/only-two-models.mjs';
import { logRequest, upstreamError, bad } from '../../../lib/http.mjs';
import { gatewayAccess } from '../../../lib/auth.mjs';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(req) {
  const started = Date.now();
  if (!(await gatewayAccess(req))) {
    logRequest(req, 401, Date.now() - started);
    return bad('NO_KEY', 'Sign in or a gateway token is required.', 401);
  }
  try {
    const full = await listModels();
    const url = new URL(req.url || '/api/models', 'https://gateway.local');
    const allParam = url.searchParams.get('all');
    const wantsAll = url.searchParams.has('all') && !['0', 'false', 'no'].includes(String(allParam ?? '').toLowerCase());
    if (wantsAll) {
      const models = withCapabilities(allModelRows(full, { env: process.env }));
      const direct = models.filter((m) => m.source === 'direct').length;
      logRequest(req, 200, Date.now() - started, `models=${models.length} direct=${direct} all=true`);
      return Response.json({ ok: true, all: true, models, count: models.length });
    }
    // Default: the two uncensored model rows with honest today counts, then
    // the auto row (uncensored routes only). Every other route stays in
    // `failover` for the CLI's internal failover chain; normal filtered
    // routes (GrexLabs, freeseek, OVH) are never displayed as these models.
    // `?all=1` returns the complete list plus auto.
    const shown = defaultModelRows(full, { env: process.env });
    const models = withCapabilities(shown);
    const shownKeys = new Set(shown.map((m) => `${m.provider}/${m.id}`));
    const failover = withCapabilities(full.filter((m) => !shownKeys.has(`${m.provider}/${m.id}`)));
    const direct = models.filter((m) => m.source === 'direct').length;
    logRequest(req, 200, Date.now() - started, `models=${models.length} direct=${direct} failover=${failover.length}`);
    return Response.json({ ok: true, all: false, models, count: models.length, total: full.length, failover });
  } catch (err) {
    const res = upstreamError(err);
    logRequest(req, res.status, Date.now() - started);
    return Response.json({ ok: false, models: [], error: { code: 'UPSTREAM', message: 'Model catalogue unavailable.' } }, { status: res.status });
  }
}
