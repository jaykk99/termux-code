/**
 * Node 20 has no node:sqlite (22.5+), but CI runs Node 20 and 22.
 * SQLite verification must fall back to the python3 sqlite3 module
 * and still really check the database: a good schema/DB passes and
 * bad SQL / non-integer money still fail. Forcing the python backend
 * here simulates Node 20 on a newer Node.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execSqliteScript, querySqlite, sqliteTables } from '../lib/sqlite-verify.mjs';
import { checkFinishDeliverables } from '../lib/finish-checks.mjs';
import { proofCheck } from '../benchmarks/25-prompts-round3-harness.mjs';

const temp = (prefix) => fs.mkdtemp(path.join(os.tmpdir(), prefix));
const SCHEMA = `
CREATE TABLE customers (id INTEGER PRIMARY KEY, name TEXT NOT NULL);
CREATE TABLE invoices (id INTEGER PRIMARY KEY, customer_id INTEGER NOT NULL, amount_cents INTEGER NOT NULL, status TEXT, issued_date TEXT, due_date TEXT);
CREATE TABLE line_items (id INTEGER PRIMARY KEY, invoice_id INTEGER NOT NULL, quantity INTEGER NOT NULL, unit_price_cents INTEGER NOT NULL);
`;
const C2 = 'Create a schema for customers/invoices/line-items with money stored as integer cents, write a migration script, seed 500 rows, and produce three queries: outstanding balance per customer, revenue by month, and the top 10 overdue invoices. Verify totals against an independently computed sum.';

async function withForcedPython(fn) {
  const prev = process.env.TERMUX_CODE_SQLITE_BACKEND;
  process.env.TERMUX_CODE_SQLITE_BACKEND = 'python3';
  try {
    return await fn();
  } finally {
    if (prev === undefined) delete process.env.TERMUX_CODE_SQLITE_BACKEND;
    else process.env.TERMUX_CODE_SQLITE_BACKEND = prev;
  }
}

test('sqlite fallback: python3 backend really loads schema and reads rows', async () => {
  const loaded = await execSqliteScript(':memory:', SCHEMA, { forcePython: true });
  assert.equal(loaded.backend, 'python3-sqlite3');
  assert.deepEqual([...loaded.tables].sort(), ['customers', 'invoices', 'line_items']);

  const root = await temp('tc-sqlite-fallback-');
  try {
    const dbPath = path.join(root, 'ledger.db');
    await execSqliteScript(dbPath, `${SCHEMA}
INSERT INTO customers(id,name) VALUES (1, 'Ada');
INSERT INTO invoices(id,customer_id,amount_cents,status) VALUES (1, 1, 1500, 'open');
INSERT INTO line_items(id,invoice_id,quantity,unit_price_cents) VALUES (1, 1, 1, 1500);`,
    { forcePython: true });
    const found = await sqliteTables(dbPath, { forcePython: true });
    assert.equal(found.backend, 'python3-sqlite3');
    assert.ok(found.tables.includes('invoices'));
    const { results } = await querySqlite(dbPath, [
      { key: 'n', sql: 'SELECT count(*) AS n FROM invoices' },
      { key: 'bad', sql: "SELECT count(*) AS n FROM invoices WHERE typeof(amount_cents) <> 'integer'" },
    ], { forcePython: true });
    assert.equal(Number(results.n[0].n), 1);
    assert.equal(Number(results.bad[0].n), 0);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('sqlite fallback: bad SQL still fails with the real SQLite error', async () => {
  await assert.rejects(
    execSqliteScript(':memory:', 'CREATE TABLE broken (id INTEGER,);', { forcePython: true }),
    /syntax error/i,
  );
  const root = await temp('tc-sqlite-fallback-bad-');
  try {
    const dbPath = path.join(root, 'ledger.db');
    await execSqliteScript(dbPath, SCHEMA, { forcePython: true });
    await assert.rejects(
      querySqlite(dbPath, [{ key: 'x', sql: 'SELECT * FROM no_such_table' }], { forcePython: true }),
      /no such table/i,
    );
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('sqlite fallback: finish gate passes a real DB and rejects non-integer cents without node:sqlite', async () => {
  const root = await temp('tc-sqlite-fallback-gate-');
  try {
    await fs.writeFile(path.join(root, 'migrate.sql'), SCHEMA);
    await fs.writeFile(path.join(root, 'seed.py'), 'import sqlite3\n# INSERT INTO rows\n');
    await fs.writeFile(path.join(root, 'run.py'), 'import sqlite3\n# SELECT outstanding balance per customer, revenue by month, overdue\n# Independent verification: recompute totals and mismatch check\n');
    const rows = [SCHEMA];
    for (let i = 1; i <= 500; i += 1) {
      rows.push(`INSERT INTO customers(id,name) VALUES (${i}, 'Customer ${i}');`);
      rows.push(`INSERT INTO invoices(id,customer_id,amount_cents,status,issued_date,due_date) VALUES (${i}, ${i}, ${1000 + i}, 'open', '2026-01-15', '2026-02-15');`);
    }
    for (let i = 1; i <= 20; i += 1) {
      rows.push(`INSERT INTO line_items(id,invoice_id,quantity,unit_price_cents) VALUES (${i}, ${i}, 2, 500);`);
    }
    await execSqliteScript(path.join(root, 'billing.db'), rows.join('\n'), { forcePython: true });

    await withForcedPython(async () => {
      const good = await checkFinishDeliverables(root, C2, { changed: ['migrate.sql', 'seed.py', 'run.py', 'billing.db'] });
      assert.equal(good.ok, true, JSON.stringify(good.issues));

      await execSqliteScript(path.join(root, 'billing.db'),
        'UPDATE invoices SET amount_cents = 12.5 WHERE id = 1', { forcePython: true });
      const bad = await checkFinishDeliverables(root, C2, { changed: ['migrate.sql', 'seed.py', 'run.py', 'billing.db'] });
      assert.equal(bad.ok, false);
      assert.ok(bad.issues.some((i) => i.code === 'money-not-integer-cents'), JSON.stringify(bad.issues));
    });
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('sqlite fallback: c2 proof check passes migrate.sql + seed without node:sqlite', async () => {
  const base = await temp('tc-sqlite-fallback-proof-');
  const work = path.join(base, 'work');
  const home = path.join(base, 'home');
  try {
    await fs.mkdir(work, { recursive: true });
    await fs.mkdir(home, { recursive: true });
    await fs.writeFile(path.join(work, 'migrate.sql'), SCHEMA);
    await fs.writeFile(path.join(work, 'seed.py'), `
import os, sqlite3
if os.path.exists('billing.db'): os.remove('billing.db')
conn = sqlite3.connect('billing.db')
conn.executescript(open('migrate.sql').read())
for i in range(1, 501):
    conn.execute('INSERT INTO customers(id,name) VALUES(?,?)', (i, f'Customer {i}'))
conn.execute("INSERT INTO invoices(id,customer_id,amount_cents,status,issued_date,due_date) VALUES(1,1,1500,'open','2026-01-01','2026-02-01')")
conn.execute("INSERT INTO line_items(id,invoice_id,quantity,unit_price_cents) VALUES(1,1,1,1500)")
conn.commit()
conn.close()
`);
    await fs.writeFile(path.join(work, 'run.py'), `
import sqlite3  # independent verification embedded in the runner
conn = sqlite3.connect('billing.db')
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
`);
    await withForcedPython(async () => {
      const result = await proofCheck(
        { id: 'c2-sqlite', work, home },
        { json: null, answer: '', verified: false, res: { stderr: '' } },
      );
      assert.equal(result.pass, true, result.note);
      assert.match(result.note, /dbRows=502/);
    });
  } finally {
    await fs.rm(base, { recursive: true, force: true });
  }
});
