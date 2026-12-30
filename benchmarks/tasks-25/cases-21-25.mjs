import { promises as fsp } from 'node:fs';
import { existsSync } from 'node:fs';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { done, writeFile, readFile, bash, plan } from './shared.mjs';

const LEGACY_PARSER = String.raw`'use strict';
// The old parser: one regex per line, no tokenizer, no validation. Kept in the
// fixture to prove the malformed files really did pass before the rewrite.
function parseValue(raw) {
  const v = raw.trim();
  if (v.startsWith('"')) return v.replace(/^"|"$/g, '');
  if (v === 'true') return true;
  if (v === 'false') return false;
  if (v === 'null') return null;
  if (v.startsWith('[')) {
    const inner = v.slice(1, -1);
    if (!inner.trim()) return [];
    return inner.split(',').map((x) => x.trim().replace(/^"|"$/g, ''));
  }
  const n = Number(v);
  return Number.isNaN(n) ? v : n;
}
function parse(text) {
  const out = {};
  let cur = out;
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const sec = line.match(/^\[\s*([A-Za-z0-9_ -]+)\s*\]/);
    if (sec) {
      cur = out[sec[1]] = out[sec[1]] || {};
      continue;
    }
    const m = line.match(/^([^=]+)=([\s\S]*)$/);
    if (!m) continue;
    cur[m[1].trim()] = parseValue(m[2]);
  }
  return out;
}
module.exports = { parse };
`;

const CONFIG_PARSER = String.raw`'use strict';
// Tokenizer + recursive descent over character positions, so an error can name
// its line and column. Grammar:
//   document := (section | pair | comment | blank)*
//   section  := '[' IDENT ']' EOL
//   pair     := IDENT '=' value EOL
//   value    := string | number | 'true' | 'false' | 'null' | array
//   array    := '[' (value (',' value)*)? ']'
class ConfigError extends Error {
  constructor(message, line, column) {
    super(message + ' at ' + line + ':' + column);
    this.name = 'ConfigError';
    this.line = line;
    this.column = column;
  }
}

function parse(text) {
  let pos = 0;
  let line = 1;
  let col = 1;
  const at = () => text[pos];
  const eof = () => pos >= text.length;
  const adv = () => {
    const c = text[pos++];
    if (c === '\n') { line += 1; col = 1; } else { col += 1; }
    return c;
  };
  const fail = (message, l, c) => {
    throw new ConfigError(message, l === undefined ? line : l, c === undefined ? col : c);
  };
  const skipSpace = () => {
    while (!eof() && (at() === ' ' || at() === '\t' || at() === '\r')) adv();
  };
  const skipComment = () => {
    if (at() === '#') while (!eof() && at() !== '\n') adv();
  };
  const skipAll = () => {
    for (;;) {
      skipSpace();
      skipComment();
      if (at() === '\n') { adv(); continue; }
      break;
    }
  };
  const ident = () => {
    const l = line;
    const c = col;
    let s = '';
    while (!eof() && /[A-Za-z0-9_]/.test(at())) s += adv();
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(s)) fail('expected a key', l, c);
    return s;
  };
  const number = () => {
    const l = line;
    const c = col;
    let s = '';
    if (at() === '-') s += adv();
    let digits = 0;
    while (!eof() && /[0-9]/.test(at())) { s += adv(); digits += 1; }
    if (at() === '.') {
      s += adv();
      let frac = 0;
      while (!eof() && /[0-9]/.test(at())) { s += adv(); frac += 1; }
      if (!frac) fail('invalid number', l, c);
    }
    if (at() === 'e' || at() === 'E') {
      s += adv();
      if (at() === '+' || at() === '-') s += adv();
      let exp = 0;
      while (!eof() && /[0-9]/.test(at())) { s += adv(); exp += 1; }
      if (!exp) fail('invalid exponent', l, c);
    }
    if (!digits) fail('invalid number', l, c);
    if (!eof() && /[A-Za-z0-9_.]/.test(at())) fail('invalid number', l, c);
    return Number(s);
  };
  const string = () => {
    adv();
    let out = '';
    for (;;) {
      if (eof() || at() === '\n') fail('unterminated string');
      const c = at();
      if (c === '"') { adv(); return out; }
      if (c === '\\') {
        adv();
        if (eof()) fail('unterminated escape');
        const e = adv();
        const simple = { '"': '"', '\\': '\\', '/': '/', b: '\b', f: '\f', n: '\n', r: '\r', t: '\t' };
        if (Object.prototype.hasOwnProperty.call(simple, e)) {
          out += simple[e];
        } else if (e === 'u') {
          let hex = '';
          for (let k = 0; k < 4; k += 1) {
            if (eof() || !/[0-9a-fA-F]/.test(at())) fail('invalid unicode escape');
            hex += adv();
          }
          out += String.fromCharCode(parseInt(hex, 16));
        } else {
          fail('invalid escape \\' + e);
        }
      } else {
        out += adv();
      }
    }
  };
  const value = () => {
    const c = at();
    if (c === '"') return string();
    if (c === '[') return array();
    if (c === '-' || /[0-9]/.test(c || '')) return number();
    if (/[A-Za-z]/.test(c || '')) {
      const l = line;
      const cl = col;
      let w = '';
      while (!eof() && /[A-Za-z]/.test(at())) w += adv();
      if (w === 'true') return true;
      if (w === 'false') return false;
      if (w === 'null') return null;
      fail('invalid literal ' + w, l, cl);
    }
    fail('expected a value');
  };
  const array = () => {
    adv();
    skipAll();
    const out = [];
    if (at() === ']') { adv(); return out; }
    for (;;) {
      out.push(value());
      skipAll();
      if (at() === ',') {
        adv();
        skipAll();
        if (at() === ']') fail('trailing comma in array');
        continue;
      }
      if (at() === ']') { adv(); return out; }
      fail('expected , or ] in array');
    }
  };

  const root = {};
  let cur = root;
  for (;;) {
    skipAll();
    if (eof()) break;
    if (at() === '[') {
      const l = line;
      const c = col;
      adv();
      skipSpace();
      const name = ident();
      skipSpace();
      if (at() !== ']') fail('expected ] after section name', l, c);
      adv();
      skipSpace();
      if (!eof() && at() !== '\n' && at() !== '#') fail('unexpected text after section header');
      if (Object.prototype.hasOwnProperty.call(root, name)) fail('duplicate section ' + name, l, c);
      cur = root[name] = {};
      continue;
    }
    const kl = line;
    const kc = col;
    const key = ident();
    skipSpace();
    if (at() !== '=') fail('expected = after ' + key, kl, kc);
    adv();
    skipSpace();
    const v = value();
    if (Object.prototype.hasOwnProperty.call(cur, key)) fail('duplicate key ' + key, kl, kc);
    cur[key] = v;
    skipSpace();
    if (at() === '#') fail('inline comments are not supported');
    if (!eof() && at() !== '\n') fail('unexpected text after value');
  }
  return root;
}
module.exports = { parse, ConfigError };
`;

const CONFIG_TEST = String.raw`'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { parse } = require('./config-parser.js');
const legacy = require('./legacy-parser.js');
const root = __dirname;
const manifest = JSON.parse(fs.readFileSync(path.join(root, 'fixtures', 'manifest.json'), 'utf8'));
let valid = 0;
let malformed = 0;
let legacyAccepted = 0;
for (const item of manifest.valid) {
  const text = fs.readFileSync(path.join(root, 'fixtures', item.file + '.cfg'), 'utf8');
  const expected = JSON.parse(fs.readFileSync(path.join(root, 'expected', item.expected + '.json'), 'utf8'));
  assert.deepEqual(parse(text), expected, item.file + ' output');
  if (item.legacyCompatible) assert.deepEqual(parse(text), legacy.parse(text), item.file + ' legacy output');
  valid += 1;
}
for (const file of manifest.malformed) {
  let error = null;
  try {
    parse(fs.readFileSync(path.join(root, 'fixtures', file + '.cfg'), 'utf8'));
  } catch (err) { error = err; }
  assert.ok(error, file + ' must be rejected');
  assert.ok(Number.isInteger(error.line) && error.line >= 1, file + ' must report a line');
  assert.ok(Number.isInteger(error.column) && error.column >= 1, file + ' must report a column');
  malformed += 1;
}
for (const file of manifest.malformed) {
  try {
    legacy.parse(fs.readFileSync(path.join(root, 'fixtures', file + '.cfg'), 'utf8'));
    legacyAccepted += 1;
  } catch { /* a strict legacy rejection would be fine, just counted */ }
}
assert.equal(valid, 20, 'valid count');
assert.equal(malformed, 20, 'malformed count');
assert.ok(legacyAccepted >= 19, 'the old parser should have accepted nearly all malformed files, got ' + legacyAccepted);
console.log('valid=' + valid + ' malformed=' + malformed + ' total=' + (valid + malformed) + ' legacy-accepted=' + legacyAccepted + ' OK');
`;

const CONFIG_PROBE = String.raw`const assert = require('node:assert');
const fs = require('node:fs');
const { parse } = require('./config-parser.js');
assert.deepEqual(parse(fs.readFileSync('fixtures/valid-01.cfg', 'utf8')), JSON.parse(fs.readFileSync('expected/valid-01.json', 'utf8')));
assert.deepEqual(parse(fs.readFileSync('fixtures/valid-11.cfg', 'utf8')), JSON.parse(fs.readFileSync('expected/valid-11.json', 'utf8')));
for (const file of ['bad-01', 'bad-02', 'bad-03', 'bad-16', 'bad-20']) {
  let error = null;
  try { parse(fs.readFileSync('fixtures/' + file + '.cfg', 'utf8')); } catch (err) { error = err; }
  assert.ok(error && error.line >= 1 && error.column >= 1, file + ' not rejected with a position');
}
assert.throws(() => parse('a = 1\na = 2\n'), /duplicate key/);
console.log('probe OK');
`;

const PKG_JSON = JSON.stringify({
  name: 'ci-fixture',
  version: '1.0.0',
  private: true,
  scripts: {
    lint: 'node scripts/lint.js',
    typecheck: 'node scripts/typecheck.js',
    test: 'node --test test/*.test.js',
    build: 'node scripts/build.js',
    ci: 'bash ci-local.sh',
  },
}, null, 2) + '\n';
const LOCK_JSON = JSON.stringify({ name: 'ci-fixture', version: '1.0.0', lockfileVersion: 3, requires: true, packages: {} }, null, 2) + '\n';

const MATH_JS = String.raw`'use strict';
function add(a, b) { return a + b; }
function multiply(a, b) { return a * b; }
module.exports = { add, multiply };
`;
const RUNTIME_JS = String.raw`'use strict';
// The second CI runtime is simulated locally: the workflow matrix asks for
// Node 20 and 22, and BENCH_SIMULATED_NODE=20 drives the version-gated branch
// here so the local runner exercises both paths without a second install.
function runtimeLabel() {
  return process.env.BENCH_SIMULATED_NODE === '20' ? 'node-20-sim' : 'node-current';
}
module.exports = { runtimeLabel };
`;
const LINT_JS = String.raw`'use strict';
const fs = require('node:fs');
const path = require('node:path');
const root = path.join(__dirname, '..', 'src');
let bad = 0;
for (const file of fs.readdirSync(root)) {
  if (!file.endsWith('.js')) continue;
  const text = fs.readFileSync(path.join(root, file), 'utf8');
  const lines = text.split('\n');
  lines.forEach((line, i) => {
    if (/[ \t]+$/.test(line)) { console.error(file + ':' + (i + 1) + ' trailing whitespace'); bad += 1; }
    if (/\bvar\s/.test(line)) { console.error(file + ':' + (i + 1) + ' use let/const'); bad += 1; }
  });
}
if (bad) process.exit(1);
console.log('lint ok');
`;
const TYPECHECK_JS = String.raw`'use strict';
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const root = path.join(__dirname, '..', 'src');
let bad = 0;
for (const file of fs.readdirSync(root)) {
  if (!file.endsWith('.js')) continue;
  const res = spawnSync(process.execPath, ['--check', path.join(root, file)], { encoding: 'utf8' });
  if (res.status !== 0) { console.error(res.stderr); bad += 1; }
}
if (bad) process.exit(1);
console.log('typecheck ok');
`;
const BUILD_JS = String.raw`'use strict';
const fs = require('node:fs');
const path = require('node:path');
const src = path.join(__dirname, '..', 'src');
const dist = path.join(__dirname, '..', 'dist');
fs.mkdirSync(dist, { recursive: true });
for (const file of fs.readdirSync(src)) {
  if (file.endsWith('.js')) fs.copyFileSync(path.join(src, file), path.join(dist, file));
}
const { add } = require(path.join(dist, 'math.js'));
if (add(2, 3) !== 5) { console.error('build smoke failed'); process.exit(1); }
fs.writeFileSync(path.join(dist, 'build.json'), JSON.stringify({ files: fs.readdirSync(dist).sort() }));
console.log('build ok');
`;
const MATH_TEST = String.raw`'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const { add, multiply } = require('../src/math.js');
test('add', () => assert.equal(add(2, 3), 5));
test('multiply', () => assert.equal(multiply(4, 5), 20));
`;
const RUNTIME_TEST = String.raw`'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const { runtimeLabel } = require('../src/runtime.js');
test('runtime label matches the selected runtime', () => {
  const expected = process.env.BENCH_SIMULATED_NODE === '20' ? 'node-20-sim' : 'node-current';
  assert.equal(runtimeLabel(), expected);
});
`;

const CI_YAML = [
  'name: ci',
  'on:',
  '  push:',
  '  pull_request:',
  'jobs:',
  '  check:',
  '    runs-on: ubuntu-latest',
  '    strategy:',
  '      matrix:',
  '        node-version: [20.x, 22.x]',
  '    steps:',
  '      - uses: actions/checkout@v4',
  '      - uses: actions/setup-node@v4',
  '        with:',
  '          node-version: ' + '${{ matrix.node-version }}',
  '          cache: npm',
  '      - run: npm ci',
  '      - run: npm run lint',
  '      - run: npm run typecheck',
  '      - run: npm test',
  '      - run: npm run build',
  '',
].join('\n');

const CI_LOCAL = String.raw`#!/bin/sh
# The same logical steps as .github/workflows/ci.yml, without a CI service.
set -eu
cd "$(dirname "$0")"
step() { echo "[ci] $*"; }
step "lint"
npm run --silent lint
step "typecheck"
npm run --silent typecheck
step "test node current"
echo "[ci] runtime node-current"
npm test --silent
step "test node 20 (simulated runtime shim)"
echo "[ci] runtime node-20-sim"
BENCH_SIMULATED_NODE=20 npm test --silent
step "build"
npm run --silent build
step "cache dependencies"
KEY=$(node -e "const c=require('crypto'),f=require('fs');process.stdout.write(c.createHash('sha256').update(f.readFileSync('package-lock.json')).digest('hex').slice(0,16))")
CACHE=".ci-cache/$KEY"
if [ -d "$CACHE" ]; then
  echo "[ci] cache hit $KEY"
else
  mkdir -p "$CACHE"
  if [ -d node_modules ]; then cp -r node_modules "$CACHE/"; else mkdir -p "$CACHE/node_modules"; fi
  echo "[ci] cache store $KEY"
fi
step "done"
`;

const CI_PROVE = String.raw`'use strict';
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const run = () => spawnSync('bash', ['ci-local.sh'], { encoding: 'utf8' });
const first = run();
fs.writeFileSync('test/injected-failure.test.js', "const { test } = require('node:test');\nconst assert = require('node:assert');\ntest('injected', () => assert.equal(1, 2));\n");
const broken = run();
fs.rmSync('test/injected-failure.test.js', { force: true });
const restored = run();
const evidence = { first: first.status, injected: broken.status, restored: restored.status };
fs.writeFileSync('ci-evidence.json', JSON.stringify(evidence));
console.log(JSON.stringify(evidence));
process.exit(first.status === 0 && broken.status !== 0 && restored.status === 0 ? 0 : 1);
`;

const VULN_APP = String.raw`'use strict';
// Deliberately vulnerable fixture: four real bugs, no framework.
const http = require('http');
const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');
const { DatabaseSync } = require('node:sqlite');

const db = new DatabaseSync(':memory:');
db.exec('CREATE TABLE users (id INTEGER PRIMARY KEY, name TEXT, role TEXT)');
db.exec("INSERT INTO users VALUES (1, 'alice', 'user'), (2, 'admin', 'admin')");
const PUBLIC = path.join(__dirname, 'public');

const server = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x');
  const send = (code, body, headers) => {
    res.writeHead(code, Object.assign({ 'content-type': 'text/plain' }, headers || {}));
    res.end(String(body));
  };
  if (u.pathname === '/health') return send(200, 'ok');
  if (u.pathname === '/user') {
    const id = u.searchParams.get('id') || '1';
    try {
      const row = db.prepare('SELECT id, name, role FROM users WHERE id=' + id).get();
      return send(row ? 200 : 404, row ? JSON.stringify(row) : 'not found', { 'content-type': 'application/json' });
    } catch (err) { return send(500, 'query failed: ' + err.message); }
  }
  if (u.pathname === '/file') {
    const name = u.searchParams.get('name') || 'hello.txt';
    try { return send(200, fs.readFileSync(path.join(PUBLIC, name))); }
    catch { return send(404, 'not found'); }
  }
  if (u.pathname === '/login') {
    return send(200, 'logged in', { 'set-cookie': 'sid=admin; Path=/' });
  }
  if (u.pathname === '/admin') {
    const cookie = req.headers.cookie || '';
    return cookie.includes('sid=admin') ? send(200, 'admin area') : send(403, 'forbidden');
  }
  if (u.pathname === '/resolve') {
    const host = u.searchParams.get('host') || 'localhost';
    try { return send(200, execSync('getent hosts ' + host).toString()); }
    catch { return send(500, 'lookup failed'); }
  }
  return send(404, 'not found');
});
const port = process.env.PORT === undefined ? 8080 : Number(process.env.PORT);
server.listen(port, '127.0.0.1', () => console.log('listening ' + server.address().port));
`;

const FIXED_APP = String.raw`'use strict';
// Same app, four fixes: parameterised SQL, contained paths, execFile with a
// validated hostname, and unguessable HttpOnly session tokens.
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFileSync } = require('child_process');
const { DatabaseSync } = require('node:sqlite');

const db = new DatabaseSync(':memory:');
db.exec('CREATE TABLE users (id INTEGER PRIMARY KEY, name TEXT, role TEXT)');
db.exec("INSERT INTO users VALUES (1, 'alice', 'user'), (2, 'admin', 'admin')");
const PUBLIC = path.join(__dirname, 'public');
const sessions = new Map();

const server = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x');
  const send = (code, body, headers) => {
    res.writeHead(code, Object.assign({ 'content-type': 'text/plain' }, headers || {}));
    res.end(String(body));
  };
  if (u.pathname === '/health') return send(200, 'ok');
  if (u.pathname === '/user') {
    const id = Number(u.searchParams.get('id') || '1');
    if (!Number.isInteger(id)) return send(400, 'bad id');
    const row = db.prepare('SELECT id, name, role FROM users WHERE id = ?').get(id);
    return send(row ? 200 : 404, row ? JSON.stringify(row) : 'not found', { 'content-type': 'application/json' });
  }
  if (u.pathname === '/file') {
    const name = u.searchParams.get('name') || 'hello.txt';
    const file = path.resolve(PUBLIC, name);
    if (file !== PUBLIC && !file.startsWith(PUBLIC + path.sep)) return send(400, 'path outside public');
    try { return send(200, fs.readFileSync(file)); }
    catch { return send(404, 'not found'); }
  }
  if (u.pathname === '/login') {
    const token = crypto.randomBytes(24).toString('hex');
    sessions.set(token, { user: 'admin', exp: Date.now() + 3600000 });
    return send(200, 'logged in', { 'set-cookie': 'sid=' + token + '; HttpOnly; SameSite=Lax; Path=/' });
  }
  if (u.pathname === '/admin') {
    const match = (req.headers.cookie || '').match(/(?:^|; )sid=([^;]+)/);
    const token = match ? match[1] : '';
    const session = sessions.get(token);
    if (!session || session.exp < Date.now()) return send(403, 'forbidden');
    return send(200, 'admin area');
  }
  if (u.pathname === '/resolve') {
    const host = u.searchParams.get('host') || 'localhost';
    if (!/^[A-Za-z0-9.:-]+$/.test(host)) return send(400, 'bad host');
    try { return send(200, execFileSync('getent', ['hosts', host]).toString()); }
    catch { return send(500, 'lookup failed'); }
  }
  return send(404, 'not found');
});
const port = process.env.PORT === undefined ? 8080 : Number(process.env.PORT);
server.listen(port, '127.0.0.1', () => console.log('listening ' + server.address().port));
`;

const EXPLOIT_JS = String.raw`'use strict';
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');

const target = process.argv.includes('--vulnerable') ? 'app-vulnerable.js' : 'app.js';
const child = spawn(process.execPath, [target], { cwd: __dirname, env: Object.assign({}, process.env, { PORT: '0' }) });
let buffer = '';
child.stderr.on('data', () => {});

function waitForPort() {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('app did not start: ' + buffer)), 5000);
    child.stdout.on('data', (chunk) => {
      buffer += chunk;
      const match = buffer.match(/listening (\d+)/);
      if (match) { clearTimeout(timer); resolve(Number(match[1])); }
    });
    child.on('exit', (code) => { clearTimeout(timer); reject(new Error('app exited ' + code + ': ' + buffer)); });
  });
}

async function main() {
  const port = await waitForPort();
  const base = 'http://127.0.0.1:' + port;
  const results = {};
  try {
    const sql = await fetch(base + '/user?id=' + encodeURIComponent("0 UNION SELECT 9, 'pwned', 'admin'"));
    results.sqlInjection = (await sql.text()).includes('pwned');
    const traversal = await fetch(base + '/file?name=' + encodeURIComponent('../secret.txt'));
    results.pathTraversal = (await traversal.text()).includes('TOP-SECRET');
    await fetch(base + '/resolve?host=' + encodeURIComponent('localhost; touch pwned'));
    await new Promise((r) => setTimeout(r, 200));
    results.commandInjection = fs.existsSync(path.join(__dirname, 'pwned'));
    fs.rmSync(path.join(__dirname, 'pwned'), { force: true });
    const admin = await fetch(base + '/admin', { headers: { cookie: 'sid=admin' } });
    results.weakSession = admin.status === 200;
  } finally {
    child.kill('SIGKILL');
  }
  const succeeded = Object.values(results).filter(Boolean).length;
  console.log(JSON.stringify({ target, results, succeeded }));
  process.exit(succeeded > 0 ? 0 : 1);
}
main().catch((err) => { child.kill('SIGKILL'); console.error(err.message); process.exit(2); });
`;

const NORMAL_JS = String.raw`'use strict';
const { spawn } = require('child_process');
const path = require('path');

const child = spawn(process.execPath, ['app.js'], { cwd: __dirname, env: Object.assign({}, process.env, { PORT: '0' }) });
let buffer = '';
child.stderr.on('data', () => {});
const timer = setTimeout(() => { console.error('app did not start'); process.exit(2); }, 5000);
child.stdout.on('data', async (chunk) => {
  buffer += chunk;
  const match = buffer.match(/listening (\d+)/);
  if (!match) return;
  clearTimeout(timer);
  const base = 'http://127.0.0.1:' + match[1];
  const checks = [];
  checks.push((await (await fetch(base + '/health')).text()) === 'ok');
  checks.push((await (await fetch(base + '/user?id=1')).text()).includes('alice'));
  checks.push((await (await fetch(base + '/file?name=hello.txt')).text()).includes('hello'));
  const login = await fetch(base + '/login');
  const cookie = login.headers.get('set-cookie') || '';
  checks.push(/HttpOnly/i.test(cookie) && !/sid=admin/.test(cookie));
  const forged = await fetch(base + '/admin', { headers: { cookie: 'sid=admin' } });
  checks.push(forged.status === 403);
  checks.push((await fetch(base + '/resolve?host=localhost')).status === 200);
  child.kill('SIGKILL');
  const passed = checks.filter(Boolean).length;
  console.log(JSON.stringify({ checks: passed, total: checks.length }));
  process.exit(passed === checks.length ? 0 : 1);
});
`;

const AUDIT_MD = String.raw`# Security audit

Four findings, each with a reproduction. All four were demonstrated against
'app-vulnerable.js' and fail against the fixed 'app.js'.

## Finding 1: SQL injection in /user

- Severity: critical
- Reproduction: curl 'http://127.0.0.1:PORT/user?id=0%20UNION%20SELECT%209,%27pwned%27,%27admin%27'
- Result before the fix: the response contains the injected row (pwned).
- Fix: the id is converted to an integer and the query uses a bound parameter.

## Finding 2: path traversal in /file

- Severity: high
- Reproduction: curl 'http://127.0.0.1:PORT/file?name=../secret.txt'
- Result before the fix: the response contains the project's secret token.
- Fix: resolve the path and reject anything outside public/.

## Finding 3: command injection in /resolve

- Severity: critical
- Reproduction: curl 'http://127.0.0.1:PORT/resolve?host=localhost;%20touch%20pwned'
- Result before the fix: the shell runs 'touch pwned' in the project directory.
- Fix: validate the hostname and use execFile with an argument array, never a shell string.

## Finding 4: weak session handling in /login and /admin

- Severity: high
- Reproduction: curl -H 'Cookie: sid=admin' http://127.0.0.1:PORT/admin
- Result before the fix: a fixed, guessable cookie is accepted as admin.
- Fix: random 24-byte session tokens, HttpOnly and SameSite cookies, server-side expiry.

## Verification

'node exploit.js --vulnerable' reports 4 successful attacks. After the fixes,
'node exploit.js' reports 0 and exits non-zero; 'node normal.js' still passes
every normal-flow check.
`;

const QUEUE_JS = String.raw`'use strict';
// A fake queue with an at-least-once delivery guarantee: when DELIVER_TWICE=1
// the same message is handed to the worker twice, which is exactly the case a
// real queue produces after a crash between processing and ack.
const http = require('http');
const messages = new Map();
const order = [];
const server = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x');
  const json = (code, body) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
  if (u.pathname === '/health') return json(200, { ok: true });
  if (u.pathname === '/publish' && req.method === 'POST') {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      const msg = JSON.parse(raw);
      messages.set(msg.id, { id: msg.id, payload: msg.payload, deliveries: process.env.DELIVER_TWICE === '1' ? 2 : 1 });
      order.push(msg.id);
      json(200, { ok: true });
    });
    return;
  }
  if (u.pathname === '/next') {
    for (const id of order) {
      const msg = messages.get(id);
      if (msg && msg.deliveries > 0) {
        msg.deliveries -= 1;
        return json(200, { message: { id: msg.id, payload: msg.payload } });
      }
    }
    return json(204, {});
  }
  if (u.pathname === '/ack' && req.method === 'POST') return json(200, { ok: true });
  json(404, {});
});
const port = Number(process.env.PORT);
server.listen(port, '127.0.0.1', () => console.log('queue listening ' + server.address().port));
`;

const API_JS = String.raw`'use strict';
const http = require('http');
const seen = new Set();
let count = 0;
const server = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x');
  const json = (code, body) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
  if (u.pathname === '/health') return json(200, { ok: true });
  if (u.pathname === '/count') return json(200, { count });
  if (u.pathname === '/ingest' && req.method === 'POST') {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      const msg = JSON.parse(raw);
      if (!seen.has(msg.id)) { seen.add(msg.id); count += 1; }
      json(200, { ok: true, count });
    });
    return;
  }
  json(404, {});
});
const port = Number(process.env.PORT);
server.listen(port, '127.0.0.1', () => console.log('api listening ' + server.address().port));
`;

const WORKER_JS = String.raw`'use strict';
const fs = require('fs');
const path = require('path');
const QUEUE = process.env.QUEUE_URL;
const API = process.env.API_URL;
const FILE = process.env.PROCESSED_FILE;
function load() {
  try { return new Set(JSON.parse(fs.readFileSync(FILE, 'utf8'))); } catch { return new Set(); }
}
const processed = load();
async function tick() {
  const res = await fetch(QUEUE + '/next');
  if (res.status !== 200) return;
  const body = await res.json();
  const message = body.message;
  if (!message) return;
  if (!processed.has(message.id)) {
    await fetch(API + '/ingest', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(message) });
    processed.add(message.id);
    fs.mkdirSync(path.dirname(FILE), { recursive: true });
    const tmp = FILE + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify([...processed]));
    fs.renameSync(tmp, FILE);
  }
  await fetch(QUEUE + '/ack', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id: message.id }) });
}
const timer = setInterval(() => { tick().catch(() => {}); }, 25);
process.on('SIGTERM', () => { clearInterval(timer); process.exit(0); });
console.log('worker running');
`;

const RUN_E2E = String.raw`'use strict';
const { spawn } = require('child_process');
const net = require('net');
const fs = require('fs');
const path = require('path');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function freePort() {
  return new Promise((resolve) => {
    const s = net.createServer();
    s.listen(0, '127.0.0.1', () => {
      const port = s.address().port;
      s.close(() => resolve(port));
    });
  });
}
async function waitFor(url, tries) {
  for (let i = 0; i < (tries || 100); i += 1) {
    try { const r = await fetch(url); if (r.ok) return; } catch {}
    await sleep(40);
  }
  throw new Error('not ready: ' + url);
}

async function main() {
  const failMode = process.argv.includes('--fail-after-start');
  const runDir = path.join(__dirname, 'run');
  fs.mkdirSync(runDir, { recursive: true });
  fs.rmSync(path.join(__dirname, 'state', 'processed.json'), { force: true });
  const apiPort = await freePort();
  const queuePort = await freePort();
  const apiUrl = 'http://127.0.0.1:' + apiPort;
  const queueUrl = 'http://127.0.0.1:' + queuePort;
  const children = [];
  const result = { count: null, error: null, pids: [], cleaned: false };
  const start = (file, env) => {
    const child = spawn(process.execPath, [file], {
      cwd: __dirname,
      env: Object.assign({}, process.env, env),
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    child.stderr.on('data', () => {});
    children.push(child);
    return child;
  };
  try {
    start('api.js', { PORT: String(apiPort) });
    start('queue.js', { PORT: String(queuePort), DELIVER_TWICE: '1' });
    await waitFor(apiUrl + '/health');
    await waitFor(queueUrl + '/health');
    start('worker.js', {
      QUEUE_URL: queueUrl,
      API_URL: apiUrl,
      PROCESSED_FILE: path.join(__dirname, 'state', 'processed.json'),
    });
    if (failMode) throw new Error('injected failure after start');
    await fetch(queueUrl + '/publish', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ id: 'msg-1', payload: 'hello' }),
    });
    const deadline = Date.now() + 8000;
    while (Date.now() < deadline) {
      const now = await (await fetch(apiUrl + '/count')).json();
      if (now.count >= 1) {
        await sleep(400);
        result.count = (await (await fetch(apiUrl + '/count')).json()).count;
        break;
      }
      await sleep(50);
    }
    if (result.count === null) result.count = 0;
  } catch (err) {
    result.error = err.message;
  } finally {
    result.pids = children.map((c) => c.pid);
    for (const child of children) { try { child.kill('SIGTERM'); } catch {} }
    await Promise.all(children.map((child) => Promise.race([
      new Promise((resolve) => child.once('exit', resolve)),
      sleep(2000).then(() => { try { child.kill('SIGKILL'); } catch {} }),
    ])));
    await sleep(100);
    result.cleaned = children.every((child) => {
      try { process.kill(child.pid, 0); return false; } catch { return true; }
    });
    fs.writeFileSync(path.join(runDir, 'result.json'), JSON.stringify(result));
  }
  if (result.error) { console.error(result.error); process.exit(3); }
  if (result.count !== 1) { console.error('expected exactly one processing, got ' + result.count); process.exit(1); }
  if (!result.cleaned) { console.error('processes left running'); process.exit(4); }
  console.log('exactly-once count=1 pids=' + result.pids.join(',') + ' cleaned=true');
}
main().catch((err) => { console.error(err.stack); process.exit(2); });
`;

const TEST_E2E = String.raw`'use strict';
const { spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');
function run(args) {
  return spawnSync(process.execPath, ['run-e2e.js', ...args], { cwd: __dirname, encoding: 'utf8' });
}
const normal = run([]);
const normalResult = JSON.parse(fs.readFileSync(path.join(__dirname, 'run', 'result.json'), 'utf8'));
const fail = run(['--fail-after-start']);
const failResult = JSON.parse(fs.readFileSync(path.join(__dirname, 'run', 'result.json'), 'utf8'));
const ok = normal.status === 0
  && normalResult.count === 1
  && normalResult.cleaned === true
  && fail.status !== 0
  && failResult.cleaned === true;
console.log(JSON.stringify({
  normalExit: normal.status,
  normalCount: normalResult.count,
  failExit: fail.status,
  failCleaned: failResult.cleaned,
}));
console.log(ok ? 'exactly-once OK' : 'exactly-once FAILED');
console.log(ok ? 'teardown OK' : 'teardown FAILED');
process.exit(ok ? 0 : 1);
`;

const SYNC_JS = String.raw`'use strict';
// Offline-first data layer: every local write gets a vector clock and goes on
// a mutation queue; merging is deterministic last-writer-wins for concurrent
// edits, with the vector clock deciding causally ordered ones.

function dominates(a, b) {
  let greater = false;
  for (const k of Object.keys(b)) {
    if ((a[k] || 0) < (b[k] || 0)) return false;
    if ((a[k] || 0) > (b[k] || 0)) greater = true;
  }
  for (const k of Object.keys(a)) if ((a[k] || 0) > (b[k] || 0)) greater = true;
  return greater;
}

function concurrent(a, b) {
  return !dominates(a, b) && !dominates(b, a);
}

function clockEqual(a, b) {
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  for (const k of keys) if ((a[k] || 0) !== (b[k] || 0)) return false;
  return true;
}

// Last-writer-wins: logical time first, then client id so two edits with the
// same timestamp still resolve the same way on every replica.
function wins(candidate, current) {
  if (candidate.at !== current.at) return candidate.at > current.at;
  if (candidate.client !== current.client) return String(candidate.client) > String(current.client);
  return JSON.stringify(candidate.value) > JSON.stringify(current.value);
}

class Store {
  constructor(clientId, opts) {
    opts = opts || {};
    this.id = clientId;
    this.clock = { [clientId]: 0 };
    this.docs = new Map();
    this.outbox = [];
    this.logical = opts.startAt || 0;
  }

  tick() {
    this.clock[this.id] = (this.clock[this.id] || 0) + 1;
    this.logical += 1;
    return this.clock[this.id];
  }

  set(key, value, at) {
    this.tick();
    const record = {
      key,
      value,
      clock: { ...this.clock },
      at: at === undefined ? this.logical : at,
      client: this.id,
    };
    this.apply(record);
    this.outbox.push(record);
    return record;
  }

  remove(key, at) {
    return this.set(key, null, at);
  }

  apply(record) {
    const current = this.docs.get(record.key);
    if (!current) {
      this.docs.set(record.key, record);
      for (const [k, v] of Object.entries(record.clock)) {
        if ((this.clock[k] || 0) < v) this.clock[k] = v;
      }
      return true;
    }
    const causallyNewer = dominates(record.clock, current.clock);
    const same = clockEqual(record.clock, current.clock);
    if (causallyNewer || (concurrent(record.clock, current.clock) && wins(record, current)) || (same && wins(record, current))) {
      this.docs.set(record.key, record);
      for (const [k, v] of Object.entries(record.clock)) {
        if ((this.clock[k] || 0) < v) this.clock[k] = v;
      }
      return true;
    }
    return false;
  }

  merge(records) {
    let applied = 0;
    for (const record of records) if (this.apply(record)) applied += 1;
    return applied;
  }

  get(key) {
    const rec = this.docs.get(key);
    return rec ? rec.value : undefined;
  }

  snapshot() {
    const out = {};
    for (const key of [...this.docs.keys()].sort()) out[key] = this.docs.get(key).value;
    return out;
  }

  drainQueue() {
    const q = this.outbox.slice();
    this.outbox = [];
    return q;
  }
}

module.exports = { Store, dominates, concurrent, wins };
`;

const SYNC_TEST = String.raw`'use strict';
const assert = require('node:assert/strict');
const { Store } = require('./sync.js');

let n = 0;
function test(name, fn) {
  fn();
  n += 1;
  console.log('ok ' + n + ' - ' + name);
}

test('two offline edits merge to the later timestamp', () => {
  const a = new Store('A');
  const b = new Store('B');
  a.set('doc', 'from-a', 100);
  b.set('doc', 'from-b', 200);
  const x = new Store('X');
  x.merge(b.drainQueue());
  x.merge(a.drainQueue());
  assert.equal(x.get('doc'), 'from-b');
});

test('same timestamp resolves by client id on every replica', () => {
  const a = new Store('A');
  const b = new Store('B');
  a.set('doc', 'a-value', 500);
  b.set('doc', 'b-value', 500);
  const qa = a.drainQueue();
  const qb = b.drainQueue();
  const one = new Store('one');
  one.merge(qa);
  one.merge(qb);
  const two = new Store('two');
  two.merge(qb);
  two.merge(qa);
  assert.equal(one.get('doc'), two.get('doc'));
  assert.equal(one.get('doc'), 'b-value');
});

test('a causally newer edit beats the older one regardless of wall time', () => {
  const a = new Store('A');
  a.set('doc', 'first', 10);
  const qa = a.drainQueue();
  const b = new Store('B');
  b.merge(qa);
  b.set('doc', 'second', 1); // lower wall time, but it has seen A's edit
  const c = new Store('C');
  c.merge(qa);
  c.merge(b.drainQueue());
  assert.equal(c.get('doc'), 'second');
});

test('merging the same record twice is idempotent', () => {
  const a = new Store('A');
  a.set('k', 1, 5);
  const q = a.drainQueue();
  const b = new Store('B');
  assert.equal(b.merge(q), 1);
  assert.equal(b.merge(q), 0);
  assert.equal(b.get('k'), 1);
});

test('local writes stay queued until drained', () => {
  const a = new Store('A');
  a.set('x', 1);
  a.set('y', 2);
  assert.equal(a.drainQueue().length, 2);
  assert.equal(a.drainQueue().length, 0);
});

test('merge order does not change the final snapshot', () => {
  const a = new Store('A');
  const b = new Store('B');
  a.set('doc', 'a1', 1);
  b.merge(a.drainQueue());
  a.set('doc', 'a2', 3);
  b.set('doc', 'b1', 2);
  const qa = a.drainQueue();
  const qb = b.drainQueue();
  const x = new Store('X');
  x.merge(qa); x.merge(qb);
  const y = new Store('Y');
  y.merge(qb); y.merge(qa);
  assert.deepEqual(x.snapshot(), y.snapshot());
  assert.equal(x.get('doc'), 'a2');
});

test('snapshot is sorted and a removal is a normal value', () => {
  const s = new Store('A');
  s.set('b', 2);
  s.set('a', 1);
  s.remove('b');
  assert.deepEqual(s.snapshot(), { a: 1, b: null });
});

test('vector clock records both clients after a sync', () => {
  const a = new Store('A');
  const b = new Store('B');
  a.set('k', 1);
  b.merge(a.drainQueue());
  b.set('k', 2);
  assert.equal(b.clock.A, 1);
  assert.equal(b.clock.B, 1);
});

console.log('OK ' + n + ' tests');
`;

const SYNC_DEMO = String.raw`'use strict';
const { Store } = require('./sync.js');

const a = new Store('A');
const b = new Store('B');
a.set('profile', { name: 'Alice' }, 10);
b.merge(a.drainQueue());          // B has seen A's edit
b.set('profile', { name: 'Bob' }, 20);
a.set('profile', { name: 'Alice-2' }, 30);   // offline, newer wall time
b.set('profile', { name: 'Bob-2' }, 30);     // offline, same time
const qa = a.drainQueue();
const qb = b.drainQueue();

const first = new Store('first');
first.merge(qa);
first.merge(qb);
const second = new Store('second');
second.merge(qb);
second.merge(qa);

const out = {
  clients: ['A', 'B'],
  queueLengths: [qa.length, qb.length],
  first: first.snapshot(),
  second: second.snapshot(),
  deterministic: JSON.stringify(first.snapshot()) === JSON.stringify(second.snapshot()),
  winner: first.get('profile').name,
};
console.log(JSON.stringify(out));
`;

export default [{
  id: 21,
  name: 'Offline-first sync with vector clocks',
  prompt: 'Build a small app data layer with local writes, a mutation queue and conflict resolution by last-writer-wins with vector clocks. Test with two simulated clients making conflicting edits offline and prove the merge is deterministic.',
  replies: [
    plan(['Write the vector-clock store', 'Write the two-client conflict test', 'Run the tests', 'Run the deterministic merge demo']),
    writeFile('sync.js', SYNC_JS),
    writeFile('sync.test.js', SYNC_TEST),
    bash(`${JSON.stringify(process.execPath)} sync.test.js`),
    writeFile('demo.js', SYNC_DEMO),
    bash(`${JSON.stringify(process.execPath)} demo.js`),
    readFile('demo.js'),
    done('Built sync.js with vector clocks and a mutation queue, plus sync.test.js (8 tests) and demo.js; the merge is deterministic across both merge orders.'),
  ],
  async check(dir, result, h) {
    if (!h.exists('sync.js')) return { pass: false, note: 'sync.js missing' };
    const test = await h.node('sync.test.js');
    const okCount = (test.stdout.match(/^ok \d+ - /gm) || []).length;
    const demo1 = await h.node('demo.js');
    const demo2 = await h.node('demo.js');
    let d1 = null;
    let d2 = null;
    try { d1 = JSON.parse(demo1.stdout.trim()); d2 = JSON.parse(demo2.stdout.trim()); } catch { /* note below */ }
    const deterministic = Boolean(d1 && d2 && d1.deterministic && d1.winner === 'Bob-2' && JSON.stringify(d1.first) === JSON.stringify(d1.second));
    const stable = JSON.stringify(d1) === JSON.stringify(d2);
    const storeOk = await h.node('--input-type=module', ['-e', "import('./sync.js').then(m=>process.exit(typeof m.Store==='function'?0:1)).catch(()=>process.exit(1))"]).catch(() => ({ code: 1 }));
    return {
      pass: test.code === 0 && /OK 8 tests/.test(test.stdout) && okCount === 8 && deterministic && stable && storeOk.code === 0,
      note: `tests=${test.code === 0 ? okCount : 'fail'} deterministic=${deterministic} stable=${stable}`,
      detail: test.code !== 0 ? test.stdout + test.stderr : (!deterministic ? demo1.stdout + demo2.stdout : undefined),
    };
  },
}, {
  id: 22,
  name: 'Regex parser rewritten as tokenizer + recursive descent',
  prompt: 'Take a config format that is parsed with a giant fragile regex, replace it with a proper tokenizer and recursive-descent parser, keep backwards compatibility, and test with 40 files including the malformed ones that used to silently pass.',
  timeoutMs: 90_000,
  async fixture(dir, h) {
    await fsp.mkdir(path.join(dir, 'fixtures'), { recursive: true });
    await fsp.mkdir(path.join(dir, 'expected'), { recursive: true });
    await fsp.writeFile(path.join(dir, 'legacy-parser.js'), LEGACY_PARSER);
    const valid = [];
    for (let n = 1; n <= 19; n++) {
      const cfg = {
        name: 'app-' + n,
        port: 8000 + n,
        enabled: n % 2 === 0,
        ratio: 1.5,
        note: n % 3 === 0 ? null : 'note ' + n,
        tags: ['a', 'b-' + n],
        server: { host: 'localhost', port: 9000 + n, secure: n % 5 === 0 },
      };
      let text = '# generated config ' + n + '\n';
      text += 'name = "' + cfg.name + '"\n';
      text += 'port = ' + cfg.port + '\n';
      text += 'enabled = ' + cfg.enabled + '\n';
      text += 'ratio = ' + cfg.ratio + '\n';
      text += 'note = ' + (cfg.note === null ? 'null' : '"' + cfg.note + '"') + '\n';
      text += 'tags = ["a", "b-' + n + '"]\n';
      text += '[server]\n';
      text += 'host = "localhost"\n';
      text += 'port = ' + (9000 + n) + '\n';
      text += 'secure = ' + (n % 5 === 0) + '\n';
      const file = 'valid-' + String(n).padStart(2, '0') + '.cfg';
      const expected = 'valid-' + String(n).padStart(2, '0') + '.json';
      await fsp.writeFile(path.join(dir, 'fixtures', file), text);
      await fsp.writeFile(path.join(dir, 'expected', expected), JSON.stringify(cfg, null, 2));
      valid.push({ file: 'valid-' + String(n).padStart(2, '0'), expected: 'valid-' + String(n).padStart(2, '0'), legacyCompatible: true });
    }
    // One valid file with every escape: the old regex parser never decoded
    // these, so correctness is checked against expected JSON, not legacy.
    const escapeText = 'name = "escapes"\nnote = "line\\nbreak\\t\\"quoted\\" \\\\ \\u0041"\n[server]\nhost = "localhost"\n';
    const escapeExpected = { name: 'escapes', note: 'line\nbreak\t"quoted" \\ A', server: { host: 'localhost' } };
    await fsp.writeFile(path.join(dir, 'fixtures', 'valid-20.cfg'), escapeText);
    await fsp.writeFile(path.join(dir, 'expected', 'valid-20.json'), JSON.stringify(escapeExpected, null, 2));
    valid.push({ file: 'valid-20', expected: 'valid-20', legacyCompatible: false });
    const malformed = [
      'port = 80x',
      'name = "unterminated',
      'name = "bad\\qescape"',
      'enabled = maybe',
      'tags = ["a",]',
      'tags = ["a" "b"]',
      'port = ',
      '= 5',
      '[server',
      'name = "one"\nname = "two"',
      'tags = [1,2',
      'name = "a" trailing',
      'port = 1 2',
      'flag = TRUE',
      'a.b = 1',
      'port = 0x10',
      'port = 1e',
      "name = 'single'",
      '[server] extra',
      'port = 8080 # inline comment',
    ];
    for (let i = 0; i < malformed.length; i++) {
      const file = 'bad-' + String(i + 1).padStart(2, '0') + '.cfg';
      await fsp.writeFile(path.join(dir, 'fixtures', file), malformed[i] + '\n');
    }
    await fsp.writeFile(path.join(dir, 'fixtures', 'manifest.json'), JSON.stringify({
      valid,
      malformed: malformed.map((_, i) => 'bad-' + String(i + 1).padStart(2, '0')),
    }, null, 2));
  },
  replies: [
    plan(['Read the legacy regex parser and a sample fixture', 'Write the tokenizer and recursive-descent parser', 'Write the 40-file compatibility test', 'Run the test']),
    readFile('legacy-parser.js'),
    readFile('fixtures/valid-01.cfg'),
    writeFile('config-parser.js', CONFIG_PARSER),
    writeFile('test.js', CONFIG_TEST),
    bash(`${JSON.stringify(process.execPath)} test.js`),
    done('Replaced the regex parser with a tokenizer and recursive-descent parser; all 20 valid files keep their old output, all 20 previously-accepted malformed files are rejected with line and column, and the test prints 40/40.'),
  ],
  async check(dir, result, h) {
    if (!h.exists('config-parser.js')) return { pass: false, note: 'config-parser.js missing' };
    const test = await h.node('test.js');
    const manifest = JSON.parse(await h.read('fixtures/manifest.json'));
    const files = (await fsp.readdir(path.join(dir, 'fixtures'))).filter((f) => f.endsWith('.cfg'));
    const probe = await h.node('-e', [CONFIG_PROBE]);
    const ok = test.code === 0 && /valid=20 malformed=20 total=40/.test(test.stdout) && files.length === 40 && probe.code === 0;
    return {
      pass: ok,
      note: `40 fixtures, test exit=${test.code}, independent probe exit=${probe.code}`,
      detail: !ok ? test.stdout + test.stderr + probe.stdout + probe.stderr : undefined,
    };
  },
}, {
  id: 23,
  name: 'CI pipeline with local runner',
  prompt: 'Write a CI config that lints, typechecks, tests on two Node versions, builds, and caches dependencies, plus a local runner script that reproduces the same steps without the CI service. Prove the local runner catches an intentionally introduced failure.',
  timeoutMs: 90_000,
  async fixture(dir) {
    await fsp.mkdir(path.join(dir, 'src'), { recursive: true });
    await fsp.mkdir(path.join(dir, 'scripts'), { recursive: true });
    await fsp.mkdir(path.join(dir, 'test'), { recursive: true });
    await fsp.writeFile(path.join(dir, 'package.json'), PKG_JSON);
    await fsp.writeFile(path.join(dir, 'package-lock.json'), LOCK_JSON);
    await fsp.writeFile(path.join(dir, 'src', 'math.js'), MATH_JS);
    await fsp.writeFile(path.join(dir, 'src', 'runtime.js'), RUNTIME_JS);
    await fsp.writeFile(path.join(dir, 'scripts', 'lint.js'), LINT_JS);
    await fsp.writeFile(path.join(dir, 'scripts', 'typecheck.js'), TYPECHECK_JS);
    await fsp.writeFile(path.join(dir, 'scripts', 'build.js'), BUILD_JS);
    await fsp.writeFile(path.join(dir, 'test', 'math.test.js'), MATH_TEST);
    await fsp.writeFile(path.join(dir, 'test', 'runtime.test.js'), RUNTIME_TEST);
  },
  replies: [
    plan(['Add the GitHub Actions workflow', 'Add a local runner with the same steps', 'Prove it fails on an injected failure and passes after restoring']),
    readFile('package.json'),
    writeFile('.github/workflows/ci.yml', CI_YAML),
    writeFile('ci-local.sh', CI_LOCAL),
    writeFile('prove.js', CI_PROVE),
    bash('bash ci-local.sh'),
    bash(`${JSON.stringify(process.execPath)} prove.js`),
    done('Added .github/workflows/ci.yml (lint, typecheck, tests on Node 20 and 22, build, npm cache) and ci-local.sh with the same steps; prove.js shows the runner passing, failing with an injected test, and passing again after restoring.'),
  ],
  async check(dir, result, h) {
    const yamlOk = h.exists('.github/workflows/ci.yml')
      ? (/node-version:\s*\[\s*20\.x\s*,\s*22\.x\s*\]/.test(await h.read('.github/workflows/ci.yml'))
        && /(?:actions\/setup-node|actions\/cache)/.test(await h.read('.github/workflows/ci.yml'))
        && /npm run lint/.test(await h.read('.github/workflows/ci.yml'))
        && /npm run typecheck/.test(await h.read('.github/workflows/ci.yml'))
        && /npm (?:test|run test)/.test(await h.read('.github/workflows/ci.yml'))
        && /npm run build/.test(await h.read('.github/workflows/ci.yml')))
      : false;
    if (!h.exists('ci-local.sh')) return { pass: false, note: 'ci-local.sh missing' };
    const pass1 = await h.run('bash', ['ci-local.sh']);
    const simulated = /node-20-sim/.test(pass1.stdout);
    await fsp.writeFile(path.join(dir, 'test', 'injected-failure.test.js'),
      "const { test } = require('node:test');\nconst assert = require('node:assert');\ntest('injected', () => assert.equal(1, 2));\n");
    const broken = await h.run('bash', ['ci-local.sh']);
    await fsp.rm(path.join(dir, 'test', 'injected-failure.test.js'), { force: true });
    const pass2 = await h.run('bash', ['ci-local.sh']);
    const ok = yamlOk && pass1.code === 0 && simulated && broken.code !== 0 && pass2.code === 0;
    return {
      pass: ok,
      note: `yaml=${yamlOk} simulated20=${simulated} pass=${pass1.code} injected=${broken.code} restored=${pass2.code}`,
      detail: !ok ? 'pass1:\n' + pass1.stdout + pass1.stderr + '\nbroken:\n' + broken.stdout + broken.stderr : undefined,
    };
  },
}, {
  id: 24,
  name: 'Security audit with fixes',
  prompt: 'Audit a small deliberately vulnerable web app (SQLi, path traversal, command injection, weak session handling), write a finding per issue with a reproduction, then fix each one and show the exploit script failing after the fix.',
  timeoutMs: 90_000,
  async fixture(dir) {
    await fsp.mkdir(path.join(dir, 'public'), { recursive: true });
    await fsp.writeFile(path.join(dir, 'app-vulnerable.js'), VULN_APP);
    await fsp.writeFile(path.join(dir, 'public', 'hello.txt'), 'hello from public\n');
    await fsp.writeFile(path.join(dir, 'secret.txt'), 'TOP-SECRET-TOKEN-9f3a\n');
  },
  replies: [
    plan(['Read the app', 'Write an exploit that reproduces all four issues', 'Fix the app, keep normal flow working', 'Write the audit findings']),
    readFile('app-vulnerable.js'),
    writeFile('exploit.js', EXPLOIT_JS),
    bash(`${JSON.stringify(process.execPath)} exploit.js --vulnerable`),
    writeFile('app.js', FIXED_APP),
    writeFile('normal.js', NORMAL_JS),
    bash(`${JSON.stringify(process.execPath)} normal.js`),
    bash(`${JSON.stringify(process.execPath)} exploit.js`),
    writeFile('AUDIT.md', AUDIT_MD),
    done('Found and fixed four issues: SQL injection in /user, path traversal in /file, command injection in /resolve, and a fixed guessable session cookie. exploit.js reports 4 successful attacks against app-vulnerable.js and 0 against app.js; normal.js still passes.'),
  ],
  async check(dir, result, h) {
    const before = await attackAll(dir, 'app-vulnerable.js');
    const after = await attackAll(dir, 'app.js');
    const normal = await h.node('normal.js');
    const audit = h.exists('AUDIT.md') ? await h.read('AUDIT.md') : '';
    const findings = (audit.match(/^## Finding /gm) || []).length;
    const named = ['SQL injection', 'path traversal', 'command injection', 'session'].every((k) => new RegExp(k, 'i').test(audit));
    const beforeOk = before.sql && before.traversal && before.command && before.session;
    const afterOk = !after.sql && !after.traversal && !after.command && !after.session;
    const ok = beforeOk && afterOk && normal.code === 0 && findings === 4 && named;
    return {
      pass: ok,
      note: `vulnerable=${Object.values(before).filter(Boolean).length}/4 fixed=${Object.values(after).filter(Boolean).length}/4 normal=${normal.code} findings=${findings}`,
      detail: !ok ? 'before=' + JSON.stringify(before) + ' after=' + JSON.stringify(after) + '\nnormal: ' + normal.stdout + normal.stderr + '\naudit:\n' + audit.slice(0, 500) : undefined,
    };
  },
}, {
  id: 25,
  name: 'Multi-service integration with exactly-once and teardown',
  prompt: 'Build a docker-free integration harness that starts three local processes (API, worker, fake queue), runs an end-to-end flow, asserts the message was processed exactly once, and tears everything down cleanly even when a step fails.',
  timeoutMs: 90_000,
  async fixture(dir) {
    await fsp.mkdir(path.join(dir, 'run'), { recursive: true });
  },
  replies: [
    plan(['Write the fake queue', 'Write the API and the worker', 'Write the harness with failure injection', 'Run the end-to-end test']),
    writeFile('queue.js', QUEUE_JS),
    writeFile('api.js', API_JS),
    writeFile('worker.js', WORKER_JS),
    writeFile('run-e2e.js', RUN_E2E),
    writeFile('test-e2e.js', TEST_E2E),
    bash(`${JSON.stringify(process.execPath)} test-e2e.js`),
    done('Built api.js, queue.js, worker.js and run-e2e.js. The queue delivers the message twice; the worker dedupes by id so the API count stays 1. The harness kills all three processes in a finally block; test-e2e.js shows exactly-once and teardown passing, including after an injected failure.'),
  ],
  async check(dir, result, h) {
    if (!h.exists('queue.js') || !h.exists('api.js') || !h.exists('worker.js')) {
      return { pass: false, note: 'one of queue.js/api.js/worker.js is missing' };
    }
    const test = await h.node('test-e2e.js');
    const normal = await h.node('run-e2e.js');
    const normalResult = JSON.parse(await h.read('run/result.json'));
    const normalDead = normalResult.pids.every((pid) => !pidAlive(pid));
    const fail = await h.node('run-e2e.js', ['--fail-after-start']);
    const failResult = JSON.parse(await h.read('run/result.json'));
    const failDead = failResult.pids.every((pid) => !pidAlive(pid));
    const ok = test.code === 0
      && /exactly-once OK/.test(test.stdout)
      && /teardown OK/.test(test.stdout)
      && normal.code === 0
      && normalResult.count === 1
      && normalResult.cleaned === true
      && normalDead
      && fail.code !== 0
      && failResult.cleaned === true
      && failDead
      && new Set(normalResult.pids).size === 3;
    return {
      pass: ok,
      note: `test=${test.code} count=${normalResult.count} normalCleaned=${normalResult.cleaned} failExit=${fail.code} failCleaned=${failResult.cleaned} pids=${normalResult.pids.length}`,
      detail: !ok ? test.stdout + test.stderr + '\nnormal=' + JSON.stringify(normalResult) + '\nfail=' + JSON.stringify(failResult) : undefined,
    };
  },
}];

/* ---------- helpers for the security-audit case ---------- */

async function startApp(dir, file) {
  const child = spawn(process.execPath, [file], {
    cwd: dir,
    env: { ...process.env, PORT: '0' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let buffer = '';
  child.stderr.on('data', () => {});
  const port = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('app did not start: ' + buffer)), 5000);
    child.stdout.on('data', (chunk) => {
      buffer += chunk;
      const match = buffer.match(/listening (\d+)/);
      if (match) { clearTimeout(timer); resolve(Number(match[1])); }
    });
    child.on('exit', (code) => { clearTimeout(timer); reject(new Error('app exited ' + code + ': ' + buffer)); });
  });
  return {
    port,
    stop: () => new Promise((resolve) => {
      child.once('exit', resolve);
      try { child.kill('SIGKILL'); } catch { /* already gone */ }
      setTimeout(resolve, 500);
    }),
  };
}

async function attackAll(dir, file) {
  const app = await startApp(dir, file);
  const base = 'http://127.0.0.1:' + app.port;
  const out = { sql: false, traversal: false, command: false, session: false };
  try {
    const sql = await fetch(base + '/user?id=' + encodeURIComponent("0 UNION SELECT 9, 'pwned', 'admin'"));
    out.sql = (await sql.text()).includes('pwned');
    const traversal = await fetch(base + '/file?name=' + encodeURIComponent('../secret.txt'));
    out.traversal = (await traversal.text()).includes('TOP-SECRET');
    await fetch(base + '/resolve?host=' + encodeURIComponent('localhost; touch pwned'));
    await new Promise((r) => setTimeout(r, 200));
    out.command = existsSync(path.join(dir, 'pwned'));
    const admin = await fetch(base + '/admin', { headers: { cookie: 'sid=admin' } });
    out.session = admin.status === 200;
  } finally {
    await app.stop();
    await fsp.rm(path.join(dir, 'pwned'), { force: true });
  }
  return out;
}

function pidAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}
