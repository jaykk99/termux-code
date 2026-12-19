// HTTP feature API route table plus table introspection helpers.
import * as handlers from './api-handlers.mjs';
export * from './api-handlers.mjs';

export function normalizeRoutePath(path) {
  const text = String(path || '').replace(/\/+/g, '/').replace(/\/$/, '');
  return text || '/';
}

export function describeFeatureRoute(route) {
  return `${route.method} ${route.path}`;
}

export function listFeatureRoutePatterns() {
  return FEATURE_ROUTES.map((route) => describeFeatureRoute(route));
}

export function routesForMethod(method) {
  const verb = String(method || '').toUpperCase();
  return FEATURE_ROUTES.filter((route) => route.method === verb);
}

export function featureRoutePaths() {
  return FEATURE_ROUTES.map((route) => route.path);
}

export function featureRouteMethodCounts() {
  const counts = {};
  for (const route of FEATURE_ROUTES) {
    counts[route.method] = (counts[route.method] || 0) + 1;
  }
  return counts;
}

export function findFeatureRoute(method, pathname) {
  const verb = String(method || '').toUpperCase();
  const target = normalizeRoutePath(pathname);
  return FEATURE_ROUTES.find((route) => route.method === verb && route.path === target) || null;
}

export function assertUniqueFeatureRoutes() {
  const seen = new Set();
  const duplicates = [];
  for (const route of FEATURE_ROUTES) {
    const key = describeFeatureRoute(route);
    if (seen.has(key)) duplicates.push(key);
    seen.add(key);
  }
  return { ok: duplicates.length === 0, duplicates, count: FEATURE_ROUTES.length };
}

export function featureRouteTableText() {
  const rows = FEATURE_ROUTES.map((route) => `${route.method.padEnd(6)} ${route.path}`);
  return ['METHOD PATH', ...rows].join('\n');
}

export function featureApiSummary() {
  return {
    routeCount: FEATURE_ROUTES.length,
    methodCounts: featureRouteMethodCounts(),
    publicPaths: PUBLIC_API_PATHS,
  };
}

export const FEATURE_ROUTES = [
  { method: 'GET', path: '/api/health', handler: handlers.apiHealth },
  { method: 'POST', path: '/api/auth/bootstrap', handler: handlers.apiBootstrap },
  { method: 'POST', path: '/api/auth/login', handler: handlers.apiLogin },
  { method: 'GET', path: '/api/auth/me', handler: handlers.apiMe },
  { method: 'POST', path: '/api/auth/logout', handler: handlers.apiLogout },
  { method: 'POST', path: '/api/users', handler: handlers.apiCreateUser },
  { method: 'GET', path: '/api/users', handler: handlers.apiListUsers },
  { method: 'POST', path: '/api/stock', handler: handlers.apiCreateStock },
  { method: 'GET', path: '/api/stock', handler: handlers.apiListStock },
  { method: 'POST', path: '/api/stock/:id/receive', handler: handlers.apiReceiveStock },
  { method: 'POST', path: '/api/stock/:id/adjust', handler: handlers.apiAdjustStock },
  { method: 'GET', path: '/api/stock/low', handler: handlers.apiLowStock },
  { method: 'GET', path: '/api/stock/valuation', handler: handlers.apiStockValuation },
  { method: 'POST', path: '/api/customers', handler: handlers.apiCreateCustomer },
  { method: 'GET', path: '/api/customers', handler: handlers.apiListCustomers },
  { method: 'POST', path: '/api/invoices', handler: handlers.apiCreateInvoice },
  { method: 'GET', path: '/api/invoices', handler: handlers.apiListInvoices },
  { method: 'GET', path: '/api/invoices/:id', handler: handlers.apiGetInvoice },
  { method: 'POST', path: '/api/invoices/:id/issue', handler: handlers.apiIssueInvoice },
  { method: 'POST', path: '/api/invoices/:id/void', handler: handlers.apiVoidInvoice },
  { method: 'POST', path: '/api/invoices/:id/lines', handler: handlers.apiAddInvoiceLine },
  { method: 'POST', path: '/api/payments', handler: handlers.apiRecordPayment },
  { method: 'GET', path: '/api/payments', handler: handlers.apiListPayments },
  { method: 'POST', path: '/api/refunds', handler: handlers.apiRecordRefund },
  { method: 'GET', path: '/api/refunds', handler: handlers.apiListRefunds },
  { method: 'GET', path: '/api/reports/dashboard', handler: handlers.apiReportDashboard },
  { method: 'GET', path: '/api/reports/tax', handler: handlers.apiReportTax },
  { method: 'GET', path: '/api/reports/aging', handler: handlers.apiReportAging },
  { method: 'GET', path: '/api/reports/inventory', handler: handlers.apiReportInventory },
  { method: 'GET', path: '/api/reports/payments', handler: handlers.apiReportPayments },
  { method: 'GET', path: '/api/reports/customers', handler: handlers.apiReportCustomers },
  { method: 'GET', path: '/api/csv/export/:collection', handler: handlers.apiExportCsv },
  { method: 'POST', path: '/api/csv/import', handler: handlers.apiImportCsv },
  { method: 'GET', path: '/api/audit', handler: handlers.apiListAudit },
  { method: 'GET', path: '/api/audit/verify', handler: handlers.apiVerifyAudit },
  { method: 'GET', path: '/api/integrity', handler: handlers.apiIntegrity },
  { method: 'GET', path: '/api/self-check', handler: handlers.apiSelfCheck },
];

export const PUBLIC_API_PATHS = ['/api/health', '/api/auth/login', '/api/auth/bootstrap'];

export function featureRouteAllowsPublic(route) {
  const path = normalizeRoutePath(route?.path);
  return PUBLIC_API_PATHS.includes(path);
}

export function featureRoutePathsForMethod(method) {
  const verb = String(method || '').toUpperCase();
  const patterns = FEATURE_ROUTES.filter((route) => route.method === verb).map((route) => route.path);
  return patterns.sort();
}

export function relatedFeatureRoutes(prefix) {
  const needle = String(prefix || '').toLowerCase();
  const matches = FEATURE_ROUTES.filter((route) => route.path.toLowerCase().includes(needle));
  return matches.map((route) => describeFeatureRoute(route));
}

export function featureRouteIndexByPath() {
  const index = new Map();
  for (const route of FEATURE_ROUTES) {
    const methods = index.get(route.path) || [];
    methods.push(route.method);
    index.set(route.path, methods);
  }
  return index;
}

export function publicFeatureRoutes() {
  const routes = FEATURE_ROUTES.filter((route) => featureRouteAllowsPublic(route));
  return routes.map((route) => describeFeatureRoute(route));
}

export function featureRouteCoverage(prefixes = []) {
  const wanted = Array.isArray(prefixes) ? prefixes : [prefixes];
  const covered = new Set();
  const missing = [];
  for (const prefix of wanted) {
    const normalized = String(prefix || '').toLowerCase();
    const match = FEATURE_ROUTES.find((route) => route.path.toLowerCase().startsWith(normalized));
    if (match) covered.add(normalized);
    else missing.push(normalized);
  }
  const ok = missing.length === 0;
  return { ok, covered: [...covered], missing };
}

export function featureRoutesBySection() {
  const sections = {};
  for (const route of FEATURE_ROUTES) {
    const segment = route.path.split('/')[2] || 'root';
    const bucket = sections[segment] || [];
    bucket.push(route.method + ' ' + route.path);
    sections[segment] = bucket;
  }
  return sections;
}

export function featureRouteCountBySection() {
  const sections = featureRoutesBySection();
  const counts = {};
  for (const [name, routes] of Object.entries(sections)) {
    counts[name] = routes.length;
  }
  return counts;
}

export function featureRouteAuditReport() {
  const lines = ['FEATURE ROUTES'];
  let secured = 0;
  let open = FEATURE_ROUTES.length;
  for (const route of FEATURE_ROUTES) {
    if (featureRouteAllowsPublic(route)) open -= 1;
    else secured += 1;
    lines.push(describeFeatureRoute(route));
  }
  lines.push(`open=${open} secured=${secured}`);
  return lines.join('\n');
}
