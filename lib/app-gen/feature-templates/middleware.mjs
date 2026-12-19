// HTTP auth middleware: public health/auth endpoints, bearer tokens everywhere else under /api.
import { verifyToken, requirePermission } from './auth.mjs';
import { AuthError } from './errors.mjs';

export const PUBLIC_PATHS = ['/health', '/api/health', '/api/auth/login', '/api/auth/bootstrap'];

export function isPublicPath(pathname) {
  const path = String(pathname || '').replace(/\/+$/, '') || '/';
  return PUBLIC_PATHS.includes(path);
}

export function bearerFromHeaders(headers = {}) {
  const raw = headers.authorization || headers.Authorization || headers['x-auth-token'] || '';
  const match = /^Bearer\s+(.+)$/i.exec(String(raw).trim());
  return match ? match[1].trim() : '';
}

export function authMiddleware(request, ctx) {
  if (!String(request.pathname || '').startsWith('/api/')) return null;
  if (request.method === 'OPTIONS' || isPublicPath(request.pathname)) return null;
  const token = bearerFromHeaders(request.headers || {});
  if (!token) throw new AuthError('authorization bearer token required');
  const verified = verifyToken(ctx.store, token);
  request.user = { ...verified.user, permissions: verified.permissions };
  request.session = verified.session;
  request.token = token;
  const needed = requiredPermissionFor(request.method, request.pathname);
  if (needed) requirePermission(request.user, needed);
  return null;
}

export function guardPermission(request, permission) {
  if (!request?.user) throw new AuthError('authentication required');
  return requirePermission(request.user, permission);
}

export function requestMeta(request) {
  return {
    method: request?.method || 'GET',
    pathname: request?.pathname || '/',
    userId: request?.user?.id || null,
    role: request?.user?.role || 'anonymous',
  };
}

export const ROUTE_PERMISSIONS = [
  { pattern: /^\/api\/users/, permission: 'users:manage' },
  { pattern: /^\/api\/stock/, permission: 'stock:read' },
  { pattern: /^\/api\/invoices/, permission: 'invoice:read' },
  { pattern: /^\/api\/payments/, permission: 'payment:read' },
  { pattern: /^\/api\/refunds/, permission: 'payment:read' },
  { pattern: /^\/api\/reports/, permission: 'reports:view' },
  { pattern: /^\/api\/csv\/export/, permission: 'csv:export' },
  { pattern: /^\/api\/csv\/import/, permission: 'csv:import' },
  { pattern: /^\/api\/audit/, permission: 'audit:view' },
];

export function requiredPermissionFor(method, pathname) {
  const writeMethod = ['POST', 'PUT', 'PATCH', 'DELETE'].includes(String(method).toUpperCase());
  if (pathname.startsWith('/api/stock')) return writeMethod ? 'stock:write' : 'stock:read';
  if (pathname.startsWith('/api/invoices')) return writeMethod ? 'invoice:write' : 'invoice:read';
  if (pathname.startsWith('/api/payments')) return writeMethod ? 'payment:write' : 'payment:read';
  if (pathname.startsWith('/api/refunds')) return writeMethod ? 'refund:write' : 'payment:read';
  if (pathname.startsWith('/api/csv/import')) return 'csv:import';
  if (pathname.startsWith('/api/csv/export')) return 'csv:export';
  if (pathname.startsWith('/api/users')) return 'users:manage';
  if (pathname.startsWith('/api/audit') || pathname.startsWith('/api/integrity')) return 'audit:view';
  if (pathname.startsWith('/api/reports')) return 'reports:view';
  return null;
}

export function enforceRoutePermission(request) {
  const needed = requiredPermissionFor(request?.method, String(request?.pathname || ''));
  if (!needed) return null;
  guardPermission(request, needed);
  return needed;
}

export function describeRequest(request) {
  const meta = requestMeta(request);
  return `${meta.method} ${meta.pathname} user=${meta.userId || 'anonymous'} role=${meta.role}`;
}
