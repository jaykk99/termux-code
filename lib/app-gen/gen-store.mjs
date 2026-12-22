import { cap, js, header, cid } from './spec-util.mjs';

// CRUD store generator: a generic indexed Collection runtime plus a
// typed wrapper per spec collection. Indexes, unique constraints,
// optimistic versioning, events and transactions are real behavior,
// parameterized by which fields the spec marked index/unique.

function collectionConfig(col) {
  const indexed = col.fields.filter((f) => f.index).map((f) => f.name);
  const unique = col.fields.filter((f) => f.unique).map((f) => f.name);
  return `  ${js(col.name)}: { singular: ${js(col.singular)}, idPrefix: ${js(col.idPrefix || col.singular)},
    indexed: ${js(indexed)}, unique: ${js(unique)}, sortFields: ${js(col.sortFields || ['createdAt'])} },`;
}

export function generateStore(spec) {
  const imports = 'validateRecord';
  const primary = spec.collections.find((c) => c.name === spec.domain?.primary);
  const cross = primary && ['priceCents'].some((n) => primary.fields.some((f) => f.name === n))
    ? `, validate${cap(primary.singular)}CrossField` : '';
  return `${header(spec, 'CRUD store')}
import { ${imports}${cross} } from './validation.mjs';

export class NotFoundError extends Error {
  constructor(kind, id) {
    super(kind + ' not found: ' + id);
    this.name = 'NotFoundError';
    this.status = 404;
    this.kind = kind;
    this.id = id;
  }
}
export class ConflictError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ConflictError';
    this.status = 409;
  }
}
export const COLLECTIONS = {
${spec.collections.map(collectionConfig).join('\n')}
};

let idCounter = 0;
export function newId(prefix, now = Date.now()) {
  idCounter = (idCounter + 1) % 1000000;
  const stamp = now.toString(36);
  const rand = Math.random().toString(36).slice(2, 8);
  return prefix + '_' + stamp + '_' + idCounter.toString(36) + rand;
}
export function cloneRecord(record) {
  return record === undefined ? undefined : JSON.parse(JSON.stringify(record));
}

export class Collection {
  constructor(name, config, emit) {
    this.name = name;
    this.config = config;
    this.emit = emit || (() => {});
    this.records = new Map();
    this.indexes = new Map();
    for (const field of [...config.indexed, ...config.unique]) {
      if (!this.indexes.has(field)) this.indexes.set(field, new Map());
    }
  }
  indexAdd(record) {
    for (const [field, index] of this.indexes) {
      const value = record[field];
      if (value === undefined || value === null) continue;
      if (!index.has(value)) index.set(value, new Set());
      index.get(value).add(record.id);
    }
  }
  indexRemove(record) {
    for (const [field, index] of this.indexes) {
      const bucket = index.get(record[field]);
      if (!bucket) continue;
      bucket.delete(record.id);
      if (!bucket.size) index.delete(record[field]);
    }
  }
  checkUnique(candidate, ignoreId) {
    for (const field of this.config.unique) {
      const value = candidate[field];
      if (value === undefined || value === null) continue;
      const bucket = this.indexes.get(field)?.get(value);
      if (!bucket) continue;
      for (const id of bucket) {
        if (id !== ignoreId) {
          throw new ConflictError(this.config.singular + '.' + field + ' already in use: ' + value);
        }
      }
    }
  }
  insert(fields, now = new Date().toISOString()) {
    this.checkUnique(fields, null);
    const record = { ...cloneRecord(fields), id: newId(this.config.idPrefix),
      createdAt: now, updatedAt: now, version: 1 };
    this.records.set(record.id, record);
    this.indexAdd(record);
    this.emit({ type: 'insert', collection: this.name, id: record.id, record: cloneRecord(record) });
    return cloneRecord(record);
  }
  restore(record) {
    if (!record?.id) throw new ConflictError('cannot restore a record without id in ' + this.name);
    const existing = this.records.get(record.id);
    if (existing) this.indexRemove(existing);
    const stored = cloneRecord(record);
    this.records.set(stored.id, stored);
    this.indexAdd(stored);
    return cloneRecord(stored);
  }
  get(id) {
    return cloneRecord(this.records.get(id));
  }
  has(id) {
    return this.records.has(id);
  }
  update(id, patch, expectedVersion, now = new Date().toISOString()) {
    const existing = this.records.get(id);
    if (!existing) throw new NotFoundError(this.config.singular, id);
    if (expectedVersion !== undefined && expectedVersion !== existing.version) {
      throw new ConflictError(this.config.singular + ' ' + id + ' changed since version ' +
        expectedVersion + ' (now ' + existing.version + '); reload and retry');
    }
    const merged = { ...existing, ...cloneRecord(patch) };
    this.checkUnique(merged, id);
    this.indexRemove(existing);
    merged.updatedAt = now;
    merged.version = existing.version + 1;
    this.records.set(id, merged);
    this.indexAdd(merged);
    this.emit({ type: 'update', collection: this.name, id, record: cloneRecord(merged),
      before: cloneRecord(existing) });
    return cloneRecord(merged);
  }
  remove(id) {
    const existing = this.records.get(id);
    if (!existing) throw new NotFoundError(this.config.singular, id);
    this.indexRemove(existing);
    this.records.delete(id);
    this.emit({ type: 'remove', collection: this.name, id, record: cloneRecord(existing) });
    return cloneRecord(existing);
  }
  findBy(field, value) {
    const index = this.indexes.get(field);
    if (index) {
      const bucket = index.get(value);
      if (!bucket) return [];
      return [...bucket].map((id) => this.get(id)).filter(Boolean);
    }
    return this.all().filter((record) => record[field] === value);
  }
  all() {
    return [...this.records.values()].map(cloneRecord);
  }
  count() {
    return this.records.size;
  }
  list({ where = {}, sortBy = 'createdAt', direction = 'asc', limit = 100, offset = 0 } = {}) {
    if (!this.config.sortFields.includes(sortBy) && sortBy !== 'createdAt') {
      throw new ConflictError('cannot sort ' + this.name + ' by ' + sortBy +
        '; allowed: ' + this.config.sortFields.join(', '));
    }
    let rows = this.all();
    for (const [field, value] of Object.entries(where)) {
      if (value === undefined || value === '') continue;
      rows = rows.filter((record) => Array.isArray(record[field])
        ? record[field].includes(value)
        : String(record[field] ?? '') === String(value));
    }
    const sign = direction === 'desc' ? -1 : 1;
    rows.sort((a, b) => {
      const av = a[sortBy]; const bv = b[sortBy];
      if (av === bv) return a.id < b.id ? -1 : 1;
      if (av === undefined || av === null) return 1;
      if (bv === undefined || bv === null) return -1;
      return (av < bv ? -1 : 1) * sign;
    });
    const total = rows.length;
    const page = rows.slice(offset, offset + Math.max(1, Math.min(limit, 1000)));
    return { rows: page, total, limit, offset, hasMore: offset + page.length < total };
  }
  snapshot() {
    return this.all();
  }
  loadSnapshot(records) {
    this.records.clear();
    for (const index of this.indexes.values()) index.clear();
    for (const record of records || []) this.restore(record);
    return this.count();
  }
}

export class Store {
  constructor() {
    this.listeners = new Set();
    this.collections = new Map();
    for (const [name, config] of Object.entries(COLLECTIONS)) {
      this.collections.set(name, new Collection(name, config, (event) => this.dispatch(event)));
    }
  }
  collection(name) {
    const found = this.collections.get(name);
    if (!found) throw new NotFoundError('collection', name);
    return found;
  }
  onEvent(listener) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
  dispatch(event) {
    for (const listener of this.listeners) {
      try { listener(event); } catch { /* a bad listener must not break writes */ }
    }
  }
  transaction(fn) {
    const backup = this.snapshot();
    try {
      return fn(this);
    } catch (error) {
      this.loadSnapshot(backup);
      throw error;
    }
  }
  snapshot() {
    const out = {};
    for (const [name, col] of this.collections) out[name] = col.snapshot();
    return out;
  }
  loadSnapshot(data) {
    const counts = {};
    for (const [name, col] of this.collections) {
      counts[name] = col.loadSnapshot(Array.isArray(data?.[name]) ? data[name] : []);
    }
    return counts;
  }
  counts() {
    const out = {};
    for (const [name, col] of this.collections) out[name] = col.count();
    return out;
  }
}

export function crudFor(collectionName, singular, crossField) {
  const validate = (input, options) => validateRecord(collectionName, singular, input, options);
  return {
    create(store, input) {
      const record = validate(input);
      if (crossField) crossField(record);
      return store.collection(collectionName).insert(record);
    },
    get(store, id) {
      const record = store.collection(collectionName).get(id);
      if (!record) throw new NotFoundError(singular, id);
      return record;
    },
    update(store, id, patch, expectedVersion) {
      const clean = validate(patch, { partial: true });
      const collection = store.collection(collectionName);
      if (crossField) {
        const existing = collection.get(id);
        if (!existing) throw new NotFoundError(singular, id);
        crossField({ ...existing, ...clean });
      }
      return collection.update(id, clean, expectedVersion);
    },
    remove(store, id) {
      return store.collection(collectionName).remove(id);
    },
    list(store, options = {}) {
      return store.collection(collectionName).list(options);
    },
    findBy(store, field, value) {
      return store.collection(collectionName).findBy(field, value);
    },
  };
}
${spec.collections.map((col) => {
    const crossArg = primary && col.name === primary.name && cross ? ', validate' + cap(col.singular) + 'CrossField' : '';
    return 'export const ' + cid(col.name) + 'Crud = crudFor(\'' + col.name + '\', \'' + col.singular + '\'' + crossArg + ');';
  }).join('\n')}
`;
}
