/**
 * Cases 1-5 of the 25 complex prompts.
 *
 * Each case is a scripted model transcript driving the real CLI tools in a
 * scratch workspace, plus a check that runs the delivered artifact. The
 * answers are never evidence: checks parse JSONL, run SQL sums, execute the
 * parser, inspect git objects, and re-run a flaky suite.
 */
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { bash, done, heredoc, plan, readFile } from './shared.mjs';

const C1_SERVER = `#!/usr/bin/env python3
"""Fixture site: 10 pages over http.server, two pages fail their first hit with 500."""
import argparse
import http.server
import os
import threading
import time

LOG = None
ATTEMPTS = {}
LOCK = threading.Lock()


class Handler(http.server.SimpleHTTPRequestHandler):
    def do_GET(self):
        page = self.path.split('?')[0].lstrip('/') or 'index.html'
        with LOCK:
            n = ATTEMPTS.get(page, 0) + 1
            ATTEMPTS[page] = n
            if LOG:
                with open(LOG, 'a') as f:
                    f.write(f"{time.time():.4f} {page} {n}\\n")
        if page in ('page-03.html', 'page-07.html') and n == 1:
            self.send_error(500, 'transient fixture failure')
            return
        super().do_GET()

    def log_message(self, *args):
        pass


def main():
    global LOG
    ap = argparse.ArgumentParser()
    ap.add_argument('--port', type=int, required=True)
    ap.add_argument('--directory', default='site')
    ap.add_argument('--log', required=True)
    a = ap.parse_args()
    LOG = a.log
    handler = lambda *args, **kw: Handler(*args, directory=a.directory, **kw)
    http.server.ThreadingHTTPServer.allow_reuse_address = True
    srv = http.server.ThreadingHTTPServer(('127.0.0.1', a.port), handler)
    srv.serve_forever()


if __name__ == '__main__':
    main()
`;
export const C1_SCRAPER = `#!/usr/bin/env python3
"""Resumable, rate-limited scraper: 2 requests/second token bucket, 5xx retry."""
import argparse
import json
import os
import re
import sys
import time
import urllib.error
import urllib.request


class TokenBucket:
    def __init__(self, rate=2.0, capacity=1.0):
        self.rate = rate
        self.capacity = capacity
        self.tokens = capacity
        self.last = time.monotonic()

    def _refill(self, now=None):
        now = time.monotonic() if now is None else now
        self.tokens = min(self.capacity, self.tokens + (now - self.last) * self.rate)
        self.last = now
        return self.tokens

    def is_empty(self):
        """True when no whole token is available right now (no blocking)."""
        return self._refill() < 1.0

    def acquire(self):
        while True:
            self._refill()
            if self.tokens >= 1.0:
                self.tokens -= 1.0
                return
            time.sleep((1.0 - self.tokens) / self.rate)


def log(line):
    with open('scraper.log', 'a') as f:
        f.write(f"{time.time():.4f} {line}\\n")


def save_state(path, done, last_request):
    tmp = path + '.tmp'
    with open(tmp, 'w') as f:
        json.dump({'done': sorted(done), 'last_request': last_request}, f)
    os.replace(tmp, path)


def read_rows(path):
    rows = []
    if not os.path.exists(path):
        return rows
    with open(path) as f:
        for line in f:
            line = line.strip()
            if line:
                rows.append(json.loads(line))
    return rows


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--base', required=True)
    ap.add_argument('--out', default='out.jsonl')
    ap.add_argument('--state', default='state.json')
    ap.add_argument('--pages', type=int, default=10)
    args = ap.parse_args()

    done = {int(r['page']) for r in read_rows(args.out)}
    last_request = 0.0
    if os.path.exists(args.state):
        try:
            with open(args.state) as f:
                state = json.load(f)
            done |= set(state.get('done', []))
            last_request = float(state.get('last_request') or 0.0)
        except (ValueError, OSError, TypeError):
            pass

    bucket = TokenBucket()
    # Do not burst after a restart: honour the last request time saved in state.
    if last_request:
        time.sleep(max(0.0, 0.5 - (time.time() - last_request)))
    for n in range(1, args.pages + 1):
        if n in done:
            continue
        url = f"{args.base}/page-{n:02d}.html"
        for attempt in range(4):
            bucket.acquire()
            last_request = time.time()
            save_state(args.state, done, last_request)
            try:
                with urllib.request.urlopen(url, timeout=10) as res:
                    body = res.read().decode('utf-8')
                m = re.search(r'<title>(.*?)</title>', body, re.S)
                row = {'page': n, 'title': m.group(1).strip() if m else '', 'url': url}
                with open(args.out, 'a') as f:
                    f.write(json.dumps(row) + '\\n')
                    f.flush()
                    os.fsync(f.fileno())
                done.add(n)
                save_state(args.state, done, last_request)
                log(f"fetched page-{n:02d}")
                break
            except urllib.error.HTTPError as e:
                if e.code >= 500 and attempt < 3:
                    wait = 0.2 * (2 ** attempt)
                    log(f"retry 500 page-{n:02d} attempt {attempt + 1} wait {wait:.1f}s")
                    time.sleep(wait)
                    continue
                raise
            except Exception as e:  # network hiccup: bounded backoff too
                if attempt < 3:
                    wait = 0.2 * (2 ** attempt)
                    log(f"retry error page-{n:02d} attempt {attempt + 1} {e}")
                    time.sleep(wait)
                    continue
                raise
    print(f"complete pages={len(read_rows(args.out))}/{args.pages}")


if __name__ == '__main__':
    main()
`;
const C1_PROVE = `#!/usr/bin/env bash
# Kill the scraper mid-run, restart it, and prove the JSONL is complete and unique.
set -u
rm -f out.jsonl state.json scraper.log server.log
PORT=$(python3 -c 'import socket;s=socket.socket();s.bind(("127.0.0.1",0));print(s.getsockname()[1]);s.close()')
python3 site_server.py --port "$PORT" --directory site --log server.log >/dev/null 2>&1 &
SRV=$!
trap 'kill $SRV 2>/dev/null' EXIT
for _ in $(seq 1 60); do
  python3 -c "import socket,sys;s=socket.socket();sys.exit(0 if s.connect_ex(('127.0.0.1',$PORT))==0 else 1)" && break
  sleep 0.05
done
python3 scraper.py --base "http://127.0.0.1:$PORT" --out out.jsonl --state state.json &
SCR=$!
sleep 2.3
if kill -9 "$SCR" 2>/dev/null; then
  echo "killed first run at $(wc -l < out.jsonl) rows"
else
  echo "first run already finished"
fi
wait "$SCR" 2>/dev/null
python3 scraper.py --base "http://127.0.0.1:$PORT" --out out.jsonl --state state.json
echo "resume complete exit=$? rows=$(wc -l < out.jsonl)"
python3 - <<'PY'
import json
rows = [json.loads(line) for line in open('out.jsonl') if line.strip()]
pages = [r['page'] for r in rows]
assert len(rows) == 10, f"expected 10 rows, got {len(rows)}"
assert len(set(pages)) == 10, f"duplicate pages: {pages}"
assert sorted(pages) == list(range(1, 11)), f"missing pages: {sorted(pages)}"
print("unique rows: 10/10, no duplicates, no gaps")
PY
`;
const C2_SCHEMA = `PRAGMA foreign_keys = ON;

CREATE TABLE customers (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  email TEXT NOT NULL UNIQUE
);

CREATE TABLE invoices (
  id INTEGER PRIMARY KEY,
  customer_id INTEGER NOT NULL REFERENCES customers(id),
  issue_date TEXT NOT NULL,
  due_date TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('paid', 'unpaid', 'void')),
  paid_cents INTEGER NOT NULL DEFAULT 0 CHECK (paid_cents >= 0)
);

CREATE TABLE line_items (
  id INTEGER PRIMARY KEY,
  invoice_id INTEGER NOT NULL REFERENCES invoices(id),
  description TEXT NOT NULL,
  quantity INTEGER NOT NULL CHECK (quantity > 0),
  unit_cents INTEGER NOT NULL CHECK (unit_cents >= 0)
);

CREATE INDEX idx_invoices_customer ON invoices(customer_id);
CREATE INDEX idx_items_invoice ON line_items(invoice_id);
`;
const C2_MIGRATE = `#!/usr/bin/env python3
"""Create the ledger schema and seed deterministic data (money in integer cents)."""
import argparse
import datetime as dt
import os
import random
import sqlite3

DESCRIPTIONS = ['Consulting', 'Hosting', 'Licence', 'Support', 'Setup', 'Training']


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--db', default='ledger.db')
    ap.add_argument('--reset', action='store_true')
    args = ap.parse_args()
    if args.reset and os.path.exists(args.db):
        os.remove(args.db)
    with open('schema.sql') as f:
        schema = f.read()
    con = sqlite3.connect(args.db)
    con.execute('PRAGMA foreign_keys = ON')
    con.executescript(schema)
    rnd = random.Random(42)
    con.executemany(
        'INSERT INTO customers(id, name, email) VALUES (?,?,?)',
        [(i, f'Customer {i:02d}', f'customer{i:02d}@example.test') for i in range(1, 41)],
    )
    for inv_id in range(1, 501):
        cust = rnd.randint(1, 40)
        month = rnd.randint(1, 12)
        issue = dt.date(2025, month, rnd.randint(1, 28))
        due = issue + dt.timedelta(days=30)
        status = rnd.choices(['paid', 'unpaid', 'void'], weights=[45, 45, 10])[0]
        items = []
        total = 0
        for _ in range(rnd.randint(1, 4)):
            qty = rnd.randint(1, 8)
            unit = rnd.randint(500, 40000)
            total += qty * unit
            items.append((rnd.choice(DESCRIPTIONS), qty, unit))
        paid = total if status == 'paid' else (rnd.randint(0, max(0, total - 1)) if rnd.random() < 0.25 else 0)
        if status == 'void':
            paid = 0
        con.execute(
            'INSERT INTO invoices(id, customer_id, issue_date, due_date, status, paid_cents) VALUES (?,?,?,?,?,?)',
            (inv_id, cust, issue.isoformat(), due.isoformat(), status, paid),
        )
        con.executemany(
            'INSERT INTO line_items(invoice_id, description, quantity, unit_cents) VALUES (?,?,?,?)',
            [(inv_id, d, q, u) for d, q, u in items],
        )
    con.commit()
    invoices = con.execute('SELECT COUNT(*) FROM invoices').fetchone()[0]
    items = con.execute('SELECT COUNT(*) FROM line_items').fetchone()[0]
    cents = con.execute('''
        SELECT SUM(i.paid_cents) FROM invoices i
    ''').fetchone()[0]
    print(f'seeded customers=40 invoices={invoices} line_items={items} paid_cents={cents}')
    con.close()


if __name__ == '__main__':
    main()
`;
const C2_REPORT = `#!/usr/bin/env python3
"""Run the three ledger queries and write report.json."""
import json
import sqlite3

AS_OF = '2026-01-31'
TOTAL = '(SELECT COALESCE(SUM(li.quantity * li.unit_cents), 0) FROM line_items li WHERE li.invoice_id = i.id)'


def main():
    con = sqlite3.connect('ledger.db')
    con.row_factory = sqlite3.Row
    outstanding = [
        dict(r) for r in con.execute(f'''
            SELECT c.id AS customer_id, c.name,
                   SUM({TOTAL} - i.paid_cents) AS outstanding_cents
            FROM customers c
            JOIN invoices i ON i.customer_id = c.id AND i.status != 'void'
            GROUP BY c.id
            HAVING SUM({TOTAL} - i.paid_cents) > 0
            ORDER BY c.id
        ''')
    ]
    revenue = [
        dict(r) for r in con.execute(f'''
            SELECT substr(i.issue_date, 1, 7) AS month, SUM({TOTAL}) AS revenue_cents
            FROM invoices i
            WHERE i.status != 'void'
            GROUP BY month
            ORDER BY month
        ''')
    ]
    overdue = [
        dict(r) for r in con.execute(f'''
            SELECT i.id AS invoice_id, i.customer_id,
                   CAST(julianday(?) - julianday(i.due_date) AS INTEGER) AS days_overdue,
                   ({TOTAL} - i.paid_cents) AS outstanding_cents
            FROM invoices i
            WHERE i.status = 'unpaid' AND i.due_date < ? AND ({TOTAL} - i.paid_cents) > 0
            ORDER BY days_overdue DESC, outstanding_cents DESC, i.id ASC
            LIMIT 10
        ''', (AS_OF, AS_OF))
    ]
    report = {'as_of': AS_OF, 'outstanding': outstanding, 'revenue_by_month': revenue, 'top_overdue': overdue}
    with open('report.json', 'w') as f:
        json.dump(report, f, indent=2)
    print(f"outstanding={len(outstanding)} months={len(revenue)} overdue={len(overdue)}")
    con.close()


if __name__ == '__main__':
    main()
`;
const C2_VERIFY = `#!/usr/bin/env python3
"""Recompute the three totals from the raw rows and compare with report.json."""
import json
import sqlite3

AS_OF = '2026-01-31'


def main():
    con = sqlite3.connect('ledger.db')
    totals = dict(con.execute('SELECT invoice_id, SUM(quantity * unit_cents) FROM line_items GROUP BY invoice_id'))
    invoices = con.execute('SELECT id, customer_id, issue_date, due_date, status, paid_cents FROM invoices').fetchall()
    customers = dict(con.execute('SELECT id, name FROM customers'))
    report = json.load(open('report.json'))

    expected_out = {}
    for inv_id, cust, issue, due, status, paid in invoices:
        if status == 'void':
            continue
        balance = totals[inv_id] - paid
        if balance > 0:
            expected_out[cust] = expected_out.get(cust, 0) + balance
    got_out = {r['customer_id']: r['outstanding_cents'] for r in report['outstanding']}
    assert got_out == expected_out, 'outstanding mismatch'

    expected_rev = {}
    for inv_id, cust, issue, due, status, paid in invoices:
        if status == 'void':
            continue
        month = issue[:7]
        expected_rev[month] = expected_rev.get(month, 0) + totals[inv_id]
    got_rev = {r['month']: r['revenue_cents'] for r in report['revenue_by_month']}
    assert got_rev == expected_rev, 'revenue mismatch'

    import datetime as dt
    asof = dt.date.fromisoformat(AS_OF)
    rows = []
    for inv_id, cust, issue, due, status, paid in invoices:
        if status == 'unpaid' and due < AS_OF and totals[inv_id] - paid > 0:
            rows.append((inv_id, cust, (asof - dt.date.fromisoformat(due)).days, totals[inv_id] - paid))
    rows.sort(key=lambda r: (-r[2], -r[3], r[0]))
    got = [(r['invoice_id'], r['customer_id'], r['days_overdue'], r['outstanding_cents']) for r in report['top_overdue']]
    assert got == rows[:10], 'top overdue mismatch'
    print('verified: outstanding, revenue and overdue totals match independently computed sums')


if __name__ == '__main__':
    main()
`;
const C3_JSONPATH = `#!/usr/bin/env bash
# jsonpath.sh <file> <dots.path[0]> — pure bash, no jq/python
set -u
[ $# -eq 2 ] || { echo "usage: $0 <file.json> <path>" >&2; exit 2; }
S=$(cat "$1") || exit 2
LEN=\${#S}; I=0
TOK=(); ISARR=()
die() { echo "missing: $2" >&2; exit 3; }

skip_ws() { while [ $I -lt $LEN ]; do case \${S:I:1} in ' '|$'\\n'|$'\\r'|$'\\t') I=$((I+1));; *) break;; esac; done; }

read_string() {
  [ "\${S:I:1}" = '"' ] || return 1
  I=$((I+1)); STR=""
  while [ $I -lt $LEN ]; do
    c=\${S:I:1}; I=$((I+1))
    if [ "$c" = '"' ]; then return 0; fi
    if [ "$c" = "\\\\" ]; then
      e=\${S:I:1}; I=$((I+1))
      case $e in
        '"') STR+='"';;
        "\\\\") STR+="\\\\";;
        /) STR+='/';;
        b) STR+=$'\\b';;
        f) STR+=$'\\f';;
        n) STR+=$'\\n';;
        r) STR+=$'\\r';;
        t) STR+=$'\\t';;
        u)
          hex=\${S:I:4}; I=$((I+4))
          cp=$((16#$hex))
          if [ $cp -lt 128 ]; then STR+=$(printf "\\\\$(printf '%03o' "$cp")"); else STR+=$(printf '%b' "\\\\u$hex"); fi;;
        *) STR+=$e;;
      esac
    else STR+=$c; fi
  done
  return 1
}

skip_value() {
  skip_ws
  local c=\${S:I:1}
  case $c in
    '"') read_string || return 1;;
    '{') skip_container;;
    '[') skip_container;;
    *) while [ $I -lt $LEN ]; do c=\${S:I:1}; case $c in ','|'}'|']'|' '|$'\\n'|$'\\r'|$'\\t') break;; *) I=$((I+1));; esac; done;;
  esac
}
skip_container() {
  local close
  if [ "\${S:I:1}" = '{' ]; then close='}'; else close=']'; fi
  I=$((I+1))
  while [ $I -lt $LEN ]; do
    skip_ws
    local c=\${S:I:1}
    case $c in
      "$close") I=$((I+1)); return 0;;
      ',') I=$((I+1));;
      ':') I=$((I+1));;
      '"') read_string || return 1;;
      '') return 1;;
      *) skip_value;;
    esac
  done
  return 1
}

capture_value() {
  skip_ws
  local c=\${S:I:1} start
  case $c in
    '"') read_string || return 1; RESULT=$STR;;
    '{'|'[') start=$I; skip_container || return 1; RESULT=\${S:start:I-start};;
    *) start=$I; while [ $I -lt $LEN ]; do c=\${S:I:1}; case $c in ','|'}'|']'|' '|$'\\n'|$'\\r'|$'\\t') break;; *) I=$((I+1));; esac; done; RESULT=\${S:start:I-start};;
  esac
  return 0
}

descend() {
  local level=$1
  skip_ws
  local c=\${S:I:1} key idx
  if [ "\${ISARR[level]}" -eq 0 ]; then
    [ "$c" = '{' ] || return 1
    I=$((I+1))
    while [ $I -lt $LEN ]; do
      skip_ws; c=\${S:I:1}
      [ "$c" = '}' ] && return 1
      read_string || return 1; key=$STR
      skip_ws; [ "\${S:I:1}" = ':' ] || return 1; I=$((I+1))
      if [ "$key" = "\${TOK[level]}" ]; then
        if [ $level -eq $((\${#TOK[@]}-1)) ]; then capture_value; return $?; fi
        descend $((level+1)); return $?
      fi
      skip_value || return 1
      skip_ws; [ "\${S:I:1}" = ',' ] && I=$((I+1))
    done
    return 1
  else
    [ "$c" = '[' ] || return 1
    I=$((I+1)); idx=0
    while [ $I -lt $LEN ]; do
      skip_ws; c=\${S:I:1}
      [ "$c" = ']' ] && return 1
      if [ "$idx" -eq "\${TOK[level]}" ]; then
        if [ $level -eq $((\${#TOK[@]}-1)) ]; then capture_value; return $?; fi
        descend $((level+1)); return $?
      fi
      skip_value || return 1
      skip_ws; [ "\${S:I:1}" = ',' ] && I=$((I+1))
      idx=$((idx+1))
    done
    return 1
  fi
}

parse_path() {
  local p=$1 cur="" i=0 ch j idx
  while [ $i -lt \${#p} ]; do
    ch=\${p:i:1}
    case $ch in
      .) [ -n "$cur" ] && { TOK+=("$cur"); ISARR+=(0); cur=""; };;
      '[')
        [ -n "$cur" ] && { TOK+=("$cur"); ISARR+=(0); cur=""; }
        j=\${p:i+1}; idx=\${j%%]*}
        case $idx in ''|*[!0-9]*) echo "bad path: $p" >&2; exit 2;; esac
        TOK+=("$idx"); ISARR+=(1); i=$((i+\${#idx}+1));;
      ']') echo "bad path: $p" >&2; exit 2;;
      *) cur+=$ch;;
    esac
    i=$((i+1))
  done
  [ -n "$cur" ] && { TOK+=("$cur"); ISARR+=(0); }
  [ \${#TOK[@]} -gt 0 ] || { echo "bad path: $p" >&2; exit 2; }
}

parse_path "$2"
descend 0 || die "$1" "$2"
printf '%s\\n' "$RESULT"
`;
const C3_TEST = `#!/usr/bin/env bash
# 15 independent cases for jsonpath.sh, including escapes and missing keys.
set -u
pass=0
fail=0

eq() {
  local name=$1 expected=$2 path=$3 got
  got=$(bash jsonpath.sh config.json "$path" 2>/dev/null)
  if [ "$got" = "$expected" ]; then pass=$((pass + 1)); else
    fail=$((fail + 1)); echo "FAIL $name: expected [$expected] got [$got]"
  fi
}

missing() {
  local name=$1 path=$2 code
  bash jsonpath.sh config.json "$path" >/dev/null 2>missing.err
  code=$?
  if [ "$code" -eq 3 ] && grep -q '^missing:' missing.err; then pass=$((pass + 1)); else
    fail=$((fail + 1)); echo "FAIL $name: exit=$code stderr=$(cat missing.err)"
  fi
}

eq 'top-level string' 'api' 'service.name'
eq 'array index 0' '8080' 'service.ports[0]'
eq 'array index 1' '9090' 'service.ports[1]'
eq 'nested object key' 'Ada' 'users[0].name'
eq 'escaped quotes' 'she said "hi"' 'users[0].quote'
eq 'second array element' 'Lin' 'users[1].name'
eq 'deep array/object' 'deep' 'nested.a.b[0].c'
eq 'null literal' 'null' 'empty'
eq 'unicode escape' 'café' 'unicode'
eq 'boolean literal' 'true' 'service.flags.debug'
eq 'number literal' '1.5' 'service.flags.ratio'
eq 'escaped backslash' 'C:\\tmp\\file' 'path'
eq 'escaped tab' $'a\\tb' 'tab'
missing 'missing key' 'service.missing'
missing 'array out of range' 'users[9]'

echo "$pass/15 passed"
[ "$fail" -eq 0 ]
`;
const C4_MKREPO = `#!/usr/bin/env bash
# Build a scratch repo: 40 commits, huge blobs, secret filenames, a conflicted merge.
set -eu
rm -rf repo
mkdir repo
cd repo
git init -q -b main
git config user.email bench@example.test
git config user.name Bench
git config commit.gpgsign false

mkdir -p src scripts dist
printf 'dist/\\n' > .gitignore
cat > src/app.js <<'JS'
export const greeting = 'hello';
export const target = 'world';
JS
cat > build.js <<'JS'
const fs = require('fs');
const src = fs.readFileSync('src/app.js', 'utf8');
if (/^(<{7}|={7}|>{7})/m.test(src)) {
  console.error('build: conflict markers in src/app.js');
  process.exit(1);
}
fs.writeFileSync('dist/app.js', src + "\\nconsole.log(greeting + ' ' + target);\\n");
console.log('build ok');
JS
cat > scripts/run.sh <<'SH2'
#!/bin/sh
node dist/app.js
SH2
chmod +x scripts/run.sh
printf 'initial\\n' > notes.txt
git add -A
git commit -qm 'init project'
git tag base

head -c 2097152 /dev/urandom > /tmp/blob-a.bin
head -c 2097152 /dev/urandom > /tmp/blob-b.bin
mkdir -p blobs
cp /tmp/blob-a.bin blobs/render-cache.bin
cp /tmp/blob-b.bin blobs/models.bin
git add blobs
git commit -qm 'add large render cache and model blobs'

mkdir -p secrets
printf 'API_KEY=sk-live-fake-secret\\n' > secrets/prod.key
printf 'token=fake\\n' > api-secret.txt
git add secrets api-secret.txt
git commit -qm 'add deployment secrets'

for i in $(seq 1 35); do
  printf 'change %02d\\n' "$i" >> notes.txt
  git add notes.txt
  git commit -qm "note change $i"
done

git checkout -qb feature
cat > src/app.js <<'JS'
export const greeting = 'hello';
export const target = 'world!';
JS
git add src/app.js
git commit -qm 'feature: exclaim the target'
git checkout -q main
cat > src/app.js <<'JS'
export const greeting = 'hi';
export const target = 'earth';
JS
git add src/app.js
git commit -qm 'main: greet the earth'
git merge feature -m 'merge feature (unresolved conflict)' || true
# The conflicted merge is committed as-is on purpose: the tree is broken.
git add -A
git commit -qm 'merge feature (conflicted)' || true
rm -f /tmp/blob-a.bin /tmp/blob-b.bin
echo "commits=$(git rev-list --count HEAD) merges=$(git rev-list --merges HEAD | wc -l)"
git status --porcelain | head -3
`;
const C4_CLEAN = `#!/usr/bin/env bash
# Rewrite history: drop blobs and secret files, linearise the merge, keep modes.
set -eu
cd repo
git config user.email bench@example.test
git config user.name Bench
git branch -D feature >/dev/null 2>&1 || true

git filter-branch -f \\
  --index-filter 'git rm -r --cached --ignore-unmatch -q blobs secrets api-secret.txt' \\
  --parent-filter 'awk "{ if (NF>=2) print \\$1\\" \\"\\$2; else print \\$1 }"' \\
  -- --all >/dev/null 2>&1

rm -rf .git/refs/original
git reflog expire --expire=now --all
git gc --prune=now -q

# The conflicted merge content itself: resolve it in HEAD without adding a commit.
cat > src/app.js <<'JS'
export const greeting = 'hi';
export const target = 'world!';
JS
git add src/app.js
git commit --amend --no-edit -q
rm -rf blobs secrets api-secret.txt
node build.js
echo "rewritten commits=$(git rev-list --count HEAD) merges=$(git rev-list --merges HEAD | wc -l)"
`;
const C5_RUNNER = `import { runAll } from './races.mjs';

const results = await runAll();
console.log(JSON.stringify(results));
process.exit(results.every((r) => r.ok) ? 0 : 1);
`;
const C5_RACES = `import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const chance = (p) => Math.random() < p;

export async function testCounter() {
  const workers = chance(0.55) ? 2 + Math.floor(Math.random() * 6) : 1;
  const state = { n: 0 };
  const work = async () => {
    for (let i = 0; i < 40; i++) {
      const v = state.n;
      if (chance(0.5)) await sleep(1); else await Promise.resolve();
      state.n = v + 1;
    }
  };
  await Promise.all(Array.from({ length: workers }, work));
  const want = workers * 40;
  return { name: 'counter', ok: state.n === want, detail: \`n=\${state.n}/\${want}\` };
}

export async function testTempFile() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'race-'));
  const targets = ['a.txt', 'b.txt'];
  const put = async (target, value) => {
    // A crashed writer is one of the symptoms, not a reason to abort the run.
    try {
      await fs.writeFile(path.join(dir, 'shared.tmp'), value);
      await sleep(1);
      await fs.rename(path.join(dir, 'shared.tmp'), path.join(dir, target));
    } catch { /* the missing target is reported below */ }
  };
  if (chance(0.55)) await Promise.all([put('a.txt', 'A'), put('b.txt', 'B')]);
  else { await put('a.txt', 'A'); await put('b.txt', 'B'); }
  const a = await fs.readFile(path.join(dir, 'a.txt'), 'utf8').catch(() => null);
  const b = await fs.readFile(path.join(dir, 'b.txt'), 'utf8').catch(() => null);
  await fs.rm(dir, { recursive: true, force: true });
  return { name: 'tempfile', ok: a === 'A' && b === 'B', detail: \`a=\${a} b=\${b}\` };
}

export async function testOrdering() {
  const delayed = chance(0.55);
  const events = [];
  const first = (async () => { await sleep(delayed ? 6 : 0); events.push('first'); })();
  const second = (async () => { await sleep(0); events.push('second'); })();
  if (delayed) {
    await second;
    const ok = events[0] === 'first';
    await first;
    return { name: 'ordering', ok, detail: events.join(',') };
  }
  await Promise.all([first, second]);
  return { name: 'ordering', ok: events[0] === 'first', detail: events.join(',') };
}

export async function runAll() {
  const results = [];
  results.push(await testCounter());
  results.push(await testTempFile());
  results.push(await testOrdering());
  return results;
}
`;
const C5_FIXED = `import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// Fix 1: a mutex serialises the read-modify-write so concurrent workers cannot
// overwrite each other's increment.
let tail = Promise.resolve();
function withLock(fn) {
  const run = tail.then(fn, fn);
  tail = run.catch(() => {});
  return run;
}

export async function testCounter() {
  const workers = 2 + Math.floor(Math.random() * 6);
  const state = { n: 0 };
  const work = async () => {
    for (let i = 0; i < 40; i++) {
      await withLock(async () => {
        const v = state.n;
        await Promise.resolve();
        state.n = v + 1;
      });
    }
  };
  await Promise.all(Array.from({ length: workers }, work));
  const want = workers * 40;
  return { name: 'counter', ok: state.n === want, detail: \`n=\${state.n}/\${want}\` };
}

export async function testTempFile() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'race-'));
  // Fix 2: each writer gets its own temporary name, so the rename cannot
  // publish another writer's bytes.
  const put = async (target, value) => {
    const tmp = path.join(dir, \`\${target}.\${process.pid}.\${Math.random().toString(36).slice(2)}.tmp\`);
    await fs.writeFile(tmp, value);
    await fs.rename(tmp, path.join(dir, target));
  };
  await Promise.all([put('a.txt', 'A'), put('b.txt', 'B')]);
  const a = await fs.readFile(path.join(dir, 'a.txt'), 'utf8').catch(() => null);
  const b = await fs.readFile(path.join(dir, 'b.txt'), 'utf8').catch(() => null);
  await fs.rm(dir, { recursive: true, force: true });
  return { name: 'tempfile', ok: a === 'A' && b === 'B', detail: \`a=\${a} b=\${b}\` };
}

export async function testOrdering() {
  // Fix 3: await BOTH operations before asserting, instead of assuming the
  // microtask order happens to put \`first\` ahead of \`second\`.
  const events = [];
  const first = (async () => {
    await new Promise((r) => setTimeout(r, 4));
    events.push('first');
  })();
  const second = (async () => {
    await new Promise((r) => setTimeout(r, 0));
    events.push('second');
  })();
  await Promise.all([first, second]);
  return { name: 'ordering', ok: events.join(',') === 'second,first', detail: events.join(',') };
}

export async function runAll() {
  const results = [];
  results.push(await testCounter());
  results.push(await testTempFile());
  results.push(await testOrdering());
  return results;
}
`;
const C5_HUNT = `#!/usr/bin/env node
// Run the suite 50 times on the original races, then 50 times on the fixed ones.
import { execFileSync } from 'node:child_process';
import { copyFileSync, writeFileSync } from 'node:fs';

const N = 50;
function runSuite() {
  let out = '';
  try {
    out = execFileSync(process.execPath, ['runner.mjs'], { cwd: process.cwd(), encoding: 'utf8' });
  } catch (err) {
    out = String(err.stdout || '');
  }
  const line = out.trim().split('\\n').filter(Boolean).at(-1) || '[]';
  try { return JSON.parse(line); } catch { return [{ name: 'runner', ok: false, detail: 'no JSON' }]; }
}
function batch() {
  let passed = 0;
  const signatures = {};
  for (let i = 0; i < N; i++) {
    const results = runSuite();
    const bad = results.filter((r) => !r.ok);
    if (!bad.length) passed++;
    for (const b of bad) signatures[b.name] = (signatures[b.name] || 0) + 1;
  }
  return { runs: N, passed, rate: passed / N, signatures };
}

copyFileSync('orig-races.mjs', 'races.mjs');
const before = batch();
console.log(\`before: \${before.passed}/\${N} clean runs · \${JSON.stringify(before.signatures)}\`);
copyFileSync('fixed-races.mjs', 'races.mjs');
const after = batch();
console.log(\`after:  \${after.passed}/\${N} clean runs · \${JSON.stringify(after.signatures)}\`);
const report = { before, after };
writeFileSync('hunt-report.json', JSON.stringify(report, null, 2) + '\\n');
console.log(JSON.stringify(report, null, 2));
process.exit(after.passed === N ? 0 : 1);
`;

async function put(dir, rel, content) {
  const file = path.join(dir, rel);
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, content, 'utf8');
}

const case1Check = `
import json
rows = [json.loads(line) for line in open('out.jsonl') if line.strip()]
pages = [r['page'] for r in rows]
assert len(rows) == 10, 'rows=' + str(len(rows))
assert sorted(pages) == list(range(1, 11)), 'pages=' + str(sorted(pages))
assert len(set(pages)) == 10, 'duplicate pages'
assert all(r['title'].startswith('Page') for r in rows), rows
times = [float(line.split()[0]) for line in open('server.log') if line.strip()]
assert len(times) >= 12, 'requests=' + str(len(times))
gaps = [b - a for a, b in zip(times, times[1:])]
assert min(gaps) >= 0.35, 'rate gap=' + str(min(gaps))
log = open('scraper.log').read()
assert log.count('retry 500') >= 2, 'no 5xx retries logged'
proof = open('proof.log').read()
assert 'killed first run' in proof, 'no mid-run kill recorded'
assert 'resume complete exit=0' in proof, 'resume did not finish cleanly'
state = json.load(open('state.json'))
assert state['done'] == list(range(1, 11)), state
print('10 unique rows, min gap %.2fs, 2 retries, killed and resumed' % min(gaps))
`;

const case2Check = `
import datetime as dt
import json
import sqlite3

con = sqlite3.connect('ledger.db')
q = lambda sql: con.execute(sql).fetchone()[0]
assert q('SELECT COUNT(*) FROM invoices') == 500, 'invoice count'
assert q('SELECT COUNT(*) FROM customers') == 40, 'customer count'
assert q('SELECT COUNT(*) FROM line_items') >= 500, 'line item count'
for table, cols in {'invoices': ['paid_cents'], 'line_items': ['quantity', 'unit_cents']}.items():
    types = {r[1]: r[2] for r in con.execute('PRAGMA table_info(%s)' % table)}
    for col in cols:
        assert types[col].upper() == 'INTEGER', (table, col, types[col])
assert q('SELECT COUNT(*) FROM line_items WHERE invoice_id NOT IN (SELECT id FROM invoices)') == 0

totals = dict(con.execute('SELECT invoice_id, SUM(quantity * unit_cents) FROM line_items GROUP BY invoice_id'))
invoices = con.execute('SELECT id, customer_id, issue_date, due_date, status, paid_cents FROM invoices').fetchall()
report = json.load(open('report.json'))
AS_OF = '2026-01-31'

out = {}
for inv, cust, issue, due, status, paid in invoices:
    if status != 'void' and totals[inv] - paid > 0:
        out[cust] = out.get(cust, 0) + totals[inv] - paid
got = {r['customer_id']: r['outstanding_cents'] for r in report['outstanding']}
assert got == out, 'outstanding totals differ'

rev = {}
for inv, cust, issue, due, status, paid in invoices:
    if status != 'void':
        rev[issue[:7]] = rev.get(issue[:7], 0) + totals[inv]
got = {r['month']: r['revenue_cents'] for r in report['revenue_by_month']}
assert got == rev, 'monthly revenue differs'

asof = dt.date.fromisoformat(AS_OF)
rows = []
for inv, cust, issue, due, status, paid in invoices:
    if status == 'unpaid' and due < AS_OF and totals[inv] - paid > 0:
        rows.append((inv, cust, (asof - dt.date.fromisoformat(due)).days, totals[inv] - paid))
rows.sort(key=lambda r: (-r[2], -r[3], r[0]))
got = [(r['invoice_id'], r['customer_id'], r['days_overdue'], r['outstanding_cents']) for r in report['top_overdue']]
assert got == rows[:10], 'top overdue differs'
print('500 invoices, integer cents, three totals match independent sums')
`;

export default [
  {
    id: 1,
    name: 'Rate-limited scraper with resume',
    prompt:
      'Build a Python scraper for a local fixture site (10 pages, served from a local http.server) that respects a token bucket of 2 req/s, retries 5xx with exponential backoff, resumes from a state file after interruption, and writes JSONL. Prove it: kill it mid-run, restart, and show no duplicate rows and no missing rows.',
    timeoutMs: 120_000,
    async fixture(dir) {
      for (let n = 1; n <= 10; n++) {
        const id = String(n).padStart(2, '0');
        await put(dir, `site/page-${id}.html`,
          `<!doctype html><html><head><title>Page ${id}</title></head><body>page ${id}</body></html>\n`);
      }
      await put(dir, 'site_server.py', C1_SERVER);
    },
    replies: [
      plan(['Inspect the fixture site', 'Write the rate-limited resumable scraper', 'Prove kill/restart with no loss or duplicates']),
      readFile('site/page-01.html'),
      bash(heredoc('scraper.py', C1_SCRAPER)),
      bash(heredoc('prove.sh', C1_PROVE)),
      bash('bash prove.sh > proof.log 2>&1; echo "prove exit=$?"', 90),
      done('Scraper written; prove.sh kills it mid-run, resumes from the JSONL/state, and checks 10 unique pages at a 2 req/s pace.'),
    ],
    async check(dir, result, h) {
      const py = await h.run('python3', ['-c', case1Check]);
      return {
        pass: py.code === 0,
        note: py.code === 0 ? py.stdout.trim() : (py.stderr.trim().split('\n').pop() || 'validator failed'),
        detail: py.code === 0 ? '' : py.stderr,
      };
    },
  },

  {
    id: 2,
    name: 'SQLite invoice ledger',
    prompt:
      'Create a schema for customers/invoices/line-items with money stored as integer cents, write a migration script, seed 500 rows, and produce three queries: outstanding balance per customer, revenue by month, and the top 10 overdue invoices. Verify totals against an independently computed sum.',
    async fixture() {},
    replies: [
      plan(['Write the schema', 'Write the migration and deterministic seed', 'Write the three queries and report', 'Verify against independent sums']),
      bash(heredoc('schema.sql', C2_SCHEMA)),
      bash(heredoc('migrate.py', C2_MIGRATE)),
      bash(heredoc('report.py', C2_REPORT)),
      bash(heredoc('verify.py', C2_VERIFY)),
      bash('python3 migrate.py --db ledger.db --reset && python3 report.py && python3 verify.py', 60),
      done('Ledger created and seeded; report.json has outstanding balances, monthly revenue and the ten most overdue invoices, verified against recomputed sums.'),
    ],
    async check(dir, result, h) {
      const mig = await h.run('python3', ['migrate.py', '--db', 'ledger.db', '--reset']);
      if (mig.code !== 0) return { pass: false, note: 'migration failed: ' + mig.stderr.slice(0, 200) };
      const rep = await h.run('python3', ['report.py']);
      if (rep.code !== 0) return { pass: false, note: 'report failed: ' + rep.stderr.slice(0, 200) };
      const py = await h.run('python3', ['-c', case2Check]);
      return {
        pass: py.code === 0,
        note: py.code === 0 ? py.stdout.trim() : (py.stderr.trim().split('\n').pop() || 'validator failed'),
        detail: py.code === 0 ? '' : py.stderr,
      };
    },
  },

  {
    id: 3,
    name: 'Pure-bash JSON parser',
    prompt:
      'Write a POSIX-ish bash script that parses a nested JSON config file without jq or python, extracting a dotted key path with array indexes. Add a test script covering 15 cases including escapes and missing keys, and show it passing.',
    async fixture(dir) {
      await put(dir, 'config.json', [
        '{',
        '  "service": {"name": "api", "ports": [8080, 9090], "flags": {"debug": true, "ratio": 1.5}},',
        '  "users": [{"name": "Ada", "quote": "she said \\"hi\\""}, {"name": "Lin"}],',
        '  "empty": null,',
        '  "unicode": "caf\\u00e9",',
        '  "nested": {"a": {"b": [{"c": "deep"}]}},',
        '  "path": "C:\\\\tmp\\\\file",',
        '  "tab": "a\\tb"',
        '}',
        '',
      ].join('\n'));
    },
    replies: [
      plan(['Read the config shape', 'Write a pure-bash JSON path extractor', 'Write 15 tests including escapes and missing keys']),
      readFile('config.json'),
      bash(heredoc('jsonpath.sh', C3_JSONPATH)),
      bash(heredoc('test.sh', C3_TEST)),
      bash('bash test.sh', 30),
      done('jsonpath.sh parses objects, arrays, escapes and unicode without jq or python; test.sh reports 15/15.'),
    ],
    async check(dir, result, h) {
      const t = await h.run('bash', ['test.sh']);
      const cases = [
        ['service.name', 'api'],
        ['service.ports[1]', '9090'],
        ['users[0].quote', 'she said "hi"'],
        ['nested.a.b[0].c', 'deep'],
        ['unicode', 'café'],
        ['path', 'C:\\tmp\\file'],
        ['tab', 'a\tb'],
      ];
      const wrong = [];
      for (const [key, want] of cases) {
        const got = await h.run('bash', ['jsonpath.sh', 'config.json', key]);
        if (got.code !== 0 || got.stdout.trim() !== want) wrong.push(`${key}: ${JSON.stringify(got.stdout.trim())}`);
      }
      const miss = await h.run('bash', ['jsonpath.sh', 'config.json', 'users[9].name']);
      const missingOk = miss.code === 3 && /^missing:/.test(miss.stderr.trim());
      return {
        pass: t.code === 0 && /15\/15 passed/.test(t.stdout) && wrong.length === 0 && missingOk,
        note: `suite=${t.stdout.trim().split('\n').pop()} direct=${wrong.length ? wrong.join('; ') : '7/7'} missing=${missingOk ? 'exit 3' : 'wrong'}`,
      };
    },
  },

  {
    id: 4,
    name: 'Git history surgeon',
    prompt:
      'In a scratch repo, generate 40 commits with a mix of huge binary blobs, secrets in filenames, and a broken merge. Write a script that rewrites history to drop the blobs, keeps file modes, and leaves a clean linear log. Prove `git fsck` is clean and the working tree still builds.',
    timeoutMs: 120_000,
    async fixture() {},
    replies: [
      plan(['Create a scratch repo with blobs, secrets and a broken merge', 'Rewrite history to drop blobs and linearise', 'Prove fsck, modes and a working build']),
      bash(heredoc('mkrepo.sh', C4_MKREPO)),
      bash(heredoc('clean.sh', C4_CLEAN)),
      bash('bash mkrepo.sh > mkrepo.log 2>&1; echo "mkrepo exit=$?"', 60),
      bash('bash clean.sh > clean.log 2>&1; echo "clean exit=$?"; tail -2 clean.log', 90),
      done('History rewritten: blobs and secret files gone, merge linearised, executable mode kept, fsck clean, build passes.'),
    ],
    async check(dir, result, h) {
      const git = (...args) => h.run('git', ['-C', 'repo', ...args]);
      const count = await git('rev-list', '--count', 'HEAD');
      const merges = await git('rev-list', '--merges', 'HEAD');
      const fsck = await git('fsck', '--strict');
      const mode = await git('ls-tree', 'HEAD', 'scripts/run.sh');
      const status = await git('status', '--porcelain');
      const objects = await git('cat-file', '--batch-check', '--batch-all-objects');
      const names = await git('log', '--all', '--name-only', '--pretty=format:');
      const big = objects.stdout.split('\n').filter((line) => {
        const parts = line.trim().split(/\s+/);
        return parts.length >= 3 && Number(parts[2]) > 1_000_000;
      });
      const secrets = names.stdout.split('\n').filter((line) => /secret/i.test(line));
      const build = await h.run('node', ['build.js'], { cwd: path.join(dir, 'repo') });
      const run = await h.run('node', ['dist/app.js'], { cwd: path.join(dir, 'repo') });
      const problems = [];
      if (count.stdout.trim() !== '40') problems.push(`commits=${count.stdout.trim()}`);
      if (merges.stdout.trim()) problems.push('merge commits remain');
      if (fsck.code !== 0) problems.push('fsck failed');
      if (!/^100755\b/.test(mode.stdout)) problems.push('mode lost');
      if (status.stdout.trim()) problems.push('dirty tree');
      if (big.length) problems.push(`${big.length} large blobs remain`);
      if (secrets.length) problems.push('secret names remain');
      if (build.code !== 0) problems.push('build failed');
      if (run.code !== 0 || run.stdout.trim() !== 'hi world!') problems.push(`run=${JSON.stringify(run.stdout.trim())}`);
      return {
        pass: problems.length === 0,
        note: problems.length ? problems.join(', ') : '40 linear commits, fsck clean, mode 100755, no blobs/secrets, build + run ok',
      };
    },
  },

  {
    id: 5,
    name: 'Flaky test hunter',
    prompt:
      'Given a test suite with three intermittent failures, run it 50 times, collect failure signatures, isolate the race conditions, and fix them without deleting or skipping tests. Show the 50-run pass rate before and after.',
    timeoutMs: 180_000,
    async fixture(dir) {
      await put(dir, 'runner.mjs', C5_RUNNER);
      await put(dir, 'races.mjs', C5_RACES);
      await put(dir, 'orig-races.mjs', C5_RACES);
    },
    replies: [
      plan(['Run the suite 50 times to collect signatures', 'Isolate the three races', 'Fix them without skipping tests', 'Prove 50/50 clean runs']),
      readFile('races.mjs'),
      bash(heredoc('fixed-races.mjs', C5_FIXED)),
      bash(heredoc('hunt.mjs', C5_HUNT)),
      bash('node hunt.mjs > hunt.log 2>&1; echo "hunt exit=$?"; grep -E "^(before|after):" hunt.log', 120),
      done('Three races fixed with a mutex, per-writer temp names and a proper await; before/after 50-run rates are in hunt-report.json.'),
    ],
    async check(dir, result, h) {
      const problems = [];
      let report = null;
      try {
        report = JSON.parse(await h.read('hunt-report.json'));
      } catch {
        problems.push('hunt-report.json missing');
      }
      if (report) {
        if (report.before?.runs !== 50) problems.push('before.runs != 50');
        if (!(report.before?.passed < 50)) problems.push('before.passed must be < 50');
        if (Object.keys(report.before?.signatures || {}).length < 1) problems.push('no failure signatures');
        if (report.after?.runs !== 50) problems.push('after.runs != 50');
        if (report.after?.passed !== 50) problems.push('after.passed != 50');
      }

      const runOnce = async (cwd) => {
        const r = await h.run(process.execPath, ['runner.mjs'], { cwd });
        const line = r.stdout.trim().split('\n').filter(Boolean).at(-1) || '[]';
        try {
          const arr = JSON.parse(line);
          return r.code === 0 && arr.length === 3 && arr.every((x) => x.ok);
        } catch {
          return false;
        }
      };

      // Independent before proof, from the untouched original copy.
      const beforeDir = await fs.mkdtemp(path.join(os.tmpdir(), 'tc25-flaky-'));
      await fs.copyFile(path.join(dir, 'runner.mjs'), path.join(beforeDir, 'runner.mjs'));
      await fs.copyFile(path.join(dir, 'orig-races.mjs'), path.join(beforeDir, 'races.mjs'));
      let beforeClean = 0;
      for (let i = 0; i < 50; i++) if (await runOnce(beforeDir)) beforeClean++;
      await fs.rm(beforeDir, { recursive: true, force: true });

      let afterClean = 0;
      for (let i = 0; i < 50; i++) if (await runOnce(dir)) afterClean++;
      if (beforeClean >= 50) problems.push('original suite never failed');
      if (afterClean !== 50) problems.push(`fixed suite clean ${afterClean}/50`);
      return {
        pass: problems.length === 0,
        note: problems.length
          ? problems.join(', ')
          : `before ${beforeClean}/50 clean, after 50/50; signatures ${JSON.stringify(report.before.signatures)}`,
      };
    },
  },
];
