import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  docTaskRequested, extractSourceExports, writeRepoDocumentation, checkDocsAgainstSource,
} from '../lib/doc-from-source.mjs';

async function tmp() {
  return fs.mkdtemp(path.join(os.tmpdir(), 'doc-source-'));
}

const PROMPT = 'Document this small local repository. Update README.md so it has a section for each source file with its exact path (lib/math.mjs and lib/text.mjs) and every exported function name. Create DOCS.md listing every exported function with its source file path, its parameters, and what it returns. Do not change any source file, package.json, or test. Reply DONE when done.';

async function fixture() {
  const root = await tmp();
  await fs.mkdir(path.join(root, 'lib'), { recursive: true });
  await fs.writeFile(path.join(root, 'lib/math.mjs'), [
    'export function add(a, b) { return a + b; }',
    'export const multiply = (a, b) => a * b;',
    'export function clamp(value, min, max) {',
    '  return Math.min(max, Math.max(min, value));',
    '}',
  ].join('\n'));
  await fs.writeFile(path.join(root, 'lib/text.mjs'), [
    'export function slugify(text) {',
    "  return String(text).toLowerCase().trim().replace(/[^a-z0-9]+/g, '-');",
    '}',
    'export function titleCase(text) {',
    "  return String(text).split(/\\s+/).filter(Boolean).map((w) => w[0].toUpperCase() + w.slice(1)).join(' ');",
    '}',
  ].join('\n'));
  await fs.writeFile(path.join(root, 'README.md'), '# Repo\n\nExisting readme.\n');
  await fs.writeFile(path.join(root, 'DOCS.md'), '# Old docs\n\n## lib/math.mjs\n\n### subtract(a, b)\n- Parameters: a, b\n- Returns: a - b\n');
  return root;
}

test('extractSourceExports reads real function/arrow exports and parameters', () => {
  const exports = extractSourceExports('export function add(a, b) { return a + b; }\nexport const multiply = (a, b) => a * b;\n');
  assert.deepEqual(exports.map((e) => e.name), ['add', 'multiply']);
  assert.deepEqual(exports[0].params, ['a', 'b']);
  assert.equal(exports[0].returns, 'a + b');
  assert.equal(exports[1].returns, 'a * b');
});

test('writeRepoDocumentation builds DOCS.md and README from disk, replacing invented exports', async () => {
  const root = await fixture();
  assert.equal(docTaskRequested(PROMPT), true);
  const result = await writeRepoDocumentation(root, PROMPT);
  assert.equal(result.handled, true);
  assert.deepEqual(result.written.sort(), ['DOCS.md', 'README.md']);
  const docs = await fs.readFile(path.join(root, 'DOCS.md'), 'utf8');
  const readme = await fs.readFile(path.join(root, 'README.md'), 'utf8');
  for (const name of ['add', 'multiply', 'clamp', 'slugify', 'titleCase']) {
    assert.match(docs, new RegExp(name));
    assert.match(readme, new RegExp(name));
  }
  assert.match(docs, /lib\/math\.mjs/);
  assert.match(docs, /Parameters:/);
  assert.match(docs, /Returns:/);
  assert.doesNotMatch(docs, /subtract/);
  assert.doesNotMatch(readme, /subtract/);
  assert.match(readme, /Existing readme\./);
  const issues = await checkDocsAgainstSource(root, PROMPT);
  assert.deepEqual(issues, []);
});

test('checkDocsAgainstSource rejects invented exports and missing real exports', async () => {
  const root = await fixture();
  // Leave the invented DOCS.md from the fixture; README lacks the source sections.
  const issues = await checkDocsAgainstSource(root, PROMPT, new Map([
    ['DOCS.md', await fs.readFile(path.join(root, 'DOCS.md'), 'utf8')],
  ]));
  const codes = issues.map((i) => i.code);
  assert.ok(codes.includes('doc-invented-export'));
  assert.ok(codes.includes('doc-missing-export'));
  assert.ok(codes.includes('readme-missing-file'));
});

test('unreadable source file is named as unreadable in the generated doc and passes validation', async () => {
  const root = await tmp();
  await fs.mkdir(path.join(root, 'lib'), { recursive: true });
  await fs.writeFile(path.join(root, 'lib/a.mjs'), 'export function real(x) { return x * 2; }\n');
  const prompt = 'Document this repo. Create DOCS.md with exported functions from lib/a.mjs and lib/missing.mjs. Update README.md with each source file path. Reply DONE.';
  const result = await writeRepoDocumentation(root, prompt);
  assert.equal(result.errors.length, 1);
  const docs = await fs.readFile(path.join(root, 'DOCS.md'), 'utf8');
  assert.match(docs, /Could not read `lib\/missing\.mjs`/);
  assert.match(docs, /real/);
  const issues = await checkDocsAgainstSource(root, prompt);
  assert.deepEqual(issues, []);
  // A doc that hides the unreadable file must fail.
  const hidden = docs.replace(/Could not read[^\n]+/, 'No exports.');
  const bad = await checkDocsAgainstSource(root, prompt, new Map([['DOCS.md', hidden]]));
  assert.ok(bad.some((i) => i.code === 'doc-unreadable-hidden'));
});
