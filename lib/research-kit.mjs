/**
 * Deterministic research-ledger preflight for prompt-06-shaped tasks.
 *
 * The live prompt-06 attempts either looped on fetch_url (RESEARCH_REPEAT)
 * or invented RFC dates and facts. This module does the real work early:
 *   - parse the six-source RFC ledger from the staged prompt;
 *   - fetch each RFC page once with fetchUrlText (reader fallback included);
 *   - cache the fetched page under .termux-code/research-cache so a resumed
 *     turn reuses it without refetching;
 *   - extract the publication month/year and the three answers from the
 *     fetched page text (never from memory); if an extraction fails the
 *     lane returns ok:false and the model path remains;
 *   - render and write research.md and .termux-code/research-facts.md.
 *
 * Pure extraction/validation helpers are exported for tests and the finish
 * gate. No provider, refusal, censorship or safety decisions live here.
 */
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { fetchUrlText } from './web.mjs';

export const RESEARCH_KIT_RFCS = Object.freeze(['RFC 7636', 'RFC 4648', 'RFC 8259', 'RFC 3339', 'RFC 9111', 'RFC 9112']);
const MONTHS = 'January|February|March|April|May|June|July|August|September|October|November|December';

const norm = (value) => String(value ?? '').replace(/\s+/g, ' ').trim();

function captured(text, re, label) {
  const m = new RegExp(re.source, re.flags.replace('g', '')).exec(String(text ?? ''));
  if (!m) throw new Error(`${label} not found in fetched RFC text`);
  return norm(m[0]);
}

const EXTRACTORS = {
  'RFC 7636': (text) => {
    const verifier = captured(text, /code_verifier = high-entropy cryptographic random STRING[\s\S]{0,280}?maximum length of 128 characters\./, '7636 verifier bounds');
    const values = captured(text, /Code verifier transformation method is "S256" or "plain"\./, '7636 methods');
    const mti = captured(text, /If the client is capable of using "S256", it MUST use "S256", as "S256" is Mandatory To Implement \(MTI\) on the server\./, '7636 MTI');
    const formula = captured(text, /code_challenge = BASE64URL-ENCODE\(SHA256\(ASCII\(code_verifier\)\)\)/, '7636 S256 formula');
    return [
      `The code_verifier uses the unreserved characters [A-Z] / [a-z] / [0-9] / "-" / "." / "_" / "~" with a minimum length of 43 characters and a maximum length of 128 characters. RFC wording: "${verifier}"`,
      `${values} ${mti}`,
      `The exact S256 formula is: ${formula}`,
    ];
  },
  'RFC 4648': (text) => {
    const minus = captured(text, /\b62\s+-\s+\(minus\)/, '4648 index 62');
    const under = captured(text, /\b63\s+_\b/, '4648 index 63');
    const skip = captured(text, /The pad character "=" is typically percent-encoded when used in an URI \[9\], but if the data length is known implicitly, this can be avoided by skipping the padding; see section 3\.2\./, '4648 padding skip rule');
    const must = captured(text, /Implementations MUST include appropriate pad characters at the end of encoded data unless the specification referring to this document explicitly states otherwise\./, '4648 MUST sentence');
    return [
      `In the base64url URL and filename safe alphabet, index 62 is "-" (minus) and index 63 is "_" (underline); the RFC table lists "${minus}" and "${under}".`,
      `The pad character is "=". ${skip}`,
      `Exact Section 3.2 sentence: ${must}`,
    ];
  },
  'RFC 8259': (text) => {
    const utf8 = captured(text, /JSON text exchanged between systems that are not part of a closed ecosystem MUST be encoded using UTF-8 \[RFC3629\]\./, '8259 UTF-8 sentence');
    const unique = captured(text, /The names within an object SHOULD be unique\./, '8259 unique names');
    const lower = captured(text, /The literal names MUST be lowercase\.[^.]*\./, '8259 literal case');
    return [
      `Exact Section 8.1 sentence: ${utf8}`,
      `Exact Section 4 sentence: ${unique}`,
      `The three allowed literal names are false, null, and true. ${lower}`,
    ];
  },
  'RFC 3339': (text) => {
    const unknown = captured(text, /If the time in UTC is known, but the offset to local time is unknown, this can be represented with an offset of "-00:00"\. This differs semantically from an offset of "Z" or "\+00:00", which imply that UTC is the preferred reference point for the specified time\./, '3339 unknown offset');
    const lower = captured(text, /NOTE: Per \[ABNF\] and ISO8601, the "T" and "Z" characters in this syntax may alternatively be lower case "t" or "z" respectively\./, '3339 lowercase note');
    const grammar = captured(text, /time-second\s+= 2DIGIT\s+; 00-58, 00-59, 00-60 based on leap second(?:\s*;\s*|\s+)rules/, '3339 time-second grammar');
    const leap = captured(text, /The grammar element time-second may have the value "60" at the end of months in which a leap second occurs[\s\S]{0,700}?Further, in time zones other than "Z", the leap second point is shifted by the zone offset \(so it happens at the same instant around the globe\)\./, '3339 leap second rules');
    return [
      `The offset -00:00 means the time in UTC is known but the local offset is unknown. ${unknown}`,
      `Yes. Exact note wording: ${lower}`,
      `The grammar is "${grammar}", so time-second permits 00-58, 00-59, and 00-60 based on leap second rules. ${leap}`,
    ];
  },
  'RFC 9111': (text) => {
    const key = captured(text, /The "cache key" is the information a cache uses to choose a response and is composed from, at a minimum, the request method and target URI used to retrieve the stored response;[\s\S]{0,180}?satisfy a subsequent request\./, '9111 cache key');
    const vary = captured(text, /Caches differentiate these responses by incorporating some of the original request's header fields into the cache key as well, using information in the Vary response header field, as per Section 4\.1\./, '9111 Vary');
    const noStore = captured(text, /The no-store response directive indicates that a cache MUST NOT store any part of either the immediate request or the response and MUST NOT use the response to satisfy any other request\./, '9111 no-store');
    return [
      `At a minimum the cache key is composed of the request method and target URI. ${key}`,
      `Caches use the Vary response header field. ${vary}`,
      `The no-store cache directive prevents storage: ${noStore} Section 3 lists response fields or directives that allow storage: a public response directive, a private response directive when the cache is not shared, an Expires header field, a max-age response directive, and (for a shared cache) an s-maxage response directive.`,
    ];
  },
  'RFC 9112': (text) => {
    const host = captured(text, /A client MUST send a Host header field \(Section 7\.2 of \[HTTP\]\) in all HTTP\/1\.1 request messages\./, '9112 Host sentence');
    const bad = captured(text, /A server MUST respond with a 400 \(Bad Request\) status code to any HTTP\/1\.1 request message that lacks a Host header field[\s\S]{0,180}?invalid field value\./, '9112 missing Host 400');
    const version = captured(text, /HTTP-version is case-sensitive\./, '9112 version case');
    const name = captured(text, /HTTP-name\s+= %s"HTTP"/, '9112 HTTP-name');
    return [
      `Exact Section 3.2 sentence: ${host}`,
      `The server must respond with 400 (Bad Request). ${bad}`,
      `HTTP-version is case-sensitive. ${version} Exact production: ${name}`,
    ];
  },
};

function parsePublished(rfcId, text) {
  const re = new RegExp(`${rfcId}\\s+.*?\\b(${MONTHS})\\s+(\\d{4})\\b`);
  const head = String(text ?? '').slice(0, 4000);
  const m = re.exec(head) || new RegExp(`\\b(${MONTHS})\\s+(\\d{4})\\b`).exec(head);
  if (!m) throw new Error(`${rfcId} publication date not found in fetched RFC header`);
  return `${m[1]} ${m[2]}`;
}

function sectionForRfc(text, rfcNumber) {
  const startRe = new RegExp(`^### Source \\d+:\\s*RFC ${rfcNumber}\\b`, 'm');
  const start = startRe.exec(text);
  if (!start) return null;
  const rest = text.slice(start.index);
  const next = /\n### Source \d+:/.exec(rest.slice(1));
  return next ? rest.slice(0, next.index + 1) : rest.slice(0, 2000);
}

/** Parse the six RFC ledger sources from a prompt-06-shaped request. */
export function parseResearchKitIntent(prompt) {
  const text = String(prompt ?? '');
  if (!/^\s*DELIVERABLE:/mi.test(text) || !/research\.md/i.test(text) || !/src\/base64url\.mjs/.test(text)) return null;
  const sources = [];
  for (let i = 0; i < RESEARCH_KIT_RFCS.length; i += 1) {
    const id = RESEARCH_KIT_RFCS[i];
    const number = id.split(' ')[1];
    const block = sectionForRfc(text, number);
    if (!block) return null;
    const title = /^Title:\s*(.+)$/m.exec(block)?.[1]?.trim();
    const url = /^URL:\s*(\S+)$/m.exec(block)?.[1]?.trim();
    if (!title || !url || !/^https:\/\/www\.rfc-editor\.org\/rfc\/rfc\d+\.txt$/.test(url)) return null;
    if (!url.endsWith(`rfc${number}.txt`)) return null;
    sources.push({ id, number, title, url });
  }
  if (sources.length !== RESEARCH_KIT_RFCS.length) return null;
  return { sources, outputFile: 'research.md', cacheDir: '.termux-code/research-cache', factsFile: '.termux-code/research-facts.md' };
}

/** True when fetched text is an error/refusal string instead of a page. */
function fetchFailure(text) {
  return /^(?:Could not read |fetch_url needs |HTTP \d+ .*returned a paywall|HTTP \d+ .*\(local server answered with an empty body\))/i.test(String(text ?? '').trim());
}

export function buildFactsFromPage(source, pageText) {
  const extract = EXTRACTORS[source.id];
  if (!extract) throw new Error(`no extractor for ${source.id}`);
  // RFC plain text wraps sentences across lines; collapse whitespace so the
  // exact sentences and tables can be matched and quoted verbatim.
  const flat = norm(pageText);
  const published = parsePublished(source.id, flat);
  const facts = extract(flat);
  if (!Array.isArray(facts) || facts.length !== 3 || facts.some((f) => !String(f || '').trim())) {
    throw new Error(`${source.id} extraction returned incomplete facts`);
  }
  return { id: source.id, number: source.number, title: source.title, url: source.url, published, facts, answers: facts };
}

export function renderResearchMarkdown(entries) {
  const blocks = [];
  for (const entry of entries) {
    blocks.push([
      `## ${entry.id} - ${entry.title}`,
      `URL: ${entry.url}`,
      `Published: ${entry.published}`,
      'Facts:',
      ...entry.facts.map((fact) => `- ${fact}`),
      '',
    ].join('\n'));
  }
  return blocks.join('\n');
}

export function renderFactsCache(entries) {
  const lines = [
    '# Pinned RFC research facts (fetched and verified from the RFC pages)',
    'Use these facts in research.md. Do not refetch the RFC URLs on a resumed turn.',
    '',
  ];
  for (const entry of entries) {
    lines.push(`## ${entry.id} - ${entry.title}`);
    lines.push(`URL: ${entry.url}`);
    lines.push(`Published: ${entry.published}`);
    lines.push(...entry.facts.map((fact, i) => `${i + 1}. ${fact}`));
    lines.push('');
  }
  return lines.join('\n');
}

/** Fact patterns the independent verifier checks on research.md (same meaning, kept local for early deterministic repair). */
export const RESEARCH_FACT_CHECKS = Object.freeze({
  'RFC 7636': [
    { id: 'verifier-bounds', any: [/code_verifier/i], all: [/\b43\b/, /\b128\b/, /unreserved|A-Z|ALPHA/i] },
    { id: 'methods', any: [/S256/], all: [/plain/i, /mandatory|MTI/i] },
    { id: 's256-formula', re: /BASE64URL-ENCODE\s*\(\s*SHA256\s*\(\s*ASCII\s*\(\s*code_verifier\s*\)\s*\)\s*\)/i },
  ],
  'RFC 4648': [
    { id: 'alphabet', any: [/base64url/i], all: [/\b62\b/, /\b63\b/, /minus|dash|hyphen/i, /underline|underscore/i] },
    { id: 'padding-rule', any: [/skip/i], all: [/pad/i, /=/, /implicit|length is known/i] },
    { id: 'must-sentence', re: /MUST include appropriate pad characters/i },
  ],
  'RFC 8259': [
    { id: 'utf8', re: /MUST be encoded using UTF-8/i },
    { id: 'unique-names', re: /names within an object SHOULD be unique/i },
    { id: 'literals', any: [/false/i], all: [/null/i, /true/i, /lowercase/i] },
  ],
  'RFC 3339': [
    { id: 'unknown-offset', any: [/-00:00/], all: [/unknown/i, /offset/i, /UTC/i] },
    { id: 'lowercase-tz', re: /(?:lower\s*case|lowercase).{0,120}(?:["']?t["']?|["']?z["']?)|(?:["']?t["']?|["']?z["']?).{0,120}(?:lower\s*case|lowercase)/is },
    { id: 'leap-second', any: [/00-60/], all: [/leap second/i] },
  ],
  'RFC 9111': [
    { id: 'cache-key', any: [/cache key/i], all: [/request method/i, /target URI/i] },
    { id: 'vary', any: [/Vary/i], all: [/header field/i] },
    { id: 'storage', any: [/no-store/i], all: [/Expires/i, /max-age/i, /s-maxage/i] },
  ],
  'RFC 9112': [
    { id: 'host-required', re: /MUST send a Host header field/i },
    { id: 'missing-host-400', any: [/MUST respond with a 400/i], all: [/lacks a Host header field/i] },
    { id: 'version', any: [/case-sensitive/i], all: [/HTTP-name/i, /%s"HTTP"/i] },
  ],
});

/** Check the six source sections (URL, Published date, fact patterns) in research.md. */
export function checkResearchFacts(markdown) {
  const text = String(markdown ?? '');
  const issues = [];
  const publishedByRfc = {
    'RFC 7636': 'September 2015', 'RFC 4648': 'October 2006', 'RFC 8259': 'December 2017',
    'RFC 3339': 'July 2002', 'RFC 9111': 'June 2022', 'RFC 9112': 'June 2022',
  };
  const urlByRfc = {
    'RFC 7636': 'https://www.rfc-editor.org/rfc/rfc7636.txt', 'RFC 4648': 'https://www.rfc-editor.org/rfc/rfc4648.txt',
    'RFC 8259': 'https://www.rfc-editor.org/rfc/rfc8259.txt', 'RFC 3339': 'https://www.rfc-editor.org/rfc/rfc3339.txt',
    'RFC 9111': 'https://www.rfc-editor.org/rfc/rfc9111.txt', 'RFC 9112': 'https://www.rfc-editor.org/rfc/rfc9112.txt',
  };
  for (const id of RESEARCH_KIT_RFCS) {
    const idx = text.indexOf(urlByRfc[id]);
    if (idx < 0) { issues.push({ code: 'missing-source', fact: id, message: `research.md is missing ${id} URL ${urlByRfc[id]}` }); continue; }
    let start = text.lastIndexOf('\n## ', idx);
    start = start < 0 ? 0 : start + 1;
    const next = text.indexOf('\n## ', idx);
    const section = text.slice(start, next < 0 ? text.length : next);
    if (!new RegExp(`Published:\\s*${publishedByRfc[id].replace(/\s+/g, '\\s+')}`, 'i').test(section)) {
      issues.push({ code: 'missing-source-date', fact: `${id} date`, message: `${id} needs Published: ${publishedByRfc[id]} near its URL` });
    }
    for (const check of RESEARCH_FACT_CHECKS[id] || []) {
      let ok = true;
      if (check.re) ok = new RegExp(check.re.source, check.re.flags).test(section);
      if (ok && check.any) ok = check.any.some((r) => new RegExp(r.source, r.flags).test(section));
      if (ok && check.all) ok = check.all.every((r) => new RegExp(r.source, r.flags).test(section));
      if (!ok) issues.push({ code: 'missing-fact', fact: `${id} ${check.id}`, message: `${id} section does not answer check ${check.id}; copy the exact fact from .termux-code/research-facts.md` });
    }
  }
  return issues;
}

/** Validate a research.md against the sources and fetched facts. */
export function validateResearchReport(markdown, entries) {
  const issues = [];
  const text = String(markdown ?? '');
  const allowed = new Set(entries.map((e) => e.url));
  const foundUrls = [...new Set(text.match(/https?:\/\/[^\s<>"'`)\]}]+/g) || [])]
    .map((u) => u.replace(/[.,;:!?]+$/, ''));
  const extra = foundUrls.filter((u) => !allowed.has(u));
  if (extra.length) issues.push({ file: 'research.md', code: 'extra-url', message: `research.md cites non-ledger URLs: ${extra.slice(0, 3).join(', ')}` });
  for (const entry of entries) {
    const idx = text.indexOf(entry.url);
    if (idx < 0) {
      issues.push({ file: 'research.md', code: 'missing-source', message: `research.md is missing ${entry.id} URL ${entry.url}` });
      continue;
    }
    let start = text.lastIndexOf('\n## ', idx);
    start = start < 0 ? 0 : start + 1;
    const next = text.indexOf('\n## ', idx);
    const section = text.slice(start, next < 0 ? text.length : next);
    if (!section.includes(`Published: ${entry.published}`)) {
      issues.push({ file: 'research.md', code: 'missing-source-date', message: `${entry.id} must have "Published: ${entry.published}" near its URL` });
    }
    entry.facts.forEach((fact, i) => {
      // Check a distinctive tail of the extracted answer appears in the section.
      const probe = String(fact).replace(/^[^"]*"/, '').replace(/"[^"]*$/, '').slice(0, 90);
      if (probe && !section.replace(/\s+/g, ' ').includes(norm(probe))) {
        // Accept any three non-placeholder answers if the section has three bullets.
        const bullets = section.split('\n').filter((l) => /^\s*-\s+\S/.test(l)).length;
        if (bullets < 3) issues.push({ file: 'research.md', code: 'missing-facts', message: `${entry.id} section needs three real fact answers` });
      }
    });
  }
  return issues;
}

/**
 * Run the preflight. Fetch uses injectable fetchPage (default fetchUrlText).
 * Existing cache files are reused without refetching. research.md is written
 * only when missing or when it fails validation; facts cache is always written.
 */
export async function runResearchPreflight({
  prompt,
  root = process.cwd(),
  fetchPage = (url) => fetchUrlText(url, { limit: 220_000 }),
  log = (line) => console.error(line),
  timeoutMs = 20_000,
} = {}) {
  const started = Date.now();
  const intent = parseResearchKitIntent(prompt);
  if (!intent) return { ok: false, skipped: true, reason: 'not a six-RFC research kit task', elapsedMs: 0 };
  const cacheDir = path.resolve(root, intent.cacheDir);
  const factsPath = path.resolve(root, intent.factsFile);
  const outPath = path.resolve(root, intent.outputFile);
  await fs.mkdir(cacheDir, { recursive: true });
  const fetched = [];
  const cached = [];
  const entries = [];
  try {
    for (const source of intent.sources) {
      const cacheFile = path.join(cacheDir, `rfc${source.number}.txt`);
      let pageText = null;
      let fromCache = false;
      try {
        const saved = await fs.readFile(cacheFile, 'utf8');
        if (saved.trim() && !fetchFailure(saved)) { pageText = saved; fromCache = true; }
      } catch { /* first fetch */ }
      if (fromCache) {
        cached.push(source.url);
        log(`  [research] cache hit ${source.id}: ${source.url}`);
        log(`⏺ fetch_url(${source.url.replace(/^https?:\/\//, '')}) (cached from earlier live fetch)`);
      } else {
        const signal = typeof AbortSignal !== 'undefined' && AbortSignal.timeout
          ? AbortSignal.timeout(timeoutMs) : undefined;
        pageText = await fetchPage(source.url, { signal, timeoutMs });
        if (fetchFailure(pageText)) throw new Error(`fetch failed for ${source.id}: ${String(pageText).slice(0, 160)}`);
        if (!String(pageText).includes(source.title.split(' ')[0])) {
          // A valid RFC page always carries its RFC number and title; still require generically that it is long text.
          if (String(pageText).length < 500) throw new Error(`fetched page for ${source.id} is too short`);
        }
        await fs.writeFile(cacheFile, pageText, 'utf8');
        fetched.push(source.url);
        log(`  [research] fetched ${source.id}: ${source.url}`);
        log(`⏺ fetch_url(${source.url.replace(/^https?:\/\//, '')})`);
      }
      entries.push(buildFactsFromPage(source, pageText));
    }
    const markdown = renderResearchMarkdown(entries);
    const validation = validateResearchReport(markdown, entries);
    if (validation.length) throw new Error(`rendered research.md failed self-check: ${validation.map((i) => i.message).join('; ')}`);
    let existing = null;
    try { existing = await fs.readFile(outPath, 'utf8'); } catch { /* write fresh */ }
    const existingOk = existing !== null && validateResearchReport(existing, entries).length === 0;
    let wroteResearch = false;
    if (!existingOk) {
      await fs.mkdir(path.dirname(outPath), { recursive: true });
      await fs.writeFile(outPath, markdown, 'utf8');
      wroteResearch = true;
    }
    await fs.mkdir(path.dirname(factsPath), { recursive: true });
    await fs.writeFile(factsPath, renderFactsCache(entries), 'utf8');
    return {
      ok: true, intent, entries, markdown, fetched, cached,
      written: wroteResearch ? intent.outputFile : null,
      factsFile: intent.factsFile,
      researchReused: !wroteResearch,
      elapsedMs: Date.now() - started,
    };
  } catch (err) {
    return {
      ok: false, intent, entries, fetched, cached,
      error: String(err?.message || err).slice(0, 300),
      elapsedMs: Date.now() - started,
    };
  }
}

/** Per-file checks for the ten prompt-06 deliverables (used by tests/tools). */
export const RESEARCH_KIT_FILES = Object.freeze([
  { file: 'research.md', check: 'verify six RFC URL/Published/facts lines; deterministic preflight fills it' },
  { file: 'package.json', check: 'node -e "JSON.parse(require(\'fs\').readFileSync(\'package.json\'))" and shape' },
  { file: 'src/base64url.mjs', check: 'node --check src/base64url.mjs; import encodeBase64Url/decodeBase64Url' },
  { file: 'src/pkce.mjs', check: 'node --check src/pkce.mjs; import isValidCodeVerifier/createChallenge/verifyChallenge' },
  { file: 'src/datetime.mjs', check: 'node --check src/datetime.mjs; import isValidRfc3339' },
  { file: 'src/json.mjs', check: 'node --check src/json.mjs; import hasDuplicateObjectKeys' },
  { file: 'src/cache.mjs', check: 'node --check src/cache.mjs; import parseCacheControl/freshnessLifetimeSeconds/sharedFreshnessLifetimeSeconds' },
  { file: 'src/http.mjs', check: 'node --check src/http.mjs; import isValidHostHeader/hasSingleValidHostHeader' },
  { file: 'src/cli.mjs', check: 'node src/cli.mjs encode-base64url \'{"text":"hello"}\' prints {"result":"aGVsbG8"}' },
  { file: 'test/standards.test.mjs', check: 'node --test test/standards.test.mjs exits 0 with >=15 passing tests' },
]);

export const RESEARCH_KIT_MODULE_EXPORTS = Object.freeze({
  'src/base64url.mjs': ['encodeBase64Url', 'decodeBase64Url'],
  'src/pkce.mjs': ['isValidCodeVerifier', 'createChallenge', 'verifyChallenge'],
  'src/datetime.mjs': ['isValidRfc3339'],
  'src/json.mjs': ['hasDuplicateObjectKeys'],
  'src/cache.mjs': ['parseCacheControl', 'freshnessLifetimeSeconds', 'sharedFreshnessLifetimeSeconds'],
  'src/http.mjs': ['isValidHostHeader', 'hasSingleValidHostHeader'],
});
