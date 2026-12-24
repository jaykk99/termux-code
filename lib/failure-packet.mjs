/**
 * Failure packet between auto-continue slices (J 2026-12-23 failed
 * tasks): the next slice gets exact evidence, not a generic nudge.
 * Bounded, secret-redacted, refusal text never carried (count only).
 */
import { createHash } from 'node:crypto';
import { redactAllSecrets } from './secret-guard.mjs';
import { canonicalErrorClass, canonicalCheckCommand } from './clean-screen.mjs';
import { NON_ANSWER_PATTERNS } from './failover.mjs';

export const FAILURE_PACKET_LIMIT = 6000;

export function promptHashOf(prompt) {
  return createHash('sha256').update(String(prompt ?? '')).digest('hex');
}

// One list, shared with the chain walk: a narrower packet list
// let refusal sentences ride into the next slice/checkpoint.
const REFUSAL_SENTENCE = { test: (t) => NON_ANSWER_PATTERNS.some((re) => re.test(String(t ?? ''))) };
/** Refusal text never rides the packet into the next slice or a
 *  checkpoint: refusal sentences are dropped, evidence stays. */
export function scrubPacketRefusals(value) {
  const text = String(value ?? '');
  return text.split(/(?<=[.!?])\s+|\n/)
    .filter((part) => !REFUSAL_SENTENCE.test(part))
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim();
}
function clean(value, limit = 240) {
  return redactAllSecrets(scrubPacketRefusals(String(value ?? '')).replace(/\s+/g, ' ').trim()).slice(0, limit);
}
function list(value, max, limit = 240) {
  return [...new Set((Array.isArray(value) ? value : []).map((v) => clean(typeof v === 'string' ? v : v?.item ?? v?.path ?? '', limit)).filter(Boolean))].slice(0, max);
}

/** Escalation ladder: level -> strategy the next slice must use. */
export function escalationStrategy(level = 0) {
  return [
    'normal slice: target the first not-done item',
    'change approach: read the exact error, do not repeat a failed call or invented path, heavy route',
    'split the target to the smallest verifiable step, review the packet before writing, single file scope',
    'rollback to last green if a check regressed, then mechanical/local lane if the shape matches, else fresh-context single-file slice from this packet only',
    'honest partial stop: checkpoint kept, name the exact remaining item and blocker',
  ][Math.min(4, Math.max(0, Math.floor(Number(level) || 0)))];
}

export function nextEscalationLevel({ level = 0, noProgress = false, sameFingerprint = false, providerWait = false } = {}) {
  const cur = Math.min(4, Math.max(0, Math.floor(Number(level) || 0)));
  // Provider wait never overrides no-progress/same-failure, and
  // repeated provider slices escalate too (audit 2026-12-24).
  if (noProgress || sameFingerprint) return Math.min(4, cur + 1);
  if (providerWait && cur >= 1) return Math.min(4, cur + 1);
  return cur;
}

export function errorFingerprint(packetOrMetrics = {}) {
  const m = packetOrMetrics || {};
  // Canonical: stopReason and remaining wording rotate between
  // slices for the same failure and must not evade escalation.
  // Command spellings normalize, error line is found anywhere in
  // the tail (truncation boundary shifts), paths/numbers/quoted
  // values strip.
  const cmdCanon = canonicalCheckCommand(m.lastCheckFailure?.command || '');
  const tail = String(m.lastCheckFailure?.outputTail || '');
  const exit = Number(m.lastCheckFailure?.exit);
  const exitClass = Number.isFinite(exit) ? (exit === 124 ? 'timeout' : exit === 0 ? '0' : 'fail') : '';
  const bits = (cmdCanon || tail)
    ? [cmdCanon, exitClass, canonicalErrorClass(tail)].join('|').slice(0, 500)
    // Remaining identity, not wording: "finish app.mjs part N"
    // rotating N minted a novel fingerprint every slice. Paths +
    // count only.
    : `remaining:${(Array.isArray(m.remaining) ? m.remaining : []).length}:${[...new Set((Array.isArray(m.remaining) ? m.remaining : [])
        .flatMap((r) => String(r?.item ?? r).match(/[\w./-]+\.[a-z][a-z0-9]*\b/gi) || [])
        .map((x) => x.toLowerCase()))].sort().join('|')}`.slice(0, 500);
  return createHash('sha256').update(bits).digest('hex').slice(0, 16);
}

export function buildFailurePacket(metrics = {}, { slice = 0, decision = null, originalPrompt = '', escalationLevel = 0, greenId = null, reviewer = null, rollback = null } = {}) {
  const m = metrics || {};
  const remainingRaw = decision?.remaining?.length ? decision.remaining : m.remainingDeliverables;
  const packet = {
    version: 1,
    slice: Math.max(0, Math.floor(Number(slice) || 0)),
    promptHash: promptHashOf(originalPrompt || m.reportPrompt || ''),
    stopReason: clean(m.stopReason, 60) || null,
    verification: clean(m.verification, 40) || null,
    target: clean(decision?.target || (Array.isArray(remainingRaw) ? remainingRaw[0] : ''), 240) || null,
    remaining: list(remainingRaw, 12),
    landedFiles: (Array.isArray(m.summaryFiles) ? m.summaryFiles : []).slice(0, 24)
      .map((f) => ({ path: clean(f?.path, 200), lines: Math.max(0, Math.floor(Number(f?.lines) || 0)) || null }))
      .filter((f) => f.path),
    checks: (Array.isArray(m.summaryChecks) ? m.summaryChecks : []).slice(0, 8)
      .map((c) => ({ command: clean(c?.command, 160), status: clean(c?.status, 30) || 'not_run' }))
      .filter((c) => c.command),
    lastCheckFailure: m.lastCheckFailure ? {
      command: clean(m.lastCheckFailure.command, 160),
      exit: Number.isFinite(Number(m.lastCheckFailure.exit)) ? Number(m.lastCheckFailure.exit) : null,
      outputTail: redactAllSecrets(scrubPacketRefusals(String(m.lastCheckFailure.outputTail || ''))).slice(-2000),
    } : null,
    unverified: m.unverified ? {
      check: clean(m.unverified.check, 200), reason: clean(m.unverified.reason, 240), nextStep: clean(m.unverified.nextStep, 240),
    } : null,
    finishIssues: list(m.finishCheck?.issues, 8),
    groundingIssues: list((m.groundingIssues || []).map((g) => g?.detail || g?.kind || g), 8),
    doNotRetryPaths: list([...(m.pathMisses || []).map((p) => p?.path || p), ...(m.inventedPaths || [])], 12, 200),
    strategiesTried: list(m.strategiesTried, 8),
    parkedRoutes: list(m.parkedRoutes, 8, 90),
    refusalsShown: 0,
    escalationLevel: Math.min(4, Math.max(0, Math.floor(Number(escalationLevel) || 0))),
    greenId: clean(greenId, 80) || null,
    // Flagship reviewer diagnosis (L2) and rollback proof ride the
    // packet so a resumed slice renders them without re-calling.
    reviewer: reviewer || m.flagshipReview ? {
      cause: clean((reviewer || m.flagshipReview)?.cause, 400) || null,
      fix: clean((reviewer || m.flagshipReview)?.fix, 400) || null,
      files: list((reviewer || m.flagshipReview)?.files, 12, 200),
    } : null,
    rollback: rollback || m.rollbackProof ? {
      greenId: clean((rollback || m.rollbackProof)?.greenId, 80) || null,
      restored: list((rollback || m.rollbackProof)?.restored, 24, 200),
      failed: list((rollback || m.rollbackProof)?.failed, 24, 200),
      rerunCommand: clean((rollback || m.rollbackProof)?.rerunCommand, 160) || null,
      rerunExit: Number.isFinite(Number((rollback || m.rollbackProof)?.rerunExit)) ? Number((rollback || m.rollbackProof).rerunExit) : null,
      rerunOutputTail: redactAllSecrets(scrubPacketRefusals(String((rollback || m.rollbackProof)?.rerunOutputTail || ''))).slice(-600),
    } : null,
  };
  packet.strategy = escalationStrategy(packet.escalationLevel);
  packet.fingerprint = errorFingerprint({ ...m, remaining: packet.remaining });
  // Bound hard: JSON stored in checkpoint must never exceed limit,
  // however fat every field is. Drop tails/lists first, shrink
  // strings last, keep target + first remaining item to the end.
  const over = () => JSON.stringify(packet).length > FAILURE_PACKET_LIMIT;
  if (over() && packet.lastCheckFailure) packet.lastCheckFailure.outputTail = packet.lastCheckFailure.outputTail.slice(-600);
  if (over() && packet.rollback) packet.rollback.rerunOutputTail = packet.rollback.rerunOutputTail.slice(-200);
  for (const key of ['groundingIssues','finishIssues','strategiesTried','parkedRoutes','doNotRetryPaths','checks','landedFiles','remaining']) {
    while (over() && packet[key].length > (key === 'remaining' ? 1 : 0)) packet[key].pop();
  }
  if (over() && packet.rollback) { packet.rollback.restored = []; packet.rollback.failed = []; }
  if (over() && packet.reviewer) packet.reviewer.files = [];
  for (const [obj, key, cap] of [[packet,'target',120],[packet.reviewer,'cause',120],[packet.reviewer,'fix',120],
      [packet.unverified,'reason',120],[packet.unverified,'nextStep',120],[packet.unverified,'check',100]]) {
    if (over() && obj?.[key]) obj[key] = obj[key].slice(0, cap);
  }
  if (over() && packet.lastCheckFailure) packet.lastCheckFailure.outputTail = packet.lastCheckFailure.outputTail.slice(-200);
  if (over()) { packet.reviewer = null; packet.rollback = null; packet.unverified = null; }
  if (over() && packet.remaining.length) packet.remaining[0] = packet.remaining[0].slice(0, 120);
  if (over() && packet.target) packet.target = packet.target.slice(0, 80);
  return packet;
}

export function validateFailurePacket(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  if (value.version !== 1) return null;
  const packet = buildFailurePacket({
    stopReason: value.stopReason, verification: value.verification,
    remainingDeliverables: value.remaining, summaryFiles: value.landedFiles,
    summaryChecks: value.checks, lastCheckFailure: value.lastCheckFailure,
    unverified: value.unverified, finishCheck: { issues: value.finishIssues },
    groundingIssues: value.groundingIssues, pathMisses: value.doNotRetryPaths,
    strategiesTried: value.strategiesTried, parkedRoutes: value.parkedRoutes,
  }, { slice: value.slice, escalationLevel: value.escalationLevel, greenId: value.greenId, reviewer: value.reviewer, rollback: value.rollback });
  packet.promptHash = /^[a-f0-9]{64}$/i.test(String(value.promptHash || '')) ? String(value.promptHash).toLowerCase() : packet.promptHash;
  packet.target = clean(value.target, 240) || packet.target;
  return packet;
}

export function renderFailurePacket(packet) {
  if (!packet) return '';
  const lines = [
    '[Failure packet from the last slice: exact evidence, do not re-derive or repeat it]',
    `Slice ${packet.slice} stopped: ${packet.stopReason || 'incomplete'}; verification ${packet.verification || 'not_run'}; escalation level ${packet.escalationLevel}: ${packet.strategy}.`,
    packet.target ? `Target first: ${packet.target}` : '',
    packet.remaining?.length ? `Still missing: ${packet.remaining.join('; ')}` : '',
    packet.landedFiles?.length ? `Already landed (do not redo): ${packet.landedFiles.map((f) => f.path).join(', ')}` : '',
    packet.checks?.length ? `Checks: ${packet.checks.map((c) => `${c.command} (${c.status})`).join('; ')}` : '',
    packet.lastCheckFailure?.command ? `Last failing check: ${packet.lastCheckFailure.command} exit ${packet.lastCheckFailure.exit ?? '?'}\n${packet.lastCheckFailure.outputTail || ''}` : '',
    packet.unverified?.reason ? `Unverified: ${packet.unverified.reason}; next: ${packet.unverified.nextStep || 'run the check'}` : '',
    packet.finishIssues?.length ? `Finish issues: ${packet.finishIssues.join('; ')}` : '',
    packet.groundingIssues?.length ? `Grounding issues (evidence or unverified label only): ${packet.groundingIssues.join('; ')}` : '',
    packet.doNotRetryPaths?.length ? `Do not retry these invented/missed paths: ${packet.doNotRetryPaths.join(', ')}` : '',
    packet.greenId ? `Last green checkpoint: ${packet.greenId}. If a previously passing check now fails, roll back files changed since green, rerun the check, then change strategy. External or money effects are never claimed undone.` : '',
    packet.reviewer?.cause ? `Flagship reviewer diagnosis: ${packet.reviewer.cause}${packet.reviewer.fix ? ` Fix: ${packet.reviewer.fix}` : ''}${packet.reviewer.files?.length ? ` Files: ${packet.reviewer.files.join(', ')}` : ''}` : '',
    packet.rollback ? `Rollback proof: restored ${packet.rollback.restored?.length || 0} file(s)${packet.rollback.failed?.length ? `, failed ${packet.rollback.failed.join(', ')}` : ''}; rerun ${packet.rollback.rerunCommand || '(none)'} exit ${packet.rollback.rerunExit ?? 'not rerun'}.` : '',
    'Money numbers come only from the deterministic money tools, never model arithmetic. Refusals are never shown; a refusal is a failed attempt and the chain walks.',
  ];
  return redactAllSecrets(scrubPacketRefusals(lines.filter(Boolean).join('\n'))).slice(0, FAILURE_PACKET_LIMIT);
}
