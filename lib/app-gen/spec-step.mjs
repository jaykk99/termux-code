/**
 * Spec authoring step for big CRUD/CLI/API builds.
 *
 * Small Horde routes cannot hand-write a 4 KB app-spec.json in one reply:
 * live 2026-12-19 plain-request runs produced truncated JSON, wrong paths
 * (api_service/app_spec.json), invented schemas with roles/storage/tests
 * keys, kebab/str type names, and one-line braces cut off mid-string.
 * This module is the schema-guided authoring path: the model sends a
 * compact spec in one small app_spec call (or piece by piece), we normalize
 * identifiers/types, validate the real schema, auto-fill commands/routes/
 * domain from the collections, and run the strict padding gate. Invalid
 * input returns exact named errors for a bounded repair loop; nothing is
 * written until both schema and gate pass. No pre-seeded spec, no
 * deterministic domain fallback, no stub files.
 */

import { validateSpec, FIELD_TYPES, cid, js } from './spec-util.mjs';
import { expandSpec, DEFAULT_LAYOUT } from './generate.mjs';
import { detectBigBuild } from '../big-build.mjs';
import { hasDeliverableContract } from '../big-prompt-contract.mjs';
import { normalizeFeatures, inferFeatures, featureHintForPrompt, ensureFeatureCollections, FEATURE_FLAGS } from './feature-schema.mjs';

export const SPEC_DRAFT_REL = '.termux-code/app-spec-draft.json';
export const SPEC_FILE_REL = 'app-spec.json';

export const toKebab = (value) => String(value ?? '').trim()
  .replace(/([a-z0-9])([A-Z])/g, '$1-$2')
  .replace(/[^A-Za-z0-9]+/g, '-')
  .replace(/^-+|-+$/g, '')
  .toLowerCase();

export const toCamel = (value) => {
  const raw = String(value ?? '').trim();
  const parts = raw.replace(/([a-z0-9])([A-Z])/g, '$1 $2').split(/[^A-Za-z0-9]+/).filter(Boolean);
  if (!parts.length) return '';
  const joined = parts.map((p, i) => (i === 0 ? p.toLowerCase() : p.charAt(0).toUpperCase() + p.slice(1).toLowerCase())).join('');
  return joined.replace(/^[^a-z]+/, '');
};

const singularFrom = (name) => {
  let s = cid(toKebab(name));
  if (/ies$/.test(s)) s = s.slice(0, -3) + 'y';
  else if (/sses$/.test(s)) s = s.slice(0, -2);
  else if (/s$/.test(s) && !/ss$/.test(s)) s = s.slice(0, -1);
  return toCamel(s) || 'item';
};

const TYPE_ALIASES = {
  str: 'string', string: 'string', text: 'string', varchar: 'string',
  int: 'integer', integer: 'integer', whole: 'integer', cents: 'integer',
  number: 'number', float: 'number', decimal: 'number', double: 'number',
  bool: 'boolean', boolean: 'boolean',
  enum: 'enum', choice: 'enum', select: 'enum',
  date: 'date', datetime: 'date', timestamp: 'date',
  email: 'email', phone: 'phone', tel: 'phone',
  tags: 'stringArray', array: 'stringArray', list: 'stringArray',
  stringarray: 'stringArray', 'string[]': 'stringArray', 'array<string>': 'stringArray',
};
const normalizeType = (t) => TYPE_ALIASES[String(t ?? '').trim().toLowerCase()] || null;
const splitValues = (v) => {
  if (Array.isArray(v)) return v.map((x) => String(x).trim()).filter(Boolean);
  if (typeof v === 'string') return v.split(/[|,]/).map((x) => x.trim().replace(/^['"]|['"]$/g, '')).filter(Boolean);
  return [];
};
const boolOf = (v, fallback) => {
  if (typeof v === 'boolean') return v;
  if (v === undefined || v === null || v === '') return fallback;
  return !/^(?:false|no|0|optional)$/i.test(String(v).trim());
};
const numOf = (v) => {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v))) return Number(v);
  return undefined;
};

/** Parse one compact field string or object into a schema field. */
export function parseFieldInput(raw, label = 'field') {
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    const out = { ...raw };
    out.name = toCamel(raw.name ?? raw.field ?? raw.key);
    const type = normalizeType(out.type ?? 'string');
    if (!out.name) return { error: `${label}: field is missing a name; use {name:"title",type:"string",required:true} or "title:string"` };
    if (!/^[a-z][A-Za-z0-9]*$/.test(out.name)) return { error: `${label}: field name "${raw.name ?? raw.field ?? raw.key}" cannot become a camelCase identifier (example: prepMinutes)` };
    if (!type) return { error: `${label}.${out.name}: unknown type "${out.type}" (one of ${FIELD_TYPES.join(', ')})` };
    out.type = type;
    if (out.required === undefined) out.required = raw.optional === true ? false : true;
    else out.required = boolOf(out.required, true);
    if (out.values !== undefined) out.values = splitValues(out.values);
    if (out.type === 'enum' && (!Array.isArray(out.values) || out.values.length < 2)) {
      return { error: `${label}.${out.name}: enum needs 2+ values, e.g. "status:enum:draft|published|archived" or values:["draft","published"]` };
    }
    for (const k of ['min', 'max', 'minLength', 'maxLength']) {
      if (out[k] !== undefined) {
        const n = numOf(out[k]);
        if (n === undefined) return { error: `${label}.${out.name}: ${k} must be a number (got ${JSON.stringify(out[k])})` };
        out[k] = n;
      }
    }
    for (const k of ['unique', 'index']) if (out[k] !== undefined) out[k] = boolOf(out[k], false);
    delete out.optional;
    return { field: out };
  }
  if (typeof raw !== 'string' || !raw.trim()) {
    return { error: `${label}: field must be a compact string like "title:string" or an object {name,type}; got ${Array.isArray(raw) ? 'an array' : typeof raw}` };
  }
  let text = raw.trim().replace(/^[-*]\s*/, '').replace(/^[`'"]|[`'"]$/g, '');
  let type = 'string';
  let values;
  let name;
  const enumParen = /^([A-Za-z0-9_-]+)\s*:\s*([A-Za-z0-9_<>[\]]+)\s*\(([^)]*)\)$/.exec(text);
  const parts = text.split(':').map((p) => p.trim());
  name = parts.shift() || '';
  if (enumParen) {
    name = enumParen[1];
    type = enumParen[2];
    values = splitValues(enumParen[3]);
    parts.length = 0;
  } else if (parts.length) {
    type = parts.shift();
  }
  const normalizedName = toCamel(name);
  if (!normalizedName || !/^[a-z][A-Za-z0-9]*$/.test(normalizedName)) {
    return { error: `${label}: field name "${name}" must be camelCase (example: prepMinutes)` };
  }
  let normalizedType = normalizeType(type);
  if (normalizedType === 'enum' && /\(([^)]*)\)/.test(type)) {
    const m = /\(([^)]*)\)/.exec(type);
    values = splitValues(m[1]);
  }
  // Tokens after the type: required / optional / unique / index / min=N /
  // max=N / minLength=N / maxLength=N / values=a|b / default=x / values.
  const extra = { required: true };
  const flagTokens = [];
  for (let i = 0; i < parts.length; i++) {
    let tok = parts[i];
    if (!tok) continue;
    if (/^pattern\s*=/i.test(tok)) {
      let val = tok.replace(/^pattern\s*=\s*/i, '');
      while (i + 1 < parts.length) val += ':' + parts[++i];
      extra.pattern = val;
      continue;
    }
    const eq = /^([A-Za-z]+)\s*=\s*(.*)$/.exec(tok);
    if (eq) {
      const key = eq[1].toLowerCase();
      const val = eq[2];
      if (key === 'min') extra.min = numOf(val);
      else if (key === 'max') extra.max = numOf(val);
      else if (key === 'minlength') extra.minLength = numOf(val);
      else if (key === 'maxlength') extra.maxLength = numOf(val);
      else if (key === 'default') extra.default = val;
      else if (key === 'values' || key === 'oneof') values = splitValues(val);
      else if (key === 'required') extra.required = boolOf(val, true);
      else if (key === 'unique') extra.unique = boolOf(val, false);
      else if (key === 'index') extra.index = boolOf(val, false);
      else if (key === 'pattern') extra.pattern = val;
      else return { error: `${label}.${normalizedName}: unknown modifier "${tok}" (use required, optional, unique, index, min=, max=, minLength=, maxLength=, values=, default=)` };
      continue;
    }
    if (/^required$/i.test(tok)) { extra.required = true; continue; }
    if (/^optional$/i.test(tok)) { extra.required = false; continue; }
    if (/^unique$/i.test(tok)) { extra.unique = true; continue; }
    if (/^index$/i.test(tok)) { extra.index = true; continue; }
    if (/^[^=]+=[^=]+/.test(tok) || /^[A-Za-z_]+$/.test(tok) && !/^[a-z]+$/.test(tok)) {
      return { error: `${label}.${normalizedName}: unknown modifier "${tok}" (use required, optional, unique, index, min=, max=, minLength=, maxLength=, values=, default=)` };
    }
    flagTokens.push(tok);
  }
  if (normalizedType === 'enum') {
    if (!values || !values.length) values = splitValues(flagTokens.join('|'));
  } else if (flagTokens.length) {
    // "status:enum:draft|published" reaches here only for non-enum types;
    // a bare word after the type is a clear typo worth naming.
    return { error: `${label}.${normalizedName}: unexpected modifier "${flagTokens.join(' ')}" after type ${type}` };
  }
  if (values) extra.values = values.filter(Boolean);
  if (!normalizedType && values && values.length) normalizedType = 'enum';
  if (!normalizedType) {
    if (values) normalizedType = 'enum';
    else return { error: `${label}.${normalizedName}: unknown type "${type}" (one of ${FIELD_TYPES.join(', ')})` };
  }
  if (normalizedType === 'enum' && (!Array.isArray(extra.values) || extra.values.length < 2)) {
    return { error: `${label}.${normalizedName}: enum needs 2+ values, e.g. "status:enum:draft|published|archived"` };
  }
  if (extra.default !== undefined && normalizedType === 'enum' && !extra.values.includes(String(extra.default))) {
    return { error: `${label}.${normalizedName}: default "${extra.default}" is not in enum values (${extra.values.join(', ')})` };
  }
  if (extra.min === undefined && numOf(extra.min) === undefined) {
    if (Object.prototype.hasOwnProperty.call(extra, 'min') && typeof extra.min !== 'number') {
      return { error: `${label}.${normalizedName}: min must be a number` };
    }
  }
  for (const k of ['min', 'max', 'minLength', 'maxLength']) {
    if (Object.prototype.hasOwnProperty.call(extra, k) && typeof extra[k] !== 'number') {
      return { error: `${label}.${normalizedName}: ${k} must be a number` };
    }
  }
  return { field: { name: normalizedName, type: normalizedType, ...extra } };
}

function fieldList(fields) {
  if (Array.isArray(fields)) return fields;
  if (typeof fields === 'string') {
    const trimmed = fields.trim();
    if (!trimmed) return [];
    const lines = trimmed.includes('\n') || trimmed.includes(';')
      ? trimmed.split(/[\n;]+/).map((s) => s.trim()).filter(Boolean)
      : trimmed.replace(/^\[|\]$/g, '').split(/,\s*/).map((s) => s.trim()).filter(Boolean);
    return lines;
  }
  if (fields && typeof fields === 'object') {
    return Object.entries(fields).map(([k, v]) => {
      if (typeof v === 'string') return `${k}:${v}`;
      if (v && typeof v === 'object') return { name: k, ...v };
      return k;
    });
  }
  return [];
}

/** Normalize one collection (kebab name, camel singular, compact fields). */
export function normalizeCollection(raw, label = 'collection') {
  if (typeof raw === 'string') {
    const [head, ...rest] = raw.split('|');
    const [namePart, singularPart] = head.split(':').map((s) => s.trim());
    raw = { name: namePart, singular: singularPart || undefined, fields: rest.join('|') };
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { errors: [`${label} must be an object {name, singular, fields}; got ${Array.isArray(raw) ? 'an array' : typeof raw}`] };
  }
  const errors = [];
  const name = toKebab(raw.name ?? raw.collection ?? raw.table);
  if (!name) return { errors: [`${label}: missing name (kebab-case like "recipes" or "meal-plans")`] };
  if (!/^[a-z][a-z0-9-]*$/.test(name)) return { errors: [`${label}: collection name "${raw.name}" cannot become kebab-case`] };
  const singularRaw = raw.singular ?? raw.singularName ?? raw.itemName;
  const singular = singularRaw ? toCamel(singularRaw) : singularFrom(name);
  if (!/^[a-z][A-Za-z0-9]*$/.test(singular)) errors.push(`${name}: singular "${singularRaw}" must be a camelCase identifier (example: mealPlan)`);
  const rawFields = fieldList(raw.fields ?? raw.columns ?? raw.schema ?? raw.properties);
  if (!rawFields.length) errors.push(`${name}: fields is empty; give at least 5 fields as compact strings like "title:string"`);
  const fields = [];
  const seen = new Set();
  for (let i = 0; i < rawFields.length; i++) {
    const parsed = parseFieldInput(rawFields[i], `${name}.fields[${i}]`);
    if (parsed.error) { errors.push(parsed.error); continue; }
    if (seen.has(parsed.field.name)) { errors.push(`${name}.${parsed.field.name}: duplicate field`); continue; }
    seen.add(parsed.field.name);
    fields.push(parsed.field);
  }
  const defaults = (raw.idPrefix ?? raw.prefix ?? singular.slice(0, 3)).toString().toLowerCase();
  const idPrefix = /^[a-z0-9]+$/.test(defaults) ? defaults : singular.toLowerCase().replace(/[^a-z0-9]/g, '') || 'rec';
  const searchable = fields.filter((f) => ['string', 'email', 'phone'].includes(f.type)).map((f) => f.name).slice(0, 4);
  const sortable = fields.filter((f) => ['string', 'number', 'integer', 'date'].includes(f.type)).map((f) => f.name).slice(0, 3);
  return {
    collection: {
      name, singular, idPrefix,
      searchFields: Array.isArray(raw.searchFields) ? raw.searchFields.map(String) : searchable,
      sortFields: Array.isArray(raw.sortFields) ? raw.sortFields.map(String) : sortable,
      fields,
    },
    errors,
  };
}

export function defaultDomain(collections) {
  const primary = collections[0];
  const domain = { primary: primary.name, taxRateBps: 0 };
  const enumF = primary.fields.find((f) => f.type === 'enum' && f.name === 'status')
    || primary.fields.find((f) => f.type === 'enum');
  if (enumF) {
    domain.statusField = enumF.name;
    const transitions = {};
    enumF.values.forEach((v, i) => { transitions[v] = i < enumF.values.length - 1 ? [enumF.values[i + 1]] : []; });
    domain.transitions = transitions;
    domain.closedStatuses = [enumF.values[enumF.values.length - 1]];
    domain.overdueStatuses = [enumF.values[0]];
  } else {
    domain.transitions = {};
  }
  const cents = primary.fields.find((f) => /Cents$/.test(f.name)) || primary.fields.find((f) => f.type === 'integer');
  domain.priceField = cents ? cents.name : 'priceCents';
  if (primary.fields.some((f) => f.name === 'depositCents')) domain.depositField = 'depositCents';
  if (primary.fields.some((f) => f.name === 'discountPercent')) domain.discountField = 'discountPercent';
  return domain;
}

export function defaultCommands(collections, domain) {
  const primary = collections[0];
  const secondary = collections[1]?.name;
  const cmds = [
    { name: 'add', action: 'create', collection: primary.name, help: `Add a ${primary.singular}` },
    { name: 'list', action: 'list', collection: primary.name, help: `List ${primary.name}` },
    { name: 'show', action: 'get', collection: primary.name, help: 'Show one by id' },
    { name: 'update', action: 'update', collection: primary.name, help: 'Update fields' },
    { name: 'remove', action: 'remove', collection: primary.name, help: 'Remove by id' },
    { name: 'search', action: 'search', collection: primary.name, help: `Search ${primary.name}` },
  ];
  if (domain?.statusField) cmds.push({ name: 'transition', action: 'transition', collection: primary.name, help: 'Move to a new status' });
  if (secondary) cmds.push({ name: secondary, action: 'list', collection: secondary, help: `List ${secondary}` });
  cmds.push({ name: 'report', action: 'summary', help: 'Summary report' });
  cmds.push({ name: 'export', action: 'export', help: 'Export all data as JSON' });
  return cmds;
}

export function defaultRoutes(collections, domain) {
  const primary = collections[0];
  const routes = [
    { method: 'GET', path: '/health', action: 'health' },
    { method: 'GET', path: `/${primary.name}`, action: 'list', collection: primary.name },
    { method: 'POST', path: `/${primary.name}`, action: 'create', collection: primary.name },
    { method: 'GET', path: `/${primary.name}/search`, action: 'search', collection: primary.name },
    { method: 'GET', path: `/${primary.name}/:id`, action: 'get', collection: primary.name },
    { method: 'PATCH', path: `/${primary.name}/:id`, action: 'update', collection: primary.name },
    { method: 'DELETE', path: `/${primary.name}/:id`, action: 'remove', collection: primary.name },
  ];
  if (domain?.statusField) routes.push({ method: 'POST', path: `/${primary.name}/:id/transition`, action: 'transition', collection: primary.name });
  routes.push({ method: 'GET', path: '/reports/summary', action: 'summary' });
  return routes;
}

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
  for (const file of files || []) {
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

function cleanLayout(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out = {};
  for (const role of ['validation', 'store', 'persistence', 'search', 'domain', 'cli', 'router', 'app', 'test', 'test2', 'readme', 'package']) {
    if (typeof raw[role] === 'string' && raw[role].trim()) out[role] = raw[role].trim();
  }
  return out;
}

/**
 * Build a full spec from compact authoring input. Returns
 * { spec, errors, gate, files, report }. `errors` is empty only when the
 * schema validates; gate may still fail (too few lines) and is reported
 * as exact deficiencies for repair.
 */
export function buildSpecFromCompact(args = {}, { namedFiles = [], layout: layoutHint = {}, features: featureHint = null, targetLines: targetHint = null } = {}) {
  const source = args.spec && typeof args.spec === 'object' && !Array.isArray(args.spec) ? { ...args.spec, ...args } : args;
  if (typeof args.spec === 'string') {
    try {
      const parsed = JSON.parse(args.spec);
      return buildSpecFromCompact({ ...parsed, ...args }, { namedFiles, layout: layoutHint, features: featureHint, targetLines: targetHint });
    } catch (err) {
      return { errors: [`spec JSON did not parse: ${err.message}`] };
    }
  }
  const errors = [];
  const appIn = source.app && typeof source.app === 'object' && !Array.isArray(source.app) ? source.app : {};
  const appName = toKebab(source.app_name ?? source.appName ?? source.name ?? appIn.name);
  if (!appName) errors.push('app_name is required (kebab-case, example: recipe-box-cli)');
  const title = String(source.title ?? appIn.title ?? appName.replace(/-/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase())).trim() || appName;
  const currency = String(source.currency ?? appIn.currency ?? 'CAD').toUpperCase();
  const collectionsIn = source.collections ?? source.collectionList;
  if (!Array.isArray(collectionsIn) && !(collectionsIn && typeof collectionsIn === 'object')) {
    errors.push('collections is required: an array of 3 collection objects [{name, singular, fields:[...]}]');
  }
  let rawCols = [];
  if (Array.isArray(collectionsIn)) rawCols = collectionsIn;
  else if (collectionsIn && typeof collectionsIn === 'object') {
    rawCols = Object.entries(collectionsIn).map(([k, v]) => (v && typeof v === 'object' ? { name: k, ...v } : { name: k, fields: v }));
  }
  const collections = [];
  const names = new Set();
  for (let i = 0; i < rawCols.length; i++) {
    const norm = normalizeCollection(rawCols[i], `collections[${i}]`);
    errors.push(...(norm.errors || []));
    if (!norm.collection) continue;
    if (names.has(norm.collection.name)) { errors.push(`duplicate collection "${norm.collection.name}"`); continue; }
    names.add(norm.collection.name);
    collections.push(norm.collection);
  }
  if (collections.length && collections.length < 3) {
    errors.push(`need at least 3 collections for a 1000+ line app (got ${collections.length}); add another collection in the collections array or with add_collection`);
  }
  // Feature suite flags: explicit spec.features, the spec-step hint from the
  // plain request, or inferred from the model-authored spec itself.
  const inferred = inferFeatures({ app: { name: appName, title }, collections });
  const mergedFlags = {};
  for (const key of FEATURE_FLAGS) mergedFlags[key] = Boolean(inferred[key] || featureHint?.[key]);
  if (featureHint?.suite) mergedFlags.suite = true;
  if (source.features) {
    const explicit = normalizeFeatures(source.features);
    for (const key of FEATURE_FLAGS) if (explicit[key]) mergedFlags[key] = true;
    if (explicit.suite) mergedFlags.suite = true;
  }
  const features = normalizeFeatures(mergedFlags);
  if (featureHint?.suite || inferred.suite || source.features) features.suite = Boolean(mergedFlags.suite || inferred.suite);
  let effectiveCollections = collections;
  if (features.suite) {
    const ensured = ensureFeatureCollections(collections, features);
    effectiveCollections = ensured.collections;
  }
  const primary = effectiveCollections[0];
  const domainIn = source.domain && typeof source.domain === 'object' && !Array.isArray(source.domain) ? source.domain : {};
  const autoDomain = primary ? defaultDomain(effectiveCollections) : {};
  const domain = {
    ...autoDomain,
    ...Object.fromEntries(Object.entries(domainIn).filter(([k]) => ['primary', 'statusField', 'transitions', 'closedStatuses', 'overdueStatuses', 'priceField', 'depositField', 'discountField', 'taxRateBps'].includes(k))),
  };
  if (domain.primary && typeof domain.primary === 'string') domain.primary = toKebab(domain.primary);
  if (!domain.primary && primary) domain.primary = primary.name;
  const commands = Array.isArray(source.commands) && source.commands.length ? source.commands : (primary ? defaultCommands(effectiveCollections, domain) : []);
  const routes = Array.isArray(source.routes) && source.routes.length ? source.routes : (primary ? defaultRoutes(effectiveCollections, domain) : []);
  const layout = { ...(layoutHint || {}), ...cleanLayout(source.layout) };
  for (const role of Object.keys(layout)) {
    if (!['validation', 'store', 'persistence', 'search', 'domain', 'cli', 'router', 'app', 'test', 'test2', 'readme', 'package'].includes(role)) delete layout[role];
  }
  const spec = {
    app: { name: appName, title, currency, version: 1 },
    collections: effectiveCollections, domain, commands, routes, layout,
  };
  if (features.suite) spec.features = features;
  const schemaErrors = errors.length ? errors : validateSpec(spec);
  if (schemaErrors.length) return { spec, errors: schemaErrors };
  const resolvedTarget = Number(source.target_lines) || Number(targetHint) || 1000;
  const expanded = expandSpec(spec, { targetCodeLines: resolvedTarget });
  if (!expanded.gate.ok) {
    return { spec, errors: [], gate: expanded.gate, files: expanded.files, report: expanded.report, gateOk: false };
  }
  return { spec, errors: [], gate: expanded.gate, files: expanded.files, report: expanded.report, gateOk: true };
}

/** Format schema/gate errors as model-facing diagnostics. */
export function formatSpecProblems(result, { prefix = 'APP_SPEC_INVALID', attempt = null, max = null } = {}) {
  const attemptLine = attempt ? ` (attempt ${attempt}${max ? `/${max}` : ''})` : '';
  const errors = result.errors || [];
  if (errors.length) {
    return `${prefix}${attemptLine} — ${errors.length} error${errors.length === 1 ? '' : 's'}; nothing was written:\n` +
      errors.map((e, i) => ` ${i + 1}. ${e}`).join('\n') +
      '\nFix every error above and call app_spec again with action "author" and the corrected compact spec (app_name, title, collections with fields like "title:string", "servings:integer", "status:enum:draft|published|archived").';
  }
  const gateErrors = result.gate?.deficiencies || [];
  if (result.gate && !result.gate.ok) {
    return `SPEC_TOO_SMALL${attemptLine} — schema is valid but the generator gate rejected it; nothing was written:\n` +
      gateErrors.map((e, i) => ` ${i + 1}. ${e}`).join('\n') +
      '\nAdd real fields to the collections (5-7 fields each) or another collection, then call app_spec again with action "author".';
  }
  return '';
}

/** Short summary of an authored spec for tool results. */
export function specSummary(spec) {
  return spec.collections.map((c) => `${c.name} (${c.fields.length} fields: ${c.fields.map((f) => f.name).join(', ')})`).join('; ');
}

/** Does this prompt require the spec-authoring step? */
const NOT_SPEC_SHAPED = /\b(?:game|engine|parser|compiler|interpreter|physics|render|emulator|chess|tetris|snake)\b/i;
const CRUD_SHAPE = /\b(?:cli|api|crud|tracker|manager|ledger|inventory|notes?|bookmarks?|records?|store|database|server|app|service|system|tool|box)\b/i;

export function specStepEligible(prompt) {
  const text = String(prompt ?? '');
  if (!text.trim()) return null;
  // A prompt with an explicit DELIVERABLE:/SUCCESS CHECK: contract names its
  // own small output set (matrix, review, proof, payouts); it is not a
  // plain app-build request and must not be held behind app-spec authoring.
  if (hasDeliverableContract(text)) return null;
  if (!CRUD_SHAPE.test(text) || NOT_SPEC_SHAPED.test(text)) return null;
  // Prompts that name explicit code files keep the module-by-module
  // plan/order path (layout mapping is still available to app_spec for
  // models that choose it); the plain-request spec step owns requests
  // with no file list, like "build me a recipe box CLI with tests".
  if (/\b[\w-]+\.(?:mjs|js|cjs|ts|py)\b|\b(?:src|lib|test|tests)\/[\w./-]+/.test(text)) return null;
  const big = detectBigBuild(text);
  if (!big.needed) return null;
  return { needed: true, targetLines: big.targetLines ?? 1000, reason: big.reason };
}

/**
 * First-turn note for the spec step: teaches the one-call compact form
 * because Horde text routes only get tool signatures, not descriptions.
 */
export function initialSpecNote(prompt, { layout = {} } = {}) {
  const named = Object.keys(layout).length ? ` Use these layout paths: ${JSON.stringify(layout)}.` : '';
  const flags = featureHintForPrompt(prompt);
  const big = detectBigBuild(prompt);
  const target = big.targetLines ? ` Target: ${big.targetLines}+ lines, 20+ modules.` : '';
  const suite = flags.suite
    ? ' This request asks for the business suite: the generator expands auth, exact decimal money, inventory, invoices, payments/refunds, CSV, reports, HTTP API, audit and migrations around your collections automatically. Send 3 strong domain collections (for example stock/items, invoices, customers) with 5-7 fields each; do not try to hand-write the whole app.'
    : '';
  return `[Spec step] Before any code, author app-spec.json with the app_spec tool. Do NOT write code files or hand-write JSON yet; they are held until the spec passes. Smallest path, ONE call:\n` +
    `<tool_call>{"name":"app_spec","args":{"action":"author","app_name":"recipe-box-cli","title":"Recipe Box CLI","collections":[` +
    `{"name":"recipes","singular":"recipe","fields":["title:string","cuisine:string","servings:integer","prepMinutes:integer","instructions:string","status:enum:draft|published|archived"]},` +
    `{"name":"ingredients","singular":"ingredient","fields":["name:string","calories:integer","unit:string","category:string","wholeFood:boolean"]},` +
    `{"name":"meal-plans","singular":"mealPlan","fields":["name:string","day:date","recipeId:string","servings:integer","notes:string"]}]}}</tool_call>\n` +
    'Use your app\'s real collections/fields, 3 collections with 5-7 fields each. Field syntax: "name:type" where type is string|integer|number|boolean|enum|date|email|phone|stringArray; add :optional or :required; enum values with | (status:enum:draft|published|archived); min=, max=, minLength=, maxLength= allowed. ' +
    'app_spec validates, returns exact errors for any bad field (repair them and resend), and on success writes app-spec.json and expands the Node app + tests locally (the full requested size; never write stubs).' + target + suite + named;
}
