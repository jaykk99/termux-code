// Shared spec handling for the template generators. The model fills a
// small spec (entities, fields, routes, commands, domain rules); these
// helpers validate it locally so a bad spec bounces in milliseconds with
// a named error instead of burning a model step on broken generated code.

export const FIELD_TYPES = ['string', 'integer', 'number', 'boolean', 'enum', 'date', 'email', 'phone', 'stringArray'];
export const COMMAND_ACTIONS = ['create', 'list', 'get', 'update', 'remove', 'search', 'transition', 'lowStock', 'summary', 'export'];
export const ROUTE_ACTIONS = ['health', ...COMMAND_ACTIONS.filter((a) => a !== 'export')];
export const SPEC_TOP_KEYS = ['app', 'collections', 'domain', 'commands', 'routes', 'layout', 'features'];
const IDENT = /^[a-z][A-Za-z0-9]*$/;
const COLLECTION = /^[a-z][a-z0-9-]*$/;
const isObj = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);

export function validateSpec(spec) {
  const errors = [];
  if (!isObj(spec)) {
    return [`spec must be a JSON object with keys ${SPEC_TOP_KEYS.join(', ')}; got ${Array.isArray(spec) ? 'an array' : typeof spec}`];
  }
  const unknown = Object.keys(spec).filter((k) => !SPEC_TOP_KEYS.includes(k));
  if (unknown.length) {
    errors.push(`unknown top-level key(s) ${unknown.join(', ')} (allowed: ${SPEC_TOP_KEYS.join(', ')}); put collections under "collections" and rules under "domain"`);
  }
  if (!isObj(spec.app)) {
    errors.push('app must be an object {name, title, currency?}');
  } else {
    if (!spec.app.name || !COLLECTION.test(spec.app.name)) errors.push(`app.name "${spec.app.name ?? ''}" must be kebab-case (example: recipe-box-cli)`);
    if (!spec.app.title || typeof spec.app.title !== 'string') errors.push('app.title must be a non-empty string');
    if (spec.app.currency !== undefined && typeof spec.app.currency !== 'string') errors.push('app.currency must be a string like "CAD"');
  }
  const names = new Set();
  if (!Array.isArray(spec.collections) || !spec.collections.length) {
    errors.push('collections must be a non-empty array of collection objects [{name, singular, fields}]');
  } else {
    for (let i = 0; i < spec.collections.length; i++) {
      const col = spec.collections[i];
      if (!isObj(col)) {
        errors.push(`collections[${i}] must be an object {name, singular, fields}; got ${Array.isArray(col) ? 'an array' : typeof col}`);
        continue;
      }
      const label = col.name || `collections[${i}]`;
      if (!col.name || !COLLECTION.test(col.name)) errors.push(`collection name "${col.name ?? ''}" must be kebab-case (example: meal-plans)`);
      if (names.has(col.name)) errors.push(`duplicate collection "${col.name}"`);
      names.add(col.name);
      if (!col.singular || !IDENT.test(col.singular)) errors.push(`${label}: singular "${col.singular ?? ''}" must be a camelCase identifier (example: mealPlan)`);
      if (col.idPrefix !== undefined && (typeof col.idPrefix !== 'string' || !col.idPrefix.trim())) errors.push(`${label}: idPrefix must be a non-empty string`);
      if (col.searchFields !== undefined && !Array.isArray(col.searchFields)) errors.push(`${label}: searchFields must be an array of field names`);
      if (col.sortFields !== undefined && !Array.isArray(col.sortFields)) errors.push(`${label}: sortFields must be an array of field names`);
      const fieldNames = new Set();
      if (!Array.isArray(col.fields) || col.fields.length < 2) {
        errors.push(`${label}: fields must be an array with at least 2 field objects; got ${Array.isArray(col.fields) ? `${col.fields.length} field(s)` : typeof col.fields}`);
      } else {
        for (let j = 0; j < col.fields.length; j++) {
          const f = col.fields[j];
          if (!isObj(f)) {
            errors.push(`${label}.fields[${j}] must be an object {name, type, required}; got ${Array.isArray(f) ? 'an array' : typeof f}`);
            continue;
          }
          const fl = `${label}.${f.name ?? `fields[${j}]`}`;
          if (!f.name || !IDENT.test(f.name)) errors.push(`${fl}: field name "${f.name ?? ''}" must be camelCase (example: prepMinutes)`);
          if (fieldNames.has(f.name)) errors.push(`${fl}: duplicate field`);
          if (['id', 'createdAt', 'updatedAt', 'version'].includes(f.name)) errors.push(`${fl}: reserved field name`);
          fieldNames.add(f.name);
          if (!FIELD_TYPES.includes(f.type)) errors.push(`${fl}: unknown type "${f.type}" (one of ${FIELD_TYPES.join(', ')})`);
          if (f.required !== undefined && typeof f.required !== 'boolean') errors.push(`${fl}: required must be true or false`);
          if (f.type === 'enum' && (!Array.isArray(f.values) || f.values.length < 2)) {
            errors.push(`${fl}: enum needs 2+ values, e.g. values: ["open","closed"]`);
          } else if (f.type === 'enum' && f.default !== undefined && !f.values.includes(f.default)) {
            errors.push(`${fl}: default not in enum values (${f.values.join(', ')})`);
          }
          if (f.min !== undefined && typeof f.min !== 'number') errors.push(`${fl}: min must be a number`);
          if (f.max !== undefined && typeof f.max !== 'number') errors.push(`${fl}: max must be a number`);
          if (typeof f.min === 'number' && typeof f.max === 'number' && f.min > f.max) errors.push(`${fl}: min greater than max`);
          if (typeof f.minLength === 'number' && typeof f.maxLength === 'number' && f.minLength > f.maxLength) errors.push(`${fl}: minLength greater than maxLength`);
          if (f.pattern !== undefined) {
            if (typeof f.pattern !== 'string') errors.push(`${fl}: pattern must be a string`);
            else { try { new RegExp(f.pattern); } catch { errors.push(`${fl}: pattern is not a valid regex`); } }
          }
        }
      }
      if (Array.isArray(col.searchFields)) for (const s of col.searchFields) if (!fieldNames.has(s)) errors.push(`${label}: searchField "${s}" is not a field`);
      if (Array.isArray(col.sortFields)) for (const s of col.sortFields) if (!fieldNames.has(s) && s !== 'createdAt') errors.push(`${label}: sortField "${s}" is not a field`);
    }
  }
  if (spec.features !== undefined && !isObj(spec.features) && !Array.isArray(spec.features)) {
    errors.push('features must be an object of flags or an array of feature names');
  }
  if (spec.domain !== undefined && !isObj(spec.domain)) errors.push('domain must be an object {primary, statusField?, transitions?, ...}');
  const domain = isObj(spec.domain) ? spec.domain : {};
  const primary = domain.primary;
  if (primary && !names.has(primary)) errors.push(`domain.primary "${primary}" is not a collection (known: ${[...names].join(', ') || 'none'})`);
  if (domain.transitions !== undefined && !isObj(domain.transitions)) errors.push('domain.transitions must be an object like {"draft":["published"]}');
  if (domain.statusField !== undefined && typeof domain.statusField !== 'string') errors.push('domain.statusField must be a field name string');
  if (!Array.isArray(spec.routes) && spec.routes !== undefined) errors.push('routes must be an array of route objects [{method,path,action,collection?}]');
  for (let i = 0; i < (Array.isArray(spec.routes) ? spec.routes.length : 0); i++) {
    const route = spec.routes[i];
    if (!isObj(route)) { errors.push(`routes[${i}] must be an object {method,path,action}`); continue; }
    if (!['GET', 'POST', 'PATCH', 'PUT', 'DELETE'].includes(route.method)) errors.push(`route ${route.method} ${route.path}: bad method (use GET, POST, PATCH, PUT or DELETE)`);
    if (!String(route.path || '').startsWith('/')) errors.push(`route path "${route.path}" must start with /`);
    if (!ROUTE_ACTIONS.includes(route.action)) errors.push(`route ${route.method} ${route.path}: action "${route.action}" must be one of ${ROUTE_ACTIONS.join(', ')}`);
    if (route.collection && !names.has(route.collection)) errors.push(`route ${route.path}: unknown collection "${route.collection}"`);
  }
  const cmdNames = new Set();
  if (!Array.isArray(spec.commands) && spec.commands !== undefined) errors.push('commands must be an array of command objects [{name, action, collection?, help?}]');
  for (let i = 0; i < (Array.isArray(spec.commands) ? spec.commands.length : 0); i++) {
    const cmd = spec.commands[i];
    if (!isObj(cmd)) { errors.push(`commands[${i}] must be an object {name,action}`); continue; }
    if (!cmd.name || typeof cmd.name !== 'string') errors.push(`commands[${i}]: name must be a non-empty string`);
    if (cmdNames.has(cmd.name)) errors.push(`duplicate command "${cmd.name}"`);
    cmdNames.add(cmd.name);
    if (!COMMAND_ACTIONS.includes(cmd.action)) errors.push(`command ${cmd.name}: action "${cmd.action}" must be one of ${COMMAND_ACTIONS.join(', ')}`);
    if (cmd.collection && !names.has(cmd.collection)) errors.push(`command ${cmd.name}: unknown collection "${cmd.collection}"`);
  }
  const transitions = isObj(domain.transitions) ? domain.transitions : {};
  const primaryCol = Array.isArray(spec.collections) ? spec.collections.find((c) => isObj(c) && c.name === primary) : null;
  const statusField = primaryCol && Array.isArray(primaryCol.fields)
    ? primaryCol.fields.find((f) => isObj(f) && f.name === domain.statusField) : null;
  if (statusField?.type === 'enum') {
    for (const [from, tos] of Object.entries(transitions)) {
      if (!statusField.values.includes(from)) errors.push(`transition from unknown status "${from}"`);
      if (!Array.isArray(tos)) { errors.push(`transition "${from}" must map to an array of statuses`); continue; }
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
