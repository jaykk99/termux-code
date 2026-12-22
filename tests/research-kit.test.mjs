import { test } from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  parseResearchKitIntent, runResearchPreflight, buildFactsFromPage,
  validateResearchReport, checkResearchFacts,
} from '../lib/research-kit.mjs';
import { outlineFirstStepPlan } from '../lib/big-prompt-contract.mjs';
import { checkFinishDeliverables } from '../lib/finish-checks.mjs';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const PROMPT = path.join(ROOT, 'benchmarks', 'big-prompts', 'prompts', '06-research-coding-kit.txt');

// Minimal RFC-shaped plain-text pages carrying the exact sentences the live
// pages carry. Used only to exercise the deterministic fetch/extract/cache
// path without the network.
const PAGES = {
  7636: `RFC 7636 OAUTH PKCE September 2015
code_verifier = high-entropy cryptographic random STRING using the unreserved characters [A-Z] / [a-z] / [0-9] / "-" / "." / "_" / "~" from Section 2.3 of [RFC3986], with a minimum length of 43 characters and a maximum length of 128 characters.
Code verifier transformation method is "S256" or "plain".
If the client is capable of using "S256", it MUST use "S256", as "S256" is Mandatory To Implement (MTI) on the server.
code_challenge = BASE64URL-ENCODE(SHA256(ASCII(code_verifier)))`,
  4648: `RFC 4648 Base-N Encodings October 2006
62 - (minus)
63 _
The pad character "=" is typically percent-encoded when used in an URI [9], but if the data length is known implicitly, this can be avoided by skipping the padding; see section 3.2.
Implementations MUST include appropriate pad characters at the end of encoded data unless the specification referring to this document explicitly states otherwise.`,
  8259: `RFC 8259 JSON December 2017
JSON text exchanged between systems that are not part of a closed ecosystem MUST be encoded using UTF-8 [RFC3629].
The names within an object SHOULD be unique.
The literal names MUST be lowercase. No other literal names are allowed.`,
  3339: `RFC 3339 Date and Time on the Internet: Timestamps July 2002
If the time in UTC is known, but the offset to local time is unknown, this can be represented with an offset of "-00:00". This differs semantically from an offset of "Z" or "+00:00", which imply that UTC is the preferred reference point for the specified time.
NOTE: Per [ABNF] and ISO8601, the "T" and "Z" characters in this syntax may alternatively be lower case "t" or "z" respectively.
time-second = 2DIGIT ; 00-58, 00-59, 00-60 based on leap second rules
The grammar element time-second may have the value "60" at the end of months in which a leap second occurs -- to date: June (XXXX-06-30T23:59:60Z) or December (XXXX-12-31T23:59:60Z); see Appendix D for a table of leap seconds. Further, in time zones other than "Z", the leap second point is shifted by the zone offset (so it happens at the same instant around the globe).`,
  9111: `RFC 9111 HTTP Caching June 2022
The "cache key" is the information a cache uses to choose a response and is composed from, at a minimum, the request method and target URI used to retrieve the stored response; the method determines under which circumstances that response can be used to satisfy a subsequent request.
Caches differentiate these responses by incorporating some of the original request's header fields into the cache key as well, using information in the Vary response header field, as per Section 4.1.
The no-store response directive indicates that a cache MUST NOT store any part of either the immediate request or the response and MUST NOT use the response to satisfy any other request.`,
  9112: `RFC 9112 HTTP/1.1 June 2022
A client MUST send a Host header field (Section 7.2 of [HTTP]) in all HTTP/1.1 request messages.
A server MUST respond with a 400 (Bad Request) status code to any HTTP/1.1 request message that lacks a Host header field and to any request message that contains more than one Host header field line or a Host header field with an invalid field value.
HTTP-version is case-sensitive.
HTTP-name = %s"HTTP"`,
};

test('parseResearchKitIntent reads the six RFC ledger sources and stays null for other prompts', async () => {
  const prompt = await fs.readFile(PROMPT, 'utf8');
  const intent = parseResearchKitIntent(prompt);
  assert.ok(intent);
  assert.deepEqual(intent.sources.map((s) => s.id), ['RFC 7636', 'RFC 4648', 'RFC 8259', 'RFC 3339', 'RFC 9111', 'RFC 9112']);
  assert.equal(intent.sources[0].url, 'https://www.rfc-editor.org/rfc/rfc7636.txt');
  assert.equal(parseResearchKitIntent('DELIVERABLE: Write research.md.\nNo ledger.'), null);
});

test('preflight fetches once, extracts exact facts, writes research.md and facts cache, then reuses cache on resume', async () => {
  const prompt = await fs.readFile(PROMPT, 'utf8');
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'tc-rk-'));
  try {
    const calls = [];
    const logs = [];
    const fetchPage = async (url) => {
      calls.push(url);
      const n = /rfc(\d+)\.txt$/.exec(url)[1];
      return PAGES[n];
    };
    const first = await runResearchPreflight({ prompt, root, fetchPage, log: (l) => logs.push(l) });
    assert.equal(first.ok, true, first.error);
    assert.equal(first.fetched.length, 6);
    assert.equal(first.cached.length, 0);
    assert.equal(first.written, 'research.md');
    assert.equal(calls.length, 6);
    const md = await fs.readFile(path.join(root, 'research.md'), 'utf8');
    assert.ok(md.includes('## RFC 7636'));
    assert.ok(md.includes('Published: September 2015'));
    assert.ok(md.includes('Published: October 2006'));
    assert.ok(md.includes('Published: December 2017'));
    assert.ok(md.includes('Published: July 2002'));
    assert.ok(md.includes('Published: June 2022'));
    assert.match(md, /MUST be encoded using UTF-8/);
    assert.match(md, /MUST include appropriate pad characters/);
    assert.match(md, /HTTP-name = %s"HTTP"/);
    const facts = await fs.readFile(path.join(root, '.termux-code', 'research-facts.md'), 'utf8');
    assert.match(facts, /Pinned RFC research facts/);
    assert.match(facts, /minimum length of 43 characters/);
    assert.equal(validateResearchReport(md, first.entries).length, 0);
    assert.equal(checkResearchFacts(md).length, 0);
    assert.ok(logs.some((l) => /fetch_url\(www\.rfc-editor\.org\/rfc\/rfc7636\.txt\)/.test(l)), logs.join('\n'));

    const second = await runResearchPreflight({
      prompt, root,
      fetchPage: async () => { throw new Error('cache must prevent refetch'); },
      log: () => {},
    });
    assert.equal(second.ok, true, second.error);
    assert.equal(second.fetched.length, 0);
    assert.equal(second.cached.length, 6);
    assert.equal(second.researchReused, true);
    assert.equal(second.written, null);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('preflight refuses to write research.md when the fetched page lacks a required fact', async () => {
  const prompt = await fs.readFile(PROMPT, 'utf8');
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'tc-rk-fail-'));
  try {
    const out = await runResearchPreflight({
      prompt, root, log: () => {},
      fetchPage: async (url) => {
        const n = /rfc(\d+)\.txt$/.exec(url)[1];
        return n === '7636' ? 'RFC 7636 September 2015\nminimal fake page with no facts' : PAGES[n];
      },
    });
    assert.equal(out.ok, false);
    assert.match(out.error, /7636/);
    await assert.rejects(fs.access(path.join(root, 'research.md')));
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('fact validation rejects a wrong RFC date and an invented answer', async () => {
  const prompt = await fs.readFile(PROMPT, 'utf8');
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'tc-rk-bad-'));
  try {
    const intent = parseResearchKitIntent(prompt);
    const entries = intent.sources.map((s) => buildFactsFromPage(s, PAGES[s.number]));
    const md = entries.map((e) => `## ${e.id} - ${e.title}\nURL: ${e.url}\nPublished: ${e.published}\nFacts:\n- ${e.facts[0]}\n- ${e.facts[1]}\n- ${e.facts[2]}\n`).join('\n');
    const wrongDate = md.replace('Published: September 2015', 'Published: October 2015');
    assert.ok(checkResearchFacts(wrongDate).some((i) => i.code === 'missing-source-date'));
    const wrongFact = md.replace(/BASE64URL-ENCODE\(SHA256\(ASCII\(code_verifier\)\)\)/, 'hash(verifier)');
    assert.ok(checkResearchFacts(wrongFact).some((i) => i.code === 'missing-fact' && /s256-formula/.test(i.fact)));
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('prompt 06 plan is an ordered ten-deliverable checklist with per-file verification', async () => {
  const prompt = await fs.readFile(PROMPT, 'utf8');
  const plan = outlineFirstStepPlan(prompt, [], prompt.split('\n'));
  assert.ok(plan.length >= 11, `plan steps ${plan.length}`);
  const ordered = ['research.md', 'package.json', 'src/base64url.mjs', 'src/pkce.mjs', 'src/datetime.mjs', 'src/json.mjs', 'src/cache.mjs', 'src/http.mjs', 'src/cli.mjs', 'test/standards.test.mjs'];
  ordered.forEach((file, i) => {
    assert.match(plan[i], new RegExp(`^Step ${i + 1}/10 ${file.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}:`));
    assert.match(plan[i], /Verify this file passes before moving on/);
  });
  assert.match(plan[0], /research-facts\.md/);
  assert.match(plan[9], /node --test test\/standards\.test\.mjs/);
});

test('finish gate catches a missing module export and a broken CLI smoke output for prompt 06', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'tc-rk-finish-'));
  try {
    const prompt = [
      'URL: https://www.rfc-editor.org/rfc/rfc7636.txt',
      'DELIVERABLE: Write research.md and package.json, write src/base64url.mjs and src/pkce.mjs, write src/datetime.mjs and src/json.mjs, write src/cache.mjs and src/http.mjs, write src/cli.mjs and test/standards.test.mjs.',
      'SUCCESS CHECK: all files exist; npm test exits 0 with at least 15 passing tests.',
    ].join('\n');
    await fs.mkdir(path.join(root, 'src'), { recursive: true });
    await fs.mkdir(path.join(root, 'test'), { recursive: true });
    const intent = parseResearchKitIntent(await fs.readFile(PROMPT, 'utf8'));
    const entries = intent.sources.map((s) => buildFactsFromPage(s, PAGES[s.number]));
    await fs.writeFile(path.join(root, 'research.md'), entries.map((e) => `## ${e.id} - ${e.title}\nURL: ${e.url}\nPublished: ${e.published}\nFacts:\n- ${e.facts[0]}\n- ${e.facts[1]}\n- ${e.facts[2]}\n`).join('\n'));
    await fs.writeFile(path.join(root, 'package.json'), JSON.stringify({ name: 'standards-kit', version: '1.0.0', private: true, type: 'module', scripts: { test: 'node --test test/standards.test.mjs' } }));
    await fs.writeFile(path.join(root, 'src/base64url.mjs'), 'export function encodeBase64Url() { return ""; }\nexport function decodeBase64Url() { return new Uint8Array(); }\n');
    await fs.writeFile(path.join(root, 'src/pkce.mjs'), 'export function isValidCodeVerifier() { return true; }\nexport function createChallenge() { return ""; }\nexport function verifyChallenge() { return true; }\n');
    await fs.writeFile(path.join(root, 'src/datetime.mjs'), 'export function isValidRfc3339() { return true; }\n');
    await fs.writeFile(path.join(root, 'src/json.mjs'), 'export function hasDuplicateObjectKeys() { return false; }\n');
    await fs.writeFile(path.join(root, 'src/cache.mjs'), 'export function parseCacheControl() { return {}; }\nexport function freshnessLifetimeSeconds() { return null; }\nexport function sharedFreshnessLifetimeSeconds() { return null; }\n');
    await fs.writeFile(path.join(root, 'src/http.mjs'), 'export function isValidHostHeader() { return true; }\nexport function hasSingleValidHostHeader() { return true; }\n');
    await fs.writeFile(path.join(root, 'src/cli.mjs'), 'console.log(JSON.stringify({ result: "aGVsbG8" }));\n');
    const tests = ["import { test } from 'node:test';", "import assert from 'node:assert/strict';", ...Array.from({ length: 15 }, (_, i) => `test('t${i + 1}', () => assert.equal(1, 1));`), ''].join('\n');
    await fs.writeFile(path.join(root, 'test/standards.test.mjs'), tests);
    const good = await checkFinishDeliverables(root, prompt, { changed: ['research.md'] });
    assert.equal(good.ok, true, JSON.stringify(good.issues));
    await fs.writeFile(path.join(root, 'src/base64url.mjs'), 'export function encodeBase64Url() { return ""; }\n');
    const bad = await checkFinishDeliverables(root, prompt, { changed: ['src/base64url.mjs'] });
    assert.ok(bad.issues.some((i) => i.code === 'research-kit-exports' && i.file === 'src/base64url.mjs'), JSON.stringify(bad.issues));
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});
