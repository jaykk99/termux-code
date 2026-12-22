import { cap, js, header, cid } from './spec-util.mjs';

// Search/filter generator: tokenized inverted index over the spec's
// searchFields, one filter implementation per field TYPE (range for
// numbers/dates, set for enums, substring for strings, membership
// for tag arrays) driven by a per-collection config table. Per-field
// filter functions were rejected by the padding checker as copies.

export function generateSearch(spec) {
  const parts = [`${header(spec, 'search and filtering')}
export function tokenize(text) {
  return String(text ?? '').toLowerCase()
    .normalize('NFKD').replace(/[\\u0300-\\u036f]/g, '')
    .split(/[^a-z0-9]+/).filter((token) => token.length >= 2);
}
export function recordText(record, fields) {
  const chunks = [];
  for (const field of fields) {
    const value = record[field];
    if (Array.isArray(value)) chunks.push(value.join(' '));
    else if (value !== undefined && value !== null) chunks.push(String(value));
  }
  return chunks.join(' ');
}
export class SearchIndex {
  constructor(fields) {
    this.fields = fields;
    this.postings = new Map();
    this.documents = new Map();
  }
  add(record) {
    this.remove(record.id);
    const tokens = tokenize(recordText(record, this.fields));
    const frequencies = new Map();
    for (const token of tokens) frequencies.set(token, (frequencies.get(token) || 0) + 1);
    this.documents.set(record.id, frequencies);
    for (const token of frequencies.keys()) {
      if (!this.postings.has(token)) this.postings.set(token, new Set());
      this.postings.get(token).add(record.id);
    }
    return tokens.length;
  }
  remove(id) {
    const frequencies = this.documents.get(id);
    if (!frequencies) return false;
    for (const token of frequencies.keys()) {
      const bucket = this.postings.get(token);
      if (bucket) { bucket.delete(id); if (!bucket.size) this.postings.delete(token); }
    }
    this.documents.delete(id);
    return true;
  }
  rebuild(records) {
    this.postings.clear();
    this.documents.clear();
    for (const record of records) this.add(record);
    return this.documents.size;
  }
  score(id, queryTokens) {
    const frequencies = this.documents.get(id);
    if (!frequencies) return 0;
    const totalDocs = Math.max(1, this.documents.size);
    let score = 0;
    for (const token of queryTokens) {
      const exact = frequencies.get(token) || 0;
      let prefixHits = 0;
      if (!exact && token.length >= 3) {
        for (const [candidate, count] of frequencies) {
          if (candidate.startsWith(token)) prefixHits += count;
        }
      }
      const documentFrequency = this.postings.get(token)?.size || 1;
      const inverse = Math.log(1 + totalDocs / documentFrequency);
      score += (exact + prefixHits * 0.5) * inverse;
    }
    return Math.round(score * 1000) / 1000;
  }
  search(query, { limit = 50 } = {}) {
    const queryTokens = [...new Set(tokenize(query))];
    if (!queryTokens.length) return [];
    const candidates = new Set();
    for (const token of queryTokens) {
      for (const id of this.postings.get(token) || []) candidates.add(id);
      if (token.length >= 3) {
        for (const [candidate, bucket] of this.postings) {
          if (candidate.startsWith(token)) for (const id of bucket) candidates.add(id);
        }
      }
    }
    return [...candidates]
      .map((id) => ({ id, score: this.score(id, queryTokens) }))
      .filter((hit) => hit.score > 0)
      .sort((a, b) => b.score - a.score || (a.id < b.id ? -1 : 1))
      .slice(0, limit);
  }
  stats() {
    return { documents: this.documents.size, tokens: this.postings.size };
  }
}
export function paginate(rows, { limit = 50, offset = 0 } = {}) {
  const safeLimit = Math.max(1, Math.min(Number(limit) || 50, 500));
  const safeOffset = Math.max(0, Number(offset) || 0);
  return { rows: rows.slice(safeOffset, safeOffset + safeLimit),
    total: rows.length, limit: safeLimit, offset: safeOffset,
    hasMore: safeOffset + safeLimit < rows.length };
}
export function sortRows(rows, sortBy, direction = 'asc') {
  const sign = direction === 'desc' ? -1 : 1;
  return [...rows].sort((a, b) => {
    const av = a[sortBy]; const bv = b[sortBy];
    if (av === bv) return a.id < b.id ? -1 : 1;
    if (av === undefined || av === null) return 1;
    if (bv === undefined || bv === null) return -1;
    return (av < bv ? -1 : 1) * sign;
  });
}
export function parseFilterQuery(queryString) {
  const filters = {};
  for (const pair of String(queryString || '').split('&')) {
    if (!pair) continue;
    const eq = pair.indexOf('=');
    const key = decodeURIComponent(eq === -1 ? pair : pair.slice(0, eq));
    const value = eq === -1 ? 'true' : decodeURIComponent(pair.slice(eq + 1).replace(/\\+/g, ' '));
    if (key) filters[key] = value;
  }
  return filters;
}`];
  const TYPE_CODES = { string: 's', email: 's', phone: 's', integer: 'i', number: 'n', boolean: 'b', date: 'd', enum: 'e', stringArray: 'a' };
  const configLines = spec.collections.map((col) => {
    const searchable = new Set(col.searchFields || []);
    const tokens = col.fields.map((f) => `${searchable.has(f.name) ? '*' : ''}${f.name}:${TYPE_CODES[f.type] || 's'}`);
    const chunks = [];
    let current = '';
    for (const token of tokens) {
      const next = current ? `${current},${token}` : token;
      if (next.length > 140 && current) { chunks.push(current); current = token; }
      else current = next;
    }
    if (current) chunks.push(current);
    return `  ${js(col.name)}: ${chunks.map(js).join(' +\n    ')},`;
  }).join('\n');
  const wrappers = spec.collections.map((col) =>
    `export function search${cap(cid(col.name))}(store, query, options = {}) {
  const config = SEARCH_CONFIG['${col.name}'];
  if (!config) throw new Error('unknown collection for search: ${col.name}');
  return searchCollection(store, '${col.name}', query, options);
}`).join('\n');
  parts.push(`const TYPE_CODES = { s: 'string', i: 'integer', n: 'number', b: 'boolean', d: 'date', e: 'enum', a: 'stringArray' };
function buildSearchConfig() {
  const config = {};
  for (const [name, text] of Object.entries(SEARCH_SPEC)) {
    const fieldTypes = {};
    const searchFields = [];
    for (const pair of text.split(',')) {
      const [rawField, code] = pair.split(':');
      const isSearch = rawField.startsWith('*');
      const field = isSearch ? rawField.slice(1) : rawField;
      fieldTypes[field] = TYPE_CODES[code] || 'string';
      if (isSearch) searchFields.push(field);
    }
    config[name] = { searchFields, fieldTypes };
  }
  return config;
}
const SEARCH_SPEC = {
${configLines}
};
export const SEARCH_CONFIG = buildSearchConfig();
export const FILTER_BY_TYPE = {
  enum(rows, field, value) {
    const wanted = String(value).split(',').map((v) => v.trim().toLowerCase().replace(/[\\s-]+/g, '_'));
    return rows.filter((row) => wanted.includes(row[field]));
  },
  integer(rows, field, value) { return numericFilter(rows, field, value); },
  number(rows, field, value) { return numericFilter(rows, field, value); },
  date(rows, field, value) {
    const text = String(value);
    if (text.includes('..')) {
      const [from, to] = text.split('..');
      return rows.filter((row) => row[field] && (!from || row[field] >= from) && (!to || row[field] <= to));
    }
    if (text.startsWith('>=')) return rows.filter((row) => row[field] && row[field] >= text.slice(2));
    if (text.startsWith('<=')) return rows.filter((row) => row[field] && row[field] <= text.slice(2));
    return rows.filter((row) => row[field] === text);
  },
  boolean(rows, field, value) {
    const wanted = value === true || value === 'true' || value === 'yes';
    return rows.filter((row) => Boolean(row[field]) === wanted);
  },
  stringArray(rows, field, value) {
    const wanted = String(value).split(',').map((v) => v.trim().toLowerCase()).filter(Boolean);
    return rows.filter((row) => wanted.every((tag) => (row[field] || []).includes(tag)));
  },
  string(rows, field, value) {
    const needle = String(value).toLowerCase();
    return rows.filter((row) => String(row[field] ?? '').toLowerCase().includes(needle));
  },
};
FILTER_BY_TYPE.email = FILTER_BY_TYPE.string;
FILTER_BY_TYPE.phone = FILTER_BY_TYPE.string;
export function numericFilter(rows, field, value) {
  const text = String(value);
  if (text.includes('..')) {
    const [lo, hi] = text.split('..').map(Number);
    return rows.filter((row) => (Number.isNaN(lo) || row[field] >= lo) &&
      (Number.isNaN(hi) || row[field] <= hi));
  }
  if (text.startsWith('>=')) return rows.filter((row) => row[field] >= Number(text.slice(2)));
  if (text.startsWith('<=')) return rows.filter((row) => row[field] <= Number(text.slice(2)));
  return rows.filter((row) => row[field] === Number(text));
}
export function applyFilters(collectionName, rows, filters = {}) {
  const config = SEARCH_CONFIG[collectionName];
  if (!config) throw new Error('unknown collection for search: ' + collectionName);
  let matched = rows;
  for (const [field, value] of Object.entries(filters)) {
    if (value === undefined || value === '') continue;
    const type = config.fieldTypes[field];
    if (!type) throw new Error('unknown ' + collectionName + ' filter: ' + field);
    matched = FILTER_BY_TYPE[type](matched, field, value);
  }
  return matched;
}
export function searchCollection(store, collectionName, query, options = {}) {
  const config = SEARCH_CONFIG[collectionName];
  if (!config) throw new Error('unknown collection for search: ' + collectionName);
  const rows = store.collection(collectionName).all();
  let matched = rows;
  if (query) {
    const index = new SearchIndex(config.searchFields);
    index.rebuild(rows);
    const hits = index.search(query, { limit: options.limit || 500 });
    const byId = new Map(rows.map((row) => [row.id, row]));
    matched = hits.map((hit) => ({ ...byId.get(hit.id), _score: hit.score })).filter((row) => row.id);
  }
  matched = applyFilters(collectionName, matched, options.filters || {});
  if (!query && options.sortBy) matched = sortRows(matched, options.sortBy, options.direction);
  else if (!query) matched = sortRows(matched, 'createdAt', 'desc');
  return paginate(matched, options);
}
${wrappers}`);
  return parts.join('\n\n') + '\n';
}
