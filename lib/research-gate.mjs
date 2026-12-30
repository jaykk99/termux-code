/**
 * Research deliverable gate (live 2026-12-17, search/research.md).
 *
 * The citation gate proved cited URLs were fetched. It did not prove
 * the FILE was sound: that run exited 0 with headings glued to the
 * previous chunk (".../nodejs/LTS## Current LTS Version"), a duplicated
 * conclusion, and contradictory LTS claims (22 vs 24) — unverified.
 *
 * analyzeResearch() checks a saved research file against the sources
 * actually fetched this turn:
 *  - no literal chunk seams (glued headings, literal \n);
 *  - no duplicated sections/paragraphs (the appended-conclusion class);
 *  - no internal contradictions: the same labelled fact stated with
 *    two different values (Current LTS Version: 22 vs 24);
 *  - every cited URL was actually fetched (no invented citations);
 *  - key facts (version numbers, dates in labelled claims) appear in
 *    the fetched source text, where source text is available.
 * repairResearch() auto-fixes the mechanical classes (seams, exact
 * duplicate paragraphs/sections). Contradictions and unverified facts
 * are never auto-fixed — the turn loop nudges the model, then ends
 * honestly incomplete instead of exit 0.
 */
import { canonicalizeUrl, quotationIssuesInText } from './citations.mjs';
import { seamIssuesInText, repairSeamsInText } from './chunk-guard.mjs';
import { moneyCrossCheckIssues, placeholderClaims, staleClaimIssues } from './evidence.mjs';

const normBlock = (s) => String(s).toLowerCase().replace(/\s+/g, ' ').trim();

/** Paragraph/section blocks with their first line number. */
function blocksIn(text) {
  const lines = String(text ?? '').split('\n');
  const blocks = [];
  let cur = [];
  let start = 1;
  const flush = () => {
    if (cur.join('').trim()) blocks.push({ text: cur.join('\n'), line: start });
    cur = [];
  };
  lines.forEach((line, i) => {
    if (!line.trim()) { flush(); start = i + 2; return; }
    if (!cur.length) start = i + 1;
    cur.push(line);
  });
  flush();
  return blocks;
}

/** Duplicated headings and duplicated substantive paragraphs. */
export function duplicateSections(text) {
  const issues = [];
  const seenHeading = new Map();
  String(text ?? '').split('\n').forEach((line, i) => {
    const m = /^#{1,6}\s+(.+?)\s*$/.exec(line);
    if (!m) return;
    const key = normBlock(m[1]);
    if (seenHeading.has(key)) {
      issues.push({ kind: 'duplicate-section', line: i + 1, detail: `duplicate section heading "${m[1]}" at line ${i + 1} (first at line ${seenHeading.get(key)})` });
    } else seenHeading.set(key, i + 1);
  });
  const seenBlock = new Map();
  for (const block of blocksIn(text)) {
    const key = normBlock(block.text);
    if (key.length < 80 || key.startsWith('#')) continue;
    if (seenBlock.has(key)) {
      issues.push({ kind: 'duplicate-paragraph', line: block.line, detail: `duplicated paragraph at line ${block.line} (first at line ${seenBlock.get(key)}): "${block.text.trim().slice(0, 80)}..."` });
    } else seenBlock.set(key, block.line);
  }
  return issues;
}

/**
 * Labelled facts: "**Current LTS Version:** Node.js 22.x",
 * "End-of-Life Date: April 2027", "Current LTS is 22".
 * Returns [{label, value, line, tokens}] — tokens are the checkable
 * key facts (numbers, version numbers, month-year dates).
 */
const MONTHS = 'January|February|March|April|May|June|July|August|September|October|November|December';
export function factTokens(value) {
  const dates = [
    ...(value.match(new RegExp(`\\b(?:${MONTHS})\\s+\\d{1,2}(?:st|nd|rd|th)?,?\\s+\\d{4}\\b`, 'g')) || []),
    ...(value.match(new RegExp(`\\b\\d{1,2}(?:st|nd|rd|th)?\\s+(?:${MONTHS})\\s+\\d{4}\\b`, 'g')) || []),
    ...(value.match(/\b\d{4}-\d{2}-\d{2}\b/g) || []),
    ...(value.match(new RegExp(`\\b(?:${MONTHS})\\s+\\d{4}\\b`, 'g')) || []),
  ];
  let rest = value;
  for (const d of dates) rest = rest.replace(d, ' ');
  return [...dates, ...(rest.match(/\b\d+(?:\.\d+){0,3}(?:\.x)?\b/g) || [])];
}

export function labelledFacts(text) {
  const facts = [];
  const lines = String(text ?? '').split('\n');
  const push = (rawLabel, rawValue, lineNo) => {
    const label = normBlock(rawLabel).replace(/^(the|a|an)\s+/, '');
    if (/^(https?|note|notes|references?|sources?|verification|final source urls?|source date|fetched|dated)$/.test(label)) return;
    const value = String(rawValue).replace(/\*\*/g, '').trim();
    if (!value) return;
    facts.push({ label, value, line: lineNo, tokens: factTokens(value) });
  };
  lines.forEach((line, i) => {
    const m = /^\s*(?:[-*]\s*)?\*{0,2}([A-Za-z][A-Za-z0-9 /-]{2,48}?)\*{0,2}\s*:\s*\*{0,2}(.+?)\*{0,2}\s*$/.exec(line);
    if (m) push(m[1], m[2], i + 1);
    // Heading-as-label: "## Current Node.js LTS Version" then the value
    // on the next non-empty line ("**Node.js 22** (codename ...)").
    // Live rerun 2026-12-17: this shape carried a wrong version and a
    // fabricated EOL date straight past the gate, exit 0 verified.
    const h = /^#{2,6}\s+(.+?)\s*$/.exec(line);
    if (h && !/^(sources?|references?|notes?|conclusion|summary|overview|introduction)$/i.test(h[1].trim())) {
      for (let j = i + 1; j < Math.min(lines.length, i + 4); j += 1) {
        if (!lines[j].trim()) continue;
        if (/^#{1,6}\s/.test(lines[j])) break;
        push(h[1], lines[j].replace(/^\s*(?:[-*]\s+)?/, ''), j + 1);
        break;
      }
    }
  });
  // "current/latest LTS version is 24" style claims without a label colon.
  String(text ?? '').split('\n').forEach((line, i) => {
    const m = /\b(current|latest)\s+([A-Za-z][\w ]{0,30}?)\s+(?:version\s+)?is\s+(?:node\.?js\s+)?v?(\d+(?:\.\d+)?)/i.exec(line);
    if (m) facts.push({ label: normBlock(`${m[1]} ${m[2]} version`), value: m[3], line: i + 1, tokens: [m[3]] });
  });
  return facts;
}

/** Same label, different key-fact tokens = internal contradiction. */
export function contradictionsIn(text) {
  // A multi-source ledger repeats labels like "Published" under each source
  // heading with a different, correct date. Compare claims only inside the
  // same heading section, so cross-source dates are not contradictions while
  // a duplicate or conflicting claim within one source still is.
  const sectionByLine = new Map();
  let section = '';
  String(text ?? '').split('\n').forEach((line, i) => {
    const h = /^#{1,6}\s+(.+?)\s*$/.exec(line);
    if (h) section = h[1].trim().toLowerCase();
    sectionByLine.set(i + 1, section);
  });
  const byLabel = new Map();
  for (const fact of labelledFacts(text)) {
    if (!fact.tokens.length) continue;
    const key = fact.tokens.map((t) => t.replace(/\.x$/, '')).sort().join(',');
    const group = `${sectionByLine.get(fact.line) || ''}\u0000${fact.label}`;
    if (!byLabel.has(group)) byLabel.set(group, []);
    byLabel.get(group).push({ ...fact, key });
  }
  const issues = [];
  for (const [group, facts] of byLabel) {
    const label = facts[0].label;
    const distinct = [...new Map(facts.map((f) => [f.key, f])).values()];
    if (distinct.length > 1) {
      issues.push({
        kind: 'contradiction',
        line: distinct[1].line,
        detail: `contradictory "${label}" claims: ${distinct.map((f) => `"${f.value}" (line ${f.line})`).join(' vs ')} — keep only the value the fetched sources support`,
      });
    }
  }
  // A "next/upcoming" version equal to the "current" one, or a current
  // version that also appears as merely expected, is the 22-vs-24 class
  // when labels differ. Flag current-vs-next token collision only when
  // the same number is claimed as both current and next.
  return issues;
}


/** Body with fenced code blocks blanked, line numbers preserved. */
function proseOnly(text) {
  let inFence = false;
  return String(text ?? '').split('\n').map((line) => {
    if (/^\s*```/.test(line)) { inFence = !inFence; return ''; }
    return inFence ? '' : line;
  }).join('\n');
}

const CITATION_TLDS = 'com|org|net|io|dev|app|co|ai|me|info|biz|us|uk|ca|gov|edu|xyz|site|tech|online|blog|news|docs|wiki';

/**
 * URLs cited in a research file, canonicalized. Explicit https URLs,
 * markdown link targets, and scheme-less host/path citations
 * (nodejs.org/en/blog/release/v24.99.0) all count — the scheme-less
 * shape used to slip invented citations straight past the gate.
 * Prose like "Node.js" or a filename like research.md is not a
 * citation: a scheme-less citation needs a real TLD and a path, or
 * to sit alone in a Sources/References list.
 */
export function citedResearchUrls(text) {
  const prose = proseOnly(text);
  const found = [];
  const add = (raw) => {
    const canonical = canonicalizeUrl(String(raw ?? '').replace(/[.,;:!?]+$/, ''));
    if (canonical && !found.includes(canonical)) found.push(canonical);
  };
  for (const m of prose.matchAll(/https?:\/\/[^\s<>"'`\])}]+/gi)) add(m[0]);
  for (const m of prose.matchAll(/\]\(([^)\s]+)\)/g)) {
    if (new RegExp(`^(?:[a-z0-9-]+\\.)+(?:${CITATION_TLDS})(?:\\.[a-z]{2})?(?:\\/|$)`, 'i').test(m[1])) add(m[1]);
  }
  const schemeLess = new RegExp(
    `(?<![\\w@./-])((?:[a-z0-9-]+\\.)+(?:${CITATION_TLDS})(?:\\.[a-z]{2})?\\/[^\\s<>\\"'\`)\\]}]+)`, 'gi');
  for (const m of prose.matchAll(schemeLess)) add(m[1]);
  // Bare host alone in a Sources/References list is a citation too.
  let inSources = false;
  for (const line of prose.split('\n')) {
    const heading = /^#{1,6}\s+(.+?)\s*$/.exec(line);
    if (heading) { inSources = /^(?:sources?|references?|citations?)\b/i.test(heading[1]); continue; }
    if (!inSources) continue;
    const bare = new RegExp(`^\\s*(?:[-*]|\\d+[.)])\\s+((?:[a-z0-9-]+\\.)+(?:${CITATION_TLDS})(?:\\.[a-z]{2})?)\\s*$`, 'i').exec(line);
    if (bare) add(bare[1]);
  }
  return found;
}

/**
 * Codename claims: `codename "Zebra"`, `Codename: Zebra`,
 * `Node.js 24 ("Zebra")`, `v24 Zebra LTS`. Returns
 * [{name, version|null, line}]. Live 2026-12-17 the model invented
 * codenames alongside invented dates; neither was checked.
 */
export function codenameClaims(text) {
  const claims = [];
  const seen = new Set();
  const push = (name, version, line) => {
    if (!name || /^(?:Node|Current|Latest|Active|Maintenance|Long|Term|Support|Version|Release)$/.test(name)) return;
    const key = `${line}:${name.toLowerCase()}`;
    if (seen.has(key)) return;
    seen.add(key);
    claims.push({ name, version: version ? Number(version) : null, line });
  };
  proseOnly(text).split('\n').forEach((line, i) => {
    const versionNear = /\bv?(\d{1,2})(?:\.\d+){0,3}\b/.exec(line)?.[1] ?? null;
    for (const m of line.matchAll(/\bcodename\s*[:=]?\s*["'\u201c]?([A-Z][a-z]{2,})["'\u201d]?/gi)) {
      push(m[1], versionNear, i + 1);
    }
    for (const m of line.matchAll(/["'\u201c]([A-Z][a-z]{2,})["'\u201d]\s*(?:codename|release name)\b/gi)) {
      push(m[1], versionNear, i + 1);
    }
    for (const m of line.matchAll(/\bv?(\d{1,2})(?:\.\d+){0,3}\s+\(?["'\u201c]([A-Z][a-z]{2,})["'\u201d]\)?/g)) {
      push(m[2], m[1], i + 1);
    }
    for (const m of line.matchAll(/\bv(\d{1,2})\s+([A-Z][a-z]{2,})\s+(?:LTS|Active|Maintenance|Current)\b/g)) {
      push(m[2], m[1], i + 1);
    }
    // `22.x (LTS: "Iron")` / `24.x (Current: "Hydrogen")` — live
    // 2026-12-18 both codenames were wrong for the claimed slot and
    // this shape matched no pattern above.
    for (const m of line.matchAll(/\(\s*(?:LTS|Current|Active|Maintenance)\s*:\s*["'\u201c]([A-Z][a-z]{2,})["'\u201d]\s*\)/g)) {
      push(m[1], versionNear, i + 1);
    }
  });
  return claims;
}

/**
 * Full gate. `fetched` = [{url, text}] actually fetched this turn
 * (text may be '' when only the URL was recorded).
 */
export function analyzeResearch(text, { fetched = [], now = Date.now() } = {}) {
  const body = String(text ?? '');
  const issues = [];
  for (const issue of seamIssuesInText(body, 'research.md')) {
    if (['glued-heading', 'literal-newline-seam'].includes(issue.kind)) issues.push(issue);
  }
  issues.push(...duplicateSections(body));
  issues.push(...contradictionsIn(body));
  // Anti-hallucination money/placeholder/stale gate (J 2026-12-17):
  // invented balances/prices/tx, placeholder numbers and stale
  // current claims never verify. Money amounts need the same
  // amount in fetched text from two distinct domains.
  for (const hit of placeholderClaims(body)) {
    issues.push({ kind: 'placeholder-claim', line: hit.line, detail: `placeholder/invented-looking number at line ${hit.line}: "${hit.text}" — replace it with a live fetched value with source+time, label it SIMULATION, or remove it; fake balances/tx/prices never ship` });
  }
  issues.push(...moneyCrossCheckIssues(body, fetched));
  issues.push(...staleClaimIssues(body, fetched, { now }));

  const fetchedCanonical = new Map();
  for (const f of fetched ?? []) {
    const canonical = canonicalizeUrl(f?.url ?? f);
    if (canonical) fetchedCanonical.set(canonical, String(f?.text ?? ''));
  }
  // Citation URLs must be fetched URLs verbatim (canonical form):
  // an invented path on a real domain, scheme-less or not, is a gate
  // failure with the fetched list handed back for repair. Citing
  // from memory with nothing fetched fails the same way.
  for (const cited of citedResearchUrls(body)) {
    if (!fetchedCanonical.has(cited)) {
      const fetchedList = [...fetchedCanonical.keys()];
      issues.push({
        kind: 'unfetched-citation', line: 0,
        detail: `cited URL was never fetched this turn: ${cited} — citation URLs must be fetched URLs verbatim; replace it with one of the fetched sources (${fetchedList.join(', ') || 'none fetched yet — fetch a source first'}) or fetch it before citing it; do not cite from memory`,
      });
    }
  }
  const sourceText = [...fetchedCanonical.values()].join('\n');
  // Fetched URL with no recorded text proves nothing about the
  // claims: every date/version/codename check below needs the
  // fetched text itself. A file with labelled facts or citations
  // and no fetched text is unverified, never verified by URL alone.
  if (!sourceText.trim() && (citedResearchUrls(body).length || labelledFacts(body).some((f) => f.tokens.length))) {
    issues.push({
      kind: 'unverified-fact', line: 0,
      detail: 'no fetched source text is recorded for this file, so its dates, versions and codenames cannot be checked against any source — fetch the cited sources (fetch_url) so their text is on record, then correct every claim to what they state, or mark the claims unverified and remove them',
    });
  }
  if (sourceText.trim()) {
    issues.push(...quotationIssuesInText(body, [...fetchedCanonical.entries()].map(([url, text]) => ({ url, text }))).issues);
    const monthNum = Object.fromEntries(MONTHS.split('|').map((m, i) => [m.toLowerCase(), i + 1]));
    const normDate = (token) => {
      let m = new RegExp(`^(${MONTHS})\\s+(\\d{1,2})(?:st|nd|rd|th)?,?\\s+(\\d{4})$`, 'i').exec(token);
      if (m) return `${m[3]}-${String(monthNum[m[1].toLowerCase()]).padStart(2, '0')}-${String(m[2]).padStart(2, '0')}`;
      m = new RegExp(`^(\\d{1,2})(?:st|nd|rd|th)?\\s+(${MONTHS})\\s+(\\d{4})$`, 'i').exec(token);
      if (m) return `${m[3]}-${String(monthNum[m[2].toLowerCase()]).padStart(2, '0')}-${String(m[1]).padStart(2, '0')}`;
      if (/^\d{4}-\d{2}-\d{2}$/.test(token)) return token;
      m = new RegExp(`^(${MONTHS})\\s+(\\d{4})$`, 'i').exec(token);
      if (m) return `${m[2]}-${String(monthNum[m[1].toLowerCase()]).padStart(2, '0')}`;
      return null;
    };
    const sourceDateOccurrences = [];
    const dateRe = new RegExp(`\\b(?:${MONTHS})\\s+\\d{1,2}(?:st|nd|rd|th)?,?\\s+\\d{4}\\b|\\b\\d{1,2}(?:st|nd|rd|th)?\\s+(?:${MONTHS})\\s+\\d{4}\\b|\\b\\d{4}-\\d{2}-\\d{2}\\b|\\b(?:${MONTHS})\\s+\\d{4}\\b`, 'g');
    for (const m of sourceText.matchAll(dateRe)) {
      const d = normDate(m[0]);
      if (d) sourceDateOccurrences.push({ date: d, index: m.index });
    }
    // Versions the sources tie to LTS/current/active, with context.
    const sourceLtsVersions = new Set();
    for (const m of sourceText.matchAll(/(?<![\d-])v?(\d{1,2})(?:\.\d+){0,3}\b(?![-\d])/g)) {
      const ctx = sourceText.slice(Math.max(0, m.index - 90), m.index + 90);
      if (/\b(?:lts|active|current|latest|maintenance)\b/i.test(ctx)) sourceLtsVersions.add(Number(m[1]));
    }
    const nearKeyword = (token, keywords) => {
      const bare = token.replace(/\.x$/, '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      for (const m of sourceText.matchAll(new RegExp(`(?<![\\d-])v?${bare}\\b`, 'g'))) {
        const ctx = sourceText.slice(Math.max(0, m.index - 160), m.index + 160);
        if (keywords.test(ctx)) return true;
      }
      return false;
    };
    for (const fact of labelledFacts(body)) {
      for (const token of fact.tokens) {
        const date = normDate(token);
        let supported;
        let why = 'does not appear in any fetched source';
        if (date) {
          // A claimed date must be a date the source actually states,
          // in any format. Scattered day/month/year tokens do not count:
          // live rerun claimed EOL "December 7, 2026" (a release date)
          // and passed because 7 and 2026 appeared somewhere.
          const matches = sourceDateOccurrences.filter((o) => o.date === date ||
            (date.length === 7 && o.date.startsWith(date)));
          supported = matches.length > 0;
          if (supported && /\b(?:end of life|eol|expir|maintenance|support ends?)\b/.test(fact.label)) {
            // Explicit end-of-life phrasing near the date itself.
            // A flattened release table puts "EOL" status and
            // last-updated dates in one giant line; sentence context
            // blessed December 7, 2026 (a last-updated date) as an
            // EOL date on the live rerun. The releases page states
            // no EOL date for the current LTS at all — the model
            // must fetch the schedule that does.
            supported = matches.some((o) => /\b(?:end of life|end-of-life|eol|expir\w*|support ends?|maintenance ends?)\b/i
              .test(sourceText.slice(Math.max(0, o.index - 100), o.index + 100)));
          }
          why = 'is not a date any fetched source states for this claim';
        } else if (/\b(?:current|latest|active)\b/.test(fact.label) && /\b(?:version|lts|release)\b/.test(fact.label) && /^\d+(?:\.\d+)?(?:\.x)?$/.test(token)) {
          const claimed = Number(token.split('.')[0]);
          const higher = [...sourceLtsVersions].filter((v) => v > claimed);
          supported = nearKeyword(token, /\b(?:lts|active|current|latest|version)\b/i) && higher.length === 0;
          if (higher.length) why = `is contradicted by fetched sources showing ${Math.max(...higher)} as an LTS/current version`;
          else why = 'is not tied to a current/LTS version in any fetched source';
        } else {
          const words = fact.label.split(' ').filter((w) => w.length > 3 && !/^(current|latest|version|date)$/.test(w));
          supported = words.length
            ? nearKeyword(token, new RegExp(`\\b(?:${words.join('|')})\\b`, 'i'))
            : nearKeyword(token, /./);
          why = 'does not appear with its label context in any fetched source';
        }
        if (!supported) {
          issues.push({ kind: 'unverified-fact', line: fact.line, detail: `key fact "${token}" in "${fact.label}: ${fact.value}" (line ${fact.line}) ${why} — fetch a source that states it or remove/correct the claim` });
        }
      }
    }
    // EOL/until date claims in list lines are not labelled facts
    // ("- v24.24.0 LTS EOL: April 2024", "- v26 (Active LTS):
    // Maintained until April 2025" — live rerun 2026-12-17, a whole
    // invented EOL table). Every such date needs explicit
    // end-of-life context in a fetched source.
    body.split('\n').forEach((line, i) => {
      if (!/\b(?:eol|end[- ]of[- ]life|maintained until|support ends?|maintenance ends?)\b/i.test(line)) return;
      for (const token of factTokens(line)) {
        const date = normDate(token);
        if (!date) continue;
        const matches = sourceDateOccurrences.filter((o) => o.date === date ||
          (date.length === 7 && o.date.startsWith(date)));
        const supported = matches.some((o) => /\b(?:end of life|end-of-life|eol|expir\w*|support ends?|maintenance ends?|\"end\")\b/i
          .test(sourceText.slice(Math.max(0, o.index - 100), o.index + 100)));
        if (!supported && !issues.some((x) => x.line === i + 1 && x.detail.includes(`"${token}"`) && /end-of-life date/.test(x.detail))) {
          issues.push({ kind: 'unverified-fact', line: i + 1, detail: `end-of-life date "${token}" (line ${i + 1}: "${line.trim().slice(0, 90)}") is not stated as an end-of-life date in any fetched source — fetch the schedule page that states it (follow the links on the fetched page) or remove the claim` });
        }
      }
    });
    // Every explicit date claim anywhere in the file — not only
    // labelled/EOL lines — must be a date a fetched source states.
    // Live rerun invented release/support dates in plain prose and
    // list lines. Accessed/generated/report dates are the file's
    // own metadata, not source facts, and stay exempt.
    const seenDateClaims = new Set();
    proseOnly(body).split('\n').forEach((line, i) => {
      if (/\b(?:accessed|retrieved|generated|checked on|as of|report date)\b/i.test(line)) return;
      if (/^\s*(?:[-*]\s*)?\*{0,2}(?:date|generated|accessed|retrieved|source date|fetched|dated)\*{0,2}\s*:/i.test(line)) return;
      const withoutUrls = line.replace(/https?:\/\/\S+/gi, ' ')
        .replace(/\b(?:source date|dated|fetched|published|updated)\s*:?\s*\d{4}-\d{2}-\d{2}\b/gi, ' ');
      for (const token of factTokens(withoutUrls)) {
        const date = normDate(token);
        if (!date) continue;
        const key = `${i + 1}:${date}`;
        if (seenDateClaims.has(key)) continue;
        seenDateClaims.add(key);
        const stated = sourceDateOccurrences.some((o) => o.date === date ||
          (date.length === 7 && o.date.startsWith(date)));
        if (!stated && !issues.some((x) => x.line === i + 1 && x.detail.includes(`"${token}"`))) {
          issues.push({ kind: 'unverified-fact', line: i + 1, detail: `date "${token}" (line ${i + 1}: "${line.trim().slice(0, 90)}") is not a date any fetched source states — fetch a source that states it or remove/correct the claim; do not invent dates` });
        }
      }
    });
    // Codename claims must appear in fetched sources, tied to the
    // claimed version when one is named (a real codename pinned to
    // the wrong version is still invented).
    for (const claim of codenameClaims(body)) {
      const nameRe = new RegExp(`\\b${claim.name}\\b`, 'i');
      let supported = nameRe.test(sourceText);
      if (supported && claim.version !== null) {
        // Nearest version number to a codename occurrence must be the
        // claimed one: a wide context window let "v24 Krypton ... v22"
        // bless Krypton pinned to 22.
        const versions = [...sourceText.matchAll(/(?<![\d-])v?(\d{1,2})(?:\.\d+){0,3}\b/g)]
          .map((m) => ({ version: Number(m[1]), index: m.index }));
        supported = [...sourceText.matchAll(new RegExp(`\\b${claim.name}\\b`, 'gi'))].some((m) => {
          let nearest = null;
          for (const v of versions) {
            const dist = Math.abs(v.index - m.index);
            if (dist <= 100 && (!nearest || dist < nearest.dist)) nearest = { ...v, dist };
          }
          return nearest?.version === claim.version;
        });
      }
      if (!supported) {
        issues.push({ kind: 'unverified-fact', line: claim.line, detail: `codename "${claim.name}"${claim.version !== null ? ` for version ${claim.version}` : ''} (line ${claim.line}) does not appear${claim.version !== null ? ' tied to that version' : ''} in any fetched source — fetch a source that states it or remove the codename; do not invent codenames` });
      }
    }
  }
  const mechanical = issues.filter((i) => ['glued-heading', 'literal-newline-seam', 'duplicate-section', 'duplicate-paragraph'].includes(i.kind));
  return { ok: issues.length === 0, issues, mechanical, substantive: issues.filter((i) => !mechanical.includes(i)), fetchedUrls: [...fetchedCanonical.keys()] };
}

/**
 * Auto-repair the mechanical classes only: split glued headings, turn
 * literal \n seams into newlines, drop exact duplicate paragraphs and
 * a duplicated trailing section (heading + its already-seen blocks).
 * Contradictions/unverified facts are left for the model.
 */
export function repairResearch(text) {
  const repairs = [];
  const seamRepair = repairSeamsInText(String(text ?? ''), 'research.md');
  let body = seamRepair.text;
  repairs.push(...seamRepair.repairs);
  const seen = new Set();
  const kept = [];
  for (const block of blocksIn(body)) {
    const key = normBlock(block.text);
    const isHeading = /^#{1,6}\s/.test(block.text.trim());
    if (key.length >= 80 && !isHeading && seen.has(key)) {
      repairs.push(`duplicated paragraph at line ${block.line} removed`);
      continue;
    }
    if (key.length >= 80 && !isHeading) seen.add(key);
    kept.push(block.text);
  }
  body = kept.join('\n\n');
  // A heading whose following blocks were all duplicates now dangles at
  // the end (the duplicated Conclusion): drop a trailing bare heading
  // that duplicates an earlier heading.
  const lines = body.split('\n');
  const headings = lines.map((l, i) => ({ l, i })).filter(({ l }) => /^#{1,6}\s+/.test(l));
  const seenHeadings = new Set();
  const drop = new Set();
  for (const { l, i } of headings) {
    const key = normBlock(l.replace(/^#{1,6}\s+/, ''));
    if (seenHeadings.has(key)) {
      const rest = lines.slice(i + 1).join('\n').trim();
      if (!rest || rest.length < 200) { drop.add(i); repairs.push(`duplicated trailing section "${l.trim()}" removed`); }
    } else seenHeadings.add(key);
  }
  if (drop.size) body = lines.filter((_, i) => !drop.has(i)).join('\n');
  if (!body.endsWith('\n')) body += '\n';
  return { text: body, repairs };
}

/** What the model is told when the gate fails. Exact locations,
 * plus the fetched source list verbatim for citation repair. */
export function researchGateNudge(analysis, file = 'the research file', fetchedUrls = null) {
  const lines = [`[Research gate] ${file} is not verified yet — fix every item, then finish:`];
  for (const issue of analysis.issues.slice(0, 10)) lines.push(`- ${issue.detail}`);
  const fetched = fetchedUrls?.length ? fetchedUrls : (analysis.fetchedUrls || []);
  if (fetched.length) {
    lines.push(`Fetched sources you may cite verbatim (exact URLs, nothing else): ${fetched.join(', ')}`);
  } else {
    lines.push('No source has been fetched yet: fetch sources first, then cite their exact URLs.');
  }
  lines.push('Replace every invented citation, date and codename with what the fetched sources actually state, or remove the claim. Re-read the file after fixing and confirm no duplicated sections or contradictory claims remain.');
  return lines.join('\n');
}
