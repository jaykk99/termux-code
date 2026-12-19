// Tamper-evident audit log stored in the audit-log collection.
import { createHash } from 'node:crypto';
import { auditLogCrud } from './store.mjs';

const GENESIS_HASH = '0'.repeat(64);

export function auditHash(previousHash, payload) {
  return createHash('sha256').update(String(previousHash)).update('|').update(payload).digest('hex');
}

function entryPayload(entry) {
  return JSON.stringify({
    actorId: entry.actorId,
    action: entry.action,
    entity: entry.entity,
    entityId: entry.entityId || '',
    at: entry.at,
    detail: entry.detail || '',
  });
}

export function listAuditEntries(store, { limit = 200, offset = 0, action, entity, actorId } = {}) {
  let rows = orderedAuditRows(store);
  if (action) rows = rows.filter((entry) => entry.action === action);
  if (entity) rows = rows.filter((entry) => entry.entity === entity);
  if (actorId) rows = rows.filter((entry) => entry.actorId === actorId);
  const safeOffset = Math.max(0, Number(offset) || 0);
  const safeLimit = Math.max(1, Math.min(Number(limit) || 200, 1000));
  return { rows: rows.slice(safeOffset, safeOffset + safeLimit), total: rows.length, limit: safeLimit, offset: safeOffset };
}

export function recordAudit(store, input) {
  const existing = orderedAuditRows(store);
  const previous = existing.length ? existing[existing.length - 1] : null;
  let at = input.at || new Date().toISOString();
  if (previous && Date.parse(at) <= Date.parse(previous.at)) {
    at = new Date(Date.parse(previous.at) + 1).toISOString();
  }
  const prevHash = previous?.hash || GENESIS_HASH;
  const entry = {
    actorId: String(input.actorId || 'system').slice(0, 80),
    action: String(input.action || 'unknown').slice(0, 80),
    entity: String(input.entity || 'system').slice(0, 80),
    entityId: input.entityId ? String(input.entityId).slice(0, 80) : undefined,
    at,
    detail: input.detail ? String(input.detail).slice(0, 500) : undefined,
    prevHash,
  };
  entry.hash = auditHash(prevHash, entryPayload(entry));
  return auditLogCrud.create(store, entry);
}

export function orderedAuditRows(store) {
  return auditLogCrud.list(store, { limit: 1000, offset: 0 }).rows
    .sort((a, b) => String(a.at || '').localeCompare(String(b.at || '')) || String(a.id).localeCompare(String(b.id)));
}

export function verifyAuditChain(store) {
  const rows = orderedAuditRows(store);
  let previousHash = GENESIS_HASH;
  for (let index = 0; index < rows.length; index += 1) {
    const entry = rows[index];
    const expected = auditHash(previousHash, entryPayload(entry));
    if (entry.prevHash !== previousHash || entry.hash !== expected) {
      return { ok: false, entries: rows.length, brokenAt: index, entryId: entry.id };
    }
    previousHash = entry.hash;
  }
  return { ok: true, entries: rows.length, brokenAt: null, lastHash: previousHash };
}

export function auditSummary(store) {
  const rows = orderedAuditRows(store);
  const byAction = {};
  const byActor = {};
  for (const entry of rows) {
    byAction[entry.action] = (byAction[entry.action] || 0) + 1;
    byActor[entry.actorId] = (byActor[entry.actorId] || 0) + 1;
  }
  const chain = verifyAuditChain(store);
  return { entries: rows.length, byAction, byActor, chainOk: chain.ok, lastHash: chain.lastHash || GENESIS_HASH };
}
