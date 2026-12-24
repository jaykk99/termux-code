/**
 * Streaming refusal gate: model text paints only after it clears a
 * refusal scan, including refusals split across chunks, sentence
 * boundaries, and flush boundaries (audit 2026-12-24: benign 590
 * chars ending "I'm sorry, but I" painted, then " cannot help with
 * that." painted as a lone sentence; neither half scans as a refusal
 * alone).
 *
 * Rules:
 * - Head held to 600 chars, scanned whole-text (not head-slice) before
 *   any paint; a single 2000-char chunk with a late refusal paints 0.
 * - Paint mode holds a rolling tail: the last TAIL chars stay
 *   unpainted, every release scans tail+segment, so a pattern split
 *   across a boundary is seen whole before its second half paints.
 * - Once a refusal is detected, suppress everything after.
 * Pure and testable; bin wires onDelta through one gate per attempt.
 */
import { isRefusalHead, isRefusalText } from './failover.mjs';

const HEAD_HOLD = 600;
const TAIL = 220;
// Risky claim sentences (money figures, balance/holdings, test/CI
// pass claims) paint only after the grounding/money gates qualify
// the full reply: streamed invented figures were on screen before
// any gate ran. The gate holds from the risky sentence start;
// finish() suppresses the held risky tail and the caller's final
// qualified print supplies it (labelled unverified if unsupported).
const RISKY = /\$\s?\d|\b(?:balance|holdings|savings|net worth|revenue|profit|received|landed|collected|paid|earned?|made|got|sales|payout)\b[^.\n]{0,40}\d|\d[^.\n]{0,20}\b(?:BTC|ETH|SOL|USD|CAD|sats)\b|\b(?:tests? (?:passed|pass|green)|CI (?:is )?green|all tests passed)\b|\bDone[.!]|\b\d{4}[- ]\d{4}[- ]\d{4}[- ]\d{4}\b|\b(?:sk-[A-Za-z0-9_-]{8,}|ghp_[A-Za-z0-9]{8,})\b/i;
function riskyStart(text) {
  const m = RISKY.exec(text);
  if (!m) return -1;
  const before = text.slice(0, m.index);
  const cut = Math.max(before.lastIndexOf('. '), before.lastIndexOf('\n'));
  return cut >= 0 ? cut + (before[cut] === '\n' ? 1 : 2) : 0;
}

export function createStreamGate({ paint }) {
  let decision = 'hold'; // hold | paint | suppress
  let pending = '';
  let tail = ''; // unpainted overlap in paint mode
  let painted = '';

  const refuse = (text) => isRefusalHead(text) || isRefusalText(text);
  const emit = (text) => { if (text) { painted += text; paint(text); } };

  return {
    get decision() { return decision; },
    get painted() { return painted; },
    get held() { return decision === 'hold' ? pending : tail; },
    reset() { decision = 'hold'; pending = ''; tail = ''; painted = ''; },
    push(chunk) {
      // ANSI/control never paints: screen-clear spoofs a fake Done.
      const text = String(chunk ?? '')
        .replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '')
        .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, '')
        .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, '');
      if (!text || decision === 'suppress') return;
      if (decision === 'hold') {
        pending += text;
        if (refuse(pending)) { decision = 'suppress'; pending = ''; return; }
        if (pending.length < HEAD_HOLD) return;
        decision = 'paint';
        // Release all but the tail overlap; tail stays held so a
        // refusal starting near the boundary is scanned whole.
        // A risky claim sentence holds from its start.
        const rs = riskyStart(pending);
        const cut = rs >= 0 ? Math.min(pending.length - TAIL, rs) : pending.length - TAIL;
        const release = pending.slice(0, Math.max(0, cut));
        tail = pending.slice(Math.max(0, cut));
        pending = '';
        emit(release);
        return;
      }
      // paint mode
      tail += text;
      if (refuse(tail)) { decision = 'suppress'; tail = ''; return; }
      if (tail.length > TAIL) {
        let cut = tail.length - TAIL;
        const rs = riskyStart(tail);
        if (rs >= 0) cut = Math.min(cut, rs);
        if (cut <= 0) return;
        const release = tail.slice(0, cut);
        tail = tail.slice(cut);
        // The released head was scanned as part of tail above; a
        // pattern completing inside the held tail still suppresses
        // before that tail ever paints.
        emit(release);
      }
    },
    /** End of reply: flush held text only if it scans clean whole. */
    finish() {
      if (decision === 'suppress') return painted;
      const held = decision === 'hold' ? pending : tail;
      pending = ''; tail = '';
      if (held && riskyStart(held) >= 0) {
        // Paint only the clean head of the held tail; the risky
        // sentence waits for the qualified final print.
        const rs = riskyStart(held);
        if (rs > 0 && !refuse(painted.slice(-TAIL) + held.slice(0, rs))) emit(held.slice(0, rs));
        decision = 'suppress';
      } else if (held && !refuse(painted.slice(-TAIL) + held)) emit(held);
      else if (held) decision = 'suppress';
      return painted;
    },
  };
}
