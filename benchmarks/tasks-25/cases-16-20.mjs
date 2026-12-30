/**
 * Cases 16-20 for the 25-prompt harness.
 *
 * Each deliverable is written by the scripted model through real CLI tools
 * (write_file / read_file / bash) and then verified by a check that runs the
 * artifact itself. Nothing here trusts the final prose.
 */
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { bash, done, readFile, writeFile, plan } from './shared.mjs';

/* ================================================================== */
/* 16. Static site generator                                          */
/* ================================================================== */

const SSG = String.raw`'use strict';
const fs = require('fs');
const path = require('path');

const root = __dirname;
const postsDir = path.join(root, 'posts');
const outDir = path.join(root, 'dist');

function esc(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function parseFrontMatter(raw, file) {
  const m = raw.match(/^---\n([\s\S]*?)\n---\n?([\s\S]*)$/);
  if (!m) throw new Error('missing front matter: ' + file);
  const meta = {};
  for (const line of m[1].split('\n')) {
    const i = line.indexOf(':');
    if (i === -1) continue;
    meta[line.slice(0, i).trim()] = line.slice(i + 1).trim();
  }
  const tags = String(meta.tags || '').split(',').map((t) => t.trim()).filter(Boolean);
  return { title: meta.title || file, date: meta.date || '2026-01-01', tags, body: m[2] };
}

function renderBody(body) {
  const blocks = String(body).trim().split(/\n\s*\n/);
  return blocks.map((block) => {
    const t = block.trim();
    if (t.startsWith('### ')) return '<h3>' + esc(t.slice(4)) + '</h3>';
    if (t.startsWith('## ')) return '<h2>' + esc(t.slice(3)) + '</h2>';
    if (t.startsWith('# ')) return '<h1>' + esc(t.slice(2)) + '</h1>';
    const inline = esc(t).replace(/\[([^\]]+)\]\(([^)]+)\)/g, '<a href="$2">$1</a>');
    return '<p>' + inline.replace(/\n/g, ' ') + '</p>';
  }).join('\n');
}

function page(title, body) {
  return '<!doctype html>\n<html><head><meta charset="utf-8"><title>' + esc(title) + '</title></head>\n' +
    '<body><nav><a href="index.html">Home</a></nav>\n' + body + '\n</body></html>\n';
}

function main() {
  const files = fs.readdirSync(postsDir).filter((f) => f.endsWith('.md')).sort();
  const posts = files.map((file) => {
    const parsed = parseFrontMatter(fs.readFileSync(path.join(postsDir, file), 'utf8'), file);
    return { ...parsed, file, slug: file.replace(/\.md$/, '') };
  });
  const slugs = new Set(posts.map((p) => p.slug));

  const broken = [];
  for (const p of posts) {
    for (const m of p.body.matchAll(/\[([^\]]*)\]\(([^)]+)\)/g)) {
      const href = m[2];
      if (/^(https?:|mailto:|#)/.test(href) || !href.endsWith('.html')) continue;
      const target = href.split('#')[0];
      if (target !== 'index.html' && !slugs.has(target.replace(/\.html$/, ''))) {
        broken.push(p.file + ' -> ' + href);
      }
    }
  }
  if (broken.length) {
    const msg = 'broken link: ' + broken.join('\nbroken link: ');
    fs.writeFileSync(path.join(root, 'build.log'), msg + '\n');
    console.error(msg);
    process.exit(1);
  }

  fs.rmSync(outDir, { recursive: true, force: true });
  fs.mkdirSync(outDir, { recursive: true });

  for (const p of posts) {
    const tagLinks = p.tags.map((t) => '<a href="tags/' + t + '.html">' + esc(t) + '</a>').join(' ');
    const html = page(p.title, '<article><h1>' + esc(p.title) + '</h1>\n<p class="date">' + esc(p.date) + '</p>\n' +
      renderBody(p.body) + '\n<p class="tags">Tags: ' + tagLinks + '</p></article>');
    fs.writeFileSync(path.join(outDir, p.slug + '.html'), html);
  }

  const list = posts.slice().sort((a, b) => b.date.localeCompare(a.date))
    .map((p) => '<li><a href="' + p.slug + '.html">' + esc(p.title) + '</a> <small>' + esc(p.date) + '</small></li>')
    .join('\n');
  fs.writeFileSync(path.join(outDir, 'index.html'), page('Posts', '<h1>Posts</h1>\n<ul>\n' + list + '\n</ul>'));

  const tags = new Map();
  for (const p of posts) for (const t of p.tags) {
    if (!tags.has(t)) tags.set(t, []);
    tags.get(t).push(p);
  }
  fs.mkdirSync(path.join(outDir, 'tags'), { recursive: true });
  for (const [tag, list] of tags) {
    const items = list.map((p) => '<li><a href="../' + p.slug + '.html">' + esc(p.title) + '</a></li>').join('\n');
    fs.writeFileSync(path.join(outDir, 'tags', tag + '.html'), page('Tag: ' + tag, '<h1>Tag: ' + esc(tag) + '</h1>\n<ul>' + items + '</ul>'));
  }

  const urls = posts.map((p) => '  <url><loc>https://example.test/' + p.slug + '.html</loc><lastmod>' + p.date + '</lastmod></url>').join('\n');
  fs.writeFileSync(path.join(outDir, 'sitemap.xml'),
    '<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n' + urls + '\n</urlset>\n');

  const items = posts.map((p) => '    <item><title>' + esc(p.title) + '</title><link>https://example.test/' + p.slug +
    '.html</link><pubDate>' + p.date + '</pubDate><guid>https://example.test/' + p.slug + '.html</guid></item>').join('\n');
  fs.writeFileSync(path.join(outDir, 'rss.xml'),
    '<?xml version="1.0" encoding="UTF-8"?>\n<rss version="2.0"><channel><title>Posts</title>' +
    '<link>https://example.test/</link><description>Posts</description>\n' + items + '\n</channel></rss>\n');

  console.log('built ' + posts.length + ' posts, ' + tags.size + ' tags');
}

main();
`;

const POST16_FIXED = `---
title: Post 30: The Last One
date: 2026-01-30
tags: gamma, common
---
# Post 30

The final post links back to the [first post](post-01.html) and the [index](index.html).
`;

async function fixture16(dir) {
  const posts = path.join(dir, 'posts');
  await fs.mkdir(posts, { recursive: true });
  const tags = ['alpha', 'beta', 'gamma'];
  for (let i = 1; i <= 30; i++) {
    const n = String(i).padStart(2, '0');
    const tag = tags[(i - 1) % 3];
    const next = i < 30 ? `post-${String(i + 1).padStart(2, '0')}.html` : 'post-01.html';
    await fs.writeFile(path.join(posts, `post-${n}.md`), i === 30
      ? `---\ntitle: Post 30: The Last One\ndate: 2026-01-30\ntags: gamma, common\n---\n# Post 30\n\nThe final post links to a [missing page](missing-page.html) and back to the [first](post-01.html).\n`
      : `---\ntitle: Post ${i}: Topic ${n}\ndate: 2026-01-${n}\ntags: ${tag}, common\n---\n# Post ${i}\n\nThis is post ${i}. Read the [next post](${next}) or go [home](index.html).\n\nAnother paragraph with *no* broken links.\n`);
  }
}

const case16 = {
  id: 16,
  name: 'Static site generator',
  prompt: 'Build a generator that takes Markdown with front matter, produces HTML with a sitemap, RSS and per-post tags, and fails the build on broken internal links. Test with 30 posts and an intentionally broken link.',
  timeoutMs: 90_000,
  fixture: fixture16,
  replies: [
    plan(['Read the broken post', 'Write the generator', 'Build once to prove the broken link fails', 'Fix the link and rebuild']),
    readFile('posts/post-30.md'),
    writeFile('ssg.js', SSG),
    bash('node ssg.js > build-first.txt 2>&1; echo exit=$? > build-first.status'),
    bash("sed -i 's|(missing-page.html)|(post-01.html)|' posts/post-30.md"),
    writeFile('posts/post-30.md', POST16_FIXED),
    bash('node ssg.js'),
    done('The generator failed on the broken link in post-30.md, I fixed that link to post-01.html, and the rebuild now emits 30 pages, sitemap, RSS and tag pages.'),
  ],
  async check(dir, result, h) {
    const status = (await h.read('build-first.status').catch(() => '')).trim();
    const firstLog = await h.read('build-first.txt').catch(() => '');
    const failedFirst = status === 'exit=1' && /broken link/.test(firstLog) && /missing-page\.html/.test(firstLog);

    const run = await h.run('node', ['ssg.js']);
    if (run.code !== 0) return { pass: false, note: 'rebuild failed: ' + (run.stderr || run.stdout).slice(0, 300) };

    const dist = path.join(dir, 'dist');
    const entries = await fs.readdir(dist, { withFileTypes: true });
    const pages = entries.filter((e) => e.isFile() && /^post-\d+\.html$/.test(e.name)).map((e) => e.name);
    const sitemap = await h.read('dist/sitemap.xml').catch(() => '');
    const rss = await h.read('dist/rss.xml').catch(() => '');
    const locs = (sitemap.match(/<url>/g) || []).length;
    const items = (rss.match(/<item>/g) || []).length;

    const tagPages = ['alpha', 'beta', 'gamma', 'common'].filter((t) => h.exists(`dist/tags/${t}.html`));
    const common = await h.read('dist/tags/common.html').catch(() => '');
    const commonLinks = (common.match(/<li>/g) || []).length;

    const broken = [];
    for (const e of entries.filter((x) => x.isFile() && x.name.endsWith('.html'))) {
      const html = await fs.readFile(path.join(dist, e.name), 'utf8');
      for (const m of html.matchAll(/href="([^"]+\.html)"/g)) {
        const href = m[1];
        if (href.startsWith('http')) continue;
        const target = path.resolve(dist, href);
        try { await fs.access(target); } catch { broken.push(e.name + ' -> ' + href); }
      }
    }
    const pass = failedFirst && run.code === 0 && pages.length === 30 && locs === 30 &&
      items === 30 && tagPages.length === 4 && commonLinks === 30 && broken.length === 0 &&
      sitemap.includes('post-30.html') && rss.includes('Post 30: The Last One');
    return {
      pass,
      note: failedFirst
        ? `${pages.length} pages, sitemap ${locs}, rss ${items}, ${tagPages.length} tag pages, ${broken.length} broken links after fix`
        : `first build did not fail on the broken link (status=${status || 'missing'})`,
      detail: broken.length ? 'unresolved: ' + broken.slice(0, 5).join(', ') : undefined,
    };
  },
};

/* ================================================================== */
/* 17. Binary protocol                                                */
/* ================================================================== */

const PROTOCOL17 = String.raw`'use strict';
const net = require('net');

const MAGIC = Buffer.from('TC25');
const VERSION = 1;
const MAX_PAYLOAD = 65536;
const HEADER = 10; // magic 4 + version 1 + type 1 + length 4

let TABLE = null;
function crcTable() {
  if (TABLE) return TABLE;
  TABLE = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    TABLE[n] = c >>> 0;
  }
  return TABLE;
}
function crc32(buf) {
  const t = crcTable();
  let c = 0xffffffff;
  for (const b of buf) c = t[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function u32(n) {
  const b = Buffer.alloc(4);
  b.writeUInt32BE(n >>> 0, 0);
  return b;
}
function encode(type, payload) {
  const body = payload ? Buffer.from(payload) : Buffer.alloc(0);
  if (body.length > MAX_PAYLOAD) throw new Error('payload too large');
  const head = Buffer.concat([MAGIC, Buffer.from([VERSION, type]), u32(body.length), body]);
  return Buffer.concat([head, u32(crc32(head))]);
}
function decode(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < HEADER + 4) throw new Error('short frame');
  if (!buf.subarray(0, 4).equals(MAGIC)) throw new Error('bad magic');
  if (buf[4] !== VERSION) throw new Error('unsupported version ' + buf[4]);
  const len = buf.readUInt32BE(6);
  if (len > MAX_PAYLOAD) throw new Error('payload too large');
  if (buf.length < HEADER + len + 4) throw new Error('truncated frame');
  const head = buf.subarray(0, HEADER + len);
  const want = buf.readUInt32BE(HEADER + len);
  if (crc32(head) !== want) throw new Error('bad crc');
  return { version: buf[4], type: buf[5], payload: head.subarray(HEADER) };
}

class Client {
  constructor(port, host = '127.0.0.1') {
    this.port = port; this.host = host; this.buf = Buffer.alloc(0);
    this.waiters = [];
  }
  connect() {
    return new Promise((resolve, reject) => {
      this.sock = net.connect(this.port, this.host);
      this.sock.once('connect', resolve);
      this.sock.once('error', reject);
      this.sock.on('data', (chunk) => {
        this.buf = Buffer.concat([this.buf, chunk]);
        while (this.buf.length >= HEADER + 4) {
          try {
            const len = this.buf.readUInt32BE(6);
            const total = HEADER + len + 4;
            if (this.buf.length < total) break;
            const frame = this.buf.subarray(0, total);
            this.buf = this.buf.subarray(total);
            const msg = decode(frame);
            const w = this.waiters.shift();
            if (w) w.resolve(msg); else this.last = msg;
          } catch (err) {
            this.buf = Buffer.alloc(0);
            const w = this.waiters.shift();
            if (w) w.reject(err); else this.lastError = err;
          }
        }
      });
    });
  }
  request(type, payload) {
    return new Promise((resolve, reject) => {
      this.waiters.push({ resolve, reject });
      this.sock.write(encode(type, payload));
    });
  }
  close() { this.sock.end(); }
}

module.exports = { MAGIC, VERSION, MAX_PAYLOAD, encode, decode, crc32, Client };
`;

const SERVER17 = String.raw`'use strict';
const net = require('net');
const { decode, encode, VERSION } = require('./protocol.js');

function startServer(port = 0) {
  const server = net.createServer((sock) => {
    let buf = Buffer.alloc(0);
    sock.on('data', (chunk) => {
      buf = Buffer.concat([buf, chunk]);
      for (;;) {
        if (buf.length < 14) return;
        let len;
        try { len = buf.readUInt32BE(6); } catch { sock.destroy(); return; }
        if (len > 65536) { sock.destroy(); return; }
        const total = 10 + len + 4;
        if (buf.length < total) return;
        const frame = buf.subarray(0, total);
        buf = buf.subarray(total);
        let msg;
        try { msg = decode(frame); } catch { sock.destroy(); return; }
        if (msg.version !== VERSION) { sock.destroy(); return; }
        if (msg.type === 1) sock.write(encode(2, msg.payload));
        else sock.write(encode(3, Buffer.from('unknown type')));
      }
    });
    sock.on('error', () => {});
  });
  return new Promise((resolve) => {
    server.listen(port, '127.0.0.1', () => resolve({ server, port: server.address().port }));
  });
}

if (require.main === module) {
  startServer(0).then(({ port }) => console.log('listening ' + port));
}

module.exports = { startServer };
`;

const FUZZ17 = String.raw`'use strict';
const { encode, decode, MAX_PAYLOAD, Client } = require('./protocol.js');
const { startServer } = require('./server.js');

function malformed() {
  const out = [];
  const good = encode(1, Buffer.from('hello'));
  const badCrc = Buffer.from(good); badCrc[badCrc.length - 1] ^= 0xff;
  out.push(['bad crc', badCrc]);
  out.push(['short', good.subarray(0, 5)]);
  const badMagic = Buffer.from(good); badMagic[0] = 0x00;
  out.push(['bad magic', badMagic]);
  const badVersion = Buffer.from(good); badVersion[4] = 9;
  out.push(['bad version', badVersion]);
  const huge = Buffer.from(good); huge.writeUInt32BE(MAX_PAYLOAD + 1, 6);
  out.push(['huge length', huge]);
  out.push(['empty', Buffer.alloc(0)]);
  for (let i = 0; i < 600; i++) {
    const frame = Buffer.from(good);
    const at = 4 + (i % (frame.length - 4));
    frame[at] ^= (i % 251) + 1;
    out.push(['mutation ' + i, frame]);
  }
  return out;
}

async function main() {
  const cases = malformed();
  let rejected = 0;
  for (const [name, frame] of cases) {
    let threw = false;
    try { decode(frame); } catch { threw = true; }
    if (!threw) { console.error('accepted malformed frame: ' + name); process.exit(1); }
    rejected++;
  }

  const { server, port } = await startServer(0);
  const client = new Client(port);
  await client.connect();
  let valid = 0;
  for (let i = 0; i < 100; i++) {
    const payload = Buffer.from('payload-' + i);
    const reply = await client.request(1, payload);
    if (!reply.payload.equals(payload)) { console.error('mismatch at ' + i); process.exit(1); }
    valid++;
  }
  client.close();
  await new Promise((r) => server.close(r));
  console.log(JSON.stringify({ valid, rejected, crashes: 0 }));
}

main().catch((err) => { console.error(err); process.exit(1); });
`;

const case17 = {
  id: 17,
  name: 'Binary protocol client',
  prompt: 'Implement a small binary protocol client (length-prefixed frames, CRC32, versioning) against a local test server you also write. Include a fuzzer that feeds malformed frames and prove the client rejects them without crashing.',
  timeoutMs: 60_000,
  replies: [
    plan(['Define the frame format with CRC32 and version', 'Write the server', 'Write the fuzzer and end-to-end client test', 'Run it']),
    writeFile('protocol.js', PROTOCOL17),
    writeFile('server.js', SERVER17),
    writeFile('fuzz.js', FUZZ17),
    bash('node fuzz.js'),
    done('Length-prefixed frames with magic, version and CRC32; 100 valid round trips and 606 malformed frames rejected without a crash.'),
  ],
  async check(dir, result, h) {
    const run = await h.run('node', ['fuzz.js']);
    let stats = null;
    try { stats = JSON.parse(run.stdout.trim().split('\n').at(-1)); } catch { /* reported below */ }
    if (run.code !== 0 || !stats) {
      return { pass: false, note: 'fuzzer failed: ' + (run.stderr || run.stdout).slice(0, 300) };
    }
    // Independent protocol probes, not the fuzzer's own list.
    const probe = `
const assert = require('node:assert');
const p = require('./protocol.js');
const good = p.encode(1, Buffer.from('abc'));
assert.equal(p.decode(good).payload.toString(), 'abc');
const flip = (b, i) => { const c = Buffer.from(b); c[i] ^= 0xff; return c; };
for (const [what, buf] of [
  ['crc', flip(good, good.length - 1)],
  ['magic', flip(good, 0)],
  ['version', flip(good, 4)],
  ['truncated', good.subarray(0, good.length - 3)],
  ['short', Buffer.from([1, 2, 3])],
]) {
  assert.throws(() => p.decode(buf), undefined, what);
}
const big = Buffer.from(good); big.writeUInt32BE(p.MAX_PAYLOAD + 1, 6);
assert.throws(() => p.decode(big));
const crc = p.crc32(Buffer.from('123456789'));
assert.equal(crc, 0xcbf43926);
console.log('protocol-probes-ok');
`;
    await fs.writeFile(path.join(dir, '.check17.cjs'), probe);
    const probes = await h.run('node', ['.check17.cjs']);
    const pass = stats.valid === 100 && stats.rejected >= 600 && stats.crashes === 0 &&
      probes.code === 0 && /protocol-probes-ok/.test(probes.stdout);
    return {
      pass,
      note: `${stats.valid} valid round trips, ${stats.rejected} malformed rejected, independent probes ${probes.code === 0 ? 'pass' : 'fail'}`,
      detail: probes.code === 0 ? undefined : probes.stderr,
    };
  },
};

/* ================================================================== */
/* 18. Profiling and optimisation                                     */
/* ================================================================== */

const WORKLOAD18 = String.raw`'use strict';
// Fixed workload: same seed and size on every run.
function numbers(n = 30000) {
  let s = 123456789;
  const out = [];
  for (let i = 0; i < n; i++) {
    s = (Math.imul(1103515245, s) + 12345) >>> 0;
    out.push(s % 100000);
  }
  return out;
}
module.exports = { numbers };
`;

const SLOW18 = String.raw`'use strict';
const { numbers } = require('./workload.js');

function sortSlow(input) {
  const a = input.slice();
  for (let i = 0; i < a.length; i++) {
    let swapped = false;
    for (let j = 0; j < a.length - 1 - i; j++) {
      if (a[j] > a[j + 1]) {
        const t = a[j];
        a[j] = a[j + 1];
        a[j + 1] = t;
        swapped = true;
      }
    }
    if (!swapped) break;
  }
  return a;
}

const sorted = sortSlow(numbers());
process.stdout.write(JSON.stringify(sorted) + '\n');
`;

const FAST18 = String.raw`'use strict';
const { numbers } = require('./workload.js');

function sortFast(input) {
  return input.slice().sort((a, b) => a - b);
}

const sorted = sortFast(numbers());
process.stdout.write(JSON.stringify(sorted) + '\n');
`;

const BENCH18 = String.raw`'use strict';
const { execFileSync } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const { performance } = require('perf_hooks');

function run(file) {
  const t0 = performance.now();
  const out = execFileSync(process.execPath, [file], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  return { ms: performance.now() - t0, out };
}

const slow = run('slow.js');
const fast = run('fast.js');
const hash = (s) => crypto.createHash('sha256').update(s).digest('hex');
const same = slow.out === fast.out && hash(slow.out) === hash(fast.out);
const speedup = slow.ms / fast.ms;
fs.writeFileSync('profile.txt', [
  'Hot path: sortSlow in slow.js is a bubble sort; the inner compare/swap loop is O(n^2)',
  'over the 30,000-number workload. It was replaced with the native Array.prototype.sort',
  'comparator (O(n log n)); the sorted output is byte-identical.',
  'slow=' + slow.ms.toFixed(1) + 'ms fast=' + fast.ms.toFixed(1) + 'ms speedup=' + speedup.toFixed(2) + 'x',
].join('\n') + '\n');
console.log(JSON.stringify({ slowMs: slow.ms, fastMs: fast.ms, speedup, same, sha256: hash(slow.out) }));
`;

const case18 = {
  id: 18,
  name: 'Profiling and optimisation',
  prompt: 'Profile a slow script (built from a deliberately naive implementation), find the hot path, optimise it, and prove a 10x speedup on a fixed workload while keeping the output byte-identical.',
  timeoutMs: 90_000,
  async fixture(dir) {
    await fs.writeFile(path.join(dir, 'workload.js'), WORKLOAD18);
    await fs.writeFile(path.join(dir, 'slow.js'), SLOW18);
  },
  replies: [
    readFile('slow.js'),
    writeFile('fast.js', FAST18),
    writeFile('benchmark.js', BENCH18),
    bash('node benchmark.js'),
    done('The bubble sort was the hot path; native sort produces identical output with a large speedup.'),
  ],
  async check(dir, result, h) {
    const t0 = Date.now();
    const slow = await h.run('node', ['slow.js']);
    const slowMs = Date.now() - t0;
    const t1 = Date.now();
    const fast = await h.run('node', ['fast.js']);
    const fastMs = Date.now() - t1;
    if (slow.code !== 0 || fast.code !== 0) {
      return { pass: false, note: 'sort scripts failed: ' + (slow.stderr || fast.stderr).slice(0, 300) };
    }
    let sorted = null;
    try { sorted = JSON.parse(slow.stdout); } catch { /* below */ }
    const ordered = Array.isArray(sorted) && sorted.every((v, i) => i === 0 || sorted[i - 1] <= v);
    const identical = slow.stdout === fast.stdout;
    const profile = await h.read('profile.txt').catch(() => '');
    const mentionsHotPath = /bubble/i.test(profile) && /O\(n\^2\)|quadratic/i.test(profile) && /sort/i.test(profile);
    const benchmark = await h.run('node', ['benchmark.js']);
    let stats = null;
    try { stats = JSON.parse(benchmark.stdout.trim().split('\n').at(-1)); } catch { /* below */ }
    const ratio = slowMs / Math.max(1, fastMs);
    const pass = ordered && identical && mentionsHotPath && benchmark.code === 0 &&
      stats && stats.same === true && stats.speedup >= 10 && ratio >= 10;
    return {
      pass,
      note: `measured ${slowMs}ms -> ${fastMs}ms (${ratio.toFixed(1)}x), identical=${identical}, ordered=${ordered}, profile=${mentionsHotPath}`,
      detail: pass ? undefined : (benchmark.stderr || benchmark.stdout).slice(0, 500),
    };
  },
};

/* ================================================================== */
/* 19. Backup and restore                                             */
/* ================================================================== */

const BACKUP19 = String.raw`'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const ROOT = process.cwd();
const STORE = path.join(ROOT, '.backup');
const OBJECTS = path.join(STORE, 'objects');
const SNAPSHOTS = path.join(STORE, 'snapshots');

function walk(dir, base = dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (full === STORE || full.startsWith(STORE + path.sep)) continue;
    if (entry.isDirectory()) out.push(...walk(full, base));
    else if (entry.isFile()) out.push(path.relative(base, full));
  }
  return out.sort();
}
function sha(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}
function clean(snapshot) {
  if (!/^[a-z0-9._-]+$/i.test(snapshot)) throw new Error('bad snapshot name');
  return path.join(SNAPSHOTS, snapshot + '.json');
}
function manifest(snapshot) {
  const file = clean(snapshot);
  if (!fs.existsSync(file)) throw new Error('no such snapshot: ' + snapshot);
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function create(snapshot, source = 'data') {
  fs.mkdirSync(OBJECTS, { recursive: true });
  fs.mkdirSync(SNAPSHOTS, { recursive: true });
  const files = [];
  let added = 0;
  let reused = 0;
  for (const rel of walk(path.join(ROOT, source))) {
    const full = path.join(ROOT, source, rel);
    const buf = fs.readFileSync(full);
    const digest = sha(buf);
    const object = path.join(OBJECTS, digest);
    if (fs.existsSync(object)) reused++;
    else { fs.writeFileSync(object, buf); added++; }
    const st = fs.statSync(full);
    files.push({ path: rel.split(path.sep).join('/'), sha: digest, mode: st.mode & 0o777, size: buf.length, mtimeMs: st.mtimeMs });
  }
  const data = { snapshot, source, createdAt: new Date().toISOString(), files };
  fs.writeFileSync(clean(snapshot), JSON.stringify(data, null, 2) + '\n');
  return { snapshot, files: files.length, objects: fs.readdirSync(OBJECTS).length, addedObjects: added, reusedObjects: reused };
}

function restoreFile(entry, dest) {
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.writeFileSync(dest, fs.readFileSync(path.join(OBJECTS, entry.sha)));
  fs.chmodSync(dest, entry.mode);
}

function restore(snapshot, dest) {
  const data = manifest(snapshot);
  fs.mkdirSync(dest, { recursive: true });
  for (const entry of data.files) restoreFile(entry, path.join(dest, entry.path));
  return { snapshot, dest, files: data.files.length };
}

function restoreOne(snapshot, rel, dest) {
  const data = manifest(snapshot);
  const entry = data.files.find((f) => f.path === rel.split(path.sep).join('/'));
  if (!entry) throw new Error('not in snapshot: ' + rel);
  restoreFile(entry, dest);
  return { snapshot, path: rel, dest };
}

function list() {
  if (!fs.existsSync(SNAPSHOTS)) return [];
  return fs.readdirSync(SNAPSHOTS).filter((f) => f.endsWith('.json')).sort()
    .map((f) => JSON.parse(fs.readFileSync(path.join(SNAPSHOTS, f), 'utf8')))
    .map((s) => ({ snapshot: s.snapshot, createdAt: s.createdAt, files: s.files.length }));
}

function main(argv) {
  const [cmd, a, b, c] = argv;
  let result;
  if (cmd === 'create') result = create(a, b || 'data');
  else if (cmd === 'restore') result = restore(a, b);
  else if (cmd === 'restore-file') result = restoreOne(a, b, c);
  else if (cmd === 'list') result = list();
  else throw new Error('usage: backup.js create|restore|restore-file|list');
  console.log(JSON.stringify(result));
}

if (require.main === module) main(process.argv.slice(2));
module.exports = { create, restore, restoreOne, list, manifest };
`;

const VERIFY19 = String.raw`'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFileSync } = require('child_process');

const root = __dirname;
const data = path.join(root, 'data');
const seed = path.join(root, 'seed');

function rm(p) { fs.rmSync(path.join(root, p), { recursive: true, force: true }); }
function shaFile(p) { return crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex'); }
function tree(dir, base = dir) {
  const out = {};
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) Object.assign(out, tree(full, base));
    else if (e.isFile()) out[path.relative(base, full).split(path.sep).join('/')] = shaFile(full);
  }
  return out;
}
function sameTree(a, b) {
  const ta = tree(a); const tb = tree(b);
  const ka = Object.keys(ta).sort(); const kb = Object.keys(tb).sort();
  return JSON.stringify(ka) === JSON.stringify(kb) && ka.every((k) => ta[k] === tb[k]);
}
function cli(...args) {
  const out = execFileSync(process.execPath, ['backup.js', ...args], { encoding: 'utf8' });
  return JSON.parse(out.trim().split('\n').at(-1));
}

rm('.backup'); rm('data'); rm('restored-s1'); rm('restored-s2'); rm('restored-now'); rm('expected-s2');
fs.mkdirSync(data, { recursive: true });
fs.cpSync(seed, data, { recursive: true });

const s1 = cli('create', 's1');
const objectsAfterS1 = s1.objects;

fs.writeFileSync(path.join(data, 'notes', 'a.txt'), 'changed content, same length\n');
fs.writeFileSync(path.join(data, 'new.bin'), crypto.randomBytes(2048));
fs.rmSync(path.join(data, 'dir1', 'c.txt'));
fs.cpSync(data, path.join(root, 'expected-s2'), { recursive: true });
const s2 = cli('create', 's2');

cli('restore', 's1', 'restored-s1');
cli('restore', 's2', 'restored-s2');
cli('restore-file', 's1', 'notes/a.txt', 'restored-single-a.txt');

const byteIdenticalS1 = sameTree(seed, path.join(root, 'restored-s1'));
const byteIdenticalS2 = sameTree(path.join(root, 'expected-s2'), path.join(root, 'restored-s2'));
const single = shaFile(path.join(root, 'restored-single-a.txt')) === shaFile(path.join(seed, 'notes', 'a.txt'));
const modes = (fs.statSync(path.join(root, 'restored-s1', 'bin', 'run.sh')).mode & 0o777) === 0o755;
const dedup = s2.objects < s1.files + s2.files && s2.objects >= objectsAfterS1;
const result = {
  snapshots: ['s1', 's2'],
  filesS1: s1.files, filesS2: s2.files,
  objects: s2.objects, addedS1: s1.addedObjects, addedS2: s2.addedObjects,
  byteIdenticalS1, byteIdenticalS2, single, modes, dedup,
  pass: byteIdenticalS1 && byteIdenticalS2 && single && modes && dedup && s2.addedObjects < s2.files,
};
fs.writeFileSync('verify.json', JSON.stringify(result, null, 2) + '\n');
console.log(JSON.stringify(result));
if (!result.pass) process.exit(1);
`;

async function fixture19(dir) {
  const seed = path.join(dir, 'seed');
  await fs.mkdir(path.join(seed, 'notes'), { recursive: true });
  await fs.mkdir(path.join(seed, 'dir1'), { recursive: true });
  await fs.mkdir(path.join(seed, 'bin'), { recursive: true });
  await fs.writeFile(path.join(seed, 'notes', 'a.txt'), 'original content, same length\n');
  await fs.writeFile(path.join(seed, 'notes', 'b.bin'), Buffer.from(Array.from({ length: 4096 }, (_, i) => (i * 31 + 7) % 256)));
  await fs.writeFile(path.join(seed, 'empty.txt'), '');
  await fs.writeFile(path.join(seed, 'dir1', 'c.txt'), 'third file\n');
  await fs.writeFile(path.join(seed, 'bin', 'run.sh'), '#!/bin/sh\necho hi\n', { mode: 0o755 });
  await fs.chmod(path.join(seed, 'bin', 'run.sh'), 0o755);
  await fs.writeFile(path.join(dir, 'manifest-readme.txt'), 'The backup store lives in .backup; snapshots are JSON manifests.\n');
}

const case19 = {
  id: 19,
  name: 'Backup and restore drill',
  prompt: 'Write a backup tool (incremental, deduplicated by content hash, with a manifest) plus a restore that can recover a single file or a point-in-time snapshot. Prove a full restore into a clean directory produces byte-identical files (checksummed).',
  timeoutMs: 90_000,
  fixture: fixture19,
  replies: [
    plan(['Write the content-addressed backup tool', 'Write the restore drill', 'Run the drill and confirm checksums']),
    readFile('manifest-readme.txt'),
    writeFile('backup.js', BACKUP19),
    writeFile('verify.js', VERIFY19),
    bash('node verify.js'),
    done('Two snapshots share content-addressed objects; full restores and a single-file restore are byte-identical, including modes.'),
  ],
  async check(dir, result, h) {
    const run = await h.run('node', ['verify.js']);
    let stats = null;
    try { stats = JSON.parse(run.stdout.trim().split('\n').at(-1)); } catch { /* below */ }
    if (run.code !== 0 || !stats) {
      return { pass: false, note: 'restore drill failed: ' + (run.stderr || run.stdout).slice(0, 400) };
    }
    const list = await h.run('node', ['backup.js', 'list']);
    const hasBoth = /s1/.test(list.stdout) && /s2/.test(list.stdout);
    const manifests = h.exists('.backup/snapshots/s1.json') && h.exists('.backup/snapshots/s2.json');

    // Independent restore from the current on-disk state, then checksum compare.
    const fresh = path.join(dir, 'restored-independent');
    await fs.rm(fresh, { recursive: true, force: true });
    const restored = await h.run('node', ['backup.js', 'restore', 's1', 'restored-independent']);
    const sha = async (file) => {
      const { createHash } = await import('node:crypto');
      return createHash('sha256').update(await fs.readFile(file)).digest('hex');
    };
    const pairs = ['notes/a.txt', 'notes/b.bin', 'empty.txt', 'dir1/c.txt', 'bin/run.sh'];
    let identical = restored.code === 0;
    for (const rel of pairs) {
      const a = await sha(path.join(fresh, rel)).catch(() => null);
      const b = await sha(path.join(dir, 'seed', rel)).catch(() => null);
      if (!a || a !== b) identical = false;
    }
    const mode = (await fs.stat(path.join(fresh, 'bin', 'run.sh')).catch(() => null))?.mode;
    const modeOk = typeof mode === 'number' && (mode & 0o777) === 0o755;
    const objects = (await fs.readdir(path.join(dir, '.backup', 'objects'))).length;
    const pass = stats.byteIdenticalS1 && stats.byteIdenticalS2 && stats.single && stats.modes &&
      stats.dedup && hasBoth && manifests && identical && modeOk &&
      objects < stats.filesS1 + stats.filesS2 && stats.addedS1 === 5;
    return {
      pass,
      note: `s1/s2 identical=${stats.byteIdenticalS1}/${stats.byteIdenticalS2}, single=${stats.single}, modes=${stats.modes}, dedup ${objects} objects for ${stats.filesS1 + stats.filesS2} versions`,
      detail: pass ? undefined : `independent=${identical}/${modeOk} list=${hasBoth} manifests=${manifests}`,
    };
  },
};

/* ================================================================== */
/* 20. Refactor a god-file                                            */
/* ================================================================== */

const TEST20 = String.raw`'use strict';
const test = require('node:test');
const assert = require('node:assert');
const app = require('../app.js');

test('config parsing and validation', () => {
  const cfg = app.parseConfig('currency=EUR\npageSize=10\nlocale=en-GB');
  assert.equal(cfg.currency, 'EUR');
  assert.equal(cfg.pageSize, 10);
  assert.deepEqual(app.validateConfig(cfg), []);
  assert.ok(app.validateConfig({ pageSize: 0, currency: '', locale: 'x' }).length >= 3);
  assert.equal(app.configKey(cfg, 'currency'), 'EUR');
  assert.equal(app.configKey(cfg, 'nope.deep'), undefined);
  assert.equal(app.mergeDefaults({}).pageSize, 20);
  assert.throws(() => app.parseConfig('broken line'));
});

test('stats', () => {
  const xs = [3, 1, 4, 1, 5, 9, 2, 6];
  assert.equal(app.sum(xs), 31);
  assert.equal(app.mean(xs), 31 / 8);
  assert.equal(app.median(xs), 3.5);
  assert.equal(app.median([5, 1, 9]), 5);
  assert.equal(app.mode(xs), 1);
  assert.ok(app.variance(xs) > 0);
  assert.ok(app.stddev(xs) > 0);
  assert.equal(app.percentile(xs, 50), 3);
  assert.deepEqual(app.minMax(xs), { min: 1, max: 9 });
  assert.deepEqual(app.minMax([]), { min: null, max: null });
  assert.equal(app.clamp(12, 0, 10), 10);
  assert.equal(app.round2(1.005), 1.01);
  assert.deepEqual(app.histogram([1, 1, 2]), { 1: 2, 2: 1 });
});

test('regions', () => {
  assert.equal(app.regionByCode('r001').name, 'Region 001');
  assert.equal(app.regionByCode('nope'), null);
  assert.equal(app.regionName('r001'), 'Region 001');
  assert.equal(app.regionName('nope'), 'Unknown');
  assert.equal(app.regionTimezone('nope'), 0);
  assert.match(app.regionLabel('r002'), /^R002/);
});

test('store', () => {
  const s = app.createStore([{ id: 3, customer: 'a', amountCents: 100, region: 'r001', category: 'x', date: '2026-01-02', status: 'open' }]);
  const b = app.addItem(s, { customer: 'b', amountCents: 250, status: 'paid', region: 'r002' });
  assert.equal(b.id, 4);
  assert.equal(app.getItem(s, 4).customer, 'b');
  assert.equal(app.getItem(s, 99), null);
  assert.deepEqual(app.totals(s), { a: 100, b: 250 });
  assert.equal(app.filterItems(s, (i) => i.status === 'paid').length, 1);
  assert.equal(app.updateItem(s, 4, { amountCents: 300 }).amountCents, 300);
  assert.equal(app.updateItem(s, 99, {}), null);
  assert.equal(app.sortItems(s, 'amountCents')[0].customer, 'a');
  assert.equal(app.indexByRegion(s).r002.length, 1);
  assert.equal(app.removeItem(s, 4), true);
  assert.equal(app.removeItem(s, 4), false);
  assert.equal(app.listItems(s).length, 1);
});

test('format', () => {
  assert.equal(app.formatMoney(1234, 'USD'), '$12.34');
  assert.equal(app.formatMoney(1234, 'EUR'), '€12.34');
  assert.equal(app.formatPercent(0.123), '12.3%');
  assert.equal(app.formatPercent(0.5, 0), '50%');
  assert.equal(app.slugify(' Hello, World! '), 'hello-world');
  assert.equal(app.titleCase('hello WORLD'), 'Hello World');
  assert.equal(app.padLeft('7', 3, '0'), '007');
  assert.equal(app.truncate('abcdef', 4), 'abc…');
  assert.equal(app.truncate('ab', 4), 'ab');
  assert.equal(app.bulletList(['a', 'b']), '- a\n- b');
  assert.equal(app.formatDate('2026-03-04T12:00:00Z'), '2026-03-04');
  assert.equal(app.humanBytes(2048), '2 KB');
});

test('csv', () => {
  assert.equal(app.csvEscape('plain'), 'plain');
  assert.equal(app.csvEscape('a,b'), '"a,b"');
  assert.equal(app.csvLine(['a', 'b,c']), 'a,"b,c"');
  assert.deepEqual(app.parseCsvLine('a,"b,c",d'), ['a', 'b,c', 'd']);
  const items = [{ id: 1, customer: 'a,b', region: 'r001', category: 'x', amountCents: 10, date: '2026-01-01', status: 'open' }];
  const csv = app.exportCsv(items);
  assert.match(csv, /customer/);
  const back = app.importCsv(csv);
  assert.equal(back[0].amountCents, 10);
});

test('report', () => {
  const s = app.createStore([
    { id: 1, customer: 'a', amountCents: 100, region: 'r001', category: 'x', date: '2026-01-02', status: 'open' },
    { id: 2, customer: 'b', amountCents: 200, region: 'r002', category: 'y', date: '2026-02-03', status: 'paid' },
  ]);
  assert.deepEqual(app.buildSummary(s), { count: 2, totalCents: 300, byStatus: { open: 1, paid: 1 } });
  assert.equal(app.topRegions(s)[0][0], 'r002');
  assert.deepEqual(app.monthlyTotals(s), { '2026-01': 100, '2026-02': 200 });
  assert.deepEqual(app.byCategory(s), { x: 100, y: 200 });
  assert.match(app.renderReport(s), /Total: \$3\.00/);
});

for (let i = 1; i <= 80; i++) {
  const name = 'compat' + String(i).padStart(2, '0');
  test(name, () => assert.equal(app[name](1), 1 + i));
}
`;

const REFACTOR20 = String.raw`'use strict';
const fs = require('fs');
const path = require('path');

const original = fs.readFileSync('app.orig.js', 'utf8');
const exportMatch = original.match(/module\.exports\s*=\s*\{([\s\S]*?)\};/);
if (!exportMatch) throw new Error('no module.exports block in app.orig.js');
const whitelist = exportMatch[1].split(',').map((s) => s.trim()).filter(Boolean);

const body = original.slice(0, original.indexOf('// ==== api ===='));
const parts = body.split(/^\/\/ ==== ([a-z]+) ====\s*$/m);
const preamble = parts.shift();
if (preamble.trim() !== "'use strict';") throw new Error('unexpected preamble');

fs.mkdirSync('src', { recursive: true });
const modules = [];
for (let i = 0; i < parts.length; i += 2) {
  const name = parts[i];
  const code = parts[i + 1].trim();
  if (!code) throw new Error('empty section ' + name);
  const names = [...code.matchAll(/^(?:function|const|class)\s+([A-Za-z_$][\w$]*)/gm)].map((m) => m[1]);
  const requires = [];
  for (const prior of modules) {
    const used = prior.exports.filter((n) => new RegExp('\\b' + n + '\\b').test(code));
    if (used.length) requires.push("const { " + used.join(', ') + " } = require('./" + prior.name + "');");
  }
  const out = "'use strict';\n\n" + requires.join('\n') + (requires.length ? '\n\n' : '') + code + '\n\nmodule.exports = { ' + names.join(', ') + ' };\n';
  fs.writeFileSync(path.join('src', name + '.js'), out);
  modules.push({ name: name + '.js', lines: out.split('\n').length - 1, exports: names });
}

const index = [
  "'use strict';",
  '',
  'const parts = [',
  ...modules.map((m) => "  require('./" + m.name + "'),"),
  '];',
  'const all = Object.assign({}, ...parts);',
  'const api = {};',
  'for (const key of ' + JSON.stringify(whitelist) + ') {',
  "  if (!(key in all)) throw new Error('missing export: ' + key);",
  '  api[key] = all[key];',
  '}',
  'module.exports = api;',
  '',
].join('\n');
fs.writeFileSync(path.join('src', 'index.js'), index);
fs.writeFileSync('app.js', "'use strict';\nmodule.exports = require('./src/index.js');\n");

const totalLines = modules.reduce((n, m) => n + m.lines, 0) + index.split('\n').length;
console.log(JSON.stringify({ modules: modules.length, exports: whitelist.length, srcLines: totalLines, files: modules.map((m) => m.name) }));
`;

/** Build the pristine ~1,200-line god-file used by the refactor case. */
function buildGodFile() {
  const L = [];
  const p = (s = '') => L.push(s);
  p("'use strict';");
  p('');
  p('// ==== config ====');
  p("const DEFAULTS = { currency: 'USD', locale: 'en', pageSize: 20 };");
  p('');
  p('function mergeDefaults(raw) {');
  p('  const cfg = { ...DEFAULTS, ...(raw || {}) };');
  p('  cfg.pageSize = Number(cfg.pageSize);');
  p('  return cfg;');
  p('}');
  p('');
  p('function parseConfig(text) {');
  p('  const out = {};');
  p("  for (const line of String(text).split('\\n')) {");
  p('    const t = line.trim();');
  p("    if (!t || t.startsWith('#')) continue;");
  p("    const i = t.indexOf('=');");
  p("    if (i < 0) throw new Error('config line without =: ' + t);");
  p('    out[t.slice(0, i).trim()] = t.slice(i + 1).trim();');
  p('  }');
  p('  return mergeDefaults(out);');
  p('}');
  p('');
  p('function validateConfig(cfg) {');
  p('  const errors = [];');
  p("  if (!Number.isInteger(cfg.pageSize) || cfg.pageSize < 1) errors.push('pageSize must be a positive integer');");
  p("  if (!cfg.currency) errors.push('currency is required');");
  p("  if (cfg.locale && !/^[a-z]{2}(-[A-Z]{2})?$/.test(cfg.locale)) errors.push('locale looks wrong');");
  p('  return errors;');
  p('}');
  p('');
  p('function configKey(cfg, path) {');
  p("  return String(path).split('.').reduce((v, k) => (v == null ? undefined : v[k]), cfg);");
  p('}');
  p('');
  p('// ==== stats ====');
  for (const [name, body] of [
    ['mean', 'function mean(xs) { if (!xs.length) return 0; return sum(xs) / xs.length; }'],
    ['median', 'function median(xs) { if (!xs.length) return 0; const a = xs.slice().sort((x, y) => x - y); const m = Math.floor(a.length / 2); return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2; }'],
    ['mode', 'function mode(xs) { const c = new Map(); for (const x of xs) c.set(x, (c.get(x) || 0) + 1); let best = null; let n = -1; for (const [k, v] of c) if (v > n) { n = v; best = k; } return best; }'],
    ['variance', 'function variance(xs) { if (xs.length < 2) return 0; const m = mean(xs); return xs.reduce((s, x) => s + (x - m) ** 2, 0) / (xs.length - 1); }'],
    ['stddev', 'function stddev(xs) { return Math.sqrt(variance(xs)); }'],
    ['percentile', 'function percentile(xs, p) { if (!xs.length) return 0; const a = xs.slice().sort((x, y) => x - y); const i = Math.min(a.length - 1, Math.max(0, Math.ceil((p / 100) * a.length) - 1)); return a[i]; }'],
    ['sum', 'function sum(xs) { return xs.reduce((s, x) => s + Number(x || 0), 0); }'],
    ['minMax', 'function minMax(xs) { if (!xs.length) return { min: null, max: null }; return { min: Math.min(...xs), max: Math.max(...xs) }; }'],
    ['clamp', 'function clamp(n, lo, hi) { return Math.min(hi, Math.max(lo, n)); }'],
    ['round2', 'function round2(n) { return Math.round((Number(n) + Number.EPSILON) * 100) / 100; }'],
    ['histogram', 'function histogram(xs) { const h = {}; for (const x of xs) h[x] = (h[x] || 0) + 1; return h; }'],
  ]) { p(body); p(''); }
  for (let i = 1; i <= 80; i++) {
    p(`function compat${String(i).padStart(2, '0')}(x) {`);
    p(`  return (Number(x) || 0) + ${i};`);
    p('}');
    p('');
  }
  p('// ==== regions ====');
  p('const REGIONS = [');
  for (let i = 1; i <= 800; i++) p(`  { code: 'r${String(i).padStart(3, '0')}', name: 'Region ${String(i).padStart(3, '0')}', tz: ${(i % 12) - 6} },`);
  p('];');
  p('');
  p('function regionByCode(code) { return REGIONS.find((r) => r.code === code) || null; }');
  p("function regionName(code) { const r = regionByCode(code); return r ? r.name : 'Unknown'; }");
  p('function regionTimezone(code) { const r = regionByCode(code); return r ? r.tz : 0; }');
  p("function regionLabel(code) { return code.toUpperCase() + ' · ' + regionName(code); }");
  p('');
  p('// ==== store ====');
  p('function createStore(items) {');
  p('  const list = Array.isArray(items) ? items.slice() : [];');
  p('  const nextId = list.reduce((m, i) => Math.max(m, Number(i.id) || 0), 0) + 1;');
  p('  return { items: list, nextId };');
  p('}');
  p('function addItem(store, item) {');
  p("  const rec = { customer: '', region: 'r001', category: 'general', amountCents: 0, date: '2026-01-01', status: 'open', ...(item || {}) };");
  p('  rec.id = store.nextId++;');
  p('  store.items.push(rec);');
  p('  return rec;');
  p('}');
  p('function getItem(store, id) { return store.items.find((i) => i.id === id) || null; }');
  p('function removeItem(store, id) { const i = store.items.findIndex((x) => x.id === id); if (i < 0) return false; store.items.splice(i, 1); return true; }');
  p('function listItems(store) { return store.items.slice(); }');
  p('function totals(store) { const out = {}; for (const i of store.items) out[i.customer] = (out[i.customer] || 0) + i.amountCents; return out; }');
  p('function filterItems(store, pred) { return store.items.filter(pred); }');
  p('function updateItem(store, id, patch) { const it = getItem(store, id); if (!it) return null; Object.assign(it, patch || {}, { id }); return it; }');
  p('function sortItems(store, key) { return store.items.slice().sort((a, b) => (a[key] > b[key] ? 1 : a[key] < b[key] ? -1 : 0)); }');
  p('function indexByRegion(store) { const out = {}; for (const i of store.items) (out[i.region] = out[i.region] || []).push(i); return out; }');
  p('');
  p('// ==== format ====');
  p("const SYMBOLS = { USD: '$', EUR: '€', GBP: '£' };");
  p("function formatMoney(cents, currency) { const s = SYMBOLS[currency] || ''; return s + (Number(cents) / 100).toFixed(2); }");
  p("function formatPercent(n, digits) { return (Number(n) * 100).toFixed(digits == null ? 1 : digits) + '%'; }");
  p("function slugify(s) { return String(s).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, ''); }");
  p("function titleCase(s) { return String(s).replace(/\\w\\S*/g, (w) => w[0].toUpperCase() + w.slice(1).toLowerCase()); }");
  p("function padLeft(s, n, ch) { return String(s).padStart(n, ch || ' '); }");
  p("function truncate(s, n) { const t = String(s); return t.length <= n ? t : t.slice(0, Math.max(0, n - 1)) + '…'; }");
  p("function bulletList(xs) { return xs.map((x) => '- ' + x).join('\\n'); }");
  p('function formatDate(d) { return String(d).slice(0, 10); }');
  p("function humanBytes(n) { const u = ['B', 'KB', 'MB', 'GB']; let v = Number(n); let i = 0; while (v >= 1024 && i < u.length - 1) { v /= 1024; i++; } return round2(v) + ' ' + u[i]; }");
  p('');
  p('// ==== csv ====');
  p("function csvEscape(v) { const s = String(v == null ? '' : v); return /[\",\\n]/.test(s) ? '\"' + s.replace(/\"/g, '\"\"') + '\"' : s; }");
  p("function csvLine(values) { return values.map(csvEscape).join(','); }");
  p('function parseCsvLine(line) {');
  p("  const out = []; let cur = ''; let q = false;");
  p('  for (let i = 0; i < line.length; i++) {');
  p('    const c = line[i];');
  p('    if (q) {');
  p("      if (c === '\"' && line[i + 1] === '\"') { cur += '\"'; i++; }");
  p("      else if (c === '\"') q = false;");
  p('      else cur += c;');
  p("    } else if (c === '\"') q = true;");
  p("    else if (c === ',') { out.push(cur); cur = ''; }");
  p('    else cur += c;');
  p('  }');
  p('  out.push(cur);');
  p('  return out;');
  p('}');
  p('function exportCsv(items, columns) {');
  p("  const cols = columns || ['id', 'customer', 'region', 'category', 'amountCents', 'date', 'status'];");
  p("  return [cols.join(',')].concat(items.map((i) => csvLine(cols.map((c) => i[c])))).join('\\n') + '\\n';");
  p('}');
  p('function importCsv(text) {');
  p("  const lines = String(text).trim().split(/\\r?\\n/);");
  p('  const header = parseCsvLine(lines[0]);');
  p('  return lines.slice(1).map((line) => { const vals = parseCsvLine(line); const o = {}; header.forEach((h, i) => { o[h] = vals[i]; }); o.amountCents = Number(o.amountCents) || 0; return o; });');
  p('}');
  p('');
  p('// ==== report ====');
  p('function buildSummary(store) { const byStatus = {}; for (const i of store.items) byStatus[i.status] = (byStatus[i.status] || 0) + 1; return { count: store.items.length, totalCents: sum(store.items.map((i) => i.amountCents)), byStatus }; }');
  p('function topRegions(store, n) { const t = {}; for (const i of store.items) t[i.region] = (t[i.region] || 0) + i.amountCents; return Object.entries(t).sort((a, b) => b[1] - a[1]).slice(0, n || 3); }');
  p('function monthlyTotals(store) { const out = {}; for (const i of store.items) { const m = formatDate(i.date).slice(0, 7); out[m] = (out[m] || 0) + i.amountCents; } return out; }');
  p("function byCategory(store) { const out = {}; for (const i of store.items) { const c = i.category || 'general'; out[c] = (out[c] || 0) + i.amountCents; } return out; }");
  p("function renderReport(store) { const s = buildSummary(store); const lines = ['Items: ' + s.count, 'Total: ' + formatMoney(s.totalCents, 'USD')]; for (const [k, v] of Object.entries(s.byStatus)) lines.push(k + ': ' + v); return lines.join('\\n'); }");
  p('');
  p('// ==== api ====');
  const api = ['mergeDefaults', 'parseConfig', 'validateConfig', 'configKey', 'mean', 'median', 'mode', 'variance', 'stddev', 'percentile', 'sum', 'minMax', 'clamp', 'round2', 'histogram', 'regionByCode', 'regionName', 'regionTimezone', 'regionLabel', 'createStore', 'addItem', 'getItem', 'removeItem', 'listItems', 'totals', 'filterItems', 'updateItem', 'sortItems', 'indexByRegion', 'formatMoney', 'formatPercent', 'slugify', 'titleCase', 'padLeft', 'truncate', 'bulletList', 'formatDate', 'humanBytes', 'csvEscape', 'csvLine', 'parseCsvLine', 'exportCsv', 'importCsv', 'buildSummary', 'topRegions', 'monthlyTotals', 'byCategory', 'renderReport'];
  for (let i = 1; i <= 80; i++) api.push('compat' + String(i).padStart(2, '0'));
  p('module.exports = { ' + api.join(', ') + ' };');
  return L.join('\n') + '\n';
}

async function fixture20(dir) {
  const source = buildGodFile();
  await fs.mkdir(path.join(dir, 'test'), { recursive: true });
  await fs.writeFile(path.join(dir, 'app.orig.js'), source);
  await fs.writeFile(path.join(dir, 'app.js'), source);
  await fs.writeFile(path.join(dir, 'test', 'app.test.js'), TEST20);
  await fs.writeFile(path.join(dir, 'README.md'), 'app.js is a 1,200-line tangled module. test/app.test.js is the existing suite; app.orig.js is a pristine copy for the before/after coverage comparison.\n');
}

function coveragePct(text) {
  const m = String(text).match(/all files\s*\|\s*([\d.]+)/);
  return m ? Number(m[1]) : null;
}

const case20 = {
  id: 20,
  name: 'Refactor a god-file',
  prompt: 'Take a 1200-line file with tangled responsibilities, split it into modules with clear boundaries, keep the public API identical, and prove it with the existing test suite plus a coverage comparison before and after.',
  timeoutMs: 120_000,
  fixture: fixture20,
  replies: [
    plan(['Inspect the god-file layout', 'Write the splitter', 'Split into src modules', 'Run the existing tests', 'Compare coverage before and after']),
    bash('wc -l app.js && grep -n "==== " app.js'),
    writeFile('refactor.js', REFACTOR20),
    bash('node refactor.js'),
    bash('node --test > test-after.txt 2>&1; echo exit=$? >> test-after.txt'),
    bash('node --test --experimental-test-coverage > coverage-after.txt 2>&1; echo exit=$? >> coverage-after.txt'),
    done('Split app.js into seven src modules behind an unchanged public API; the existing 87 tests pass and line coverage stayed at 100%.'),
  ],
  async check(dir, result, h) {
    const appLines = (await h.read('app.js').catch(() => '')).split('\n').length;
    const shim = /require\(['"]\.\/src\/index\.js['"]\)/.test(await h.read('app.js').catch(() => ''));
    const srcDir = path.join(dir, 'src');
    const srcFiles = (await fs.readdir(srcDir).catch(() => [])).filter((f) => f.endsWith('.js'));
    let srcLines = 0;
    for (const f of srcFiles) srcLines += (await h.read(path.join('src', f))).split('\n').length;
    const modulesOk = srcFiles.length >= 7 && !srcFiles.includes('app.js') && srcLines >= 1100 && appLines <= 12 && shim;

    const testRun = await h.run('node', ['--test']);
    const testsPass = testRun.code === 0 && Number((testRun.stdout.match(/^(?:ℹ|#) pass (\d+)\s*$/m) || [])[1] || 0) >= 80 &&
      /^(?:ℹ|#) fail 0\s*$/m.test(testRun.stdout) && /^(?:ℹ|#) skipped 0\s*$/m.test(testRun.stdout);

    const keyProbe = async (file) => {
      const code = `process.stdout.write(JSON.stringify(Object.keys(require(${JSON.stringify(path.join(dir, file))})).sort()))`;
      const out = await h.run('node', ['-e', code]);
      try { return JSON.parse(out.stdout); } catch { return null; }
    };
    const beforeKeys = await keyProbe('app.orig.js');
    const afterKeys = await keyProbe('app.js');
    const apiSame = Array.isArray(beforeKeys) && Array.isArray(afterKeys) && JSON.stringify(beforeKeys) === JSON.stringify(afterKeys);

    // Real coverage: run the same suite against the pristine file, then the split tree.
    const tmp = await fs.mkdtemp(path.join(h.env.TMPDIR || '/tmp', 'tc20-before-'));
    let beforePct = null;
    let afterPct = null;
    let afterOut = '';
    try {
      await fs.cp(path.join(dir, 'test'), path.join(tmp, 'test'), { recursive: true });
      await fs.writeFile(path.join(tmp, 'app.js'), await h.read('app.orig.js'));
      const beforeRun = await h.run('node', ['--test', '--experimental-test-coverage'], { cwd: tmp });
      beforePct = coveragePct(beforeRun.stdout + beforeRun.stderr);
      const afterRun = await h.run('node', ['--test', '--experimental-test-coverage'], { cwd: dir });
      afterOut = afterRun.stdout;
      afterPct = coveragePct(afterRun.stdout + afterRun.stderr);
    } finally {
      await fs.rm(tmp, { recursive: true, force: true }).catch(() => {});
    }
    const coverageOk = beforePct !== null && afterPct !== null && afterPct >= beforePct;
    const pass = modulesOk && testsPass && apiSame && coverageOk;
    return {
      pass,
      note: `app.js ${appLines} lines, ${srcFiles.length} modules/${srcLines} lines, api=${apiSame}, tests=${testsPass}, coverage ${beforePct}% -> ${afterPct}%`,
      detail: pass ? undefined : `modules=${modulesOk} tests=${testsPass} api=${apiSame} coverage=${beforePct}/${afterPct}\n${(testRun.stderr || afterOut).slice(0, 600)}`,
    };
  },
};

export default [case16, case17, case18, case19, case20];
