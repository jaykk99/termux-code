// Personal Finance Tracker - HTTP router. Generated from spec by termux-code templates;
// edit the spec or the domain module, not this file by hand.

import { createServer } from 'node:http';
import { accountsCrud, transactionsCrud, budgetsCrud } from './store.mjs';
import { searchAccounts, searchTransactions, searchBudgets } from './search.mjs';
import { transitionAccount, summarizeAccounts,
  overdueAccounts, upcomingAccounts, lowStockParts } from './domain.mjs';

export class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.name = 'HttpError';
    this.status = status;
  }
}
export function compilePattern(path) {
  const segments = path.split('/').filter(Boolean);
  const params = [];
  const parts = segments.map((segment) => {
    if (segment.startsWith(':')) {
      params.push(segment.slice(1));
      return '([^/]+)';
    }
    return segment.replace(/[.*+?^$()|[\]\\]/g, '\\$&');
  });
  return { regex: new RegExp('^/' + parts.join('/') + '/?$'), params, segments };
}
export function matchRoute(routes, method, pathname) {
  const pathMatches = [];
  for (const route of routes) {
    const match = route.compiled.regex.exec(pathname);
    if (!match) continue;
    const params = {};
    route.compiled.params.forEach((name, i) => { params[name] = decodeURIComponent(match[i + 1]); });
    if (route.method === method) return { route, params };
    pathMatches.push(route.method);
  }
  if (pathMatches.length) {
    throw new HttpError(405, 'method ' + method + ' not allowed for ' + pathname +
      '; allowed: ' + [...new Set(pathMatches)].join(', '));
  }
  return null;
}
export function parseQuery(searchParams) {
  const query = {};
  for (const [key, value] of searchParams.entries()) query[key] = value;
  return query;
}
export async function readJsonBody(req, { maxBytes = 262144 } = {}) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > maxBytes) throw new HttpError(413, 'request body over ' + maxBytes + ' bytes');
    chunks.push(chunk);
  }
  const text = Buffer.concat(chunks).toString('utf8').trim();
  if (!text) return {};
  try { return JSON.parse(text); } catch {
    throw new HttpError(400, 'request body is not valid JSON');
  }
}
export function errorBody(error) {
  const status = error.status || 500;
  const body = { error: status >= 500 ? 'internal error' : error.message };
  if (Array.isArray(error.errors)) body.errors = error.errors;
  if (Array.isArray(error.details) && error.details.length) body.details = error.details;
  if (status >= 500 && process.env.NODE_ENV !== 'production') body.detail = error.message;
  return { status, body };
}
export function route0Health(ctx) {
  return { status: 200, body: { ok: true, app: "finance-tracker",
    counts: ctx.store.counts(), uptimeSeconds: Math.round(process.uptime()) } };
}

export function route1List(ctx, params, query) {
  const { limit, offset, sortBy, direction, q, ...filters } = query;
  const result = searchAccounts(ctx.store, q || '',
    { filters, limit: Number(limit) || 50, offset: Number(offset) || 0, sortBy, direction });
  return { status: 200, body: result };
}

export function route2Create(ctx, params, query, body) {
  const record = accountsCrud.create(ctx.store, body || {});
  ctx.persist();
  return { status: 201, body: record, headers: { location: '/accounts/' + record.id } };
}

export function route3Search(ctx, params, query) {
  const { q, limit, offset, ...filters } = query;
  if (!q) throw new HttpError(400, 'search needs ?q=...');
  const result = searchAccounts(ctx.store, q,
    { filters, limit: Number(limit) || 50, offset: Number(offset) || 0 });
  return { status: 200, body: result };
}

export function route4Get(ctx, params) {
  return { status: 200, body: accountsCrud.get(ctx.store, params.id) };
}

export function route5Update(ctx, params, query, body) {
  const { version, ...patch } = body || {};
  const record = accountsCrud.update(ctx.store, params.id, patch, version);
  ctx.persist();
  return { status: 200, body: record };
}

export function route6Remove(ctx, params) {
  const record = accountsCrud.remove(ctx.store, params.id);
  ctx.persist();
  return { status: 200, body: { removed: record.id } };
}

export function route7Transition(ctx, params, query, body) {
  const to = body?.status || body?.to;
  if (!to) throw new HttpError(400, 'transition needs a JSON body like {"status":"scheduled"}');
  const record = transitionAccount(ctx.store, params.id, to);
  ctx.persist();
  return { status: 200, body: record };
}

export function route8Summary(ctx) {
  return { status: 200, body: { summary: summarizeAccounts(ctx.store),
    overdue: overdueAccounts(ctx.store),
    upcoming: upcomingAccounts(ctx.store) } };
}

export const ROUTES = [
  { method: 'GET', path: '/health', handler: route0Health },
  { method: 'GET', path: '/accounts', handler: route1List },
  { method: 'POST', path: '/accounts', handler: route2Create },
  { method: 'GET', path: '/accounts/search', handler: route3Search },
  { method: 'GET', path: '/accounts/:id', handler: route4Get },
  { method: 'PATCH', path: '/accounts/:id', handler: route5Update },
  { method: 'DELETE', path: '/accounts/:id', handler: route6Remove },
  { method: 'POST', path: '/accounts/:id/transition', handler: route7Transition },
  { method: 'GET', path: '/reports/summary', handler: route8Summary },
].map((route) => ({ ...route, compiled: compilePattern(route.path) }));
const ALL_ROUTES = ROUTES;
export function createRouter(ctx, { middleware = [] } = {}) {
  return async function handle(method, urlText, body, headers = {}) {
    const url = new URL(urlText, 'http://localhost');
    const query = parseQuery(url.searchParams);
    const request = { method, pathname: url.pathname, query, body, headers };
    for (const mw of middleware) {
      const early = await mw(request, ctx);
      if (early) return early;
    }
    const matched = matchRoute(ALL_ROUTES, method, url.pathname);
    if (!matched) throw new HttpError(404, 'no route for ' + method + ' ' + url.pathname);
    return matched.route.handler(ctx, matched.params, query, body, request);
  };
}
export function createHttpServer(ctx, options = {}) {
  const handle = createRouter(ctx, options);
  return createServer(async (req, res) => {
    const started = Date.now();
    try {
      const body = ['POST', 'PATCH', 'PUT'].includes(req.method) ? await readJsonBody(req) : undefined;
      const result = await handle(req.method, req.url, body, req.headers);
      const payload = JSON.stringify(result.body);
      res.writeHead(result.status, { 'content-type': 'application/json',
        'x-response-ms': String(Date.now() - started), ...(result.headers || {}) });
      res.end(payload);
    } catch (error) {
      const { status, body } = errorBody(error);
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(body));
    }
  });
}
export function listen(ctx, port = 0) {
  const server = createHttpServer(ctx);
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => {
      resolve({ server, port: server.address().port,
        url: 'http://127.0.0.1:' + server.address().port });
    });
  });
}
