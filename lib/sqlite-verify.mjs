/**
 * Real SQLite verification that works on every supported Node version.
 *
 * `node:sqlite` only exists on Node 22.5+; the CI matrix (and Termux
 * installs) also run Node 20, where importing it throws
 * "No such built-in module: node:sqlite". Verification must not turn
 * into a fake pass or a false failure there, so when the built-in is
 * missing this falls back to the python3 standard-library `sqlite3`
 * module, which runs the exact same SQL against the exact same
 * database file. If neither backend is available the call throws an
 * error with code 'SQLITE_UNAVAILABLE' instead of guessing.
 *
 * TERMUX_CODE_SQLITE_BACKEND=python3 forces the fallback (used by
 * tests to simulate Node 20 on a newer Node); =node forces the
 * built-in and surfaces its absence as an error.
 */
import { spawn } from 'node:child_process';

const PYTHON_TIMEOUT_MS = 15_000;

function backendChoice(opts = {}) {
  if (opts.forcePython) return 'python3';
  const env = String(process.env.TERMUX_CODE_SQLITE_BACKEND || '').toLowerCase();
  if (env === 'python3' || env === 'python') return 'python3';
  if (env === 'node') return 'node';
  return 'auto';
}

async function loadNodeSqlite() {
  const mod = await import('node:sqlite');
  if (typeof mod?.DatabaseSync !== 'function') {
    throw new Error('node:sqlite has no DatabaseSync export');
  }
  return mod.DatabaseSync;
}

function unavailableError(nodeErr, pythonErr) {
  const err = new Error(
    `no SQLite backend available to verify the database `
    + `(node:sqlite: ${nodeErr?.message || nodeErr}; python3 sqlite3: ${pythonErr?.message || pythonErr})`,
  );
  err.code = 'SQLITE_UNAVAILABLE';
  return err;
}

// Fixed driver: the payload arrives as JSON on stdin, so SQL text from
// a workspace file is only ever executed by SQLite itself, never by
// Python eval/exec. Rows come back as JSON objects keyed by column.
const PYTHON_DRIVER = `
import json, sqlite3, sys
from urllib.parse import quote
payload = json.load(sys.stdin)
db_path = payload["db"]
if payload.get("readOnly") and db_path != ":memory:":
    conn = sqlite3.connect("file:" + quote(db_path) + "?mode=ro", uri=True)
else:
    conn = sqlite3.connect(db_path)
try:
    if payload["mode"] == "exec":
        conn.executescript(payload["sql"])
        conn.commit()
        rows = conn.execute(
            "SELECT name FROM sqlite_master WHERE type='table'").fetchall()
        print(json.dumps({"tables": [r[0] for r in rows]}))
    else:
        out = {}
        for q in payload["queries"]:
            cur = conn.execute(q["sql"])
            cols = [d[0] for d in cur.description or []]
            out[q["key"]] = [
                {c: (v.decode("utf-8", "replace") if isinstance(v, bytes) else v)
                 for c, v in zip(cols, row)}
                for row in cur.fetchall()
            ]
        print(json.dumps({"results": out}))
finally:
    conn.close()
`;

function runPythonSqlite(payload) {
  return new Promise((resolve, reject) => {
    let child;
    try {
      child = spawn('python3', ['-c', PYTHON_DRIVER], {
        stdio: ['pipe', 'pipe', 'pipe'],
        shell: false,
      });
    } catch (err) {
      reject(err);
      return;
    }
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      try { child.kill('SIGKILL'); } catch { /* ignore */ }
    }, PYTHON_TIMEOUT_MS);
    child.stdout.on('data', (c) => { if (stdout.length < 2_000_000) stdout += c; });
    child.stderr.on('data', (c) => { if (stderr.length < 200_000) stderr += c; });
    child.on('error', (err) => { clearTimeout(timer); reject(err); });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (timedOut) {
        reject(new Error(`python3 sqlite3 verification timed out after ${PYTHON_TIMEOUT_MS}ms`));
        return;
      }
      if (code !== 0) {
        // Keep the real SQLite error (last traceback line), not a wrapper.
        const lines = stderr.trim().split('\n').filter(Boolean);
        const detail = (lines[lines.length - 1] || `python3 exited ${code}`)
          .replace(/^sqlite3\.\w+Error:\s*/, '');
        reject(new Error(detail));
        return;
      }
      try {
        resolve(JSON.parse(stdout));
      } catch {
        reject(new Error(`python3 sqlite3 verification returned unreadable output: ${stdout.slice(0, 120)}`));
      }
    });
    child.stdin.on('error', () => {});
    child.stdin.end(JSON.stringify(payload));
  });
}

/**
 * Execute a SQL script against a database file (or ':memory:') and
 * return the table names that exist afterwards. Throws the real
 * SQLite error when the script does not load.
 */
export async function execSqliteScript(dbPath, sql, opts = {}) {
  const choice = backendChoice(opts);
  if (choice !== 'python3') {
    let DatabaseSync = null;
    let nodeErr = null;
    try {
      DatabaseSync = await loadNodeSqlite();
    } catch (err) {
      nodeErr = err;
      if (choice === 'node') throw err;
    }
    if (DatabaseSync) {
      const db = new DatabaseSync(dbPath);
      try {
        db.exec(String(sql));
        const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table'")
          .all().map((r) => String(r.name));
        return { backend: 'node:sqlite', tables };
      } finally {
        try { db.close(); } catch { /* ignore */ }
      }
    }
    try {
      const out = await runPythonSqlite({ mode: 'exec', db: dbPath, sql: String(sql) });
      return { backend: 'python3-sqlite3', tables: out.tables.map(String) };
    } catch (pythonErr) {
      // A real SQL error from python is the answer, not "unavailable":
      // only spawn-level failures mean the fallback itself is missing.
      if (pythonErr?.code === 'ENOENT') throw unavailableError(nodeErr, pythonErr);
      throw pythonErr;
    }
  }
  const out = await runPythonSqlite({ mode: 'exec', db: dbPath, sql: String(sql) });
  return { backend: 'python3-sqlite3', tables: out.tables.map(String) };
}

/**
 * Run a batch of read queries in one backend session.
 * queries: [{ key, sql }] -> { backend, results: { key: [row, ...] } }
 * Throws the real SQLite error if any query fails.
 */
export async function querySqlite(dbPath, queries, opts = {}) {
  const readOnly = opts.readOnly !== false && dbPath !== ':memory:';
  const choice = backendChoice(opts);
  if (choice !== 'python3') {
    let DatabaseSync = null;
    let nodeErr = null;
    try {
      DatabaseSync = await loadNodeSqlite();
    } catch (err) {
      nodeErr = err;
      if (choice === 'node') throw err;
    }
    if (DatabaseSync) {
      const db = new DatabaseSync(dbPath, readOnly ? { readOnly: true } : {});
      try {
        const results = {};
        for (const q of queries) {
          results[q.key] = db.prepare(q.sql).all()
            .map((row) => ({ ...row }));
        }
        return { backend: 'node:sqlite', results };
      } finally {
        try { db.close(); } catch { /* ignore */ }
      }
    }
    try {
      const out = await runPythonSqlite({
        mode: 'query', db: dbPath, readOnly,
        queries: queries.map((q) => ({ key: q.key, sql: q.sql })),
      });
      return { backend: 'python3-sqlite3', results: out.results };
    } catch (pythonErr) {
      if (pythonErr?.code === 'ENOENT') throw unavailableError(nodeErr, pythonErr);
      throw pythonErr;
    }
  }
  const out = await runPythonSqlite({
    mode: 'query', db: dbPath, readOnly,
    queries: queries.map((q) => ({ key: q.key, sql: q.sql })),
  });
  return { backend: 'python3-sqlite3', results: out.results };
}

/** Table names in a database file, read-only. */
export async function sqliteTables(dbPath, opts = {}) {
  const { backend, results } = await querySqlite(dbPath, [
    { key: 'tables', sql: "SELECT name FROM sqlite_master WHERE type='table'" },
  ], opts);
  return { backend, tables: results.tables.map((r) => String(r.name)) };
}
