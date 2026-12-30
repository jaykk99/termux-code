/**
 * Research how, build it insanely well, create what is missing
 * (owner, 2026-12-13: "It needs to be better, like it should
 * research how to do something when I tell it, and it should do
 * it insanely good. And if it needs to make a file that it
 * doesn't have, it can, you know.").
 *
 * Research-first (lib/research-first.mjs) covers integration
 * tasks: docs before endpoints. This module widens the habit to
 * any non-trivial build task. Before writing files the model
 * researches how the best version is done, plans from what it
 * found, builds to that standard instead of the minimal passing
 * version, and self-reviews against the researched standard
 * before finishing. A needed file, directory or config that does
 * not exist is created with honest starter content, never a
 * stopping point and never filled with fabricated records (the
 * no-simulation gate still applies).
 *
 * Deterministic half, like the other gates: prompts carry the
 * quality bar (lib/agent.mjs), the turn start injects a
 * research-how note on build tasks, and the finish gate in
 * bin/termux-code.mjs allows exactly one self-review nudge,
 * claimed from the shared finish-nudge budget so natural stop
 * still bounds the whole stop path.
 */

/** Self-review nudges per turn: one honest pass, never a loop. */
export const MAX_SELF_REVIEW_NUDGES = 1;

/** The quality bar as the native-tool routes read it (SYSTEM_PROMPT). */
export const QUALITY_RULE = [
  'Do it insanely well, not minimally:',
  '- On any non-trivial build task (a page, app, tracker, script, tool,',
  '  game, dashboard...), research how the best version is done before',
  '  writing files: web_search for how it is done well and what the best',
  '  examples look like, fetch_url the actual example/docs pages (search',
  '  snippets alone are not research), and cross-check anything the code',
  '  will depend on against a second source. If sources contradict,',
  '  note it and prefer the official docs. Then plan in todo_write from',
  '  what you found. A few searches, then build; do not gather forever,',
  '  and do not just start typing from memory.',
  '- In an existing codebase, read the neighbouring code and its tests',
  '  before writing: match the style, naming, structure and error',
  '  handling already there instead of importing your own. Plan before',
  '  writing on anything non-trivial, handle edge cases and errors, and',
  '  write or run tests that exercise what you built.',
  '- Build the best version the research supports: complete, polished,',
  '  edge cases handled, structured like the good examples. The minimal',
  '  version that barely passes is not done.',
  '- Before finishing a build task, self-review: compare the result',
  '  against what the research showed good looks like, fix the gaps,',
  '  then verify with a real check.',
  '- Every stated requirement is an acceptance criterion. When you write',
  '  tests, each criterion needs a test that would FAIL if the criterion',
  '  were violated, at its boundary, not just the happy path: "ids are',
  '  never reused" means remove the highest id, add again, and assert a',
  '  fresh id; "case-insensitive" means search with different casing.',
  '  A test suite that passes while a requirement is broken is not',
  '  verification. Run the full test command (bare `node --test`, not',
  '  one file) before finishing.',
  '- If a needed file, directory, config or manifest does not exist,',
  '  create it with sensible real content and keep going. A missing',
  '  file is never a reason to stop. Created data files hold real',
  '  structure and an honest empty or starter state, labelled as such;',
  '  never fabricated records to look finished.',
].join('\n');

const BUILD_VERB =
  /\b(?:build|create|make|write|develop|design|implement|code|generate|set\s*up|put\s+together|improve|upgrade|redo|rebuild)\b/i;
const ARTIFACT =
  /\b(landing\s+page|web\s?site|web\s?app|website|webpage|page|app|application|tracker|dashboard|script|tool|cli|bot|game|portfolio|store|shop|calculator|timer|todo(?:\s+list|\s+app)?|notes?\s+app|budget|invoice|program|utility|extension|plugin|server|spreadsheet|presentation|slides?|resume|form|chatbot|editor|player|converter|generator|planner|calendar|quiz|storefront)\b/gi;
// Trivial or non-build asks never trip research-how, even when they
// mention an artifact: a typo fix on a landing page is not a build.
const TRIVIAL =
  /^\s*(?:please\s+)?(?:fix|debug|rename|delete|remove|move|copy|explain|describe|review|check|what|why|how\s+(?:does|do|is)|is|are|can\s+you\s+tell|tell\s+me)\b/i;
const TYPO_ONLY = /\b(?:typo|spelling)\b/i;
// Creating a file to fix something existing is a repair, not a
// research-how build ("create a script file app.js that fixes the
// parser"), unless the ask is explicitly a new/from-scratch build.
const FIX_PURPOSE = /\b(?:fix|fixes|fixing|debug|repair)\b/i;
const NEW_BUILD = /\b(?:from scratch|brand new|new)\b/i;
const OFFLINE = /\b(?:offline|no\s+(?:web|internet|search)|don'?t\s+search|do\s+not\s+search|without\s+searching)\b/i;

/**
 * Is this a non-trivial build task that should research how first?
 * True when a build verb meets a product artifact ("make me a good
 * landing page", "build a budget tracker", "write a script that
 * renames my photos"). Trivial edits and questions do not trip it:
 * a false gate on small work teaches the model to ignore it and
 * breaks natural stop. Integration tasks also return true here;
 * the caller layers this note under the research-first note.
 *
 * @returns {{needed:boolean, topic:string, offline:boolean}}
 */
export function buildTaskNeed(prompt) {
  const text = String(prompt ?? '');
  if (!text.trim() || TRIVIAL.test(text) || TYPO_ONLY.test(text) ||
      (FIX_PURPOSE.test(text) && !NEW_BUILD.test(text))) {
    return { needed: false, topic: '', offline: false };
  }
  // A local fixture task (a test site already in the workspace) is not a
  // web-research build: web search is often blocked in the live sandbox and
  // "research first" sent round-7 c1 into minutes of web_search loops and
  // todo drift instead of writing scraper.py (server artifact in the prompt
  // triggered it). The prompt's own local files are the whole spec.
  if (/\b(?:local\s+fixture(?:\s+site)?|fixture\s+site|local\s+http\.server)\b/i.test(text)) {
    return { needed: false, topic: '', offline: true };
  }
  // Longest artifact phrase wins ("landing page" over "page",
  // "tracker" over "budget" in "budget tracker" by later position
  // on a length tie), so the note names the thing being built.
  const matches = [...text.matchAll(ARTIFACT)];
  if (!matches.length || !BUILD_VERB.test(text)) {
    return { needed: false, topic: '', offline: false };
  }
  const artifact = matches.reduce((best, m) =>
    (m[1].length >= best[1].length ? m : best), matches[0]);
  return {
    needed: true,
    topic: artifact[1].toLowerCase().replace(/\s+/g, ' '),
    offline: OFFLINE.test(text),
  };
}

/**
 * Turn-start research-how note for a build task, or null. Bounded
 * on purpose: a few searches inside the natural-stop research
 * budgets, then build. An offline ask researches the workspace
 * instead of the web; the quality bar does not change.
 */
export function researchHowNote(prompt) {
  const need = buildTaskNeed(prompt);
  if (!need.needed) return null;
  const lines = [`[Research how first] This is a build task (${need.topic}).`];
  if (need.offline) {
    lines.push(
      'The owner asked for offline work: do not web_search. Study the best examples already in the workspace first, ' +
      'then plan in todo_write from what you found and build the best version that standard supports.',
    );
  } else {
    lines.push(
      `Before writing files, research how the best ${need.topic} is done: web_search for how it is done well and what the best examples look like, ` +
      'fetch_url the actual best examples or docs pages (snippets alone are not research), cross-check anything the code depends on against a second source, ' +
      'then plan in todo_write from what you found. If sources contradict, note it and prefer official docs. ' +
      'Keep it bounded: a few searches, then build. Do not gather forever and do not just start typing from memory.',
    );
  }
  lines.push(
    'Build it insanely well, not minimally: complete, polished, edge cases handled, structured like the good examples. ' +
    'If a needed file, directory, config or manifest does not exist, create it with sensible real content and keep going; ' +
    'a created data file holds real structure and an honest empty or starter state, never fabricated records. ' +
    'Before finishing, self-review the result against the researched standard, fix the gaps, then verify with a real check. ' +
    'Every stated requirement is an acceptance criterion: tests must cover each one at its boundary with a case that would fail if it were violated (for example "ids never reused" means remove the highest id, add again, assert a fresh id), and run the full test command, not one file, before finishing.',
  );
  return lines.join('\n');
}

/**
 * The one self-review finish nudge. `researched` says whether any
 * successful search/fetch evidence exists this turn; without it
 * the nudge sends the model to research how now and compare,
 * because building from memory is the failure this gate exists
 * to catch. After this nudge the turn finishes through the normal
 * gates either way: quality gets one honest pass, not a loop.
 */
export function selfReviewNudge(need, { researched = false, shallow = false } = {}) {
  const topic = need?.topic || 'build';
  const lines = ['[Self-review] Before finishing, one quality pass.'];
  if (!researched && !need?.offline) {
    lines.push(
      `This ${topic} was built with no research-how evidence this turn. Search now for how the best ${topic} is done, ` +
      'fetch_url one good example, and compare your result against it.',
    );
  } else if (shallow && !need?.offline) {
    lines.push(
      `Research this turn was shallow (a search or one page, no cross-check). Fetch one more independent source on how the best ${topic} is done, ` +
      'note any contradiction with what you built on, and compare your result against both.',
    );
  } else {
    lines.push(
      `Compare the result against what your research showed a good ${topic} looks like: completeness, polish, ` +
      'structure, edge cases, error handling, and anything the good examples have that yours is missing.',
    );
  }
  lines.push(
    'Fix the gaps you find now. In an existing codebase, check the result matches neighbouring style and tests. Create any needed file, directory or config that does not exist yet, with honest starter content and no fabricated data. ' +
    'Then rerun the check that exercises it and give the final answer. If it already matches the standard, say so briefly and finish; do not polish forever.',
  );
  return lines.join('\n');
}

/**
 * Create-it guidance appended to missing-file tool results, so a
 * read of a file that is not there yet points at creating it
 * instead of stopping. The typo guard stays: a wrong path should
 * be corrected, not created.
 */
export const MISSING_FILE_CREATE_HINT =
  ' If the task needs this file and it does not exist yet, create it with write_file (sensible real content, honest starter state, no fake data) and keep going; a missing file is not a blocker. If the path may be a typo, check the closest match or list the parent folder first.';
