/**
 * Round 21 terminal finish helpers.
 *
 * The owner decision: after the model gives a complete answer, the turn
 * stops. Verification runs only when the task itself asks for a check that
 * has not run yet, and only once per check. These pure helpers decide that
 * from the prompt and recorded facts; they never use model prose as proof
 * of a check.
 */
import { replySaysStillMissing } from './reply-guard.mjs';

/** True when the prompt explicitly asks to run a test/check command. */
export function taskRequestsCheck(prompt = '') {
  const text = String(prompt ?? '');
  if (!text.trim()) return false;
  if (/\b(?:run|execute)\b[^.\n]{0,60}\b(?:tests?|test suite|checks?|verification|verify)\b/i.test(text)) return true;
  if (/\b(?:verify|check)\b[^.\n]{0,40}\b(?:by|with|using)\s+(?:running|executing|testing)\b/i.test(text)) return true;
  if (/\b(?:make sure|ensure|confirm)\b[^.\n]{0,60}\b(?:tests?|checks?)\b[^.\n]{0,30}\b(?:pass|passes|passed)\b/i.test(text)) return true;
  if (/\b(?:npm test|node --test|pytest|go test|cargo test)\b/i.test(text)) return true;
  return false;
}

/** True when a reply is a complete final answer, not a tool step or a promise. */
export function isCompleteFinalAnswer(reply = {}) {
  if (!reply || reply.truncated) return false;
  if (Array.isArray(reply.toolCalls) && reply.toolCalls.length > 0) return false;
  const text = String(reply.text ?? '').trim();
  if (!text) return false;
  if (replySaysStillMissing(text)) return false;
  if (/\?\s*$/.test(text)) return false;
  if (/^\s*(?:i'll|i will|let me|i'm going to|i am going to)\b/i.test(text)) return false;
  return true;
}

/** Stable key for a check command, for once-per-check bookkeeping. */
export function checkKey(command = '') {
  return String(command ?? '').replace(/\s+/g, ' ').trim().toLowerCase();
}

/**
 * Record that a requested check is being run. Returns false when the same
 * check already ran in this task, so an identical verification request is
 * never re-issued.
 */
export function claimRequestedCheck(metrics = {}, command = '') {
  const key = checkKey(command);
  if (!key) return false;
  const runs = Array.isArray(metrics.requestedCheckRuns) ? metrics.requestedCheckRuns : [];
  if (runs.some((entry) => checkKey(entry) === key)) return false;
  metrics.requestedCheckRuns = [...runs, String(command).trim()];
  return true;
}

/** True when recorded checks already show a passing behavior check. */
export function hasPassingRecordedCheck(metrics = {}, observedCheck = null) {
  if (observedCheck === 'passed' || metrics.verification === 'passed') return true;
  return (Array.isArray(metrics.summaryChecks) ? metrics.summaryChecks : [])
    .some((c) => c && c.status === 'passed' && !/^grounding check\b/i.test(String(c.command || '')));
}

/** True when the same task-requested check already ran and failed. */
export function hasFailedRecordedCheck(metrics = {}, observedCheck = null) {
  if (observedCheck === 'failed' || metrics.verification === 'failed') return true;
  return (Array.isArray(metrics.summaryChecks) ? metrics.summaryChecks : [])
    .some((c) => c && c.status === 'failed');
}

/** Record terminal-completion facts without widening serialized metrics
 *  snapshots. Report and completion-state code read the properties directly. */
export function markTerminalComplete(metrics, { noCheck = false } = {}) {
  const hide = (key) => {
    try { Object.defineProperty(metrics, key, { value: true, writable: true, configurable: true, enumerable: false }); }
    catch { metrics[key] = true; }
  };
  hide('answerComplete');
  if (noCheck) hide('completeAnswerNoCheck');
}
