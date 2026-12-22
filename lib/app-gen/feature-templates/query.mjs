// Collection query helpers: filters, sort, pagination, grouping and joins.
import { ConflictError } from './store.mjs';

export function parseRangeValue(text) {
  const raw = String(text ?? '').trim();
  if (raw.startsWith('>=')) return { op: 'gte', value: raw.slice(2) };
  if (raw.startsWith('<=')) return { op: 'lte', value: raw.slice(2) };
  if (raw.startsWith('!=')) return { op: 'ne', value: raw.slice(2) };
  if (raw.startsWith('>')) return { op: 'gt', value: raw.slice(1) };
  if (raw.startsWith('<')) return { op: 'lt', value: raw.slice(1) };
  if (raw.includes('..')) {
    const [from, to] = raw.split('..');
    return { op: 'between', from, to };
  }
  return { op: 'eq', value: raw };
}

function compareValues(left, right) {
  const a = left === undefined || left === null ? '' : left;
  const b = right === undefined || right === null ? '' : right;
  if (typeof a === 'number' && typeof b === 'number') return a - b;
  return String(a) < String(b) ? -1 : (String(a) > String(b) ? 1 : 0);
}

export function matchesFilter(record, field, expression) {
  const value = record?.[field];
  const parsed = typeof expression === 'object' && expression
    ? expression
    : parseRangeValue(expression);
  const expected = parsed.value;
  switch (parsed.op) {
    case 'eq':
      if (Array.isArray(value)) return value.includes(expected);
      if (typeof value === 'boolean') return String(value) === String(expected).toLowerCase();
      return String(value ?? '').toLowerCase() === String(expected ?? '').toLowerCase();
    case 'ne':
      return String(value ?? '').toLowerCase() !== String(expected ?? '').toLowerCase();
    case 'gt': return compareValues(value, expected) > 0;
    case 'lt': return compareValues(value, expected) < 0;
    case 'gte': return compareValues(value, expected) >= 0;
    case 'lte': return compareValues(value, expected) <= 0;
    case 'between': {
      const lowOk = parsed.from === undefined || parsed.from === '' || compareValues(value, parsed.from) >= 0;
      const highOk = parsed.to === undefined || parsed.to === '' || compareValues(value, parsed.to) <= 0;
      return lowOk && highOk;
    }
    case 'contains': return String(value ?? '').toLowerCase().includes(String(expected ?? '').toLowerCase());
    default: throw new ConflictError('unknown filter operator ' + parsed.op);
  }
}

export function applyFilters(rows, filters = {}) {
  const entries = Object.entries(filters).filter(([, value]) => value !== undefined && value !== null && value !== '');
  if (!entries.length) return [...rows];
  return rows.filter((record) => entries.every(([field, expression]) => matchesFilter(record, field, expression)));
}

export function sortRecords(rows, { sortBy = 'createdAt', direction = 'asc' } = {}) {
  const sign = String(direction).toLowerCase() === 'desc' ? -1 : 1;
  return [...rows].sort((a, b) => {
    const cmp = compareValues(a[sortBy], b[sortBy]);
    if (cmp === 0) return String(a.id ?? '').localeCompare(String(b.id ?? ''));
    return cmp * sign;
  });
}

export function paginateRecords(rows, { limit = 50, offset = 0 } = {}) {
  const safeLimit = Math.max(1, Math.min(Number(limit) || 50, 1000));
  const safeOffset = Math.max(0, Number(offset) || 0);
  const page = rows.slice(safeOffset, safeOffset + safeLimit);
  return { rows: page, total: rows.length, limit: safeLimit, offset: safeOffset, hasMore: safeOffset + page.length < rows.length };
}

export function groupRows(rows, keyFn) {
  const groups = new Map();
  for (const row of rows) {
    const key = keyFn(row);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(row);
  }
  return groups;
}

export function groupCount(rows, keyFn) {
  const groups = groupRows(rows, keyFn);
  return Object.fromEntries([...groups.entries()].map(([key, list]) => [key, list.length]));
}

export function groupSumCents(rows, keyFn, valueFn) {
  const totals = new Map();
  for (const row of rows) {
    const key = keyFn(row);
    const value = Number(valueFn(row)) || 0;
    if (!Number.isSafeInteger(value)) throw new ConflictError('group sum requires integer cents');
    totals.set(key, (totals.get(key) || 0) + value);
  }
  return Object.fromEntries([...totals.entries()]);
}

export function indexBy(rows, keyField) {
  const map = new Map();
  for (const row of rows) map.set(row[keyField], row);
  return map;
}

export function joinByKey(leftRows, rightRows, leftKey, rightKey, asField) {
  const index = new Map();
  for (const row of rightRows) {
    const key = row[rightKey];
    if (!index.has(key)) index.set(key, []);
    index.get(key).push(row);
  }
  return leftRows.map((row) => ({ ...row, [asField]: index.get(row[leftKey]) || [] }));
}

export function uniqueValues(rows, field) {
  const set = new Set();
  for (const row of rows) {
    const value = row[field];
    if (Array.isArray(value)) value.forEach((item) => set.add(item));
    else if (value !== undefined && value !== null) set.add(value);
  }
  return [...set].sort((a, b) => compareValues(a, b));
}

export function parseDateWindow(query = {}, { field = 'issueDate' } = {}) {
  const from = query.from || '';
  const to = query.to || '';
  const filter = (row) => {
    const value = row[field];
    if (!value) return !from && !to;
    if (from && String(value) < String(from)) return false;
    if (to && String(value) > String(to)) return false;
    return true;
  };
  return { from, to, field, filter };
}

export function queryCollection(collection, options = {}) {
  const { filters = {}, sortBy, direction, limit, offset, queryText = '', searchFields = [] } = options;
  let rows = collection.all();
  rows = applyFilters(rows, filters);
  const term = String(queryText).trim().toLowerCase();
  if (term) {
    const words = term.split(/\s+/).filter(Boolean);
    rows = rows.filter((row) => words.every((word) =>
      searchFields.some((field) => String(row[field] ?? '').toLowerCase().includes(word))));
  }
  const sorted = sortRecords(rows, { sortBy: sortBy || 'createdAt', direction });
  return paginateRecords(sorted, { limit, offset });
}
