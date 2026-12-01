import { gatewayAccess } from '../../../../lib/auth.mjs';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** Auth-only check. Never fetch a model catalogue or run inference. */
export async function GET(req) {
  const headers = { 'Cache-Control': 'no-store' };
  try {
    const access = await gatewayAccess(req);
    return access
      ? Response.json({ ok: true, authenticated: true, inferenceStatus: 'not_checked' }, { headers })
      : Response.json({ ok: false, authenticated: false, error: { code: 'NO_KEY' } }, { status: 401, headers });
  } catch {
    return Response.json({ ok: false, authenticated: null, error: { code: 'AUTH_UNAVAILABLE' } }, { status: 503, headers });
  }
}
