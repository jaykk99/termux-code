/**
 * Multi-stage task flow (Claude Code style, 4 stages): understand -> plan ->
 * implement -> verify -> done.
 *
 * Pure, testable stage tracker. No model, network or filesystem access here:
 * bin/termux-code.mjs owns the turn loop and calls these helpers — it creates
 * one flow per turn, records evidence from tool results, calls
 * stageFinishGate() before accepting a finish, and calls searchFirstGate()
 * for current-facts prompts. See AUDIT.md Addendum 5 for the gaps this
 * closes (no stage state existed before; research tasks could end as a prose
 * summary with no file written and no verification).
 */

import { canonicalizeUrl, checkCitations, needsHowYouKnow, howYouKnowCheck } from './citations.mjs';

export const STAGES = Object.freeze(['understand', 'plan', 'implement', 'verify', 'done']);

/** Evidence lists are capped so a long run cannot grow state without bound. */
export const MAX_EVIDENCE = 50;

/**
 * Patterns that mark a prompt as asking about current/changing facts — the
 * kind of question a model with an old knowledge cutoff must not answer from
 * memory. Tunable: add/remove a pattern here and needsCurrentFacts() follows.
 * Kept as plain regexes (no dates or network) so the detector stays pure.
 */
export const CURRENT_FACTS_PATTERNS = Object.freeze([
  // Explicit year/date: "in 2026", "the 2025 release".
  /\b20(?:25|26|27)\b/,
  // "as of <date>" / "as of now".
  /\bas of\b/i,
  // Recency words: latest, current, newest, recent, today, now.
  /\b(?:latest|current|newest|recent|today|now)\b/i,
  // Changing-fact nouns: price, version, release, news.
  /\b(?:price|version|release|news)\b/i,
  // "what is the <version|price|status|latest ...>" — a question about a
  // live value, not a timeless explanation ("what is the event loop").
  /\bwhat(?:'s| is) the\b[^.?!]{0,60}\b(?:version|price|status|latest)\b/i,
  // A request for citations or sources: the answer must name the URLs it
  // used, not paraphrase from memory ("with citations to the URLs you
  // used", "find sources"). Live 2026-12-10: the research task asked for
  // citations and saved research.md with none, because no pattern matched
  // it and the citation gate never fired.
  /\bcitations?\b/i,
  /\bsources\b/i,
]);

/**
 * Fresh flow for one task. `outputFile` is the deliverable the prompt names
 * (e.g. "Save it as research.md"), or null when the task names none.
 */
export function createStageFlow(prompt, { outputFile, citationRequired = false } = {}) {
  return {
    stage: 'understand',
    prompt: String(prompt ?? ''),
    outputFile: outputFile ?? null,
    citationRequired: citationRequired === true,
    evidence: { inspected: [], planSteps: [], changed: [], checks: [] },
    searches: 0,
    fetches: 0,
    searchedFirst: false,
    citations: [],
    // Canonical final URLs actually fetched this run (successful
    // fetch_url calls only, post-redirect, tracking params stripped:
    // lib/citations.mjs). The citation gate checks the saved file /
    // chat answer against this list, not against the model's claims:
    // a URL only counts when it was fetched and then cited.
    fetchedUrls: [],
    // Fetched source text per URL (capped), for the research gate's
    // claim-vs-source check. URLs alone cannot prove a fact.
    fetchedSources: [],
    // Set when web_search reported every route blocked/down: the
    // citation gate then demands an honest gap line, not citations
    // to sources nobody retrieved.
    searchUnavailable: null,
  };
}

function pushCapped(list, value, key) {
  const k = key ?? (typeof value === 'string' ? value : JSON.stringify(value));
  if (list.some((item) => (typeof item === 'string' ? item : JSON.stringify(item)) === k)) return;
  if (list.length >= MAX_EVIDENCE) return;
  list.push(value);
}

/**
 * Record one piece of stage evidence. `event` is
 * { kind: 'inspected'|'plan'|'changed'|'checked'|'searched'|'fetched'|'cited',
 *   value }.
 * - inspected: a file path or URL read/explored (string).
 * - plan: one plan step (string).
 * - changed: a file written/edited (string).
 * - checked: { command, status: 'passed'|'failed'|'timeout' }.
 * - searched: a web_search query (string); bumps `searches`.
 * - fetched: a fetched URL (string); bumps `fetches`.
 * - cited: a URL cited in the answer/output (string).
 * Lists dedupe and cap at 50 entries. `searchedFirst` flips true once the
 * run has done at least one search AND one fetch.
 */
export function recordStageEvidence(state, event) {
  const { kind, value } = event ?? {};
  switch (kind) {
    case 'inspected':
      if (typeof value === 'string' && value) pushCapped(state.evidence.inspected, value);
      break;
    case 'plan':
      if (typeof value === 'string' && value) pushCapped(state.evidence.planSteps, value);
      break;
    case 'changed':
      if (typeof value === 'string' && value) pushCapped(state.evidence.changed, value);
      break;
    case 'checked':
      if (value && typeof value.command === 'string') {
        pushCapped(state.evidence.checks, { command: value.command, status: value.status ?? 'failed' });
      }
      break;
    case 'searched':
      state.searches += 1;
      break;
    case 'fetched': {
      state.fetches += 1;
      // Canonicalize on record so utm/fragment/trailing-slash/http
      // variants of one page are one piece of evidence, not a
      // cross-check. Non-http values record no URL evidence.
      const canonical = canonicalizeUrl(typeof value === 'object' ? value?.url : value);
      if (canonical) {
        pushCapped(state.evidence.inspected, canonical);
        pushCapped(state.fetchedUrls, canonical);
        const text = typeof value === 'object' ? String(value?.text ?? '').slice(0, 20000) : '';
        if (text && !state.fetchedSources.some((f) => f.url === canonical)) {
          if (state.fetchedSources.length < MAX_EVIDENCE) {
            state.fetchedSources.push({
              url: canonical, text,
              fetchedAt: value?.fetchedAt || new Date().toISOString(),
              sourceDate: typeof value === 'object' ? String(value?.sourceDate ?? '') : '',
            });
          }
        }
      }
      break;
    }
    case 'search-unavailable':
      state.searchUnavailable = {
        query: typeof value?.query === 'string' ? value.query : '',
        tried: Array.isArray(value?.tried) ? [...value.tried] : [],
      };
      break;
    case 'cited':
      if (typeof value === 'string' && value) pushCapped(state.citations, value);
      break;
    default:
      break;
  }
  if (state.searches > 0 && state.fetches > 0) state.searchedFirst = true;
  return state;
}

/**
 * Deterministic per-stage completion criteria. No model judgement involved:
 * - understand: at least 1 inspected file/URL, OR at least 1 search + 1
 *   fetch (the research-task path — a task with no files to inspect).
 * - plan: at least 1 plan step recorded.
 * - implement: the named outputFile written (when one is set) OR at least 1
 *   changed file; with no output file, any changed evidence counts.
 * - verify: at least 1 check recorded with status 'passed'.
 * - done: already finished.
 */
export function stageComplete(state) {
  switch (state.stage) {
    case 'understand':
      return state.evidence.inspected.length > 0 || (state.searches > 0 && state.fetches > 0);
    case 'plan':
      return state.evidence.planSteps.length > 0;
    case 'implement':
      if (state.outputFile) {
        return state.evidence.changed.includes(state.outputFile) || state.evidence.changed.length > 0;
      }
      return state.evidence.changed.length > 0;
    case 'verify':
      // Research deliverables verify through the research gate
      // against fetched sources, never a local check: a syntax pass
      // or a side verify script with hardcoded data proved nothing
      // about accuracy live 2026-12-17, yet completed this stage.
      if (isResearchDeliverable(state)) {
        return state.evidence.checks.some((check) =>
          check.status === 'passed' && /^research gate\b/i.test(check.command));
      }
      if (state.evidence.checks.some((check) => check.status === 'passed')) return true;
      // Output-file tasks verify by readback, not a test command:
      // live 2026-12-16 version.txt written step 3, read back step 4,
      // bash-verified steps 6/8, stage gate still blocked to timeout.
      return Boolean(state.outputFile &&
        state.evidence.changed.includes(state.outputFile) &&
        state.evidence.inspected.some((v) => String(v).includes(state.outputFile)));
    case 'done':
      return true;
    default:
      return false;
  }
}

/** Human-readable list of what the current stage is still missing. */
export function stageMissing(state) {
  switch (state.stage) {
    case 'understand':
      return ['inspect at least one file or URL, or run a web_search and fetch_url pair'];
    case 'plan':
      return ['record at least one plan step'];
    case 'implement':
      return state.outputFile
        ? [`write the output file ${state.outputFile} (or another changed file)`]
        : ['change at least one file'];
    case 'verify':
      return isResearchDeliverable(state)
        ? ['pass the research gate against the fetched sources (a local check or side verify script does not verify research)']
        : ['record at least one check with status passed'];
    case 'done':
      return [];
    default:
      return [`reach a known stage (current stage is ${JSON.stringify(state.stage)})`];
  }
}

/**
 * Move to the next stage, but only when the current stage is complete.
 * @returns {{advanced:true, stage:string}|{advanced:false, reason:string}}
 */
export function advanceStage(state) {
  if (state.stage === 'done') {
    return { advanced: false, reason: 'Already at the final stage (done).' };
  }
  if (!stageComplete(state)) {
    const missing = stageMissing(state);
    return {
      advanced: false,
      reason: `Cannot leave stage '${state.stage}': ${missing.join('; ')}.`,
    };
  }
  const next = STAGES[STAGES.indexOf(state.stage) + 1];
  state.stage = next;
  return { advanced: true, stage: next };
}

/**
 * Per-stage finish gate: null when the current stage is complete, otherwise
 * a short nudge telling the model what this stage still needs (one line per
 * missing item). The turn loop calls this before accepting a finish.
 */
export function stageFinishGate(state) {
  if (stageComplete(state)) return null;
  const lines = [`Stage '${state.stage}' is not complete yet:`];
  for (const item of stageMissing(state)) lines.push(`- ${item}.`);
  return lines.join('\n');
}

/**
 * Finish-time stage gate: null when nothing blocks finishing, otherwise
 * the nudge for the stage that still needs work. Only the verify stage
 * can block a run that already changed files: the work itself proves the
 * understand/plan/implement stages happened (a Dec 10 understand-stage
 * hard stop broke pinned finish-path contracts), and demanding a plan
 * step at finish would stall runs that never used the todo tool, whose
 * plan evidence is the only kind recorded. Implemented by asking
 * stageFinishGate about a shallow copy set to the verify stage, so the
 * real flow is never mutated. A run with no implementation evidence
 * gets the plain gate: nothing to verify, so nothing to force.
 */
export function finishStageGate(state) {
  if (state.stage === 'done') return null;
  if (state.evidence.changed.length > 0) {
    if (stageComplete({ ...state, stage: 'verify' })) return null;
    return stageFinishGate({ ...state, stage: 'verify' });
  }
  return stageFinishGate(state);
}

/** True when the prompt asks about current/changing facts (see patterns). */
export function needsCurrentFacts(prompt) {
  const text = String(prompt ?? '');
  if (!text) return false;
  return CURRENT_FACTS_PATTERNS.some((pattern) => pattern.test(text));
}

/**
 * Search-first gate for current-facts prompts. Returns null when the prompt
 * does not need current facts, or once the run has searched AND fetched;
 * otherwise returns the nudge the loop must send before letting the model
 * answer from memory.
 */
export function searchFirstGate(state, prompt) {
  if (!needsCurrentFacts(prompt)) return null;
  if (state.searches > 0 && state.fetches > 0) return null;
  return (
    'This question needs current information. Use web_search and fetch_url to get up-to-date ' +
    'facts before answering; do not answer from memory.'
  );
}

/**
 * True when the saved file must cite fetched URLs: the task needs
 * current facts AND names an output file to save the answer into.
 */
export function citationsRequired(state) {
  return Boolean(state.outputFile) && (state.citationRequired || needsCurrentFacts(state.prompt));
}

/**
 * Check saved-file text against the URLs actually fetched this run.
 * Pure: no filesystem access, the caller reads the file.
 *
 * Bar: min(2, fetched distinct registrable domains) cited, each by an
 * exact canonical fetched page in the text (scheme-less, trailing
 * slash, http/https and tracking-param variants fold). One cited URL
 * no longer passes a five-source, three-domain research file, and
 * two pages on one domain are one independent source, not two.
 * See lib/citations.mjs checkCitations for the full result shape
 * ({required, present, missing, fetchedDomains, citedDomains,
 * missingDomains, requiredDomains, ok}).
 */
function citationEvidence(state) {
  return (state?.fetchedUrls ?? []).map((url) => {
    const source = state?.fetchedSources?.find((s) => s.url === url);
    return source ? { ...source, url } : url;
  });
}

export function citationsInText(state, text) {
  // Saved research: enforce URLs, domains and source dates here; claim
  // vs fetched-text span checking is the research gate's job (it also
  // checks codenames, contradictions and EOL context). Passing no text
  // keeps the stop reason research_unverified for invented facts.
  const evidence = citationEvidence(state).map((e) =>
    typeof e === 'string' ? e : { url: e.url, sourceDate: e.sourceDate, fetchedAt: e.fetchedAt });
  return checkCitations(evidence, text, {
    required: citationsRequired(state),
    cap: 2,
    searchUnavailable: Boolean(state?.searchUnavailable),
  });
}

/**
 * True when a chat answer (no output file: the answer is the
 * deliverable) must cite a fetched URL: the prompt needs current
 * facts. Plain chat without current facts is never gated, and a
 * saved-research task is judged by citationsInText on the file, not
 * double-gated on its summary.
 */
export function chatCitationsRequired(state) {
  return !state.outputFile && needsCurrentFacts(state.prompt);
}

/** Chat-answer citation check: at least 1 fetched URL cited. */
export function chatCitationsInText(state, text) {
  return checkCitations(citationEvidence(state), text, {
    required: chatCitationsRequired(state),
    cap: 1,
    searchUnavailable: Boolean(state?.searchUnavailable),
  });
}

/** True when the prompt asks how the answer knows / to show the excerpt. */
export function howYouKnowRequired(state) {
  return needsHowYouKnow(state?.prompt ?? '');
}

/** Chat-answer "how do you know" check against fetched source text. */
export function chatHowYouKnowCheck(state, text) {
  return howYouKnowCheck(state?.prompt ?? '', text, state?.fetchedSources ?? []);
}

/** Saved-file "how do you know" check against fetched source text. */
export function researchHowYouKnowCheck(state, text) {
  return howYouKnowCheck(state?.prompt ?? '', text, state?.fetchedSources ?? []);
}

/** Document deliverable extensions a research task saves into. */
export const RESEARCH_DOC_RE = /\.(?:md|markdown|txt|rst|adoc|html?)$/i;

/**
 * A research deliverable: current-facts/citation task saving a
 * document. Its verification is the research gate against fetched
 * sources — not syntax, not a local test command, not a side script.
 */
export function isResearchDeliverable(state) {
  if (!state?.outputFile || !RESEARCH_DOC_RE.test(state.outputFile)) return false;
  if (!citationsRequired(state)) return false;
  // A bare changing-fact noun is not research: "write version to
  // version.txt and verify" arms citationsRequired on the word
  // version, but its verification is readback, not source accuracy.
  return state.citationRequired === true ||
    /\b(?:research|citations?|sources?|latest|current|newest|recent|news|price)\b/i.test(state.prompt || '');
}

/**
 * A side verify/check script: model-written scaffolding whose whole
 * job is to assert the deliverable is right, usually with the same
 * hardcoded data it is supposed to check. Running it proves nothing.
 */
export function isSideVerifyScript(filePath) {
  const base = String(filePath ?? '').split('/').pop() || '';
  return /^(?:verify|check|validate|fact[-_]?check|research[-_]?check|verify[-_]?research|check[-_]?research)[\w.-]*\.(?:mjs|cjs|js|py|sh)$/i.test(base) ||
    /^(?:verify|check|validate|research)[\w.-]*\.(?:test|spec)\.(?:mjs|cjs|js)$/i.test(base);
}

/**
 * True when every changed file is the research document itself,
 * another document, or side verify scaffolding — no real code
 * deliverable that a local check could verify. Empty changed counts:
 * the prompt alone must not force local checks before anything lands.
 */
export function researchOnlyChanges(state, changed) {
  if (!isResearchDeliverable(state)) return false;
  for (const file of changed ?? []) {
    const p = String(file ?? '');
    if (!p || p === '(project files)') continue;
    if (RESEARCH_DOC_RE.test(p)) continue;
    if (isSideVerifyScript(p)) continue;
    if (p.split('/').pop() === 'TODO.md') continue;
    return false;
  }
  return true;
}

/**
 * The file a check command runs, when it runs a side verify script
 * directly (`node verify.mjs`, `python check_facts.py`,
 * `node --check verify.mjs`, `node verify.test.mjs`). Null otherwise.
 */
export function sideVerifyScriptInCommand(command) {
  const cmd = String(command ?? '').trim().replace(/^cd [\w./-]+ && /, '');
  const m = /^(?:node(?: --check| --test)?|python3?|sh|bash) (?:\.\/)?([\w./-]+\.(?:mjs|cjs|js|py|sh))\b/.exec(cmd);
  if (!m) return null;
  return isSideVerifyScript(m[1]) ? m[1] : null;
}
