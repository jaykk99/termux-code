/**
 * Append-chunk corruption guard + research deliverable gate
 * (live 2026-12-17): a second whole test file appended after the first
 * (duplicate imports/describe, model blamed the import path), and a
 * research.md with glued headings, duplicated conclusion and
 * contradictory LTS claims exiting 0 unverified.
 */
import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runTool } from '../lib/tools.mjs';
import { clearReads } from '../lib/edit-guard.mjs';
import { guardAppendChunk, seamIssuesInText, diagnoseSeamFailure } from '../lib/chunk-guard.mjs';
import { analyzeResearch, repairResearch } from '../lib/research-gate.mjs';

let root;
const ctx = () => ({ root, approve: async () => true, requireReads: false });
const get = (rel) => fs.readFile(path.join(root, rel), 'utf8');
beforeEach(async () => { root = await fs.mkdtemp(path.join(os.tmpdir(), 'tc-seam-')); clearReads(); });
afterEach(async () => { await fs.rm(root, { recursive: true, force: true }); });

const STORE_TEST = `import { addJob } from './src/store.mjs';
describe('Store', () => {
  it('adds job', () => { addJob('Smith', 210); });
});
`;
const SECOND_FILE = `
import { store } from '../src/store.mjs';
describe('Store', () => {
  it('stores', () => { store.set('a', 1); });
});
`;

describe('append-chunk corruption guard', () => {
  it('rejects a second whole test file appended to a complete one, file untouched', async () => {
    await runTool('write_file', { path: 'store.test.mjs', content: STORE_TEST }, ctx());
    const out = await runTool('append_file', { path: 'store.test.mjs', content: SECOND_FILE }, ctx());
    assert.match(out, /append_file rejected/);
    assert.match(out, /second whole file/);
    assert.match(out, /describe\('Store'\)/);
    assert.match(out, /Nothing was written/);
    assert.equal(await get('store.test.mjs'), STORE_TEST);
  });

  it('rejects duplicate declaration and near-copy chunks', () => {
    const dup = guardAppendChunk({ path: 'a.mjs', before: 'export const x = 1;\n', chunk: 'export const x = 2;\n' });
    assert.equal(dup.ok, false);
    assert.match(dup.error, /redeclares const x/);
    const body = Array.from({ length: 20 }, (_, i) => `export function f${i}() { return ${i}; }`).join('\n') + '\n';
    const copy = guardAppendChunk({ path: 'a.mjs', before: body, chunk: body });
    assert.equal(copy.ok, false);
    assert.match(copy.error, /exact chunk is already|near-copy/);
  });

  it('repairs missing newline, literal \\n seam, glued heading, duplicate import', async () => {
    await runTool('write_file', { path: 'notes.md', content: 'See https://github.com/nodejs/LTS' }, ctx());
    const out = await runTool('append_file', { path: 'notes.md', content: '## Current LTS\n\nBody.\\n## Next\n' }, ctx());
    assert.match(out, /seam guard/);
    const text = await get('notes.md');
    assert.match(text, /LTS\n## Current LTS/);
    assert.doesNotMatch(text, /\\n##/);
    assert.match(text, /Body\.\n## Next/);

    await runTool('write_file', { path: 'a.mjs', content: "import { a } from './a.mjs';\nexport const x = a;\n" }, ctx());
    const dupImport = await runTool('append_file', { path: 'a.mjs', content: "import { a } from './a.mjs';\nexport const y = a + 1;\n" }, ctx());
    // Chunk opens with an import on a complete file: rejected as seam,
    // or deduped — either way the file must not gain a duplicate import.
    const after = await get('a.mjs');
    assert.equal((after.match(/from '\.\/a\.mjs'/g) || []).length, 1, dupImport);
  });

  it('chunk that breaks syntax of a previously valid file is rejected untouched', async () => {
    const valid = 'export const x = 1;\n';
    await runTool('write_file', { path: 'b.mjs', content: valid }, ctx());
    const out = await runTool('append_file', { path: 'b.mjs', content: 'export const y = ;\n' }, ctx());
    assert.match(out, /rejected: this chunk would corrupt/);
    assert.equal(await get('b.mjs'), valid);
  });

  it('legit chunked append still lands (incomplete first chunk)', async () => {
    await runTool('write_file', { path: 'c.mjs', content: 'export function f() {\n' }, ctx());
    const out = await runTool('append_file', { path: 'c.mjs', content: '  return 1;\n}\n' }, ctx());
    assert.match(out, /Appended/);
    assert.match(out, /syntax check passed/);
    assert.equal(await get('c.mjs'), 'export function f() {\n  return 1;\n}\n');
  });

  it('diagnosis names the seam, not the import path, on test failure', async () => {
    await fs.writeFile(path.join(root, 'store.test.mjs'), STORE_TEST + SECOND_FILE);
    const note = await diagnoseSeamFailure(
      "Error [ERR_MODULE_NOT_FOUND]: Cannot find module '../src/store.mjs' imported from store.test.mjs",
      async (rel) => get(rel).catch(() => null),
    );
    assert.match(note, /seam diagnosis/);
    assert.match(note, /duplicate describe\('Store'\)|second file\/chunk was appended/);
    // And through the bash tool itself:
    const out = await runTool('bash', { command: 'node --check store.test.mjs; echo store.test.mjs failed; exit 1' }, ctx());
    assert.match(out, /seam diagnosis/);
  });

  it('seamIssuesInText finds glued headings and duplicate imports in place', () => {
    const issues = seamIssuesInText('text## Heading\n\nimport {a} from "./a.mjs";\nimport {a} from "./a.mjs";\n', 'x.md');
    assert.ok(issues.some((i) => i.kind === 'glued-heading'));
  });
});

const RESEARCH_BAD = `# Node.js LTS Research

This research details the Node.js Long-Term Support cycle based on available public documentation, as of the time of this writing, for planning.

References:
1. https://nodejs.org/en/about/releases/
2. https://github.com/nodejs/LTS## Current LTS Version

- **Current LTS Version:** Node.js 22.x
- **End-of-Life Date:** April 2027
- **Current LTS Version:** Node.js 24.x

File finished.## Conclusion

This research details the Node.js Long-Term Support cycle based on available public documentation, as of the time of this writing, for planning.
`;
const FETCHED = [
  { url: 'https://nodejs.org/en/about/releases/', text: 'Node.js 22 LTS, end of life April 2027.' },
  { url: 'https://github.com/nodejs/LTS', text: 'LTS schedule: 22 is Active LTS.' },
];

describe('research deliverable gate', () => {
  it('flags glued seams, duplicated conclusion, contradiction, unfetched citation', () => {
    const a = analyzeResearch(RESEARCH_BAD, { fetched: FETCHED });
    assert.equal(a.ok, false);
    const kinds = a.issues.map((i) => i.kind);
    assert.ok(kinds.includes('glued-heading'), kinds.join(','));
    assert.ok(kinds.includes('duplicate-paragraph'), kinds.join(','));
    assert.ok(kinds.includes('contradiction'), kinds.join(','));
    assert.match(a.issues.find((i) => i.kind === 'contradiction').detail, /22\.x.*24\.x|24\.x.*22\.x/);
  });

  it('unverified key fact absent from fetched sources is flagged', () => {
    const a = analyzeResearch('- **Current LTS Version:** Node.js 24.x\n\nSource: https://nodejs.org/en/about/releases/\n', { fetched: FETCHED });
    assert.ok(a.issues.some((i) => i.kind === 'unverified-fact' && /24/.test(i.detail)));
    const b = analyzeResearch('- **Current LTS Version:** Node.js 22.x\n- **End-of-Life Date:** April 2027\n\nSource: https://nodejs.org/en/about/releases/\n', { fetched: FETCHED });
    assert.equal(b.ok, true, JSON.stringify(b.issues));
  });

  it('cited URL never fetched is flagged; Node.js prose is not a citation', () => {
    const a = analyzeResearch('Node.js is great.\nSource: https://invented.example.com/page\n', { fetched: FETCHED });
    assert.ok(a.issues.some((i) => i.kind === 'unfetched-citation'));
    assert.ok(!a.issues.some((i) => /node\.js/.test(i.detail)));
  });

  it('repairResearch fixes seams + duplicates, leaves contradiction for the model', () => {
    const { text, repairs } = repairResearch(RESEARCH_BAD);
    assert.ok(repairs.length >= 2, repairs.join(';'));
    assert.doesNotMatch(text, /LTS##/);
    assert.doesNotMatch(text, /finished\.##/);
    assert.equal((text.match(/This research details/g) || []).length, 1);
    const after = analyzeResearch(text, { fetched: FETCHED });
    assert.equal(after.mechanical.length, 0, JSON.stringify(after.mechanical));
    assert.ok(after.substantive.some((i) => i.kind === 'contradiction'));
  });

  it('heading-as-label wrong version and fabricated full date are flagged (live rerun 2026-12-17)', () => {
    const fetched = [{ url: 'https://nodejs.org/en/about/releases/', text: 'v26 LTS Active LTS end of life 2029-04-30. v24 LTS maintenance until 2028-04-30. v22 LTS maintenance until 2027-04-30. Latest release December 7, 2026.' }];
    const wrong = '# Node.js LTS Version Research\n\n## Current Node.js LTS Version\n**Node.js 22** (codename "Jod")\n\n## End of Life Date\n**December 7, 2026**\n\n## Source\n- https://nodejs.org/en/about/releases/\n';
    const a = analyzeResearch(wrong, { fetched });
    assert.equal(a.ok, false, JSON.stringify(a.issues));
    assert.ok(a.issues.some((i) => /22/.test(i.detail) && /26/.test(i.detail)), JSON.stringify(a.issues));
    assert.ok(a.issues.some((i) => /December 7, 2026/.test(i.detail)), JSON.stringify(a.issues));
    const right = wrong.replace('Node.js 22', 'Node.js 26').replace(' (codename "Jod")', '').replace('December 7, 2026', 'April 30, 2029');
    assert.equal(analyzeResearch(right, { fetched }).ok, true, JSON.stringify(analyzeResearch(right, { fetched }).issues));
  });

  it('last-updated date in a flattened release table is not an EOL date', () => {
    const fetched = [{ url: 'https://nodejs.org/en/about/releases/', text: 'Node.js Codename First released Last updated Status v 26 Lithium May 05, 2026 Dec 17, 2026 LTS Details v 25 - Oct 15, 2025 Mar 31, 2026 EOL Details v 24 Krypton May 06, 2025 Dec 07, 2026 LTS Details v 22 Jod Apr 24, 2024 Dec 07, 2026 LTS Details' }];
    const wrong = '## Current Node.js LTS Version\n**Node.js 22**\n\n## End of Life Date\n**December 7, 2026**\n\nSource: https://nodejs.org/en/about/releases/\n';
    const a = analyzeResearch(wrong, { fetched });
    assert.equal(a.ok, false, JSON.stringify(a.issues));
    assert.ok(a.issues.some((i) => /December 7, 2026/.test(i.detail)), JSON.stringify(a.issues));
  });

  it('invented EOL table in list lines is flagged', () => {
    const fetched = [{ url: 'https://nodejs.org/en/download/', text: 'Get Node.js v26.15.1 LTS. v 26 Lithium LTS. v 24 Krypton LTS.' }];
    const bad = '## Current Node.js LTS Version\nThe current Node.js LTS version is **v26.15.1**.\n\n- v26 (Active LTS): Maintained until April 2025\n- v24.24.0 LTS EOL: April 2024\n\nSource: https://nodejs.org/en/download/\n';
    const a = analyzeResearch(bad, { fetched });
    assert.equal(a.ok, false, JSON.stringify(a.issues));
    assert.ok(a.issues.some((i) => /April 2025/.test(i.detail)), JSON.stringify(a.issues));
    assert.ok(a.issues.some((i) => /April 2024/.test(i.detail)), JSON.stringify(a.issues));
  });

  it('clean verified research passes', () => {
    const clean = `# Node.js LTS\n\n- **Current LTS Version:** Node.js 22.x\n- **End-of-Life Date:** April 2027\n\nSources:\n- https://nodejs.org/en/about/releases/\n- https://github.com/nodejs/LTS\n`;
    assert.equal(analyzeResearch(clean, { fetched: FETCHED }).ok, true);
  });
});
