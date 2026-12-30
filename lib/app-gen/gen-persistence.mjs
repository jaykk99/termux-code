import { js, header } from './spec-util.mjs';

// Persistence generator: atomic JSON file storage with checksum,
// backup rotation, corruption recovery and schema migration. The
// migration steps are parameterized by spec version and collections.

export function generatePersistence(spec) {
  const version = spec.app.version || 1;
  const collectionNames = spec.collections.map((c) => c.name);
  return `${header(spec, 'persistence')}
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, copyFileSync, writeFileSync, unlinkSync } from 'node:fs';
import { dirname, join } from 'node:path';

export const SCHEMA_VERSION = ${version};
export const COLLECTION_NAMES = ${js(collectionNames)};

export class PersistenceError extends Error {
  constructor(message, cause) {
    super(message);
    this.name = 'PersistenceError';
    this.status = 500;
    if (cause) this.cause = cause;
  }
}
export function checksumOf(text) {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}
export function emptyDatabase() {
  const data = {};
  for (const name of COLLECTION_NAMES) data[name] = [];
  return { schemaVersion: SCHEMA_VERSION, savedAt: null, data };
}
export function wrapDatabase(data, savedAt = new Date().toISOString()) {
  const payload = { schemaVersion: SCHEMA_VERSION, savedAt, data };
  const body = JSON.stringify(payload);
  return JSON.stringify({ checksum: checksumOf(body), body }, null, 2);
}
export function unwrapDatabase(text) {
  let envelope;
  try { envelope = JSON.parse(text); } catch (error) {
    throw new PersistenceError('database file is not valid JSON', error);
  }
  if (typeof envelope?.body !== 'string' || typeof envelope?.checksum !== 'string') {
    throw new PersistenceError('database file is missing its checksum envelope');
  }
  if (checksumOf(envelope.body) !== envelope.checksum) {
    throw new PersistenceError('database checksum mismatch; file is corrupt or was edited');
  }
  let payload;
  try { payload = JSON.parse(envelope.body); } catch (error) {
    throw new PersistenceError('database payload is not valid JSON', error);
  }
  return migrateDatabase(payload);
}
export function migrateDatabase(payload) {
  if (!payload || typeof payload !== 'object') throw new PersistenceError('database payload is empty');
  let current = payload;
  if (current.schemaVersion === undefined) current = { ...current, schemaVersion: 1 };
  if (current.schemaVersion > SCHEMA_VERSION) {
    throw new PersistenceError('database schema v' + current.schemaVersion +
      ' is newer than this app (v' + SCHEMA_VERSION + '); upgrade the app');
  }
  while (current.schemaVersion < SCHEMA_VERSION) {
    current = migrateStep(current);
  }
  const data = {};
  for (const name of COLLECTION_NAMES) {
    data[name] = Array.isArray(current.data?.[name]) ? current.data[name] : [];
  }
  return { schemaVersion: SCHEMA_VERSION, savedAt: current.savedAt || null, data };
}
function migrateStep(payload) {
  const from = payload.schemaVersion;
  const data = { ...(payload.data || {}) };
  // v1 -> v2: records gained optimistic-locking version + updatedAt.
  if (from === 1) {
    for (const name of Object.keys(data)) {
      data[name] = (data[name] || []).map((record) => ({
        version: 1,
        updatedAt: record.createdAt || new Date(0).toISOString(),
        ...record,
      }));
    }
    return { ...payload, schemaVersion: 2, data };
  }
  throw new PersistenceError('no migration path from schema v' + from);
}
export function validateDatabaseShape(data) {
  const problems = [];
  for (const name of COLLECTION_NAMES) {
    if (!Array.isArray(data?.[name])) { problems.push(name + ' is not an array'); continue; }
    const ids = new Set();
    for (const record of data[name]) {
      if (!record?.id) problems.push(name + ' has a record without id');
      else if (ids.has(record.id)) problems.push(name + ' has duplicate id ' + record.id);
      else ids.add(record.id);
    }
  }
  return problems;
}

export class JsonFileStore {
  constructor(filePath, { backups = 3 } = {}) {
    if (!filePath) throw new PersistenceError('a database file path is required');
    this.filePath = filePath;
    this.backups = Math.max(0, Math.min(backups, 10));
    this.lastSavedAt = null;
    this.dirty = false;
  }
  backupPath(index) {
    return this.filePath + '.bak' + index;
  }
  ensureDirectory() {
    mkdirSync(dirname(this.filePath) || '.', { recursive: true });
  }
  rotateBackups() {
    if (!existsSync(this.filePath) || this.backups === 0) return;
    for (let i = this.backups - 1; i >= 1; i--) {
      const from = this.backupPath(i);
      if (existsSync(from)) renameSync(from, this.backupPath(i + 1));
    }
    copyFileSync(this.filePath, this.backupPath(1));
  }
  save(data, savedAt = new Date().toISOString()) {
    const problems = validateDatabaseShape(data);
    if (problems.length) throw new PersistenceError('refusing to save invalid data: ' + problems.join('; '));
    this.ensureDirectory();
    this.rotateBackups();
    const tmpPath = join(dirname(this.filePath) || '.', '.tmp-' + randomUUID() + '.json');
    try {
      writeFileSync(tmpPath, wrapDatabase(data, savedAt), 'utf8');
      renameSync(tmpPath, this.filePath);
    } catch (error) {
      try { if (existsSync(tmpPath)) unlinkSync(tmpPath); } catch { /* best effort */ }
      throw new PersistenceError('could not save database to ' + this.filePath, error);
    }
    this.lastSavedAt = savedAt;
    this.dirty = false;
    return { savedAt, bytes: wrapDatabase(data, savedAt).length };
  }
  load() {
    if (!existsSync(this.filePath)) {
      return { ...emptyDatabase(), recoveredFrom: null, fresh: true };
    }
    try {
      const payload = unwrapDatabase(readFileSync(this.filePath, 'utf8'));
      this.lastSavedAt = payload.savedAt;
      return { ...payload, recoveredFrom: null, fresh: false };
    } catch (primaryError) {
      for (let i = 1; i <= this.backups; i++) {
        const candidate = this.backupPath(i);
        if (!existsSync(candidate)) continue;
        try {
          const payload = unwrapDatabase(readFileSync(candidate, 'utf8'));
          return { ...payload, recoveredFrom: candidate, fresh: false,
            warning: 'main database unreadable (' + primaryError.message + '); recovered from backup' };
        } catch { /* try the next backup */ }
      }
      throw new PersistenceError('database at ' + this.filePath +
        ' is unreadable and no backup recovered: ' + primaryError.message, primaryError);
    }
  }
  loadInto(store) {
    const loaded = this.load();
    const counts = store.loadSnapshot(loaded.data);
    return { counts, savedAt: loaded.savedAt, recoveredFrom: loaded.recoveredFrom,
      warning: loaded.warning || null, fresh: loaded.fresh };
  }
  saveFrom(store) {
    return this.save(store.snapshot());
  }
  attachAutosave(store, { debounceMs = 250 } = {}) {
    let timer = null;
    let pendingError = null;
    const flush = () => {
      if (timer) { clearTimeout(timer); timer = null; }
      if (!this.dirty) return { saved: false };
      try {
        const result = this.saveFrom(store);
        pendingError = null;
        return { saved: true, ...result };
      } catch (error) {
        pendingError = error;
        return { saved: false, error };
      }
    };
    const unsubscribe = store.onEvent(() => {
      this.dirty = true;
      if (timer) clearTimeout(timer);
      timer = setTimeout(flush, debounceMs);
      if (typeof timer.unref === 'function') timer.unref();
    });
    return { flush, stop: () => { unsubscribe(); return flush(); },
      get pendingError() { return pendingError; } };
  }
  exportJson(store) {
    return JSON.stringify({ app: ${js(spec.app.name)}, schemaVersion: SCHEMA_VERSION,
      exportedAt: new Date().toISOString(), data: store.snapshot() }, null, 2);
  }
  importJson(store, text) {
    let parsed;
    try { parsed = JSON.parse(text); } catch (error) {
      throw new PersistenceError('import is not valid JSON', error);
    }
    const data = parsed?.data && typeof parsed.data === 'object' ? parsed.data : parsed;
    const problems = validateDatabaseShape(data);
    if (problems.length) throw new PersistenceError('import rejected: ' + problems.join('; '));
    return store.transaction(() => store.loadSnapshot(data));
  }
}
`;
}
