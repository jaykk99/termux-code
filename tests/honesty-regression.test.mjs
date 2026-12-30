import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { observedCheckStatus, localCheckStatus, isSyntaxOnlyCommand } from '../lib/verify.mjs';
import { detectMoneyTask, moneyNote } from '../lib/money.mjs';
import { isMoneyActionTask, isMoneyReportTask } from '../lib/money-report-check.mjs';
import { evaluateRequestLines } from '../lib/thinking-system.mjs';
import { pinnedContentStrings, updateNamedFiles } from '../lib/spec-files.mjs';
import { checkFinishDeliverables, hasFinishContract } from '../lib/finish-checks.mjs';
import { formTaskRequested, checkPageFinish } from '../lib/page-checks.mjs';
import { turn } from '../bin/termux-code.mjs';
import { runTool } from '../lib/tools.mjs';
import { buildDoneNotDone, autoContinueDecision } from '../lib/not-done.mjs';

const temp = () => fs.mkdtemp(path.join(os.tmpdir(), 'tc-honesty-'));

test('a passing deterministic finish gate is partial while errors are open or plan steps remain', () => {
  const metrics = {
    stopReason: 'verified_answer', verification: 'passed',
    finishCheck: { ok: true, deliverables: ['README.md', 'DOCS.md'] },
    summaryFiles: [{ path: 'README.md', action: 'updated', lines: 10 }, { path: 'DOCS.md', action: 'created', lines: 10 }],
    summaryChecks: [{ command: 'deterministic finish check', status: 'passed' }],
    summaryPlan: [{ text: 'Read lib/math.mjs', done: false }],
    deliverables: ['README.md', 'DOCS.md'], remainingDeliverables: [],
    runErrors: { open: [{ message: 'read_file (test/math.test.mjs): path not found' }], unresolved: 1 },
  };
  const dn = buildDoneNotDone(metrics, {
    originalPrompt: 'Document lib/math.mjs and lib/text.mjs, create DOCS.md. Do not change any source file. Reply DONE when done.',
    finalReply: 'DONE',
  });
  assert.equal(dn.completion.state, 'partial');
  assert.ok(dn.notDone.some((e) => /Read lib\/math\.mjs/.test(e.item)), JSON.stringify(dn.notDone));
  assert.ok(dn.notDone.some((e) => /resolve open error/.test(e.item)), JSON.stringify(dn.notDone));
  assert.equal(autoContinueDecision(metrics).action, 'continue');
});

test('a page with decorative feature divs and only two list items cannot pass the page finish gate', async () => {
  const prompt = "Update the small static landing page in this workspace. Create styles.css and update index.html into a simple landing page for 'Pocket Ledger' with a <header>, a <main>, a hero heading naming Pocket Ledger, a call-to-action link with href=\"#signup\", a features section with at least 3 feature items, and a <footer> that includes 2026. Link styles.css from index.html. Use semantic HTML, no JavaScript frameworks, no external URLs, and remove all TODO placeholders.";
  const html = '<!DOCTYPE html><html><head><link rel="stylesheet" href="styles.css"></head><body><header><ul><li>Features</li><li>Sign up</li></ul></header><main><h1>Pocket Ledger</h1><a href="#signup">Start</a><section id="features" class="features"><div class="feature-grid"><div class="feature-item">A</div><div class="feature-item">B</div><div class="feature-item">C</div></div></section></main><footer>2026</footer></body></html>';
  const css = 'body { color: #111; }\nmain { padding: 1rem; }\n';
  const out = await checkPageFinish('/tmp', prompt, { texts: new Map([['index.html', html], ['styles.css', css]]), baseline: {} });
  assert.ok(out.issues.some((i) => i.code === 'page-too-few-features'), JSON.stringify(out.issues));
  const gate = await checkFinishDeliverables('/tmp', prompt, { texts: { 'index.html': html, 'styles.css': css }, deliverables: ['styles.css', 'index.html'] });
  assert.equal(gate.ok, false);
});

test('syntax-only commands can never be recorded as passed', () => {
  assert.equal(isSyntaxOnlyCommand('node --check expenses.mjs'), true);
  assert.equal(isSyntaxOnlyCommand('python3 -m py_compile st.py'), true);
  assert.equal(isSyntaxOnlyCommand('node --test'), false);
  assert.equal(localCheckStatus('node --check expenses.mjs', 'exit 0\n'), 'passed');
  assert.equal(observedCheckStatus('node --check expenses.mjs', 'exit 0\n'), 'syntax_only');
  assert.equal(observedCheckStatus('node --check expenses.mjs', 'exit 1\nSyntaxError'), 'failed');
  assert.equal(observedCheckStatus('node --test', 'exit 0\nℹ tests 2\nℹ pass 2\n'), 'passed');
});

test('a failing independent check is never recorded as verified', async () => {
  const root = await temp();
  const model = { id: 'x', provider: 'kilo', auth: 'none', label: 'x uncensored' };
  const tool = (name, args) => ({ text: '', toolCalls: [{ name, args }], assistantMessage: { role: 'assistant', content: '' } });
  const prose = (text) => ({ text, toolCalls: [], assistantMessage: { role: 'assistant', content: text } });
  const badExpense = "export function parseExpenses(csv) { return { rows: [{ category: 'food', amount: parseFloat('12abc') }], malformed: [], total: 12 }; }\n";
  const replies = [
    tool('write_file', { path: 'expenses.mjs', content: badExpense }),
    tool('bash', { command: 'node --check expenses.mjs' }),
    prose('DONE. Ran node --check.'),
    prose('DONE. Ran node --check.'),
  ];
  const metrics = {};
  try {
    const agent = {
      qualityGates: true, oneShot: true, verify: { enabled: true, command: 'node --check expenses.mjs', approved: true },
      toolRunner: (name, args, ctx) => runTool(name, args, { ...ctx, approve: async () => true }),
    };
    const out = await turn(model,
      [{ role: 'system', content: 'sys' }, { role: 'user', content: 'Create expenses.mjs exporting parseExpenses(csvText) returning {rows, malformed, total}. Run node --check on it and reply DONE.' }],
      null, root, async () => replies.shift() ?? prose('DONE.'),
      {}, agent);
    metrics.stopReason = agent.metrics?.stopReason;
    metrics.verification = agent.metrics?.verification;
    assert.notEqual(metrics.verification, 'passed', `must not claim verified: ${JSON.stringify(metrics)} out=${out}`);
    assert.notEqual(metrics.stopReason, 'verified_answer');
    assert.equal(agent.metrics?.observedCheck, 'syntax_only');
    // The independent parser check still fails, and the CLI did not claim verified.
    const mod = await import(path.join(root, 'expenses.mjs'));
    assert.equal(mod.parseExpenses('category,amount\nfood,12abc\n').malformed.length, 0);
    assert.equal(mod.parseExpenses('category,amount\nfood,12abc\n').rows.length, 1, 'bad parseFloat behavior present');
    assert.ok(!/project check passed/i.test(String(out ?? '')), String(out));
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('HookWatch 100k prompt is not classified as money and keeps its prompt as turnText', async () => {
  const hook = await fs.readFile(new URL('../benchmarks/hookwatch-prompt-100k.txt', import.meta.url), 'utf8');
  assert.equal(detectMoneyTask(hook).kind, null);
  assert.equal(isMoneyActionTask(hook), false);
  assert.equal(isMoneyReportTask(hook), false);
  assert.equal(moneyNote(hook), null);
  // A real money task still detects.
  assert.equal(detectMoneyTask('buy bitcoin with my credit card, cheapest way in Canada').kind, 'cc-to-crypto');
  assert.equal(isMoneyActionTask('swap 1 ETH to USDC'), true);
});

test('request self-check does not call new tests protected-test tampering', () => {
  const prompt = 'Fix the broken date formatter in format.mjs so the existing tests in format.test.mjs and new tests pass. Keep formatDate returning YYYY-MM-DD in UTC. Do not edit format.test.mjs or other unrelated files. Run node --test and reply DONE when done.';
  const changed = ['format.mjs', 'format.new.test.mjs'];
  const contents = { 'format.mjs': 'export function formatDate() {}', 'format.new.test.mjs': "import test from 'node:test'; test('x', () => {});" };
  const check = evaluateRequestLines(prompt, {
    changed, contentsByFile: contents,
    checks: [{ command: 'node --test', status: 'passed' }],
    exists: () => true, answer: 'DONE',
  });
  assert.equal(check.ok, true, check.unmetText);
  assert.deepEqual(updateNamedFiles(prompt), ['format.mjs']);
});

test('checkpoint restore prompt recognizes pinned content and restored update deliverable', async () => {
  const prompt = "A checkpoint of the original README.md exists in this workspace. Use the checkpoint tool with action restore to restore README.md from the latest checkpoint. Then read README.md and verify it says '# Original Project' and reply DONE. Do not edit README.md by hand.";
  assert.ok(pinnedContentStrings(prompt).includes('# Original Project'));
  assert.deepEqual(updateNamedFiles(prompt), ['README.md']);
  const check = evaluateRequestLines(prompt, {
    changed: ['README.md'], restoredFiles: ['README.md'],
    contentsByFile: { 'README.md': '# Original Project\n\nVersion one.\n' },
    checks: [], exists: () => true, answer: 'DONE',
  });
  assert.equal(check.ok, true, check.unmetText);
});

test('accessible form deterministic finish gate requires the real pieces', async () => {
  const prompt = 'Improve accessibility of form.html in this workspace. Every input and textarea must have a visible <label for> that matches its id. Required fields name and email must be marked required. Add CSS with a visible high-contrast :focus-visible outline. Add inline JavaScript validation: on submit, if a required field is empty show an error message inside an element with id="form-error" and role="alert" and do not submit the form; otherwise allow submission. Keep it one file, no external dependencies. Reply DONE when done.';
  assert.equal(formTaskRequested(prompt), true);
  assert.equal(hasFinishContract(prompt), true);
  const root = await temp();
  try {
    await fs.writeFile(path.join(root, 'form.html'), '<form><input id="name"><button>Send</button></form>');
    const bad = await checkFinishDeliverables(root, prompt, { changed: ['form.html'] });
    assert.equal(bad.ok, false);
    assert.ok(bad.issues.some((i) => /form-missing-label/.test(i.code)));
    const good = `<!doctype html><html><head><style>
      :focus-visible { outline: 3px solid #111; }
    </style></head><body>
    <div id="form-error" role="alert"></div>
    <form id="f" novalidate>
      <label for="name">Name</label><input id="name" name="name" required>
      <label for="email">Email</label><input id="email" name="email" required>
      <label for="message">Message</label><textarea id="message"></textarea>
      <button type="submit">Send</button>
    </form>
    <script>
      const form = document.getElementById('f');
      const err = document.getElementById('form-error');
      form.addEventListener('submit', (event) => {
        event.preventDefault();
        if (!document.getElementById('name').value.trim()) { err.textContent = 'Name required'; }
      });
    </script></body></html>`;
    await fs.writeFile(path.join(root, 'form.html'), good);
    const ok = await checkFinishDeliverables(root, prompt, { changed: ['form.html'] });
    assert.equal(ok.ok, true, JSON.stringify(ok.issues));
    assert.equal(ok.deterministicProves, true);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('grocery checklist independent behavior check gates finish', async () => {
  const prompt = 'Create a local grocery checklist in this empty workspace. Create grocery.mjs exporting addItem(items, name), toggleItem(items, id), removeItem(items, id), and loadItems(storage). Items are objects {id, name, done}. addItem returns a new array with an item added (ignore blank names); toggleItem flips done for the matching id; removeItem returns a new array without that id; loadItems(storage) reads JSON from storage.getItem(\'grocery-items\') and returns [] when missing or invalid. Create index.html with input#item-input, button#add-item, ul#grocery-list, and a module script that uses grocery.mjs to add, complete, delete and reload from localStorage. Reply DONE when done.';
  assert.equal(hasFinishContract(prompt), true);
  const goodMod = `export function addItem(items, name) { const n = name.trim(); if (!n) return items; return [...items, { id: Date.now() + Math.random(), name: n, done: false }]; }
export function toggleItem(items, id) { return items.map((i) => i.id === id ? { ...i, done: !i.done } : i); }
export function removeItem(items, id) { return items.filter((i) => i.id !== id); }
export function loadItems(storage) { try { const d = storage.getItem('grocery-items'); if (!d) return []; const p = JSON.parse(d); return Array.isArray(p) ? p : []; } catch { return []; } }
`;
  const goodHtml = `<input id="item-input"><button id="add-item">Add</button><ul id="grocery-list"></ul><script type="module">import { addItem, toggleItem, removeItem, loadItems } from './grocery.mjs'; let items = loadItems(localStorage); addItem(items, 'x'); toggleItem(items, 1); removeItem(items, 1); localStorage.setItem('grocery-items', '[]');</script>`;
  const root = await temp();
  try {
    await fs.writeFile(path.join(root, 'grocery.mjs'), "export function addItem(items, name) { return items; }\n");
    await fs.writeFile(path.join(root, 'index.html'), goodHtml);
    const bad = await checkFinishDeliverables(root, prompt, { changed: ['grocery.mjs', 'index.html'] });
    assert.equal(bad.ok, false, JSON.stringify(bad.issues));
    assert.ok(bad.issues.some((i) => /missing export|grocery-check-failed/.test(`${i.code} ${i.message}`)));
    await fs.writeFile(path.join(root, 'grocery.mjs'), goodMod);
    const ok = await checkFinishDeliverables(root, prompt, { changed: ['grocery.mjs', 'index.html'] });
    assert.equal(ok.ok, true, JSON.stringify(ok.issues));
    assert.equal(ok.deterministicProves, true);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('clean wrap-up: a passing real check concludes without another provider wait', async () => {
  const root = await temp();
  const model = { id: 'x', provider: 'kilo', auth: 'none', label: 'x uncensored' };
  const tool = (name, args) => ({ text: '', toolCalls: [{ name, args }], assistantMessage: { role: 'assistant', content: '' } });
  const prose = (text) => ({ text, toolCalls: [], assistantMessage: { role: 'assistant', content: text } });
  try {
    await fs.writeFile(path.join(root, 'format.mjs'), 'export function formatDate(d) { return "broken"; }\n');
    await fs.writeFile(path.join(root, 'format.test.mjs'), "import test from 'node:test'; import assert from 'node:assert/strict'; import { formatDate } from './format.mjs'; test('date', () => assert.equal(formatDate(new Date(Date.UTC(2026, 0, 2))), '2026-01-02'));\n");
    let calls = 0;
    const replies = [
      tool('write_file', { path: 'format.mjs', content: 'export function formatDate(d) { const t = new Date(d); return Number.isNaN(t.getTime()) ? "" : t.toISOString().slice(0, 10); }\n' }),
      tool('bash', { command: 'node --test' }),
      tool('read_file', { path: 'format.mjs' }),
      prose('extra provider turn should not run'),
    ];
    const agent = {
      qualityGates: true, oneShot: true, verify: { enabled: true, command: null, approved: false },
      toolRunner: (name, args, ctx) => runTool(name, args, { ...ctx, approve: async () => true }),
    };
    const out = await turn(model,
      [{ role: 'system', content: 'sys' }, { role: 'user', content: 'Fix the broken date formatter in format.mjs so the existing tests in format.test.mjs and new tests pass. Keep formatDate returning YYYY-MM-DD in UTC and an empty string for an invalid date. Do not edit format.test.mjs or other unrelated files. Run node --test and reply DONE when done.' }],
      null, root, async () => { calls += 1; return replies.shift() ?? prose('stopped'); }, {}, agent);
    assert.match(String(out ?? ''), /project check passed|Deterministic finish checks passed/i, String(out));
    assert.equal(agent.metrics.stopReason, 'verified_answer');
    assert.equal(agent.metrics.verification, 'passed');
    assert.ok(calls <= 2, `stopped at/before passing test, no extra provider turn (${calls})`);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('clean wrap-up: grocery checklist concludes after the independent finish check', async () => {
  const root = await temp();
  const model = { id: 'x', provider: 'kilo', auth: 'none', label: 'x uncensored' };
  const tool = (name, args) => ({ text: '', toolCalls: [{ name, args }], assistantMessage: { role: 'assistant', content: '' } });
  const prose = (text) => ({ text, toolCalls: [], assistantMessage: { role: 'assistant', content: text } });
  try {
    const mod = `export function addItem(items, name) { const n = name.trim(); if (!n) return items; return [...items, { id: Date.now() + Math.random(), name: n, done: false }]; }\nexport function toggleItem(items, id) { return items.map((i) => i.id === id ? { ...i, done: !i.done } : i); }\nexport function removeItem(items, id) { return items.filter((i) => i.id !== id); }\nexport function loadItems(storage) { try { const d = storage.getItem('grocery-items'); if (!d) return []; const p = JSON.parse(d); return Array.isArray(p) ? p : []; } catch { return []; } }\n`;
    const html = `<input id="item-input"><button id="add-item">Add</button><ul id="grocery-list"></ul><script type="module">import { addItem, toggleItem, removeItem, loadItems } from './grocery.mjs'; let items = loadItems(localStorage); addItem(items, 'x'); toggleItem(items, 1); removeItem(items, 1); localStorage.setItem('grocery-items', '[]');</script>`;
    let calls = 0;
    const replies = [
      tool('write_file', { path: 'grocery.mjs', content: mod }),
      tool('write_file', { path: 'index.html', content: html }),
      tool('read_file', { path: 'index.html' }),
      prose('extra provider turn should not run'),
    ];
    const agent = {
      qualityGates: true, oneShot: true, verify: { enabled: true, command: null, approved: false },
      toolRunner: (name, args, ctx) => runTool(name, args, { ...ctx, approve: async () => true }),
    };
    const prompt = 'Create a local grocery checklist in this empty workspace. Create grocery.mjs exporting addItem(items, name), toggleItem(items, id), removeItem(items, id), and loadItems(storage). Items are objects {id, name, done}. addItem returns a new array with an item added (ignore blank names); toggleItem flips done for the matching id; removeItem returns a new array without that id; loadItems(storage) reads JSON from storage.getItem(\'grocery-items\') and returns [] when missing or invalid. Create index.html with input#item-input, button#add-item, ul#grocery-list, and a module script that uses grocery.mjs to add, complete, delete and reload from localStorage. Reply DONE when done.';
    const out = await turn(model,
      [{ role: 'system', content: 'sys' }, { role: 'user', content: prompt }],
      null, root, async () => { calls += 1; return replies.shift() ?? prose('stopped'); }, {}, agent);
    assert.match(String(out ?? ''), /Deterministic finish checks passed/i, String(out));
    assert.equal(agent.metrics.stopReason, 'verified_answer');
    assert.equal(agent.metrics.verification, 'passed');
    assert.equal(calls, 2, 'stopped right after index.html, before another provider turn');
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('checkpoint restore reports restored paths for changed-file tracking', async () => {
  const root = await temp();
  try {
    await fs.writeFile(path.join(root, 'README.md'), '# Original Project\n\nVersion one.\n');
    await fs.writeFile(path.join(root, 'other.txt'), 'x\n');
    const ctx = { root, approve: async () => true };
    const created = await runTool('checkpoint', { action: 'create' }, ctx);
    const id = /Created checkpoint (\S+)/.exec(created)?.[1];
    assert.ok(id, created);
    await fs.writeFile(path.join(root, 'README.md'), '# Changed\n');
    const restored = await runTool('checkpoint', { action: 'restore', id }, ctx);
    assert.match(restored, new RegExp(`restored: .*README\\.md`), restored);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});
