// Append-only audit log with a hash chain: every entry commits to the
// previous entry's hash, so a deleted or edited line breaks the chain
// and verify() says exactly where. Receipts and ledger postings point
// at audit sequence numbers.
import { createHash } from 'node:crypto';

const hashOf = (s) => createHash('sha256').update(s).digest('hex');

export class AuditLog {
  constructor(entries = []) {
    this.entries = entries;
  }

  append(kind, detail = {}, { at = new Date().toISOString() } = {}) {
    const prev = this.entries.length ? this.entries[this.entries.length - 1].hash : 'genesis';
    const seq = this.entries.length + 1;
    // Never let secret-shaped fields into the log, even by accident.
    const clean = {};
    for (const [k, v] of Object.entries(detail || {})) {
      if (/card|cvv|seed|private|secret|password/i.test(k)) clean[k] = '[redacted]';
      else clean[k] = v;
    }
    const body = JSON.stringify({ seq, at, kind, detail: clean, prev });
    const entry = { seq, at, kind, detail: clean, prev, hash: hashOf(body) };
    this.entries.push(entry);
    return entry;
  }

  verify() {
    let prev = 'genesis';
    for (const e of this.entries) {
      if (e.prev !== prev) return { ok: false, atSeq: e.seq, error: 'prev hash mismatch (entry inserted/deleted)' };
      const body = JSON.stringify({ seq: e.seq, at: e.at, kind: e.kind, detail: e.detail, prev: e.prev });
      if (hashOf(body) !== e.hash) return { ok: false, atSeq: e.seq, error: 'hash mismatch (entry edited)' };
      prev = e.hash;
    }
    return { ok: true, entries: this.entries.length, head: prev };
  }

  tail(n = 20) { return this.entries.slice(-n); }
  toJSON() { return this.entries; }
  static fromJSON(entries) {
    if (!Array.isArray(entries)) throw new Error('corrupt exchange state: audit entries must be an array');
    const log = new AuditLog(entries);
    const check = log.verify();
    if (!check.ok) throw new Error(`corrupt exchange state: audit chain broken at seq ${check.atSeq}: ${check.error}`);
    return log;
  }
}
