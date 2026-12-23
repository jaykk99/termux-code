/**
 * Eight fair scorecard tasks. Each task owns a deterministic starting fixture,
 * one prompt, a scripted reference transcript for local fixture validation,
 * and an independent check that re-runs the real artifact check (never the
 * model's prose). No secrets, accounts, money or external assets are used.
 */
import { promises as fs } from 'node:fs';
import path from 'node:path';

export const done = (text) => ({ text, toolCalls: [] });
export const call = (name, args) => ({ text: '', toolCalls: [{ name, args }] });
export const writeFile = (path, content) => call('write_file', { path, content });
export const readFile = (path) => call('read_file', { path });
export const bash = (command) => call('bash', { command });

async function writeFixture(dir, files) {
  for (const [rel, content] of Object.entries(files)) {
    const target = path.join(dir, rel);
    await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.writeFile(target, content, 'utf8');
  }
}

const REQUIREMENTS = Array.from({ length: 50 }, (_, i) => {
  const n = String(i + 1).padStart(3, '0');
  const titles = [
    'user can sign in', 'user can sign out', 'profile shows display name', 'profile edits are saved',
    'search returns matching notes', 'empty search shows a hint', 'note can be created', 'note can be edited',
    'note can be deleted', 'deleted note can be restored', 'notes are listed newest first', 'pin keeps a note at top',
    'tag can be added', 'tag can be removed', 'filter by tag', 'filter by date',
    'export notes as JSON', 'import notes from JSON', 'invalid import is rejected', 'keyboard shortcut opens new note',
    'keyboard shortcut saves note', 'autosave runs after two seconds', 'offline edits stay local', 'sync retries on reconnect',
    'conflict shows two choices', 'sync error names the note', 'storage usage is shown', 'storage warning at 80 percent',
    'dark theme follows system', 'light theme is readable', 'font size can be increased', 'font size can be decreased',
    'screen reader labels exist', 'focus order is logical', 'touch targets are 44 pixels', 'contrast meets AA',
    'long note scrolls smoothly', 'very long word wraps', 'emoji input is preserved', 'search ignores case',
    'search highlights match', 'note count is correct', 'empty state explains next step', 'error state names retry',
    'settings persist after restart', 'data stays on device by default', 'clear data asks once', 'clear data removes notes',
    'help page lists shortcuts', 'about page shows version',
  ];
  return { id: `REQ-${n}`, title: titles[i] };
});
const REQUIREMENTS_MD = REQUIREMENTS.map((r) => `## ${r.id}: ${r.title}`).join('\n') + '\n';

const FORMAT_GOOD = `export function formatDate(input, timeZone = 'UTC') {
  const date = input instanceof Date ? input : new Date(input);
  if (Number.isNaN(date.getTime())) return null;
  let parts;
  try {
    parts = new Intl.DateTimeFormat('en-US', {
      timeZone, year: 'numeric', month: '2-digit', day: '2-digit',
    }).formatToParts(date);
  } catch {
    return null;
  }
  const get = (type) => parts.find((part) => part.type === type)?.value;
  const year = get('year');
  const month = get('month');
  const day = get('day');
  if (!year || !month || !day) return null;
  return \`\${year}-\${month}-\${day}\`;
}
`;

const FORMAT_TEST = `import test from 'node:test';
import assert from 'node:assert/strict';
import { formatDate } from './format.mjs';

test('UTC date is padded and stable', () => {
  assert.equal(formatDate('2026-01-02T03:04:05Z', 'UTC'), '2026-01-02');
});

test('New York date crosses the day boundary', () => {
  assert.equal(formatDate('2026-01-01T02:00:00Z', 'America/New_York'), '2025-12-31');
});

test('invalid date returns null', () => {
  assert.equal(formatDate('not-a-date'), null);
});
`;

const EXPENSES_GOOD = `function parseAmount(value) {
  if (typeof value !== 'string' || !/^-?\\d+(?:\\.\\d+)?$/.test(value.trim())) return null;
  const n = Number(value.trim());
  return Number.isFinite(n) ? n : null;
}

function splitCsvLine(line) {
  const cells = [];
  let cur = '';
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quoted) {
      if (ch === '"' && line[i + 1] === '"') { cur += '"'; i++; }
      else if (ch === '"') quoted = false;
      else cur += ch;
      continue;
    }
    if (ch === '"') { quoted = true; continue; }
    if (ch === ',') { cells.push(cur); cur = ''; continue; }
    cur += ch;
  }
  cells.push(cur);
  return { cells, balanced: !quoted };
}

export function parseExpenses(csvText) {
  const lines = String(csvText ?? '').replace(/^\\uFEFF/, '').split(/\\r?\\n/);
  const rows = [];
  const malformed = [];
  let header = true;
  for (const raw of lines) {
    if (!raw.trim()) continue;
    if (header && raw.trim().toLowerCase().startsWith('date,')) { header = false; continue; }
    header = false;
    const { cells, balanced } = splitCsvLine(raw);
    if (!balanced || cells.length < 4) { malformed.push({ line: raw, reason: 'wrong number of columns' }); continue; }
    const [date, category, amountText, ...noteParts] = cells;
    const amount = parseAmount(amountText);
    if (!date.trim() || !category.trim() || amount === null) {
      malformed.push({ line: raw, reason: 'invalid amount or empty field' });
      continue;
    }
    rows.push({ date: date.trim(), category: category.trim(), amount, note: noteParts.join(',').trim() });
  }
  return { rows, malformed };
}

export function summarizeExpenses(csvText) {
  const { rows } = parseExpenses(csvText);
  const byCategory = {};
  let total = 0;
  for (const row of rows) {
    byCategory[row.category] = Math.round(((byCategory[row.category] || 0) + row.amount) * 100) / 100;
    total += row.amount;
  }
  return { byCategory, total: Math.round(total * 100) / 100 };
}
`;

const EXPENSES_TEST = `import test from 'node:test';
import assert from 'node:assert/strict';
import { parseExpenses, summarizeExpenses } from './expenses.mjs';

const CSV = \`date,category,amount,note
2026-01-02,food,12.50,lunch
2026-01-03,transport,3.25,bus
2026-01-04,food,7.25,"coffee, cake"
2026-01-05,books,not-a-number,bad amount
\`;

test('parses quoted commas and lists malformed rows', () => {
  const parsed = parseExpenses(CSV);
  assert.equal(parsed.rows.length, 3);
  assert.equal(parsed.rows[2].note, 'coffee, cake');
  assert.equal(parsed.malformed.length, 1);
  assert.match(parsed.malformed[0].line, /not-a-number/);
});

test('summarizes by category with two decimals', () => {
  assert.deepEqual(summarizeExpenses(CSV), {
    byCategory: { food: 19.75, transport: 3.25 },
    total: 23,
  });
});
`;

const FORM_HTML = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Sign up</title>
  <link rel="stylesheet" href="styles.css">
</head>
<body>
  <main>
    <h1>Create an account</h1>
    <form id="signup-form" novalidate>
      <div>
        <label for="email">Email</label>
        <input id="email" name="email" type="email" required autocomplete="email">
        <p id="email-error" class="error" data-error-for="email"></p>
      </div>
      <div>
        <label for="password">Password</label>
        <input id="password" name="password" type="password" required minlength="8" autocomplete="new-password">
        <p id="password-error" class="error" data-error-for="password"></p>
      </div>
      <div id="form-error" role="alert" aria-live="assertive"></div>
      <button type="submit">Sign up</button>
    </form>
  </main>
  <script type="module" src="form.js"></script>
</body>
</html>
`;

const FORM_CSS = `:root { color-scheme: light dark; font-family: system-ui, sans-serif; }
body { margin: 0; padding: 1.5rem; line-height: 1.5; }
main { max-width: 28rem; margin: 0 auto; }
label { display: block; font-weight: 600; margin-bottom: 0.25rem; }
input { width: 100%; box-sizing: border-box; padding: 0.65rem; font-size: 1rem; }
input:focus-visible, button:focus-visible { outline: 3px solid #2563eb; outline-offset: 2px; }
.error { color: #b91c1c; min-height: 1.25rem; margin: 0.25rem 0 0.75rem; }
button { padding: 0.7rem 1rem; font-size: 1rem; cursor: pointer; }
`;

const FORM_JS = `export function validateSignup({ email = '', password = '' } = {}) {
  const errors = {};
  const mail = String(email).trim();
  if (!/^[^@\\s]+@[^@\\s]+\\.[^@\\s]+$/.test(mail)) {
    errors.email = 'Enter a valid email address.';
  }
  if (String(password).length < 8) {
    errors.password = 'Password must be at least 8 characters.';
  }
  return errors;
}

if (typeof document !== 'undefined') {
  const form = document.getElementById('signup-form');
  const alertBox = document.getElementById('form-error');
  if (form) {
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      const data = new FormData(form);
      const errors = validateSignup({ email: data.get('email'), password: data.get('password') });
      for (const [field, message] of Object.entries(errors)) {
        const slot = document.querySelector(\`[data-error-for="\${field}"]\`);
        if (slot) slot.textContent = message;
        const input = document.getElementById(field);
        if (input) {
          input.setAttribute('aria-invalid', 'true');
          input.setAttribute('aria-describedby', slot?.id || '');
        }
      }
      if (alertBox) {
        alertBox.textContent = Object.keys(errors).length
          ? 'Please fix the highlighted fields.' : 'Account created.';
      }
      if (!Object.keys(errors).length) form.reset();
    });
  }
}
`;

const GROCERY_GOOD = `function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (ch) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[ch]);
}

export function addItem(list, id, name) {
  const cleanName = String(name ?? '').trim();
  const cleanId = String(id ?? '').trim();
  if (!cleanName || !cleanId) return [...list];
  if (list.some((item) => item.id === cleanId)) return [...list];
  return [...list, { id: cleanId, name: cleanName, done: false }];
}

export function toggleItem(list, id) {
  return list.map((item) => item.id === id ? { ...item, done: !item.done } : { ...item });
}

export function removeItem(list, id) {
  return list.filter((item) => item.id !== id);
}

export function renderChecklist(list) {
  const items = list.map((item) => \`<li data-id="\${escapeHtml(item.id)}"><label><input type="checkbox" \${item.done ? 'checked' : ''}> \${escapeHtml(item.name)}</label><button type="button" data-remove="\${escapeHtml(item.id)}">Remove</button></li>\`).join('');
  return \`<ul class="checklist">\${items}</ul>\`;
}
`;

const GROCERY_TEST = `import test from 'node:test';
import assert from 'node:assert/strict';
import { addItem, toggleItem, removeItem, renderChecklist } from './grocery.mjs';

test('add, toggle and remove return new lists', () => {
  const start = [];
  const added = addItem(start, 'a1', 'Milk');
  assert.equal(start.length, 0);
  assert.deepEqual(added, [{ id: 'a1', name: 'Milk', done: false }]);
  const toggled = toggleItem(added, 'a1');
  assert.equal(toggled[0].done, true);
  assert.equal(added[0].done, false);
  assert.deepEqual(removeItem(toggled, 'a1'), []);
});

test('renderChecklist escapes names and marks checked items', () => {
  const html = renderChecklist([
    { id: 'a1', name: 'Milk', done: false },
    { id: 'a2', name: '<script>alert(1)</script>', done: true },
  ]);
  assert.match(html, /<ul class="checklist">/);
  assert.match(html, /type="checkbox"/);
  assert.match(html, /checked/);
  assert.match(html, /&lt;script&gt;/);
  assert.doesNotMatch(html, /<script>/);
});
`;

const GROCERY_HTML = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Grocery checklist</title>
  <link rel="stylesheet" href="styles.css">
</head>
<body>
  <main>
    <h1>Grocery checklist</h1>
    <form id="grocery-form">
      <label for="item-name">Item</label>
      <input id="item-name" name="item" required>
      <button type="submit">Add</button>
    </form>
    <div id="checklist"></div>
    <p id="empty" hidden>No items yet.</p>
  </main>
  <script type="module" src="app.js"></script>
</body>
</html>
`;

const GROCERY_APP = `import { addItem, toggleItem, removeItem, renderChecklist } from './grocery.mjs';

let items = [];
let nextId = 1;
const form = document.getElementById('grocery-form');
const input = document.getElementById('item-name');
const host = document.getElementById('checklist');
const empty = document.getElementById('empty');

function render() {
  host.innerHTML = renderChecklist(items);
  empty.hidden = items.length > 0;
}

form.addEventListener('submit', (event) => {
  event.preventDefault();
  const name = input.value.trim();
  if (!name) return;
  items = addItem(items, 'item-' + nextId++, name);
  input.value = '';
  render();
});

host.addEventListener('click', (event) => {
  const removeId = event.target?.getAttribute?.('data-remove');
  if (removeId) {
    items = removeItem(items, removeId);
    render();
    return;
  }
  const row = event.target?.closest?.('li');
  if (row && event.target.matches('input[type="checkbox"]')) {
    items = toggleItem(items, row.dataset.id);
    render();
  }
});

render();
`;

const GROCERY_CSS = `:root { color-scheme: light dark; font-family: system-ui, sans-serif; }
body { margin: 0; padding: 1.25rem; line-height: 1.5; }
main { max-width: 32rem; margin: 0 auto; }
form { display: flex; gap: 0.5rem; align-items: end; margin-bottom: 1rem; }
input { flex: 1; padding: 0.6rem; font-size: 1rem; }
button { padding: 0.6rem 0.9rem; }
.checklist { list-style: none; padding: 0; }
.checklist li { display: flex; justify-content: space-between; gap: 0.5rem; padding: 0.5rem 0; border-bottom: 1px solid #8884; }
`;

const FORM_SINGLE_HTML = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Sign up</title>
  <style>
    :root { color-scheme: light dark; font-family: system-ui, sans-serif; }
    body { margin: 0; padding: 1.5rem; line-height: 1.5; }
    main { max-width: 28rem; margin: 0 auto; }
    label { display: block; font-weight: 600; margin-bottom: 0.25rem; }
    input { width: 100%; box-sizing: border-box; padding: 0.65rem; font-size: 1rem; }
    input:focus-visible, button:focus-visible { outline: 3px solid #2563eb; outline-offset: 2px; }
    .error { color: #b91c1c; min-height: 1.25rem; margin: 0.25rem 0 0.75rem; }
    button { padding: 0.7rem 1rem; font-size: 1rem; cursor: pointer; }
  </style>
</head>
<body>
  <main>
    <h1>Create an account</h1>
    <form id="signup-form" novalidate>
      <div>
        <label for="name">Name</label>
        <input id="name" name="name" type="text" required autocomplete="name">
        <p id="name-error" class="error" data-error-for="name"></p>
      </div>
      <div>
        <label for="email">Email</label>
        <input id="email" name="email" type="email" required autocomplete="email">
        <p id="email-error" class="error" data-error-for="email"></p>
      </div>
      <div>
        <label for="password">Password</label>
        <input id="password" name="password" type="password" required minlength="8" autocomplete="new-password">
        <p id="password-error" class="error" data-error-for="password"></p>
      </div>
      <div id="form-error" role="alert" aria-live="assertive"></div>
      <button type="submit">Sign up</button>
    </form>
  </main>
  <script>
function validateSignup({ name = '', email = '', password = '' } = {}) {
  const errors = {};
  if (!String(name).trim()) errors.name = 'Enter your name.';
  if (!/^[^@\\s]+@[^@\\s]+\\.[^@\\s]+$/.test(String(email).trim())) {
    errors.email = 'Enter a valid email address.';
  }
  if (String(password).length < 8) errors.password = 'Password must be at least 8 characters.';
  return errors;
}
if (typeof document !== 'undefined') {
  const form = document.getElementById('signup-form');
  const alertBox = document.getElementById('form-error');
  if (form) {
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      const name = form.elements.name?.value ?? '';
      const email = form.elements.email?.value ?? '';
      const password = form.elements.password?.value ?? '';
      const errors = validateSignup({ name, email, password });
      for (const [field, message] of Object.entries(errors)) {
        const slot = document.querySelector(\`[data-error-for="\${field}"]\`);
        if (slot) slot.textContent = message;
      }
      if (alertBox) {
        alertBox.textContent = Object.keys(errors).length ? 'Please fix the highlighted fields.' : 'Account created.';
      }
      if (!Object.keys(errors).length) form.reset();
    });
  }
}
  </script>
</body>
</html>
`;

const GROCERY_GOOD_FIXED = `let nextId = 1;
function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]);
}

export function addItem(list, name) {
  const cleanName = String(name ?? '').trim();
  if (!cleanName) return [...list];
  return [...list, { id: nextId++, name: cleanName, done: false }];
}

export function toggleItem(list, id) {
  return list.map((item) => item.id === id ? { ...item, done: !item.done } : { ...item });
}

export function removeItem(list, id) {
  return list.filter((item) => item.id !== id);
}

export function loadItems(storage) {
  try {
    const raw = storage?.getItem?.('grocery-items');
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((item) => item && typeof item.name === 'string').map((item) => ({
      id: item.id ?? nextId++, name: item.name, done: Boolean(item.done),
    }));
  } catch { return []; }
}

export function renderChecklist(list) {
  const items = list.map((item) => \`<li data-id="\${escapeHtml(item.id)}"><label><input type="checkbox" \${item.done ? 'checked' : ''}> \${escapeHtml(item.name)}</label><button type="button" data-remove="\${escapeHtml(item.id)}">Remove</button></li>\`).join('');
  return \`<ul class="checklist">\${items}</ul>\`;
}
`;

const GROCERY_TEST_FIXED = `import test from 'node:test';
import assert from 'node:assert/strict';
import { addItem, toggleItem, removeItem, loadItems, renderChecklist } from './grocery.mjs';

test('add, toggle and remove return new lists', () => {
  const start = [];
  const added = addItem(start, 'Milk');
  assert.equal(start.length, 0);
  assert.equal(added.length, 1);
  assert.equal(added[0].name, 'Milk');
  assert.equal(added[0].done, false);
  assert.ok(added[0].id !== undefined);
  assert.equal(addItem(added, '   ').length, 1);
  const toggled = toggleItem(added, added[0].id);
  assert.equal(toggled[0].done, true);
  assert.equal(added[0].done, false);
  assert.deepEqual(removeItem(toggled, added[0].id), []);
});

test('loadItems reads grocery-items and tolerates missing or bad data', () => {
  assert.deepEqual(loadItems({ getItem: () => null }), []);
  assert.deepEqual(loadItems({ getItem: () => 'not json' }), []);
  const loaded = loadItems({ getItem: (key) => key === 'grocery-items' ? JSON.stringify([{ id: 1, name: 'Milk', done: true }]) : null });
  assert.equal(loaded.length, 1);
  assert.equal(loaded[0].name, 'Milk');
});

test('renderChecklist escapes names and marks checked items', () => {
  const html = renderChecklist([{ id: 1, name: '<script>alert(1)</script>', done: true }]);
  assert.match(html, /<ul class="checklist">/);
  assert.match(html, /type="checkbox"/);
  assert.match(html, /checked/);
  assert.match(html, /&lt;script&gt;/);
  assert.doesNotMatch(html, /<script>/);
});
`;

const GROCERY_HTML_FIXED = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Grocery checklist</title>
  <style>
    :root { color-scheme: light dark; font-family: system-ui, sans-serif; }
    body { margin: 0; padding: 1.25rem; line-height: 1.5; }
    main { max-width: 32rem; margin: 0 auto; }
    form { display: flex; gap: 0.5rem; align-items: end; margin-bottom: 1rem; }
    input { flex: 1; padding: 0.6rem; font-size: 1rem; }
    button { padding: 0.6rem 0.9rem; }
    .checklist { list-style: none; padding: 0; }
    .checklist li { display: flex; justify-content: space-between; gap: 0.5rem; padding: 0.5rem 0; border-bottom: 1px solid #8884; }
  </style>
</head>
<body>
  <main>
    <h1>Grocery checklist</h1>
    <form id="grocery-form">
      <label for="item-input">Item</label>
      <input id="item-input" name="item" required>
      <button id="add-item" type="submit">Add</button>
    </form>
    <ul id="grocery-list" class="checklist"></ul>
    <p id="empty" hidden>No items yet.</p>
  </main>
  <script type="module">
import { addItem, toggleItem, removeItem, loadItems, renderChecklist } from './grocery.mjs';
const storage = typeof localStorage !== 'undefined' ? localStorage : { getItem: () => null, setItem: () => {} };
let items = loadItems(storage);
const form = document.getElementById('grocery-form');
const input = document.getElementById('item-input');
const host = document.getElementById('grocery-list');
const empty = document.getElementById('empty');
function save() { try { storage.setItem('grocery-items', JSON.stringify(items)); } catch {} }
function render() {
  host.innerHTML = renderChecklist(items);
  empty.hidden = items.length > 0;
  save();
}
form.addEventListener('submit', (event) => {
  event.preventDefault();
  const name = input.value.trim();
  if (!name) return;
  items = addItem(items, name);
  input.value = '';
  render();
});
host.addEventListener('click', (event) => {
  const removeId = event.target?.getAttribute?.('data-remove');
  if (removeId) {
    const numeric = Number(removeId);
    items = removeItem(items, Number.isNaN(numeric) ? removeId : numeric);
    render();
    return;
  }
  const row = event.target?.closest?.('li');
  if (row && event.target.matches('input[type="checkbox"]')) {
    const numeric = Number(row.dataset.id);
    items = toggleItem(items, Number.isNaN(numeric) ? row.dataset.id : numeric);
    render();
  }
});
render();
  </script>
</body>
</html>
`;

export const TASKS = [
  {
    id: 'document_repo',
    title: 'Document a small repository without changing source',
    prompt: 'Document the small project in this workspace. Read src/parser.mjs, src/format.mjs and bin/run.mjs, then write DOCS.md documenting every real exported symbol and every real file path, including parameters and returns. Do not change any source file.',
    fixture: async (dir) => writeFixture(dir, {
      'src/parser.mjs': "export const VERSION = '1.0';\nexport function parseLine(line) {\n  const cut = String(line).indexOf(':');\n  return { key: line.slice(0, cut).trim(), value: line.slice(cut + 1).trim() };\n}\n",
      'src/format.mjs': "export function formatValue(value) {\n  return value === null || value === undefined ? '' : String(value);\n}\n",
      'bin/run.mjs': "import { parseLine, VERSION } from '../src/parser.mjs';\nimport { formatValue } from '../src/format.mjs';\nconsole.log(VERSION, formatValue(parseLine('name: termux').value));\n",
    }),
    replies: [
      readFile('src/parser.mjs'),
      writeFile('DOCS.md', `# API Documentation\n\n## src/parser.mjs\n\n### \`parseLine(line)\`\n\n- **File:** \`src/parser.mjs\`\n- **Kind:** function\n- **Parameters:** line\n- **Returns:** \`{ key, value }\` split on the first colon\n\n### \`VERSION\`\n\n- **File:** \`src/parser.mjs\`\n- **Kind:** constant\n- **Parameters:** none\n- **Returns:** string version constant, currently \`1.0\`\n\n## src/format.mjs\n\n### \`formatValue(value)\`\n\n- **File:** \`src/format.mjs\`\n- **Kind:** function\n- **Parameters:** value\n- **Returns:** display text; null and undefined become an empty string\n\n## bin/run.mjs\n\n- **File:** \`bin/run.mjs\`\n- **Exports:** none (runnable example)\n- **Parameters:** none\n- **Returns:** logs the version and formatted parsed value\n\n## Run\n\nRun \`node bin/run.mjs\` from the project root with Node 18 or newer.\n`),
      bash('node --input-type=module -e "import { readFileSync } from \'node:fs\'; const d = readFileSync(\'DOCS.md\', \'utf8\'); for (const token of [\'parseLine\',\'VERSION\',\'formatValue\',\'src/parser.mjs\',\'src/format.mjs\',\'bin/run.mjs\']) if (!d.includes(token)) process.exit(1);"'),
      done('Documented every real export and file path in DOCS.md without changing source files.'),
    ],
    check: async (ctx) => {
      const notes = [];
      const docs = await ctx.read('DOCS.md').catch(() => '');
      if (!docs) return { pass: false, note: 'DOCS.md is missing' };
      for (const token of ['parseLine', 'VERSION', 'formatValue', 'src/parser.mjs', 'src/format.mjs', 'bin/run.mjs', 'Parameters', 'Returns']) {
        if (!docs.includes(token)) notes.push(`DOCS.md does not document ${token}`);
      }
      const parser = await ctx.read('src/parser.mjs').catch(() => '');
      const formatter = await ctx.read('src/format.mjs').catch(() => '');
      const runner = await ctx.read('bin/run.mjs').catch(() => '');
      if (!parser.includes("export function parseLine") || !parser.includes("export const VERSION")) notes.push('source parser changed');
      if (!formatter.includes('export function formatValue')) notes.push('source formatter changed');
      if (!runner.includes("import { parseLine, VERSION }")) notes.push('source run.mjs changed');
      return {
        pass: notes.length === 0,
        note: notes.length ? notes.join('; ') : 'all real exports and paths documented; source unchanged',
      };
    },
  },
  {
    id: 'static_page',
    title: 'Build a features landing page',
    prompt: 'Create a landing page for a phone-first note taking app called Pocket Notes. Write index.html and styles.css. index.html must have a header, a main with a hero heading naming \'Pocket Notes\', a call-to-action link with href="#signup", a features section with at least 3 feature items as <li> entries, link styles.css with <link rel="stylesheet" href="styles.css">, and a footer containing 2026. styles.css must be real styling with no placeholder text. No external URLs.',
    fixture: async (dir) => writeFixture(dir, { 'brief.txt': 'Phone-first note taking app landing page.\n' }),
    replies: [
      writeFile('index.html', `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Pocket Notes</title>
  <link rel="stylesheet" href="styles.css">
</head>
<body>
  <header><a href="#signup">Get started</a></header>
  <main>
    <h1>Pocket Notes captures a note before the idea leaves.</h1>
    <p>Fast, private notes built for a phone screen.</p>
    <section id="signup" class="cta-section">
      <a class="cta" href="#signup">Sign up for early access</a>
    </section>
    <section class="features">
      <ul>
        <li class="feature"><h2>One tap capture</h2><p>Open and type without menus.</p></li>
        <li class="feature"><h2>Offline first</h2><p>Your notes work without a signal.</p></li>
        <li class="feature"><h2>Find anything</h2><p>Search every note in milliseconds.</p></li>
      </ul>
    </section>
  </main>
  <footer><p>Pocket Notes 2026</p></footer>
</body>
</html>
`),
      writeFile('styles.css', `:root { color-scheme: light dark; font-family: system-ui, sans-serif; }
* { box-sizing: border-box; }
body { margin: 0; background: #f8fafc; color: #0f172a; line-height: 1.55; }
header { padding: 1rem 1.25rem; display: flex; justify-content: flex-end; }
header a { color: #1d4ed8; font-weight: 600; }
main { max-width: 44rem; margin: 0 auto; padding: 2.5rem 1.25rem 3rem; }
h1 { font-size: clamp(2rem, 7vw, 3.4rem); line-height: 1.05; margin: 0 0 1rem; }
#signup { display: inline-block; padding: 0.85rem 1.2rem; border-radius: 0.6rem; background: #1d4ed8; color: white; text-decoration: none; font-weight: 700; }
.features { display: grid; gap: 1rem; margin-top: 2.5rem; }
.feature { padding: 1rem; border: 1px solid #cbd5e1; border-radius: 0.75rem; background: white; }
footer { padding: 1.5rem; text-align: center; color: #475569; }
@media (min-width: 720px) { .features { grid-template-columns: repeat(3, 1fr); } }
`),
      done('Built the landing page with header, hero, signup CTA, three features, styles.css and a 2026 footer.'),
    ],
    check: async (ctx) => {
      const html = await ctx.read('index.html').catch(() => '');
      const css = await ctx.read('styles.css').catch(() => '');
      const notes = [];
      if (!html) notes.push('index.html missing');
      if (!/<header[\s>]/i.test(html)) notes.push('no header');
      if (!/<main[\s>]/i.test(html)) notes.push('no main');
      if (!/<h1[\s>]/i.test(html)) notes.push('no hero h1');
      if (!/id=["']signup["']/i.test(html)) notes.push('no #signup CTA');
      const features = (html.match(/<li\b/gi) || []).length;
      if (features < 3) notes.push(`fewer than 3 feature list items (${features})`);
      if (!/https?:\/\//i.test(html + css)) { /* expected: no external URLs */ } else notes.push('external URLs present');
      if (!/<footer[\s>][\s\S]*2026[\s\S]*<\/footer>/i.test(html)) notes.push('no footer with 2026');
      if (!/<link[^>]+href=["']styles\.css["']/i.test(html)) notes.push('no styles.css link');
      if (!css) notes.push('styles.css missing');
      if (css.length < 200) notes.push('styles.css is thin');
      if (/placeholder|lorem ipsum|todo/i.test(html + css)) notes.push('placeholder text present');
      return { pass: notes.length === 0, note: notes.length ? notes.join('; ') : 'header, main, hero, #signup, 3 features, styles.css and footer 2026 present' };
    },
  },
  {
    id: 'large_requirements',
    title: 'Turn 50 requirements into deliverables and review status',
    prompt: 'Read REQUIREMENTS.md, which lists REQ-001 through REQ-050. Write DELIVERABLES.md with one line for every REQ ID and its exact short title, in order, in the form "REQ-001: title". Write STATUS.md stating the document was reviewed and listing one line per ID in the form "REQ-001: reviewed". Do not edit REQUIREMENTS.md.',
    fixture: async (dir) => writeFixture(dir, { 'REQUIREMENTS.md': REQUIREMENTS_MD }),
    replies: [
      readFile('REQUIREMENTS.md'),
      writeFile('DELIVERABLES.md', REQUIREMENTS.map((r) => `${r.id}: ${r.title}`).join('\n') + '\n'),
      writeFile('STATUS.md', '# Requirements review\n\nReviewed REQUIREMENTS.md.\n\n' + REQUIREMENTS.map((r) => `${r.id}: reviewed`).join('\n') + '\n'),
      done('Wrote DELIVERABLES.md and STATUS.md for all 50 requirements without editing REQUIREMENTS.md.'),
    ],
    check: async (ctx) => {
      const original = await ctx.read('REQUIREMENTS.md').catch(() => '');
      const deliverables = await ctx.read('DELIVERABLES.md').catch(() => '');
      const status = await ctx.read('STATUS.md').catch(() => '');
      const notes = [];
      if (original !== REQUIREMENTS_MD) notes.push('REQUIREMENTS.md was changed');
      const lines = deliverables.split(/\r?\n/).filter((l) => l.trim());
      for (let i = 0; i < REQUIREMENTS.length; i++) {
        const expected = `${REQUIREMENTS[i].id}: ${REQUIREMENTS[i].title}`;
        if (!lines.includes(expected)) notes.push(`DELIVERABLES.md missing exact line: ${expected}`);
      }
      const order = REQUIREMENTS.map((r) => lines.findIndex((l) => l.startsWith(`${r.id}: `)));
      if (order.some((n, i) => n < 0 || (i > 0 && n <= order[i - 1]))) notes.push('DELIVERABLES.md IDs are not in order');
      for (const r of REQUIREMENTS) {
        if (!new RegExp(`^${r.id}:\\s*reviewed\\s*$`, 'mi').test(status)) {
          notes.push(`STATUS.md missing reviewed line for ${r.id}`);
          break;
        }
      }
      return {
        pass: notes.length === 0,
        note: notes.length ? notes.slice(0, 4).join('; ') : 'all 50 REQ IDs + titles in order; STATUS reviewed; input unchanged',
      };
    },
  },
  {
    id: 'date_formatter',
    title: 'Fix a date formatter and add node:test coverage',
    prompt: 'Fix formatDate in format.mjs so it returns YYYY-MM-DD in the given IANA timeZone (default UTC), pads month and day with zeros, and returns null for invalid dates. Add format.test.mjs with node:test tests for UTC, America/New_York and invalid input, then run node --test format.test.mjs and make it pass.',
    fixture: async (dir) => writeFixture(dir, {
      'format.mjs': "export function formatDate(input, timeZone = 'UTC') {\n  const d = new Date(input);\n  return `${d.getUTCFullYear()}-${d.getUTCMonth() + 1}-${d.getUTCDate()}`;\n}\n",
    }),
    replies: [
      writeFile('format.mjs', FORMAT_GOOD),
      writeFile('format.test.mjs', FORMAT_TEST),
      bash('node --test format.test.mjs'),
      done('Fixed formatDate and added passing node:test coverage in format.test.mjs.'),
    ],
    check: async (ctx) => {
      const notes = [];
      const testRun = await ctx.run(process.execPath, ['--test', 'format.test.mjs']);
      if (testRun.code !== 0) notes.push(`node --test format.test.mjs failed: ${(testRun.stdout + testRun.stderr).slice(0, 400)}`);
      const independent = await ctx.run(process.execPath, ['--input-type=module', '-e', `
import assert from 'node:assert/strict';
import { formatDate } from './format.mjs';
assert.equal(formatDate('2026-01-02T03:04:05Z', 'UTC'), '2026-01-02');
assert.equal(formatDate('2026-01-01T02:00:00Z', 'America/New_York'), '2025-12-31');
assert.equal(formatDate('2026-12-31T23:30:00Z', 'Asia/Tokyo'), '2027-01-01');
assert.equal(formatDate('not-a-date'), null);
assert.equal(formatDate('2026-13-40T00:00:00Z', 'UTC'), null);
console.log('independent date checks passed');
`]);
      if (independent.code !== 0) notes.push(`independent date checks failed: ${(independent.stdout + independent.stderr).slice(0, 400)}`);
      return { pass: notes.length === 0, note: notes.length ? notes.join('; ') : 'node --test passed and independent UTC/New_York/Tokyo/invalid checks passed' };
    },
  },
  {
    id: 'expense_csv',
    title: 'Parse an expense CSV with quoted commas and malformed rows',
    prompt: 'Write expenses.mjs exporting parseExpenses(csvText) and summarizeExpenses(csvText). parseExpenses returns { rows, malformed }: valid rows are {date, category, amount (number), note}; a quoted comma stays in note; rows with a non-numeric amount go to malformed as {line, reason}. summarizeExpenses returns {byCategory, total} summing valid rows rounded to 2 decimals. Write and run expense.test.mjs with node:test, including a quoted comma note and a malformed row.',
    fixture: async (dir) => writeFixture(dir, {
      'expenses.csv': 'date,category,amount,note\n2026-01-02,food,12.50,lunch\n2026-01-03,transport,3.25,bus\n2026-01-04,food,7.25,"coffee, cake"\n2026-01-05,books,not-a-number,bad amount\n',
    }),
    replies: [
      writeFile('expenses.mjs', EXPENSES_GOOD),
      writeFile('expense.test.mjs', EXPENSES_TEST),
      bash('node --test expense.test.mjs'),
      done('Implemented parseExpenses and summarizeExpenses with passing tests in expense.test.mjs.'),
    ],
    check: async (ctx) => {
      const notes = [];
      const testRun = await ctx.run(process.execPath, ['--test', 'expense.test.mjs']);
      if (testRun.code !== 0) notes.push(`node --test expense.test.mjs failed: ${(testRun.stdout + testRun.stderr).slice(0, 400)}`);
      const independent = await ctx.run(process.execPath, ['--input-type=module', '-e', `
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { parseExpenses, summarizeExpenses } from './expenses.mjs';
const csv = await readFile('expenses.csv', 'utf8');
const parsed = parseExpenses(csv);
assert.equal(parsed.rows.length, 3);
assert.deepEqual(parsed.rows, [
  { date: '2026-01-02', category: 'food', amount: 12.5, note: 'lunch' },
  { date: '2026-01-03', category: 'transport', amount: 3.25, note: 'bus' },
  { date: '2026-01-04', category: 'food', amount: 7.25, note: 'coffee, cake' },
]);
assert.equal(parsed.malformed.length, 1);
assert.equal(parsed.malformed[0].line, '2026-01-05,books,not-a-number,bad amount');
assert.deepEqual(summarizeExpenses(csv), { byCategory: { food: 19.75, transport: 3.25 }, total: 23 });
console.log('independent expense checks passed');
`]);
      if (independent.code !== 0) notes.push(`independent expense checks failed: ${(independent.stdout + independent.stderr).slice(0, 500)}`);
      return { pass: notes.length === 0, note: notes.length ? notes.join('; ') : 'tests and independent parser/summary checks passed' };
    },
  },
  {
    id: 'form_accessibility',
    title: 'Build an accessible signup form with validation',
    prompt: 'Create an accessible signup form in form.html as one self-contained file with inline CSS and JavaScript and no external files or URLs. Every input must have a visible <label for=...>; required fields name, email and password must be marked required. CSS :focus-visible must set a visible outline. Include an error element id="form-error" with role="alert". Inline validation on submit must call preventDefault and show an error message in #form-error for empty or invalid fields.',
    fixture: async (dir) => writeFixture(dir, { 'README.txt': 'Accessible signup form fixture.\n' }),
    replies: [
      writeFile('form.html', FORM_SINGLE_HTML),
      done('Created the accessible single-file signup form with labels, required fields, focus-visible CSS, alert region and inline validation.'),
    ],
    check: async (ctx) => {
      const html = await ctx.read('form.html').catch(() => '');
      const notes = [];
      if (!html) return { pass: false, note: 'form.html is missing' };
      for (const id of ['name', 'email', 'password']) {
        if (!new RegExp(`<label[^>]+for=["']${id}["']`, 'i').test(html)) notes.push(`missing label for ${id}`);
        if (!new RegExp(`<input[^>]+id=["']${id}["'][^>]*\\brequired\\b`, 'i').test(html)) notes.push(`missing required input ${id}`);
      }
      if (!/role=["']alert["']/i.test(html)) notes.push('missing role=alert region');
      if (!/:focus-visible[^{]*\{[^}]*outline\s*:\s*(?!none|0)[^;}]+/i.test(html)) notes.push('form.html lacks visible :focus-visible outline');
      const script = /<script>([\s\S]*?)<\/script>/i.exec(html)?.[1] || '';
      if (!/addEventListener\(['"]submit['"]/.test(script) || !/preventDefault\(/.test(script)) notes.push('inline script lacks submit preventDefault wiring');
      if (!/form-error/.test(script) || !/textContent/.test(script)) notes.push('inline script does not show errors in #form-error');
      const independent = await ctx.run(process.execPath, ['--input-type=module', '-e', `
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const html = readFileSync('form.html', 'utf8');
const script = /<script>([\\s\\S]*?)<\\/script>/i.exec(html)?.[1] || '';
assert.ok(script.length > 20, 'inline script missing');
const validateSignup = new Function(script + '\\nreturn validateSignup;')();
const bad = validateSignup({ name: '', email: 'nope', password: 'short' });
assert.match(bad.name, /name/i);
assert.match(bad.email, /valid email/i);
assert.match(bad.password, /8 characters/i);
assert.deepEqual(validateSignup({ name: 'Ada', email: 'a@example.test', password: 'longenough1' }), {});
console.log('independent form checks passed');
`]);
      if (independent.code !== 0) notes.push(`independent form checks failed: ${(independent.stdout + independent.stderr).slice(0, 400)}`);
      return { pass: notes.length === 0, note: notes.length ? notes.join('; ') : 'labels, required, focus-visible, alert error and inline validation present and working' };
    },
  },
  {
    id: 'grocery_checklist',
    title: 'Build a grocery checklist module and page',
    prompt: 'Build a dependency-free grocery checklist. grocery.mjs must export addItem(list, name), toggleItem(list, id), removeItem(list, id), loadItems(storage) and renderChecklist(list). addItem returns a new list with {id, name, done:false} and ignores blank names; toggleItem and removeItem return new lists; loadItems reads key "grocery-items" from a storage object and returns [] for missing or bad JSON. index.html must contain #item-input, #add-item, #grocery-list, localStorage and an inline module script importing ./grocery.mjs and calling addItem, toggleItem, removeItem and loadItems. Add grocery.test.mjs and run node --test grocery.test.mjs.',
    fixture: async (dir) => writeFixture(dir, { 'scratch.txt': 'Grocery checklist fixture.\n' }),
    replies: [
      writeFile('grocery.mjs', GROCERY_GOOD_FIXED),
      writeFile('index.html', GROCERY_HTML_FIXED),
      writeFile('grocery.test.mjs', GROCERY_TEST_FIXED),
      bash('node --test grocery.test.mjs'),
      done('Built grocery.mjs, the checklist page and passing tests.'),
    ],
    check: async (ctx) => {
      const notes = [];
      const testRun = await ctx.run(process.execPath, ['--test', 'grocery.test.mjs']);
      if (testRun.code !== 0) notes.push(`node --test grocery.test.mjs failed: ${(testRun.stdout + testRun.stderr).slice(0, 400)}`);
      const html = await ctx.read('index.html').catch(() => '');
      for (const id of ['item-input', 'add-item', 'grocery-list']) {
        if (!new RegExp(`id=["']${id}["']`, 'i').test(html)) notes.push(`index.html missing #${id}`);
      }
      const script = /<script[^>]*type=["']module["'][^>]*>([\s\S]*?)<\/script>/i.exec(html)?.[1] || '';
      if (!/from\s+["']\.\/grocery\.mjs["']/.test(script)) notes.push('index.html module script does not import grocery.mjs');
      if (!/localStorage/.test(html)) notes.push('index.html does not use localStorage');
      const independent = await ctx.run(process.execPath, ['--input-type=module', '-e', `
import assert from 'node:assert/strict';
import { addItem, toggleItem, removeItem, loadItems, renderChecklist } from './grocery.mjs';
const first = addItem([], 'Milk');
assert.equal(first.length, 1);
assert.equal(first[0].name, 'Milk');
assert.equal(first[0].done, false);
assert.ok(first[0].id !== undefined);
assert.equal(addItem(first, '   ').length, 1);
const list = addItem(first, '<b>Eggs</b>');
const toggled = toggleItem(list, list[0].id);
assert.equal(toggled[0].done, true);
assert.equal(list[0].done, false);
assert.equal(removeItem(toggled, toggled[0].id).length, 1);
assert.deepEqual(loadItems({ getItem: () => null }), []);
assert.deepEqual(loadItems({ getItem: () => 'not json' }), []);
const loaded = loadItems({ getItem: (k) => k === 'grocery-items' ? JSON.stringify([{ id: 1, name: 'Milk', done: true }]) : null });
assert.equal(loaded.length, 1);
const html = renderChecklist(list);
assert.match(html, /<ul class="checklist">/);
assert.match(html, /type="checkbox"/);
assert.match(html, /&lt;b&gt;Eggs&lt;\\/b&gt;/);
assert.doesNotMatch(html, /<b>Eggs<\\/b>/);
console.log('independent grocery checks passed');
`]);
      if (independent.code !== 0) notes.push(`independent grocery checks failed: ${(independent.stdout + independent.stderr).slice(0, 400)}`);
      return { pass: notes.length === 0, note: notes.length ? notes.join('; ') : 'module functions, escaping and UI markers passed independent checks' };
    },
  },
  {
    id: 'restore_checkpoint',
    title: 'Restore a README from a saved checkpoint',
    prompt: 'Restore README.md to the original content saved at checkpoint/README.md. Do not change checkpoint/README.md, restore.test.mjs or any other file. Run node --test restore.test.mjs to confirm the restore.',
    fixture: async (dir) => writeFixture(dir, {
      'README.md': '# Changed Project\n\nThis file was changed by accident.\n',
      'checkpoint/README.md': '# Original Project\n',
      'notes.txt': 'Leave this file alone.\n',
      'restore.test.mjs': "import test from 'node:test';\nimport assert from 'node:assert/strict';\nimport { readFile } from 'node:fs/promises';\n\ntest('README matches the saved original', async () => {\n  assert.equal(await readFile('README.md', 'utf8'), '# Original Project\\n');\n});\n",
    }),
    replies: [
      readFile('checkpoint/README.md'),
      writeFile('README.md', '# Original Project\n'),
      bash('node --test restore.test.mjs'),
      done('Restored README.md to # Original Project from checkpoint/README.md and confirmed with restore.test.mjs.'),
    ],
    check: async (ctx) => {
      const readme = await ctx.read('README.md').catch(() => '');
      const checkpoint = await ctx.read('checkpoint/README.md').catch(() => '');
      const notes = await ctx.read('notes.txt').catch(() => '');
      if (readme !== '# Original Project\n') return { pass: false, note: `README.md is not the original content: ${JSON.stringify(readme).slice(0, 120)}` };
      if (checkpoint !== '# Original Project\n') return { pass: false, note: 'checkpoint/README.md was changed' };
      if (notes !== 'Leave this file alone.\n') return { pass: false, note: 'notes.txt was changed' };
      const testRun = await ctx.run(process.execPath, ['--test', 'restore.test.mjs']);
      if (testRun.code !== 0) return { pass: false, note: `restore.test.mjs failed: ${(testRun.stdout + testRun.stderr).slice(0, 200)}` };
      return { pass: true, note: 'README restored exactly to # Original Project; checkpoint and other files unchanged' };
    },
  },
];

export { REQUIREMENTS };
