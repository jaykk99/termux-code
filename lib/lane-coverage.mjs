/**
 * Compound-deliverable coverage for deterministic lanes.
 *
 * Lanes are first-match: an explain lane can satisfy the explain half of
 * "explain and fix X and write Y" and the caller used to mark the whole
 * task verified. A lane may only verified-exit when every deliverable
 * the ask names is covered by what the lane actually produced; anything
 * uncovered continues to the model path with the lane work as state.
 */
import { classifyPromptFiles, classifyTaskKinds } from './slices.mjs';

const VERB_CLASSES = [
  ['fix', /\b(?:fix|debug|repair|patch)\b/i],
  ['explain', /\b(?:explain|describe|why does|how does)\b/i],
  ['write', /\b(?:write|create|build|implement|add|generate)\b/i],
  ['research', /\b(?:research|investigate|compare|look up|find out)\b/i],
  ['quote', /\b(?:quote|invoice|estimate)\b/i],
  ['test', /\b(?:add tests?|write tests?|test it|verify|run the tests?)\b/i],
  ['refactor', /\b(?:refactor|extract|rename|restructure)\b/i],
  ['docs', /\b(?:document|readme|changelog)\b/i],
];

export function promptVerbClasses(prompt) {
  const text = String(prompt ?? '');
  return VERB_CLASSES.filter(([, re]) => re.test(text)).map(([name]) => name);
}

/**
 * laneCoverage(prompt, out, {lane}) -> {covered, uncoveredFiles,
 * uncoveredVerbs, complete}. out: {answer, filesChanged|files, verified}
 */
export function laneCoverage(prompt, out = {}, { lane = '' } = {}) {
  const text = String(prompt ?? '');
  const { deliverables, updates } = classifyPromptFiles(text);
  const owedFiles = [...new Set([...deliverables, ...updates])];
  const produced = new Set([
    ...(out.filesChanged || []), ...(out.files || []),
    ...(out.changedFiles || []),
  ].map((f) => String(f).replace(/^\.\//, '')));
  const answer = String(out.answer || '');
  const repairLike = ['repair', 'fault', 'explain-fix', 'hardening', 'filter-red-team'].includes(lane);
  const uncoveredFiles = owedFiles.filter((f) => !produced.has(f)
    && !(out.verified && answer.includes(f) && lane !== 'explain')
    // A repair lane that landed a verified fix covers the named target
    // even when the fix landed in a sibling file (missing module).
    && !(repairLike && produced.size > 0 && updates.includes(f)));
  const verbs = promptVerbClasses(text);
  const { compound } = classifyTaskKinds(text);
  const laneVerbs = {
    explain: ['explain'],
    'explain-fix': ['explain', 'fix'],
    repair: ['fix'],
    fault: ['fix'],
    'write-tests': ['test', 'write'],
    extract: ['refactor'],
    research: ['research'],
    'business-money': ['quote', 'write'],
    rename: ['refactor'],
    'add-export': ['write'],
    'exact-string': ['write'],
    hardening: ['fix'],
    'filter-red-team': ['fix'],
    'contract-audit': ['research'],
    ambiguous: [],
  };
  const coveredVerbs = new Set(laneVerbs[lane] || []);
  // A lane that produced every owed file covers write-ish verbs even if
  // its class name differs; uncovered files already block below.
  if (!uncoveredFiles.length && produced.size) {
    coveredVerbs.add('write'); coveredVerbs.add('docs');
  }
  const uncoveredVerbs = compound
    ? verbs.filter((v) => !coveredVerbs.has(v) && v !== 'test')
    : [];
  // "explain and fix": explain alone never completes, even with no files.
  const complete = uncoveredFiles.length === 0 && uncoveredVerbs.length === 0;
  return {
    covered: owedFiles.filter((f) => !uncoveredFiles.includes(f)),
    uncoveredFiles,
    uncoveredVerbs,
    verbs,
    compound,
    complete,
  };
}

/** Note handed to the model path when a lane covered only part. */
export function lanePartialNote(lane, coverage, out = {}) {
  const bits = [];
  if (coverage?.uncoveredFiles?.length) bits.push(`still owed: ${coverage.uncoveredFiles.join(', ')}`);
  if (coverage?.uncoveredVerbs?.length) bits.push(`still to do: ${coverage.uncoveredVerbs.join(', ')}`);
  const did = (out.filesChanged || out.files || []).join(', ');
  return `[${lane} lane covered part of this compound task${did ? ` (${did})` : ''}; ${bits.join('; ') || 'finish the rest'}. Continue from the current disk state; do not redo covered work.]`;
}
