/**
 * Real PTY checks for the line editor: a 40x15 terminal must survive a resize
 * to 200x60 while the prompt is active, then submit exactly the typed text.
 * The driver is Python's standard-library pty module; the suite skips cleanly
 * where python3 is unavailable.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';

const PY = spawnSync('python3', ['--version'], { encoding: 'utf8' });
const available = PY.status === 0;

const DRIVER = String.raw`
import fcntl, json, os, pty, select, struct, sys, termios, time
cols, rows, command = int(sys.argv[1]), int(sys.argv[2]), sys.argv[3]
pid, fd = pty.fork()
if pid == 0:
    os.execvp('bash', ['bash', '-lc', command])
def resize(c, r):
    fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack('HHHH', r, c, 0, 0))
def read_for(seconds=0.4):
    out = b''
    end = time.time() + seconds
    while time.time() < end:
        r, _, _ = select.select([fd], [], [], 0.05)
        if not r:
            continue
        try:
            chunk = os.read(fd, 65536)
        except OSError:
            break
        if not chunk:
            break
        out += chunk
    return out
def read_until(marker, timeout=8):
    out = b''
    end = time.time() + timeout
    while time.time() < end:
        r, _, _ = select.select([fd], [], [], 0.1)
        if not r:
            continue
        try:
            chunk = os.read(fd, 65536)
        except OSError:
            break
        if not chunk:
            break
        out += chunk
        if marker in out:
            return out
    return out
resize(40, 15)
first = read_until('❯ '.encode())
resize(200, 60)
resized = read_for(0.4)
os.write(fd, b'hello\r')
answer = read_until(b'ANSWER:', 8)
os.close(fd)
print(json.dumps({
    'first': first.decode('utf-8', 'replace'),
    'resized': resized.decode('utf-8', 'replace'),
    'answer': answer.decode('utf-8', 'replace'),
}))
`;

test('line editor survives 40x15 to 200x60 resize and keeps the prompt usable', { skip: !available }, () => {
  const command = `${JSON.stringify(process.execPath)} --input-type=module -e ${JSON.stringify(
    'import { LineEditor } from "./lib/line-editor.mjs"; const e = new LineEditor({ root: process.cwd() }); e.question("❯ ", (a) => { console.log("ANSWER:" + JSON.stringify(a)); e.close(); });'
  )}`;
  const out = spawnSync('python3', ['-c', DRIVER, '40', '15', command], {
    cwd: new URL('..', import.meta.url).pathname,
    encoding: 'utf8',
    timeout: 20_000,
  });
  assert.equal(out.status, 0, out.stderr);
  const result = JSON.parse(out.stdout);
  assert.match(result.first, /❯/);
  assert.match(result.answer, /ANSWER:"hello"/);
  // Clearing/redrawing is escape-code based; it must not turn the answer into
  // repeated submissions.
  assert.equal((result.answer.match(/ANSWER:/g) || []).length, 1);
});
