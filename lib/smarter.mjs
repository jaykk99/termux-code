/**
 * Smarter round two (Dec 14, owner's order: "make it smarter").
 *
 * Round one (#206) gated shallow research and routed build/debug work
 * to the strongest rungs. The audit for round two found the loop
 * still acted dumb in four observed ways:
 *
 * - Bug fixes started by editing, not reproducing: no failing check
 *   ever proved the bug existed or that the fix fixed it.
 * - Self-review only fired on build tasks; a multi-file change or a
 *   bug fix finished with no critique against the original ask.
 * - A repeated identical failure got "change the code" and nothing
 *   else: no strategy switch, no research-the-error, no stronger
 *   model. The same rung kept floundering.
 * - Editing a module never surfaced its test file, so the model
 *   verified against whatever check it remembered instead of the
 *   tests that actually cover the change.
 *
 * Pure helpers only; bin/termux-code.mjs owns the wiring. Everything
 * here is bounded by the existing finish-nudge budget and natural
 * stop: trivial tasks get none of it.
 */
import { existsSync } from 'node:fs';
import path from 'node:path';

/** Prompt rule, native tool-calling routes. */
export const SMART_RULE = `Work smart:
- Bug fix: reproduce first. Run the failing case (test, script, or command) and see it fail before you edit; after the fix, rerun that exact case and see it pass. A fix with no reproduction is a guess.
- When an approach fails twice, switch strategy instead of repeating it: read the exact error, research it, simplify the change, or use a different tool or file. State the new approach in one line, then do it.
- Before finishing non-trivial work, critique it like a reviewer: does it do everything the request asked, what edge case breaks it, what would you flag in someone else's diff? Fix what the critique finds, then verify.
- When you learn a durable project fact (the test command that works, a convention, a gotcha that cost you a retry), save it with remember so the next session starts smarter. One line, only facts that will still be true next week.`;

/** Prompt rule, small text-protocol models. One line each. */
export const SMART_RULE_SHORT = 'Bug fix: reproduce first, rerun same case after. Failed twice: switch strategy.';

/**
 * A bug-fix request: fix/debug/repair wording aimed at broken
 * behaviour. Trivial text fixes (typo, rename, wording) are not
 * bug fixes and get no reproduce-first overhead.
 */
const BUG_FIX = /\b(fix|debug|repair|resolve|troubleshoot)\b[^.\n]{0,60}\b(bug|crash|error|failure|failing|broken|exception|regression|hang|freeze|leak|wrong|incorrect|not working|doesn'?t work|stopped working)\b|\b(bug|crash|regression)\b[^.\n]{0,40}\b(in|when|where|on)\b|\bwhy (does|is|did)\b[^.\n]{0,60}\b(fail|crash|break|error|hang)\b/i;
const TRIVIAL_FIX = /\b(typo|spelling|rename|wording|comment|formatting|lint|whitespace)\b/i;

export function bugFixNeed(request) {
  const text = String(request ?? '');
  if (!text.trim() || TRIVIAL_FIX.test(text)) return { needed: false };
  return BUG_FIX.test(text) ? { needed: true } : { needed: false };
}

/** Turn-start note for a bug fix, layered like the research notes. */
export function bugFixNote(request) {
  if (!bugFixNeed(request).needed) return null;
  return '[Bug fix] Reproduce first: run the failing case (the project test, a small script, or the exact command) and watch it fail before editing anything. ' +
    'Read the code around the failure and its tests before guessing a cause. Fix the cause, not the symptom, then rerun that exact case to prove the fix, ' +
    'and run the neighbouring tests so the fix does not break something else. If you cannot reproduce it, say what you tried and what evidence is missing instead of editing blind.';
}

/**
 * The one critique pass for non-build complex work: a multi-file
 * change or a bug fix. Build tasks already get the self-review
 * nudge from lib/research-how.mjs; this is its sibling for the work
 * that used to finish uncritiqued. Returns '' when no critique is
 * owed (trivial change, build task already covered).
 */
export function critiqueNudge({ changed = [], bugFix = false, buildTask = false } = {}) {
  const files = [...changed];
  if (buildTask || !files.length) return '';
  // Writing a module plus its test is one unit of work, not a
  // multi-file change; only source files count toward the trigger.
  const source = files.filter((f) => !/\.(test|spec)\.[a-z]+$/i.test(f) && !/(^|\/)(tests?|spec|__tests__)\//.test(f));
  if (!bugFix && source.length < 2) return '';
  const shown = files.slice(0, 6).join(', ');
  return '[Critique] Before finishing, review your own change like a reviewer seeing it cold. ' +
    `Changed: ${shown}${files.length > 6 ? ` (+${files.length - 6} more)` : ''}. ` +
    'Check it against the original request part by part: anything asked for that is missing or only half done? ' +
    'What edge case (empty input, missing file, error path, boundary value) breaks it? ' +
    (bugFix
      ? 'Did the exact failing case you reproduced now pass, and did the neighbouring tests still pass? '
      : 'Do the tests covering these files pass, not just any check? ') +
    'Fix what the critique finds, rerun the relevant check, then finish. If the critique finds nothing, say so in one line and finish.';
}

/**
 * Strategy switch for a repeated identical failure. The old nudge
 * said "change the code"; a stuck model needs the menu: diagnose
 * from the error text, research the error, simplify, or change
 * tool/file. Bounded by the caller (once, then natural stop).
 */
export function strategySwitchNote(count) {
  return `[Repeated failure] The same check has now failed identically ${count} times with no edit between runs. ` +
    'Re-running it unchanged will not pass, and repeating the same fix will not either. Switch strategy now, in this order: ' +
    '(1) read the exact error and name the cause in one line; ' +
    '(2) if the cause is not obvious from the code, research the error message with web_search/fetch_url before editing again; ' +
    '(3) simplify: make the smallest change that could fix it, or isolate the failing piece in a small script; ' +
    '(4) if the tool or file itself is the problem, use a different one. ' +
    'Then edit and rerun the check. If you are truly blocked, say exactly what blocks you and stop.';
}

/**
 * Test files that cover a changed source file, by the naming
 * conventions this ecosystem uses. Pure path math; the caller
 * checks existence and whether the model already read them.
 */
export function relatedTestCandidates(relPath) {
  const rel = String(relPath ?? '').replace(/\\/g, '/');
  if (!rel || /\.(test|spec)\.[a-z]+$/i.test(rel) || /(^|\/)(tests?|spec|__tests__)\//.test(rel)) return [];
  const ext = path.posix.extname(rel);
  if (!['.mjs', '.js', '.cjs', '.ts', '.tsx', '.jsx', '.py'].includes(ext)) return [];
  const dir = path.posix.dirname(rel);
  const base = path.posix.basename(rel, ext);
  const stem = dir === '.' ? base : `${dir}/${base}`;
  const candidates = [
    `${stem}.test${ext}`,
    `${stem}.spec${ext}`,
    `tests/${base}.test${ext}`,
    `test/${base}.test${ext}`,
    `tests/test_${base}.py`,
    `${dir === '.' ? '' : dir + '/'}test_${base}.py`,
  ];
  return [...new Set(candidates)].filter((c) => c !== rel);
}

/**
 * Note naming the covering test file(s) the model has not read yet,
 * appended to an edit result. '' when none exist or all were read.
 * `exists` is injectable for tests; `readPaths` is what the model
 * has already inspected this turn.
 */
export function relatedTestNote(root, relPath, { readPaths = [], exists = existsSync } = {}) {
  const read = new Set([...readPaths].map((p) => String(p).replace(/\\/g, '/')));
  const found = relatedTestCandidates(relPath)
    .filter((c) => !read.has(c) && exists(path.join(root, c)));
  if (!found.length) return '';
  return `\n[Context] ${relPath} is covered by ${found.join(', ')}, which you have not read this turn. ` +
    'Read it before finishing and run it after your change; a check that does not exercise this file proves nothing about it.';
}

/**
 * Floundering escalation: after repeated failure the next provider
 * call should prefer the strongest rungs instead of letting the
 * same rung grind. Returns the new route or null when already
 * heavy / routing is not the caller's to change. Manual model
 * choice still wins at the call site.
 */
export function escalatedRoute(route) {
  if (!route || route.routeClass === 'heavy') return null;
  return { routeClass: 'heavy', reason: 'escalated after repeated failure' };
}
