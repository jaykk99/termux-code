// Shared spec handling for the template generators. The model fills a
// small spec (entities, fields, routes, commands, domain rules); these
// helpers validate it locally so a bad spec bounces in milliseconds with
// a named error instead of burning a model step on broken generated code.

export const FIELD_TYPES = ['string', 'integer', 'number', 'boolean', 'enum', 'date', 'email', 'phone', 'stringArray'];
const IDENT = /^[a-z][A-Za-z0-9]*$/;
const COLLECTION = /^[a-z][a-z0-9-]*$/;

export function validateSpec(spec) {
  const errors = [];
  if (!spec || typeof spec !== 'object') return ['spec must be a JSON object'];
  if (!spec.app?.name || !COLLECTION.test(spec.app.name)) errors.push('app.name must be kebab-case');
  if (!Array.isArray(spec.collections) || !spec.collections.length) errors.push('collections must be a non-empty array');
  const names = new Set();
  for (const col of spec.collections || []) {
    if (!COLLECTION.test(col.name || '')) errors.push(`collection name "${col.name}" must be kebab-case`);
    if (names.has(col.name)) errors.push(`duplicate collection "${col.name}"`);
    names.add(col.name);
    if (!IDENT.test(col.singular || '')) errors.push(`${col.name}: singular must be a camelCase identifier`);
    if (!Array.isArray(col.fields) || col.fields.length < 2) errors.push(`${col.name}: needs at least 2 fields`);
    const fieldNames = new Set();
    for (const f of col.fields || []) {
      if (!IDENT.test(f.name || '')) errors.push(`${col.name}.${f.name}: field name must be camelCase`);
      if (fieldNames.has(f.name)) errors.push(`${col.name}.${f.name}: duplicate field`);
      if (['id', 'createdAt', 'updatedAt', 'version'].includes(f.name)) errors.push(`${col.name}.${f.name}: reserved field name`);
      fieldNames.add(f.name);
      if (!FIELD_TYPES.includes(f.type)) errors.push(`${col.name}.${f.name}: unknown type "${f.type}" (one of ${FIELD_TYPES.join(', ')})`);
      if (f.type === 'enum' && (!Array.isArray(f.values) || f.values.length < 2)) errors.push(`${col.name}.${f.name}: enum needs 2+ values`);
      if (f.default !== undefined && f.type === 'enum' && !f.values.includes(f.default)) errors.push(`${col.name}.${f.name}: default not in enum values`);
      if (f.min !== undefined && f.max !== undefined && f.min > f.max) errors.push(`${col.name}.${f.name}: min greater than max`);
      if (f.minLength !== undefined && f.maxLength !== undefined && f.minLength > f.maxLength) errors.push(`${col.name}.${f.name}: minLength greater than maxLength`);
      if (f.pattern) { try { new RegExp(f.pattern); } catch { errors.push(`${col.name}.${f.name}: pattern is not a valid regex`); } }
    }
    for (const s of col.searchFields || []) if (!fieldNames.has(s)) errors.push(`${col.name}: searchField "${s}" is not a field`);
    for (const s of col.sortFields || []) if (!fieldNames.has(s) && s !== 'createdAt') errors.push(`${col.name}: sortField "${s}" is not a field`);
  }
  const primary = spec.domain?.primary;
  if (primary && !names.has(primary)) errors.push(`domain.primary "${primary}" is not a collection`);
  for (const route of spec.routes || []) {
    if (!['GET', 'POST', 'PATCH', 'PUT', 'DELETE'].includes(route.method)) errors.push(`route ${route.method} ${route.path}: bad method`);
    if (!String(route.path || '').startsWith('/')) errors.push(`route path "${route.path}" must start with /`);
    if (route.collection && !names.has(route.collection)) errors.push(`route ${route.path}: unknown collection "${route.collection}"`);
  }
  const cmdNames = new Set();
  for (const cmd of spec.commands || []) {
    if (cmdNames.has(cmd.name)) errors.push(`duplicate command "${cmd.name}"`);
    cmdNames.add(cmd.name);
    if (cmd.collection && !names.has(cmd.collection)) errors.push(`command ${cmd.name}: unknown collection "${cmd.collection}"`);
  }
  const transitions = spec.domain?.transitions || {};
  const primaryCol = (spec.collections || []).find((c) => c.name === primary);
  const statusField = primaryCol?.fields.find((f) => f.name === spec.domain?.statusField);
  if (statusField?.type === 'enum') {
    for (const [from, tos] of Object.entries(transitions)) {
      if (!statusField.values.includes(from)) errors.push(`transition from unknown status "${from}"`);
      for (const to of tos) if (!statusField.values.includes(to)) errors.push(`transition to unknown status "${to}"`);
    }
  }
  return errors;
}

export const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);
/** JS identifier stem for a kebab-case collection name (meal-plans -> mealPlans). */
export const cid = (name) => String(name).replace(/-([a-z0-9])/g, (_, c) => c.toUpperCase());
export const js = (v) => JSON.stringify(v);
export const collectionByName = (spec, name) => spec.collections.find((c) => c.name === name);
export const header = (spec, what) =>
  `// ${spec.app.title} - ${what}. Generated from spec by termux-code templates;\n` +
  `// edit the spec or the domain module, not this file by hand.\n`;
