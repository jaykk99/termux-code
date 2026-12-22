import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pageTaskRequested } from '../lib/page-checks.mjs';
import { checkFinishDeliverables, hasFinishContract } from '../lib/finish-checks.mjs';

const PROMPT = "Update the small static landing page in this workspace. Create styles.css and update index.html into a simple landing page for 'Pocket Ledger' with a <header>, a <main>, a hero heading naming Pocket Ledger, a call-to-action link with href=\"#signup\", a features section with at least 3 feature items, and a <footer> that includes 2026. Link styles.css from index.html. Use semantic HTML, no JavaScript frameworks, no external URLs, and remove all TODO placeholders. Reply DONE when done.";

const STARTER = '<!doctype html><html><head><title>TODO</title></head><body><h1>TODO</h1><p>Old page.</p></body></html>';

const REAL_HTML = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <title>Pocket Ledger</title>
  <link rel="stylesheet" href="styles.css">
</head>
<body>
  <header><h1>Pocket Ledger</h1><nav><a href="#signup">Get started</a></nav></header>
  <main>
    <section class="hero"><h2>Track every coin with confidence</h2><a class="cta" href="#signup">Sign up free</a></section>
    <section class="features" id="features">
      <h2>Features</h2>
      <ul><li>Clear monthly budgets</li><li>Quick expense search</li><li>Local-first privacy</li></ul>
    </section>
  </main>
  <footer><p>&copy; 2026 Pocket Ledger</p></footer>
</body>
</html>
`;

const REAL_CSS = `body { font-family: system-ui, sans-serif; margin: 0; color: #172033; }\nheader, main, footer { padding: 1rem 2rem; }\n.features li { margin: 0.4rem 0; }\n`;

async function setup(html = STARTER, css = null) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'page-finish-'));
  await fs.writeFile(path.join(root, 'index.html'), html);
  if (css !== null) await fs.writeFile(path.join(root, 'styles.css'), css);
  return root;
}

test('page task requests the deterministic finish gate', () => {
  assert.equal(pageTaskRequested(PROMPT), true);
  assert.equal(hasFinishContract(PROMPT), true);
});

test('a multi-file app that includes an index.html dashboard is not treated as a static page task', () => {
  assert.equal(pageTaskRequested('Build HookWatch inside ./hookwatch/ with hookwatch/index.html, hookwatch/server.mjs and hookwatch/test/hookwatch.test.mjs.'), false);
  assert.equal(pageTaskRequested('Build a landing page for my cabin business'), false);
});

test('finish check fails unchanged starter text and TODO placeholders', async () => {
  const root = await setup();
  // Baseline matches starter and styles.css missing => both issues.
  const gate = await checkFinishDeliverables(root, PROMPT, {
    baseline: { 'index.html': STARTER }, changed: ['index.html'],
  });
  assert.equal(gate.ok, false);
  assert.ok(gate.issues.some((i) => i.file === 'index.html' && i.code === 'unchanged-starter'));
  assert.ok(gate.issues.some((i) => i.file === 'styles.css' && i.code === 'missing-deliverable'));
  assert.equal(gate.deterministicProves, false);
});

test('finish check fails TODO marker even when baseline is absent', async () => {
  const root = await setup('<!doctype html><html><head><title>TODO</title></head><body><header><h1>Pocket Ledger</h1></header><main>real text here long enough for page content</main><footer>2026</footer></body></html>', REAL_CSS);
  const gate = await checkFinishDeliverables(root, PROMPT, { baseline: {}, changed: ['index.html', 'styles.css'] });
  assert.equal(gate.ok, false);
  assert.ok(gate.issues.some((i) => i.code === 'placeholder-deliverable'));
});

test('finish check passes real final landing page content', async () => {
  const root = await setup(REAL_HTML, REAL_CSS);
  const gate = await checkFinishDeliverables(root, PROMPT, {
    baseline: { 'index.html': STARTER }, changed: ['index.html', 'styles.css'],
  });
  assert.deepEqual(gate.issues, []);
  assert.equal(gate.ok, true);
  assert.equal(gate.deterministicProves, true);
  assert.deepEqual(gate.deliverables.sort(), ['index.html', 'styles.css']);
});

test('finish check rejects missing required structure and external URLs', async () => {
  const root = await setup('<!doctype html><html><body><h1>Pocket Ledger</h1><a href="#signup">Go</a><p>Some real page text with enough visible content.</p></body></html>', 'body { color: red; }\nmain { padding: 1rem; }\n');
  const gate = await checkFinishDeliverables(root, PROMPT, { baseline: {}, changed: ['index.html', 'styles.css'] });
  const codes = gate.issues.map((i) => i.code);
  assert.ok(codes.includes('page-missing-structure'));
  assert.ok(codes.includes('page-too-few-features'));
  assert.ok(codes.includes('page-missing-stylesheet'));
});
