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
      const text = String(chunk ?? '');
      if (!text || decision === 'suppress') return;
      if (decision === 'hold') {
        pending += text;
        if (refuse(pending)) { decision = 'suppress'; pending = ''; return; }
        if (pending.length < HEAD_HOLD) return;
        decision = 'paint';
        // Release all but the tail overlap; tail stays held so a
        // refusal starting near the boundary is scanned whole.
        const release = pending.slice(0, -TAIL);
        tail = pending.slice(-TAIL);
        pending = '';
        emit(release);
        return;
      }
      // paint mode
      tail += text;
      if (refuse(tail)) { decision = 'suppress'; tail = ''; return; }
      if (tail.length > TAIL) {
        const release = tail.slice(0, tail.length - TAIL);
        tail = tail.slice(-TAIL);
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
      if (held && !refuse(painted.slice(-TAIL) + held)) emit(held);
      else if (held) decision = 'suppress';
      return painted;
    },
  };
}
