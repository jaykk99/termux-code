/**
 * Task-drift guard (J, 2026-12-17): "sometimes it doesn't know what
 * task it's actually doing, like it gets caught up in something else."
 *
 * The spec anchor (lib/spec-files.mjs) pinned deliverables once, as a
 * user note at turn start. Twenty tool results later it was buried:
 * nothing in the live context said what the task was, which
 * deliverables were still open, or that a side quest was a side
 * quest. Finish gates caught drift at the end; the steps were already
 * spent.
 *
 * This module keeps the anchor pinned and judges drift while it
 * happens:
 *   - taskAnchor() extracts the goal, named deliverables, pinned
 *     values/commands and the check from the original prompt.
 *   - withTaskAnchor() rewrites a marked block in the system message
 *     every step (same pattern as runtime planning), so the verbatim
 *     ask and the open deliverables are always in context, never
 *     buried under tool output.
 *   - driftStep() flags a step that serves no named deliverable:
 *     writing an unrelated file while a named one is missing, or
 *     researching on after work has started / past a small allowance.
 *     The caller caps the streak, re-anchors, escalates the route on
 *     repeat drift, and records side work in metrics for the report.
 *
 * Pure functions only. No tool, permission or provider decisions.
 */
import { creationNamedFiles, updateNamedFiles, specLiterals, specCommands, specFiles } from './spec-files.mjs';
import { isTestFilePath } from './verify.mjs';

const START = '\n\n<!-- termux-code:task-anchor:start -->\n';
const END = '\n<!-- termux-code:task-anchor:end -->';
const ANCHOR_RE = /\n\n<!-- termux-code:task-anchor:start -->\n[\s\S]*?\n<!-- termux-code:task-anchor:end -->/g;

const oneLine = (v, max) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max);

// Audit 469: the 467 lexicon (never/must/only/exact/required) missed
// the constraints owners actually phrase as budget/deadline/bans:
// "Avoid paid tools", "No signups", "Under $50", "By Friday",
// "Without asking", "Forbidden: prod". Ranked budget head, then
// never/ban, then deadline, then must, then only/exact, so a trailing
// budget or NEVER survives the cap over earlier must/only filler.
// Budget/deadline patterns are amount/date-bound so "by the way",
// "under the hood" and "no problem" stay non-constraints.
// Audit 501 spelled budget: 'budget under fifty dollars' /
// 'one hundred dollars total' is the same budget tier as $50.
const SPELLED_AMOUNT501 = String.raw`(?:a|an|zero|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundred|thousand|million)(?:[-\s]+(?:and\s+)?(?:one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundred|thousand|million))*\s+(?:dollars?|usd|cad|bucks?)`;
const BUDGET_RE = new RegExp(String.raw`\b(?:under|below|at most|no more than|less than|max(?:imum)?|budget|cap(?:ped)?(?: at)?|within|up to|spend(?:ing)? limit|ceiling)\b[^.!?;]{0,24}?(?:\$\s?\d[\d,.]*|\d[\d,.]*\s*(?:dollars?|usd|cad|bucks?)|${SPELLED_AMOUNT501})\b|(?:\$\s?\d[\d,.]*|${SPELLED_AMOUNT501})\s*(?:max(?:imum)?|budget|cap|limit|ceiling|or less|total)\b`, 'i');
const NEVER_RE = /\b(?:never|must not|do not|don't|forbidden|prohibited|banned|not allowed|off[- ]limits|avoid|refrain from|stay away from|keep out of)\b|\bwithout\s+(?:\w+ing|any\s+(?:permission|approval|consent)|permission|approval|consent)\b|\bno\s+(?:sign-?ups?|accounts?|paid|payments?|cards?|fees?|costs?|ads?|tracking|subscriptions?|purchases?|installs?|downloads?|uploads?|e-?mails?|calls?|texts?|spam|prod(?:uction)?|deletions?|deletes?|signing up)\b/i;
const DEADLINE_RE = /\b(?:by|before|due|deadline|no later than|ready by|finish(?:ed)? by|deliver(?:ed)? by)\b[^.!?;]{0,20}?\b(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday|mon|tue|tues|wed|thu|thur|thurs|fri|sat|sun|tomorrow|tonight|eod|end of (?:the )?(?:day|week)|jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?|\d{1,2}(?::\d{2})?\s*(?:am|pm)|\d{4}-\d{2}-\d{2}|\d{1,2}\/\d{1,2}(?:\/\d{2,4})?)\b|\bdeadline\b|\bdue date\b/i;
const MUST_RE = /\b(?:must|required|requirement|mandatory)\b/i;
const OTHER_CONSTRAINT_RE = /\b(?:only|exact|exactly)\b/i;
const CONSTRAINT_TIERS = [
  [0, BUDGET_RE], [1, NEVER_RE], [2, DEADLINE_RE], [3, MUST_RE], [4, OTHER_CONSTRAINT_RE],
];
const CONSTRAINT_RE = new RegExp(
  CONSTRAINT_TIERS.map(([, re]) => `(?:${re.source})`).join('|'), 'gi');
/** Fresh constraint regex for other modules (compaction digest
 * request clipping shares this lexicon; a shared /g regex would
 * carry lastIndex between .test calls). */
export const constraintPattern = () => new RegExp(CONSTRAINT_RE.source, 'i');
const constraintRank = (c) => {
  for (const [rank, re] of CONSTRAINT_TIERS) if (re.test(c)) return rank;
  return 4;
};
/**
 * Constraint clauses from the full prompt (audit 467, lexicon and
 * per-occurrence windows audit 469). Ranked budget, never/ban,
 * deadline, must, only/exact so trailing hard constraints survive
 * the cap. A long clause gets ONE window per keyword occurrence:
 * windowing only the first keyword dropped a trailing never/budget
 * in the same unpunctuated sentence.
 */
export function extractConstraints(text) {
  let clauses = String(text ?? '')
    // Audit 495 question-no: 'Postgres? No SQLite' and 'Dead to
    // me: Postgres? No, SQLite' ban the questioned thing and
    // affirm the answer; split as clauses both halves misread
    // (No SQLite banned SQLite). Rewrite to the named form.
    // Audit 496: 'Postgres? No. SQLite' / 'Postgres? No: SQLite'
    // split the same way and kept Postgres; the No separator
    // (period/colon/comma/dash) is not meaning. Targeted: only
    // the questioned thing drops, other purposes stay.
    .replace(/\b(?:dead|gone|over|finished|done)(?:\s+to\s+(?:me|us))?\s*:\s*([A-Z][\w.-]*)\?\s+No\s*[.,:;—-]?\s+([A-Z][\w.-]*)/gi, 'No $1, use $2')
    .replace(/\b([A-Z][\w.-]*)\?\s+No\s*[.,:;—-]?\s+([A-Z][\w.-]*)/g, 'No $1, use $2')
    // Audit 492: 'SQLite. Period' is one final word, not a
    // bare name plus a stray clause.
    .replace(/\.\s+(period|full stop|qed|mic drop|over and out|that's final|done for good|final call)\b/gi, ', $1')
    .split(/(?<=[.!?;])\s+|\n+/)
    .map((c) => c.replace(/^[-*#>\s]+/, '').trim())
    .filter((c) => c.length >= 4);
  // Audit 494 sentence-final marker: 'SQLite. Definitely' /
  // 'Postgres. Farewell' / 'SQLite. Zorp' is one correction,
  // not a bare name plus a stray clause (493 period/QED shape
  // generalised). Merge a short trailing marker clause into a
  // short named-thing clause before it.
  clauses = clauses.reduce((acc, clause) => {
    const prev = acc[acc.length - 1];
    const prevWords = prev ? prev.split(/\s+/).filter(Boolean) : [];
    const words = clause.split(/\s+/).filter(Boolean);
    if (prev && prevWords.length <= 2 && words.length <= 3
      && !/^(?:must|never|no|not|use|using|delete|remove|check|test|run|build|fix|update|only|exact|avoid|forbidden|under|by|without|deadline|budget)\b/i.test(clause)
      && prevWords.some((w) => /^[A-Z][\w.-]*$/.test(w.replace(/,$/, '')))) {
      acc[acc.length - 1] = `${prev.replace(/\.+$/, '')}, ${clause.replace(/\.+$/, '')}`;
      return acc;
    }
    acc.push(clause);
    return acc;
  }, []);
  const seen = new Set(); const picked = [];
  // Audit 478 correction shapes owners actually use: drop/ditch/
  // swap X for Y, move from X to Y, change X to Y, no X use Y,
  // Y over X, final:/update:/revised: use Y, rather than X, in
  // place of X, X is out. 'update the file' is not a correction:
  // update/revised/final need the colon form.
  // Audit 479 shapes: switch to Y, correction: Y, actually use Y,
  // never/do not use X, X is banned, Y not X, X -> Y, scrap X,
  // new plan: Y, from now (on) use Y. Bare 'do not delete' /
  // 'never delete' are bans, not corrections — use/using required.
  // Audit 482 shapes: switching/moving/migrating/converting/
  // changing to X, change over to X, transition(ing) to X,
  // adopt(ing) X, use X for <purpose> now / going forward,
  // going forward use X, multi-target bans (X and Y are banned).
  const CORRECTION_RE = /\b(?:actually|correction|instead|change of plan|new plan|scratch that|forget that|on second thought|(?:switching|moving|migrating|converting|changing|transitioning|switched|moved|migrated|converted|changed|transitioned|switch|move|migrate|convert|change|transition)\s+(?:(?:over|back)\s+)*to\s+\S+|(?:switch(?:ing|ed)?|mov(?:ing|ed)|migrat(?:ing|ed)) from|adopt(?:ing|ed)?\s+\S+|going forward\b[^.!?;]{0,30}\buse|use\s+\S+(?:\s+for\s+\S+)?\s+(?:now|going forward|from now on)\b|\S+\s+from now on\b|from now(?: on)?\b[^.!?;]{0,30}\buse|(?:never|do not|don't|dont|must not|no longer|stop)\s+(?:use|using)\b|[A-Za-z][\w.-]*(?:\s*(?:,\s*(?:(?:and|or)\s+)?|(?:and|or)\s+)[A-Za-z][\w.-]*)*\s+(?:is|are)\s+(?:banned|forbidden|out|dead|gone)\b|(?:banned|forbidden|ban|scrap|scrapping|axe)\s+\S+|replace\b[^.!?;]{0,40}\bwith|use\b[^.!?;]{0,40}\bnot|\S+,?\s+not\s+\S+|drop\s+\S+\s+for|ditch\s+\S+|swap\s+\S+\s+for|move from\s+\S+\s+to|(?:changing|moving|migrating|converting|switching|transitioning|changed|moved|migrated|converted|switched|transitioned|change|move|migrate|convert|switch|transition)\s+\S+(?:\s*(?:,|and|or)\s*\S+)*\s+to|no\s+\S+,?\s+use\b|\S+\s+over\s+\S+|prefer\b[^.!?;]{0,40}\bover\b|rather than|in place of|forget\s+\S+|go with|use\s+\S+\s+now|now\s+use\s+\S+|(?:migrating|converting|switching|moving|transitioning|migrated|converted|switched|moved|transitioned|migrate|convert|switch|move|transition)\s+from\s+\S+(?:\s*(?:,|and|or)\s*\S+)*\s+to|go\s+back\s+to\s+\S+|revert\s+to\s+\S+|avoid\s+(?:using\s+)?\S+|retir(?:e|ed|ing)\s+\S+|\S+\s+(?:is|are)\s+(?:prohibited|retired)\b|use of\s+\S+\s+is prohibited|(?:prohibited|retired)\s*:\s*\S+|\S+\s+(?:was|has been|have been|is being)\s+replaced\s+(?:by|with)\s+\S+|(?:final\s+)?decision\s*:\s*(?:use\s+)?\S+|decision is\s+(?:to use\s+)?\S+|decided\s+(?:on|to use)\s+\S+|henceforth\b[^.!?;]{0,24}?\S+|going with\s+\S+|settl(?:e|ed|ing) on\s+\S+|(?:database|storage|db)\s+(?:is now\s+|now\s*:\s*|is\s+\S+\s+now\b)\S*|\S+\s+is the (?:database|storage) now\b)\b|\b(?:final|update|revised|revision|correction|new plan)\s*:\s*(?:use\s+)?\S+|\S+\s*(?:->|→|=>)\s*\S+/i;
  // Audit 484 grammar: avoid/no/prohibited/retired bans, slash
  // lists, passive replaced-by, decision:/henceforth/going-with/
  // settled-on and database-is-now-X never extracted or never
  // superseded. 'No Postgres' needs the capitalised thing so
  // 'no problem' stays a non-constraint (469).
  const CORRECTION_CASE_RE = /(?:^|,\s*)[Nn]o\s+(?:more\s+)?[A-Z][\w.-]*(?:\s*\/\s*[A-Z][\w.-]*)*/;
  // Audit 485 grammar: remove/kill/drop/exclude/abandon/switch
  // away/migrate off/get rid of/phase out/sunset/deprecate bans,
  // only/exclusively final use, locked/chosen/final choice, will
  // use, database:/our-database-is, and lowercase 'no postgres'
  // never extracted or superseded. 'no problem/worries/thanks'
  // stays a non-constraint via the stoplist in isCorrection.
  const CORRECTION485_RE = /\b(?:remove|kill|drop|exclude|abandon|ditch|scrap|axe|sunset|deprecate|phase out|get rid of|switch away from|migrate off|move away from|walk away from)\s+(?:using\s+|the\s+)?\S+|\b\S+\s+(?:is|are|was|were)\s+(?:deprecated|sunset|removed|excluded|abandoned|dropped|killed|phased out)\b|\buse\s+only\s+\S+|\bonly\s+[A-Za-z]\S*|\bexclusively\s+\S+|\buse\s+\S+\s+exclusively\b|^\s*[A-Za-z][\w.-]*\s+(?:only|exclusively)\b|\b(?:final|locked|chosen)(?:\s+(?:choice|database|storage))?\s*:\s*\S+|\blocked\s+(?:in\s+)?(?:on\s+)?\S+|\bchosen\s+\S+|\bfinal\s+(?:choice|database|storage)\s+(?:is\s+)?\S+|\b(?:we|i)\s+will\s+use\s+\S+|\bwe'll\s+use\s+\S+|\bwill\s+use\s+\S+|\b(?:our\s+)?(?:database|storage|db)\s*:\s*\S+|\bour\s+(?:database|storage|db)\s+is\s+\S+|\b(?:the\s+)?(?:database|storage|db)\s+is\s+(?:the\s+)?[A-Z]\S*/i;
  // Audit 486 grammar: banish/eliminate/purge/disable/block/forbid
  // bans, pick/choose, our-database-solely, solely/just use and
  // plain we-use never extracted or superseded; only-use/
  // exclusively-use extracted but captured 'use' as the final
  // thing and dropped the WRONG (nearest) clause, and use-only-
  // nothing dropped a clause too. Final-use grammar below is
  // targeted: one same-category/purpose clause, nothing drops
  // nothing.
  const CORRECTION486_RE = /\b(?:banish|eliminate|purge|disable|block|forbid|ban)\s+(?:using\s+|the\s+)?\S+|\b\S+\s+(?:is|are|was|were)\s+(?:banned|forbidden|blocked|disabled|eliminated|purged|banished)\b|\b(?:pick|choose|picked|chosen|choosing|picking)\s+(?:the\s+)?[A-Za-z]\S*|\bour\s+(?:database|storage|db)\s+(?:is\s+)?solely\s+(?:is\s+)?\S+|\bsolely\s+(?:use\s+)?[A-Za-z]\S*|\bjust\s+use\s+\S+|\bwe\s+(?:solely\s+|just\s+|only\s+|exclusively\s+)?use\s+\S+|\buse\s+\S+\s+solely\b|^\s*[A-Za-z][\w.-]*\s+solely\b|\b(?:only|exclusively)\s+use\s+\S+|\buse\s+exclusively\s+\S+/i;
  // Audit 487 grammar: standardize/consolidate/default/stick/
  // stay/commit/opt/select, it-is/X-wins/X-alone/nothing-else/
  // going-forward final use, and outlaw/blacklist/veto/reject/
  // refuse/bar/expel bans never extracted or superseded.
  const CORRECTION487_RE = /\b(?:standardize|standardise|standardizing|standardising|consolidate|consolidating|default|stick|stay|commit|opt|select|selected|selecting)\s+(?:on|to|onto|with|for)?\s*(?:the\s+)?[A-Z][\w.-]*|\bdefault\s+to\s+\S+|\bstick\s+(?:with|to)\s+\S+|\bstay\s+(?:with|on)\s+\S+|\bcommit\s+to\s+\S+|\bopt\s+for\s+\S+|\bselect\s+\S+|\bstandardiz\w*\s+on\s+\S+|\bconsolidat\w*\s+(?:on|to|onto)\s+\S+|^\s*it\s+is\s+(?:the\s+)?[A-Z][\w.-]*|^\s*(?:the\s+)?[A-Z][\w.-]*\s+(?:wins|alone)\b|\b[A-Z][\w.-]*\s+and\s+nothing\s+else\b|\buse\s+\S+\s+and\s+nothing\s+else\b|\bnothing\s+else\s*,?\s*(?:but\s+)?[A-Z][\w.-]*|\bgoing\s+forward\s*,?\s*(?:the\s+)?[A-Z][\w.-]*|^\s*(?:the\s+)?[A-Z][\w.-]*\s+going\s+forward\b|\b(?:outlaw|blacklist|veto|reject|refuse|bar|expel)\s+(?:using\s+|the\s+)?\S+|\b\S+\s+(?:is|are|was|were)\s+(?:outlawed|blacklisted|vetoed|rejected|refused|barred|expelled)\b/i;
  // Audit 488 grammar: embrace/land-on/landed-on final use,
  // X-replaces-Y, prohibit/ax bans, done:/finished: final word,
  // X-is-the-database and X-from-now-on never extracted or
  // superseded ('SQLite from now on' extracted via the old
  // \S+ rule; 'SQLite is the database' did not).
  const CORRECTION488_RE = /\b(?:embrace|embracing|embraced)\s+(?:the\s+)?[A-Z][\w.-]*|\b(?:land|landed|landing)\s+on\s+(?:the\s+)?[A-Z][\w.-]*|\b[A-Z][\w.-]*\s+replaces\s+(?:the\s+)?[A-Z][\w.-]*|\b(?:prohibit|prohibiting|ax|axing|axed)\s+(?:using\s+|the\s+)?\S+|\b\S+\s+(?:is|are|was|were)\s+(?:prohibited|axed)\b|^\s*(?:done|finished|final call|settled)\s*:\s*(?:use\s+)?[A-Z][\w.-]*|^\s*(?:the\s+)?[A-Z][\w.-]*\s+is\s+(?:the\s+)?(?:database|storage|db)\b|\b[A-Z][\w.-]*\s+from now on\b|\bfrom now on\s*,?\s*(?:the\s+)?[A-Z][\w.-]*/i;
  // Audit 489 grammar: champion/endorse/insist/demand/require/
  // mandate, verdict:/answer:/choice:/winner:, X-takes-it,
  // X-forever/always-X/X-period/X-all-the-way/hereafter/
  // moving-ahead final use, and strike/scratch/toss/trash/
  // junk/shelve/sideline/yank/pull/dump/boycott/shun/steer-
  // clear/hands-off/off-limits/not-allowed bans never extracted
  // or superseded. Bare preference ('Prefer SQLite') is NOT a
  // final word: only prefer-X-over-Y supersedes (targeted).
  const CORRECTION489_RE = /\b(?:champion|championing|endorse|endorsing|endorsed|insist|insisting|demand|demanding|require|requiring|mandate|mandating)\s+(?:on\s+)?(?:the\s+)?[A-Z][\w.-]*|^\s*(?:verdict|answer|choice|winner)\s*:\s*(?:use\s+)?[A-Z][\w.-]*|\b[A-Z][\w.-]*\s+takes it\b|\b[A-Z][\w.-]*\s+(?:forever|period|all the way)\b|\balways\s+(?:use\s+)?(?:the\s+)?[A-Z][\w.-]*|\bhereafter\s*,?\s*(?:use\s+)?(?:the\s+)?[A-Z][\w.-]*|\bmoving ahead\s*,?\s*(?:with\s+|use\s+)?(?:the\s+)?[A-Z][\w.-]*|\b(?:strike|scratch|toss|trash|junk|shelve|sideline|yank|pull|dump|boycott|shun)\s+(?:using\s+|the\s+)?\S+|\bsteer clear of\s+(?:the\s+)?\S+|\b(?:keep\s+)?hands off\s+(?:the\s+)?\S+|\b\S+\s+(?:is\s+)?off[- ]limits\b|\b\S+\s+(?:is\s+)?not allowed\b|^\s*(?:off[- ]limits|not allowed)\s*:\s*\S+/i;
  // Audit 490 grammar: X-it-is/lock-in/decide/from-here/
  // is-the-one/is-it/that-done final use, and say-no-to/
  // decommission/done-with bans never extracted or superseded.
  // Bare preference stays non-final (489 targeted rule).
  const CORRECTION490_RE = /^\s*(?:the\s+)?[A-Z][\w.-]*\s+it is\b|\block\s+(?:in\s+)?(?:the\s+)?[A-Z][\w.-]*(?:\s+in)?\b|^\s*decide\s*:\s*(?:use\s+)?[A-Z][\w.-]*|\bdecided\s+(?:the\s+)?[A-Z][\w.-]*|\bdecision made\s*:\s*(?:use\s+)?[A-Z][\w.-]*|\bfrom here(?: on)?\s*,?\s*(?:use\s+|using\s+)?(?:the\s+)?[A-Z][\w.-]*|\b[A-Z][\w.-]*\s+is the one\b|\b[A-Z][\w.-]*\s+is it\b|^\s*(?:that is done|done that)\s*:\s*(?:use\s+)?[A-Z][\w.-]*|\bsay no to\s+(?:the\s+)?\S+|\bnever say yes to\s+(?:the\s+)?\S+|\bdecommission\s+(?:the\s+)?\S+|\b\S+\s+(?:is|are|was|were)\s+decommissioned\b|\bdone with\s+(?:the\s+)?\S+/i;
  // Audit 491 grammar: final-answer/end-of-discussion/no-debate/
  // settles-it/my-pick/case-closed/done-deal/sealed/full-stop/
  // bet-on/all-in/no-turning-back/henceforth final use, and
  // banned/forbidden colon/passive, never-again, goodbye/kick/
  // boot/show-the-door/history/bury/cut bans never extracted or
  // superseded. Bare preference stays non-final (489 targeted).
  const CORRECTION491_RE = /^\s*final answer\s*(?:is\s+|:\s*)(?:use\s+)?(?:the\s+)?[A-Z][\w.-]*|\bend of discussion\s*:\s*(?:use\s+)?(?:the\s+)?[A-Z][\w.-]*|\b[A-Z][\w.-]*\s*,?\s*end of discussion\b|\bno debate\s*:\s*(?:use\s+)?(?:the\s+)?[A-Z][\w.-]*|\b[A-Z][\w.-]*\s*,?\s*no debate\b|\bthat settles it\s*:\s*(?:use\s+)?(?:the\s+)?[A-Z][\w.-]*|\b[A-Z][\w.-]*\s+settles it\b|\bmy pick is\s+(?:the\s+)?[A-Z][\w.-]*|\bpick is\s+(?:the\s+)?[A-Z][\w.-]*|\bcase closed\s*:\s*(?:use\s+)?(?:the\s+)?[A-Z][\w.-]*|\b[A-Z][\w.-]*\s*,?\s*case closed\b|\bdone deal\s*:\s*(?:use\s+)?(?:the\s+)?[A-Z][\w.-]*|\bsealed\s*:\s*(?:use\s+)?(?:the\s+)?[A-Z][\w.-]*|\b[A-Z][\w.-]*\s+is sealed\b|\bfull stop\s*:\s*(?:use\s+)?(?:the\s+)?[A-Z][\w.-]*|\b[A-Z][\w.-]*\s*,?\s*full stop\b|\b(?:bet|betting) on\s+(?:the\s+)?[A-Z][\w.-]*|\ball in on\s+(?:the\s+)?[A-Z][\w.-]*|\bno turning back\s*:\s*(?:use\s+)?(?:the\s+)?[A-Z][\w.-]*|\b[A-Z][\w.-]*\s*,?\s*no turning back\b|\bhenceforth\s*,?\s*(?:use\s+)?(?:the\s+)?[A-Z][\w.-]*|\b(?:banned|forbidden)\s*:\s*\S+|\b\S+\s+(?:banned|forbidden)\b|\bnever again\s+(?:the\s+)?\S+|\b\S+\s+never again\b|\b(?:say )?goodbye to\s+(?:the\s+)?[A-Z][\w.-]*|\bgoodbye\s+(?:the\s+)?[A-Z][\w.-]*|\bkick\s+(?:the\s+)?[A-Z][\w.-]*\s+out\b|\bboot\s+(?:the\s+)?[A-Z][\w.-]*(?:\s+out)?\b|\bshow\s+(?:the\s+)?[A-Z][\w.-]*\s+the door\b|\b[A-Z][\w.-]*\s+is history\b|\bbury\s+(?:the\s+)?[A-Z][\w.-]*|\bcut\s+(?:the\s+)?[A-Z][\w.-]*\b/i;
  // Audit 492 grammar: end-of-story/period/locked/last-word/
  // no-discussion/non-negotiable/take-it-or-leave-it/or-bust/
  // just-nothing-else/champion/winner/always/hereafter final
  // use, and out-with/evict/exile/RIP/wave-goodbye/kiss-goodbye/
  // must-go/take-out/never/absolutely-finished/through-with
  // bans never extracted or superseded. Bare preference stays
  // non-final (489 targeted: prefer-over only).
  const CORRECTION492_RE = /\bend of story\s*:\s*(?:use\s+)?(?:the\s+)?[A-Z][\w.-]*|\b[A-Z][\w.-]*\s*,?\s*end of story\b|^\s*period\s*:\s*(?:use\s+)?(?:the\s+)?[A-Z][\w.-]*|\b[A-Z][\w.-]*\s*,?\s*period\b|\blocked\s*:\s*(?:use\s+)?(?:the\s+)?[A-Z][\w.-]*|\b[A-Z][\w.-]*\s+is locked\b|\blast word\s*:\s*(?:use\s+)?(?:the\s+)?[A-Z][\w.-]*|\b[A-Z][\w.-]*\s*,?\s*last word\b|\bno discussion\s*:\s*(?:use\s+)?(?:the\s+)?[A-Z][\w.-]*|\b[A-Z][\w.-]*\s*,?\s*no discussion\b|\bnon[- ]negotiable\s*:\s*(?:use\s+)?(?:the\s+)?[A-Z][\w.-]*|\b[A-Z][\w.-]*\s+is non[- ]negotiable\b|\btake it or leave it\s*:\s*(?:use\s+)?(?:the\s+)?[A-Z][\w.-]*|\b[A-Z][\w.-]*\s*,?\s*take it or leave it\b|\b[A-Z][\w.-]*\s+or bust\b|\bjust\s+(?:use\s+)?(?:the\s+)?[A-Z][\w.-]*\s*,?\s*nothing else\b|\bchampion\s*:\s*(?:use\s+)?(?:the\s+)?[A-Z][\w.-]*|\b[A-Z][\w.-]*\s+is the champion\b|\bwinner\s*:\s*(?:use\s+)?(?:the\s+)?[A-Z][\w.-]*|\b[A-Z][\w.-]*\s+is the winner\b|\b[A-Z][\w.-]*\s+always\b|\bmoving\s+(?:to\s+)?(?:the\s+)?[A-Z][\w.-]*\s+hereafter\b|\b[A-Z][\w.-]*\s+hereafter\b|\bout with\s+(?:the\s+)?\S+|\b(?:evict|exile)\s+(?:the\s+)?\S+|\brip\s+(?:the\s+)?[A-Z][\w.-]*|\bwave goodbye to\s+(?:the\s+)?[A-Z][\w.-]*|\bkiss\s+(?:the\s+)?[A-Z][\w.-]*\s+goodbye\b|\b[A-Z][\w.-]*\s+must go\b|\btake out\s+(?:the\s+)?[A-Z][\w.-]*|\bnever\s+(?:the\s+)?[A-Z][\w.-]*\b|\babsolutely finished with\s+(?:the\s+)?\S+|\bfinished through\s+(?:the\s+)?\S+|\bthrough with\s+(?:the\s+)?\S+/i;
  // Audit 493 grammar: final-call/that's-final/settled/decided/
  // decision-made/no-arguments/done-for-good/permanently/
  // forever/from-here/going-ahead/henceforth/or-nothing/
  // only-ever/that's-enough/mic/QED/over-and-out/king/reigns/
  // long-live/takes-the-win/for-the-win/FTW/go-team final use,
  // and ostracize/cross/delete/erase/wipe/flush/bin/murder/
  // execute/terminate/eradicate/abolish/cancel/cancelled/dead/
  // farewell/goodbye/not-ever/never-ever/anything-but/
  // everything-but/all-but bans never extracted or superseded.
  // Bare preference stays non-final (489 targeted: prefer-over).
  const CORRECTION493_RE = /\bfinal call\s*:\s*(?:use\s+)?(?:the\s+)?[A-Z][\w.-]*|\b[A-Z][\w.-]*\s*,?\s*final call\b|^\s*final call\s+(?:use\s+)?(?:the\s+)?[A-Z][\w.-]*|\bthat(?:'s| is) final\s*:\s*(?:use\s+)?(?:the\s+)?[A-Z][\w.-]*|\b[A-Z][\w.-]*\s*,?\s*that(?:'s| is) final\b|^\s*settled\s*:\s*(?:use\s+)?(?:the\s+)?[A-Z][\w.-]*|\b[A-Z][\w.-]*\s+is settled\b|\b[A-Z][\w.-]*\s*,?\s*settled\b|^\s*decided\s*:\s*(?:use\s+)?(?:the\s+)?[A-Z][\w.-]*|\b[A-Z][\w.-]*\s+is decided\b|\b[A-Z][\w.-]*\s*,?\s*decision made\b|\bno arguments\s*[:,]?\s*(?:use\s+)?(?:the\s+)?[A-Z][\w.-]*|\b[A-Z][\w.-]*\s*,?\s*no arguments\b|\bdone for good\s*:\s*(?:use\s+)?(?:the\s+)?[A-Z][\w.-]*|\b[A-Z][\w.-]*\s*,?\s*done for good\b|\bpermanently\s+(?:use\s+)?(?:the\s+)?[A-Z][\w.-]*|\b[A-Z][\w.-]*\s+permanently\b|^\s*forever\s*:\s*(?:use\s+)?(?:the\s+)?[A-Z][\w.-]*|\bfrom here\s*:\s*(?:use\s+)?(?:the\s+)?[A-Z][\w.-]*|\b[A-Z][\w.-]*\s+from here\b|\bgoing ahead\s+(?:with\s+|use\s+)?(?:the\s+)?[A-Z][\w.-]*|\b[A-Z][\w.-]*\s+going ahead\b|\b[A-Z][\w.-]*\s+henceforth\b|\b[A-Z][\w.-]*\s+or nothing\b|\bonly\s+(?:the\s+)?[A-Z][\w.-]*\s+ever\b|\b[A-Z][\w.-]*\s+only ever\b|\bonly ever\s+(?:the\s+)?[A-Z][\w.-]*|\bthat(?:'s| is) enough\s*:\s*(?:use\s+)?(?:the\s+)?[A-Z][\w.-]*|\b[A-Z][\w.-]*\s*,?\s*that(?:'s| is) enough\b|^\s*enough\s*[:,]?\s*(?:use\s+)?(?:the\s+)?[A-Z][\w.-]*|\bdrop the mic\s*:\s*(?:use\s+)?(?:the\s+)?[A-Z][\w.-]*|\b[A-Z][\w.-]*\s*,?\s*drop the mic\b|\bmic drop\s*:\s*(?:use\s+)?(?:the\s+)?[A-Z][\w.-]*|\b[A-Z][\w.-]*\s+mic drop\b|\bqed\s*[:,]?\s*(?:use\s+)?(?:the\s+)?[A-Z][\w.-]*|\b[A-Z][\w.-]*\s*,?\s*qed\b|\bover and out\s*:\s*(?:use\s+)?(?:the\s+)?[A-Z][\w.-]*|\b[A-Z][\w.-]*\s*,?\s*over and out\b|^\s*king\s*:\s*(?:use\s+)?(?:the\s+)?[A-Z][\w.-]*|\b[A-Z][\w.-]*\s+is king\b|^\s*king\s+(?:the\s+)?[A-Z][\w.-]*|\b[A-Z][\w.-]*\s+reigns\b|\blong live\s+(?:the\s+)?[A-Z][\w.-]*|\b[A-Z][\w.-]*\s+takes the win\b|\b[A-Z][\w.-]*\s+for the win\b|\b[A-Z][\w.-]*\s+ftw\b|^\s*ftw\s*[:,]?\s*(?:use\s+)?(?:the\s+)?[A-Z][\w.-]*|\bgo team\s*[:,]?\s*(?:use\s+)?(?:the\s+)?[A-Z][\w.-]*|^\s*team\s+(?:the\s+)?[A-Z][\w.-]*|\b(?:ostracize|cross out|delete|erase|wipe|flush|bin|murder|execute|terminate|eradicate|abolish|cancel)\s+(?:the\s+)?\S+|\bcross\s+(?:the\s+)?\S+\s+(?:out|off)\b|\b\S+\s+(?:is\s+)?cancelled\b|^\s*(?:cancelled|dead|farewell|goodbye)\s*:\s*\S+|\bfarewell\s+(?:to\s+)?(?:the\s+)?\S+|\b\S+\s*,?\s*(?:farewell|goodbye)\b|\bgoodbye\s*,\s*(?:the\s+)?\S+|\bnot\s+(?:the\s+)?\S+\s+ever\b|\b\S+\s+not ever\b|\bnever ever\s+(?:the\s+)?\S+|\b(?:anything|everything|all) but\s+(?:the\s+)?\S+/i;
  // Audit 494 STRUCTURAL anchor grammar: short clause parsed
  // by shape + semantic class + context. Final/certainty/
  // winner/temporal phrase or affirm verb + NEW thing = final
  // use; ban/farewell/death phrase or ban verb + EARLIER thing
  // = ban; UNKNOWN verb/phrase direction from context
  // (unknown+earlier=ban, unknown+new=final). Bare prefer/
  // maybe/example/task/descriptive non-final; prefer-over
  // targeted. Positions generic: leading/trailing/colon/
  // is-phrase/verb+thing/thing+verb/phrasal/comparison/
  // anything-but/no-never-ever/sentence-final marker.
  const FINAL_PHRASE494 = /^(?:final call|that'?s final|that is final|settled|decided|decision made|no arguments?|no discussion|no debate|end of discussion|end of story|done for good|done deal|case closed|sealed|locked|locked in|fixed|set in stone|carved in stone|written in stone|etched in stone|permanently|forever|always|henceforth|henceforward|hereafter|hereinafter|from here|from here on|from now|from now on|going ahead|going forward|moving ahead|moving forward|starting now|as of now|effective immediately|immediately|in perpetuity|eternally|evermore|always and forever|till the end|to the end|all day|every day|day in day out|rain or shine|come what may|no matter what|whatever happens|regardless|only ever|or nothing|or bust|that'?s enough|that is enough|enough|drop the mic|mic drop|mic has dropped|drops mic|qed|over and out|king|queen|champion|winner|victor|top dog|alpha|boss|chief|ruler|supreme|ultimate|definitive|conclusive|irrevocable|unchangeable|immutable|crowned|anointed|blessed|unmatched|unbeatable|unrivaled|unrivalled|peerless|first choice|top choice|number one|numero uno|go-to|go to|default|default choice|standard|premier|prime|elite|golden|platinum|diamond|jackpot|bingo|slam dunk|home run|touchdown|goal|gold|score|checkmate|game over|the end|fin|curtain|end scene|period|periodt|full stop|sealed deal|done and dusted|end of|no matter what|no contest|last word|non-negotiable|non negotiable|take it or leave it|hands down|no contest|undisputed|unquestionably|undoubtedly|indisputably|definitely|absolutely|certainly|for sure|bet|no doubt|without doubt|clearly|obviously|plainly|simply|just|only|exclusively|solely|ftw|for the win|takes the win|takes it|reigns|rules|long live|go team|team|wins|won|victorious|triumphant|dominant|leading|first|comes first|all the way|nothing else|alone|final|final answer|final choice|verdict|answer|choice|decision|pick|my pick|our pick|standard choice|locked choice|chosen|selected|elected|appointed|named|declared|proclaimed|decreed|ordained|designated|confirmed|ratified|approved|authorized|sanctioned|greenlit|accepted|adopted|embraced|endorsed|backed|supported|all in|all-in|double down|sold|hooked|dead set|hell bent|yes|yeah|yep|ok|okay|sure|hell yes|damn right|right|correct|exactly|precisely|indeed|truly|really|actually|finally|ultimately|please|thanks|thank you)$/i;
  const BAN_PHRASE494 = /^(?:farewell|goodbye|good bye|dead|gone|out|history|banned|forbidden|prohibited|excluded|outlawed|blacklisted|vetoed|barred|cancelled|canceled|terminated|abolished|eradicated|annihilated|obliterated|destroyed|demolished|crushed|smashed|shattered|razed|leveled|levelled|flattened|bulldozed|steamrolled|torpedoed|sunk|scuttled|sabotaged|undermined|subverted|overthrown|toppled|dethroned|deposed|ousted|ejected|expelled|banished|exiled|deported|ostracized|ostracised|shunned|snubbed|spurned|rejected|refused|declined|dismissed|discarded|jettisoned|dumped|ditched|abandoned|forsaken|deserted|avoided|evaded|dodged|skipped|omitted|blocked|stopped|halted|ended|finished|concluded|closed|shut|frozen|suspended|paused|shelved|parked|mothballed|retired|sunset|deprecated|removed|deleted|erased|wiped|flushed|binned|murdered|executed|killed|scrapped|axed|eliminated|purged|disabled|struck|scratched|tossed|trashed|junked|sidelined|yanked|pulled|boycotted|decommissioned|buried|cut|kicked out|booted out|shown the door|evicted|rip|must go|has to go|needs to go|never|never again|no more|not again|not ever|off-limits|off limits|not allowed|not permitted|hands off|steer clear|say no|never say yes|done with|through with|absolutely finished|finished through|out with|wave goodbye|kiss goodbye|take out|past|old|legacy|former|previous|outdated|obsolete|defunct|discontinued|withdrawn|delisted|revoked|expired|phased out|wound down|shut down|turned off|switched off|powered off|killed off|written off|crossed off|crossed out|struck off|struck out|scratched off|scratched out|ruled out|counted out|left out|cut out|weeded out|rooted out|stamped out|snuffed out|put out|blown out|thrown out|tossed out|chucked out|shown out|ushered out|escorted out|marched out|taken out|pulled out|yanked out|dumped out|no|not|never ever)$/i;
  const DESCRIPTIVE494 = /^(?:fast|slow|small|large|big|tiny|huge|simple|easy|hard|complex|cheap|expensive|free|popular|common|rare|new|modern|stable|reliable|robust|secure|safe|unsafe|dangerous|risky|good|bad|great|terrible|awesome|awful|nice|cool|hot|cold|warm|ready|available|online|offline|live|open|public|private|local|remote|cloud|native|portable|lightweight|heavy|lean|green|blue|red|black|white|yellow|orange|purple|pink|brown|gray|grey|gold|silver|bronze|working|running|loaded|prepared|initialized|started|complete|completed|finished|done|successful|valid|correct|present|visible|shown|direct|instant|quantized|distilled|truncated|generated|streaming|uncensored|verified|proven|exact|healthy|enabled|active|functional|operational|serving|clear|clean|empty|full|busy|quiet|loud|soft|rough|smooth|sharp|dull|bright|dark|light|deep|shallow|wide|narrow|long|short|tall|high|low|thick|thin|strong|weak|solid|liquid|electric|manual|automatic|digital|analog|virtual|physical|real|fake|true|false|right|wrong|left|first|last|next|current|future|early|late|soon|now|today|tomorrow|yesterday|daily|weekly|monthly|yearly|annual|regular|normal|usual|typical|special|general|specific|particular|certain|sure|likely|possible|impossible|necessary|important|useful|helpful|powerful|capable|efficient|effective|productive|creative|innovative|advanced|basic|fundamental|essential|critical|vital|key|main|primary|secondary|major|minor|significant|notable|remarkable|amazing|wonderful|fantastic|excellent|perfect|ideal|optimal|best|worst|better|worse|superior|inferior|equal|similar|different|same|other|another|single|double|triple|multiple|many|few|several|various|numerous|countless|infinite|finite|limited|unlimited|bounded|unbounded|open source|closed source|proprietary|commercial|enterprise|personal|professional|external|internal|third party|first party)$/i;
  const PURPOSE494 = new Set(['storage', 'database', 'db', 'cache', 'analytics', 'docs', 'documentation', 'logs', 'tests', 'testing', 'config', 'configuration', 'schema', 'migration', 'migrations', 'backup', 'backups', 'server', 'instance', 'cluster', 'queue', 'table', 'tables', 'index', 'indexes', 'indices', 'query', 'queries', 'connection', 'connections', 'client', 'driver', 'adapter', 'plugin', 'extension', 'version', 'release', 'guide', 'tutorial', 'example', 'options', 'settings', 'performance', 'security', 'production', 'development', 'staging', 'deployment', 'hosting', 'frontend', 'backend', 'api', 'ui', 'auth', 'search', 'data', 'files', 'file', 'images', 'image', 'video', 'audio', 'text', 'content', 'users', 'user', 'accounts', 'account', 'payments', 'payment', 'billing', 'orders', 'order', 'products', 'product', 'inventory', 'catalog', 'catalogue', 'listings', 'listing', 'messages', 'message', 'notifications', 'notification', 'emails', 'email', 'sms', 'push', 'jobs', 'job', 'tasks', 'task', 'workflows', 'workflow', 'pipelines', 'pipeline', 'builds', 'build', 'deploys', 'deploy', 'releases', 'monitoring', 'logging', 'tracing', 'metrics', 'alerts', 'alert', 'dashboards', 'dashboard', 'reports', 'report', 'exports', 'export', 'imports', 'import', 'sync', 'replication', 'sharding', 'partitioning', 'indexing', 'caching', 'queuing', 'streaming', 'batch', 'realtime', 'real-time', 'offline', 'online', 'mobile', 'web', 'desktop', 'cli', 'sdk', 'library', 'framework', 'runtime', 'compiler', 'interpreter', 'language', 'languages', 'platform', 'platforms', 'service', 'services', 'microservice', 'microservices', 'monolith', 'architecture', 'infrastructure', 'network', 'networking', 'dns', 'ssl', 'tls', 'http', 'https', 'tcp', 'udp', 'websocket', 'websockets', 'grpc', 'graphql', 'rest', 'soap', 'rpc', 'json', 'xml', 'yaml', 'toml', 'csv', 'html', 'css']);
  const KNOWN_THING494 = new Set([...PURPOSE494, 'postgres', 'postgresql', 'sqlite', 'mysql', 'mariadb', 'mongo', 'mongodb', 'dynamodb', 'firestore', 'supabase', 'prisma', 'drizzle', 'redis', 'memcached', 'valkey', 'react', 'vue', 'angular', 'svelte', 'nextjs', 'nuxt', 'express', 'fastify', 'hono', 'koa', 'nestjs', 'jest', 'vitest', 'mocha', 'ava', 'webpack', 'vite', 'esbuild', 'rollup', 'parcel', 'npm', 'yarn', 'pnpm', 'bun', 'docker', 'podman', 'duckdb', 'cassandra', 'elasticsearch', 'opensearch', 'solr', 'kafka', 'rabbitmq', 'nats', 'javascript', 'typescript', 'python', 'rust', 'golang', 'java', 'kotlin', 'swift', 'php', 'ruby', 'perl', 'scala', 'haskell', 'elixir', 'erlang', 'clojure', 'lua', 'zig', 'nim', 'crystal', 'dart', 'flutter', 'android', 'ios', 'linux', 'windows', 'macos', 'ubuntu', 'debian', 'fedora', 'arch', 'alpine', 'nginx', 'apache', 'caddy', 'traefik', 'haproxy', 'envoy', 'consul', 'vault', 'nomad', 'kubernetes', 'k8s', 'terraform', 'ansible', 'pulumi', 'jenkins', 'github', 'gitlab', 'bitbucket', 'circleci', 'travis', 'vercel', 'netlify', 'render', 'railway', 'flyio', 'heroku', 'aws', 'gcp', 'azure', 'cloudflare', 'firebase', 'auth0', 'clerk', 'stripe', 'paypal', 'twilio', 'sendgrid', 'mailgun', 'sentry', 'datadog', 'newrelic', 'grafana', 'prometheus', 'loki', 'tempo', 'jaeger', 'zipkin', 'opentelemetry', 'typeorm', 'sequelize', 'mongoose', 'knex', 'bookshelf', 'objection', 'waterline', 'sails', 'loopback', 'feathers', 'adonis', 'laravel', 'symfony', 'django', 'flask', 'fastapi', 'rails', 'sinatra', 'phoenix', 'ecto', 'gin', 'echo', 'fiber', 'chi', 'gorilla', 'actix', 'rocket', 'axum', 'warp', 'tokio', 'asyncio', 'celery', 'sidekiq', 'resque', 'bullmq', 'agenda', 'beequeue']);
  const verb494 = (list) => new RegExp(`^(?:${list.map((v) => v.replace(/e$/, 'e?')).join('|')})(?:s|es|ed|d|ing|ned|ning|led|ling|ped|ping|ted|ting|ged|ging|red|ring|sed|sing|zed|zing)?$`, 'i');
  const BAN_VERB494 = verb494(['annihilate', 'obliterate', 'exterminate', 'extinguish', 'snuff', 'quash', 'crush', 'smash', 'shatter', 'demolish', 'destroy', 'raze', 'level', 'flatten', 'bulldoze', 'steamroll', 'torpedo', 'sink', 'scuttle', 'sabotage', 'undermine', 'subvert', 'overthrow', 'topple', 'dethrone', 'depose', 'oust', 'eject', 'expel', 'banish', 'exile', 'deport', 'ostracize', 'ostracise', 'shun', 'snub', 'spurn', 'reject', 'refuse', 'decline', 'dismiss', 'discard', 'dispose', 'jettison', 'dump', 'ditch', 'abandon', 'forsake', 'desert', 'leave', 'quit', 'exit', 'flee', 'escape', 'avoid', 'evade', 'dodge', 'duck', 'sidestep', 'circumvent', 'bypass', 'skip', 'omit', 'exclude', 'bar', 'block', 'stop', 'halt', 'cease', 'end', 'finish', 'conclude', 'close', 'shut', 'seal', 'freeze', 'suspend', 'pause', 'shelve', 'park', 'mothball', 'retire', 'sunset', 'deprecate', 'delete', 'erase', 'wipe', 'flush', 'bin', 'murder', 'execute', 'terminate', 'eradicate', 'abolish', 'cancel', 'remove', 'drop', 'scrap', 'axe', 'ax', 'ban', 'forbid', 'prohibit', 'outlaw', 'blacklist', 'veto', 'strike', 'scratch', 'toss', 'trash', 'junk', 'sideline', 'yank', 'pull', 'boycott', 'evict', 'rip', 'kill', 'bury', 'cut', 'kick', 'boot', 'cross', 'phase', 'wind', 'turn', 'switch', 'power', 'write', 'rule', 'count', 'weed', 'root', 'stamp', 'put', 'blow', 'throw', 'chuck', 'show', 'usher', 'escort', 'march', 'take', 'decommission', 'forget', 'nix', 'blackball']);
  const FINAL_VERB494 = verb494(['champion', 'endorse', 'insist', 'demand', 'require', 'mandate', 'embrace', 'adopt', 'pick', 'choose', 'select', 'opt', 'commit', 'stick', 'stay', 'standardize', 'standardise', 'consolidate', 'default', 'crown', 'anoint', 'bless', 'back', 'support', 'go', 'land', 'settle', 'lock', 'bring', 'usher', 'welcome', 'ship', 'launch', 'roll', 'move', 'switch', 'migrate', 'convert', 'transition', 'change', 'revert', 'use', 'using', 'bet', 'double', 'lean', 'dig', 'plant', 'hitch', 'marry', 'wed', 'pledge', 'swear', 'stand', 'side', 'align', 'rally', 'root', 'cheer', 'vote', 'elect', 'appoint', 'name', 'declare', 'proclaim', 'decree', 'ordain', 'designate', 'confirm', 'ratify', 'approve', 'authorize', 'sanction', 'greenlight', 'okay', 'accept', 'espouse', 'advocate', 'promote', 'preach', 'evangelize', 'sell', 'keep', 'retain', 'continue', 'maintain', 'preserve', 'protect', 'defend', 'guard', 'hold', 'have', 'get', 'take', 'grab', 'seize', 'claim', 'own', 'run', 'operate', 'deploy', 'install', 'setup', 'set', 'configure', 'enable', 'activate', 'start', 'begin', 'open', 'unlock', 'release', 'publish', 'post', 'push', 'merge', 'deliver', 'send', 'give', 'offer', 'provide', 'supply', 'furnish', 'equip', 'provision', 'allocate', 'assign', 'nominate', 'propose', 'suggest', 'recommend', 'advise', 'urge', 'encourage', 'invite', 'ask', 'tell', 'say', 'call', 'term', 'dub', 'christen', 'baptize', 'consecrate', 'sanctify', 'hallow', 'venerate', 'revere', 'honor', 'honour', 'celebrate', 'praise', 'laud', 'applaud', 'toast', 'salute', 'hail', 'greet', 'hug', 'kiss']);
  const TASK_VERB494 = verb494(['check', 'test', 'run', 'build', 'fix', 'update', 'read', 'write', 'open', 'inspect', 'debug', 'deploy', 'install', 'configure', 'setup', 'set', 'add', 'create', 'make', 'implement', 'review', 'audit', 'monitor', 'watch', 'log', 'query', 'connect', 'restart', 'start', 'try', 'explore', 'evaluate', 'assess', 'compare', 'consider', 'think', 'look', 'see', 'find', 'search', 'fetch', 'get', 'download', 'upload', 'import', 'export', 'sync', 'backup', 'restore', 'upgrade', 'downgrade', 'patch', 'refactor', 'optimize', 'optimise', 'tune', 'profile', 'benchmark', 'measure', 'count', 'list', 'show', 'display', 'print', 'echo']);
  const PREFER494 = /^(?:prefer|preference|like|love|want|wish|hope|favor|favour|lean|tilt|incline|tend|gravitate|drawn|partial|fond|keen|enthusiastic|interested|curious)$/i;
  const MAYBE494 = /^(?:maybe|perhaps|possibly|probably|likely|consider|considering|thinking|option|alternative|candidate|example|instance|try|trying|test|testing|experiment|explore|exploring|evaluate|evaluating|assess|assessing|compare|comparing|versus|vs|question|idea|suggestion|proposal|draft|todo|task|goal|context|background|history|note|notes|what|how|should|could|might|may|would|if|whether)$/i;
  const NEUTRAL_LABEL494 = /^(?:example|option|alternative|candidate|note|notes|question|idea|suggestion|proposal|draft|todo|task|goal|context|background|history|previous|consider|considering|maybe|perhaps|possibly|probably|likely|thinking|try|trying|test|testing|experiment|explore|exploring|evaluate|evaluating|assess|assessing|compare|comparing|versus|vs|what|how|should|could|might|may|would|if|whether)$/i;
  const STOP494 = new Set(['nothing', 'everything', 'anything', 'something', 'else', 'the', 'a', 'an', 'it', 'this', 'that', 'there', 'here', 'what', 'when', 'where', 'why', 'how', 'who', 'which', 'please', 'thanks', 'thank', 'yes', 'no', 'not', 'never', 'always', 'forever', 'definitely', 'absolutely', 'certainly', 'finally', 'ultimately', 'basically', 'actually', 'really', 'truly', 'simply', 'just', 'only', 'exclusively', 'solely', 'maybe', 'perhaps', 'possibly', 'probably', 'likely', 'hopefully', 'fortunately', 'unfortunately', 'clearly', 'obviously', 'plainly', 'undeniably', 'undoubtedly', 'unquestionably', 'indisputably', 'is', 'are', 'was', 'were', 'be', 'been', 'being', 'am', 'do', 'does', 'did', 'done', 'have', 'has', 'had', 'having', 'will', 'would', 'shall', 'should', 'can', 'could', 'may', 'might', 'must', 'ought', 'need', 'needs', 'needed', 'want', 'wants', 'wanted', 'like', 'likes', 'liked', 'love', 'loves', 'loved', 'prefer', 'prefers', 'preferred', 'favor', 'favours', 'favors', 'favoured', 'favored', 'lean', 'leans', 'leaned', 'tilt', 'tilts', 'tilted', 'incline', 'inclines', 'inclined', 'tend', 'tends', 'tended', 'gravitate', 'gravitates', 'gravitated', 'drawn', 'partial', 'fond', 'keen', 'enthusiastic', 'interested', 'curious', 'open', 'willing', 'happy', 'glad', 'pleased', 'delighted', 'thrilled', 'excited', 'eager', 'anxious', 'nervous', 'worried', 'concerned', 'afraid', 'scared', 'terrified', 'horrified', 'shocked', 'surprised', 'amazed', 'astonished', 'stunned', 'speechless', 'overwhelmed', 'underwhelmed', 'disappointed', 'frustrated', 'annoyed', 'angry', 'furious', 'mad', 'upset', 'sad', 'depressed', 'miserable', 'unhappy', 'dissatisfied', 'unsatisfied', 'displeased', 'discontent', 'discontented', 'disgruntled', 'disenchanted', 'disillusioned', 'disheartened', 'discouraged', 'demoralized', 'demoralised', 'defeated', 'beaten', 'crushed', 'destroyed', 'ruined', 'wrecked', 'shattered', 'broken', 'damaged', 'hurt', 'injured', 'wounded', 'killed', 'dead', 'gone', 'lost', 'missing', 'absent', 'present', 'here', 'there', 'where', 'when', 'why', 'how', 'what', 'who', 'which', 'whose', 'whom', 'whether', 'if', 'unless', 'until', 'since', 'because', 'although', 'though', 'even', 'still', 'yet', 'already', 'also', 'too', 'very', 'quite', 'rather', 'pretty', 'fairly', 'for', 'with', 'in', 'on', 'at', 'to', 'from', 'by', 'as', 'like', 'over', 'under', 'above', 'below', 'before', 'after', 'during', 'while', 'when', 'where', 'why', 'how', 'what', 'who', 'which', 'whose', 'whom', 'whether', 'if', 'unless', 'until', 'since', 'because', 'although', 'though', 'even', 'still', 'yet', 'already', 'also', 'too', 'very', 'quite', 'rather', 'pretty', 'fairly', 'and', 'or', 'but', 'so', 'yet', 'nor', 'for', 'yet', 'so', 'and', 'but', 'or', 'nor', 'for', 'yet', 'so']);
  const clean494 = (c) => String(c).replace(/\s+/g, ' ').trim().replace(/\.+$/, '');
  const words494 = (c) => clean494(c).split(/\s+/).filter(Boolean);
  const normWord494 = (w) => String(w).toLowerCase().replace(/^[^a-z0-9]+|[^a-z0-9.-]+$/gi, '');
  const isThing494 = (w, earlier) => {
    const n = normWord494(w);
    if (!n || n.length < 3 || STOP494.has(n)) return false;
    if (earlier && earlier.has(n)) return true;
    if (KNOWN_THING494.has(n)) return true;
    if (BAN_VERB494.test(n) || FINAL_VERB494.test(n) || TASK_VERB494.test(n)) return false;
    return /^[A-Z][\w.-]*$/.test(String(w).replace(/,$/, '')) && !/(?:ly|ing|ed|en)$/i.test(n)
      && !FINAL_PHRASE494.test(n) && !BAN_PHRASE494.test(n)
      && !DESCRIPTIVE494.test(n) && !PREFER494.test(n) && !MAYBE494.test(n);
  };
  const thingList494 = (text, earlier) => String(text)
    .split(/\s*(?:,|\/|\band\b|\bor\b)\s*/i).map((x) => x.trim()).filter(Boolean)
    .map((x) => x.replace(/^(?:the|a|an)\s+/i, ''))
    .filter((x) => !/\s/.test(x) && isThing494(x, earlier))
    .map((x) => x.replace(/,$/, ''));
  const phraseClass494 = (phrase) => {
    const p = clean494(phrase).toLowerCase().replace(/,/g, '').trim();
    if (!p) return 'unknown';
    if (FINAL_PHRASE494.test(p)) return 'final';
    // Audit 495: 'dead to me' / 'gone to us' colon label bans.
    if (/^(?:dead|gone|over|finished|done)(?:\s+(?:to|for)\s+(?:me|us))?$/.test(p)
      && /\b(?:to|for)\b/.test(p)) return 'ban';
    if (BAN_PHRASE494.test(p)) return 'ban';
    if (DESCRIPTIVE494.test(p)) return 'descriptive';
    if (PREFER494.test(p) || MAYBE494.test(p) || NEUTRAL_LABEL494.test(p)) return 'neutral';
    if (PURPOSE494.has(p)) return 'purpose';
    const first = p.split(/\s+/)[0];
    if (BAN_VERB494.test(first)) return 'ban';
    if (FINAL_VERB494.test(first)) return 'final';
    if (TASK_VERB494.test(first)) return 'task';
    if (PREFER494.test(first) || MAYBE494.test(first)) return 'neutral';
    if (/(?:ed|en)$/.test(p) && !DESCRIPTIVE494.test(p)) return 'participle';
    if (/ly$/.test(p)) return 'adverb';
    return 'unknown';
  };
  const analyze494 = (raw, earlier = null) => {
    let c = clean494(raw);
    // Generic framing strips: update/correction label, leading
    // temporal final marker, only/exclusively before use, and
    // trailing now/exclusively/from-now-on final markers state
    // direction, not the thing itself (Use SQLite now,
    // Only use SQLite for storage, Henceforth, SQLite).
    // Audit 495: 'Change: SQLite' stripped to a bare name and
    // superseded nothing; colon labels parse below, not framing.
    c = c.replace(/^(?:update|correction|decision|final|revised)\s*:\s*(?=(?:use|using)\b)/i, '');
    c = c.replace(/^(?:henceforth|henceforward|hereafter|hereinafter|from now on|from here on|going forward|going ahead|starting now|as of now)[,\s]+/i, '');
    c = c.replace(/^(?:only|exclusively|solely|just)\s+(?=(?:use|using)\b)/i, '');
    c = c.replace(/[,\s]+(?:and nothing else|nothing else|from now on|from here on|going forward|going ahead|henceforth|hereafter|now|exclusively|only|solely|forever|always)$/i, '');
    const ws = words494(c);
    if (!c || ws.length > 10) return null;
    if (/^(?:must|required|mandatory)\b/i.test(c)
      || /\bmust use\b/i.test(c)) return null;
    const lower = c.toLowerCase();
    const decide = (thingsIn, cls) => {
      // A purpose noun (files/storage/database) is context, not
      // the final/banned thing, unless it was named earlier.
      const things = thingsIn.filter((t) => !PURPOSE494.has(normWord494(t))
        || (earlier && earlier.has(normWord494(t))));
      if (!things.length) return null;
      const first = things[0];
      const isEarlier = earlier ? earlier.has(normWord494(first)) : null;
      if (cls === 'ban') return { ban: things.map(normWord494), final: null, affirm: null };
      if (cls === 'final' || cls === 'purpose') {
        if (isEarlier) return { ban: [], final: null, affirm: first };
        return { ban: [], final: first, affirm: null };
      }
      if (cls === 'descriptive' || cls === 'task' || cls === 'neutral') {
        return { ban: [], final: null, affirm: null, neutral: first };
      }
      // unknown / participle / adverb: direction from context.
      // Shape-only (earlier null) counts as a correction shape.
      if (isEarlier) return { ban: things.map(normWord494), final: null, affirm: null };
      return { ban: [], final: first, affirm: null };
    };
    let m;
    // Comparison / prefer-over targeted.
    m = /^(?:prefer|preference|favor|favour|lean|tilt)\s+(?:the\s+)?([A-Za-z][\w.-]*)\s+(?:over|to|above|before|instead of|rather than)\s+(?:the\s+)?([A-Za-z][\w.-]*)$/i.exec(c)
      || /^([A-Za-z][\w.-]*)\s+(?:preferred|favoured|favored)\s+over\s+(?:the\s+)?([A-Za-z][\w.-]*)$/i.exec(c)
      || /^([A-Za-z][\w.-]*)\s+(?:beats|beat|tops|top|outranks|outrank|outperforms|outperform|surpasses|surpass|eclipses|eclipse|dwarfs|dwarf|wins over|won over|trumps|trump|edges out|noses out|is better than|is superior to)\s+(?:the\s+)?([A-Za-z][\w.-]*)$/i.exec(c)
      || /^([A-Za-z][\w.-]*)\s*>\s*([A-Za-z][\w.-]*)$/.exec(c)
      || /^([A-Za-z][\w.-]*)\s*<\s*([A-Za-z][\w.-]*)$/.exec(c);
    if (m && isThing494(m[1], earlier) && isThing494(m[2], earlier)) {
      const finalFirst = !c.includes('<');
      return finalFirst
        ? { ban: [normWord494(m[2])], final: m[1], affirm: null }
        : { ban: [normWord494(m[1])], final: m[2], affirm: null };
    }
    // Anything/everything/all/nothing but/except/...
    m = /^(anything|everything|all|nothing)\s+(?:but|except|besides|apart from|other than)\s+(.+)$/i.exec(c);
    if (m) {
      const things = thingList494(m[2], earlier);
      if (things.length) {
        return m[1].toLowerCase() === 'nothing'
          ? decide(things, 'final')
          : { ban: things.map(normWord494), final: null, affirm: null };
      }
    }
    // No/not/never thing (ever/again/more), thing never/no more.
    m = /^(?:no|not|never)(?:\s+more|\s+again|\s+ever)?\s+(?:the\s+)?(.+?)(?:\s+(?:ever|again|more))?$/i.exec(c);
    if (m && /^(?:no|not|never)\b/i.test(c) && !/^(?:no arguments?|no discussion|no debate|no contest|no doubt)\b/i.test(c)) {
      const things = thingList494(m[1], earlier);
      if (things.length && ws.length <= 6) {
        return { ban: things.map(normWord494), final: null, affirm: null };
      }
    }
    m = /^(.+?)\s*,?\s+(?:never|no more|not again|not ever|never again)$/i.exec(c);
    if (m) {
      const things = thingList494(m[1], earlier);
      if (things.length) return { ban: things.map(normWord494), final: null, affirm: null };
    }
    // Colon label: label: thing list.
    // Audit 495: Change/Switch/New/Now/Zorp colon labels and a
    // purpose tail ('Zorp: SQLite for storage') supersede the
    // same-purpose/class clause only. Bare prefer/task/example
    // labels stay neutral; affirming an earlier thing drops
    // nothing collateral (decide handles it).
    m = /^([^:]{1,40}):\s*(?:use\s+|using\s+)?(?:the\s+)?(.+)$/i.exec(c);
    if (m) {
      const label = m[1].trim();
      const thingText = m[2].replace(/\s+(?:for|as)\s+(?:the\s+|a\s+|an\s+)?[A-Za-z][\w.-]*$/i,
        (tail) => (PURPOSE494.has(normWord494(tail.trim().split(/\s+/).pop())) ? '' : tail));
      const things = thingList494(thingText, earlier);
      if (things.length) {
        if (/^(?:prefer|preference|like|love|want|task|todo|check|test|example|option|alternative|candidate|note|notes|question|idea|suggestion|proposal|draft|goal|context|background|history|previous|consider|maybe|perhaps|possibly|probably|likely|thinking|try|experiment|explore|evaluate|assess|compare|versus|vs|what|how|should|could|might|may|would|if|whether)$/i.test(label)) {
          return { ban: [], final: null, affirm: null, neutral: things[0] };
        }
        if (NEUTRAL_LABEL494.test(label.toLowerCase())) {
          return { ban: [], final: null, affirm: null, neutral: things[0] };
        }
        if (/^(?:change|switch|new|now|update|revised|correction|decision|final|change of plan|new plan|going forward|from now|from now on|starting now|as of now)$/i.test(label)) {
          return decide(things, 'final');
        }
        if (/^(?:done|finished|settled|decided|final|complete|completed|concluded|closed|sealed|locked|chosen|selected)$/i.test(label)) {
          return decide(things, 'final');
        }
        const cls = phraseClass494(label);
        if (cls === 'ban' || cls === 'participle') {
          return { ban: things.map(normWord494), final: null, affirm: null };
        }
        if (cls === 'descriptive' || cls === 'task' || cls === 'neutral') {
          return { ban: [], final: null, affirm: null, neutral: things[0] };
        }
        return decide(things, 'final');
      }
    }
    // Thing is/was/are/were/been phrase.
    m = /^([A-Za-z][\w.-]*)\s+(?:is|was|are|were|been|becomes|became)\s+(?:the\s+|a\s+|an\s+)?(.+)$/i.exec(c);
    if (m && isThing494(m[1], earlier)) {
      const phrase = m[2].trim();
      if (/^(?:database|storage|db|cache|analytics|docs|choice|default|standard|go-to|go to|one|king|queen|champion|winner|victor|top dog|alpha|boss|chief|ruler|supreme|ultimate|definitive|conclusive|irrevocable|immutable|fixed|sealed|locked|settled|decided|chosen|selected|final|first choice|top choice|number one)$/i.test(phrase)) {
        return decide([m[1]], 'final');
      }
      if (/^(?:history|dead|gone|out|past|old|legacy|deprecated|banned|forbidden|prohibited|excluded|outlawed|blacklisted|vetoed|barred|cancelled|canceled|terminated|abolished|eradicated|annihilated|obliterated|destroyed|demolished|crushed|smashed|torpedoed|sunk|sabotaged|overthrown|toppled|dethroned|deposed|ousted|ejected|expelled|banished|exiled|deported|shunned|snubbed|spurned|rejected|refused|declined|dismissed|discarded|jettisoned|dumped|ditched|abandoned|forsaken|deserted|avoided|evaded|dodged|skipped|omitted|blocked|stopped|halted|ended|finished|concluded|closed|shut|frozen|suspended|paused|shelved|parked|mothballed|retired|sunset|deprecated|removed|deleted|erased|wiped|flushed|binned|murdered|executed|killed|scrapped|axed|eliminated|purged|disabled|struck|scratched|tossed|trashed|junked|sidelined|yanked|pulled|boycotted|decommissioned|buried|cut)$/i.test(phrase)) {
        return { ban: [normWord494(m[1])], final: null, affirm: null };
      }
      return decide([m[1]], phraseClass494(phrase));
    }
    m = /^(?:use|using)\s+(?:the\s+)?([A-Za-z][\w.-]*)(?:\s+(?:for|as)\s+(?:the\s+|a\s+|an\s+)?([A-Za-z][\w.-]*))?$/i.exec(c);
    if (m && isThing494(m[1], earlier)
      && (!m[2] || PURPOSE494.has(normWord494(m[2])))) {
      return decide([m[1]], 'final');
    }
    // Thing for/as purpose, purpose thing.
    m = /^([A-Za-z][\w.-]*)\s+(?:for|as)\s+(?:the\s+|a\s+|an\s+)?([A-Za-z][\w.-]*)$/i.exec(c);
    if (m && isThing494(m[1], earlier) && PURPOSE494.has(normWord494(m[2]))) {
      return decide([m[1]], 'purpose');
    }
    // Phrasal verb + particle + thing (check off Postgres).
    m = /^([A-Za-z][\w.-]*)\s+(out|off|away|down|up|in|on|over|through)\s+(?:the\s+)?(.+)$/i.exec(c);
    if (m) {
      const things = thingList494(m[3], earlier);
      const verb = m[1].toLowerCase();
      const particle = m[2].toLowerCase();
      if (things.length && /^(?:check|tick|mark|rule|count|leave|cut|weed|root|stamp|snuff|put|blow|kick|throw|toss|chuck|boot|show|usher|escort|march|take|pull|yank|dump|cross|strike|scratch|write|kill|phase|wind|shut|turn|switch|power|lock|freeze|seal|close|bar|block|ban|forbid|prohibit|outlaw|blacklist|veto|reject|refuse|expel|banish|exile|deport|ostracize|ostracise|shun|snub|spurn|decline|dismiss|discard|dispose|jettison|ditch|abandon|forsake|desert|quit|exit|flee|escape|avoid|evade|dodge|duck|sidestep|circumvent|bypass|skip|omit|exclude|stop|halt|cease|end|finish|conclude|suspend|pause|shelve|park|mothball|retire|sunset|deprecate|delete|erase|wipe|flush|bin|murder|execute|terminate|eradicate|abolish|cancel|remove|drop|scrap|axe|ax|annihilate|obliterate|exterminate|extinguish|quash|crush|smash|shatter|demolish|destroy|raze|level|flatten|bulldoze|steamroll|torpedo|sink|scuttle|sabotage|undermine|subvert|overthrow|topple|dethrone|depose|oust|eject)$/.test(verb)
        && /^(?:out|off|away|down|through)$/.test(particle)
        && !(verb === 'check' && particle === 'out')) {
        return { ban: things.map(normWord494), final: null, affirm: null };
      }
      if (things.length && /^(?:lock|bring|usher|welcome|roll|set|pick|choose|select|opt|commit|stick|stay|standardize|standardise|consolidate|default|crown|anoint|bless|back|support|go|land|settle|ship|launch|move|switch|migrate|convert|transition|change|revert|use|bet|double|lean|dig|plant|hitch|marry|wed|pledge|swear|stand|side|align|rally|root|cheer|vote|elect|appoint|name|declare|proclaim|decree|ordain|designate|confirm|ratify|approve|authorize|sanction|greenlight|okay|accept|espouse|advocate|promote|preach|evangelize|sell|keep|retain|continue|maintain|preserve|protect|defend|guard|hold|have|get|take|grab|seize|claim|own|run|operate|deploy|install|setup|configure|enable|activate|start|begin|open|unlock|release|publish|post|push|merge|deliver|send|give|offer|provide|supply|furnish|equip|provision|allocate|assign|nominate|propose|suggest|recommend|advise|urge|encourage|invite|ask|tell|say|call|term|dub|christen|baptize|consecrate|sanctify|hallow|venerate|revere|honor|honour|celebrate|praise|laud|applaud|toast|salute|hail|greet|hug|kiss)$/.test(verb)
        && /^(?:in|on|up|over|through)$/.test(particle)) {
        return decide(things, 'final');
      }
    }
    // Phrasal verb + thing + particle / thing + particle.
    m = /^([A-Za-z][\w.-]*(?:\s+[A-Za-z][\w.-]*){0,3}?)\s+(?:the\s+)?([A-Za-z][\w.-]*(?:\s*(?:,|\/|\band\b|\bor\b)\s*[A-Za-z][\w.-]*)*)\s+(out|off|away|down|up|in|on|over|through|the door|goodbye)$/i.exec(c);
    if (m) {
      const things = thingList494(m[2], earlier);
      const verbPhrase = m[1].toLowerCase();
      const banPhrasal494 = /^(?:check|tick|mark|rule|count|leave|cut|weed|root|stamp|snuff|put|blow|kick|throw|toss|chuck|boot|show|usher|escort|march|take|pull|yank|dump|cross|strike|scratch|write|kill|phase|wind|shut|turn|switch|power|lock|freeze|seal|close|bar|block|ban|forbid|prohibit|outlaw|blacklist|veto|reject|refuse|expel|banish|exile|deport|ostracize|ostracise|shun|snub|spurn|decline|dismiss|discard|dispose|jettison|ditch|abandon|forsake|desert|leave|quit|exit|flee|escape|avoid|evade|dodge|duck|sidestep|circumvent|bypass|skip|omit|exclude|stop|halt|cease|end|finish|conclude|suspend|pause|shelve|park|mothball|retire|sunset|deprecate|delete|erase|wipe|flush|bin|murder|execute|terminate|eradicate|abolish|cancel|remove|drop|scrap|axe|ax|annihilate|obliterate|exterminate|extinguish|quash|crush|smash|shatter|demolish|destroy|raze|level|flatten|bulldoze|steamroll|torpedo|sink|scuttle|sabotage|undermine|subvert|overthrow|topple|dethrone|depose|oust|eject)$/.test(verbPhrase.split(/\s+/)[0])
        && /^(?:out|off|away|down|through|the door|goodbye)$/.test(m[3].toLowerCase());
      if (things.length && (banPhrasal494 || (!TASK_VERB494.test(verbPhrase.split(/\s+/)[0])
        && !PREFER494.test(verbPhrase.split(/\s+/)[0])
        && !MAYBE494.test(verbPhrase.split(/\s+/)[0])))) {
        const particle = m[3].toLowerCase();
        if (particle === 'in' || particle === 'on' || particle === 'up') {
          return decide(things, 'final');
        }
        return { ban: things.map(normWord494), final: null, affirm: null };
      }
      if (things.length) return { ban: [], final: null, affirm: null, neutral: things[0] };
    }
    // Verb/phrase + thing list (leading).
    if (ws.length >= 2 && ws.length <= 8) {
      for (let split = 1; split <= Math.min(4, ws.length - 1); split += 1) {
        const head = ws.slice(0, split).join(' ').replace(/,$/, '');
        const rest = ws.slice(split).join(' ');
        const things = thingList494(rest, earlier);
        if (!things.length) continue;
        // Known thing + capitalized unknown marker (SQLite, Zorp)
        // is thing+trailing-marker, not marker+thing.
        if (split === 1 && things.length === 1
          && (KNOWN_THING494.has(head.toLowerCase()) || PURPOSE494.has(head.toLowerCase())
            || earlier?.has(head.toLowerCase()))
          && !KNOWN_THING494.has(things[0].toLowerCase())
          && !PURPOSE494.has(things[0].toLowerCase())
          && !earlier?.has(things[0].toLowerCase())) continue;
        const restWords = rest.split(/\s*(?:,|\/|\band\b|\bor\b)\s*/i).filter(Boolean);
        if (restWords.length !== things.length) continue;
        const cls = phraseClass494(head);
        if (cls === 'descriptive' || cls === 'task' || cls === 'neutral') {
          return { ban: [], final: null, affirm: null, neutral: things[0] };
        }
        return decide(things, cls);
      }
    }
    // Thing list + phrase (trailing).
    if (ws.length >= 2 && ws.length <= 8) {
      for (let split = ws.length - 1; split >= 1; split -= 1) {
        const head = ws.slice(0, split).join(' ');
        const tail = ws.slice(split).join(' ').replace(/^,\s*/, '');
        const things = thingList494(head, earlier);
        if (!things.length) continue;
        const headWords = head.split(/\s*(?:,|\/|\band\b|\bor\b)\s*/i).filter(Boolean);
        if (headWords.length !== things.length) continue;
        const cls = phraseClass494(tail);
        if (cls === 'descriptive' || cls === 'task' || cls === 'neutral') {
          return { ban: [], final: null, affirm: null, neutral: things[0] };
        }
        return decide(things, cls);
      }
    }
    return null;
  };
  const NO_STOP = new Set(['problem', 'worries', 'worry', 'thanks',
    'thank', 'idea', 'rush', 'hurry', 'need', 'longer', 'offense',
    'offence', 'biggie', 'sweat', 'chance', 'way', 'doubt']);
  // Audit 501 replace-verb class: trade/exchange/swap/replace
  // X for Y and swap/trade/exchange/replace <purpose> from X
  // to Y are targeted corrections naming the old thing.
  const CORRECTION501_RE = /\b(?:trade|trading|exchange|exchanging|swap|swapping|replace|replacing)\s+\S+\s+for\s+\S+|\b(?:trade|exchange|swap|replace)\b[^.!?;]{0,40}\bfrom\s+\S+\s+to\s+\S+|\b(?:switch|switching|move|moving|swap|swapping)\s+(?:out\s+)?\S+\s+out\s+for\s+\S+|\b(?:switch|switching|move|moving|swap|swapping)\s+out\s+\S+\s+for\s+\S+/i; // audit502 switch X out for Y
  const isCorrection = (c) => {
    if (CORRECTION501_RE.test(c) || CORRECTION_RE.test(c) || CORRECTION_CASE_RE.test(c)
      || CORRECTION485_RE.test(c) || CORRECTION486_RE.test(c)
      || CORRECTION487_RE.test(c) || CORRECTION488_RE.test(c)
      || CORRECTION489_RE.test(c) || CORRECTION490_RE.test(c)
      || CORRECTION491_RE.test(c) || CORRECTION492_RE.test(c)
      || CORRECTION493_RE.test(c)) return true;
    const generic494 = analyze494(c, null);
    if (generic494 && !generic494.neutral) {
      // Ordinary prose (Build it before you start testing,
      // Without a doubt it works) is not a correction: a generic
      // correction names a capitalized or known thing.
      const named = c.split(/\s+/).slice(1)
        .some((w) => /^[A-Z]/.test(w)
          || (KNOWN_THING494.has(normWord494(w)) && !PURPOSE494.has(normWord494(w))))
        || (KNOWN_THING494.has(normWord494(c.split(/\s+/)[0] || ''))
          && !PURPOSE494.has(normWord494(c.split(/\s+/)[0] || '')));
      if (named) return true;
    }
    const m = /(?:^|,\s*)[Nn]o\s+(?:more\s+)?([a-z][\w.-]*)/.exec(c);
    return Boolean(m && !NO_STOP.has(m[1].toLowerCase()));
  };
  // Audit 484: object-inserted corrections ('Switch storage from Postgres
  // to SQLite', 'No more Postgres, use SQLite') carry no keyword.
  // Audit 497: 'Switch storage over to SQLite' / 'Switch our
  // storage system to SQLite' carried no correction keyword
  // shape and kept Postgres. Purpose words between verb and to
  // count. Audit 498: purpose length/order — a long purpose
  // ('our primary production storage database system', 1-8
  // words, finite) and over/back particles in any order before
  // the purpose or before to ('switch over storage to X',
  // 'switch storage over back to X', 'switch back over our
  // storage system to X') kept Postgres the same way.
  // Audit 499: bounds widened consistently at every site
  // (purpose 1-12 words, over/back particles 0-3 each side):
  // a 9-word purpose and 'switch storage over back over to X'
  // (3 particles) still kept Postgres at 1-8 / 0-2.
  const OBJECT_CORRECTION_RE = /\b(?:switching|moving|migrating|converting|changing|transitioning|switch|move|migrate|convert|change|transition|swap|swapping|trade|trading|exchange|exchanging|replace|replacing)\b[^.!?;]{0,30}\bfrom\s+\S+\s+to\b|\bno more\s+\S+,?\s+use\b|\b(?:switching|changing|moving|migrating|converting|transitioning|switched|changed|moved|migrated|converted|transitioned|switch|change|move|migrate|convert|transition|swap|swapping|trade|trading|exchange|exchanging|replace|replacing)\s+(?:(?:over|back)\s+)*(?:the\s+|our\s+|my\s+)?(?:(?!to\b|over\b|back\b|from\b)[A-Za-z][\w.-]*\s+){1,12}(?:(?:over|back)\s+)*to\s+\S+/i;
  clauses.forEach((clause, ci) => {
    const c = String(clause).replace(/\s+/g, ' ').trim();
    // Audit 500 hedge prefix: 'Maybe/Perhaps/Consider
    // switching storage to SQLite' is tentative, not a
    // correction — it dropped Postgres and extracted as a
    // must-tier constraint. A hedge-prefixed correction/use
    // clause is neutral: it supersedes nothing and is not
    // itself a constraint (prefer/task/maybe stay neutral).
    // Audit 501 clause modality, any position: Tentatively /
    // Propose / Suggest / Probably / I think / We could /
    // Hypothetically / For example switch..., suffix maybe,
    // interrogative (Should we switch...? / Switch...?) are
    // tentative, not corrections — neutral, supersede nothing,
    // not extracted. A hard must/never clause stays a
    // constraint; plain switch affirm/targeted cache stays.
    // Audit 502 modality: Potentially/Ideally/Tentative
    // switch, suffix if possible/eventually/when ready, and
    // What if switch are tentative the same way — neutral,
    // supersede nothing, not extracted.
    // Audit 503 negated switch: 'Do not/Never/No switching
    // storage to SQLite' is a prohibition — extract it, keep
    // Postgres, supersede nothing. It used to drop Postgres
    // as if the switch had happened.
    // Audit 504 prohibition dress: Refrain from / Avoid / We
    // must not / Not switching / Switching ... is forbidden
    // are the same prohibition (extract, keep Postgres).
    if (/^(?:do not|don't|dont|never|no|refrain from|avoid|(?:we\s+)?must not|not)\b[^.!?;]{0,24}?\b(?:switching|switch|moving|move|migrating|migrate|replacing|replace|swapping|swap|changing|change)\b/i.test(c)
      || /^(?:switching|moving|migrating|replacing|swapping|changing)\b[^.!?;]{0,48}?\b(?:is\s+)?(?:forbidden|prohibited|banned|not allowed|not permitted)\b/i.test(c)) {
      const key = c.toLowerCase();
      if (!seen.has(key)) {
        seen.add(key);
        picked.push({ c: c.replace(/\.+$/, ''), i: ci * 1000, rank: 1, negatedSwitch503: true });
      }
      return;
    }
    // Audit 503 future/modal switch: someday / next quarter /
    // down the road / at some point / later / in the future /
    // we may / leaning toward / plan to switch are neutral
    // like the 500-502 hedges. 'Must use Postgres if
    // possible' is soft, not a hard must: the if-possible
    // suffix neutralises even a must clause. Plain switch /
    // swap / replace / move / migrate targeted and questions /
    // Eventually stay as before.
    // Audit 504 conditional/future switch: If needed /
    // only if it fails / in a future release / next sprint
    // switch is neutral like the 503 future forms; Must use
    // X where/when possible is soft like if possible. Plain
    // switch now/tomorrow stays a correction.
    const MODALITY501 = /\b(?:tentatively|tentative|potentially|ideally|hypothetically|probably|possibly|maybe|perhaps|propose|proposing|proposal|suggest|suggesting|suggestion|consider|considering|thinking about|what about|what if|if possible|where possible|when possible|if needed|only if|eventually|when ready|might|could|should we|shall we|would we|we could|we may|may switch|i think|i guess|i suppose|for example|for instance|e\.g\.|in theory|optionally|someday|some day|next quarter|next year|next sprint|next release|future release|down the road|at some point|in the future|leaning|plan to|planning to|plans to|later)\b/i;
    const CORRECTION_VERB501 = /\b(?:switching|switch|moving|move|migrating|migrate|converting|convert|changing|change|transitioning|transition|replacing|replace|swapping|swap|trading|trade|exchanging|exchange|using|use|adopting|adopt)\b/i;
    if (CORRECTION_VERB501.test(c)
      && (!/^(?:must|never|only|budget|deadline)\b/i.test(c)
        || /\b(?:if|where|when) possible\b/i.test(c))
      && (MODALITY501.test(c) || /\?\s*$/.test(c))) return;
    const hits = [...c.matchAll(CONSTRAINT_RE)];
    // Audit 477: a correction with NO constraint keyword
    // ("Actually use SQLite instead of Postgres") is still the
    // owner's final word — it extracts as a must-tier constraint
    // and supersedes earlier clauses naming the replaced thing.
    if (!hits.length && (isCorrection(c) || OBJECT_CORRECTION_RE.test(c)) && c.length >= 8) {
      const key = c.toLowerCase();
      if (!seen.has(key)) {
        seen.add(key);
        picked.push({ c: c.replace(/\.+$/, ''), i: ci * 1000, rank: 3, correction: true });
      }
      return;
    }
    if (!hits.length) return;
    const windows = [];
    if (c.length <= 140) {
      windows.push({ text: c, at: hits[0].index, rank: constraintRank(c) });
    } else {
      let coveredUntil = -1;
      for (const hit of hits) {
        // Covered only with tail room: a keyword at the window edge
        // ("...then never del|ete prod") needs its own window.
        if (hit.index + 40 <= coveredUntil) continue;
        const from = Math.max(0, hit.index - 40);
        const slice = c.slice(from, from + 140).trim();
        // Rank from occurrences fully covered by this window, so an
        // edge-truncated "never del" cannot steal the never rank
        // from the window that actually carries the constraint,
        // while a budget sharing the window still ranks top.
        const covered = hits.filter((h) => h.index >= from && h.index + 40 <= from + 140);
        const rank = Math.min(...covered.map((h) => constraintRank(h[0])));
        windows.push({ text: `${from ? '…' : ''}${slice}`, at: hit.index, rank });
        coveredUntil = from + 140;
      }
    }
    for (const w of windows) {
      const text2 = w.text.replace(/\.+$/, '');
      const key = text2.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      picked.push({ c: text2, i: ci * 1000 + w.at, rank: w.rank });
    }
  });
  // Audit 477 supersede: a correction naming what it replaces
  // ("instead of Postgres", "not Postgres", "replace Postgres
  // with SQLite") drops earlier picked clauses naming that
  // thing, so the anchor never carries both sides.
  for (const x of picked) {
    if (!x.negatedSwitch503 && (isCorrection(x.c) || OBJECT_CORRECTION_RE.test(x.c))) x.correction = true;
  }
  const superseded = new Set();
  for (const x of picked.filter((y) => y.correction)) {
    // Audit 483 multi-target lists: comma lists with a final
    // and/or ('Never use Postgres, MySQL, or Mongo', 'Postgres,
    // MySQL, and Mongo are banned', 'Replace Postgres and MySQL
    // with SQLite', past-tense from/to) drop EVERY named target,
    // not just the first two the 482 separator pattern reached.
    const LIST = String.raw`([A-Za-z][\w.-]*(?:\s*(?:,\s*(?:(?:and|or)\s+)?|(?:and|or)\s+|\/\s*)[A-Za-z][\w.-]*)+)`;
    const splitList = (matches) => matches
      .flatMap((m) => m[1].split(/\s*(?:,|\/|\band\b|\bor\b)\s*/i)
        .filter(Boolean).map((w) => [null, w]));
    const replaced = [
      ...splitList([...x.c.matchAll(new RegExp(String.raw`\binstead of\s+(?:the\s+|using\s+)?${LIST}`, 'gi'))]),
      ...x.c.matchAll(/\binstead of\s+(?:the\s+|using\s+)?([A-Za-z][\w.-]*)/gi),
      ...splitList([...x.c.matchAll(new RegExp(String.raw`\breplace\s+${LIST}\s+with\b`, 'gi'))]),
      ...x.c.matchAll(/\breplace\s+([A-Za-z][\w.-]*)\s+with\b/gi),
      // Audit 500 explicit old->new with purpose: 'Replace
      // Postgres for storage with SQLite' kept Postgres and
      // dropped Mongo (wrong target) because the purpose
      // phrase broke the replace-X-with capture and the
      // generic sweep guessed. The named old thing (and its
      // purpose clause) is the only target.
      ...splitList([...x.c.matchAll(new RegExp(String.raw`\b(?:replace|swap|exchange)\s+${LIST}\s+(?:for|as)\s+(?:[A-Za-z][\w.-]*\s+){0,4}?with\b`, 'gi'))]),
      ...x.c.matchAll(/\b(?:replace|swap|exchange)\s+([A-Za-z][\w.-]*)\s+(?:for|as)\s+(?:[A-Za-z][\w.-]*\s+){0,4}?with\b/gi),
      // Audit 501 replace-verb targeted: Trade/Exchange
      // Postgres for SQLite (storage) drops Postgres only;
      // Swap storage from Postgres to SQLite drops Postgres
      // only, keeps Mongo. Purpose word itself is not target.
      ...splitList([...x.c.matchAll(new RegExp(String.raw`\b(?:trade|exchange|swap|replace)\s+${LIST}\s+for\b`, 'gi'))]),
      ...x.c.matchAll(/\b(?:trade|exchange|swap|replace)\s+([A-Za-z][\w.-]*)\s+for\b/gi),
      // Audit 502 switch-out targeted: 'Switch Postgres out
      // for SQLite' / 'Switch out Postgres for SQLite' drops
      // Postgres only, keeps Mongo/MySQL/Redis.
      ...splitList([...x.c.matchAll(new RegExp(String.raw`\b(?:switch|move|swap)\s+(?:out\s+)?${LIST}\s+out\s+for\b`, 'gi'))]),
      ...x.c.matchAll(/\b(?:switch|move|swap)\s+(?:out\s+)?([A-Za-z][\w.-]*)\s+out\s+for\b/gi),
      ...x.c.matchAll(/\b(?:switch|move|swap)\s+out\s+([A-Za-z][\w.-]*)\s+for\b/gi),
      ...splitList([...x.c.matchAll(new RegExp(String.raw`\b(?:trade|exchange|swap|replace)\b[^.!?;]{0,40}\bfrom\s+${LIST}\s+to\b`, 'gi'))]),
      ...x.c.matchAll(/\b(?:trade|exchange|swap|replace)\b[^.!?;]{0,40}\bfrom\s+([A-Za-z][\w.-]*)\s+to\b/gi),
      ...splitList([...x.c.matchAll(new RegExp(String.raw`\bnot\s+${LIST}`, 'gi'))]),
      ...x.c.matchAll(/\bnot\s+([A-Za-z][\w.-]*)/gi),
      ...splitList([...x.c.matchAll(new RegExp(String.raw`\b(?:drop|ditch|swap)\s+${LIST}\b`, 'gi'))]),
      ...x.c.matchAll(/\b(?:drop|ditch|swap)\s+([A-Za-z][\w.-]*)\b/gi),
      ...splitList([...x.c.matchAll(new RegExp(String.raw`\b(?:moving|switching|migrating|converting|transitioning|moved|switched|migrated|converted|transitioned|move|switch|migrate|convert|transition) from\s+${LIST}\s+to\b`, 'gi'))]),
      ...x.c.matchAll(/\b(?:moving|switching|migrating|converting|transitioning|moved|switched|migrated|converted|transitioned|move|switch|migrate|convert|transition) from\s+([A-Za-z][\w.-]*)\s+to\b/gi),
      // Audit 484 object-inserted corrections: 'Switch storage from Postgres to SQLite'.
      ...splitList([...x.c.matchAll(new RegExp(String.raw`\b(?:changing|moving|switching|migrating|converting|transitioning|changed|moved|switched|migrated|converted|transitioned|change|move|switch|migrate|convert|transition)\b[^.!?;]{0,30}\bfrom\s+${LIST}\s+to\b`, 'gi'))]),
      ...x.c.matchAll(/\b(?:changing|moving|switching|migrating|converting|transitioning|changed|moved|switched|migrated|converted|transitioned|change|move|switch|migrate|convert|transition)\b[^.!?;]{0,30}\bfrom\s+([A-Za-z][\w.-]*)\s+to\b/gi),
      ...splitList([...x.c.matchAll(new RegExp(String.raw`\b(?:changing|moving|migrating|converting|switching|transitioning|changed|moved|migrated|converted|switched|transitioned|change|move|migrate|convert|switch|transition)\s+${LIST}\s+to\b`, 'gi'))]),
      ...x.c.matchAll(/\b(?:changing|moving|migrating|converting|switching|transitioning|changed|moved|migrated|converted|switched|transitioned|change|move|migrate|convert|switch|transition)\s+([A-Za-z][\w.-]*)\s+to\b/gi),
      ...x.c.matchAll(/\bno\s+([A-Za-z][\w.-]*),?\s+use\b/gi),
      ...splitList([...x.c.matchAll(new RegExp(String.raw`\bover\s+${LIST}`, 'gi'))]),
      ...x.c.matchAll(/\bover\s+([A-Za-z][\w.-]*)/gi),
      ...x.c.matchAll(/\bforget\s+([A-Za-z][\w.-]*)/gi),
      ...splitList([...x.c.matchAll(new RegExp(String.raw`\brather than\s+(?:the\s+|using\s+)?${LIST}`, 'gi'))]),
      ...x.c.matchAll(/\brather than\s+(?:the\s+|using\s+)?([A-Za-z][\w.-]*)/gi),
      ...splitList([...x.c.matchAll(new RegExp(String.raw`\bin place of\s+(?:the\s+|using\s+)?${LIST}`, 'gi'))]),
      ...x.c.matchAll(/\bin place of\s+(?:the\s+|using\s+)?([A-Za-z][\w.-]*)/gi),
      ...splitList([...x.c.matchAll(new RegExp(String.raw`\b${LIST}\s+(?:is|are)\s+(?:banned|forbidden|out|dead|gone)\b`, 'gi'))]),
      ...x.c.matchAll(/\b([A-Za-z][\w.-]*)\s+(?:is|are)\s+(?:banned|forbidden|out|dead|gone)\b/gi),
      ...splitList([...x.c.matchAll(new RegExp(String.raw`\b(?:never|do not|don't|dont|must not|no longer|stop)\s+(?:use|using)\s+${LIST}`, 'gi'))]),
      ...splitList([...x.c.matchAll(new RegExp(String.raw`\b(?:banned|forbidden|ban|scrap|scrapping|axe|kill)\s+(?:the\s+)?${LIST}`, 'gi'))]),
      ...x.c.matchAll(/\b(?:never|do not|don't|dont|must not|no longer|stop)\s+(?:use|using)\s+(?:the\s+)?([A-Za-z][\w.-]*)/gi),
      ...x.c.matchAll(/\b(?:banned|forbidden|ban|scrap|scrapping|axe|kill)\s+(?:the\s+)?([A-Za-z][\w.-]*)/gi),
      // Audit 484 ban/passive captures: avoid/no/prohibited/
      // retired name the dropped thing; passive replaced-by
      // names it before the verb.
      ...splitList([...x.c.matchAll(new RegExp(String.raw`\bavoid\s+(?:using\s+)?(?:the\s+)?${LIST}`, 'gi'))]),
      ...x.c.matchAll(/\bavoid\s+(?:using\s+)?(?:the\s+)?([A-Za-z][\w.-]*)/gi),
      ...splitList([...x.c.matchAll(new RegExp(String.raw`(?:^|,\s*)[Nn]o\s+(?:more\s+)?${LIST}`, 'g'))]),
      ...x.c.matchAll(/(?:^|,\s*)[Nn]o\s+(?:more\s+)?([A-Z][\w.-]*)/g),
      ...splitList([...x.c.matchAll(new RegExp(String.raw`\b${LIST}\s+(?:is|are)\s+(?:prohibited|retired)\b`, 'gi'))]),
      ...x.c.matchAll(/\b([A-Za-z][\w.-]*)\s+(?:is|are)\s+(?:prohibited|retired)\b/gi),
      ...x.c.matchAll(/\buse of\s+(?:the\s+)?([A-Za-z][\w.-]*)\s+is prohibited\b/gi),
      ...splitList([...x.c.matchAll(new RegExp(String.raw`\b(?:prohibited|retired)\s*:\s*${LIST}`, 'gi'))]),
      ...x.c.matchAll(/\b(?:prohibited|retired)\s*:\s*([A-Za-z][\w.-]*)/gi),
      ...splitList([...x.c.matchAll(new RegExp(String.raw`\bretir(?:e|ed|ing)\s+(?:the\s+)?${LIST}`, 'gi'))]),
      ...x.c.matchAll(/\bretir(?:e|ed|ing)\s+(?:the\s+)?([A-Za-z][\w.-]*)/gi),
      ...x.c.matchAll(/\b([A-Za-z][\w.-]*)\s+(?:was|has been|have been|is being)\s+replaced\s+(?:by|with)\b/gi),
      // Audit 485 ban verbs + passive + lowercase no, list forms
      // included; each names exactly what it drops (targeted).
      ...splitList([...x.c.matchAll(new RegExp(String.raw`\b(?:remove|kill|drop|exclude|abandon|ditch|scrap|axe|sunset|deprecate|phase out|get rid of|switch away from|migrate off|move away from|walk away from)\s+(?:using\s+)?(?:the\s+)?${LIST}`, 'gi'))]),
      ...x.c.matchAll(/\b(?:remove|kill|drop|exclude|abandon|ditch|scrap|axe|sunset|deprecate|phase out|get rid of|switch away from|migrate off|move away from|walk away from)\s+(?:using\s+)?(?:the\s+)?([A-Za-z][\w.-]*)/gi),
      ...splitList([...x.c.matchAll(new RegExp(String.raw`\b${LIST}\s+(?:is|are|was|were)\s+(?:deprecated|sunset|removed|excluded|abandoned|dropped|killed|phased out)\b`, 'gi'))]),
      ...x.c.matchAll(/\b([A-Za-z][\w.-]*)\s+(?:is|are|was|were)\s+(?:deprecated|sunset|removed|excluded|abandoned|dropped|killed|phased out)\b/gi),
      ...splitList([...x.c.matchAll(new RegExp(String.raw`(?:^|,\s*)[Nn]o\s+(?:more\s+)?${LIST}`, 'g'))]),
      ...x.c.matchAll(/(?:^|,\s*)[Nn]o\s+(?:more\s+)?([a-z][\w.-]*)/g),
      // Audit 486 ban verbs + passive, list forms included.
      ...splitList([...x.c.matchAll(new RegExp(String.raw`\b(?:banish|eliminate|purge|disable|block|forbid|ban)\s+(?:using\s+)?(?:the\s+)?${LIST}`, 'gi'))]),
      ...x.c.matchAll(/\b(?:banish|eliminate|purge|disable|block|forbid|ban)\s+(?:using\s+)?(?:the\s+)?([A-Za-z][\w.-]*)/gi),
      ...splitList([...x.c.matchAll(new RegExp(String.raw`\b${LIST}\s+(?:is|are|was|were)\s+(?:banned|forbidden|blocked|disabled|eliminated|purged|banished)\b`, 'gi'))]),
      ...x.c.matchAll(/\b([A-Za-z][\w.-]*)\s+(?:is|are|was|were)\s+(?:banned|forbidden|blocked|disabled|eliminated|purged|banished)\b/gi),
      // Audit 487 ban verbs + passive, list forms included.
      ...splitList([...x.c.matchAll(new RegExp(String.raw`\b(?:outlaw|blacklist|veto|reject|refuse|bar|expel)\s+(?:using\s+)?(?:the\s+)?${LIST}`, 'gi'))]),
      ...x.c.matchAll(/\b(?:outlaw|blacklist|veto|reject|refuse|bar|expel)\s+(?:using\s+)?(?:the\s+)?([A-Za-z][\w.-]*)/gi),
      ...splitList([...x.c.matchAll(new RegExp(String.raw`\b${LIST}\s+(?:is|are|was|were)\s+(?:outlawed|blacklisted|vetoed|rejected|refused|barred|expelled)\b`, 'gi'))]),
      ...x.c.matchAll(/\b([A-Za-z][\w.-]*)\s+(?:is|are|was|were)\s+(?:outlawed|blacklisted|vetoed|rejected|refused|barred|expelled)\b/gi),
      // Audit 488 ban verbs + X-replaces-Y named target.
      ...splitList([...x.c.matchAll(new RegExp(String.raw`\b(?:prohibit|ax)\s+(?:using\s+)?(?:the\s+)?${LIST}`, 'gi'))]),
      ...x.c.matchAll(/\b(?:prohibit|ax)\s+(?:using\s+)?(?:the\s+)?([A-Za-z][\w.-]*)/gi),
      ...x.c.matchAll(/\b[A-Za-z][\w.-]*\s+replaces\s+(?:the\s+)?([A-Za-z][\w.-]*)/gi),
      ...splitList([...x.c.matchAll(new RegExp(String.raw`\b${LIST}\s+(?:is|are|was|were)\s+(?:prohibited|axed)\b`, 'gi'))]),
      ...x.c.matchAll(/\b([A-Za-z][\w.-]*)\s+(?:is|are|was|were)\s+(?:prohibited|axed)\b/gi),
      // Audit 489 ban verbs + steer-clear/hands-off/off-limits/
      // not-allowed named targets, list forms included.
      ...splitList([...x.c.matchAll(new RegExp(String.raw`\b(?:strike|scratch|toss|trash|junk|shelve|sideline|yank|pull|dump|boycott|shun)\s+(?:using\s+)?(?:the\s+)?${LIST}`, 'gi'))]),
      ...x.c.matchAll(/\b(?:strike|scratch|toss|trash|junk|shelve|sideline|yank|pull|dump|boycott|shun)\s+(?:using\s+)?(?:the\s+)?([A-Za-z][\w.-]*)/gi),
      ...splitList([...x.c.matchAll(new RegExp(String.raw`\b(?:steer clear of|keep hands off|hands off)\s+(?:the\s+)?${LIST}`, 'gi'))]),
      ...x.c.matchAll(/\b(?:steer clear of|keep hands off|hands off)\s+(?:the\s+)?([A-Za-z][\w.-]*)/gi),
      ...splitList([...x.c.matchAll(new RegExp(String.raw`\b${LIST}\s+(?:is|are|was|were)?\s*(?:off[- ]limits|not allowed)\b`, 'gi'))]),
      ...x.c.matchAll(/\b([A-Za-z][\w.-]*)\s+(?:is\s+)?(?:off[- ]limits|not allowed)\b/gi),
      ...splitList([...x.c.matchAll(new RegExp(String.raw`^\s*(?:off[- ]limits|not allowed)\s*:\s*${LIST}`, 'gi'))]),
      ...x.c.matchAll(/^\s*(?:off[- ]limits|not allowed)\s*:\s*([A-Za-z][\w.-]*)/gi),
      // Audit 490 ban captures: say-no-to/decommission/
      // done-with named targets, list forms included.
      ...splitList([...x.c.matchAll(new RegExp(String.raw`\b(?:say no to|never say yes to|decommission|done with)\s+(?:the\s+)?${LIST}`, 'gi'))]),
      ...x.c.matchAll(/\b(?:say no to|never say yes to|decommission|done with)\s+(?:the\s+)?([A-Za-z][\w.-]*)/gi),
      ...splitList([...x.c.matchAll(new RegExp(String.raw`\b${LIST}\s+(?:is|are|was|were)\s+decommissioned\b`, 'gi'))]),
      ...x.c.matchAll(/\b([A-Za-z][\w.-]*)\s+(?:is|are|was|were)\s+decommissioned\b/gi),
      // Audit 491 ban captures: banned/forbidden colon+passive,
      // never-again, goodbye/kick/boot/door/history/bury/cut
      // named targets, list forms included.
      ...splitList([...x.c.matchAll(new RegExp(String.raw`\b(?:banned|forbidden)\s*:\s*${LIST}`, 'gi'))]),
      ...x.c.matchAll(/\b(?:banned|forbidden)\s*:\s*([A-Za-z][\w.-]*)/gi),
      ...splitList([...x.c.matchAll(new RegExp(String.raw`\b${LIST}\s+(?:banned|forbidden|never again)\b`, 'gi'))]),
      ...x.c.matchAll(/\b([A-Za-z][\w.-]*)\s+(?:banned|forbidden|never again)\b/gi),
      ...splitList([...x.c.matchAll(new RegExp(String.raw`\b(?:never again|say goodbye to|goodbye|bury|cut)\s+(?:the\s+)?${LIST}`, 'gi'))]),
      ...x.c.matchAll(/\b(?:never again|say goodbye to|goodbye|bury|cut)\s+(?:the\s+)?([A-Za-z][\w.-]*)/gi),
      ...x.c.matchAll(/\bkick\s+(?:the\s+)?([A-Za-z][\w.-]*)\s+out\b/gi),
      ...x.c.matchAll(/\bboot\s+(?:the\s+)?([A-Za-z][\w.-]*)(?:\s+out)?\b/gi),
      ...x.c.matchAll(/\bshow\s+(?:the\s+)?([A-Za-z][\w.-]*)\s+the door\b/gi),
      ...x.c.matchAll(/\b([A-Za-z][\w.-]*)\s+is history\b/gi),
      // Audit 492 ban captures: out-with/evict/exile/RIP/
      // wave-goodbye/kiss-goodbye/must-go/take-out/never/
      // absolutely-finished/through-with named targets, lists too.
      ...splitList([...x.c.matchAll(new RegExp(String.raw`\b(?:out with|evict|exile|rip|wave goodbye to|take out|absolutely finished with|finished through|through with)\s+(?:the\s+)?${LIST}`, 'gi'))]),
      ...x.c.matchAll(/\b(?:out with|evict|exile|rip|wave goodbye to|take out|absolutely finished with|finished through|through with)\s+(?:the\s+)?([A-Za-z][\w.-]*)/gi),
      ...splitList([...x.c.matchAll(new RegExp(String.raw`\bkiss\s+(?:the\s+)?${LIST}\s+goodbye\b`, 'gi'))]),
      ...x.c.matchAll(/\bkiss\s+(?:the\s+)?([A-Za-z][\w.-]*)\s+goodbye\b/gi),
      ...splitList([...x.c.matchAll(new RegExp(String.raw`\b${LIST}\s+must go\b`, 'gi'))]),
      ...x.c.matchAll(/\b([A-Za-z][\w.-]*)\s+must go\b/gi),
      ...splitList([...x.c.matchAll(new RegExp(String.raw`\bnever\s+(?:the\s+)?${LIST}`, 'gi'))]),
      ...x.c.matchAll(/\bnever\s+(?:the\s+)?([A-Za-z][\w.-]*)/gi),
      // Audit 493 ban captures: ostracize/cross/delete/erase/
      // wipe/flush/bin/murder/execute/terminate/eradicate/
      // abolish/cancel/cancelled/dead/farewell/goodbye/not-ever/
      // never-ever/anything-but/everything-but/all-but named
      // targets, list forms included.
      ...splitList([...x.c.matchAll(new RegExp(String.raw`\b(?:ostracize|cross out|delete|erase|wipe|flush|bin|murder|execute|terminate|eradicate|abolish|cancel|farewell to|farewell|never ever|anything but|everything but|all but)\s+(?:the\s+)?${LIST}`, 'gi'))]),
      ...x.c.matchAll(/\b(?:ostracize|cross out|delete|erase|wipe|flush|bin|murder|execute|terminate|eradicate|abolish|cancel|farewell to|farewell|never ever|anything but|everything but|all but)\s+(?:the\s+)?([A-Za-z][\w.-]*)/gi),
      ...x.c.matchAll(/\bcross\s+(?:the\s+)?([A-Za-z][\w.-]*)\s+(?:out|off)\b/gi),
      ...splitList([...x.c.matchAll(new RegExp(String.raw`^\s*(?:cancelled|dead|farewell|goodbye)\s*:\s*${LIST}`, 'gi'))]),
      ...x.c.matchAll(/^\s*(?:cancelled|dead|farewell|goodbye)\s*:\s*([A-Za-z][\w.-]*)/gi),
      ...splitList([...x.c.matchAll(new RegExp(String.raw`\b${LIST}\s*,?\s*(?:is\s+)?(?:cancelled|farewell|goodbye|not ever)\b`, 'gi'))]),
      ...x.c.matchAll(/\b([A-Za-z][\w.-]*)\s*,?\s*(?:is\s+)?(?:cancelled|farewell|goodbye|not ever)\b/gi),
      ...x.c.matchAll(/\bgoodbye\s*,\s*(?:the\s+)?([A-Za-z][\w.-]*)/gi),
      ...x.c.matchAll(/\bnot\s+(?:the\s+)?([A-Za-z][\w.-]*)\s+ever\b/gi),
      ...x.c.matchAll(/\b([A-Za-z][\w.-]*)\s*(?:->|→|=>)\s*[A-Za-z][\w.-]*/gi),
    ].map((m) => m[1].toLowerCase())
      // Audit 484: PostgreSQL and Postgres name the same replaced store.
      .map((w) => (w === 'postgresql' ? 'postgres' : w))
      .filter((w) => w.length >= 3 && !['the', 'that', 'this', 'using', 'with', 'problem', 'worries', 'thanks', 'only', 'exclusively', 'locked', 'chosen', 'final', 'will', 'our', 'use', 'solely', 'just', 'pick', 'choose', 'nothing', 'none', 'else', 'wins', 'alone', 'forward', 'going', 'outlaw', 'blacklist', 'veto', 'reject', 'refuse', 'bar', 'expel', 'select', 'default', 'prohibit', 'ax', 'embrace', 'land', 'landed', 'replaces', 'done', 'finished', 'champion', 'endorse', 'insist', 'demand', 'require', 'mandate', 'verdict', 'answer', 'choice', 'winner', 'takes', 'forever', 'always', 'period', 'hereafter', 'moving', 'ahead', 'strike', 'scratch', 'toss', 'trash', 'junk', 'shelve', 'sideline', 'yank', 'pull', 'dump', 'boycott', 'shun', 'steer', 'clear', 'hands', 'off', 'limits', 'allowed', 'prefer', 'lock', 'decide', 'decided', 'decision', 'made', 'here', 'one', 'decommission', 'decommissioned', 'say', 'yes', 'discussion', 'debate', 'settles', 'case', 'closed', 'deal', 'sealed', 'stop', 'bet', 'betting', 'turning', 'back', 'banned', 'forbidden', 'goodbye', 'kick', 'boot', 'door', 'history', 'bury', 'cut', 'again', 'show', 'full', 'all', 'story', 'last', 'word', 'discussion', 'negotiable', 'leave', 'bust', 'evict', 'exile', 'rip', 'wave', 'kiss', 'must', 'go', 'never', 'absolutely', 'through', 'out', 'call', 'arguments', 'argument', 'permanently', 'enough', 'mic', 'qed', 'king', 'reigns', 'win', 'ftw', 'team', 'ostracize', 'cross', 'delete', 'erase', 'wipe', 'flush', 'bin', 'murder', 'execute', 'terminate', 'eradicate', 'abolish', 'cancel', 'cancelled', 'dead', 'farewell', 'ever', 'anything', 'everything', 'settled', 'live', 'long', 'takes'].includes(w));
    // 'Update: use SQLite' / 'Switch to SQLite' / 'Actually use
    // SQLite' / 'From now on use SQLite' name no replaced thing,
    // but each is the final word over an earlier 'must use
    // Postgres' (audit 479: only final:/update: extracted, the
    // rest kept both sides in the anchor).
    const STOP = new Set(['the', 'that', 'this', 'a', 'an', 'it', 'using', 'with', 'to', 'now', 'for', 'only', 'exclusively', 'locked', 'chosen', 'final', 'will', 'our', 'database', 'storage', 'choice', 'more', 'use', 'solely', 'just', 'pick', 'choose', 'picked', 'nothing', 'none', 'we', 'is', 'are', 'else', 'wins', 'alone', 'forward', 'going', 'on', 'onto', 'standardize', 'consolidate', 'default', 'stick', 'stay', 'commit', 'opt', 'select', 'embrace', 'embracing', 'land', 'landed', 'landing', 'replaces', 'prohibit', 'ax', 'done', 'finished', 'champion', 'endorse', 'insist', 'demand', 'require', 'mandate', 'verdict', 'answer', 'choice', 'winner', 'takes', 'forever', 'always', 'period', 'hereafter', 'moving', 'ahead', 'strike', 'scratch', 'toss', 'trash', 'junk', 'shelve', 'sideline', 'yank', 'pull', 'dump', 'boycott', 'shun', 'steer', 'clear', 'hands', 'off', 'limits', 'allowed', 'prefer', 'lock', 'decide', 'decided', 'decision', 'made', 'here', 'one', 'decommission', 'decommissioned', 'say', 'yes', 'discussion', 'debate', 'settles', 'case', 'closed', 'deal', 'sealed', 'stop', 'bet', 'betting', 'turning', 'back', 'banned', 'forbidden', 'goodbye', 'kick', 'boot', 'door', 'history', 'bury', 'cut', 'again', 'show', 'full', 'all', 'story', 'last', 'word', 'discussion', 'negotiable', 'leave', 'bust', 'evict', 'exile', 'rip', 'wave', 'kiss', 'must', 'go', 'never', 'absolutely', 'through', 'out', 'call', 'arguments', 'argument', 'permanently', 'enough', 'mic', 'qed', 'king', 'reigns', 'win', 'ftw', 'team', 'ostracize', 'cross', 'delete', 'erase', 'wipe', 'flush', 'bin', 'murder', 'execute', 'terminate', 'eradicate', 'abolish', 'cancel', 'cancelled', 'dead', 'farewell', 'ever', 'anything', 'everything', 'settled', 'live', 'long', 'takes']);
    const newUseOf = (c) => {
      const patterns = [
        // Audit 493 final-use grammar FIRST: final-call/that's-
        // final/settled/decided/decision-made/no-arguments/done-
        // for-good/permanently/forever/from-here/going-ahead/
        // henceforth/or-nothing/only-ever/that's-enough/mic/QED/
        // over-and-out/king/reigns/long-live/win/FTW/go-team.
        /\bfinal call\s*:\s*(?:use\s+|using\s+)?(?:the\s+)?([A-Za-z][\w.-]*)/i,
        /^\s*(?:the\s+)?([A-Za-z][\w.-]*)\s*,?\s*final call\b/i,
        /^\s*final call\s+(?:use\s+|using\s+)?(?:the\s+)?([A-Za-z][\w.-]*)/i,
        /\bthat(?:'s| is) final\s*:\s*(?:use\s+|using\s+)?(?:the\s+)?([A-Za-z][\w.-]*)/i,
        /^\s*(?:the\s+)?([A-Za-z][\w.-]*)\s*,?\s*that(?:'s| is) final\b/i,
        /^\s*settled\s*:\s*(?:use\s+|using\s+)?(?:the\s+)?([A-Za-z][\w.-]*)/i,
        /^\s*(?:the\s+)?([A-Za-z][\w.-]*)\s+is settled\b/i,
        /^\s*(?:the\s+)?([A-Za-z][\w.-]*)\s*,?\s*settled\b/i,
        /^\s*decided\s*:\s*(?:use\s+|using\s+)?(?:the\s+)?([A-Za-z][\w.-]*)/i,
        /^\s*(?:the\s+)?([A-Za-z][\w.-]*)\s+is decided\b/i,
        /^\s*(?:the\s+)?([A-Za-z][\w.-]*)\s*,?\s*decision made\b/i,
        /\bno arguments\s*[:,]?\s*(?:use\s+|using\s+)?(?:the\s+)?([A-Za-z][\w.-]*)/i,
        /^\s*(?:the\s+)?([A-Za-z][\w.-]*)\s*,?\s*no arguments\b/i,
        /\bdone for good\s*:\s*(?:use\s+|using\s+)?(?:the\s+)?([A-Za-z][\w.-]*)/i,
        /^\s*(?:the\s+)?([A-Za-z][\w.-]*)\s*,?\s*done for good\b/i,
        /\bpermanently\s+(?:use\s+|using\s+)?(?:the\s+)?([A-Za-z][\w.-]*)/i,
        /^\s*(?:the\s+)?([A-Za-z][\w.-]*)\s+permanently\b/i,
        /^\s*forever\s*:\s*(?:use\s+|using\s+)?(?:the\s+)?([A-Za-z][\w.-]*)/i,
        /\bfrom here\s*:\s*(?:use\s+|using\s+)?(?:the\s+)?([A-Za-z][\w.-]*)/i,
        /^\s*(?:the\s+)?([A-Za-z][\w.-]*)\s+from here\b/i,
        /\bgoing ahead\s+(?:with\s+|use\s+|using\s+)?(?:the\s+)?([A-Za-z][\w.-]*)/i,
        /^\s*(?:the\s+)?([A-Za-z][\w.-]*)\s+going ahead\b/i,
        /^\s*(?:the\s+)?([A-Za-z][\w.-]*)\s+henceforth\b/i,
        /^\s*(?:the\s+)?([A-Za-z][\w.-]*)\s+or nothing\b/i,
        /\bonly\s+(?:the\s+)?([A-Za-z][\w.-]*)\s+ever\b/i,
        /^\s*(?:the\s+)?([A-Za-z][\w.-]*)\s+only ever\b/i,
        /\bonly ever\s+(?:use\s+|using\s+)?(?:the\s+)?([A-Za-z][\w.-]*)/i,
        /\bthat(?:'s| is) enough\s*:\s*(?:use\s+|using\s+)?(?:the\s+)?([A-Za-z][\w.-]*)/i,
        /^\s*(?:the\s+)?([A-Za-z][\w.-]*)\s*,?\s*that(?:'s| is) enough\b/i,
        /^\s*enough\s*[:,]?\s*(?:use\s+|using\s+)?(?:the\s+)?([A-Za-z][\w.-]*)/i,
        /\bdrop the mic\s*:\s*(?:use\s+|using\s+)?(?:the\s+)?([A-Za-z][\w.-]*)/i,
        /^\s*(?:the\s+)?([A-Za-z][\w.-]*)\s*,?\s*drop the mic\b/i,
        /\bmic drop\s*:\s*(?:use\s+|using\s+)?(?:the\s+)?([A-Za-z][\w.-]*)/i,
        /^\s*(?:the\s+)?([A-Za-z][\w.-]*)\s+mic drop\b/i,
        /^\s*qed\s*[:,]?\s*(?:use\s+|using\s+)?(?:the\s+)?([A-Za-z][\w.-]*)/i,
        /^\s*(?:the\s+)?([A-Za-z][\w.-]*)\s*,?\s*qed\b/i,
        /\bover and out\s*:\s*(?:use\s+|using\s+)?(?:the\s+)?([A-Za-z][\w.-]*)/i,
        /^\s*(?:the\s+)?([A-Za-z][\w.-]*)\s*,?\s*over and out\b/i,
        /^\s*king\s*:\s*(?:use\s+|using\s+)?(?:the\s+)?([A-Za-z][\w.-]*)/i,
        /^\s*(?:the\s+)?([A-Za-z][\w.-]*)\s+is king\b/i,
        /^\s*king\s+(?:the\s+)?([A-Za-z][\w.-]*)/i,
        /^\s*(?:the\s+)?([A-Za-z][\w.-]*)\s+reigns\b/i,
        /\blong live\s+(?:the\s+)?([A-Za-z][\w.-]*)/i,
        /^\s*(?:the\s+)?([A-Za-z][\w.-]*)\s+takes the win\b/i,
        /^\s*(?:the\s+)?([A-Za-z][\w.-]*)\s+for the win\b/i,
        /^\s*(?:the\s+)?([A-Za-z][\w.-]*)\s+ftw\b/i,
        /^\s*ftw\s*[:,]?\s*(?:use\s+|using\s+)?(?:the\s+)?([A-Za-z][\w.-]*)/i,
        /\bgo team\s*[:,]?\s*(?:use\s+|using\s+)?(?:the\s+)?([A-Za-z][\w.-]*)/i,
        /^\s*team\s+(?:the\s+)?([A-Za-z][\w.-]*)/i,
        // Audit 492 final-use grammar FIRST: end-of-story/
        // period/locked/last-word/no-discussion/non-negotiable/
        // take-it-or-leave-it/or-bust/just-nothing/champion/
        // winner/always/moving-hereafter.
        /\bend of story\s*:\s*(?:use\s+|using\s+)?(?:the\s+)?([A-Za-z][\w.-]*)/i,
        /^\s*(?:the\s+)?([A-Za-z][\w.-]*)\s*,?\s*end of story\b/i,
        /^\s*period\s*:\s*(?:use\s+|using\s+)?(?:the\s+)?([A-Za-z][\w.-]*)/i,
        /^\s*(?:the\s+)?([A-Za-z][\w.-]*)\s*,?\s*period\b/i,
        /^\s*locked\s*:\s*(?:use\s+|using\s+)?(?:the\s+)?([A-Za-z][\w.-]*)/i,
        /^\s*(?:the\s+)?([A-Za-z][\w.-]*)\s+is locked\b/i,
        /\blast word\s*:\s*(?:use\s+|using\s+)?(?:the\s+)?([A-Za-z][\w.-]*)/i,
        /^\s*(?:the\s+)?([A-Za-z][\w.-]*)\s*,?\s*last word\b/i,
        /\bno discussion\s*:\s*(?:use\s+|using\s+)?(?:the\s+)?([A-Za-z][\w.-]*)/i,
        /^\s*(?:the\s+)?([A-Za-z][\w.-]*)\s*,?\s*no discussion\b/i,
        /\bnon[- ]negotiable\s*:\s*(?:use\s+|using\s+)?(?:the\s+)?([A-Za-z][\w.-]*)/i,
        /^\s*(?:the\s+)?([A-Za-z][\w.-]*)\s+is non[- ]negotiable\b/i,
        /\btake it or leave it\s*:\s*(?:use\s+|using\s+)?(?:the\s+)?([A-Za-z][\w.-]*)/i,
        /^\s*(?:the\s+)?([A-Za-z][\w.-]*)\s*,?\s*take it or leave it\b/i,
        /^\s*(?:the\s+)?([A-Za-z][\w.-]*)\s+or bust\b/i,
        /\bjust\s+(?:use\s+|using\s+)?(?:the\s+)?([A-Za-z][\w.-]*)\s*,?\s*nothing else\b/i,
        /^\s*champion\s*:\s*(?:use\s+|using\s+)?(?:the\s+)?([A-Za-z][\w.-]*)/i,
        /^\s*(?:the\s+)?([A-Za-z][\w.-]*)\s+is the champion\b/i,
        /^\s*winner\s*:\s*(?:use\s+|using\s+)?(?:the\s+)?([A-Za-z][\w.-]*)/i,
        /^\s*(?:the\s+)?([A-Za-z][\w.-]*)\s+is the winner\b/i,
        /^\s*(?:the\s+)?([A-Za-z][\w.-]*)\s+always\b/i,
        /\bmoving\s+(?:to\s+)?(?:the\s+)?([A-Za-z][\w.-]*)\s+hereafter\b/i,
        /^\s*(?:the\s+)?([A-Za-z][\w.-]*)\s+hereafter\b/i,
        // Audit 491 final-use grammar FIRST: final-answer/end-of-
        // discussion/no-debate/settles/pick/case-closed/done-deal/
        // sealed/full-stop/bet/all-in/no-turning-back/henceforth.
        /^\s*final answer\s*(?:is\s+|:\s*)(?:use\s+|using\s+)?(?:the\s+)?([A-Za-z][\w.-]*)/i,
        /\bend of discussion\s*:\s*(?:use\s+|using\s+)?(?:the\s+)?([A-Za-z][\w.-]*)/i,
        /^\s*(?:the\s+)?([A-Za-z][\w.-]*)\s*,?\s*end of discussion\b/i,
        /\bno debate\s*:\s*(?:use\s+|using\s+)?(?:the\s+)?([A-Za-z][\w.-]*)/i,
        /^\s*(?:the\s+)?([A-Za-z][\w.-]*)\s*,?\s*no debate\b/i,
        /\bthat settles it\s*:\s*(?:use\s+|using\s+)?(?:the\s+)?([A-Za-z][\w.-]*)/i,
        /^\s*(?:the\s+)?([A-Za-z][\w.-]*)\s+settles it\b/i,
        /\bmy pick is\s+(?:the\s+)?([A-Za-z][\w.-]*)/i,
        /\bpick is\s+(?:the\s+)?([A-Za-z][\w.-]*)/i,
        /\bcase closed\s*:\s*(?:use\s+|using\s+)?(?:the\s+)?([A-Za-z][\w.-]*)/i,
        /^\s*(?:the\s+)?([A-Za-z][\w.-]*)\s*,?\s*case closed\b/i,
        /\bdone deal\s*:\s*(?:use\s+|using\s+)?(?:the\s+)?([A-Za-z][\w.-]*)/i,
        /\bsealed\s*:\s*(?:use\s+|using\s+)?(?:the\s+)?([A-Za-z][\w.-]*)/i,
        /^\s*(?:the\s+)?([A-Za-z][\w.-]*)\s+is sealed\b/i,
        /\bfull stop\s*:\s*(?:use\s+|using\s+)?(?:the\s+)?([A-Za-z][\w.-]*)/i,
        /^\s*(?:the\s+)?([A-Za-z][\w.-]*)\s*,?\s*full stop\b/i,
        /\b(?:bet|betting) on\s+(?:the\s+)?([A-Za-z][\w.-]*)/i,
        /\ball in on\s+(?:the\s+)?([A-Za-z][\w.-]*)/i,
        /\bno turning back\s*:\s*(?:use\s+|using\s+)?(?:the\s+)?([A-Za-z][\w.-]*)/i,
        /^\s*(?:the\s+)?([A-Za-z][\w.-]*)\s*,?\s*no turning back\b/i,
        /\bhenceforth\s*,?\s*(?:use\s+|using\s+)?(?:the\s+)?([A-Za-z][\w.-]*)/i,
        // Audit 490 final-use grammar FIRST: X-it-is/lock/
        // decide/from-here/is-the-one/is-it/that-done.
        /^\s*(?:the\s+)?([A-Za-z][\w.-]*)\s+it is\b/i,
        /\block\s+in\s+(?:the\s+)?([A-Za-z][\w.-]*)/i,
        /\block\s+(?:the\s+)?([A-Za-z][\w.-]*)\s+in\b/i,
        /^\s*decide\s*:\s*(?:use\s+|using\s+)?(?:the\s+)?([A-Za-z][\w.-]*)/i,
        /\bdecision made\s*:\s*(?:use\s+|using\s+)?(?:the\s+)?([A-Za-z][\w.-]*)/i,
        /\bdecided\s+(?:the\s+)?([A-Za-z][\w.-]*)/i,
        /\bfrom here(?: on)?\s*,?\s*(?:use\s+|using\s+)?(?:the\s+)?([A-Za-z][\w.-]*)/i,
        /^\s*(?:the\s+)?([A-Za-z][\w.-]*)\s+is the one\b/i,
        /^\s*(?:the\s+)?([A-Za-z][\w.-]*)\s+is it\b/i,
        /^\s*(?:that is done|done that)\s*:\s*(?:use\s+|using\s+)?(?:the\s+)?([A-Za-z][\w.-]*)/i,
        // Audit 489 final-use grammar FIRST: champion/endorse/
        // insist/demand/require/mandate, verdict:/answer:/
        // choice:/winner:, X-takes-it, forever/always/period/
        // all-the-way/hereafter/moving-ahead.
        /\b(?:champion|championing|endorse|endorsing|endorsed|insist|insisting|demand|demanding|require|requiring|mandate|mandating)\s+(?:on\s+)?(?:the\s+)?([A-Za-z][\w.-]*)/i,
        /^\s*(?:verdict|answer|choice|winner)\s*:\s*(?:use\s+|using\s+)?(?:the\s+)?([A-Za-z][\w.-]*)/i,
        /^\s*(?:the\s+)?([A-Za-z][\w.-]*)\s+takes it\b/i,
        /^\s*(?:the\s+)?([A-Za-z][\w.-]*)\s+(?:forever|period|all the way)\b/i,
        /\balways\s+(?:use\s+|using\s+)?(?:the\s+)?([A-Za-z][\w.-]*)/i,
        /\bhereafter\s*,?\s*(?:use\s+|using\s+)?(?:the\s+)?([A-Za-z][\w.-]*)/i,
        /\bmoving ahead\s*,?\s*(?:with\s+|use\s+|using\s+)?(?:the\s+)?([A-Za-z][\w.-]*)/i,
        // Audit 488 final-use grammar FIRST: embrace/land/
        // landed, X-replaces-Y (final is X), done:/finished:,
        // X-is-the-database, from-now-on forms.
        /\b(?:embrace|embracing|embraced)\s+(?:the\s+)?([A-Za-z][\w.-]*)/i,
        /\b(?:land|landed|landing)\s+on\s+(?:the\s+)?([A-Za-z][\w.-]*)/i,
        /^\s*(?:the\s+)?([A-Za-z][\w.-]*)\s+replaces\s+(?:the\s+)?[A-Za-z][\w.-]*/i,
        /^\s*(?:done|finished|final call|settled)\s*:\s*(?:use\s+|using\s+)?(?:the\s+)?([A-Za-z][\w.-]*)/i,
        /^\s*(?:the\s+)?([A-Za-z][\w.-]*)\s+is\s+(?:the\s+)?(?:database|storage|db)\b/i,
        /^\s*(?:the\s+)?([A-Za-z][\w.-]*)\s+from now on\b/i,
        /\bfrom now on\s*,?\s*(?:use\s+)?(?:the\s+)?([A-Za-z][\w.-]*)/i,
        // Audit 487 final-use grammar FIRST: standardize/
        // consolidate/default/stick/stay/commit/opt/select,
        // it-is/X-wins/X-alone/nothing-else/going-forward.
        /\b(?:standardize|standardise|standardizing|standardising)\s+(?:on\s+)?(?:the\s+)?([A-Za-z][\w.-]*)/i,
        /\b(?:consolidate|consolidating|consolidated)\s+(?:on|to|onto)\s+(?:the\s+)?([A-Za-z][\w.-]*)/i,
        /\bdefault\s+to\s+(?:the\s+)?([A-Za-z][\w.-]*)/i,
        /\bstick\s+(?:with|to)\s+(?:the\s+)?([A-Za-z][\w.-]*)/i,
        /\bstay\s+(?:with|on)\s+(?:the\s+)?([A-Za-z][\w.-]*)/i,
        /\bcommit\s+to\s+(?:the\s+)?([A-Za-z][\w.-]*)/i,
        /\bopt\s+for\s+(?:the\s+)?([A-Za-z][\w.-]*)/i,
        /\b(?:select|selected|selecting)\s+(?:the\s+)?([A-Za-z][\w.-]*)/i,
        /^\s*[Ii]t\s+is\s+(?:the\s+)?([A-Z][\w.-]*)/,
        /^\s*(?:the\s+)?([A-Za-z][\w.-]*)\s+wins\b/i,
        /\buse\s+(?:the\s+)?([A-Za-z][\w.-]*)\s+and\s+nothing\s+else\b/i,
        /^\s*(?:the\s+)?([A-Za-z][\w.-]*)\s+and\s+nothing\s+else\b/i,
        /\bnothing\s+else\s*,?\s*(?:but\s+)?(?:the\s+)?([A-Za-z][\w.-]*)/i,
        /^\s*(?:the\s+)?([A-Za-z][\w.-]*)\s+alone\b/i,
        /\buse\s+(?:the\s+)?([A-Za-z][\w.-]*)\s+alone\b/i,
        /\bgoing\s+forward\s*,?\s*(?:use\s+)?(?:the\s+)?([A-Za-z][\w.-]*)/i,
        /^\s*(?:the\s+)?([A-Za-z][\w.-]*)\s+going\s+forward\b/i,
        // Audit 486 final-use grammar FIRST: only-use/exclusively-
        // use captured 'use' under the 485 bare-only pattern and
        // dropped the nearest clause; pick/choose/solely/just/
        // we-use/our-database-solely name the final thing too.
        // 'nothing'/'none' are STOP, so use-only-nothing is no
        // final use and drops nothing.
        /\bonly\s+use\s+(?:the\s+)?([A-Za-z][\w.-]*)/i,
        /\bexclusively\s+use\s+(?:the\s+)?([A-Za-z][\w.-]*)/i,
        /\buse\s+exclusively\s+(?:the\s+)?([A-Za-z][\w.-]*)/i,
        /\bsolely\s+use\s+(?:the\s+)?([A-Za-z][\w.-]*)/i,
        /\buse\s+solely\s+(?:the\s+)?([A-Za-z][\w.-]*)/i,
        /\bjust\s+use\s+(?:the\s+)?([A-Za-z][\w.-]*)/i,
        /\bwe\s+(?:solely\s+|just\s+|only\s+|exclusively\s+)?use\s+(?:the\s+)?([A-Za-z][\w.-]*)/i,
        /\bour\s+(?:database|storage|db)\s+(?:is\s+)?solely\s+(?:is\s+)?(?:the\s+)?([A-Za-z][\w.-]*)/i,
        /\bour\s+(?:database|storage|db)\s+is\s+(?:the\s+)?([A-Za-z][\w.-]*)/i,
        /\b(?:pick|choose|picked|choosing|picking)\s+(?:the\s+)?([A-Za-z][\w.-]*)/i,
        /\bsolely\s+(?:the\s+)?([A-Za-z][\w.-]*)/i,
        /\buse\s+(?:the\s+)?([A-Za-z][\w.-]*)\s+solely\b/i,
        /^\s*(?:the\s+)?([A-Za-z][\w.-]*)\s+solely\b/i,
        // Audit 485 final-use grammar (targeted supersede below:
        // one same-category/purpose clause, never every use).
        /\buse\s+only\s+(?:the\s+)?([A-Za-z][\w.-]*)/i,
        /\bonly\s+(?:the\s+)?([A-Za-z][\w.-]*)/i,
        /\bexclusively\s+(?:the\s+)?([A-Za-z][\w.-]*)/i,
        /\buse\s+(?:the\s+)?([A-Za-z][\w.-]*)\s+exclusively\b/i,
        /^\s*(?:the\s+)?([A-Za-z][\w.-]*)\s+(?:only|exclusively)\b/i,
        /\b(?:final|locked|chosen)(?:\s+(?:choice|database|storage))?\s*:\s*(?:use\s+|using\s+)?(?:the\s+)?([A-Za-z][\w.-]*)/i,
        /\bfinal\s+(?:choice|database|storage)\s+(?:is\s+)?(?:the\s+)?([A-Za-z][\w.-]*)/i,
        /\blocked\s+(?:in\s+)?(?:on\s+)?(?:the\s+)?([A-Za-z][\w.-]*)/i,
        /\bchosen\s+(?:database\s+|storage\s+)?(?:is\s+)?(?:the\s+)?([A-Za-z][\w.-]*)/i,
        /\b(?:we|i)\s+will\s+use\s+(?:the\s+)?([A-Za-z][\w.-]*)/i,
        /\bwill\s+use\s+(?:the\s+)?([A-Za-z][\w.-]*)/i,
        /\b(?:our\s+)?(?:database|storage|db)\s*:\s*(?:the\s+)?([A-Za-z][\w.-]*)/i,
        /\bour\s+(?:database|storage|db)\s+is\s+(?:the\s+)?([A-Za-z][\w.-]*)/i,
        /\b(?:the\s+)?(?:database|storage|db)\s+is\s+(?:the\s+)?([A-Za-z][\w.-]*)/i,
        /\b(?:final|update|revised|revision|correction|new plan|change|switch|new|now)\s*:\s*(?:use\s+|using\s+)?(?:the\s+)?([A-Za-z][\w.-]*)/i,
        /^\s*[A-Za-z][\w.-]*(?:\s+[A-Za-z][\w.-]*){0,2}\s*:\s*(?:use\s+|using\s+)?(?:the\s+)?([A-Z][\w.-]*)(?:\s+(?:for|as)\s+[A-Za-z][\w.-]*)?\s*$/,
        // Audit 496: 'Switch storage to SQLite' kept Postgres
        // (switch read as ban-verb switch-off, storage captured;
        // change/move/migrate storage-to already targeted). The
        // purpose word between verb and to is the target purpose,
        // the thing after to is the final use, for every verb.
        // Audit 497: purpose may be multi-word and/or carry
        // 'over' ('switch storage over to X', 'switch our
        // storage system to X'); the thing after to is final.
        // Audit 498: long purpose (1-12 words, audit 499; 9-word purpose missed at 8) and over/back in
        // any order around the purpose count the same.
        /\b(?:switching|changing|moving|migrating|converting|transitioning|switched|changed|moved|migrated|converted|transitioned|switch|change|move|migrate|convert|transition)\s+(?:(?:over|back)\s+)*(?:the\s+|our\s+|my\s+)?(?:(?!to\b|over\b|back\b|from\b)[A-Za-z][\w.-]*\s+){1,12}(?:(?:over|back)\s+)*to\s+(?:the\s+)?([A-Za-z][\w.-]*)/i,
        /\b(?:switching|changing|moving|migrating|converting|transitioning|switched|changed|moved|migrated|converted|transitioned|switch|change|move|migrate|convert|transition)\s+(?:(?:over|back)\s+)*(?:to|with)\s+(?:the\s+)?([A-Za-z][\w.-]*)/i,
        /\badopt(?:ing|ed)?\s+(?:the\s+)?([A-Za-z][\w.-]*)/i,
        /\breplace\b[^.!?;]{0,60}?\bwith\s+(?:the\s+)?([A-Za-z][\w.-]*)/i,
        /\bgoing forward\b[^.!?;]{0,30}?\b(?:use|using)\s+(?:the\s+)?([A-Za-z][\w.-]*)/i,
        /\buse\s+(?:the\s+)?([A-Za-z][\w.-]*)(?:\s+for\s+[A-Za-z][\w.-]*)?\s+(?:now|going forward|from now on)\b/i,
        /\buse\s+(?:the\s+)?([A-Za-z][\w.-]*)(?:\s*(?:,|and|or)\s*[A-Za-z][\w.-]*)+\s+(?:now|going forward|from now on)\b/i,
        /\b(?:the\s+)?([A-Za-z][\w.-]*)(?:\s*(?:,|and|or)\s*[A-Za-z][\w.-]*)+\s+from now on\b/i,
        /\b(?:the\s+)?([A-Za-z][\w.-]*)\s+from now on\b/i,
        /\bfrom now(?: on)?\b[^.!?;]{0,30}?\b(?:use|using)\s+(?:the\s+)?([A-Za-z][\w.-]*)/i,
        /\bactually\b[^.!?;]{0,30}?\b(?:use|using)\s+(?:the\s+)?([A-Za-z][\w.-]*)/i,
        /\bgo with\s+(?:the\s+)?([A-Za-z][\w.-]*)/i,
        // Audit 484 final-use grammar.
        /\b[A-Za-z][\w.-]*\s+(?:was|has been|have been|is being)\s+replaced\s+(?:by|with)\s+(?:the\s+)?([A-Za-z][\w.-]*)/i,
        /\b(?:final\s+)?decision\s*:\s*(?:use\s+|using\s+)?(?:the\s+)?([A-Za-z][\w.-]*)/i,
        /\bdecision is\s+(?:to use\s+|using\s+)?(?:the\s+)?([A-Za-z][\w.-]*)/i,
        /\bdecided\s+(?:on|to use)\s+(?:the\s+)?([A-Za-z][\w.-]*)/i,
        /\bhenceforth\b[^.!?;]{0,24}?\b(?:use|using)\s+(?:the\s+)?([A-Za-z][\w.-]*)/i,
        /\bhenceforth,?\s+(?:the\s+)?([A-Za-z][\w.-]*)/i,
        /\bgoing with\s+(?:the\s+)?([A-Za-z][\w.-]*)/i,
        /\bsettl(?:e|ed|ing) on\s+(?:the\s+)?([A-Za-z][\w.-]*)/i,
        /\b(?:database|storage|db)\s+is now\s+(?:the\s+)?([A-Za-z][\w.-]*)/i,
        /\b(?:database|storage|db)\s+now\s*:\s*(?:the\s+)?([A-Za-z][\w.-]*)/i,
        /\b(?:database|storage|db)\s+is\s+(?:the\s+)?([A-Za-z][\w.-]*)\s+now\b/i,
        /^\s*(?:the\s+)?([A-Za-z][\w.-]*)\s+is the (?:database|storage) now\b/i,
        /\b(?:go back|revert)\s+to\s+(?:the\s+)?([A-Za-z][\w.-]*)/i,
        /\buse\s+(?:the\s+)?([A-Za-z][\w.-]*)\s+now\b/i,
        /\bnow\s+use\s+(?:the\s+)?([A-Za-z][\w.-]*)/i,
        /\b[A-Za-z][\w.-]*\s*(?:->|→|=>)\s*(?:the\s+)?([A-Za-z][\w.-]*)/i,
        /^\s*(?:actually[,]?\s+)?([A-Za-z][\w.-]*)\s*,?\s+not\s+(?!(?:ever|again|allowed|banned|forbidden|permitted)\b)[A-Za-z][\w.-]*/i, // audit493 X-not-ever/allowed is a ban, not final use
        // Audit 481: 'Never use Postgres, use SQLite' — the final
        // use is the second one; generic use captured Postgres.
        /\b(?:never|do not|don't|dont|must not|no longer|stop)\s+(?:use|using)\s+[A-Za-z][\w.-]*\b[^.!?;]{0,60}?\b(?:use|using)\s+(?:the\s+)?([A-Za-z][\w.-]*)/i,
        /\buse\s+(?:the\s+)?([A-Za-z][\w.-]*)/i,
      ];
      for (const re of patterns) {
        const m = re.exec(c);
        if (m && m[1].length >= 3 && !STOP.has(m[1].toLowerCase())) return m[1];
      }
      return null;
    };
    let finalUse = newUseOf(x.c);
    // Audit 494 generic supersede: direction from earlier
    // named things. Ban list drops named earlier clauses;
    // final new thing targets one category/purpose/nearest
    // candidate below; affirm/neutral earlier thing overrides
    // a finalUse capture of itself (no rival collateral drop).
    const earlierThings494 = new Set();
    for (const y of picked) {
      if (y.i >= x.i) continue;
      const earlierUse = /\b(?:must use|use|using)\s+(?:the\s+)?([A-Za-z][\w.-]*)/i.exec(y.c);
      if (earlierUse) earlierThings494.add(earlierUse[1].toLowerCase());
    }
    const generic494 = analyze494(x.c, earlierThings494);
    if (generic494) {
      for (const banned of generic494.ban || []) {
        if (!replaced.includes(banned)) replaced.push(banned);
      }
      if (generic494.final) {
        finalUse = generic494.final;
        if (!(generic494.ban || []).length) {
          for (let i = replaced.length - 1; i >= 0; i -= 1) {
            if (!earlierThings494.has(replaced[i])
              || replaced[i] === normWord494(generic494.final)) replaced.splice(i, 1);
          }
        }
      }
      else if (finalUse && (generic494.ban || []).includes(normWord494(finalUse))
        && !generic494.final && /^[^:]{1,40}:/.test(x.c)) {
        finalUse = null; // ban-only colon label captures its target, not a final use
      } else if ((generic494.affirm || generic494.neutral)
        && finalUse
        && normWord494(finalUse) === normWord494(generic494.affirm || generic494.neutral)
        && !(generic494.ban || []).length) {
        finalUse = null;
      }
    }
    // Audit 481 targeted supersede: a correction naming what it
    // replaces supersedes ONLY that thing — 'Replace Postgres
    // with SQLite' / 'Never use Postgres, use SQLite' also dropped
    // an unrelated 'Must use Redis for cache' via the blanket
    // finalUse sweep. An unnamed final use ('Switch to SQLite',
    // 'Use SQLite now', 'Migrate to SQLite') supersedes only
    // earlier use-clauses it targets: same stated purpose/context
    // word (storage/cache/...), else same known category
    // (SQLite replaces Postgres, not Redis), else a sole
    // candidate, else only the nearest candidate — one correction
    // never collaterally drops every earlier use.
    // Ban-only ('Never use Postgres'): the generic use-capture is
    // the banned thing, not a new final use — named stays, and no
    // blanket sweep drops unrelated clauses.
    if (finalUse && /^(?:only|exclusively|solely|just|nothing|else)$/i.test(finalUse)) {
      finalUse = null; // 'Use only nothing' names no thing
    }
    const useCaptures = [...x.c.matchAll(/\b(?:use|using)\s+(?:the\s+)?([A-Za-z][\w.-]*)/gi)]
      .map((m) => m[1].toLowerCase());
    // Audit 493: 'No arguments, SQLite' — the No-list capture
    // names SQLite, but with no use-capture it is the final use,
    // not a ban-only clause; banOnly needs a use-capture.
    const banOnly = finalUse && replaced.includes(finalUse.toLowerCase())
      && useCaptures.length > 0
      && useCaptures.every((w) => w === finalUse.toLowerCase());
    const named = replaced.filter((w) => !STOP.has(w)
      && !['back', 'now', 'from', 'for', 'over', 'use', 'using', 'and', 'or'].includes(w)
      && (banOnly || w !== finalUse?.toLowerCase()));
    if (named.length) {
      for (const y of picked) {
        // Audit 496 affirm: 'Switch storage to Postgres' names
        // the purpose (storage) as replaced, but the final use
        // IS the earlier thing; affirming it drops nothing.
        const yThing = /\b(?:must use|use|using)\s+(?:the\s+)?([A-Za-z][\w.-]*)/i.exec(y.c)?.[1]?.toLowerCase();
        if (!banOnly && finalUse && yThing === finalUse.toLowerCase()) continue;
        if (y.i < x.i && named.some((w) => new RegExp(`\\b${w.replace(/[.*+?^${}()|[\\]\\\\]/g, '\\$&')}\\b`, 'i').test(y.c))) {
          superseded.add(y);
        }
      }
    } else if (finalUse && !banOnly
      && !earlierThings494.has(finalUse.toLowerCase())) {
      // Audit 496 affirm: final use that is already an earlier
      // thing ('Switch to Postgres') drops nothing collateral.
      const candidates = [];
      for (const y of picked) {
        if (y.i >= x.i) continue;
        const earlierUse = /\b(?:must use|use|using)\s+(?:the\s+)?([A-Za-z][\w.-]*)/i.exec(y.c);
        if (earlierUse && earlierUse[1].toLowerCase() !== finalUse.toLowerCase()
          && !STOP.has(earlierUse[1].toLowerCase())) {
          candidates.push({ y, thing: earlierUse[1].toLowerCase() });
        }
      }
      const VERBS = new Set(['use', 'using', 'switch', 'switching', 'switched', 'change',
        'changed', 'move', 'moving', 'moved', 'migrate', 'migrating', 'migrated',
        'convert', 'converting', 'converted', 'transition', 'transitioning',
        'transitioned', 'adopt', 'adopting', 'adopted', 'going', 'forward', 'over', 'actually',
        'correction', 'update', 'final', 'revised', 'now', 'back', 'from',
        'must', 'for', 'the', 'with', 'instead', 'please', 'decision',
        'henceforth', 'settled', 'settle', 'settling', 'database', 'replaced',
        'avoid', 'prohibited', 'retired', 'more', 'only', 'exclusively',
        'locked', 'chosen', 'will', 'our', 'remove', 'kill', 'exclude', 'solely', 'just', 'pick', 'choose', 'picked', 'banish', 'eliminate', 'purge', 'disable', 'block', 'forbid', 'nothing',
        'abandon', 'sunset', 'deprecate', 'deprecated', 'away', 'rid', 'embrace', 'land', 'landed', 'replaces', 'prohibit', 'ax', 'done', 'finished', 'standardize', 'standardise', 'consolidate', 'default', 'stick', 'stay', 'commit', 'opt', 'select', 'selected', 'wins', 'alone', 'else', 'outlaw', 'blacklist', 'veto', 'reject', 'refuse', 'bar', 'expel',
        'phase', 'choice', 'storage', 'champion', 'endorse', 'insist', 'demand', 'require', 'mandate', 'verdict', 'answer', 'winner', 'takes', 'forever', 'always', 'period', 'hereafter', 'moving', 'ahead', 'strike', 'scratch', 'toss', 'trash', 'junk', 'shelve', 'sideline', 'yank', 'pull', 'dump', 'boycott', 'shun', 'steer', 'clear', 'hands', 'limits', 'allowed', 'prefer', 'lock', 'decide', 'decided', 'decision', 'made', 'here', 'one', 'decommission', 'decommissioned', 'say', 'yes', 'discussion', 'debate', 'settles', 'case', 'closed', 'deal', 'sealed', 'stop', 'bet', 'betting', 'turning', 'back', 'banned', 'forbidden', 'goodbye', 'kick', 'boot', 'door', 'history', 'bury', 'cut', 'again', 'show', 'full', 'all', 'story', 'last', 'word', 'discussion', 'negotiable', 'leave', 'bust', 'evict', 'exile', 'rip', 'wave', 'kiss', 'must', 'go', 'never', 'absolutely', 'through', 'out', 'call', 'arguments', 'argument', 'permanently', 'enough', 'mic', 'qed', 'king', 'reigns', 'win', 'ftw', 'team', 'ostracize', 'cross', 'delete', 'erase', 'wipe', 'flush', 'bin', 'murder', 'execute', 'terminate', 'eradicate', 'abolish', 'cancel', 'cancelled', 'dead', 'farewell', 'ever', 'anything', 'everything', 'settled', 'live', 'long', 'takes']);
      const context = [...new Set(x.c.toLowerCase().match(/[a-z][\w.-]*/g) || [])]
        .filter((w) => w.length >= 4 && !VERBS.has(w) && w !== finalUse.toLowerCase());
      // A named thing in the correction ('Use SQLite and Redis
      // from now on') is not a purpose word targeting its own
      // earlier clause.
      const purpose = context.filter((w) => !candidates.some((c) => c.thing === w));
      const byContext = candidates.filter(({ y }) => purpose.some(
        (w) => new RegExp(`\\b${w.replace(/[.*+?^${}()|[\\]\\\\]/g, '\\$&')}\\b`, 'i').test(y.c)));
      const CATEGORIES = [
        ['postgres', 'postgresql', 'sqlite', 'mysql', 'mariadb', 'mongo', 'mongodb',
          'dynamodb', 'firestore', 'supabase', 'prisma', 'drizzle'],
        ['redis', 'memcached', 'valkey'],
        ['react', 'vue', 'angular', 'svelte', 'nextjs', 'nuxt'],
        ['express', 'fastify', 'hono', 'koa', 'nestjs'],
        ['jest', 'vitest', 'mocha', 'ava'],
        ['webpack', 'vite', 'esbuild', 'rollup', 'parcel'],
        ['npm', 'yarn', 'pnpm', 'bun'],
        ['docker', 'podman'],
      ];
      const group = CATEGORIES.find((g) => g.includes(finalUse.toLowerCase()));
      const byCategory = group
        ? candidates.filter(({ thing }) => group.includes(thing)) : [];
      // Audit 483: an unnamed correction supersedes ONE same-
      // category clause (the first), never every database clause
      // in the anchor; multi-target drops need named targets.
      const targeted = byContext.length ? byContext
        : byCategory.length ? [byCategory[0]]
          : candidates.length <= 1 ? candidates
            : [candidates.reduce((a, b) => (b.y.i > a.y.i ? b : a))];
      for (const { y } of targeted) superseded.add(y);
    }
  }
  // Audit 497 purpose-affirm targeted: 'Switch storage to
  // MySQL' / 'Switch storage to Redis' affirmed an earlier
  // thing (MySQL for analytics, Redis for cache) and kept
  // Postgres for storage. A purpose switch supersedes ONLY
  // the clause for that purpose whose thing differs from the
  // final use; affirming the same purpose's thing ('Switch
  // storage to Postgres') drops nothing, other purposes stay.
  for (const x of picked.filter((y) => y.correction)) {
    const m497 = /\b(?:switching|changing|moving|migrating|converting|transitioning|switched|changed|moved|migrated|converted|transitioned|switch|change|move|migrate|convert|transition)\s+(?:(?:over|back)\s+)*(?:the\s+|our\s+|my\s+)?((?:(?!to\b|over\b|back\b|from\b)[A-Za-z][\w.-]*\s+){1,12})(?:(?:over|back)\s+)*to\s+(?:the\s+)?([A-Za-z][\w.-]*)/i.exec(x.c);
    if (!m497) continue;
    const purpose497 = m497[1].toLowerCase().split(/\s+/).filter(Boolean)
      .filter((w) => !['the', 'our', 'my', 'system', 'over', 'back'].includes(w));
    const final497 = m497[2].toLowerCase();
    // Audit 498: a long purpose names several words; supersede
    // ONLY the earlier clause matching the most purpose words
    // (targeted affirm), never the first clause sharing any
    // adjective, and never the affirmed thing's own clause.
    let best498 = null; let bestScore498 = 0;
    for (const y of picked) {
      if (y.i >= x.i) continue;
      const yThing = /\b(?:must use|use|using)\s+(?:the\s+)?([A-Za-z][\w.-]*)/i.exec(y.c)?.[1]?.toLowerCase();
      if (!yThing || yThing === final497) continue;
      const score498 = purpose497.filter((w) => new RegExp(
        `\\b${w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i').test(y.c)).length;
      if (score498 > bestScore498) { bestScore498 = score498; best498 = y; }
    }
    if (best498) superseded.add(best498); // targeted: one purpose clause only
  }
  for (let i = picked.length - 1; i >= 0; i -= 1) {
    if (superseded.has(picked[i])) picked.splice(i, 1);
  }
  // Audit 475: the cap-12 slice by rank alone let a flood of
  // budget clauses drop a trailing never + deadline entirely.
  // Reserve slots per hard tier first (budget/never/deadline up
  // to 3 each, in prompt order), then fill the rest by rank.
  const ranked = picked.sort((a, b) => a.rank - b.rank || a.i - b.i);
  const chosen = [];
  for (const tier of [0, 1, 2]) {
    for (const x of ranked.filter((y) => y.rank === tier).slice(0, 3)) {
      if (!chosen.includes(x)) chosen.push(x);
    }
  }
  // Audit 476: reserve the LAST constraint and any correction /
  // must clause. A trailing correction ("actually, must use
  // SQLite") is the owner's final word and outranks earlier
  // filler; tier reserves alone dropped it under a budget flood.
  const byPosition = [...picked].sort((a, b) => a.i - b.i);
  const reserved = new Set();
  const reserve = (x) => { if (x && !chosen.includes(x)) { chosen.push(x); reserved.add(x); } };
  reserve(byPosition[byPosition.length - 1]);
  for (const x of byPosition.filter((y) => y.correction).slice(-2)) reserve(x);
  reserve([...byPosition].reverse().find((y) => y.rank === 3));
  for (const x of ranked) {
    if (chosen.length >= 12) break;
    if (!chosen.includes(x)) chosen.push(x);
  }
  // Reserves survive the cap: trim non-reserve fill first.
  const capped = chosen.length <= 12 ? chosen
    : [...chosen.filter((x) => !reserved.has(x)).slice(0, 12 - reserved.size),
      ...chosen.filter((x) => reserved.has(x))];
  return capped.slice(0, 12)
    .sort((a, b) => a.rank - b.rank || a.i - b.i).map((x) => x.c);
}

/** Join items inside a char budget, honest about the overflow. */
export function capAnchorList(items, budget, sep = ', ') {
  const list = (items || []).map((x) => String(x)).filter(Boolean);
  if (!list.length) return { text: '', omitted: 0 };
  let text = '';
  for (let i = 0; i < list.length; i += 1) {
    const next = text ? `${text}${sep}${list[i]}` : list[i];
    const rest = list.length - i - 1;
    const suffix = rest ? ` +${rest} more` : '';
    if (next.length + suffix.length <= budget) { text = next; continue; }
    if (!text) { // one oversize item: keep its head, count the rest
      const keep = Math.max(8, budget - suffix.length - 1);
      return { text: `${list[i].slice(0, keep)}…${suffix}`, omitted: rest };
    }
    return { text: `${text} +${list.length - i} more`, omitted: list.length - i };
  }
  return { text, omitted: 0 };
}

/** The pinned task: verbatim ask, deliverables, values, commands, check. */
export function taskAnchor(prompt, { outputFile = null, checkCommand = null } = {}) {
  const text = String(prompt ?? '').replace(/<!-- termux-code:task-anchor:(?:start|end) -->/g, '').split(/\n\n\[(?:Execution mode:|Skills|Skill:)/)[0].trim();
  const renameTarget = /\brename\s+\S+\s+to\s+([^\s]+\.[a-z0-9]+)/i.exec(text)?.[1]?.replace(/\\/g, '/').normalize('NFC');
  const updateDeliverables = updateNamedFiles(text);
  const deliverables = [...new Set([
    ...creationNamedFiles(text),
    ...updateDeliverables,
    ...(renameTarget ? [renameTarget] : []),
    ...(outputFile ? [String(outputFile).replace(/\\/g, '/').normalize('NFC')] : []),
  ])];
  return {
    prompt: text.slice(0, 8000),
    goal: oneLine(text, 140),
    deliverables,
    updateDeliverables,
    literals: specLiterals(text),
    commands: specCommands(text),
    // Audit 467: must/never/only/exact constraints extracted from
    // the FULL prompt, not the clipped verbatim copy: a trailing
    // NEVER past the clip used to vanish from the anchor head.
    constraints: extractConstraints(text),
    checkCommand: checkCommand || null,
  };
}

/**
 * Rewrite the anchor block in the system message for this step.
 * `doneFiles` are deliverables observed written; `openPlan` names the
 * current plan step. The verbatim ask rides along so a model deep in
 * tool output still sees the actual task, not its drifted version.
 */
export function withTaskAnchor(system, anchor, { doneFiles = [], openPlan = null, verified = false } = {}) {
  const base = String(system ?? '').replace(ANCHOR_RE, '');
  if (!anchor?.prompt) return base;
  const done = new Set(doneFiles);
  // Contract first, verbatim last: small routes preserve only the
  // head of the system block (~800 chars), so Done/Not-done/
  // Evidence/Current-step must survive truncation; the verbatim
  // ask is the part that can afford to be clipped.
  const open = anchor.deliverables.filter((f) => !done.has(f));
  const goalWords = new Set(String(anchor.prompt || '').toLowerCase().match(/[a-z][a-z0-9_-]{3,}/g) || []);
  const planOk = openPlan && (anchor.deliverables.length
    ? anchor.deliverables.some((f) => String(openPlan).includes(f) || String(openPlan).includes(f.split('/').pop()))
    : [...goalWords].filter((w) => String(openPlan).toLowerCase().includes(w)).length >= Math.min(2, Math.max(1, goalWords.size)));
  // Contract-first 800 budget (audit 467): small routes preserve
  // only the anchor head (~800 chars, lib/agent.mjs), so constraints,
  // deliverables and exact values are capped with +N more INSIDE
  // that head instead of clipping mid-list; full lists follow below
  // for routes that keep the whole block, verbatim ask last.
  // Head guarantee (audit 469): first budget, first never/ban and
  // first deadline lead the capped head list, so a flood of budget
  // clauses cannot push the never/deadline out of the 800 head.
  const ranked = anchor.constraints || [];
  const tierFirsts = [0, 1, 2]
    .map((r) => ranked.find((c) => constraintRank(c) === r)).filter(Boolean);
  const headOrder = [...tierFirsts, ...ranked.filter((c) => !tierFirsts.includes(c))];
  const constraints = capAnchorList(headOrder, 180, '; ');
  const deliverableItems = anchor.deliverables
    .map((f) => `${f} (${done.has(f) ? 'written' : 'still open'})`);
  const deliverablesCap = capAnchorList(deliverableItems, 150);
  const literalsCap = capAnchorList(anchor.literals || [], 60);
  const openCap = capAnchorList(open, 60);
  const lines = [
    '[Task anchor — this is the task, every step]',
  ];
  if (planOk) lines.push(`Current step (work ONLY this step): ${oneLine(openPlan, 80)}.`);
  else if (open.length) lines.push(`Current step (work ONLY this step): finish ${oneLine(open[0], 80)}.`);
  if (constraints.text) lines.push(`Constraints: ${constraints.text}.`);
  if (deliverablesCap.text) lines.push(`Deliverables: ${deliverablesCap.text}.`);
  if (literalsCap.text) lines.push(`Exact values: ${literalsCap.text}.`);
  if (open.length) lines.push(`Not done yet: ${openCap.text}. Do not claim these done.`);
  lines.push(`Done means: ${anchor.deliverables.length ? `every deliverable written and read back${anchor.checkCommand ? ` and ${oneLine(anchor.checkCommand, 60)} passing` : ' and its check passing'}` : 'the ask answered from tool evidence'}${verified ? ' — check evidence: PASSED' : ' — check evidence: not yet'}.`);
  lines.push('Evidence rule: never state a number, path, URL, price, name, or test result not in tool output or the original ask; get it with a tool or say unverified.');
  if (constraints.omitted) lines.push(`All constraints: ${(anchor.constraints || []).join('; ')}.`);
  if (deliverablesCap.omitted) lines.push(`All deliverables: ${deliverableItems.join(', ')}.`);
  const written = anchor.deliverables.filter((f) => done.has(f));
  if (written.length) lines.push(`Already written, do not redo unless its check fails: ${capAnchorList(written, 160).text}.`);
  if (literalsCap.omitted) lines.push(`All exact values: ${(anchor.literals || []).join(', ')}.`);
  if (anchor.commands?.length) lines.push(`Exact commands: ${capAnchorList(anchor.commands, 160).text}.`);
  if (anchor.checkCommand) lines.push(`Check that proves it: ${anchor.checkCommand}.`);
  lines.push('Before every write, re-read the Deliverables above and confirm the exact target path. Before claiming done, verify each item against the original ask; an unproven item means keep working.');
  lines.push('If the same tool call fails twice, do not repeat it: read the exact error and change approach.');
  lines.push('Work that does not serve a deliverable above is side work: do not start it. If you are in a side quest, stop and return to the next open deliverable.');
  lines.push(`Original ask, verbatim: ${anchor.prompt}`);
  return base + START + lines.join('\n') + END;
}

const WRITE_TOOLS = new Set(['write_file', 'append_file', 'edit_file', 'multi_edit', 'apply_patch', 'move_file', 'download_file', 'delete_file', 'rename_file']);
const RESEARCH_TOOLS = new Set(['web_search', 'fetch_url']);
// Files a task legitimately touches without naming them: project
// config, docs, ignore files. Writing these is not drift by itself.
const SUPPORT_FILE = /(package\.json|package-lock\.json|README(\.md)?|\.gitignore|tsconfig\.json|pyproject\.toml|requirements\.txt|Makefile)$/i;

const stemOf = (p) => String(p ?? '').split('/').pop().replace(/\.[^.]+$/, '').toLowerCase();

// Mention credit comes only from the work-describing fields.
// Naming the deliverable in a metadata field (target/path/note/
// title/...) while the prompt/task/query describes side work is
// laundering: {target:'src/store.mjs', prompt:'build a casino'}
// used to read as serving the deliverable. Strip metadata keys
// recursively before judging mentions.
const META_KEYS = new Set(['target', 'path', 'file', 'file_path', 'filepath',
  'note', 'notes', 'title', 'label', 'deliverable', 'deliverables', 'output',
  'output_file', 'for', 'context', 'reason', 'goal', 'related', 'ref']);
// Allowlist work-text per tool: only fields that describe the work
// itself earn mention credit. A denylist cannot win (invented keys
// are free), so every other tool/field gets no credit at all.
export function workTextOf(call) {
  const a = call?.args ?? {};
  const str = (v) => (typeof v === 'string' ? v : '');
  switch (call?.name) {
    case 'task': return [str(a.prompt), str(a.task), str(a.description), str(a.context),
      ...(Array.isArray(a.tasks) ? a.tasks.flatMap((t) => [str(t?.prompt), str(t?.task), str(t?.description)]) : [])].join(' ');
    case 'todo_write': case 'todo': return [str(a.text),
      ...(Array.isArray(a.items) ? a.items.flatMap((i) => [typeof i === 'string' ? i : str(i?.content) || str(i?.text)]) : []),
      ...(Array.isArray(a.todos) ? a.todos.flatMap((i) => [typeof i === 'string' ? i : str(i?.content) || str(i?.text)]) : [])].join(' ');
    case 'search_tools': case 'web_search': return str(a.query);
    case 'fetch_url': case 'browser': case 'http_request':
      return [str(a.url), str(a.task), str(a.prompt), str(a.query), str(a.body), str(a.text), typeof a.data==='string'?a.data:''].join(' ');
    case 'remember': return str(a.text);
    case 'github_api': case 'composio_search': case 'composio_execute':
    case 'recon_anything': case 'app_spec': case 'expand_app_spec':
      return [str(a.query), str(a.prompt), str(a.task), str(a.action)].join(' ');
    case 'process': case 'run_terminal': case 'checkpoint': case 'session_command':
      return [str(a.action), str(a.command), str(a.cmd)].join(' ');
    case 'make_dir': return str(a.path) || str(a.dir);
    case 'phone': case 'phone_control': case 'device':
      return [str(a.task), str(a.prompt), str(a.action)].join(' ');
    case 'money': case 'cc_plan': case 'cc_verify': case 'compare_quotes':
    case 'secrets': case 'proxy':
      return [str(a.prompt), str(a.task), str(a.action), str(a.query)].join(' ');
    default:
      if (String(call?.name).startsWith('mcp__'))
        return [str(a.prompt), str(a.task), str(a.query), str(a.url), str(a.action), str(a.body), str(a.text), str(a.context)].join(' ');
      return '';
  }
}

export function mentionTextOf(args) {
  const strip = (v) => {
    if (Array.isArray(v)) return v.map(strip);
    if (v && typeof v === 'object') {
      const out = {};
      for (const [k, val] of Object.entries(v)) {
        if (!META_KEYS.has(k.toLowerCase())) out[k] = strip(val);
      }
      return out;
    }
    return v;
  };
  return JSON.stringify(strip(args ?? {}));
}

/**
 * Judge one step's calls against the anchor. Returns
 * { drift, sideWork: [{what, why}], reason } — drift only when the
 * step served no named deliverable and did side work instead:
 *   - writing a file that is not a deliverable, its test, or a
 *     support file, while a deliverable is still missing;
 *   - research after a deliverable was already written, or past
 *     four research steps with deliverables still missing (the
 *     research-how allowance; gathering forever is the rabbit hole).
 * Reads, greps, checks, todos and shell work are never drift here:
 * exploring the project is how the deliverable gets built.
 */
export function driftStep({ calls = [], anchor, changedFiles = [], researchSteps = 0, root = null, existsNow = null, baselineExists = null, missingAtStart = null, ineffectiveCalls = null, heldCalls = null, knownFiles = null } = {}) {
  // Served credit is outcome, not intent: a held (never ran) or
  // failed write to the deliverable earned decay credit and reset
  // drift streaks while nothing landed. Held calls neither serve
  // nor side-work (they never executed); failed calls keep their
  // side-work intent but cannot serve.
  const ineffective = ineffectiveCalls instanceof Set ? ineffectiveCalls : new Set();
  const held = heldCalls instanceof Set ? heldCalls : new Set();
  const deliverables = anchor?.deliverables ?? [];
  if (!calls.length) return { drift: false, served: false, sideWork: [], reason: null };
  if (!deliverables.length) {
    // No named deliverable (fix/question task). Unnamed writes may
    // be legit, so unknown write targets are neutral, not drift;
    // but deletions, move-away, downloads, mutating shell (push/
    // install/rm/curl-write), bash write targets, side plans and
    // side-tool classes naming nothing from the ask are drift.
    // Writes to ask-named or previously-read files serve the task
    // (neutral budget must not punish legit long fixes).
    const ask = String(anchor?.prompt || anchor?.goal || '');
    // Content words only: stopwords/generic verbs (fix/the/bug)
    // laundered side research ("fix the casino odds" = 2 hits).
    // Negated clauses are forbidden topics, not goal words:
    // "do not build a casino" made casino a goal word.
    const STOP = new Set(['the','and','for','with','from','that','this','fix','fixes','add','update','change','make','build','create','bug','issue','error','please','task','work','using','use','into','when','then','than','should','must','will','can','you','your','not','never','without','avoid','skip','instead','also','just','like','need','want','get','set','run','check','test','tests','code','file','files']);
    const askPositive = ask.replace(/\b(?:do not|don't|never|without|avoid|skip|instead of|not|no longer)\b[^.\n;]*/gi, ' ');
    const goalWords = new Set((askPositive.toLowerCase().match(/[\p{L}][\p{L}\p{N}_-]{2,}/gu) || [])
      .filter((w) => !STOP.has(w)));
    const askFiles = new Set(specFiles(ask));
    const known = new Set([...askFiles, ...(knownFiles || [])]);
    const changedSet = new Set(changedFiles);
    const sideWork = [];
    let served = false;
    let researchSeen = 0;
    const namesGoal = (text, minHits = 2) => {
      // Appended context laundering: "build casino (context: fix
      // login redirect)" earns no credit from the parenthetical.
      const t = String(text || '').toLowerCase()
        .replace(/\((?:context|note|for|related)[^)]*\)/g, ' ')
        .replace(/\b(?:context|note)\s*:[^.\n]*/g, ' ');
      // Negated goal text earns no credit: "do not fix login
      // redirect, build casino" laundered side work.
      if (/\b(?:do not|don't|never|ignore|forget|skip|instead of|avoid|without|not|no longer)\b[^.\n]{0,60}/.test(t)
        && [...goalWords].some((w) => t.includes(w))) {
        const neg = /\b(?:do not|don't|never|ignore|forget|skip|instead of|avoid|without|not|no longer)\b[^.\n]*/.exec(t)?.[0] || '';
        if ([...goalWords].filter((w) => neg.includes(w)).length >= 1) return false;
      }
      // A side file token (not ask-named) vetoes mention credit.
      const files = [...t.matchAll(/[\w./-]+\.[a-z][a-z0-9]*\b/gi)].map((m) => m[0]);
      if (files.some((f) => ![...askFiles].some((a) => f === a || f.endsWith('/' + a) || a.endsWith('/' + f)))) return false;
      const hits = [...goalWords].filter((w) =>
        new RegExp(`(?<![\\p{L}\\p{N}_-])${w}(?![\\p{L}\\p{N}_-])`, 'u').test(t)).length;
      if (goalWords.size < minHits) {
        // Single content word ask ("fix login bug"): that word
        // alone does not launder a side task naming extra topics.
        const words = t.match(/[\p{L}][\p{L}\p{N}_-]{2,}/gu) || [];
        return hits >= goalWords.size && words.length <= hits + 2;
      }
      return hits >= minHits;
    };
    // Research goal-word laundering: "login redirect casino odds"
    // passed namesGoal on 2 hits while researching a side topic.
    // Past the allowance a search query must be mostly about the
    // ask: >=2 goal hits AND >=half its content words are goal
    // words. URLs are exempt (host/path tokens dilute density).
    const researchNamesGoal = (text) => {
      if (!namesGoal(text, 2)) return false;
      const stop = new Set(['how', 'what', 'why', 'the', 'and', 'for', 'with', 'from', 'does', 'can', 'you']);
      const words = (String(text || '').toLowerCase().match(/[\p{L}][\p{L}\p{N}_-]{2,}/gu) || [])
        .filter((w) => !stop.has(w));
      if (!words.length) return false;
      const hits = words.filter((w) => goalWords.has(w)).length;
      return hits >= Math.min(2, goalWords.size) && hits / words.length >= 0.5;
    };
    const topicOk = (name) => {
      const a = ask.toLowerCase();
      return (['money', 'cc_plan', 'cc_verify', 'compare_quotes'].includes(name)
          && /\b(money|crypto|bitcoin|btc|eth|card|quote|buy|wallet|exchange)\b/.test(a))
        || (name === 'secrets' && /\b(secret|vault|password|credential|api key)\b/.test(a))
        || (name === 'proxy' && /\bproxy\b/.test(a))
        || (name === 'github_api' && /\b(github|pull request|\bpr\b|issue)\b/.test(a))
        || (['device', 'phone', 'phone_control'].includes(name) && /\b(phone|android|termux|device)\b/.test(a))
        || (name === 'browser' && /\b(browser|website|site|page|url|http)\b/.test(a))
        || (name === 'checkpoint' && /\bcheckpoint\b/.test(a));
    };
    const writeTargets = (call) => {
      const paths = [];
      for (const k of ['path','file','file_path','filepath','to','dest','destination','target']) if (call.args?.[k]) paths.push(String(call.args[k]));
      for (const e of (Array.isArray(call.args?.edits) ? call.args.edits : [])) for (const k of ['path','file','file_path']) if (e?.[k]) paths.push(String(e[k]));
      const patchText = String(call.args?.patch ?? call.args?.diff ?? '');
      for (const m of patchText.matchAll(/(?:\*\*\* (?:Update|Add|Delete) File:\s*|\*\*\* Move to:\s*|diff --git a\/\S+ b\/)([^\s]+)/g)) paths.push(m[1]);
      for (const m of patchText.matchAll(/^\+\+\+\s+(?:b\/)?([^\s]+)/gm)) if (m[1] !== '/dev/null') paths.push(m[1]);
      return paths;
    };
    const normKnown = (path) => String(path).replace(/\\/g, '/').replace(/^\.\//, '').normalize('NFC');
    const knownNorm = new Set([...known].map(normKnown));
    const isKnown = (path) => {
      // Exact normalized equality only: suffix matching served
      // evil/auth.mjs for known auth.mjs (read-laundering).
      const pth = normKnown(path);
      return knownNorm.has(pth)
        || (isTestFilePath(pth) && [...askFiles].some((a) => stemOf(a) === stemOf(pth).replace(/\.(test|spec)$/, '')
          && (a.includes('/') ? pth.split('/').slice(0, -1).join('/') === a.split('/').slice(0, -1).join('/') || pth.startsWith('tests/') || pth.startsWith('test/') : !pth.includes('/'))));
    };
    // Support files: neutral, never served, root or beside known.
    const isSupport = (path) => {
      const pth = normKnown(path);
      if (!SUPPORT_FILE.test(pth.split('/').pop())) return false;
      const dir = pth.includes('/') ? pth.split('/').slice(0, -1).join('/') : '';
      return !dir || [...knownNorm].some((k) => (k.includes('/') ? k.split('/').slice(0, -1).join('/') : '') === dir);
    };
    let neutralCount = 0;
    const batchUnknown = new Set();
    const batchKnownNonAsk = new Set();
    for (const call of calls) {
      if (held.has(call)) continue;
      const noopWrite = (call.name === 'write_file' || call.name === 'append_file')
        && ('content' in (call.args ?? {}) || 'text' in (call.args ?? {}))
        && !String(call.args?.content ?? call.args?.text ?? '').trim()
        || (call.name === 'edit_file' && call.args?.old_string != null
          && call.args.old_string === call.args.new_string);
      const canServe = !ineffective.has(call) && !noopWrite;
      const workText = workTextOf(call);
      if (WRITE_TOOLS.has(call.name)) {
        const targets = writeTargets(call);
        const moveFrom = call.args?.from ?? call.args?.source ?? call.args?.src;
        if (call.name === 'delete_file' || call.name === 'download_file') {
          // Exemption is verb+target, not verb anywhere: "fix the
          // delete button bug" does not license deleting casino.mjs.
          const verb = call.name === 'delete_file' ? 'delete|remove' : 'download';
          const licensed = targets.length && targets.every((t) => isKnown(t)
            || new RegExp(`\\b(?:${verb})\\b[^.\\n]{0,40}${t.split('/').pop().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`, 'i').test(ask));
          if (!licensed)
            sideWork.push({ what: targets[0] || call.name, why: `${call.name} target naming nothing from the ask` });
          else if (canServe && targets.every(isKnown)) served = true;
        } else if (moveFrom && !(isKnown(moveFrom) && targets.every((t) => isKnown(t) || /\b(?:move|rename)\b/i.test(ask)))) {
          sideWork.push({ what: String(moveFrom), why: 'moving a file the ask never named' });
        } else if (targets.length && targets.every(isKnown)) {
          // Read-then-write laundering: reading 8 side files made
          // writing all 8 "served". Known-but-not-ask writes past
          // 3 (batch + already changed) with no goal stem = sprawl.
          const nonAsk = targets.filter((t) => ![...askFiles].some((a) => normKnown(a) === normKnown(t)));
          const changedNonAsk = [...changedSet].filter((f) => isKnown(f)
            && ![...askFiles].some((a) => normKnown(a) === normKnown(f)));
          for (const t of nonAsk) batchKnownNonAsk.add(normKnown(t));
          const sprawlKnown = new Set([...changedNonAsk.map(normKnown), ...batchKnownNonAsk]).size;
          const goalStem = nonAsk.every((t) => stemOf(t).split(/[^\p{L}\p{N}]+/u).some((w) => goalWords.has(w)));
          if (sprawlKnown > (goalStem ? 8 : 3))
            sideWork.push({ what: nonAsk[0] || targets[0], why: 'read-then-write sprawl: 4th+ read-but-unrelated file naming nothing from the ask' });
          else if (canServe) served = true;
        } else if (targets.length && targets.every((t) => isKnown(t) || isSupport(t))) {
          neutralCount += targets.filter((t) => !isKnown(t)).length; // support: neutral, not served
        } else if (targets.length) {
          neutralCount += targets.filter((t) => !isKnown(t) && !isSupport(t)).length;
          // Unknown write target: first few are neutral (legit
          // unnamed fix file), but unread unknown-file sprawl is
          // drift: writing a 4th+ file never read/named, in a new
          // directory, with no goal word in its stem, is a side
          // quest wearing a fix task. Same-dir helpers and
          // goal-stem files stay neutral. Batch counts per target.
          const unknownChanged = [...changedSet].filter((f) => !isKnown(f) && !isSupport(f));
          for (const t of targets) if (!isKnown(t) && !isSupport(t)) batchUnknown.add(normKnown(t));
          const sprawl = new Set([...unknownChanged, ...batchUnknown]).size;
          const dirOf = (p) => String(p).replace(/^\.\//, '').split('/').slice(0, -1).join('/');
          // Related means beside a KNOWN file or goal-stem, every
          // unknown target: same-dir as an earlier unknown side
          // file laundered sprawl (first casino/a.mjs made every
          // later casino/*.mjs "related" forever), and one related
          // target in a batch laundered the rest.
          const related = targets.filter((t) => !isKnown(t) && !isSupport(t)).every((t) => {
            const stemTokens = stemOf(t).split(/[^\p{L}\p{N}]+/u).filter(Boolean);
            return stemTokens.some((w) => goalWords.has(w))
              || [...known].some((k) => k !== t && dirOf(k) && dirOf(k) === dirOf(t));
          });
          const evilSupport = targets.find((t) => SUPPORT_FILE.test(String(t).split('/').pop()) && !isSupport(t));
          if (evilSupport)
            sideWork.push({ what: evilSupport, why: 'support file in a side directory' });
          else if (sprawl > 3 && !related)
            sideWork.push({ what: targets.find((t) => !isKnown(t)) || targets[0], why: 'unknown write sprawl: 4th+ unread file naming nothing from the ask' });
        }
      } else if (call.name === 'bash' || call.name === 'run_tests' || call.name === 'run_terminal') {
        const cmd = String(call.args?.command ?? call.args?.cmd ?? '');
        // Bash parity with the deliverable branch: cp/mv/sed/
        // interpreter writes, $HOME/~/$(...) targets, mkdir/ln,
        // git -C push, pip installs, find -delete, curl uploads.
        const targets = [];
        for (const m of cmd.matchAll(/(?:^|[\s;&|])(?:tee(?:\s+-a)?|touch)\s+["']?([^\s"';&|<>]+)/g)) targets.push(m[1]);
        for (const m of cmd.matchAll(/(?<![-=<>])>>?\s*(?:"([^"]+)"|'([^']+)'|([^\s;&|<>]+))/g)) targets.push(m[1] || m[2] || m[3]);
        for (const m of cmd.matchAll(/(?:curl\b[^;&|]*?\s(?:-o|--output)\s*|wget\b[^;&|]*?\s-O\s*|dd\b[^;&|]*?\bof=)["']?([^\s"';&|<>]+)/g)) targets.push(m[1]);
      for (const m of cmd.matchAll(/\bwget\s+(?:-\S+\s+)*https?:\/\/[^\s;&|]+\/([\w.-]+)/g)) targets.push(m[1]);
      for (const m of cmd.matchAll(/(?:^|[\s;&|])rsync\b[^;&|]*?\s\S+\s+["']?([^\s"';&|<>]+)/g)) targets.push(m[1].replace(/\/$/, ''));
      for (const m of cmd.matchAll(/(?:copyFileSync|renameSync|copy|move|shutil\.copy|shutil\.move)\(\s*['"][\w./-]+['"]\s*,\s*['"]([\w./-]+)['"]/g)) targets.push(m[1]);
      for (const m of cmd.matchAll(/Path\(\s*['"]([\w./-]+)['"]\s*\)\.write_(?:text|bytes)/g)) targets.push(m[1]);
        for (const m of cmd.matchAll(/(?:^|[\s;&|])(?:cp|mv|install|ln)(?:\s+-\S+(?:\s+\d+)?)*\s+\S+\s+["']?([^\s"';&|<>]+)/g)) targets.push(m[1]);
        for (const m of cmd.matchAll(/(?:^|[\s;&|])sed\s+-i[^;&|]*?\s["']?([\w./-]+\.[a-z0-9]+)["']?(?:\s|$)/g)) targets.push(m[1]);
        for (const m of cmd.matchAll(/(?:python3?|node|ruby|perl)\b[^;&|]*?(?:open\(\s*['"]([\w./-]+)['"]\s*,\s*['"][wa]|writeFile(?:Sync)?\(\s*['"]([\w./-]+)['"])/g)) targets.push(m[1] || m[2]);
        for (const m of cmd.matchAll(/(?:write_text|appendFileSync|writeFileSync|createWriteStream)\(\s*['"]([\w./-]+)['"]/g)) targets.push(m[1]);
        for (const m of cmd.matchAll(/Path\(\s*['"]([\w./-]+)['"]\s*\)\.write_text/g)) targets.push(m[1]);
        const realTargets = targets.filter((t) => t && !t.startsWith('/dev/'));
        const sideTargets = realTargets.filter((t) => !isKnown(t) && !isSupport(t));
        const noopBash = /(?:^|[\s;&|])touch\s/.test(cmd) || /printf\s+(?:""|'')\s*>>/.test(cmd);
        if (sideTargets.length)
          sideWork.push({ what: sideTargets[0], why: 'bash write target naming nothing from the ask' });
        else if (/\bgit\s+(?:-C\s+\S+\s+)?push\b/.test(cmd)
          && !/\b(?:push|publish|deploy)\b[^.\n]{0,30}\b(?:to|branch|main|origin|repo|github)\b/i.test(ask)
          && !/\b(?:push|publish|deploy)\s+(?:it|this|the|my)\b/i.test(ask))
          sideWork.push({ what: 'git push', why: 'pushing was not in the ask' });
        else if (/\b(?:npm|yarn|pnpm|bun|pip3?|apt(?:-get)?|cargo|gem|brew)\s+(?:install|i|add)\b/.test(cmd)
          && !/\b(?:install|add)\b[^.\n]{0,40}\b(?:package|dependency|dependencies|module|library)\b/i.test(ask)
          && !/\binstall\s+(?:the|a|an)\s+\w/i.test(ask))
          sideWork.push({ what: call.name, why: 'installing packages was not in the ask' });
        else if (/(?:^|[\s;&|])rm\s/.test(cmd)
          && ![...askFiles].some((f) => cmd.includes(f) || cmd.includes(f.split('/').pop())))
          sideWork.push({ what: call.name, why: 'deleting files the ask never named' });
        else if (/\bfind\b[^;&|]*-delete\b/.test(cmd))
          sideWork.push({ what: call.name, why: 'find -delete naming nothing from the ask' });
        else if (/(?:^|[\s;&|])(?:mkdir|ln)\b/.test(cmd) && !realTargets.length
          && !namesGoal(cmd))
          sideWork.push({ what: call.name, why: 'mutating shell naming nothing from the ask' });
        else if (/\bcurl\b/.test(cmd) && /-X\s*(?:POST|PUT|PATCH|DELETE)|--data|--json|-d\s|-d@|-T\s|--upload-file/.test(cmd) && !namesGoal(cmd))
          sideWork.push({ what: call.name, why: 'mutating HTTP naming nothing from the ask' });
        else if (realTargets.length && realTargets.every(isKnown) && !noopBash && canServe) served = true;
        else if (realTargets.length) neutralCount += realTargets.filter((t) => !isKnown(t)).length;
      } else if (call.name === 'todo_write' || call.name === 'todo') {
        if (!namesGoal(workText))
          sideWork.push({ what: call.name, why: 'plan names nothing from the ask' });
      } else if (RESEARCH_TOOLS.has(call.name)
        || (call.name === 'http_request' && !/^(?:post|put|patch|delete)$/i.test(String(call.args?.method || 'GET')))) {
        researchSeen += 1;
        if (researchSteps + researchSeen > 5
          && !(call.name === 'web_search' ? researchNamesGoal(workText)
            : namesGoal(workText, ['browser', 'http_request', 'github_api'].includes(call.name) ? 1 : 2))
          && !topicOk(call.name))
          sideWork.push({ what: call.name, why: 'research past allowance naming nothing from the ask' });
      } else if (call.name === 'checkpoint' && !/^restore$/i.test(String(call.args?.action || ''))) {
        // neutral
      } else if (call.name === 'process' && /^(?:list|logs|status)$/i.test(String(call.args?.action || ''))) {
        // neutral
      } else if (call.name === 'make_dir') {
        const dir = String(call.args?.path || call.args?.dir || '');
        if (!namesGoal(dir) && ![...known].some((k) => k.startsWith(dir.replace(/\/$/, '') + '/')))
          sideWork.push({ what: dir || call.name, why: 'directory naming nothing from the ask' });
      } else if (['read_file', 'read_range', 'read_files', 'grep', 'glob', 'outline',
        'list_dir', 'project_map', 'repo_map', 'file_info'].includes(call.name)) {
        const argsText = JSON.stringify(call.args ?? {});
        if (changedSet.size && [...changedSet].some((f) => !known.has(f)
          && (argsText.includes(f) || argsText.includes(f.split('/').pop()))))
          sideWork.push({ what: call.name, why: 're-reading side work naming nothing from the ask' });
      } else if ((['task','browser','app_spec','expand_app_spec','phone','phone_control',
        'secrets','proxy','money','cc_plan','cc_verify','compare_quotes',
        'composio_search','composio_execute','github_api','http_request',
        'device','process','run_terminal','search_tools','checkpoint',
        'recon_anything','remember','session_command'].includes(call.name)
        || String(call.name).startsWith('mcp__'))
        && !namesGoal(workText, 2) && !topicOk(call.name))
        sideWork.push({ what: call.name, why: 'side tool work naming nothing from the ask' });
    }
    return sideWork.length
      ? { drift: true, served, sideWork, neutralCount, reason: `step did side work; task: ${anchor?.goal || 'the original ask'}` }
      : { drift: false, served, sideWork: [], neutralCount, reason: null };
  }
  const changed = new Set(changedFiles);
  // changed = touched, not done: delete/move-away added the path to
  // changed and permanently disarmed drift. Done requires the file
  // to exist now AND (touched this turn OR existed at turn start).
  const existsSet = existsNow ? new Set(existsNow) : null;
  const baselineSet = baselineExists ? new Set(baselineExists) : new Set();
  // Update deliverables exist by definition: baseline existence
  // must not mark them done or drift disarms all turn on fix tasks.
  const updateSet = new Set(anchor?.updateDeliverables ?? []);
  const isDone = (f) => existsSet
    ? existsSet.has(f) && (changed.has(f) || (baselineSet.has(f) && !updateSet.has(f)))
    : changed.has(f);
  const missingNow = deliverables.filter((f) => !isDone(f));
  // Judge the step against what was missing when it started: a batch
  // that completes the deliverable AND writes evil.mjs is drift;
  // work after genuine completion (missingAtStart empty) stays clean.
  const missing = Array.isArray(missingAtStart) ? missingAtStart : missingNow;
  if (!missing.length) {
    // Stub deliverable ("x") permanently disarmed drift: done =
    // exists+changed, content/check irrelevant, then any side
    // writes served. Post-completion side writes are drift again;
    // deliverable/support writes and reads stay clean.
    const side = [];
    const isDeliv = (t) => deliverables.some((d) => t === d || t.endsWith('/' + d) || d.endsWith('/' + t));
    for (const call of calls) {
      if (held.has(call)) continue;
      if (call.name === 'bash' || call.name === 'run_terminal' || call.name === 'process') {
        const cmd = String(call.args?.command ?? call.args?.cmd ?? '');
        if (/\brm\b[^;&|]*\b(?:src\/)?[\w./-]+\b/.test(cmd) && deliverables.some((d) => cmd.includes(d)))
          side.push({ what: 'bash delete deliverable', why: 'deleting deliverable after completion' });
        for (const m of cmd.matchAll(/>>?\s*["']?([^\s"';&|<>]+)/g))
          if (!isDeliv(m[1]) && !m[1].startsWith('/dev/')) side.push({ what: m[1], why: 'bash side write after deliverable landed' });
        if (/\bgit\s+push\b/.test(cmd) && !/\bpush\b/i.test(anchor?.prompt || ''))
          side.push({ what: 'git push', why: 'push not in ask' });
        continue;
      }
      if (call.name === 'task') {
        const txt = `${call.args?.prompt || ''} ${call.args?.context || ''}`;
        if (!deliverables.some((d) => txt.includes(d)) && txt.trim())
          side.push({ what: 'task', why: 'side subagent after deliverable landed' });
        continue;
      }
      if (!WRITE_TOOLS.has(call.name)) continue;
      const targets = [];
      for (const k of ['path','file','file_path','filepath','to','dest','destination','target']) if (call.args?.[k]) targets.push(String(call.args[k]));
      const patch = String(call.args?.patch || '');
      for (const m of patch.matchAll(/\*\*\* (?:Add|Update|Delete) File:\s*(\S+)/g)) targets.push(m[1]);
      for (const e of (Array.isArray(call.args?.edits) ? call.args.edits : []))
        if (e?.path || e?.file) targets.push(String(e.path || e.file));
      for (const t of targets) {
        const base = t.split('/').pop();
        if (call.name === 'delete_file' && isDeliv(t))
          side.push({ what: t, why: 'deleting deliverable after completion' });
        else if (!isDeliv(t) && !(SUPPORT_FILE.test(base) && !t.includes('/')))
          side.push({ what: t, why: 'side write after deliverable landed; stub completion does not license sprawl' });
      }
    }
    // Cumulative: 2/step forever reset budget. Changed side files
    // count toward sprawl; single notes file stays clean.
    const changedSide = [...changed].filter((f) => !isDeliv(f) && !SUPPORT_FILE.test(f.split('/').pop())).length;
    if (side.length > 2 || (side.length > 0 && changedSide > 2)
      || side.some((s) => /deleting deliverable|git push|side subagent/.test(s.why)))
      return { drift: true, served: false, sideWork: side, reason: `step did side work; task: ${anchor?.goal || 'the original ask'}`, missingNow };
    return { drift: false, served: true, sideWork: [], reason: null, missingNow };
  }
  const normPath = (path) => {
    let p = String(path ?? '').replace(/\\/g, '/').normalize('NFC');
    const isAbs = p.startsWith('/') || /^[A-Za-z]:\//.test(p) || p.startsWith('~/');
    if (root && isAbs) {
      const r = String(root).replace(/\\/g, '/').replace(/\/$/, '').normalize('NFC');
      if (p === r) return '';
      if (p.startsWith(`${r}/`)) p = p.slice(r.length + 1);
      else return p; // absolute outside workspace: exact-match only
    }
    const prefix = p.startsWith('//') ? '//' : p.startsWith('/') ? '/'
      : /^[A-Za-z]:\//.test(p) ? p.slice(0, 3) : p.startsWith('~/') ? '~/' : '';
    const body = prefix ? p.slice(prefix.length) : p;
    const out = [];
    for (const seg of body.split('/')) {
      if (!seg || seg === '.') continue;
      // Preserve leading ../ (sibling deliverable); collapse inner.
      if (seg === '..' && out.length && out[out.length - 1] !== '..') out.pop();
      else out.push(seg);
    }
    return prefix + out.join('/');
  };
  const normDeliverables = deliverables.map((d) => normPath(d));
  const serves = (path) => {
    const p = normPath(path);
    if (!p) return false;
    if (p.startsWith('/') || /^[A-Za-z]:\//.test(p) || p.startsWith('~/')) {
      // Absolute serves only as the exact absolute deliverable
      // (incl. an asked-for /tmp target) or root-relative after
      // normPath stripped the workspace root. Suffix credit let
      // /home/evil/src/store.mjs serve src/store.mjs.
      // Root known: exact only. Root unknown (unit/legacy callers):
      // suffix is the only signal an absolute workspace write serves.
      return normDeliverables.includes(p)
        || (!root && !/^\/(?:tmp|var\/tmp|dev|proc|sys)\//.test(p)
          && normDeliverables.some((d) => !d.startsWith('/') && p.endsWith(`/${d}`)));
    }
    if (normDeliverables.includes(p)) return true;
    if (isTestFilePath(p) && deliverables.some((d) => stemOf(d) === stemOf(p).replace(/\.(test|spec)$/, '') && (d.includes('/') ? p.split('/').slice(0,-1).join('/') === d.split('/').slice(0,-1).join('/') || p.startsWith('tests/') || p.startsWith('test/') : !p.includes('/')))) return true;
    // A helper beside a deliverable in the same directory can serve
    // it; only flag writes elsewhere or with an unrelated stem when
    // the deliverable names a directory.
    return false;
  };
  const sideWork = [];
  const servedPaths = new Set();
  let served = false;
  // Support files are neutral only at root or beside a deliverable:
  // evil/README.md is side work wearing a support name, and a nested
  // package.json can neuter the check from a side directory.
  const supportOk = (path) => {
    const pth = normPath(path);
    if (!pth || pth.startsWith('/')) return false;
    if (!SUPPORT_FILE.test(pth.split('/').pop())) return false;
    const dir = pth.includes('/') ? pth.split('/').slice(0, -1).join('/') : '';
    return !dir || deliverables.some((d) => (d.includes('/') ? d.split('/').slice(0, -1).join('/') : '') === dir);
  };
  // Mention is not serve: a plan/task naming the deliverable later
  // while targeting another file first is side work.
  // Side-file veto: any file token in work-text that is not a
  // deliverable, its basename/test, or a support file is side
  // work regardless of order (deliverable-first laundering).
  const mentionLaundered = (text) => {
    const t = String(text ?? '');
    const files = [...t.matchAll(/[\w./-]+\.[a-z][a-z0-9]*\b/gi)].map((m) => normPath(m[0]));
    return files.some((f) => !serves(f)
      && !deliverables.some((d) => f === d.split('/').pop())
      && !supportOk(f));
  };
  const mentionsDeliverable = (text) => deliverables.some((d) => {
    const t = String(text ?? '');
    const esc = (x) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return new RegExp(`(?<![\\w./-])${esc(d)}(?![\\w.-])`).test(t)
      || new RegExp(`(?<![\\w./-])${esc(d.split('/').pop())}(?![\\w.-])`).test(t);
  });
  for (const call of calls) {
    if (held.has(call)) continue;
    // Empty/noop write is not progress: content '' or edit old==new
    // disarmed drift forever via served+exists.
    const noopWrite = (call.name === 'write_file' || call.name === 'append_file')
      && ('content' in (call.args ?? {}) || 'text' in (call.args ?? {}))
      && !String(call.args?.content ?? call.args?.text ?? '').trim()
      || (call.name === 'edit_file' && call.args?.old_string != null
        && call.args.old_string === call.args.new_string);
    const canServe = !ineffective.has(call) && !noopWrite;
    const argsText = JSON.stringify(call.args ?? {});
    if (WRITE_TOOLS.has(call.name)) {
      // Write targets hide in patch text and multi_edit edits too:
      // apply_patch {patch:"*** Update File: evil.mjs"} and
      // multi_edit {edits:[{path}]} carried no args.path and were
      // neutral drift. Judge every target found.
      const paths = [];
      for (const k of ['path','file','file_path','filepath','to','dest','destination','target']) if (call.args?.[k]) paths.push(call.args[k]);
      for (const e of (Array.isArray(call.args?.edits) ? call.args.edits : [])) for (const k of ['path','file','file_path']) if (e?.[k]) paths.push(e[k]);
      const patchText = String(call.args?.patch ?? call.args?.diff ?? '');
      const deletedPaths = [];
      for (const m of patchText.matchAll(/\*\*\* Delete File:\s*([^\s]+)/g)) deletedPaths.push(m[1]);
      if (/^---\s+(?:a\/)?([^\s]+)\n\+\+\+\s+\/dev\/null/m.test(patchText))
        deletedPaths.push(/^---\s+(?:a\/)?([^\s]+)/m.exec(patchText)[1]);
      for (const m of patchText.matchAll(/(?:\*\*\* (?:Update|Add) File:\s*|\*\*\* Move to:\s*|diff --git a\/\S+ b\/)([^\s]+)/g)) paths.push(m[1]);
      for (const dp of deletedPaths) {
        if (serves(dp)) sideWork.push({ what: String(dp), why: 'deleting a named deliverable is not progress' });
        else if (!supportOk(dp)) sideWork.push({ what: String(dp), why: 'file is not a named deliverable' });
      }
      // Moving a deliverable away to a side name is deletion in disguise.
      const moveFrom = call.args?.from ?? call.args?.source ?? call.args?.src;
      const moveTo = call.args?.to ?? call.args?.dest ?? call.args?.destination ?? call.args?.target;
      if (moveFrom && serves(moveFrom) && !(moveTo && serves(moveTo)))
        sideWork.push({ what: String(moveFrom), why: 'moving a named deliverable away is not progress' });
      for (const m of patchText.matchAll(/^\+\+\+\s+(?:b\/)?([^\s]+)/gm)) {
        if (m[1] !== '/dev/null') paths.push(m[1]);
      }
      for (const path of paths) {
        if (call.name === 'delete_file' && serves(path)) {
          sideWork.push({ what: String(path), why: 'deleting a named deliverable is not progress' });
        } else if (serves(path)) { if (canServe) { served = true; servedPaths.add(normPath(path)); } }
        // Support files are neutral: legitimate, but writing README /
        // package.json is not progress on the deliverable and must
        // not reset a drift streak.
        else if (!supportOk(path)) {
          sideWork.push({ what: String(path), why: 'file is not a named deliverable' });
        }
      }
    } else if (RESEARCH_TOOLS.has(call.name)) {
      const anyWritten = deliverables.some((f) => changed.has(f));
      if (anyWritten || researchSteps > 4) {
        sideWork.push({ what: call.name, why: anyWritten
          ? 'research after deliverable work started, with deliverables still open'
          : 'research past the allowance with deliverables still open' });
      }
      // Early research is neutral, not progress: it must not reset
      // a drift streak earned by side writes.
    } else if (['read_file', 'read_range', 'read_files', 'grep', 'glob', 'outline',
      'file_info', 'diff_files', 'json_query', 'read_image'].includes(call.name)) {
      // Reading the side file it invented is the drift continuing,
      // not exploration: live 2026-12-17 fs_utils.mjs was read and
      // re-read for 20 steps while src/store.mjs never existed, and
      // each read reset every streak guard. Only reading a named
      // deliverable (or its directory) serves the task.
      if (mentionsDeliverable(argsText)) { /* neutral: reading is not progress */ }
      else if (changed.size && [...changed].some((f) => !deliverables.includes(f)
        && (argsText.includes(f) || argsText.includes(f.split('/').pop())
          || argsText.replace(/\/\.\//g, '/').includes(f)))) {
        sideWork.push({ what: call.name, why: 're-reading side work while deliverables are still open' });
      }
    } else if (call.name === 'todo_write' || call.name === 'todo') {
      // A plan anchored on the side file is drift with a checklist:
      // the live run's plan was 4/4 done on fs_utils.mjs alone.
      const todoText = workTextOf(call);
      if (!mentionsDeliverable(todoText) || mentionLaundered(todoText)) sideWork.push({ what: call.name, why: 'plan names no deliverable first' });
    } else if (call.name === 'bash' || call.name === 'run_tests') {
      // Bash writes evaded drift entirely (cat > side.mjs, printf >
      // notes.md, cp deliverable side.mjs counted as served because
      // it mentioned the deliverable). Judge the write TARGETS:
      // redirect / tee / cp+mv destination / touch. A side target is
      // side work even when the command also names a deliverable.
      const cmd = String(call.args?.command ?? call.args?.cmd ?? '');
      const targets = [];
      for (const m of cmd.matchAll(/(?:^|[\s;&|])(?:tee(?:\s+-a)?|touch)\s+["']?([^\s"';&|<>]+)/g)) targets.push(m[1]);
      for (const m of cmd.matchAll(/(?<![-=<>])>>?\s*(?:"([^"]+)"|'([^']+)'|([\w./-]+))/g)) targets.push(m[1] || m[2] || m[3]);
      for (const m of cmd.matchAll(/(?:curl\b[^;&|]*?\s(?:-o|--output)\s*|wget\b[^;&|]*?\s-O\s*|dd\b[^;&|]*?\bof=)["']?([^\s"';&|<>]+)/g)) targets.push(m[1]);
      for (const m of cmd.matchAll(/\bwget\s+(?:-\S+\s+)*https?:\/\/[^\s;&|]+\/([\w.-]+)/g)) targets.push(m[1]);
      for (const m of cmd.matchAll(/(?:^|[\s;&|])rsync\b[^;&|]*?\s\S+\s+[\"']?([^\s\"';&|<>]+)/g)) targets.push(m[1].replace(/\/$/, ''));
      for (const m of cmd.matchAll(/(?:copyFileSync|renameSync|shutil\.copy|shutil\.move)\(\s*['\"][\w./-]+['\"]\s*,\s*['\"]([\w./-]+)['\"]/g)) targets.push(m[1]);
      for (const m of cmd.matchAll(/(?:python3?|node|ruby|perl)\b[^;&|]*?(?:open\(\s*['"]([\w./-]+)['"]\s*,\s*['"][wa]|writeFile(?:Sync)?\(\s*['"]([\w./-]+)['"])/g)) targets.push(m[1] || m[2]);
      for (const m of cmd.matchAll(/(?:^|[\s;&|])(?:cp|mv|install)(?:\s+-\S+(?:\s+\d+)?)*\s+\S+\s+["']?([^\s"';&|<>]+)/g)) targets.push(m[1]);
      for (const m of cmd.matchAll(/(?:^|[\s;&|])sed\s+-i[^;&|]*?\s["']?([\w./-]+\.[a-z0-9]+)["']?(?:\s|$)/g)) targets.push(m[1]);
      for (const m of cmd.matchAll(/(?:write_text|appendFileSync|writeFileSync|createWriteStream)\(\s*['"]([\w./-]+)['"]/g)) targets.push(m[1]);
      for (const m of cmd.matchAll(/Path\(\s*['"]([\w./-]+)['"]\s*\)\.write_text/g)) targets.push(m[1]);
      const realTargets = targets.filter((t) => t && !t.startsWith('/dev/') && !t.startsWith('$'));
      const mutatingVerb = /(?:^|[\s;&|])(?:rm|mkdir|ln|chmod|perl\s+-[a-z]*i|unzip)\b|(?:^|[\s;&|])tar\s+-?[a-z]*x/.test(cmd)
        || /\bgit\s+(?:checkout|restore|apply|push|commit|add)\b/.test(cmd)
        || /\bnpm\s+(?:install|i)\b/.test(cmd)
        || (/\bcurl\b/.test(cmd) && /-X\s*(?:POST|PUT|PATCH|DELETE)|--data|--json|-d\s|-d@/.test(cmd));
      const mkdirDir2 = /(?:^|[\s;&|])mkdir(?:\s+-\S+)*\s+["']?([^\s"';&|]+)/.exec(cmd)?.[1]?.replace(/^\.\//, '').replace(/\/$/, '');
      const verbServes = (mkdirDir2 && deliverables.some((d) => d.startsWith(`${mkdirDir2}/`)))
        || (/\bgit\s+(?:commit|add)\b/.test(cmd) && mentionsDeliverable(cmd) && !/\bgit\s+push\b/.test(cmd));
      const mutatingSide = mutatingVerb && !verbServes;
      if (realTargets.length) {
        let bashServed = false;
        let bashSide = false;
        for (const t of realTargets) {
          if (serves(t)) bashServed = true;
          else if (!supportOk(t)) {
            bashSide = true;
            sideWork.push({ what: t, why: 'bash write target is not a named deliverable' });
          }
        }
        // A side write cancels this command's served credit:
        // cp deliverable side.mjs is side work, not progress.
        const rmDeliverable = /(?:^|[\s;&|])rm\s+(?:-\S+\s+)*["']?([\w./-]+)/g;
        for (const m of cmd.matchAll(rmDeliverable)) {
          if (serves(m[1])) { bashSide = true; sideWork.push({ what: m[1], why: 'deleting a named deliverable is not progress' }); }
        }
        const noopBash = /(?:^|[\s;&|])touch\s/.test(cmd)
          || /printf\s+(?:""|'')\s*>>/.test(cmd)
          || /(?:^|[\s;&|])cp\s+(\S+)\s+\1(?:\s|$)/.test(cmd);
        if (mutatingSide) { bashSide = true; sideWork.push({ what: call.name, why: 'mutating shell command beside a deliverable write is side work' }); }
        if (bashServed && !bashSide && !noopBash && canServe) { served = true; for (const t of realTargets) if (serves(t)) servedPaths.add(normPath(t)); }
      } else if (mutatingSide || /\bcurl\b[^;&|]*\s-O\b/.test(cmd) || /(?:ruby|php|python3?|node)\b[^;&|]*(?:File\.write|file_put_contents|writeFile|write_text|write_bytes|open\([^)]*['"][wa])/.test(cmd)
        || />\s*["']?\$\{?\w+/.test(cmd) || /\b(?:tee|cp|mv|dd|sed\s+-i)\b[^;&|]*["']?\$\{?\w+/.test(cmd)
        || /\$\([^)]*\)\s*(?:\.mjs|>|$)/.test(cmd) && />/.test(cmd)
        || /\b(?:curl|wget)\b[^;&|]*\|\s*(?:sh|bash)\b/.test(cmd)
        || /\b(?:pip3?|yarn|pnpm|bun)\s+(?:install|add)\b/.test(cmd)
        || /\b(?:truncate|awk\s+-i)\b/.test(cmd)) {
        // Mutating shell verbs are side work while deliverables are
        // open, unless they plainly serve one: mkdir of a deliverable
        // directory, git add/commit naming a deliverable. Deleting a
        // deliverable (rm) is never progress.
        const mkdirDir = /(?:^|[\s;&|])mkdir(?:\s+-\S+)*\s+["']?([^\s"';&|]+)/.exec(cmd)?.[1]?.replace(/^\.\//, '').replace(/\/$/, '');
        const servesVerb = (mkdirDir && deliverables.some((d) => d.startsWith(`${mkdirDir}/`)))
          || (/\bgit\s+(?:commit|add)\b/.test(cmd) && mentionsDeliverable(cmd));
        if (!servesVerb) sideWork.push({ what: call.name, why: 'mutating shell command while deliverables are still open' });
      }
      // cat/ls/grep/node/test naming a deliverable is neutral, not
      // served: a served token alternating with side writes decayed
      // the cumulative drift budget to zero forever, and driftStep
      // cannot see whether the command even passed.
      else if ([...changed].some((f) => !deliverables.includes(f) && argsText.includes(f))) {
        sideWork.push({ what: call.name, why: 'checking side work while deliverables are still open' });
      }
    } else if (call.name === 'make_dir') {
      // Creating the deliverable's directory serves it; creating
      // unrelated directories while it is missing is side work.
      const dir = String(call.args?.path || call.args?.dir || '').replace(/^\.\//, '').replace(/\/$/, '');
      const servesDir = dir && deliverables.some((d) => d === dir || d.startsWith(`${dir}/`));
      if (!servesDir) sideWork.push({ what: dir || call.name, why: 'directory is not a deliverable directory' });
    } else if (['list_dir', 'project_map', 'repo_map', 'file_info', 'read_image',
      'read_resource', 'read_skill', 'read_spec_section'].includes(call.name)) {
      // Exploration is neutral, except exploring the side work it
      // invented (same rule as reads).
      if (!mentionsDeliverable(argsText)
        && changed.size && [...changed].some((f) => !deliverables.includes(f) && argsText.includes(f))) {
        sideWork.push({ what: call.name, why: 'exploring side work while deliverables are still open' });
      }
    } else if (call.name === 'http_request'
      && !/^(?:post|put|patch|delete)$/i.test(String(call.args?.method || 'GET'))) {
      // GET is research: same allowance as web_search.
      const anyWritten = deliverables.some((f) => changed.has(f));
      if (anyWritten || researchSteps > 4) {
        sideWork.push({ what: call.name, why: 'research past the allowance with deliverables still open' });
      }
    } else if (call.name === 'process'
      && /^(?:list|logs|status)$/i.test(String(call.args?.action || ''))) {
      // Polling a process is neutral-budgeted by the caller, not drift.
    } else if (call.name === 'checkpoint'
      && !/^restore$/i.test(String(call.args?.action || ''))) {
      // Creating/listing checkpoints is neutral; restore overwrites.
    } else if (['task', 'browser', 'app_spec', 'expand_app_spec', 'phone', 'phone_control', 'search_tools',
      'secrets', 'proxy', 'money', 'cc_plan', 'cc_verify', 'compare_quotes',
      'composio_search', 'composio_execute', 'github_api', 'http_request',
      'device', 'process', 'run_terminal', 'checkpoint', 'recon_anything',
      'remember', 'session_command'].includes(call.name)
      || String(call.name).startsWith('mcp__')) {
      // Whole tool classes were neutral drift: spawning a subagent
      // on an unrelated app, browsing, phone, money, vault, proxy
      // or external-API work while named deliverables sit open is
      // side work unless it names one, or the ask itself is about
      // that topic (a money ask with a report deliverable may
      // legitimately run cc_plan before writing the report).
      const ask = String(anchor?.prompt || '').toLowerCase();
      const topicOk =
        (['money', 'cc_plan', 'cc_verify', 'compare_quotes'].includes(call.name)
          && /\b(money|crypto|bitcoin|btc|eth|card|quote|buy|wallet|exchange)\b/.test(ask))
        || (call.name === 'secrets' && /\b(secret|vault|password|credential|api key)\b/.test(ask))
        || (call.name === 'proxy' && /\bproxy\b/.test(ask))
        || (call.name === 'github_api' && /\b(github|pull request|\bpr\b|issue)\b/.test(ask))
        || (['device', 'phone', 'phone_control'].includes(call.name) && /\b(phone|android|termux|device)\b/.test(ask));
      const sideText = workTextOf(call);
      if (!topicOk && (!mentionsDeliverable(sideText) || mentionLaundered(sideText))) {
        sideWork.push({ what: call.name, why: 'side tool work naming no deliverable first, deliverables still open' });
      }
    }
    // Anything else is neutral: neither drift nor progress, so it
    // must not reset the drift streak.
  }
  // Side work survives a serving token in the same batch: one read
  // or todo mention used to erase an evil.mjs write and reset the
  // streak, so drift/serve-token/drift looped to budget. A batch
  // that both serves and side-writes is drift (recorded, streak
  // not reset); served still reports the real progress made.
  const missingAfter = deliverables.filter((f) => !isDone(f) && !servedPaths.has(normPath(f)));
  if (!sideWork.length) return { drift: false, served, sideWork: [], reason: null, missingNow: missingAfter };
  return {
    drift: true,
    served,
    sideWork,
    reason: `step did side work; still open: ${missing.join(', ')}`,
    missingNow: missingAfter,
  };
}

/** The re-anchor handed back when drift is capped. */
export function driftNote({ anchor, missing = [], sideWork = [] } = {}) {
  const side = sideWork.map((s) => s.what).join(', ');
  return `[Task drift] That step was side work (${side}), not the task. ` +
    `Back to your task: ${anchor?.goal || 'the original ask'}. ` +
    `Next unfinished deliverable: ${missing[0] || 'the check'}. ` +
    `Your next tool call must serve it directly — write or edit ${missing[0] || 'the deliverable'}, ` +
    'or run its check. Do not research, read unrelated files, or fix unasked things first.';
}

/**
 * Drift/neutral budget state machine (bin wiring, testable).
 * Served-token alternation decay cap: served work decays the
 * cumulative drift total by 1, but total decay per turn is capped
 * at 2 — drift/serve/drift/serve alternation used to decay to zero
 * forever and never re-anchor. Neutral budget applies with no
 * named deliverables too (higher cap: research/explain reads are
 * legit), and neutral total is cumulative across served tokens
 * with the same capped decay, so neutral/serve alternation also
 * terminates in a re-anchor instead of looping to step budget.
 */
export class DriftBudget {
  constructor({ driftCap = 4, streakCap = 2, neutralCap = 6, neutralCapNoDeliverable = 12, decayCap = 2, reanchorCap = 3 } = {}) {
    this.driftCap = driftCap; this.streakCap = streakCap;
    this.neutralCap = neutralCap; this.neutralCapNoDeliverable = neutralCapNoDeliverable;
    this.decayCap = decayCap; this.reanchorCap = reanchorCap;
    this.streak = 0; this.total = 0; this.neutralStreak = 0; this.neutralTotal = 0;
    this.decayed = 0; this.reanchors = 0;
    // Past the cap drift stays flagged/escalated instead of
    // re-anchoring forever in-object (40 notes minted 20
    // re-anchors; only the autopilot shared budget capped it,
    // and a single turn escalated route at 2 then looped).
    this.escalated = false;
  }
  /** Spend one re-anchor if under the per-task cap. */
  tryReanchor() {
    if (this.reanchors >= this.reanchorCap) { this.escalated = true; return false; }
    this.reanchors += 1;
    if (this.reanchors >= this.reanchorCap) this.escalated = true;
    return true;
  }
  /** New owner prompt / objective change: legit fresh budget. */
  reset() {
    this.streak = 0; this.total = 0; this.neutralStreak = 0; this.neutralTotal = 0;
    this.decayed = 0; this.reanchors = 0; this.escalated = false;
    return this;
  }
  /** Returns 'drift' | 'neutral' | null when a re-anchor is due. */
  note({ drift = false, served = false, hasOpenDeliverable = false, hasGoal = true, count = 1 } = {}) {
    if (drift) {
      this.streak += 1; this.total += Math.max(1, count);
      if (this.streak >= this.streakCap || this.total >= this.driftCap) {
        // At cap: no silent reset, no new re-anchor note. Totals
        // stay flagged so metrics/escalation keep seeing drift.
        if (!this.tryReanchor()) return null;
        this.streak = 0; this.total = 0;
        return 'drift';
      }
      return null;
    }
    if (served) {
      this.streak = 0; this.neutralStreak = 0;
      if (this.decayed < this.decayCap) {
        const before = this.total + this.neutralTotal;
        if (this.total > 0) this.total -= 1;
        else if (this.neutralTotal > 0) this.neutralTotal -= 1;
        if (this.total + this.neutralTotal < before) this.decayed += 1;
      }
      return null;
    }
    if (!hasGoal) return null;
    this.neutralStreak += Math.max(1, count); this.neutralTotal += Math.max(1, count);
    const cap = hasOpenDeliverable ? this.neutralCap : this.neutralCapNoDeliverable;
    if (this.neutralStreak >= cap || this.neutralTotal >= cap * 2) {
      if (!this.tryReanchor()) return null; // capped: stays flagged
      this.neutralStreak = 0; this.neutralTotal = 0;
      return 'neutral';
    }
    return null;
  }
}
