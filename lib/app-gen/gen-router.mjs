import { cap, js, header, collectionByName, cid } from './spec-util.mjs';

// HTTP router generator: pattern compilation, middleware chain, JSON
// body parsing with a size cap, and one handler per spec route.
// Handlers are pure (ctx, params, query, body) -> {status, body} so
// they test without sockets; createHttpServer adapts node:http.

function routeHandler(spec, route, index) {
  const fn = `route${index}${cap(route.action)}`;
  const col = route.collection ? collectionByName(spec, route.collection) : null;
  const S = col ? cap(col.singular) : '';
  const primary = collectionByName(spec, spec.domain.primary);
  switch (route.action) {
    case 'health':
      return `export function ${fn}(ctx) {
  return { status: 200, body: { ok: true, app: ${js(spec.app.name)},
    counts: ctx.store.counts(), uptimeSeconds: Math.round(process.uptime()) } };
}`;
    case 'list':
      return `export function ${fn}(ctx, params, query) {
  const { limit, offset, sortBy, direction, q, ...filters } = query;
  const result = search${cap(cid(col.name))}(ctx.store, q || '',
    { filters, limit: Number(limit) || 50, offset: Number(offset) || 0, sortBy, direction });
  return { status: 200, body: result };
}`;
    case 'create':
      return `export function ${fn}(ctx, params, query, body) {
  const record = ${cid(col.name)}Crud.create(ctx.store, body || {});
  ctx.persist();
  return { status: 201, body: record, headers: { location: '${route.path.replace(/\/$/, '')}/' + record.id } };
}`;
    case 'get':
      return `export function ${fn}(ctx, params) {
  return { status: 200, body: ${cid(col.name)}Crud.get(ctx.store, params.id) };
}`;
    case 'update':
      return `export function ${fn}(ctx, params, query, body) {
  const { version, ...patch } = body || {};
  const record = ${cid(col.name)}Crud.update(ctx.store, params.id, patch, version);
  ctx.persist();
  return { status: 200, body: record };
}`;
    case 'remove':
      return `export function ${fn}(ctx, params) {
  const record = ${cid(col.name)}Crud.remove(ctx.store, params.id);
  ctx.persist();
  return { status: 200, body: { removed: record.id } };
}`;
    case 'search':
      return `export function ${fn}(ctx, params, query) {
  const { q, limit, offset, ...filters } = query;
  if (!q) throw new HttpError(400, 'search needs ?q=...');
  const result = search${cap(cid(col.name))}(ctx.store, q,
    { filters, limit: Number(limit) || 50, offset: Number(offset) || 0 });
  return { status: 200, body: result };
}`;
    case 'transition':
      return `export function ${fn}(ctx, params, query, body) {
  const to = body?.status || body?.to;
  if (!to) throw new HttpError(400, 'transition needs a JSON body like {"status":"scheduled"}');
  const record = transition${S}(ctx.store, params.id, to);
  ctx.persist();
  return { status: 200, body: record };
}`;
    case 'lowStock':
      return `export function ${fn}(ctx) {
  const rows = lowStockParts(ctx.store);
  return { status: 200, body: { rows, total: rows.length } };
}`;
    case 'summary':
      return `export function ${fn}(ctx) {
  return { status: 200, body: { summary: summarize${cap(cid(primary.name))}(ctx.store),
    overdue: overdue${cap(cid(primary.name))}(ctx.store),
    upcoming: upcoming${cap(cid(primary.name))}(ctx.store) } };
}`;
    default:
      return `export function ${fn}(ctx) {
  return { status: 200, body: { counts: ctx.store.counts() } };
}`;
  }
}

export function generateRouter(spec) {
  const primary = collectionByName(spec, spec.domain.primary);
  const suite = Boolean(spec.features?.suite);
  const createFns = spec.collections.map((c) => cid(c.name) + 'Crud').join(', ');
  const searchFns = spec.collections.map((c) => `search${cap(cid(c.name))}`).join(', ');
  const featureImports = suite
    ? `import { FEATURE_ROUTES } from './api.mjs';\nimport { authMiddleware } from './middleware.mjs';\n`
    : '';
  const featureRoutes = suite
    ? `export const FEATURE_COMPILED_ROUTES = FEATURE_ROUTES.map((route) => ({ ...route, compiled: compilePattern(route.path) }));\nconst ALL_ROUTES = [...ROUTES, ...FEATURE_COMPILED_ROUTES];\n`
    : `const ALL_ROUTES = ROUTES;\n`;
  const defaultMiddleware = suite ? '[authMiddleware]' : '[]';
  const routeTable = spec.routes.map((route, i) =>
    `  { method: '${route.method}', path: '${route.path}', handler: route${i}${cap(route.action)} },`).join('\n');
  return `${header(spec, 'HTTP router')}
import { createServer } from 'node:http';
import { ${createFns} } from './store.mjs';
import { ${searchFns} } from './search.mjs';
import { transition${cap(primary.singular)}, summarize${cap(cid(primary.name))},
  overdue${cap(cid(primary.name))}, upcoming${cap(cid(primary.name))}, lowStockParts } from './domain.mjs';
${featureImports}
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
    return segment.replace(/[.*+?^$()|[\\]\\\\]/g, '\\\\$&');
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
${spec.routes.map((route, i) => routeHandler(spec, route, i)).join('\n\n')}

export const ROUTES = [
${routeTable}
].map((route) => ({ ...route, compiled: compilePattern(route.path) }));
${featureRoutes}export function createRouter(ctx, { middleware = ${defaultMiddleware} } = {}) {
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
`;
}
