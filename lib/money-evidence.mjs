/**
 * Live money evidence: every tx, address or explorer link gets a real
 * read-only check with source, time and block recorded. A receipt becomes
 * live only after the on-chain match check passes. Paper/testnet is
 * labelled SIMULATION and never counted as real.
 */
import { validateRealEvidence } from './evidence.mjs';

export function evidenceLabel({ testnet = false, paper = false, note = '' } = {}) {
  return testnet || paper || /\b(?:simulation|paper|testnet|sepolia|mock|fixture)\b/i.test(String(note))
    ? 'SIMULATION' : 'REAL';
}

/** Read-only source check: fetch the URL and record source/time/block. */
export async function checkLiveSource({ url, block = null, fetchImpl = globalThis.fetch, now = () => new Date().toISOString() } = {}) {
  if (!/^https?:\/\//i.test(String(url || ''))) return { ok: false, label: 'unverified', problems: ['source URL required'] };
  try {
    const res = await fetchImpl(url, { method: 'GET', headers: { accept: 'application/json,text/plain;q=0.9,*/*;q=0.1' } });
    const body = await res.text();
    if (!res.ok) return { ok: false, label: 'unverified', source: url, checkedAt: now(), block, problems: [`source answered HTTP ${res.status}`] };
    return { ok: true, label: 'REAL', source: url, checkedAt: now(), block: block ?? null, bytes: body.length, body: body.slice(0, 40_000) };
  } catch (err) {
    return { ok: false, label: 'unverified', source: url, checkedAt: now(), block, problems: [`source read failed: ${err?.message || err}`] };
  }
}

/** Compare a receipt/landing result against the intended on-chain tx. */
export function verifyReceiptMatch({
  receipt = null, expectedTo = '', expectedValue = '', expectedStatus = 1, confirmations = null, testnet = false, paper = false,
} = {}) {
  const problems = [];
  if (paper || testnet) return { live: false, label: 'SIMULATION', problems: ['paper/testnet run is SIMULATION, not live'] };
  const r = receipt || {};
  if (!receipt) problems.push('no on-chain receipt supplied');
  if (Number(r.status) !== Number(expectedStatus)) problems.push(`receipt status ${r.status} does not match expected ${expectedStatus}`);
  if (String(r.to || '').toLowerCase() !== String(expectedTo || '').toLowerCase() || !expectedTo) problems.push('receipt to address does not match');
  if (String(r.value ?? '') !== String(expectedValue ?? '') || expectedValue === '') problems.push('receipt value does not match');
  const confirmed = confirmations === null || confirmations === undefined ? (r.confirmations ?? 0) : confirmations;
  if (Number(confirmed) < 1) problems.push('receipt is not confirmed');
  if (!r.blockNumber && !r.blockHash) problems.push('receipt has no block number/hash');
  const txHash = String(r.transactionHash || r.txHash || '');
  if (!/^0x[0-9a-fA-F]{64}$/.test(txHash)) problems.push('receipt has no real 32-byte tx hash');
  return problems.length
    ? { live: false, label: 'unverified', problems }
    : { live: true, label: 'REAL', source: r.source || 'rpc receipt', checkedAt: r.checkedAt || new Date().toISOString(), block: r.blockNumber ?? r.blockHash ?? null, problems: [] };
}

/** Validate a claimed real evidence row and force SIMULATION labelling. */
export function classifyEvidence(entry = {}) {
  const label = evidenceLabel({ testnet: entry.testnet, paper: entry.paper, note: entry.note });
  if (label === 'SIMULATION') {
    return { label: 'SIMULATION', real: false, valid: false, problems: ['SIMULATION is not real wealth'], entry: { ...entry, label: 'SIMULATION' } };
  }
  const checked = validateRealEvidence(entry);
  return { label: checked.ok ? 'REAL' : 'unverified', real: checked.ok, valid: checked.ok, problems: checked.problems, entry: { ...entry, label: checked.ok ? 'REAL' : 'unverified' } };
}
