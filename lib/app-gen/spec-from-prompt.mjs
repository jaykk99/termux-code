/**
 * Deterministic spec-from-prompt for big CRUD/CLI/API builds.
 *
 * Live attempt 2026-12-19 (inventory CLI, 1100-line target): weak
 * routes hand-wrote a 37-line comment stub, called an unknown tool
 * twice, never reached expand_app_spec, exit 1 at 316s. Asking a
 * 15-105s/step route to first author a spec is still model-dependent;
 * the domain shapes below are the common ones (inventory, jobs,
 * notes/bookmarks, generic records), so the spec is derived locally
 * and expanded before the first model step. The model then verifies,
 * fills named deliverables the generator does not cover (second test
 * file, README), and adds domain logic. Generated lines are real,
 * tested code; reports name them as template-expanded, never as
 * model-written.
 */

const F = {
  str: (name, extra = {}) => ({ name, type: 'string', required: true, minLength: 2, maxLength: 120, ...extra }),
  optStr: (name, extra = {}) => ({ name, type: 'string', required: false, maxLength: 500, ...extra }),
  int: (name, extra = {}) => ({ name, type: 'integer', required: true, min: 0, ...extra }),
  cents: (name, extra = {}) => ({ name, type: 'integer', required: true, min: 0, max: 100000000, ...extra }),
  tags: () => ({ name: 'tags', type: 'stringArray', required: false, maxItems: 12, maxItemLength: 32 }),
};

const DOMAINS = [
  {
    match: /\binventory|stock|warehouse|sku\b/i, app: 'inventory-cli', title: 'Inventory Manager',
    collections: [
      { name: 'items', singular: 'item', idPrefix: 'item', searchFields: ['name', 'sku', 'category', 'supplier', 'tags'], sortFields: ['name', 'quantity', 'unitPriceCents'],
        fields: [
          F.str('sku', { minLength: 3, maxLength: 24, unique: true, pattern: '^[A-Z0-9][A-Z0-9-]*$' }),
          F.str('name', { maxLength: 80 }), F.str('category', { maxLength: 40, index: true }),
          F.int('quantity', { max: 1000000 }), F.cents('unitPriceCents'),
          F.int('reorderPoint', { required: false, default: 0, max: 100000 }),
          F.optStr('supplier', { maxLength: 80 }), F.tags(),
          { name: 'status', type: 'enum', required: true, values: ['active', 'discontinued'], default: 'active', index: true },
        ] },
      { name: 'suppliers', singular: 'supplier', idPrefix: 'sup', searchFields: ['name'], sortFields: ['name'],
        fields: [F.str('name', { maxLength: 80 }), { name: 'email', type: 'email', required: false },
          F.optStr('phone', { maxLength: 24 }), F.int('leadTimeDays', { required: false, default: 7, max: 365 })] },
      { name: 'movements', singular: 'movement', idPrefix: 'mov', searchFields: ['sku', 'reason'], sortFields: ['createdAt'],
        fields: [F.str('sku', { maxLength: 24, index: true }),
          { name: 'delta', type: 'integer', required: true, min: -1000000, max: 1000000 },
          F.optStr('reason', { maxLength: 160 })] },
    ],
    domain: { primary: 'items', statusField: 'status', priceField: 'unitPriceCents', taxRateBps: 0, closedStatuses: ['discontinued'], transitions: { active: ['discontinued'], discontinued: ['active'] } },
  },
  {
    match: /\bjob tracker|jobs?\b.*\b(track|schedule|invoice)|\bworkshop\b/i, app: 'job-tracker', title: 'Job Tracker',
    collections: [
      { name: 'jobs', singular: 'job', idPrefix: 'job', searchFields: ['title', 'address', 'notes', 'tags'], sortFields: ['dueDate', 'priceCents'],
        fields: [
          F.str('title', { minLength: 3, maxLength: 80 }), F.str('customerId', { maxLength: 40, index: true }),
          { name: 'status', type: 'enum', required: true, values: ['quoted', 'scheduled', 'in_progress', 'done', 'invoiced', 'paid', 'cancelled'], default: 'quoted', index: true },
          { name: 'priority', type: 'enum', required: false, values: ['low', 'normal', 'high', 'urgent'], default: 'normal', index: true },
          F.cents('priceCents'), F.cents('depositCents', { required: false, default: 0 }),
          { name: 'dueDate', type: 'date', required: false, index: true },
          F.optStr('address', { maxLength: 160 }), F.optStr('notes', { maxLength: 2000 }), F.tags(),
        ] },
      { name: 'customers', singular: 'customer', idPrefix: 'cust', searchFields: ['name', 'address'], sortFields: ['name'],
        fields: [F.str('name', { maxLength: 80 }), { name: 'email', type: 'email', required: true, unique: true },
          F.optStr('phone', { maxLength: 24 }), F.optStr('address', { maxLength: 160 }),
          { name: 'active', type: 'boolean', required: false, default: true }] },
      { name: 'parts', singular: 'part', idPrefix: 'part', searchFields: ['name', 'sku'], sortFields: ['quantity'],
        fields: [F.str('sku', { minLength: 3, maxLength: 24, unique: true, pattern: '^[A-Z0-9][A-Z0-9-]*$' }),
          F.str('name', { maxLength: 80 }), F.int('quantity', { max: 100000 }),
          F.int('reorderLevel', { required: false, default: 0 })] },
    ],
    domain: { primary: 'jobs', statusField: 'status', priceField: 'priceCents', depositField: 'depositCents',
      closedStatuses: ['paid', 'cancelled'], overdueStatuses: ['scheduled', 'in_progress'], taxRateBps: 1200,
      transitions: { quoted: ['scheduled', 'cancelled'], scheduled: ['in_progress', 'cancelled'], in_progress: ['done', 'cancelled'], done: ['invoiced'], invoiced: ['paid'], paid: [], cancelled: [] } },
  },
  {
    match: /\bnotes?\b|\bbookmarks?\b/i, app: 'notes-api', title: 'Notes and Bookmarks',
    collections: [
      { name: 'notes', singular: 'note', idPrefix: 'note', searchFields: ['title', 'body', 'tags'], sortFields: ['title', 'createdAt'],
        fields: [
          F.str('title', { minLength: 2, maxLength: 120 }), F.optStr('body', { maxLength: 10000 }),
          { name: 'status', type: 'enum', required: true, values: ['draft', 'active', 'archived'], default: 'active', index: true },
          { name: 'pinned', type: 'boolean', required: false, default: false },
          { name: 'dueDate', type: 'date', required: false }, F.tags(),
        ] },
      { name: 'bookmarks', singular: 'bookmark', idPrefix: 'bm', searchFields: ['title', 'url', 'tags'], sortFields: ['title'],
        fields: [
          F.str('title', { minLength: 2, maxLength: 120 }),
          F.str('url', { minLength: 8, maxLength: 500, unique: true, pattern: '^https?://' }),
          F.optStr('folder', { maxLength: 60, index: true }), F.tags(),
          { name: 'readLater', type: 'boolean', required: false, default: false },
        ] },
      { name: 'folders', singular: 'folder', idPrefix: 'fold', searchFields: ['name'], sortFields: ['name'],
        fields: [F.str('name', { maxLength: 60, unique: true }), F.optStr('description', { maxLength: 300 })] },
    ],
    domain: { primary: 'notes', statusField: 'status', closedStatuses: ['archived'], overdueStatuses: ['active'],
      transitions: { draft: ['active', 'archived'], active: ['archived'], archived: ['active'] } },
  },
];

const GENERIC = {
  app: 'records-app', title: 'Records Manager',
  collections: [
    { name: 'records', singular: 'record', idPrefix: 'rec', searchFields: ['title', 'notes', 'tags'], sortFields: ['title', 'dueDate'],
      fields: [
        F.str('title', { minLength: 2, maxLength: 120 }),
        { name: 'status', type: 'enum', required: true, values: ['open', 'in_progress', 'done', 'archived'], default: 'open', index: true },
        F.str('category', { maxLength: 40, index: true }), F.cents('amountCents', { required: false, default: 0 }),
        { name: 'dueDate', type: 'date', required: false, index: true }, F.optStr('notes', { maxLength: 2000 }), F.tags(),
      ] },
    { name: 'categories', singular: 'category', idPrefix: 'cat', searchFields: ['name'], sortFields: ['name'],
      fields: [F.str('name', { maxLength: 60, unique: true }), F.optStr('description', { maxLength: 300 })] },
    { name: 'people', singular: 'person', idPrefix: 'per', searchFields: ['name'], sortFields: ['name'],
      fields: [F.str('name', { maxLength: 80 }), { name: 'email', type: 'email', required: false, unique: true },
        { name: 'active', type: 'boolean', required: false, default: true }] },
  ],
  domain: { primary: 'records', statusField: 'status', priceField: 'amountCents',
    closedStatuses: ['done', 'archived'], overdueStatuses: ['open', 'in_progress'],
    transitions: { open: ['in_progress', 'archived'], in_progress: ['done', 'archived'], done: ['archived'], archived: ['open'] } },
};

const ROLE_BY_STEM = [
  [/^(models?|validation|validate|schema)$/, 'validation'],
  [/^(store|storage|db|database|repository)$/, 'store'],
  [/^(persistence|persist|files?|io)$/, 'persistence'],
  [/^(search|query|index)$/, 'search'],
  [/^(domain|report|reports|schedule|summary|logic|service)$/, 'domain'],
  [/^(cli|commands?|main-cli)$/, 'cli'],
  [/^(router|routes?|server|api|http)$/, 'router'],
  [/^(app|main|index|entry)$/, 'app'],
];

/** Map named deliverable paths to generator roles (first test wins). */
export function layoutFromNamedFiles(files = []) {
  const layout = {};
  for (const file of files) {
    const base = String(file).split('/').pop().replace(/\.[a-z]+$/i, '');
    if (/\.test$/.test(base) || /(^|\/)tests?\//.test(file)) {
      if (!layout.test) layout.test = file;
      else if (!layout.test2 && file !== layout.test) layout.test2 = file;
      continue;
    }
    if (/^readme/i.test(base)) { layout.readme = file; continue; }
    const stem = base.toLowerCase();
    for (const [re, role] of ROLE_BY_STEM) {
      if (re.test(stem) && !layout[role]) { layout[role] = file; break; }
    }
  }
  return layout;
}

const CRUD_SHAPE = /\b(cli|api|crud|tracker|manager|inventory|notes?|bookmarks?|records?|store|database|server|app|system)\b/i;
const NOT_SPEC_SHAPED = /\b(game|engine|parser|compiler|interpreter|physics|render|emulator|chess|tetris|snake)\b/i;

/**
 * Spec for a big build prompt, or null when not spec-shaped.
 * `namedFiles` are the plan's deliverables for layout mapping.
 */
export function specFromPrompt(prompt, namedFiles = []) {
  const text = String(prompt ?? '');
  if (!CRUD_SHAPE.test(text) || NOT_SPEC_SHAPED.test(text)) return null;
  const domain = DOMAINS.find((d) => d.match.test(text)) || GENERIC;
  const primary = domain.collections[0].name;
  const secondary = domain.collections[1]?.name;
  const spec = {
    app: { name: domain.app, title: domain.title, currency: 'CAD', version: 1 },
    collections: domain.collections,
    domain: domain.domain,
    commands: [
      { name: 'add', action: 'create', collection: primary, help: `Add a ${domain.collections[0].singular}` },
      { name: 'list', action: 'list', collection: primary, help: `List ${primary}` },
      { name: 'show', action: 'get', collection: primary, help: 'Show one by id' },
      { name: 'update', action: 'update', collection: primary, help: 'Update fields' },
      { name: 'remove', action: 'remove', collection: primary, help: 'Remove by id' },
      { name: 'search', action: 'search', collection: primary, help: `Search ${primary}` },
      ...(domain.domain.statusField ? [{ name: 'transition', action: 'transition', collection: primary, help: 'Move to a new status' }] : []),
      ...(secondary ? [{ name: secondary, action: 'list', collection: secondary, help: `List ${secondary}` }] : []),
      { name: 'report', action: 'summary', help: 'Summary report' },
      { name: 'export', action: 'export', help: 'Export all data as JSON' },
    ],
    routes: [
      { method: 'GET', path: '/health', action: 'health' },
      { method: 'GET', path: `/${primary}`, action: 'list', collection: primary },
      { method: 'POST', path: `/${primary}`, action: 'create', collection: primary },
      { method: 'GET', path: `/${primary}/search`, action: 'search', collection: primary },
      { method: 'GET', path: `/${primary}/:id`, action: 'get', collection: primary },
      { method: 'PATCH', path: `/${primary}/:id`, action: 'update', collection: primary },
      { method: 'DELETE', path: `/${primary}/:id`, action: 'remove', collection: primary },
      ...(domain.domain.statusField ? [{ method: 'POST', path: `/${primary}/:id/transition`, action: 'transition', collection: primary }] : []),
      { method: 'GET', path: '/reports/summary', action: 'summary' },
    ],
    layout: layoutFromNamedFiles(namedFiles),
  };
  return spec;
}
