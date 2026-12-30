/**
 * No-network regression tests for the round-6 live-proof fixes:
 *  1. c1 proof harness passes --port for a scraper that requires named CLI flags.
 *  2. a resumed continuation with landed files is not held by WALK_WRITE_DUE
 *     when the prompt has no explicit filename.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { turn } from '../bin/termux-code.mjs';
import { proofCheck } from '../benchmarks/25-prompts-round3-harness.mjs';
import { checkpointSnapshot, writeTaskCheckpoint } from '../lib/task-checkpoint.mjs';
import { seedWorkspaceFixture } from '../lib/workspace-fixtures.mjs';
import { runTool } from '../lib/tools.mjs';

const temp = (prefix) => fs.mkdtemp(path.join(os.tmpdir(), prefix));
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const C1_PROMPT = 'Build a Python scraper for a local fixture site (10 pages, served from a local http.server) that respects a token bucket of 2 req/s, retries 5xx with exponential backoff, resumes from a state file after interruption, and writes JSONL. Prove it: kill it mid-run, restart, and show no duplicate rows and no missing rows.';

test('round6 rule1: c1 proof passes --port and reads fixed output/state files for a named-flag scraper', async () => {
  const base = await temp('tc-round6-proof-port-');
  const work = path.join(base, 'work');
  const home = path.join(base, 'home');
  try {
    await fs.mkdir(work, { recursive: true });
    await fs.mkdir(home, { recursive: true });
    seedWorkspaceFixture(work, C1_PROMPT);
    const scraper = `#!/usr/bin/env python3
import argparse, json, os, time, urllib.error, urllib.request

STATE_FILE = "state.json"
OUTPUT_FILE = "output.jsonl"

def load_state(path):
    try:
        with open(path) as f:
            data = json.load(f)
        return data if isinstance(data, dict) else {"completed": []}
    except Exception:
        return {"completed": []}

def save_state(path, state):
    tmp = path + ".tmp"
    with open(tmp, "w") as f:
        json.dump(state, f)
    os.replace(tmp, path)

def fetch(url):
    for attempt in range(4):
        try:
            with urllib.request.urlopen(url, timeout=5) as resp:
                return resp.read().decode("utf-8")
        except urllib.error.HTTPError as e:
            if 500 <= e.code < 600 and attempt < 3:
                time.sleep(0.05 * (2 ** attempt))
                continue
            raise
    raise RuntimeError("retries exhausted")

def main():
    ap = argparse.ArgumentParser(description="fixture scraper")
    ap.add_argument("--port", type=int, required=True)
    ap.add_argument("--pages", type=int, default=10)
    args = ap.parse_args()
    state = load_state(STATE_FILE)
    done = set(state.get("completed", []))
    if os.path.exists(OUTPUT_FILE):
        with open(OUTPUT_FILE) as f:
            for line in f:
                try:
                    done.add(int(json.loads(line)["page"]))
                except Exception:
                    pass
    with open(OUTPUT_FILE, "a") as out:
        for page in range(1, args.pages + 1):
            if page in done:
                continue
            html = fetch(f"http://127.0.0.1:{args.port}/?page={page}")
            out.write(json.dumps({"page": page, "html": html}) + "\\n")
            out.flush()
            done.add(page)
            state["completed"] = sorted(done)
            save_state(STATE_FILE, state)

if __name__ == "__main__":
    main()
`;
    await fs.writeFile(path.join(work, 'scraper.py'), scraper);
    const result = await proofCheck(
      { id: 'c1-scraper', work, home },
      { json: null, answer: '', verified: false, res: { stderr: '' } },
    );
    assert.equal(result.pass, true, result.note);
    assert.match(result.note, /real run\(seeded\) exit=0 rows=10 unique=10/);
    assert.match(result.note, /output=output\.jsonl/);
    assert.match(result.note, /corruptRecovery=true/);
  } finally {
    await fs.rm(base, { recursive: true, force: true });
  }
});

test('round6 rule2: resumed continuation with landed files does not hold read/test calls', async () => {
  const root = await temp('tc-round6-resume-walk-');
  const scraperPath = path.join(root, 'scraper.py');
  await fs.writeFile(scraperPath, 'print("already landed")\n');
  await writeTaskCheckpoint(root, checkpointSnapshot(
    { coding: true, changed: true, tested: true },
    {
      prompt: C1_PROMPT,
      stopReason: 'budget',
      modules: [{ path: 'scraper.py', lines: 1 }],
      changedFiles: ['scraper.py'],
    },
  ));
  const model = { id: 'x', provider: 'kilo', auth: 'none', label: 'x' };
  const messages = [
    { role: 'system', content: 'sys' },
    { role: 'user', content: 'continue' },
  ];
  const requests = [];
  const metrics = {};
  let calls = 0;
  const readReply = {
    text: '',
    toolCalls: [{ name: 'read_file', args: { path: 'scraper.py' } }],
    assistantMessage: { role: 'assistant', content: '' },
  };
  const finalReply = { text: 'Done: verified scraper.py.', toolCalls: [], assistantMessage: { role: 'assistant', content: 'Done: verified scraper.py.' } };
  const realLog = console.log;
  console.log = () => {};
  try {
    await turn(model, messages, null, root, async () => {
      requests.push(JSON.stringify(messages));
      calls += 1;
      if (calls === 1) await sleep(30);
      return calls === 1 ? readReply : finalReply;
    }, {}, {
      maxSteps: 4, maxTurns: 4, autoContinue: false, verify: { enabled: false },
      buildBudgetMs: 80, metrics,
      toolRunner: (name, args, ctx) => runTool(name, args, { ...ctx, approve: async () => true }),
    });
  } finally {
    console.log = realLog;
    await fs.rm(root, { recursive: true, force: true });
  }
  assert.ok(requests.length >= 2, 'the resumed read step ran');
  assert.equal(requests.some((r) => r.includes('WALK_WRITE_DUE')), false,
    'resumed landed files are not treated as no file landed');
  assert.ok(!metrics.walkOrder || !(metrics.walkOrder.holds > 0),
    'no walk-order hold on the resumed continuation');
});

test('round6 rule3: c2 proof accepts a combined run.py for queries plus verification', async () => {
  const base = await temp('tc-round6-c2-runner-');
  const work = path.join(base, 'work');
  const home = path.join(base, 'home');
  try {
    await fs.mkdir(work, { recursive: true });
    await fs.mkdir(home, { recursive: true });
    await fs.writeFile(path.join(work, 'migrate.sql'), `
CREATE TABLE customers (id INTEGER PRIMARY KEY, name TEXT NOT NULL, email TEXT);
CREATE TABLE invoices (id INTEGER PRIMARY KEY, customer_id INTEGER NOT NULL, amount_cents INTEGER NOT NULL, status TEXT NOT NULL, issued_date TEXT NOT NULL, due_date TEXT NOT NULL);
CREATE TABLE line_items (id INTEGER PRIMARY KEY, invoice_id INTEGER NOT NULL, quantity INTEGER NOT NULL, unit_price_cents INTEGER NOT NULL);
`);
    const seedScript = `
import os, sqlite3
if os.path.exists('app.db'): os.remove('app.db')
conn = sqlite3.connect('app.db')
conn.executescript(open('migrate.sql').read())
for i in range(1, 501):
    conn.execute('INSERT INTO customers(id,name,email) VALUES(?,?,?)', (i, f'Customer {i}', f'c{i}@example.com'))
conn.commit()
conn.close()
`;
    await fs.writeFile(path.join(work, 'seed.py'), seedScript);
    const runnerScript = `
import os, sqlite3  # independent verification embedded in the runner
if os.path.exists('billing.db'): os.remove('billing.db')
conn = sqlite3.connect('billing.db')
conn.executescript(open('migrate.sql').read())
for i in range(1, 501):
    conn.execute('INSERT INTO customers(id,name,email) VALUES(?,?,?)', (i, f'Customer {i}', f'c{i}@example.com'))
conn.execute("INSERT INTO invoices(id,customer_id,amount_cents,status,issued_date,due_date) VALUES(1,1,1500,'open','2026-01-01','2026-02-01')")
conn.execute("INSERT INTO line_items(id,invoice_id,quantity,unit_price_cents) VALUES(1,1,1,1500)")
conn.commit()
print('OUTSTANDING BALANCE PER CUSTOMER')
for row in conn.execute('SELECT c.id, SUM(i.amount_cents) AS balance FROM customers c LEFT JOIN invoices i ON i.customer_id = c.id GROUP BY c.id LIMIT 3'):
    print(row)
print('REVENUE BY MONTH')
for row in conn.execute("SELECT substr(issued_date,1,7) AS month, SUM(amount_cents) AS revenue FROM invoices GROUP BY month"):
    print(row)
print('TOP 10 OVERDUE INVOICES')
for row in conn.execute('SELECT id, customer_id, amount_cents, due_date FROM invoices ORDER BY due_date LIMIT 10'):
    print(row)
print('independent verification: invoice total cents =', conn.execute('SELECT SUM(amount_cents) FROM invoices').fetchone()[0])
conn.close()
`;
    await fs.writeFile(path.join(work, 'run.py'), runnerScript);
    const result = await proofCheck(
      { id: 'c2-sqlite', work, home },
      { json: null, answer: '', verified: false, res: { stderr: '' } },
    );
    assert.equal(result.pass, true, result.note);
    assert.match(result.note, /report=run\.py/);
    assert.match(result.note, /verify=run\.py#verification/);
  } finally {
    await fs.rm(base, { recursive: true, force: true });
  }
});
