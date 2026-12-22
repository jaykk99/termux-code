/**
 * Research before guessing (owner, 2026-12-12: "It made a simulated
 * script instead of searching how to do something first and then
 * making the files. Instead of doing that it just guessed. It can't
 * even get API keys or anything like that to use, like an API key
 * from CoinGecko").
 *
 * The no-simulation gate (lib/no-simulation.mjs) catches the fake
 * output; this module attacks the cause. On a task that integrates
 * an external API/service, the model must search and read the docs
 * before writing integration code, use a keyless tier when one
 * exists, use a key the owner already provided (env/config, by
 * name, never printed), and when a key is genuinely required and
 * missing, name the exact key, service and signup page and stop
 * instead of inventing a key or faking the data. Account signups
 * are never automated.
 *
 * Deterministic half, like no-simulation: prompts carry the rule
 * (lib/agent.mjs), the turn start injects a research note naming
 * the service and its key situation, and the finish gate in
 * bin/termux-code.mjs scans changed files for integration code
 * written with no successful research this turn, and for
 * hardcoded/placeholder API keys, which never finish as done.
 */

import { promises as fs } from 'node:fs';
import path from 'node:path';
import { addedLinesByFile, simulationExemptPath } from './no-simulation.mjs';

/** Nudge cap per turn, like the simulation/citation gates. */
export const MAX_RESEARCH_NUDGES = 2;

/** The rule as the native-tool routes read it (SYSTEM_PROMPT). */
export const RESEARCH_RULE = [
  'Research before you guess:',
  '- On a complex task, or one that integrates an external API, service,',
  '  SDK or library you are not certain about, search first: web_search',
  '  for the official docs, fetch_url the docs page itself (snippets are',
  '  not research), and verify every claim the code depends on —',
  '  endpoint, parameters, response shape, auth — against the docs, with',
  '  a second source when the first is a blog or forum post, and a',
  '  second independent fetched source for every money fact',
  '  (price, balance, fee, payout). Primary sources first: official',
  '  docs, release pages, explorers, APIs. Search snippets are leads,',
  '  never facts; web_search reads the top pages in full, and every',
  '  claim that comes from the web must carry its source URL and the',
  '  source date (or fetched date when the page states none). Never',
  '  state a fact the fetched pages do not say. When the user asks how',
  '  you know, quote the exact excerpt from the fetched page next to',
  '  its URL and date. If every route is blocked/paywalled/empty, say',
  '  plainly that nothing good was found and keep the failure trail.',
  '  Numbers/dates/prices come only from fetched or live data, with',
  '  source + fetch time, and stale dates are refetched or dropped. If sources',
  '  contradict, say so and prefer the official docs. Then write the',
  '  files from what the docs actually say. Guessing endpoints,',
  '  parameters or response shapes and faking around the gap is how',
  '  simulated scripts happen; searching is the fix.',
  '- Plan every part of a multi-part task in todo_write, research the',
  '  parts you do not know, and finish each part. A dropped part is',
  '  not done.',
  '- API keys: check for a keyless/public tier first and use it. If a',
  '  key is needed, check the environment and config for one the owner',
  '  already provided (reference it by env var name in code, never',
  '  print or hardcode the value; test presence with',
  '  `test -n "$NAME" && echo set`, never `echo $NAME`). Never invent a key, never hardcode',
  '  a placeholder key, and never create accounts to get one. If a key',
  '  is genuinely required and none exists, say exactly which key, for',
  '  which service, and the exact signup page, then stop there.',
].join('\n');

/** The same rule, short enough for the text-protocol routes. */
export const RESEARCH_RULE_SHORT =
  'Research first on complex/API/build tasks: search how best done, primary sources, fetch not snippets (leads); claims need URL+date, quote on ask, say if none; numbers fetched/live, money 2nd source, cross-check claims code depends on, never guess endpoints; ' +
  'build best version, test it, self-review. Missing file: create honest starter. Keys keyless first, never fake.';

/**
 * Services the CLI knows by name, so the turn-start note can state
 * the key situation instead of leaving the model to guess it.
 * Signup/docs URLs verified live 2026-12-12. `keyless` is the
 * public tier description, or null when a key is required.
 * Env names are checked for presence only; values are never read
 * into a message.
 */
export const KNOWN_SERVICES = Object.freeze([
  {
    id: 'coingecko',
    name: 'CoinGecko',
    match: /coingecko/i,
    keyless: 'the public API works keyless at a low rate limit (a free Demo key raises it)',
    env: ['COINGECKO_API_KEY', 'COINGECKO_DEMO_API_KEY'],
    signup: 'https://data.coingecko.com/en/api',
    docs: 'https://docs.coingecko.com/reference/simple-price',
    authNote: 'send a Demo key as the x-cg-demo-api-key header',
  },
  {
    id: 'coinbase',
    name: 'Coinbase',
    match: /coinbase/i,
    keyless: 'public price endpoints work keyless',
    env: ['COINBASE_API_KEY'],
    signup: null,
    docs: null,
    authNote: null,
  },
  {
    id: 'openweather',
    name: 'OpenWeatherMap',
    match: /openweather/i,
    keyless: null,
    env: ['OPENWEATHER_API_KEY', 'OPENWEATHERMAP_API_KEY'],
    signup: 'https://home.openweathermap.org/users/sign_up',
    docs: null,
    authNote: 'send the key as the appid query parameter',
  },
  {
    id: 'alphavantage',
    name: 'Alpha Vantage',
    match: /alpha\s*vantage/i,
    keyless: null,
    env: ['ALPHAVANTAGE_API_KEY', 'ALPHA_VANTAGE_API_KEY'],
    signup: 'https://www.alphavantage.co/support/#api-key',
    docs: null,
    authNote: 'send the key as the apikey query parameter',
  },
]);

const IMPLEMENT_VERB =
  /\b(?:build|create|make|write|add|implement|integrate|connect|wire|use|using|call|fetch|get|pull|code|script|app|program|tool|tracker|dashboard|bot)\b/i;
const INTEGRATION_WORD = /\b(?:api|sdk|webhook|oauth|endpoint|api[-\s]?key)\b/i;

/** The known service a prompt names, or null. */
export function detectService(prompt) {
  const text = String(prompt ?? '');
  return KNOWN_SERVICES.find((s) => s.match.test(text)) || null;
}

/**
 * Does this prompt need research before code? True when it asks to
 * build/use something against an external API/service: a known
 * service named with an implementation verb or API word, or a
 * generic API/SDK/webhook integration with an implementation verb.
 * Plain local tasks ("fix the parser", "build a todo app", "create
 * price.js that reports the current BTC price" with no service or
 * API named) do not trip it: current-facts search-first already
 * covers those, and a false gate teaches the model to ignore it.
 *
 * @returns {{needed:boolean, service:object|null, topic:string}}
 */
export function researchNeed(prompt) {
  const text = String(prompt ?? '');
  const service = detectService(text);
  if (service && (IMPLEMENT_VERB.test(text) || INTEGRATION_WORD.test(text))) {
    return { needed: true, service, topic: `${service.name} API` };
  }
  if (INTEGRATION_WORD.test(text) && IMPLEMENT_VERB.test(text)) {
    return { needed: true, service: null, topic: 'the external API/service' };
  }
  return { needed: false, service: null, topic: '' };
}

/**
 * Which of a service's env var names are set (presence only, the
 * value is never returned or printed). `env` is injectable for
 * tests; config objects with the same names count too.
 */
export function presentKeyNames(service, env = process.env, config = null) {
  if (!service) return [];
  return service.env.filter((name) => {
    const fromEnv = env?.[name];
    if (typeof fromEnv === 'string' && fromEnv.trim()) return true;
    const fromConfig = config?.[name];
    return typeof fromConfig === 'string' && fromConfig.trim().length > 0;
  });
}

/**
 * The exact missing-key message: which key, which service, the
 * exact signup page, and where to put it. This is the deliverable
 * when a key is required and none exists — never a fake key, never
 * an automated signup.
 */
export function missingKeyMessage(service) {
  if (!service) {
    return 'A key is required for this service and none is set. Name the exact key and the service signup page from the docs you fetched, then stop; do not invent a key.';
  }
  const envName = service.env[0];
  const lines = [
    `Missing API key: ${service.name} requires a key and ${service.env.join(' / ')} is not set.`,
  ];
  if (service.signup) lines.push(`Get a free key at ${service.signup}, then set ${envName} in the environment and re-run.`);
  else lines.push(`Set ${envName} in the environment and re-run.`);
  lines.push('Do not invent or hardcode a key, and do not create an account to get one.');
  return lines.join('\n');
}

/**
 * Turn-start research note for an integration task, or null when
 * the prompt needs no research. Names what to look up and states
 * the key situation up front (keyless tier, env key present by
 * name, or the exact missing-key message), so the model starts
 * from facts instead of guessing.
 */
export function researchNote(prompt, env = process.env, config = null) {
  const need = researchNeed(prompt);
  if (!need.needed) return null;
  const lines = [
    `[Research first] This task integrates ${need.topic}. Before writing files: web_search for the official docs, fetch_url the docs page, then write the code from what the docs say. Do not guess endpoints, parameters or response shapes.`,
  ];
  const { service } = need;
  if (service) {
    if (service.docs) lines.push(`Docs: ${service.docs}`);
    const present = presentKeyNames(service, env, config);
    if (service.keyless) {
      lines.push(`API key: ${service.keyless}. Use the keyless tier first${present.length ? `; ${present.join(', ')} is set if you need the higher limit (reference it by name, never print it)` : ''}.`);
    } else if (present.length) {
      lines.push(`API key: ${present.join(', ')} is set. Reference it by env var name in code; never print or hardcode the value.${service.authNote ? ` ${service.authNote}.` : ''}`);
    } else {
      lines.push(missingKeyMessage(service));
      lines.push('Write the code to read the key from the environment and fail with that message when it is absent; do not fake the data to look finished.');
    }
  } else {
    lines.push('API key: check the docs for a keyless/public tier first. If a key is required, check the environment/config for one already provided and reference it by name; never invent or hardcode a key. If none exists, name the exact key, service and signup page from the docs, then stop.');
  }
  lines.push('Plan every part in todo_write, research the parts you do not know, and finish each part.');
  return lines.join('\n');
}

/**
 * Integration / key markers in changed code. Kinds:
 * - 'integration': an external URL literal, an env API-key
 *   reference, or an auth header — code that talks to a service.
 * - 'placeholder-key': a key literal that is plainly fake
 *   (your_api_key, xxx, demo, ...). Never finishes as done.
 * - 'hardcoded-key': a real-looking key literal in source. Move
 *   it to the environment; the value is redacted in findings so
 *   it never lands in a nudge, log or summary.
 */
const PLACEHOLDER_VALUE =
  /^(?:your|my|the|a|an)?[-_ ]?(?:api[-_ ]?key|key|token|secret|demo|test|example|placeholder|xxx+|insert|replace|change|todo|none|null|undefined)/i;
const KEY_LITERAL =
  /\b(api[_-]?key|apikey|access[_-]?token|secret[_-]?key|auth[_-]?token)\b\s*[:=]\s*(['"`])([^'"`]*)\2/i;
const KEY_QUERY = /[?&](api[_-]?key|apikey|appid)=([A-Za-z0-9][A-Za-z0-9_-]*)/i;
const EXTERNAL_URL = /https?:\/\/(?!localhost\b|127\.|0\.0\.0\.0|example\.(?:com|org|net)\b|\[::1\])[A-Za-z0-9.-]+\.[A-Za-z]{2,}(?::\d+)?(?:\/[^\s'"`)]*)?/i;
const ENV_KEY_REF = /\b(?:process\.env|os\.environ(?:\.get)?|getenv|ENV)\b[^\n]{0,40}\b[A-Z][A-Z0-9_]*(?:API_KEY|_KEY|_TOKEN|_SECRET)\b/;
const AUTH_HEADER = /\b(?:authorization|x-api-key|x-cg-(?:demo|pro)-api-key)\b\s*[:=]/i;
const COMMENT_LINE = /^\s*(?:\/\/|#|\/\*|\*|<!--)/;

function redactKeyLine(text) {
  return String(text)
    .replace(KEY_LITERAL, (m, name, quote) => `${name} = ${quote}***${quote}`)
    .replace(KEY_QUERY, (m, name) => `?${name}=***`)
    .trim()
    .slice(0, 120);
}

/** Markers in explicit lines ([{ line, text }]) for one file. */
export function findResearchMarkersInLines(lines, filePath = '') {
  if (simulationExemptPath(filePath)) return [];
  const found = [];
  const seen = new Set();
  const push = (kind, line, text) => {
    if (seen.has(kind)) return;
    seen.add(kind);
    found.push({ kind, line, text: redactKeyLine(text) });
  };
  for (const { line, text } of lines || []) {
    const raw = String(text ?? '');
    if (COMMENT_LINE.test(raw)) continue;
    const keyLiteral = KEY_LITERAL.exec(raw);
    if (keyLiteral && !/process\.env|os\.environ|getenv/.test(raw)) {
      const value = keyLiteral[3].trim();
      if (!value || PLACEHOLDER_VALUE.test(value) || value.length < 8) {
        push('placeholder-key', line, raw);
      } else if (!value.includes('${')) {
        push('hardcoded-key', line, raw);
      }
    }
    const keyQuery = KEY_QUERY.exec(raw);
    if (keyQuery && !raw.includes('${')) {
      const value = keyQuery[2];
      if (PLACEHOLDER_VALUE.test(value) || value.length < 8) push('placeholder-key', line, raw);
      else push('hardcoded-key', line, raw);
    }
    if (EXTERNAL_URL.test(raw) || ENV_KEY_REF.test(raw) || AUTH_HEADER.test(raw)) {
      push('integration', line, raw);
    }
  }
  return found;
}

/** Markers in one file's content. */
export function findResearchMarkers(content, filePath = '') {
  const text = String(content ?? '');
  if (!text) return [];
  return findResearchMarkersInLines(
    text.split(/\r?\n/).map((lineText, i) => ({ line: i + 1, text: lineText })),
    filePath,
  );
}

const SCAN_MAX_FILES = 40;
const SCAN_MAX_BYTES = 200_000;
const BINARY_EXT = /\.(?:png|jpe?g|gif|webp|ico|pdf|zip|gz|tar|mp[34]|wav|ogg|woff2?|ttf|otf|eot|bin|exe|so|dylib|db|sqlite3?)$/i;

/**
 * Scan the files a turn changed, same evidence rules as the
 * no-simulation scan: in a git repo only lines the turn added
 * count (editing a file that already integrated a service is not
 * new guessing); untracked/outside-git files scan whole.
 * Returns [{ path, kind, line, text }] with key values redacted.
 */
export async function scanChangedFilesForResearch(root, files) {
  const findings = [];
  const list = [...new Set((files || []).map((f) => String(f ?? '').trim()).filter(Boolean))]
    .slice(0, SCAN_MAX_FILES);
  const scannable = list.filter((f) => !simulationExemptPath(f) && !BINARY_EXT.test(f));
  const added = scannable.length ? await addedLinesByFile(root, scannable) : null;
  for (const file of scannable) {
    let hits;
    if (added?.has(file)) {
      hits = findResearchMarkersInLines(added.get(file), file);
    } else {
      let content;
      try {
        const abs = path.isAbsolute(file) ? file : path.join(root || '.', file);
        const stat = await fs.stat(abs);
        if (!stat.isFile() || stat.size > SCAN_MAX_BYTES) continue;
        content = await fs.readFile(abs, 'utf8');
      } catch {
        continue;
      }
      hits = findResearchMarkers(content, file);
    }
    for (const hit of hits) {
      findings.push({ path: file, ...hit });
      if (findings.length >= 8) return findings;
    }
  }
  return findings;
}

/**
 * The finish-gate nudge. `findings` are scan results, `need` is
 * researchNeed(prompt), `researched` says whether successful
 * search+fetch evidence exists this turn. Fake/hardcoded keys are
 * named first: they never finish as done, researched or not.
 */
export function researchNudge(findings, need, { researched = false, attempt = 1, max = MAX_RESEARCH_NUDGES } = {}) {
  const list = findings || [];
  const fakeKeys = list.filter((f) => f.kind !== 'integration');
  const lines = [`[Research first] (attempt ${attempt} of ${max})`];
  if (fakeKeys.length) {
    lines.push('Changed files carry API keys in source:');
    for (const f of fakeKeys) lines.push(`- ${f.path}:${f.line} (${f.kind}): ${f.text}`);
    lines.push(
      'Remove the key literal. Use the keyless/public tier if one exists, or read the key from the environment by name ' +
      '(never print or hardcode the value). Never invent a key. If a key is required and none is set, ' +
      (need?.service ? `report this and stop:\n${missingKeyMessage(need.service)}` : 'name the exact key, service and signup page from the docs, then stop.'),
    );
  }
  if (!researched && list.some((f) => f.kind === 'integration')) {
    lines.push(
      `This task integrates ${need?.topic || 'an external API/service'} and the changed files talk to it, but no successful web_search + fetch_url research happened this turn. ` +
      'Search for the official docs now, fetch_url the docs page, and fix the code to match what the docs actually say (endpoints, parameters, auth, response shape), then run it and report the real output. ' +
      'If search/fetch keeps failing, say so plainly and name what blocked it instead of guessing.',
    );
  }
  return lines.join('\n');
}
