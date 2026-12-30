// RFC 4180 CSV parser/serializer plus schema-aware import and export.
import { COLLECTIONS } from './store.mjs';
import { FIELD_SCHEMAS, validateRecord } from './validation.mjs';
import { CsvError } from './errors.mjs';
import { applyFilters } from './query.mjs';
import { recordAudit } from './audit.mjs';

function escapeCell(value) {
  if (value === undefined || value === null) return '';
  const text = Array.isArray(value) ? value.join(';') : String(value);
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

export function stringifyCsv(rows, columns) {
  const list = Array.isArray(rows) ? rows : [];
  const cols = columns || (list.length ? Object.keys(list[0]) : []);
  const lines = [cols.map(escapeCell).join(',')];
  for (const row of list) {
    lines.push(cols.map((column) => escapeCell(row?.[column])).join(','));
  }
  return lines.join('\r\n') + '\r\n';
}

export function parseCsvText(text) {
  const source = String(text ?? '').replace(/^\ufeff/, '');
  const rows = [];
  let row = [];
  let cell = '';
  let quoted = false;
  for (let index = 0; index < source.length; index += 1) {
    const char = source[index];
    if (quoted) {
      if (char === '"' && source[index + 1] === '"') { cell += '"'; index += 1; }
      else if (char === '"') quoted = false;
      else cell += char;
    } else if (char === '"') { quoted = true; }
    else if (char === ',') { row.push(cell); cell = ''; }
    else if (char === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; }
    else if (char !== '\r') cell += char;
  }
  if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
  if (quoted) throw new CsvError('CSV has an unclosed quoted cell');
  return rows.filter((cells) => cells.some((value) => value !== ''));
}

export function parseCsvRecords(text) {
  const table = parseCsvText(text);
  if (!table.length) return { header: [], rows: [] };
  const header = table[0].map((name) => name.trim());
  if (new Set(header).size !== header.length) throw new CsvError('CSV header has duplicate column names');
  const rows = table.slice(1).map((cells, index) => {
    const row = {};
    header.forEach((name, position) => { row[name] = cells[position] === undefined ? '' : cells[position]; });
    row.__row = index + 2;
    return row;
  });
  return { header, rows };
}

function coerceCell(fieldSpec, raw) {
  const text = String(raw ?? '').trim();
  if (text === '') return undefined;
  switch (fieldSpec.type) {
    case 'integer': {
      const value = Number(text);
      if (!Number.isInteger(value)) throw new CsvError(`expected a whole number, got "${text}"`);
      return value;
    }
    case 'number': {
      const value = Number(text);
      if (!Number.isFinite(value)) throw new CsvError(`expected a number, got "${text}"`);
      return value;
    }
    case 'boolean':
      if (/^(?:true|yes|1)$/i.test(text)) return true;
      if (/^(?:false|no|0)$/i.test(text)) return false;
      throw new CsvError(`expected true or false, got "${text}"`);
    case 'stringArray':
      return text.split(/[;|]/).map((item) => item.trim()).filter(Boolean);
    default:
      return text;
  }
}

export function csvTemplate(collectionName) {
  const schema = FIELD_SCHEMAS[collectionName];
  if (!schema) throw new CsvError(`unknown collection: ${collectionName}`);
  return ['id', ...Object.keys(schema)].join(',') + '\r\n';
}

export function exportCollectionCsv(store, collectionName, { fields, filters = {} } = {}) {
  const schema = FIELD_SCHEMAS[collectionName];
  if (!schema) throw new CsvError(`unknown collection: ${collectionName}; known: ${Object.keys(FIELD_SCHEMAS).join(', ')}`);
  const rows = applyFilters(store.collection(collectionName).all(), filters);
  const columns = Array.isArray(fields) && fields.length ? fields : ['id', ...Object.keys(schema)];
  for (const column of columns) {
    if (column !== 'id' && !(column in schema)) throw new CsvError(`unknown field ${column} for ${collectionName}`);
  }
  const sorted = [...rows].sort((a, b) => String(a.id).localeCompare(String(b.id)));
  return { collection: collectionName, rows: sorted.length, columns, csv: stringifyCsv(sorted, columns) };
}

export function exportAllCsv(store, { collections } = {}) {
  const names = Array.isArray(collections) && collections.length ? collections : Object.keys(FIELD_SCHEMAS);
  const files = {};
  const summary = {};
  for (const name of names) {
    const exported = exportCollectionCsv(store, name);
    files[name] = exported.csv;
    summary[name] = exported.rows;
  }
  return { collections: names, summary, files };
}

export function importCollectionCsv(store, collectionName, csvText, { keyField, mode = 'insert', dryRun = false, actorId = 'system' } = {}) {
  const schema = FIELD_SCHEMAS[collectionName];
  if (!schema) throw new CsvError(`unknown collection: ${collectionName}; known: ${Object.keys(FIELD_SCHEMAS).join(', ')}`);
  const config = COLLECTIONS[collectionName];
  if (!config) throw new CsvError(`collection has no store config: ${collectionName}`);
  if (!['insert', 'upsert'].includes(mode)) throw new CsvError('import mode must be insert or upsert');
  if (mode === 'upsert' && !keyField) throw new CsvError('upsert mode needs keyField');
  if (keyField && !(keyField in schema)) throw new CsvError(`unknown keyField ${keyField} for ${collectionName}`);
  const { header, rows } = parseCsvRecords(csvText);
  if (!header.length) throw new CsvError('CSV is empty');
  const unknown = header.filter((name) => !(name in schema));
  if (unknown.length) throw new CsvError(`CSV has unknown columns for ${collectionName}: ${unknown.join(', ')}`);
  const collection = store.collection(collectionName);
  const result = { collection: collectionName, total: rows.length, imported: 0, updated: 0, skipped: 0, errors: [], ids: [] };
  for (const raw of rows) {
    try {
      const input = {};
      for (const [fieldName, fieldSpec] of Object.entries(schema)) {
        if (!(fieldName in raw)) continue;
        const value = coerceCell(fieldSpec, raw[fieldName]);
        if (value !== undefined) input[fieldName] = value;
      }
      const validated = validateRecord(collectionName, config.singular, input);
      let stored;
      if (mode === 'upsert') {
        const existing = collection.findBy(keyField, validated[keyField])[0];
        if (existing) {
          stored = collection.update(existing.id, validated, existing.version);
          if (!dryRun) result.updated += 1;
        } else {
          stored = dryRun ? { ...validated, id: 'dry-run' } : collection.insert(validated);
          if (!dryRun) result.imported += 1;
        }
      } else {
        stored = dryRun ? { ...validated, id: 'dry-run' } : collection.insert(validated);
        if (!dryRun) result.imported += 1;
      }
      if (!dryRun) result.ids.push(stored.id);
    } catch (error) {
      result.skipped += 1;
      result.errors.push({ row: raw.__row, message: error.message });
    }
  }
  if (!dryRun && (result.imported > 0 || result.updated > 0)) {
    recordAudit(store, {
      actorId,
      action: 'csv.import',
      entity: collectionName,
      detail: `imported=${result.imported} updated=${result.updated} skipped=${result.skipped}`,
    });
  }
  result.ok = result.errors.length === 0;
  return result;
}

export function collectionNamesForCsv() {
  return Object.keys(FIELD_SCHEMAS);
}
