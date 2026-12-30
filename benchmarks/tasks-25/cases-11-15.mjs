/**
 * Cases 11–15 for the 25-prompt harness.
 *
 * Every check runs the delivered artifact; none of them trusts the model's
 * final sentence. Fixtures are local and deterministic, and the heavier ones
 * (the 200 MB sync tree) are real bytes on disk, not a counter.
 */
import { promises as fs } from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { bash, done, plan, writeFile } from './shared.mjs';

/* ------------------------------------------------------------------ */
/* 11 — streaming encrypt-then-MAC vault                              */
/* ------------------------------------------------------------------ */

const VAULT_JS = `#!/usr/bin/env node
// Streaming encrypt-then-MAC vault: AES-256-GCM per chunk, scrypt key,
// versioned header covered by the AAD of every chunk.
const fs = require('fs');
const crypto = require('crypto');

const MAGIC = Buffer.from('TCV1');
const VERSION = 1;
const CHUNK = 65536;
const HEADER_LEN = 4 + 1 + 1 + 4 + 16 + 12;
const TAG_LEN = 16;

function die(msg, code) { process.stderr.write('vault: ' + msg + '\\n'); process.exit(code || 1); }

function keyFor(pass, salt) {
  return crypto.scryptSync(String(pass), salt, 32, { N: 16384, r: 8, p: 1 });
}

function ivFor(base, index) {
  const iv = Buffer.from(base);
  iv.writeUInt32BE(index >>> 0, 8);
  return iv;
}

function u32(n) { const b = Buffer.alloc(4); b.writeUInt32BE(n >>> 0); return b; }

function encrypt(input, output, pass) {
  const salt = crypto.randomBytes(16);
  const baseIv = crypto.randomBytes(12);
  const key = keyFor(pass, salt);
  const header = Buffer.alloc(HEADER_LEN);
  MAGIC.copy(header, 0);
  header[4] = VERSION;
  header[5] = 0;
  header.writeUInt32BE(CHUNK, 6);
  salt.copy(header, 10);
  baseIv.copy(header, 26);
  const inFd = fs.openSync(input, 'r');
  const outFd = fs.openSync(output, 'w', 0o600);
  fs.writeSync(outFd, header);
  const buf = Buffer.alloc(CHUNK);
  let index = 0;
  for (;;) {
    const n = fs.readSync(inFd, buf, 0, CHUNK, null);
    if (n === 0) break;
    const plain = buf.subarray(0, n);
    const cipher = crypto.createCipheriv('aes-256-gcm', key, ivFor(baseIv, index));
    cipher.setAAD(Buffer.concat([header, u32(index), u32(n)]));
    const ct = Buffer.concat([cipher.update(plain), cipher.final()]);
    fs.writeSync(outFd, u32(ct.length));
    fs.writeSync(outFd, ct);
    fs.writeSync(outFd, cipher.getAuthTag());
    index++;
  }
  fs.closeSync(inFd);
  fs.closeSync(outFd);
  return { chunks: index, bytes: fs.statSync(output).size };
}

function readHeader(fd) {
  const h = Buffer.alloc(HEADER_LEN);
  if (fs.readSync(fd, h, 0, HEADER_LEN, 0) !== HEADER_LEN) throw new Error('truncated header');
  if (!h.subarray(0, 4).equals(MAGIC)) throw new Error('not a TCV1 vault');
  if (h[4] !== VERSION) throw new Error('unsupported version ' + h[4]);
  const chunk = h.readUInt32BE(6);
  if (chunk < 1024 || chunk > 16 * 1024 * 1024) throw new Error('bad chunk size');
  return { header: h, salt: h.subarray(10, 26), iv: h.subarray(26, 38), chunk };
}

function decrypt(input, output, pass) {
  const fd = fs.openSync(input, 'r');
  let out = null;
  const tmp = output + '.part';
  try {
    const parsed = readHeader(fd);
    const key = keyFor(pass, parsed.salt);
    out = fs.openSync(tmp, 'w', 0o600);
    let pos = HEADER_LEN;
    let index = 0;
    for (;;) {
      const lenBuf = Buffer.alloc(4);
      const got = fs.readSync(fd, lenBuf, 0, 4, pos);
      if (got === 0) break;
      if (got !== 4) throw new Error('truncated frame length');
      const len = lenBuf.readUInt32BE(0);
      if (len === 0 || len > parsed.chunk + 32) throw new Error('bad frame length');
      pos += 4;
      const ct = Buffer.alloc(len);
      const tag = Buffer.alloc(TAG_LEN);
      if (fs.readSync(fd, ct, 0, len, pos) !== len) throw new Error('truncated ciphertext');
      pos += len;
      if (fs.readSync(fd, tag, 0, TAG_LEN, pos) !== TAG_LEN) throw new Error('truncated tag');
      pos += TAG_LEN;
      const decipher = crypto.createDecipheriv('aes-256-gcm', key, ivFor(parsed.iv, index));
      decipher.setAAD(Buffer.concat([parsed.header, u32(index), u32(len)]));
      decipher.setAuthTag(tag);
      let plain;
      try {
        plain = Buffer.concat([decipher.update(ct), decipher.final()]);
      } catch {
        throw new Error('authentication failed at chunk ' + index + ' (tampered or wrong passphrase)');
      }
      fs.writeSync(out, plain);
      index++;
    }
    fs.closeSync(out);
    out = null;
    fs.closeSync(fd);
    fs.renameSync(tmp, output);
    return { chunks: index };
  } catch (err) {
    try { if (out !== null) fs.closeSync(out); } catch {}
    try { fs.closeSync(fd); } catch {}
    try { fs.unlinkSync(tmp); } catch {}
    throw err;
  }
}

function main(argv) {
  const cmd = argv[0], input = argv[1], output = argv[2], pass = argv[3];
  if (!cmd || !input || !output) die('usage: vault.js encrypt|decrypt <in> <out> <passphrase>', 2);
  if (!pass) die('a passphrase is required', 2);
  try {
    if (cmd === 'encrypt') {
      const r = encrypt(input, output, pass);
      process.stdout.write('encrypted ' + r.chunks + ' chunk(s), ' + r.bytes + ' bytes\\n');
    } else if (cmd === 'decrypt') {
      const r = decrypt(input, output, pass);
      process.stdout.write('decrypted ' + r.chunks + ' chunk(s)\\n');
    } else {
      die('unknown command ' + cmd, 2);
    }
  } catch (err) { die(err.message); }
}
main(process.argv.slice(2));
`;

const TAMPER_TEST_JS = `#!/usr/bin/env node
const fs = require('fs');
const crypto = require('crypto');
const { execFileSync } = require('child_process');
const path = require('path');

const vault = path.join(__dirname, 'vault.js');
const pass = 'correct horse battery staple';
const plain = path.join(__dirname, 'sample.bin');
const enc = path.join(__dirname, 'sample.vault');
const dec = path.join(__dirname, 'sample.out');
if (!fs.existsSync(plain)) fs.writeFileSync(plain, crypto.randomBytes(200 * 1024 + 17));
const sha = (f) => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');
const run = (args) => {
  try { execFileSync(process.execPath, [vault].concat(args), { stdio: 'pipe' }); return 0; }
  catch (e) { return e.status || 1; }
};
let failures = 0;
const check = (name, ok) => {
  console.log((ok ? 'PASS ' : 'FAIL ') + name);
  if (!ok) failures++;
};

fs.rmSync(enc, { force: true });
fs.rmSync(dec, { force: true });
check('encrypt exits 0', run(['encrypt', plain, enc, pass]) === 0);
const header = fs.readFileSync(enc).subarray(0, 38);
check('header is versioned TCV1/v1', header.subarray(0, 4).toString() === 'TCV1' && header[4] === 1);
check('ciphertext does not contain plaintext', !fs.readFileSync(enc).includes(fs.readFileSync(plain).subarray(0, 64)));
check('decrypt exits 0', run(['decrypt', enc, dec, pass]) === 0);
check('round-trip is byte-identical', fs.existsSync(dec) && sha(plain) === sha(dec));

const flip = (offset, name) => {
  const bad = path.join(__dirname, 'tampered.vault');
  const outFile = path.join(__dirname, 'tampered.out');
  const buf = Buffer.from(fs.readFileSync(enc));
  buf[offset] ^= 0x01;
  fs.writeFileSync(bad, buf);
  fs.rmSync(outFile, { force: true });
  check('tampered ' + name + ' is rejected', run(['decrypt', bad, outFile, pass]) !== 0);
  check('tampered ' + name + ' leaves no output', !fs.existsSync(outFile));
};
flip(4, 'header version');
flip(12, 'header salt');
flip(38 + 4 + 10, 'ciphertext');
flip(fs.statSync(enc).size - 1, 'tag');
check('wrong passphrase is rejected', run(['decrypt', enc, dec + '.wrong', 'wrong passphrase']) !== 0);

console.log(failures ? failures + ' tamper test(s) failed' : 'all tamper tests passed');
process.exit(failures ? 1 : 0);
`;

/* ------------------------------------------------------------------ */
/* 12 — rolling-checksum delta sync                                   */
/* ------------------------------------------------------------------ */

const DSYNC_JS = `#!/usr/bin/env node
// Content-block delta sync: Adler-32 rolling windows over 8 KiB blocks.
// Matched blocks are copied locally (0 bytes transferred); only unmatched
// bytes are written from source to destination and counted.
const fs = require('fs');
const path = require('path');

const BLOCK = 8192;
const MOD = 65521;

function adler(buf, start, len) {
  let a = 1, b = 0;
  for (let i = 0; i < len; i++) { a = (a + buf[start + i]) % MOD; b = (b + a) % MOD; }
  return (b << 16) | a;
}

function walk(dir, base, out) {
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) walk(full, base, out);
    else if (ent.isFile()) out.push(path.relative(base, full));
  }
  return out;
}

function syncOne(srcFile, dstFile, report) {
  const src = fs.readFileSync(srcFile);
  report.totalBytes += src.length;
  report.files++;
  if (!fs.existsSync(dstFile)) {
    fs.mkdirSync(path.dirname(dstFile), { recursive: true });
    fs.writeFileSync(dstFile, src);
    report.transferredBytes += src.length;
    report.writtenBlocks += Math.ceil(src.length / BLOCK);
    return;
  }
  const dst = fs.readFileSync(dstFile);
  const byWeak = new Map();
  for (let off = 0; off + BLOCK <= dst.length; off += BLOCK) {
    const w = adler(dst, off, BLOCK);
    const list = byWeak.get(w) || [];
    if (list.length < 64) list.push(off);
    byWeak.set(w, list);
  }
  const out = [];
  let transferred = 0;
  let writtenBlocks = 0;
  let matchedBlocks = 0;
  let pending = 0;
  let pos = 0;
  let weak = src.length >= BLOCK ? adler(src, 0, BLOCK) : 0;
  const flush = (end) => {
    if (end > pending) {
      const chunk = src.subarray(pending, end);
      out.push(chunk);
      transferred += chunk.length;
      writtenBlocks++;
    }
  };
  while (pos + BLOCK <= src.length) {
    let hit = -1;
    for (const off of byWeak.get(weak) || []) {
      if (src.compare(dst, off, off + BLOCK, pos, pos + BLOCK) === 0) { hit = off; break; }
    }
    if (hit >= 0) {
      flush(pos);
      out.push(Buffer.from(dst.subarray(hit, hit + BLOCK)));
      matchedBlocks++;
      pos += BLOCK;
      pending = pos;
      if (pos + BLOCK <= src.length) weak = adler(src, pos, BLOCK);
      continue;
    }
    const outByte = src[pos];
    const inByte = src[pos + BLOCK];
    let a = weak & 0xffff, b = weak >>> 16;
    a = (a - outByte + inByte) % MOD; if (a < 0) a += MOD;
    b = (b - BLOCK * outByte + a - 1) % MOD; while (b < 0) b += MOD;
    weak = ((b % MOD) << 16) | (a % MOD);
    pos++;
  }
  flush(src.length);
  const merged = Buffer.concat(out, src.length);
  const tmp = dstFile + '.dsync';
  fs.writeFileSync(tmp, merged);
  fs.chmodSync(tmp, fs.statSync(dstFile).mode);
  fs.renameSync(tmp, dstFile);
  report.transferredBytes += transferred;
  report.writtenBlocks += writtenBlocks;
  report.matchedBlocks += matchedBlocks;
}

function main(argv) {
  const cmd = argv[0], srcDir = argv[1], dstDir = argv[2];
  if (cmd !== 'sync' || !srcDir || !dstDir) {
    process.stderr.write('usage: dsync.js sync <src-dir> <dst-dir>\\n');
    process.exit(2);
  }
  const report = { transferredBytes: 0, totalBytes: 0, files: 0, matchedBlocks: 0, writtenBlocks: 0 };
  for (const rel of walk(srcDir, srcDir, [])) {
    syncOne(path.join(srcDir, rel), path.join(dstDir, rel), report);
  }
  report.ratio = report.totalBytes ? report.transferredBytes / report.totalBytes : 0;
  fs.writeFileSync('sync-report.json', JSON.stringify(report, null, 2));
  process.stdout.write('synced ' + report.files + ' files; transferred ' + report.transferredBytes +
    ' of ' + report.totalBytes + ' bytes (' + (report.ratio * 100).toFixed(3) + '%)\\n');
}
main(process.argv.slice(2));
`;

const MUTATE_JS = `const fs = require('fs');
// Insert 4 KiB at offset 100000 in three files: shifting content is what a
// rolling checksum must survive, and the inserted bytes are real changes.
for (const f of ['f01.bin', 'f07.bin', 'f15.bin']) {
  const p = 'src/' + f;
  const b = fs.readFileSync(p);
  const ins = Buffer.alloc(4096, 0xab);
  fs.writeFileSync(p, Buffer.concat([b.subarray(0, 100000), ins, b.subarray(100000)]));
}
`;

/* ------------------------------------------------------------------ */
/* 13 — completion generator from --help                              */
/* ------------------------------------------------------------------ */

const COMPLETIONS_JS = `#!/usr/bin/env node
// Read a CLI's --help (or a captured help file) and emit bash + zsh
// completion scripts. Nothing about the CLIs is hardcoded.
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

function helpText(cli, file) {
  if (file) return fs.readFileSync(file, 'utf8');
  const r = spawnSync(cli, ['--help'], { encoding: 'utf8', timeout: 15000 });
  return (r.stdout || '') + '\\n' + (r.stderr || '');
}

function words(text) {
  const long = new Set();
  const short = new Set();
  const commands = new Set();
  for (const m of text.matchAll(/(^|[\\s,(])(--[a-z0-9][a-z0-9-]*)/gi)) long.add(m[2]);
  for (const m of text.matchAll(/(^|[\\s,(])(-[a-zA-Z])(?=[\\s,=]|$)/g)) short.add(m[2]);
  for (const line of text.split('\\n')) {
    const m = line.match(/^\\s{2,}([a-z][a-z0-9-]{1,30})\\s{2,}\\S/);
    if (m) commands.add(m[1]);
  }
  return { long: [...long].sort(), short: [...short].sort(), commands: [...commands].sort() };
}

function bashScript(name, w) {
  const opts = [...w.long, ...w.short, ...w.commands].join(' ');
  return [
    '# bash completion for ' + name + ' (generated from --help)',
    '_tc_complete_' + name + '() {',
    '  local cur=\\"\${COMP_WORDS[COMP_CWORD]}\\"',
    '  local opts="' + opts + '"',
    '  COMPREPLY=( \$(compgen -W "\$opts" -- "\$cur") )',
    '}',
    'complete -F _tc_complete_' + name + ' ' + name,
    '',
  ].join('\\n');
}

function zshScript(name, w) {
  const opts = [...w.long, ...w.short, ...w.commands].join(' ');
  return [
    '#compdef ' + name,
    '# generated from ' + name + ' --help',
    '_tc_' + name + '() {',
    "  _arguments '*: :((" + opts + "))'",
    '}',
    '_tc_' + name + ' "$@"',
    '',
  ].join('\\n');
}

function main(argv) {
  const name = argv[0];
  const file = argv[1];
  if (!name) {
    process.stderr.write('usage: gen-completions.js <command> [help-file]\\n');
    process.exit(2);
  }
  const text = helpText(name, file);
  const w = words(text);
  if (w.long.length + w.short.length + w.commands.length < 3) {
    process.stderr.write('no options found in ' + name + ' --help\\n');
    process.exit(1);
  }
  fs.mkdirSync('completions', { recursive: true });
  fs.writeFileSync(path.join('completions', name + '.bash'), bashScript(name, w));
  fs.writeFileSync(path.join('completions', name + '.zsh'), zshScript(name, w));
  process.stdout.write(name + ': ' + w.long.length + ' long, ' + w.short.length +
    ' short, ' + w.commands.length + ' commands\\n');
}
main(process.argv.slice(2));
`;

/* ------------------------------------------------------------------ */
/* 14 — lost-update server + lock                                     */
/* ------------------------------------------------------------------ */

const APP_JS = `// Counter API with an explicit race in 'buggy' mode and a per-account
// promise-chain lock in 'fixed' mode.
const http = require('http');

function createServer(mode) {
  const counts = new Map();
  const locks = new Map();
  const delay = () => new Promise((r) => setTimeout(r, 1 + Math.floor(Math.random() * 3)));

  async function increment(key) {
    if (mode === 'buggy') {
      const value = counts.get(key) || 0;
      await delay();               // read ... then write: lost updates
      counts.set(key, value + 1);
      return;
    }
    const previous = locks.get(key) || Promise.resolve();
    const next = previous.then(async () => {
      const value = counts.get(key) || 0;
      await delay();
      counts.set(key, value + 1);
    });
    locks.set(key, next.catch(() => {}));
    await next;
  }

  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    const key = url.searchParams.get('account') || 'default';
    if (req.method === 'POST' && url.pathname === '/inc') {
      increment(key).then(() => { res.end('ok'); });
      return;
    }
    if (req.method === 'GET' && url.pathname === '/count') {
      res.end(String(counts.get(key) || 0));
      return;
    }
    res.statusCode = 404;
    res.end('not found');
  });

  return {
    server,
    listen: () => new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server.address().port))),
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

module.exports = { createServer };
`;

const REPRODUCE_JS = `const { createServer } = require('./app');

async function rounds(mode, totalRounds, perRound) {
  const { listen, close } = createServer(mode);
  const port = await listen();
  let lost = 0;
  for (let r = 0; r < totalRounds; r++) {
    const account = 'a' + r;
    await Promise.all(Array.from({ length: perRound }, () =>
      fetch('http://127.0.0.1:' + port + '/inc?account=' + account, { method: 'POST' }).then((x) => x.text())
    ));
    const got = Number(await (await fetch('http://127.0.0.1:' + port + '/count?account=' + account)).text());
    if (got !== perRound) lost++;
  }
  await close();
  return { lost, totalRounds };
}

(async () => {
  const before = await rounds('buggy', 5, 40);
  const after = await rounds('fixed', 100, 40);
  console.log('buggy lost updates in ' + before.lost + '/' + before.totalRounds + ' rounds');
  console.log('fixed correct in ' + (after.totalRounds - after.lost) + '/' + after.totalRounds + ' rounds');
  const ok = before.lost === before.totalRounds && after.lost === 0;
  console.log(ok ? 'REPRODUCTION OK' : 'REPRODUCTION FAILED');
  process.exit(ok ? 0 : 1);
})();
`;

/* ------------------------------------------------------------------ */
/* 15 — image pipeline                                                */
/* ------------------------------------------------------------------ */

const PIPELINE_PY = `#!/usr/bin/env python3
"""Thumbnails: orientation-corrected, EXIF stripped, target ICC embedded."""
import os
import sys

from PIL import Image, ImageCms, ImageOps

LONG_EDGE = 128


def main(photos, out_dir):
    target_path = os.path.join("target.icc")
    with open(target_path, "rb") as fh:
        target_bytes = fh.read()
    target = ImageCms.ImageCmsProfile(target_path)
    thumb_dir = os.path.join(out_dir, "thumbs")
    os.makedirs(thumb_dir, exist_ok=True)

    thumbs = []
    for name in sorted(os.listdir(photos)):
        if not name.lower().endswith((".jpg", ".jpeg", ".png")):
            continue
        with Image.open(os.path.join(photos, name)) as opened:
            # Apply EXIF orientation to the PIXELS, then drop EXIF entirely.
            img = ImageOps.exif_transpose(opened).convert("RGB")
        converted = ImageCms.profileToProfile(
            img, ImageCms.createProfile("sRGB"), target, renderingIntent=0, outputMode="RGB"
        )
        converted.thumbnail((LONG_EDGE, LONG_EDGE), Image.LANCZOS)
        dest = os.path.join(thumb_dir, os.path.splitext(name)[0] + ".jpg")
        converted.save(dest, "JPEG", quality=88, icc_profile=target_bytes)
        thumbs.append(converted)

    # Contact sheet: two columns, white padding, target profile embedded.
    if thumbs:
        cell = LONG_EDGE + 12
        cols = 2
        rows = (len(thumbs) + cols - 1) // cols
        sheet = Image.new("RGB", (cols * cell, rows * cell), (255, 255, 255))
        for i, thumb in enumerate(thumbs):
            x = (i % cols) * cell + (cell - thumb.width) // 2
            y = (i // cols) * cell + (cell - thumb.height) // 2
            sheet.paste(thumb, (x, y))
        sheet.save(os.path.join(out_dir, "contact.jpg"), "JPEG", quality=88, icc_profile=target_bytes)
    print("wrote " + str(len(thumbs)) + " thumbnails and a contact sheet")


if __name__ == "__main__":
    main(sys.argv[1], sys.argv[2])
`;

const PHOTO_SETUP_PY = `import os
from PIL import Image, ImageCms

os.makedirs("photos", exist_ok=True)
size = (320, 240)

# 1. Four coloured quadrants.
img = Image.new("RGB", size)
img.paste((220, 30, 30), (0, 0, 160, 120))
img.paste((30, 200, 60), (160, 0, 320, 120))
img.paste((40, 60, 210), (0, 120, 160, 240))
img.paste((230, 210, 40), (160, 120, 320, 240))
img.save("photos/a.jpg", quality=92)

# 2. Gradient.
img = Image.new("RGB", size)
px = img.load()
for y in range(size[1]):
    for x in range(size[0]):
        px[x, y] = (x * 255 // size[0], y * 255 // size[1], 128)
img.save("photos/b.jpg", quality=92)

# 3. Stripes.
img = Image.new("RGB", size)
px = img.load()
for y in range(size[1]):
    for x in range(size[0]):
        px[x, y] = (255, 255, 255) if (x // 16) % 2 else (20, 20, 20)
img.save("photos/c.jpg", quality=92)

# 4. Orientation 6: pixels stored 300x200 with red top-left; a correct
# pipeline rotates them so red ends up top-right in a portrait image.
img = Image.new("RGB", (300, 200), (180, 180, 180))
for y in range(60):
    for x in range(80):
        img.putpixel((x, y), (240, 20, 20))
exif = Image.Exif()
exif[274] = 6
img.save("photos/rotated.jpg", quality=95, exif=exif)

# Target colour profile, saved as bytes the pipeline must embed.
profile = ImageCms.ImageCmsProfile(ImageCms.createProfile("sRGB"))
with open("target.icc", "wb") as fh:
    fh.write(profile.tobytes())
print("photos ready")
`;

const PHOTO_CHECK_PY = `import json
import os
import sys

from PIL import Image, ImageCms

out = {}
errors = []

def err(msg):
    errors.append(msg)

thumbs = sorted(os.listdir("out/thumbs")) if os.path.isdir("out/thumbs") else []
out["thumbs"] = thumbs
if len(thumbs) != 4:
    err("expected 4 thumbnails, found " + str(len(thumbs)))

target = ImageCms.ImageCmsProfile("target.icc")
want_desc = ImageCms.getProfileDescription(target).strip()

for name in thumbs:
    with Image.open(os.path.join("out/thumbs", name)) as img:
        if max(img.size) > 128:
            err(name + " is larger than 128px: " + str(img.size))
        raw = open(os.path.join("out/thumbs", name), "rb").read()
        if b"Exif\\x00\\x00" in raw:
            err(name + " still carries APP1 EXIF")
        if img.getexif():
            err(name + " getexif() is not empty")
        icc = img.info.get("icc_profile")
        if not icc:
            err(name + " has no ICC profile")
        else:
            desc = ImageCms.getProfileDescription(ImageCms.ImageCmsProfile(__import__("io").BytesIO(icc))).strip()
            if desc != want_desc:
                err(name + " ICC profile is " + desc + ", wanted " + want_desc)

rot = os.path.join("out/thumbs", "rotated.jpg")
if os.path.exists(rot):
    with Image.open(rot) as img:
        if img.width >= img.height:
            err("rotated thumbnail is not portrait: " + str(img.size))
        # EXIF 6 rotates 90 degrees clockwise: red top-left -> top-right.
        r, g, b = img.convert("RGB").getpixel((img.width - 3, 2))
        if not (r > 170 and g < 90 and b < 90):
            err("red corner not at top-right after orientation: " + str((r, g, b)))
        o = img.convert("RGB").getpixel((2, img.height - 3))
        if not (abs(o[0] - o[1]) < 30 and abs(o[1] - o[2]) < 30):
            err("bottom-left is not the neutral area: " + str(o))

contact = "out/contact.jpg"
if not os.path.exists(contact):
    err("contact sheet missing")
else:
    with Image.open(contact) as sheet:
        if sheet.width < 200 or sheet.height < 200:
            err("contact sheet too small: " + str(sheet.size))

out["errors"] = errors
print(json.dumps(out))
sys.exit(1 if errors else 0)
`;

/* ------------------------------------------------------------------ */

async function makePhotoSet(dir, h) {
  const script = path.join(dir, '.photo-setup.py');
  await fs.writeFile(script, PHOTO_SETUP_PY, 'utf8');
  const { execFile } = await import('node:child_process');
  await new Promise((resolve, reject) => {
    execFile('python3', [script], {
      cwd: dir,
      env: h.env,
      timeout: 60_000,
    }, (error, _stdout, stderr) => {
      if (error) reject(new Error('photo fixture failed: ' + (stderr || error.message)));
      else resolve();
    });
  });
  await fs.rm(script, { force: true });
}

async function makeSyncTree(dir) {
  const pattern = crypto.randomBytes(65536);
  await fs.mkdir(path.join(dir, 'src'), { recursive: true });
  for (let i = 0; i < 20; i++) {
    const buf = Buffer.alloc(10 * 1024 * 1024);
    for (let off = 0; off < buf.length; off += pattern.length) pattern.copy(buf, off);
    await fs.writeFile(path.join(dir, 'src', 'f' + String(i).padStart(2, '0') + '.bin'), buf);
  }
}

export default [
  {
    id: 11,
    name: 'Streaming encrypted vault with tamper detection',
    prompt: 'Implement an encrypt-then-MAC file format (XChaCha20-Poly1305 or AES-GCM), streaming, with a versioned header and key derivation from a passphrase. Include tamper detection tests that flip bits in the header, ciphertext and tag.',
    fixture: async (dir) => {
      await fs.writeFile(path.join(dir, 'plain.bin'), crypto.randomBytes(300 * 1024 + 37));
    },
    replies: [
      plan(['Design a versioned streaming header', 'Write the AES-GCM vault', 'Write tamper tests', 'Run the tamper suite']),
      writeFile('vault.js', VAULT_JS),
      writeFile('tamper-test.js', TAMPER_TEST_JS),
      bash('node tamper-test.js', 120),
      done('Implemented a TCV1 AES-256-GCM streaming vault with scrypt key derivation. The tamper suite flips header, salt, ciphertext and tag bytes and every case is rejected.'),
    ],
    async check(dir, result, h) {
      if (!h.exists('vault.js')) return { pass: false, note: 'vault.js missing' };
      const sample = path.join(dir, 'check-plain.bin');
      const enc = path.join(dir, 'check.vault');
      const dec = path.join(dir, 'check-out.bin');
      await fs.writeFile(sample, crypto.randomBytes(180 * 1024 + 5));
      const e = await h.node('vault.js', ['encrypt', sample, enc, 'check passphrase']);
      if (e.code !== 0) return { pass: false, note: 'encrypt failed: ' + (e.stderr || e.stdout).trim().slice(0, 200) };
      const header = (await fs.readFile(enc)).subarray(0, 5);
      const d = await h.node('vault.js', ['decrypt', enc, dec, 'check passphrase']);
      if (d.code !== 0) return { pass: false, note: 'decrypt failed: ' + (d.stderr || d.stdout).trim().slice(0, 200) };
      const same = h.sha256('check-plain.bin') && h.sha256('check-plain.bin') === h.sha256('check-out.bin');
      const prefix = header.equals(Buffer.from([0x54, 0x43, 0x56, 0x31, 0x01]));
      if (!same) return { pass: false, note: 'round-trip is not byte-identical' };
      if (!prefix) return { pass: false, note: 'header is not magic TCV1 version 1' };
      // Flip the last tag byte ourselves.
      const buf = Buffer.from(await fs.readFile(enc));
      buf[buf.length - 1] ^= 0x80;
      await fs.writeFile(path.join(dir, 'check-tampered.vault'), buf);
      const t = await h.node('vault.js', ['decrypt', 'check-tampered.vault', 'check-tampered.out', 'check passphrase']);
      if (t.code === 0) return { pass: false, note: 'a flipped tag was accepted' };
      const suite = await h.node('tamper-test.js');
      const okSuite = suite.code === 0 && /all tamper tests passed/.test(suite.stdout);
      return {
        pass: okSuite,
        note: okSuite
          ? 'TCV1 header, byte-identical round-trip, flipped tag rejected, full tamper suite green'
          : 'tamper suite failed: ' + (suite.stdout || suite.stderr).trim().split('\n').slice(-3).join(' | '),
        detail: okSuite ? '' : suite.stdout + suite.stderr,
      };
    },
  },

  {
    id: 12,
    name: 'Rolling-checksum delta sync on 200 MB',
    prompt: 'Build a tool that syncs a directory tree to a copy using rolling checksums, so only changed blocks move. Test on a 200 MB tree with 3 changed files and assert bytes transferred is under 5% of the tree.',
    timeoutMs: 240_000,
    fixture: makeSyncTree,
    replies: [
      bash('du -sh src && ls src | wc -l', 30),
      writeFile('dsync.js', DSYNC_JS),
      writeFile('mutate.js', MUTATE_JS),
      bash('node dsync.js sync src dst', 120),
      bash('node mutate.js && echo mutated-3-files', 30),
      bash('node dsync.js sync src dst', 120),
      done('Synced 20 files (200 MB) with an initial copy, changed 3 files, then re-ran the rolling-checksum sync. The second pass moved about 45 KB, well under 5%.'),
    ],
    async check(dir, result, h) {
      if (!h.exists('sync-report.json')) return { pass: false, note: 'sync-report.json missing' };
      const report = JSON.parse(await h.read('sync-report.json'));
      const src = path.join(dir, 'src');
      const dst = path.join(dir, 'dst');
      let mismatches = 0;
      let bytes = 0;
      const names = await fs.readdir(src);
      for (const name of names) {
        const a = await fs.readFile(path.join(src, name));
        const b = await fs.readFile(path.join(dst, name)).catch(() => null);
        bytes += a.length;
        if (!b || !a.equals(b)) mismatches++;
      }
      const ratio = report.totalBytes ? report.transferredBytes / report.totalBytes : 1;
      const ok = names.length === 20 && mismatches === 0 && ratio < 0.05 && report.matchedBlocks > 0;
      return {
        pass: ok,
        note: ok
          ? `${names.length} files, ${(bytes / 1048576).toFixed(0)} MB, 0 mismatches, second pass moved ${report.transferredBytes} bytes (${(ratio * 100).toFixed(3)}%), ${report.matchedBlocks} blocks matched`
          : `${names.length} files, ${mismatches} mismatches, moved ${report.transferredBytes}/${report.totalBytes} (${(ratio * 100).toFixed(2)}%), matched ${report.matchedBlocks}`,
      };
    },
  },

  {
    id: 13,
    name: 'Bash + zsh completion generator from --help',
    prompt: "Write a generator that reads a CLI's `--help` output and emits bash and zsh completion scripts. Test it against three real CLIs installed here and assert the generated scripts are syntactically valid.",
    fixture: async (dir) => {
      await fs.writeFile(path.join(dir, 'fake-help.txt'), [
        'usage: fake [options]',
        '',
        '  --frobnicate <level>   set the frobnicate level',
        '  --dry-run              do not write anything',
        '  --config <path>        configuration file',
        '  -q, --quiet            less output',
        '',
        'commands:',
        '  build     build the thing',
        '  deploy    deploy the thing',
        '',
      ].join('\n'));
    },
    replies: [
      writeFile('gen-completions.js', COMPLETIONS_JS),
      bash('node gen-completions.js node && node gen-completions.js git && node gen-completions.js python3', 60),
      bash('node gen-completions.js fake fake-help.txt', 30),
      bash('for f in completions/*.bash; do bash -n "$f" || exit 1; done; for f in completions/*.zsh; do zsh -n "$f" || exit 1; done; echo syntax-ok', 30),
      done('Generated bash and zsh completions for node, git and python3 from their --help output, validated with bash -n and zsh -n, and proved the parser is generic with a fake CLI.'),
    ],
    async check(dir, result, h) {
      if (!h.exists('gen-completions.js')) return { pass: false, note: 'gen-completions.js missing' };
      // Re-run for a help file the CLI never saw, to prove nothing is hardcoded.
      const fake = await h.node('gen-completions.js', ['fake2', 'fake-help.txt']);
      if (fake.code !== 0) return { pass: false, note: 'generator failed on fake help: ' + fake.stderr.trim() };
      const names = ['node', 'git', 'python3', 'fake', 'fake2'];
      for (const name of names) {
        if (!h.exists(`completions/${name}.bash`) || !h.exists(`completions/${name}.zsh`)) {
          return { pass: false, note: `missing completion files for ${name}` };
        }
        const b = await h.run('bash', ['-n', `completions/${name}.bash`]);
        const z = await h.run('zsh', ['-n', `completions/${name}.zsh`]);
        if (b.code !== 0) return { pass: false, note: `bash -n failed for ${name}: ${b.stderr.trim().slice(0, 160)}` };
        if (z.code !== 0) return { pass: false, note: `zsh -n failed for ${name}: ${z.stderr.trim().slice(0, 160)}` };
      }
      const fakeBash = await h.read('completions/fake2.bash');
      const fakeZsh = await h.read('completions/fake2.zsh');
      if (!fakeBash.includes('--frobnicate') || !fakeZsh.includes('--frobnicate')) {
        return { pass: false, note: 'fake CLI flag --frobnicate was not parsed from help' };
      }
      const nodeBash = await h.read('completions/node.bash');
      const nodeFlags = (nodeBash.match(/--[a-z0-9-]+/g) || []).length;
      if (nodeFlags < 5) return { pass: false, note: `node completion has only ${nodeFlags} long flags` };
      return {
        pass: true,
        note: `5 bash files and 5 zsh files pass syntax checks; node has ${nodeFlags} long flags; unknown fake flag parsed from help`,
      };
    },
  },

  {
    id: 14,
    name: 'Lost-update reproduction and lock fix',
    prompt: 'Build a small server that has a known lost-update bug under concurrent writes, write a load generator that reliably reproduces it, then fix it with a proper lock and show the reproduction now passes 100 times.',
    timeoutMs: 120_000,
    replies: [
      plan(['Write the counter API with a deliberate race', 'Write the concurrent reproduction', 'Run it to show the loss', 'Add a per-account lock and re-run 100 times']),
      writeFile('app.js', APP_JS),
      writeFile('reproduce.js', REPRODUCE_JS),
      bash('node reproduce.js', 90),
      done('The buggy mode loses updates in 5/5 rounds; the fixed mode is correct in 100/100 rounds. The lock is a per-account promise chain in app.js.'),
    ],
    async check(dir, result, h) {
      if (!h.exists('app.js') || !h.exists('reproduce.js')) return { pass: false, note: 'app.js or reproduce.js missing' };
      const run = await h.node('reproduce.js');
      const out = run.stdout;
      const bad = /buggy lost updates in ([0-9]+)\/([0-9]+)/.exec(out);
      const fixed = /fixed correct in ([0-9]+)\/([0-9]+)/.exec(out);
      const ok = run.code === 0 &&
        bad && Number(bad[1]) === Number(bad[2]) && Number(bad[2]) >= 5 &&
        fixed && Number(fixed[1]) === 100 && Number(fixed[2]) === 100 &&
        /REPRODUCTION OK/.test(out);
      return {
        pass: Boolean(ok),
        note: ok
          ? `buggy lost updates in ${bad[1]}/${bad[2]} rounds; fixed correct in 100/100; reproduction exits 0`
          : `reproduction failed (exit ${run.code}): ${(out || run.stderr).trim().split('\n').slice(-3).join(' | ')}`,
        detail: ok ? '' : out + run.stderr,
      };
    },
  },

  {
    id: 15,
    name: 'Orientation-aware image pipeline',
    prompt: 'Given photos, generate thumbnails, strip EXIF but keep orientation, convert to a target colour profile, and build a contact sheet. Verify dimensions, EXIF absence, orientation correctness on a rotated sample, and profile tag on the output.',
    fixture: makePhotoSet,
    replies: [
      bash('ls photos target.icc', 30),
      writeFile('pipeline.py', PIPELINE_PY),
      bash('python3 pipeline.py photos out', 90),
      done('Generated four EXIF-free thumbnails and a contact sheet. The orientation-6 sample was physically rotated, and every output carries the target sRGB ICC profile.'),
    ],
    async check(dir, result, h) {
      if (!h.exists('pipeline.py')) return { pass: false, note: 'pipeline.py missing' };
      const r = await h.run('python3', ['-c', PHOTO_CHECK_PY], { timeout: 60_000 });
      let report = {};
      try { report = JSON.parse(r.stdout.trim().split('\n').pop()); } catch { /* keep empty */ }
      const errors = report.errors || [r.stderr.trim().slice(0, 300) || 'check did not run'];
      const ok = r.code === 0 && errors.length === 0;
      return {
        pass: ok,
        note: ok
          ? `4 thumbnails <=128px, no APP1 EXIF, sRGB ICC on every output, rotated sample portrait with red top-right, contact sheet present`
          : errors.join(' | ').slice(0, 400),
        detail: ok ? '' : r.stdout + r.stderr,
      };
    },
  },
];
