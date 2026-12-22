/**
 * Business feature suite: canonical collections, feature inference and
 * expansion for inventory + invoicing apps with auth, exact money, CSV
 * import/export, reports, HTTP API, services, audit and migrations.
 *
 * The model authors the compact spec; when the user request asks for a
 * business suite, the generator adds the support collections and the
 * feature modules it needs (same pattern as the base CRUD templates).
 */

const field = (name, type, extra = {}) => ({ name, type, ...extra });
const enumField = (name, values, extra = {}) => field(name, 'enum', { required: true, values, ...extra });

export const FEATURE_COLLECTION_DEFS = Object.freeze([
  {
    name: 'users', singular: 'user', idPrefix: 'usr', searchFields: ['email', 'name'], sortFields: ['email', 'name', 'role'],
    fields: [
      field('email', 'email', { required: true, unique: true }),
      field('name', 'string', { required: true, minLength: 2, maxLength: 80 }),
      field('passwordHash', 'string', { required: true, maxLength: 200 }),
      enumField('role', ['admin', 'manager', 'clerk', 'viewer'], { default: 'clerk' }),
      field('active', 'boolean', { required: true, default: true }),
      field('failedLogins', 'integer', { required: true, min: 0, default: 0 }),
      field('lockedUntil', 'string', { required: false, maxLength: 40 }),
      field('lastLoginAt', 'string', { required: false, maxLength: 40 }),
    ],
  },
  {
    name: 'sessions', singular: 'session', idPrefix: 'ses', searchFields: ['tokenHash'], sortFields: ['expiresAtMs'],
    fields: [
      field('tokenHash', 'string', { required: true, unique: true, maxLength: 80 }),
      field('userId', 'string', { required: true, index: true }),
      enumField('role', ['admin', 'manager', 'clerk', 'viewer']),
      field('expiresAtMs', 'integer', { required: true, min: 0 }),
      field('revoked', 'boolean', { required: true, default: false }),
    ],
  },
  {
    name: 'stock-items', singular: 'stockItem', idPrefix: 'stk', searchFields: ['sku', 'name', 'category'], sortFields: ['sku', 'name', 'quantity'],
    fields: [
      field('sku', 'string', { required: true, unique: true, pattern: '^[A-Z0-9][A-Z0-9-]*$', maxLength: 40 }),
      field('name', 'string', { required: true, minLength: 2, maxLength: 100 }),
      field('category', 'string', { required: true, default: 'general', maxLength: 60 }),
      field('quantity', 'integer', { required: true, min: 0, default: 0 }),
      field('reorderLevel', 'integer', { required: true, min: 0, default: 0 }),
      field('unitCostCents', 'integer', { required: true, min: 0, default: 0 }),
      field('unitPriceCents', 'integer', { required: true, min: 0, default: 0 }),
      field('taxRateBps', 'integer', { required: true, min: 0, max: 10000, default: 0 }),
      field('active', 'boolean', { required: true, default: true }),
    ],
  },
  {
    name: 'customers', singular: 'customer', idPrefix: 'cus', searchFields: ['name', 'email', 'phone'], sortFields: ['name', 'email'],
    fields: [
      field('name', 'string', { required: true, minLength: 2, maxLength: 100 }),
      field('email', 'email', { required: true, unique: true }),
      field('phone', 'phone', { required: false }),
      field('address', 'string', { required: false, maxLength: 200 }),
      field('creditLimitCents', 'integer', { required: true, min: 0, default: 0 }),
      field('active', 'boolean', { required: true, default: true }),
    ],
  },
  {
    name: 'invoices', singular: 'invoice', idPrefix: 'inv', searchFields: ['number', 'customerId', 'notes'], sortFields: ['number', 'issueDate', 'dueDate', 'status'],
    fields: [
      field('number', 'string', { required: true, unique: true, maxLength: 40 }),
      field('customerId', 'string', { required: true, index: true }),
      enumField('status', ['draft', 'issued', 'partial', 'paid', 'void'], { default: 'draft', index: true }),
      field('issueDate', 'date', { required: true }),
      field('dueDate', 'date', { required: true }),
      field('currency', 'string', { required: false, default: 'CAD', maxLength: 8 }),
      field('discountBps', 'integer', { required: true, min: 0, max: 10000, default: 0 }),
      field('subtotalCents', 'integer', { required: true, min: 0, default: 0 }),
      field('discountCents', 'integer', { required: true, min: 0, default: 0 }),
      field('taxCents', 'integer', { required: true, min: 0, default: 0 }),
      field('totalCents', 'integer', { required: true, min: 0, default: 0 }),
      field('paidCents', 'integer', { required: true, min: 0, default: 0 }),
      field('refundedCents', 'integer', { required: true, min: 0, default: 0 }),
      field('balanceCents', 'integer', { required: true, min: 0, default: 0 }),
      field('notes', 'string', { required: false, maxLength: 500 }),
    ],
  },
  {
    name: 'invoice-lines', singular: 'invoiceLine', idPrefix: 'inl', searchFields: ['description', 'invoiceId'], sortFields: ['invoiceId', 'description'],
    fields: [
      field('invoiceId', 'string', { required: true, index: true }),
      field('stockItemId', 'string', { required: false, index: true }),
      field('description', 'string', { required: true, maxLength: 200 }),
      field('quantity', 'integer', { required: true, min: 1, max: 1000000 }),
      field('unitPriceCents', 'integer', { required: true, min: 0 }),
      field('discountBps', 'integer', { required: true, min: 0, max: 10000, default: 0 }),
      field('taxRateBps', 'integer', { required: true, min: 0, max: 10000, default: 0 }),
      field('subtotalCents', 'integer', { required: true, min: 0, default: 0 }),
      field('discountCents', 'integer', { required: true, min: 0, default: 0 }),
      field('taxCents', 'integer', { required: true, min: 0, default: 0 }),
      field('totalCents', 'integer', { required: true, min: 0, default: 0 }),
    ],
  },
  {
    name: 'payments', singular: 'payment', idPrefix: 'pay', searchFields: ['reference', 'invoiceId', 'note'], sortFields: ['paidAt', 'amountCents', 'method'],
    fields: [
      field('invoiceId', 'string', { required: true, index: true }),
      field('amountCents', 'integer', { required: true, min: 1 }),
      enumField('method', ['cash', 'card', 'etransfer', 'cheque', 'other'], { default: 'cash' }),
      field('reference', 'string', { required: false, maxLength: 80 }),
      field('paidAt', 'date', { required: true }),
      enumField('status', ['posted', 'void'], { default: 'posted' }),
      field('note', 'string', { required: false, maxLength: 300 }),
    ],
  },
  {
    name: 'refunds', singular: 'refund', idPrefix: 'ref', searchFields: ['reason', 'reference', 'invoiceId'], sortFields: ['refundedAt', 'amountCents'],
    fields: [
      field('invoiceId', 'string', { required: true, index: true }),
      field('paymentId', 'string', { required: true, index: true }),
      field('amountCents', 'integer', { required: true, min: 1 }),
      enumField('method', ['cash', 'card', 'etransfer', 'cheque', 'other'], { default: 'cash' }),
      field('reason', 'string', { required: true, maxLength: 200 }),
      field('refundedAt', 'date', { required: true }),
      enumField('status', ['posted', 'void'], { default: 'posted' }),
      field('reference', 'string', { required: false, maxLength: 80 }),
    ],
  },
  {
    name: 'stock-movements', singular: 'stockMovement', idPrefix: 'stm', searchFields: ['reference', 'reason', 'stockItemId'], sortFields: ['occurredAt', 'quantity'],
    fields: [
      field('stockItemId', 'string', { required: true, index: true }),
      enumField('kind', ['receipt', 'sale', 'adjustment', 'return', 'count']),
      field('quantity', 'integer', { required: true }),
      field('unitCostCents', 'integer', { required: true, min: 0, default: 0 }),
      field('reference', 'string', { required: false, maxLength: 80 }),
      field('reason', 'string', { required: false, maxLength: 200 }),
      field('occurredAt', 'date', { required: true }),
    ],
  },
  {
    name: 'audit-log', singular: 'auditEntry', idPrefix: 'aud', searchFields: ['action', 'entity', 'actorId'], sortFields: ['at', 'action'],
    fields: [
      field('actorId', 'string', { required: true, maxLength: 80 }),
      field('action', 'string', { required: true, maxLength: 80 }),
      field('entity', 'string', { required: true, maxLength: 80 }),
      field('entityId', 'string', { required: false, maxLength: 80 }),
      field('at', 'string', { required: true, maxLength: 40 }),
      field('detail', 'string', { required: false, maxLength: 500 }),
      field('prevHash', 'string', { required: true, maxLength: 80 }),
      field('hash', 'string', { required: true, maxLength: 80 }),
    ],
  },
]);

export const FEATURE_FLAGS = ['auth', 'inventory', 'invoicing', 'payments', 'money', 'csv', 'reports', 'api', 'audit', 'migrations'];

/** Turn an array/object/string of feature words into flags. */
export function normalizeFeatures(input) {
  const flags = Object.fromEntries(FEATURE_FLAGS.map((k) => [k, false]));
  if (Array.isArray(input)) {
    for (const item of input) {
      const key = String(item).toLowerCase().trim();
      if (key in flags) flags[key] = true;
      if (key === 'suite' || key === 'business') flags.suite = true;
    }
  } else if (input && typeof input === 'object') {
    for (const key of FEATURE_FLAGS) if (input[key] === true) flags[key] = true;
    if (input.suite === true) flags.suite = true;
  } else if (typeof input === 'string') {
    for (const token of input.toLowerCase().split(/[\s,|]+/)) {
      if (token in flags) flags[token] = true;
    }
  }
  const enabled = FEATURE_FLAGS.filter((k) => flags[k]).length;
  if (flags.suite === undefined || flags.suite === false) {
    flags.suite = flags.invoicing === true && (flags.inventory === true || flags.payments === true) && enabled >= 3;
  }
  return flags;
}

/** Feature flags inferred from a plain request or a compact spec. */
export function inferFeatures(textOrSpec) {
  let text = '';
  if (textOrSpec && typeof textOrSpec === 'object' && !Array.isArray(textOrSpec)) {
    const parts = [textOrSpec.app?.name, textOrSpec.app?.title, textOrSpec.title, textOrSpec.app_name];
    for (const col of Array.isArray(textOrSpec.collections) ? textOrSpec.collections : []) {
      parts.push(col?.name, col?.singular);
      for (const f of Array.isArray(col?.fields) ? col.fields : []) parts.push(typeof f === 'string' ? f : f?.name);
    }
    if (Array.isArray(textOrSpec.features)) for (const f of textOrSpec.features) parts.push(f);
    text = parts.filter(Boolean).join(' ');
  } else {
    text = String(textOrSpec ?? '');
  }
  const has = (re) => re.test(text);
  const flags = {
    inventory: has(/\b(?:inventory|stock|warehouse|reorder|stock-?items?|goods)\b/i),
    invoicing: has(/\b(?:invoice|invoices|invoicing|billing|bill|line items?)\b/i),
    auth: has(/\b(?:auth|authentication|login|log in|password|passwords|roles?|users?|session|sessions|staff|permissions?)\b/i),
    payments: has(/\b(?:payments?|refunds?|paid|receipts?|settle|settlement)\b/i),
    money: has(/\b(?:money|decimal|exact math|exact decimal|tax|taxes|discounts?|cents?|currency|floats?)\b/i),
    csv: has(/\b(?:csv|import and export|import\/export|export)\b/i),
    reports: has(/\b(?:reports?|reporting|dashboard|statements?|aging|ledger)\b/i),
    api: has(/\b(?:http|rest|api|web service|web api|server|endpoints?)\b/i),
    audit: true,
    migrations: true,
  };
  const enabled = ['inventory', 'invoicing', 'auth', 'payments', 'money', 'csv', 'reports', 'api'].filter((k) => flags[k]).length;
  flags.suite = (flags.invoicing && (flags.inventory || flags.payments) && enabled >= 3) || enabled >= 5;
  return flags;
}

/** Feature hint for the spec step: flags + a short note suffix. */
export function featureHintForPrompt(prompt, spec = null) {
  const inferred = inferFeatures(prompt);
  if (spec) {
    const fromSpec = inferFeatures(spec);
    for (const key of FEATURE_FLAGS) if (fromSpec[key]) inferred[key] = true;
    inferred.suite = inferred.suite || fromSpec.suite;
  }
  return inferred;
}

/** Replace/append canonical collections when the business suite is requested. */
export function ensureFeatureCollections(collections, features) {
  const flags = normalizeFeatures(features);
  if (!flags.suite) return { collections, flags };
  const byName = new Map((collections || []).map((c) => [c.name, c]));
  const out = [];
  for (const col of collections || []) {
    const canonical = FEATURE_COLLECTION_DEFS.find((def) => def.name === col.name);
    out.push(canonical ? structuredClone(canonical) : col);
  }
  for (const def of FEATURE_COLLECTION_DEFS) {
    if (!byName.has(def.name) && !out.some((c) => c.name === def.name)) out.push(structuredClone(def));
  }
  return { collections: out, flags };
}

export const FEATURE_MODULE_PATHS = Object.freeze({
  errors: 'src/errors.mjs',
  money: 'src/money.mjs',
  query: 'src/query.mjs',
  audit: 'src/audit.mjs',
  auth: 'src/auth.mjs',
  inventory: 'src/inventory.mjs',
  invoices: 'src/invoices.mjs',
  payments: 'src/payments.mjs',
  csv: 'src/csv.mjs',
  reports: 'src/reports.mjs',
  middleware: 'src/middleware.mjs',
  api: 'src/api.mjs',
  apiHandlers: 'src/api-handlers.mjs',
  services: 'src/services.mjs',
  migrations: 'src/migrations.mjs',
  cliFeatures: 'src/cli-features.mjs',
  cliSupport: 'src/cli-support.mjs',
  cliAuthCommands: 'src/cli-auth-commands.mjs',
  cliBillingCommands: 'src/cli-billing-commands.mjs',
  cliDataCommands: 'src/cli-data-commands.mjs',
});

export const FEATURE_TEST_PATHS = Object.freeze({
  'money.test.mjs': 'test/money.test.mjs',
  'auth.test.mjs': 'test/auth.test.mjs',
  'inventory.test.mjs': 'test/inventory.test.mjs',
  'invoices.test.mjs': 'test/invoices.test.mjs',
  'payments.test.mjs': 'test/payments.test.mjs',
  'csv.test.mjs': 'test/csv.test.mjs',
  'reports.test.mjs': 'test/reports.test.mjs',
  'services.test.mjs': 'test/services.test.mjs',
  'api.test.mjs': 'test/api.test.mjs',
});
