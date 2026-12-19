import { cap, js, header } from './spec-util.mjs';

// Validation generator, data-driven: the spec becomes a schema table
// (one line per field) plus one generic engine that checks by type.
// First cut emitted one validator function per field; the padding
// checker rejected it (29% exact / 81% structural duplicates), and
// rightly: a table + engine is the real design, and adding a field
// to the spec costs one table line, not a copied function.

function schemaTable(spec) {
  if (spec.features?.suite) {
    return `import { readFileSync } from 'node:fs';\n` +
      `const FIELD_SCHEMA_TEXT = JSON.parse(readFileSync(new URL('./field-schemas.json', import.meta.url), 'utf8'));\n` +
      `function parseFieldSchema(fields) {\n` +
      `  const schema = {};\n` +
      `  for (const field of fields) schema[field.name] = field;\n` +
      `  return schema;\n` +
      `}\n` +
      `export const FIELD_SCHEMAS = {};\n` +
      `for (const [name, fields] of Object.entries(FIELD_SCHEMA_TEXT)) {\n` +
      `  FIELD_SCHEMAS[name] = parseFieldSchema(fields);\n` +
      `}`;
  }
  const cols = spec.collections.map((col) => {
    const fields = col.fields.map((f) => `    ${f.name}: ${js(f)},`).join('\n');
    return `  ${js(col.name)}: {\n${fields}\n  },`;
  }).join('\n');
  return `export const FIELD_SCHEMAS = {\n${cols}\n};`;
}

export function generateValidation(spec) {
  const primary = spec.collections.find((c) => c.name === spec.domain?.primary);
  let cross = '';
  if (primary) {
    const has = (n) => primary.fields.some((f) => f.name === n);
    const rules = [];
    if (has(spec.domain.priceField) && has(spec.domain.depositField)) {
      rules.push(`  if ((record.${spec.domain.depositField} || 0) > (record.${spec.domain.priceField} || 0)) {
    errors.push('${spec.domain.depositField} cannot exceed ${spec.domain.priceField}');
  }`);
    }
    if (has('scheduledDate') && has('dueDate')) {
      rules.push(`  if (record.scheduledDate && record.dueDate && record.dueDate < record.scheduledDate) {
    errors.push('dueDate cannot be before scheduledDate');
  }`);
    }
    if (has('estimatedHours') && has('crewSize')) {
      rules.push(`  if (record.estimatedHours && record.crewSize && record.estimatedHours / record.crewSize > 80) {
    errors.push('estimatedHours per crew member looks unrealistic (over 80)');
  }`);
    }
    // Always emitted: gen-domain imports it unconditionally. With no
    // domain-specific rules it still checks timestamp ordering.
    if (!rules.length) {
      rules.push(`  if (record.createdAt && record.updatedAt && record.updatedAt < record.createdAt) {
    errors.push('updatedAt cannot be before createdAt');
  }`);
    }
    cross = `\nexport function validate${cap(primary.singular)}CrossField(record) {
  const errors = [];
${rules.join('\n')}
  assertValid(errors);
  return record;
}\n`;
  }
  return `${header(spec, 'validation')}
export class ValidationError extends Error {
  constructor(errors) {
    super('validation failed: ' + errors.join('; '));
    this.name = 'ValidationError';
    this.errors = errors;
    this.status = 422;
  }
}
export function assertValid(errors) {
  if (errors.length) throw new ValidationError(errors);
}
${schemaTable(spec)}

function fail(errors, label, message) {
  errors.push(label + ' ' + message);
  return undefined;
}
export function validateFieldValue(label, spec, value, errors) {
  if (value === undefined || value === null || value === '') {
    if (spec.required) return fail(errors, label, 'is required');
    return undefined;
  }
  switch (spec.type) {
    case 'string': {
      if (typeof value !== 'string') return fail(errors, label, 'must be a string');
      const cleaned = value.trim();
      if (spec.minLength && cleaned.length < spec.minLength) {
        fail(errors, label, 'must be at least ' + spec.minLength + ' characters');
      }
      if (spec.maxLength && cleaned.length > spec.maxLength) {
        fail(errors, label, 'must be at most ' + spec.maxLength + ' characters');
      }
      if (spec.pattern && !new RegExp(spec.pattern).test(cleaned)) {
        fail(errors, label, 'must match pattern ' + spec.pattern);
      }
      return label.endsWith('.sku') ? cleaned.toUpperCase() : cleaned;
    }
    case 'integer':
    case 'number': {
      const num = typeof value === 'string' && value.trim() !== '' ? Number(value) : value;
      const whole = spec.type === 'integer';
      if (typeof num !== 'number' || !Number.isFinite(num) || (whole && !Number.isInteger(num))) {
        return fail(errors, label, whole ? 'must be a whole number' : 'must be a number');
      }
      if (spec.min !== undefined && num < spec.min) fail(errors, label, 'must be at least ' + spec.min);
      if (spec.max !== undefined && num > spec.max) fail(errors, label, 'must be at most ' + spec.max);
      return whole ? num : Math.round(num * 100) / 100;
    }
    case 'boolean': {
      if (value === 'true' || value === 'yes' || value === 1) return true;
      if (value === 'false' || value === 'no' || value === 0) return false;
      if (typeof value !== 'boolean') return fail(errors, label, 'must be true or false');
      return value;
    }
    case 'enum': {
      const normalized = typeof value === 'string'
        ? value.trim().toLowerCase().replace(/[\\s-]+/g, '_') : value;
      if (!spec.values.includes(normalized)) {
        return fail(errors, label, 'must be one of ' + spec.values.join(', '));
      }
      return normalized;
    }
    case 'date': {
      const text = typeof value === 'string' ? value.trim() : '';
      if (!/^\\d{4}-\\d{2}-\\d{2}$/.test(text)) {
        return fail(errors, label, 'must be a YYYY-MM-DD date');
      }
      const parsed = new Date(text + 'T00:00:00Z');
      if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== text) {
        return fail(errors, label, 'is not a real calendar date');
      }
      return text;
    }
    case 'email': {
      if (typeof value !== 'string') return fail(errors, label, 'must be an email address');
      const cleaned = value.trim().toLowerCase();
      if (!/^[^@\\s]+@[^@\\s]+\\.[^@\\s]{2,}$/.test(cleaned)) {
        fail(errors, label, 'must look like name@example.com');
      }
      if (cleaned.length > 254) fail(errors, label, 'is too long for an email address');
      return cleaned;
    }
    case 'phone': {
      if (typeof value !== 'string' && typeof value !== 'number') {
        return fail(errors, label, 'must be a phone number');
      }
      const digits = String(value).replace(/[^0-9+]/g, '');
      const digitCount = digits.replace('+', '').length;
      if (digitCount < 7 || digitCount > 15) fail(errors, label, 'must have 7 to 15 digits');
      return digits;
    }
    case 'stringArray': {
      const items = Array.isArray(value) ? value : String(value).split(',');
      const cleaned = items.map((item) => String(item).trim().toLowerCase()).filter(Boolean);
      if (spec.maxItems && cleaned.length > spec.maxItems) {
        fail(errors, label, 'allows at most ' + spec.maxItems + ' items');
      }
      if (spec.maxItemLength && cleaned.some((item) => item.length > spec.maxItemLength)) {
        fail(errors, label, 'items must be at most ' + spec.maxItemLength + ' characters');
      }
      return [...new Set(cleaned)];
    }
    default:
      return fail(errors, label, 'has unknown type ' + spec.type);
  }
}
export function validateRecord(collectionName, singular, input, { partial = false } = {}) {
  const schema = FIELD_SCHEMAS[collectionName];
  if (!schema) throw new ValidationError(['unknown collection ' + collectionName]);
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new ValidationError([singular + ' must be an object']);
  }
  const errors = [];
  const record = {};
  for (const key of Object.keys(input)) {
    if (!(key in schema)) errors.push(singular + '.' + key + ' is not a known field');
  }
  for (const [field, fieldSpec] of Object.entries(schema)) {
    if (partial && !(field in input)) continue;
    const raw = !partial && input[field] === undefined ? fieldSpec.default : input[field];
    const value = validateFieldValue(singular + '.' + field, fieldSpec, raw, errors);
    if (value !== undefined) record[field] = value;
  }
  assertValid(errors);
  return record;
}
${cross}`;
}
