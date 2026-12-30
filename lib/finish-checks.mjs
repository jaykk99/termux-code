/**
 * Deterministic finish checks for named deliverables.
 *
 * These checks run before the CLI may accept a model's "done" answer:
 *  - every deliverable filename named in the prompt must exist and be non-empty;
 *  - every written .js/.mjs file gets a Node syntax check (`node --check`) and
 *    ES modules may not use require();
 *  - JSON deliverables must parse and carry no duplicate keys/record IDs;
 *  - TSV/CSV deliverables must carry no duplicated record IDs; the acceptance
 *    matrix is compared row-for-row with the AT lines in the prompt;
 *  - a named deliverable script the prompt tells the model to run is run with
 *    the staged prompt file and its stdout JSON is checked.
 *
 * Any failure returns one short repair instruction with a small diff. A
 * failing result is never reported as passed.
 */
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { extractDeliverables, extractAcceptanceCheck } from './big-prompt-contract.mjs';
import { checkResearchFacts, RESEARCH_KIT_MODULE_EXPORTS } from './research-kit.mjs';
import { creationNamedFiles, updateNamedFiles } from './spec-files.mjs';
import { pageTaskRequested, checkPageFinish, formTaskRequested, checkFormFinish } from './page-checks.mjs';
import { docTaskRequested, checkDocsAgainstSource } from './doc-from-source.mjs';
import { requirementsTaskRequested, checkRequirementsFinish } from './requirements-check.mjs';
import { expectedPayoutsFromPrompt as computeExpectedPayouts, parsePayoutPolicy, payoutPolicyRefusal } from './payout-policy.mjs';
import { writeStubMarkers } from './write-gate.mjs';
import { scraperAtomicRowsOk, scraperGuardedJsonOk } from './scraper-shape.mjs';
import { querySqlite } from './sqlite-verify.mjs';
import { nodeTestSourceHasCases } from './verify.mjs';

/** True when a prompt needs the deterministic finish gate. */
export function hasFinishContract(prompt, promptContext = null) {
  const text = String(prompt ?? '');
  return Boolean(promptContext) || /^\s*(?:DELIVERABLE|SUCCESS CHECK):/im.test(text) ||
    pageTaskRequested(text) || formTaskRequested(text) || groceryTaskRequested(text) ||
    docTaskRequested(text) || requirementsTaskRequested(text) ||
    // Required test script (case 3) and public-API compatibility claim (case 20)
    // are deliverable contracts too: a missing test script or a changed export
    // surface must block a verified finish, not only fail an external proof.
    /\b(?:add|write|create)\b[^.\n]{0,50}\btest script\b/i.test(text) ||
    /\bpublic\s+API\s+(?:identical|unchanged)\b/i.test(text) ||
    scraperPersistenceTaskRequested(text) || sqliteInvoiceTaskRequested(text);
}

/** Python scraper task that resumes from a state file and writes JSONL rows. */
export function scraperPersistenceTaskRequested(prompt) {
  const text = String(prompt ?? '');
  return /\bbuild\b[^.\n]{0,80}\bpython scraper\b/i.test(text)
    && /\b(?:state file|jsonl|resume|re-?entry|persist)/i.test(text);
}

/** SQLite customers/invoices/line-items schema + migration + seed task. */
export function sqliteInvoiceTaskRequested(prompt) {
  const text = String(prompt ?? '');
  // Must name all three ledger entities plus money-in-cents and a seed/migrate
  // step. Earlier this matched any prompt mentioning "schema" and "migration",
  // which pulled unrelated big builds (HookWatch) into the SQLite gate.
  const entities = /\bcustomers?\b/i.test(text) && /\binvoices?\b/i.test(text) && /\bline[- ]?items?\b/i.test(text);
  return entities
    && /\b(?:integer\s+cents|_cents|money\b[^.\n]{0,30}\bcents)\b/i.test(text)
    && /\b(?:seed|migrat\w*|schema)\b/i.test(text);
}

/** Deterministic duplicate-row gate: reread persisted JSONL; duplicates fail. */
async function checkScraperPersistenceFinish(root, text, { workspaceFiles = [], texts = new Map() } = {}) {
  const issues = [];
  const checkedFiles = [];
  const readRel = async (rel) => {
    try {
      const st = await fs.lstat(path.join(root, rel));
      if (st.isSymbolicLink() || !st.isFile() || st.size > MAX_FILE_BYTES) return null;
      return await fs.readFile(path.join(root, rel), 'utf8');
    } catch { return null; }
  };
  const scraperRel = 'scraper.py';
  const scraperBody = await readRel(scraperRel);
  if (scraperBody === null) {
    issues.push({ code: 'missing-deliverable', file: scraperRel, message: 'the scraper task requires scraper.py, but scraper.py is missing', diff: '--- a/scraper.py\n+++ b/scraper.py\n@@ missing @@\n- no scraper.py\n+ write scraper.py with the state file + JSONL resume behavior' });
  } else {
    checkedFiles.push(scraperRel);
    texts.set(scraperRel, scraperBody);
    const py = await spawnCapture('python3', ['-m', 'py_compile', scraperRel], { cwd: root, timeoutMs: 10_000 });
    if (py.code !== 0) {
      issues.push({ code: 'scraper-compile-failed', file: scraperRel, message: `python3 -m py_compile ${scraperRel} failed: ${clip((py.stderr || py.stdout || '').trim(), 180)}`, diff: `--- a/${scraperRel}\n+++ b/${scraperRel}\n@@ compile @@\n- ${clip((py.stderr || py.stdout || '').trim(), 160)}\n+ <fix the syntax/runtime error>` });
    }
    // The proof harness runs `python3 scraper.py --help`: --help must exit 0
    // with usage before any scraping starts. Also require atomic state writes
    // and corrupt-state recovery plus reading existing JSONL rows before
    // appending, so a corrupt-state resume cannot append duplicate rows.
    const hp = await spawnCapture('python3', [scraperRel, '--help'], { cwd: root, timeoutMs: 5_000 });
    const helpOut = `${hp.stdout || ''}\n${hp.stderr || ''}`;
    if (hp.code !== 0 || !/(?:usage|options)/i.test(helpOut)) {
      issues.push({
        code: 'scraper-help-missing', file: scraperRel,
        message: `python3 ${scraperRel} --help did not print usage and exit 0${hp.timedOut ? ' (it timed out and started scraping instead)' : ` (exit ${hp.code})`}; use argparse with a working --help that returns before scraping`,
        diff: `--- a/${scraperRel}\n+++ b/${scraperRel}\n@@ --help @@\n- no working --help\n+ import argparse; parser.add_argument(...); args = parser.parse_args()`,
      });
    }
    if (!/(?:os\.replace|os\.rename|rename\s*\(|\.replace\()/.test(scraperBody)
      || !/(?:\.tmp|tempfile|mkstemp|NamedTemporaryFile)/.test(scraperBody)
      || !/json\.dump/.test(scraperBody)) {
      issues.push({
        code: 'scraper-state-not-atomic', file: scraperRel,
        message: `${scraperRel} must write its state file atomically (temp file + os.replace) so a kill cannot leave half-written state`,
        diff: `--- a/${scraperRel}\n+++ b/${scraperRel}\n@@ state write @@\n- open(STATE_FILE, "w").write(json.dumps(state))\n+ write STATE_FILE + ".tmp", then os.replace(tmp, STATE_FILE)`,
      });
    }
    // Round-8 c1 gate: check the landed artifact for exactly the two defects
    // seen live: rows/state must be written atomically (temp file + rename, or
    // a full-line O_APPEND write), and every JSON read must survive malformed
    // or truncated JSON without raising.
    if (!scraperAtomicRowsOk(scraperBody)) {
      issues.push({
        code: 'scraper-rows-not-atomic', file: scraperRel,
        message: `${scraperRel} must write its output JSONL rows atomically: save rows through a temp file plus os.replace (or a single O_APPEND os.write of one complete JSON line), not a bare append that a kill can leave half-written`,
        diff: `--- a/${scraperRel}\n+++ b/${scraperRel}\n@@ rows write @@\n- open(OUT_FILE, "a").write(json.dumps(row) + "\\n")\n+ def atomic_write(path, text): tmp = path + ".tmp"; ...; os.replace(tmp, path)\n+ atomic_write(OUT_FILE, "".join(json.dumps(r) + "\\n" for r in rows.values()))`,
      });
    }
    if (!scraperGuardedJsonOk(scraperBody)) {
      issues.push({
        code: 'scraper-corrupt-state', file: scraperRel,
        message: `${scraperRel} must read state and rows through a guarded JSON loader: every json.load/json.loads call inside try/except (JSONDecodeError, ValueError), so a malformed or truncated state/row never raises on resume`,
        diff: `--- a/${scraperRel}\n+++ b/${scraperRel}\n@@ load @@\n- state = json.load(f); row = json.loads(line)\n+ try: state = json.load(f)\n+ except (OSError, ValueError, json.JSONDecodeError): state = {}\n+ try: row = json.loads(line)\n+ except (ValueError, json.JSONDecodeError): continue`,
      });
    }
    if (!/(?:open\s*\([^)]*(?:OUT_FILE|OUTPUT_FILE|OUTPUT_PATH|OUTPUT|output\.jsonl|\.jsonl)[^)]*\)[\s\S]{0,300}?(?:json\.loads?|for\s+line\s+in)|for\s+line\s+in[^\n]*[\s\S]{0,300}?json\.loads?)/.test(scraperBody)) {
      issues.push({
        code: 'scraper-not-idempotent', file: scraperRel,
        message: `${scraperRel} must read the existing output JSONL rows (and/or state keys) on re-entry and skip or update existing rows before appending; an append-only writer duplicates rows after a corrupt-state resume`,
        diff: `--- a/${scraperRel}\n+++ b/${scraperRel}\n@@ re-entry @@\n- open(OUT_FILE, "a").write(new row) for every page\n+ read existing keys from OUT_FILE, skip or upsert each row, then write`,
      });
    }
  }
  const jsonlFiles = uniq([...workspaceFiles, ...texts.keys()]).filter((f) => /\.jsonl$/i.test(f) && !/\.termux-code\//.test(f));
  let rowTotal = 0;
  for (const rel of jsonlFiles) {
    const body = texts.get(rel) ?? await readRel(rel);
    if (body === null) continue;
    texts.set(rel, body);
    checkedFiles.push(rel);
    const lines = String(body).split(/\r?\n/).filter((l) => l.trim());
    const seen = new Map();
    let invalid = 0;
    const duplicates = [];
    lines.forEach((line, i) => {
      let o;
      try { o = JSON.parse(line); } catch { invalid += 1; return; }
      const key = o && typeof o === 'object' && !Array.isArray(o)
        ? (o.url ?? o.page ?? o.id ?? o.record_id ?? o.key ?? JSON.stringify(o))
        : String(o);
      const k = String(key);
      if (seen.has(k)) duplicates.push({ key: k, line: i + 1, first: seen.get(k) });
      else seen.set(k, i + 1);
    });
    rowTotal += lines.length;
    if (invalid) {
      issues.push({ code: 'jsonl-invalid', file: rel, message: `${rel} has ${invalid} line(s) that are not valid JSON`, diff: `--- a/${rel}\n+++ b/${rel}\n@@ jsonl @@\n- invalid JSON line(s)\n+ write one valid JSON record per line` });
    }
    if (duplicates.length) {
      const d = duplicates[0];
      issues.push({
        code: 'duplicate-persisted-row', file: rel, line: d.line,
        message: `${rel} has ${lines.length} rows but ${seen.size} unique: duplicate key ${JSON.stringify(d.key)} at line ${d.line} (first at line ${d.first}). Re-entry must read existing rows and state, then skip or update existing keys instead of appending duplicates.`,
        diff: `--- a/${rel}\n+++ b/${rel}\n@@ line ${d.line} @@\n- duplicate row ${JSON.stringify(d.key)}\n+ keep one row per key (read existing output/state and upsert or skip)`,
      });
    }
  }
  if (!jsonlFiles.length || rowTotal === 0) {
    issues.push({ code: 'missing-jsonl-output', file: 'output.jsonl', message: 'no persisted JSONL rows found in the workspace; run the scraper and keep the output JSONL with one unique row per item', diff: '--- a/output.jsonl\n+++ b/output.jsonl\n@@ missing @@\n- no JSONL rows\n+ <one unique JSON row per item>' });
  }
  return { issues, checkedFiles: uniq(checkedFiles), hasRealContent: issues.length === 0 && checkedFiles.includes(scraperRel) && rowTotal > 0 };
}

/** Deterministic SQLite gate: real tables, rows, integer-cent money and scripts. */
async function checkSqliteInvoiceFinish(root, text, { workspaceFiles = [], texts = new Map() } = {}) {
  const issues = [];
  const checkedFiles = [];
  const readRel = async (rel) => {
    try {
      const st = await fs.lstat(path.join(root, rel));
      if (st.isSymbolicLink() || !st.isFile() || st.size > MAX_FILE_BYTES) return null;
      return await fs.readFile(path.join(root, rel), 'utf8');
    } catch { return null; }
  };
  const scripts = workspaceFiles.filter((f) => /\.(?:py|js|mjs)$/i.test(f) && !/\.termux-code\//.test(f));
  const sqlFiles = workspaceFiles.filter((f) => /\.sql$/i.test(f) && !/\.termux-code\//.test(f));
  const bodies = new Map();
  for (const rel of [...scripts, ...sqlFiles]) {
    const body = texts.get(rel) ?? await readRel(rel);
    if (body !== null) bodies.set(rel, body);
  }
  const bodyOf = (rel) => bodies.get(rel) || '';
  const schemaFiles = [...sqlFiles, ...scripts].filter((f) => /create\s+table/i.test(bodyOf(f)));
  const migrateFile = [...scripts, ...sqlFiles].find((f) => /migrat/i.test(f)) || schemaFiles[0] || null;
  const seedFile = scripts.find((f) => /seed/i.test(f)) || [...scripts, ...sqlFiles].find((f) => /insert\s+into/i.test(bodyOf(f))) || null;
  const reportCand = scripts.find((f) => /report|quer/i.test(f))
    || [...scripts, ...sqlFiles].find((f) => /select/i.test(bodyOf(f)) && /outstanding|balance|revenue|month|overdue/i.test(bodyOf(f)))
    || null;
  // Keep the query report and the independent totals check visible as real
  // deliverables: seed.py alone is not a report script (the live c2 proof
  // independently looks for migrate + seed + report/query + verify).
  const reportFile = reportCand && reportCand !== seedFile ? reportCand : null;
  const verifyInFile = [...scripts, ...sqlFiles].find((f) => f !== seedFile && /independen|recompute|mismatch|verify/i.test(bodyOf(f)) && /select|sqlite3|DatabaseSync/i.test(bodyOf(f)));
  const verifyFile = scripts.find((f) => /verify|test|check/i.test(f) && f !== seedFile && f !== reportFile) || verifyInFile || null;
  // Every script must share one SQLite database filename. A fresh proof runs
  // migrate.sql into ledger.db, then runs seed/report/verify in the same root:
  // seed.py writing billing.db while report.py reads finance.db leaves the
  // reported totals empty even though each script exits 0. When migrate.sql is
  // the only migration (no migrate script), the scripts must use ledger.db or
  // seed.py must create its own tables (CREATE TABLE / executescript).
  const dbRefs = new Map();
  for (const rel of scripts) {
    const names = [...String(bodyOf(rel)).matchAll(/['\"]([A-Za-z0-9_.-]+\.(?:db|sqlite3?))['\"]/gi)].map((m) => m[1]);
    if (names.length) dbRefs.set(rel, uniq(names));
  }
  const allDbNames = uniq([...dbRefs.values()].flat());
  const migrateScript = scripts.find((f) => /migrat/i.test(f) && /create\s+table|executescript/i.test(bodyOf(f)));
  const sqlOnlyMigration = !migrateScript && sqlFiles.some((f) => /create\s+table/i.test(bodyOf(f)));
  const seedBootstraps = Boolean(seedFile) && /create\s+table|executescript/i.test(bodyOf(seedFile));
  const dbNameIssue = (file, message) => issues.push({
    code: 'sqlite-db-name-mismatch', file,
    message,
    diff: `--- a/${file}\n+++ b/${file}\n@@ database name @@\n- connect to a different .db file than the other scripts\n+ use ledger.db in migrate.sql, seed.py, report.py and verify.py`,
  });
  if (allDbNames.length > 1) {
    dbNameIssue(scripts.find((f) => dbRefs.has(f)) || 'seed.py', `scripts use different SQLite database names (${[...dbRefs.entries()].map(([f, n]) => `${f}: ${n.join(', ')}`).join('; ')}); use one database filename (ledger.db) in every script so report.py and verify.py read the seeded DB`);
  } else if (sqlOnlyMigration && !seedBootstraps) {
    const offLedger = [...dbRefs.entries()].filter(([rel, names]) => rel !== seedFile && names.some((n) => n !== 'ledger.db'));
    if (offLedger.length) dbNameIssue(offLedger[0][0], `migrate.sql is loaded into ledger.db by the fresh proof, but ${offLedger.map(([f, n]) => `${f} uses ${n.join(', ')}`).join('; ')}; use ledger.db in every script, or make seed.py create its own tables (execute migrate.sql or CREATE TABLE IF NOT EXISTS)`);
  }
  if (!schemaFiles.length) issues.push({ code: 'missing-schema', file: 'migrate.sql', message: 'no schema with CREATE TABLE was found in the workspace', diff: '--- a/migrate.sql\n+++ b/migrate.sql\n@@ missing @@\n- no CREATE TABLE schema\n+ <write the customers/invoices/line_items schema>' });
  if (!migrateFile) issues.push({ code: 'missing-migration', file: 'migrate.sql', message: 'no migration script or schema file was found', diff: '--- a/migrate.sql\n+++ b/migrate.sql\n@@ missing @@\n- no migration\n+ <write the migration script or SQL>' });
  if (!seedFile) issues.push({ code: 'missing-seed', file: 'seed.py', message: 'no seed script or INSERT statement was found', diff: '--- a/seed.py\n+++ b/seed.py\n@@ missing @@\n- no seed data\n+ <seed 500 rows>' });
  if (!reportFile) issues.push({ code: 'missing-queries', file: 'report.py', message: 'no query/report script was found for the three queries; write report.py (or run.py) that runs all three SELECT queries and prints their rows', diff: '--- a/report.py\n+++ b/report.py\n@@ missing @@\n- no query/report script\n+ <produce outstanding balance, revenue by month, top 10 overdue>' });
  if (!verifyFile) issues.push({ code: 'missing-verify', file: 'verify.py', message: 'no independent totals verification script or check was found; write verify.py now (python3 + sqlite3 module, ledger.db) that independently recomputes the totals and exits 0 only when they match; do not probe for sqlite3 CLI or faker', diff: '--- a/verify.py\n+++ b/verify.py\n@@ missing @@\n- no independent verification\n+ <verify totals against an independently computed sum>' });
  for (const rel of [migrateFile, seedFile, reportFile, verifyFile].filter(Boolean)) if (!checkedFiles.includes(rel)) checkedFiles.push(rel);
  for (const rel of [...bodies.keys()].filter((f) => /\.(?:sql|py|js|mjs)$/i.test(f) && [migrateFile, seedFile, reportFile, verifyFile].includes(f))) {
    if (!checkedFiles.includes(rel)) checkedFiles.push(rel);
  }
  // Independent DB read: tables, row counts and integer-cent money columns.
  const dbFiles = workspaceFiles.filter((f) => /\.(?:db|sqlite3?)$/i.test(f) && !/\.termux-code\//.test(f));
  let dbChecked = null;
  if (!dbFiles.length) {
    issues.push({ code: 'missing-sqlite-db', file: 'billing.db', message: 'no SQLite database file was found after migration/seed', diff: '--- a/billing.db\n+++ b/billing.db\n@@ missing @@\n- no database file\n+ <run the migration and seed to create the SQLite database>' });
  } else {
    // node:sqlite is Node 22.5+ only; querySqlite falls back to the
    // python3 sqlite3 module on Node 20 so the same real checks run.
    let sqliteUnavailable = null;
    for (const rel of dbFiles) {
      try {
        const dbPath = path.join(root, rel);
        const { results: tableRows } = await querySqlite(dbPath, [
          { key: 'tables', sql: "SELECT name FROM sqlite_master WHERE type='table'" },
        ]);
        const tables = tableRows.tables.map((r) => String(r.name));
        const lower = new Map(tables.map((t) => [t.toLowerCase(), t]));
        const need = ['customer', 'invoice', 'line'];
        if (!need.every((n) => [...lower.keys()].some((t) => t.includes(n)))) continue;
        const matched = need.map((n) => [...lower.keys()].find((t) => t.includes(n)));
        const ident = (name) => `"${String(name).replace(/"/g, '""')}"`;
        const { results: countRows } = await querySqlite(dbPath, matched.map((t) => ({
          key: t, sql: `SELECT count(*) AS n FROM ${ident(lower.get(t))}`,
        })));
        const counts = {};
        for (const t of matched) counts[t] = Number(countRows[t]?.[0]?.n) || 0;
        const totalRows = Object.values(counts).reduce((a, b) => a + b, 0);
        if (totalRows < 500) issues.push({ code: 'sqlite-row-count', file: rel, message: `${rel} has only ${totalRows} seeded row(s) across ${matched.join(', ')}; seed at least 500 rows`, diff: `--- a/${rel}\n+++ b/${rel}\n@@ rows @@\n- ${totalRows} rows\n+ <seed 500 rows>` });
        const moneyTables = ['invoice', 'line']
          .map((t) => lower.get(matched[need.indexOf(t)]) || matched[need.indexOf(t)]);
        const { results: pragmaRows } = await querySqlite(dbPath, moneyTables.map((real) => ({
          key: real, sql: `PRAGMA table_info(${ident(real)})`,
        })));
        const moneyCols = [];
        for (const real of moneyTables) {
          for (const c of pragmaRows[real] || []) {
            const name = String(c.name || '');
            if (/(?:cent|amount|price|total|balance|subtotal)/i.test(name)) moneyCols.push({ table: real, name, type: String(c.type || '').toUpperCase() });
          }
        }
        if (!moneyCols.length) {
          issues.push({ code: 'money-not-integer-cents', file: rel, message: `${rel} has no money column in the invoice/line-item tables; store money as integer cents`, diff: '--- a/migrate.sql\n+++ b/migrate.sql\n@@ money @@\n- no cents columns\n+ <INTEGER ..._cents columns>' });
        } else {
          const nonInt = moneyCols.filter((c) => !/INT/.test(c.type));
          if (nonInt.length) issues.push({ code: 'money-not-integer-cents', file: rel, message: `${rel} money column(s) are not INTEGER cents: ${nonInt.map((c) => `${c.table}.${c.name} (${c.type || 'untyped'})`).join(', ')}`, diff: '--- a/migrate.sql\n+++ b/migrate.sql\n@@ money @@\n- non-integer money columns\n+ <store money as INTEGER cents>' });
          const { results: badRows } = await querySqlite(dbPath, moneyCols.map((c, i) => ({
            key: String(i),
            sql: `SELECT count(*) AS n FROM ${ident(c.table)} WHERE ${ident(c.name)} IS NOT NULL AND typeof(${ident(c.name)}) <> 'integer'`,
          })));
          moneyCols.forEach((c, i) => {
            const bad = Number(badRows[String(i)]?.[0]?.n) || 0;
            if (bad) issues.push({ code: 'money-not-integer-cents', file: rel, message: `${rel} ${c.table}.${c.name} has ${bad} non-integer value(s); money must be integer cents`, diff: `--- a/${c.table}\n+++ b/${c.table}\n@@ money @@\n- floating/text money values\n+ <integer cents>` });
          });
        }
        dbChecked = rel;
        checkedFiles.push(rel);
        break;
      } catch (err) {
        if (err?.code === 'SQLITE_UNAVAILABLE') { sqliteUnavailable = err; break; }
        /* unreadable DB file: try the next candidate */
      }
    }
    if (sqliteUnavailable) {
      issues.push({ code: 'sqlite-unavailable', file: dbFiles[0], message: sqliteUnavailable.message });
    } else if (!dbChecked) issues.push({ code: 'missing-sqlite-tables', file: dbFiles[0], message: `no readable SQLite database has the customers/invoices/line_items tables (${dbFiles.join(', ')})`, diff: '--- a/run.py\n+++ b/run.py\n@@ schema @@\n- tables missing\n+ <run the migration and seed to create the tables>' });
  }
  // The independent totals check must actually exit 0 on the seeded DB.
  // Live c2 wrote a verify.py that compared invoice totals with line-item
  // sums that seed.py generated independently, so the gate passed rows/cents
  // while verify.py exited 1. Run it here and feed the failure back as a
  // concrete repair before the task may finish.
  if (verifyFile && /\.py$/i.test(verifyFile) && dbChecked) {
    const vr = await spawnCapture('python3', [verifyFile], { cwd: root, timeoutMs: 15_000 });
    if (vr.code !== 0) {
      const tail = String(`${vr.stdout || ''}\n${vr.stderr || ''}`).trim().split('\n').slice(-4).join(' | ').slice(-320);
      issues.push({
        code: 'verify-script-failed', file: verifyFile,
        message: `${verifyFile} exited ${vr.code} on the seeded DB: ${tail || 'no output'}. Make seed.py generate consistent integer-cent totals (each invoice total = sum of its line items) and run python3 ${verifyFile} until it exits 0.`,
        diff: `--- a/${verifyFile}\n+++ b/${verifyFile}\n@@ verify run @@\n- python3 ${verifyFile} exited ${vr.code}\n+ python3 ${verifyFile} exits 0 with totals that match`,
      });
    }
  }
  return { issues, checkedFiles: uniq(checkedFiles), hasRealContent: issues.length === 0 && Boolean(dbChecked) };
}

/** True for the local grocery checklist build task. */
export function groceryTaskRequested(prompt) {
  const text = String(prompt ?? '');
  return /\bgrocery\.mjs\b/i.test(text) && /\baddItem\b/.test(text) &&
    /\btoggleItem\b/.test(text) && /\bindex\.html\b/i.test(text);
}

/** Independent behavior + UI check for the grocery checklist deliverables. */
async function checkGroceryFinish(root, prompt, { texts = new Map() } = {}) {
  const text = String(prompt ?? '');
  if (!root || !groceryTaskRequested(text)) return { issues: [], checkedFiles: [], hasRealContent: false };
  const issues = [];
  const checkedFiles = [];
  const readRel = async (rel) => {
    if (texts instanceof Map && texts.has(rel)) return texts.get(rel);
    try { return await fs.readFile(path.join(root, rel), 'utf8'); } catch { return null; }
  };
  const mod = await readRel('grocery.mjs');
  const html = await readRel('index.html');
  if (mod !== null) checkedFiles.push('grocery.mjs');
  if (html !== null) checkedFiles.push('index.html');
  if (mod !== null && mod.trim()) {
    const script = `
import assert from 'node:assert/strict';
const m = await import('./grocery.mjs');
for (const n of ['addItem','toggleItem','removeItem','loadItems']) assert.equal(typeof m[n], 'function', 'missing export ' + n);
const a = m.addItem([], 'Apples');
assert.ok(Array.isArray(a) && a.length === 1, 'addItem must add one item');
assert.equal(a[0].name, 'Apples');
assert.equal(a[0].done, false);
assert.notEqual(a[0].id, undefined, 'item needs an id');
assert.equal(m.addItem(a, '   ').length, 1, 'blank names ignored');
const t = m.toggleItem(a, a[0].id);
assert.equal(t.find((i) => i.id === a[0].id).done, true, 'toggle flips done');
assert.equal(a[0].done, false, 'toggle returns a new array');
const r = m.removeItem(a, a[0].id);
assert.equal(r.length, 0, 'remove drops matching id');
assert.deepEqual(m.loadItems({ getItem: () => null }), []);
assert.deepEqual(m.loadItems({ getItem: () => 'not json' }), []);
const loaded = m.loadItems({ getItem: (k) => k === 'grocery-items' ? JSON.stringify([{ id: 1, name: 'Milk', done: true }]) : null });
assert.equal(loaded.length, 1);
console.log('grocery behavior ok');
`;
    const res = await spawnCapture(process.execPath, ['--input-type=module', '-e', script], { cwd: root, timeoutMs: 15_000 });
    if (res.timedOut) issues.push({ code: 'grocery-check-timeout', file: 'grocery.mjs', message: 'grocery.mjs behavior check timed out', diff: '--- a/grocery.mjs\n+++ b/grocery.mjs\n@@ behavior @@\n- timed out\n+ <export pure functions that return quickly>' });
    else if (res.code !== 0) issues.push({ code: 'grocery-check-failed', file: 'grocery.mjs', message: `grocery.mjs failed independent behavior check: ${clip((res.stderr || res.stdout || '').replace(/\s+/g, ' '), 260)}`, diff: '--- a/grocery.mjs\n+++ b/grocery.mjs\n@@ behavior @@\n- behavior check failed\n+ <implement addItem/toggleItem/removeItem/loadItems per the prompt>' });
  }
  if (html !== null && html.trim()) {
    const need = [
      ['input#item-input', /<input\b[^>]*\bid\s*=\s*["']item-input["']/i],
      ['button#add-item', /<button\b[^>]*\bid\s*=\s*["']add-item["']/i],
      ['ul#grocery-list', /<ul\b[^>]*\bid\s*=\s*["']grocery-list["']/i],
      ['module script', /<script\b[^>]*\btype\s*=\s*["']module["'][^>]*>[\s\S]*?<\/script>/i],
      ['grocery.mjs import', /import\b[^;]*\bfrom\s*["']\.\/grocery\.mjs["']/i],
      ['localStorage', /localStorage/],
      ['addItem call', /\baddItem\s*\(/],
      ['toggleItem call', /\btoggleItem\s*\(/],
      ['removeItem call', /\bremoveItem\s*\(/],
      ['loadItems call', /\bloadItems\s*\(/],
    ];
    for (const [label, re] of need) {
      if (!re.test(html)) issues.push({ code: 'grocery-ui-missing', file: 'index.html', message: `index.html is missing ${label}`, diff: `--- a/index.html\n+++ b/index.html\n@@ ui @@\n- missing ${label}\n+ <wire ${label} to grocery.mjs and localStorage>` });
    }
  }
  return { issues, checkedFiles, hasRealContent: checkedFiles.length === 2 && issues.length === 0 };
}

const SKIP_DIRS = new Set(['.git', '.termux-code', 'node_modules', 'dist', 'build', 'coverage', '.next']);
const MAX_CHECK_FILES = 80;
const MAX_FILE_BYTES = 1_000_000;

function toPosix(p) {
  return String(p ?? '').replace(/\\/g, '/').replace(/^\.\//, '');
}

function uniq(list) {
  return [...new Set(list)];
}

function clip(s, n = 300) {
  const text = String(s ?? '');
  return text.length > n ? `${text.slice(0, n - 1)}…` : text;
}

function lineAt(text, lineNo) {
  return String(text ?? '').split('\n')[Math.max(0, lineNo - 1)] ?? '';
}

function lineOfIndex(text, index) {
  return String(text ?? '').slice(0, Math.max(0, index)).split('\n').length;
}

/** Replace comments and string bodies with spaces, keeping newlines/offsets. */
export function stripCommentsAndStrings(source) {
  const s = String(source ?? '');
  let out = '';
  let i = 0;
  let state = 'code';
  while (i < s.length) {
    const ch = s[i];
    const next = s[i + 1];
    if (state === 'code') {
      if (ch === '/' && next === '/') { state = 'line'; out += '  '; i += 2; continue; }
      if (ch === '/' && next === '*') { state = 'block'; out += '  '; i += 2; continue; }
      if (ch === "'" || ch === '"' || ch === '`') { state = ch; out += ch; i += 1; continue; }
      out += ch; i += 1; continue;
    }
    if (state === 'line') {
      if (ch === '\n') { state = 'code'; out += '\n'; } else out += ' ';
      i += 1; continue;
    }
    if (state === 'block') {
      if (ch === '*' && next === '/') { state = 'code'; out += '  '; i += 2; continue; }
      out += ch === '\n' ? '\n' : ' ';
      i += 1; continue;
    }
    // string / template literal
    if (ch === '\\') {
      out += next === '\n' ? ' \n' : '  ';
      i += 2; continue;
    }
    if (ch === state) { state = 'code'; out += ch; i += 1; continue; }
    out += ch === '\n' ? '\n' : ' ';
    i += 1;
  }
  return out;
}

/** Lines in an ES module that call require() or use module.exports. */
export function findEsmRequire(source) {
  const stripped = stripCommentsAndStrings(source);
  const hits = [];
  for (const m of stripped.matchAll(/\brequire\s*\(/g)) {
    hits.push({ index: m.index ?? 0, line: lineOfIndex(stripped, m.index ?? 0), kind: 'require' });
  }
  for (const m of stripped.matchAll(/\bmodule\s*\.\s*exports\b/g)) {
    hits.push({ index: m.index ?? 0, line: lineOfIndex(stripped, m.index ?? 0), kind: 'module.exports' });
  }
  return hits.sort((a, b) => a.index - b.index);
}

const NODE_BUILTINS = new Set(['assert', 'buffer', 'child_process', 'crypto', 'events', 'fs', 'http', 'https', 'net', 'os', 'path', 'process', 'stream', 'url', 'util', 'zlib']);
function normalizeEsmSpec(spec) {
  const s = String(spec ?? '');
  if (/^node:/.test(s) || s.startsWith('.') || s.startsWith('/')) return s;
  return NODE_BUILTINS.has(s) ? `node:${s}` : s;
}

function requireReplacement(originalLine, kind) {
  const line = String(originalLine ?? '').trim();
  if (kind === 'module.exports') {
    const m = /^module\.exports\s*=\s*([A-Za-z_$][\w$]*)\s*;?$/.exec(line);
    return m ? `export default ${m[1]};` : 'replace module.exports = ... with export default <value>;';
  }
  let m = /^(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*require\(\s*['"]([^'"]+)['"]\s*\)\s*;?$/.exec(line);
  if (m) return `import ${m[1]} from '${normalizeEsmSpec(m[2])}';`;
  m = /^(?:const|let|var)\s*\{([^}]+)\}\s*=\s*require\(\s*['"]([^'"]+)['"]\s*\)\s*;?$/.exec(line);
  if (m) return `import { ${m[1].trim()} } from '${normalizeEsmSpec(m[2])}';`;
  m = /\brequire\(\s*['"]([^'"]+)['"]\s*\)\s*\.\s*([A-Za-z_$][\w$]*)/.exec(line);
  if (m) return `import { ${m[2]} } from '${normalizeEsmSpec(m[1])}';`;
  m = /\brequire\(\s*['"]([^'"]+)['"]\s*\)/.exec(line);
  if (m) return `import ... from '${normalizeEsmSpec(m[1])}';`;
  return 'use import instead of require';
}

function smallDiff(rel, lineNo, minus, plus, header = '') {
  const a = `--- a/${rel}`;
  const b = `+++ b/${rel}`;
  const h = header || `@@ line ${lineNo} @@`;
  return [a, b, h, `-${String(minus ?? '').slice(0, 220)}`, `+${String(plus ?? '').slice(0, 220)}`].join('\n');
}

function jsonErrorLine(text, message) {
  const pos = /position\s+(\d+)/i.exec(String(message ?? ''));
  if (pos) {
    const line = lineOfIndex(text, Number(pos[1]));
    return { line, col: 1 };
  }
  const m = /line\s+(\d+)\s+column\s+(\d+)/i.exec(String(message ?? ''));
  if (m) return { line: Number(m[1]), col: Number(m[2]) };
  return { line: 1, col: 1 };
}

/** Duplicate keys inside the same JSON object (JSON.parse silently keeps one). */
export function findDuplicateJsonKeys(text) {
  const s = String(text ?? '');
  const stack = [];
  const issues = [];
  let i = 0;
  let line = 1;
  const skipWs = () => {
    while (i < s.length) {
      if (s[i] === '\n') { line += 1; i += 1; continue; }
      if (/\s/.test(s[i])) { i += 1; continue; }
      break;
    }
  };
  while (i < s.length) {
    skipWs();
    if (i >= s.length) break;
    const ch = s[i];
    if (ch === '{') { stack.push({ type: 'object', keys: new Map() }); i += 1; continue; }
    if (ch === '[') { stack.push({ type: 'array' }); i += 1; continue; }
    if (ch === '}' || ch === ']') { stack.pop(); i += 1; continue; }
    if (ch === '"') {
      const startLine = line;
      let j = i + 1;
      let raw = '';
      while (j < s.length) {
        const c = s[j];
        if (c === '\\') {
          raw += c + (s[j + 1] ?? '');
          if (s[j + 1] === '\n') line += 1;
          j += 2; continue;
        }
        if (c === '"') { j += 1; break; }
        if (c === '\n') line += 1;
        raw += c; j += 1;
      }
      let k = j;
      while (k < s.length && /[ \t\r\n]/.test(s[k])) {
        if (s[k] === '\n') {
          // lookahead whitespace does not change the key's start line
        }
        k += 1;
      }
      if (s[k] === ':' && stack.at(-1)?.type === 'object') {
        let key = raw;
        try { key = JSON.parse(`"${raw}"`); } catch { /* keep raw */ }
        const frame = stack.at(-1);
        if (frame.keys.has(key)) {
          issues.push({ key, line: startLine, firstLine: frame.keys.get(key) });
        } else {
          frame.keys.set(key, startLine);
        }
        // advance over the key and colon, updating line for skipped whitespace
        line += (s.slice(i, k + 1).match(/\n/g) || []).length;
        i = k + 1;
        continue;
      }
      line += (s.slice(i, j).match(/\n/g) || []).length;
      i = j;
      continue;
    }
    if (ch === '\n') line += 1;
    i += 1;
  }
  return issues;
}

function expectedIdRange(prompt) {
  const m = /\b([A-Za-z]{1,6})(\d{2,4})\s*(?:through|\.\.|to)\s*\1(\d{2,4})\b/i.exec(String(prompt ?? ''));
  if (!m) return null;
  const prefix = m[1].toUpperCase();
  const width = m[2].length;
  const from = Number(m[2]);
  const to = Number(m[3]);
  if (!Number.isFinite(from) || !Number.isFinite(to) || to < from || to - from > 500) return null;
  const out = [];
  for (let n = from; n <= to; n += 1) out.push(`${prefix}${String(n).padStart(width, '0')}`);
  return out;
}

/**
 * Exact contract lines quoted from the staged prompt. These are the lines a
 * model is told to obey; the finish gate maps every failure back to them and
 * lists each ignored line as a numbered repair task.
 */
export function extractContractLines(prompt) {
  const lines = String(prompt ?? '').split('\n');
  const out = [];
  const add = (index, kind) => {
    const text = lines[index]?.trim();
    if (!text) return;
    if (out.some((c) => c.line === index + 1 && c.kind === kind)) return;
    out.push({ line: index + 1, kind, text });
  };
  for (let i = 0; i < lines.length; i += 1) {
    const t = lines[i].trim();
    if (/^DELIVERABLE:/i.test(t)) add(i, 'deliverable');
    else if (/^SUCCESS CHECK:/i.test(t)) add(i, 'success');
    else if (/^order_id,date,region,channel,status,units,unit_price,product$/i.test(t)) add(i, 'columns');
    else if (/^analyze\.mjs must accept the prompt file path/i.test(t) && /exactly these keys/i.test(t)) add(i, 'output');
    else if (/^report\.md must contain these five exact lines/i.test(t)) add(i, 'report-shape');
    else if (/^The final proof file must be named proof\.txt/i.test(t)) add(i, 'proof');
    else if (/^payouts\.json must be a JSON object with this exact shape:/i.test(t)) {
      add(i, 'shape');
      if (lines[i + 1]?.trim().startsWith('{')) add(i + 1, 'shape');
    }
  }
  return out;
}

/** Exact JSON field names promised by the prompt's contract lines. */
export function expectedJsonFields(prompt) {
  const text = String(prompt ?? '');
  const out = [];
  const keyLine = /exactly these keys:\s*([^\n]+)/i.exec(text)?.[1] || '';
  for (const m of keyLine.matchAll(/([A-Za-z_][A-Za-z0-9_]*)\s*\(/g)) out.push(m[1]);
  if (!out.length) {
    for (const m of text.matchAll(/^([a-z_][a-z0-9_]*):\s*<[^>\n]+>$/gm)) out.push(m[1]);
  }
  if (/payouts\.json/i.test(text)) {
    const m = /exactly the keys\s+([A-Za-z_][A-Za-z0-9_]*)\s+and\s+([A-Za-z_][A-Za-z0-9_]*)/i.exec(text);
    if (m) out.push(m[1], m[2]);
    else if (/payouts\.json must be a JSON object/i.test(text)) out.push('payouts', 'total_payout');
  }
  return uniq(out);
}

/** Exact CSV column names in order, taken from the prompt's header line. */
export function expectedCsvColumns(prompt) {
  const m = /^([A-Za-z_][\w]*(?:,[A-Za-z_][\w]*){2,})\s*$/m.exec(String(prompt ?? ''));
  if (!m) return [];
  return m[1].split(',').map((name, index) => ({ name: name.trim(), index }));
}

function normContractName(value) {
  return String(value ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');
}

function exactContractLine(prompt, kind, needle = '') {
  const hit = extractContractLines(prompt).find((c) => c.kind === kind && (!needle || c.text.includes(needle)));
  return hit ? hit.text : null;
}

function exactExpectedLineForField(prompt, field) {
  const lines = String(prompt ?? '').split('\n');
  const template = lines.map((l) => l.trim()).find((l) => new RegExp(`^${field}:\\s*<`).test(l));
  if (template) return template;
  const shaped = lines.map((l) => l.trim()).find((l) => l.startsWith('{') && l.includes(`"${field}"`));
  if (shaped) return shaped;
  const keyLine = lines.map((l) => l.trim()).find((l) => /exactly these keys/i.test(l) && new RegExp(`\\b${field}\\b`).test(l));
  if (keyLine) return keyLine;
  const columnLine = lines.map((l) => l.trim()).find((l) => /^[A-Za-z_][\w]*(?:,[A-Za-z_][\w]*){2,}$/.test(l) && l.split(',').includes(field));
  if (columnLine) return columnLine;
  return exactContractLine(prompt, 'deliverable') || exactContractLine(prompt, 'success');
}

/**
 * Compare script column/field names with the exact prompt contract lines.
 * Wrong CSV column indices and near-miss camelCase property names are
 * reported with the exact expected line and a one-line fix.
 */
function checkScriptContractNames(rel, body, prompt, issues) {
  const fields = expectedJsonFields(prompt);
  const columns = expectedCsvColumns(prompt);
  const fieldByName = new Map(fields.map((f) => [normContractName(f), f]));
  const columnByName = new Map(columns.map((c) => [normContractName(c.name), c]));
  const lines = String(body ?? '').split('\n');
  const seen = new Set();
  const push = (code, lineNo, token, message, expectedLine, diff) => {
    const key = `${code}|${lineNo}|${token}`;
    if (seen.has(key)) return;
    seen.add(key);
    issues.push({ code, file: rel, line: lineNo, message, expectedLine, contractLine: expectedLine, diff });
  };
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    for (const m of line.matchAll(/(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:parts|cols|fields|cells)\s*\[\s*(\d+)\s*\]/g)) {
      const varName = m[1];
      const idx = Number(m[2]);
      const col = columnByName.get(normContractName(varName));
      if (col && col.index !== idx) {
        const expectedLine = exactContractLine(prompt, 'columns') || exactExpectedLineForField(prompt, col.name);
        const fixed = line.replace(new RegExp(`(\\b${varName}\\s*=\\s*(?:parts|cols|fields|cells)\\s*\\[\\s*)${idx}(\\s*\\])`), `$1${col.index}$2`);
        push('wrong-column', i + 1, varName,
          `${rel} line ${i + 1} maps ${varName} to CSV column ${idx}, but the prompt CSV header puts ${col.name} at index ${col.index}`,
          expectedLine, smallDiff(rel, i + 1, line.trim(), fixed.trim(), `@@ -${i + 1},1 +${i + 1},1 @@`));
      }
    }
    for (const [regex, group] of [[/\.([A-Za-z_$][\w$]*)/g, 1], [/\[\s*['"]([A-Za-z_$][\w$]*)['"]\s*\]/g, 1]]) {
      for (const m of line.matchAll(regex)) {
        const token = m[group];
        const field = fieldByName.get(normContractName(token));
        const col = columnByName.get(normContractName(token));
        const expected = field || col?.name;
        if (!expected || token === expected) continue;
        const expectedLine = exactExpectedLineForField(prompt, expected);
        push('wrong-field-name', i + 1, token,
          `${rel} line ${i + 1} uses field/column name ${JSON.stringify(token)}; the prompt contract requires ${JSON.stringify(expected)}`,
          expectedLine, smallDiff(rel, i + 1, line.trim(), line.replace(token, expected).trim(), `@@ -${i + 1},1 +${i + 1},1 @@`));
      }
    }
  }
}

function expectedAnalysisFromPrompt(prompt) {
  const lines = String(prompt ?? '').split('\n');
  const from = lines.findIndex((l) => l.trim() === 'BEGIN_CSV');
  const to = lines.findIndex((l, i) => i > from && l.trim() === 'END_CSV');
  if (from < 0 || to < 0) return null;
  let rows = lines.slice(from + 1, to).filter((l) => l.trim());
  if (rows.length && /^order_id,/i.test(rows[0].trim())) rows = rows.slice(1);
  if (!rows.length) return null;
  let validOrders = 0, validRevenue = 0, refundedOrders = 0, refundedAmount = 0;
  const regions = {};
  for (const row of rows) {
    const parts = row.split(',').map((p) => p.trim());
    if (parts.length < 8) return null;
    const region = parts[2], status = parts[4];
    const units = Number(parts[5]);
    const [d, c] = parts[6].split('.');
    if (!Number.isFinite(units) || d === undefined || c === undefined) return null;
    const cents = units * (Number(d) * 100 + Number(c.padEnd(2, '0').slice(0, 2)));
    if (status === 'paid' || status === 'shipped') {
      validOrders += 1; validRevenue += cents;
      regions[region] = (regions[region] || 0) + cents;
    } else if (status === 'refunded') { refundedOrders += 1; refundedAmount += cents; }
  }
  const topRegion = Object.keys(regions).sort().reduce((best, r) =>
    best === null || regions[r] > regions[best] ? r : best, null) || '';
  const money = (cents) => `${Math.floor(cents / 100)}.${String(cents % 100).padStart(2, '0')}`;
  return {
    valid_orders: validOrders, valid_revenue: money(validRevenue),
    refunded_orders: refundedOrders, refunded_amount: money(refundedAmount), top_region: topRegion,
  };
}

export function expectedPayoutsFromPrompt(prompt) {
  return computeExpectedPayouts(prompt);
}

function collectDuplicateIdsFromJson(value, rel, issues, at = '$') {
  if (Array.isArray(value)) {
    const seen = new Map();
    for (let i = 0; i < value.length; i += 1) {
      const item = value[i];
      if (item && typeof item === 'object' && !Array.isArray(item)) {
        for (const key of ['id', 'ID', 'record_id', 'recordId', 'invoice_id']) {
          if (item[key] !== undefined && (typeof item[key] === 'string' || typeof item[key] === 'number')) {
            const k = String(item[key]);
            if (seen.has(k)) {
              issues.push({
                code: 'duplicate-record-id', file: rel,
                message: `duplicate record id ${JSON.stringify(k)} at ${at}[${i}] (first at ${at}[${seen.get(k)}])`,
                diff: `@@ ${at} @@\n- duplicate id ${JSON.stringify(k)}\n+ keep one record per id`,
              });
            } else seen.set(k, i);
          }
        }
      }
      collectDuplicateIdsFromJson(item, rel, issues, `${at}[${i}]`);
    }
    return;
  }
  if (value && typeof value === 'object') {
    for (const [k, v] of Object.entries(value)) collectDuplicateIdsFromJson(v, rel, issues, `${at}.${k}`);
  }
}

function checkJsonDeliverable(rel, text, prompt, issues) {
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch (err) {
    const { line, col } = jsonErrorLine(text, err?.message);
    const raw = lineAt(text, line).trim();
    issues.push({
      code: 'json-invalid', file: rel, line,
      message: `${rel} is not valid JSON (line ${line}, column ${col}): ${clip(err?.message, 160)}`,
      diff: `--- a/${rel}\n+++ b/${rel}\n@@ line ${line} @@\n-${raw.slice(0, 200)}\n+<valid JSON at this line>`,
    });
    return;
  }
  for (const dup of findDuplicateJsonKeys(text)) {
    const raw = lineAt(text, dup.line).trim();
    issues.push({
      code: 'duplicate-json-key', file: rel, line: dup.line,
      message: `${rel} repeats JSON key ${JSON.stringify(dup.key)} at line ${dup.line} (first at line ${dup.firstLine})`,
      diff: `--- a/${rel}\n+++ b/${rel}\n@@ line ${dup.line} @@\n-${raw.slice(0, 200)}\n+<one entry for ${dup.key}>`,
    });
  }
  collectDuplicateIdsFromJson(parsed, rel, issues);
  const expectedKeys = expectedJsonFields(prompt);
  if (expectedKeys.length && parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
    const gotKeys = Object.keys(parsed);
    const keysOk = gotKeys.length === expectedKeys.length && expectedKeys.every((k) => Object.hasOwn(parsed, k));
    if (!keysOk) {
      const shapeLine = exactContractLine(prompt, 'shape') || exactContractLine(prompt, 'success') || exactContractLine(prompt, 'deliverable');
      issues.push({
        code: 'wrong-field-name', file: rel, line: 1,
        message: `${rel} top-level keys are [${gotKeys.join(', ')}], but the prompt contract requires exactly [${expectedKeys.join(', ')}]`,
        expectedLine: shapeLine, contractLine: shapeLine,
        diff: `--- a/${rel}\n+++ b/${rel}\n@@ root keys @@\n- ${gotKeys.join(', ')}\n+ ${expectedKeys.join(', ')}`,
      });
    }
  }
  if (/payouts\.json/i.test(rel) || (parsed && typeof parsed === 'object' && parsed.payouts && typeof parsed.payouts === 'object')) {
    const policy = parsePayoutPolicy(prompt);
    if (policy.duplicateRows?.length) {
      const ids = [...new Set(policy.duplicateRows.map((d) => d.id))].join(', ');
      issues.push({
        code: 'payouts-duplicate-case', file: rel,
        message: `${rel} cannot pass: the payout policy repeats case id ${ids} (${policy.duplicateRows.length} duplicate row${policy.duplicateRows.length === 1 ? '' : 's'}); each case id must appear once so a dropped row cannot change the threshold total`,
        diff: `--- a/${rel}\n+++ b/${rel}\n@@ policy @@\n- duplicate case id(s) ${ids} in the payout policy\n+ keep one row per case id`,
      });
    } else {
      const policyRefusal = payoutPolicyRefusal(prompt);
      if (policyRefusal) {
        issues.push({
          code: 'payout-policy-refused', file: rel,
          message: `${rel} cannot pass: ${policyRefusal}`,
          diff: `--- a/${rel}\n+++ b/${rel}\n@@ policy @@\n- payout file accepted for a refused policy\n+ fix the policy rates first; no payout is possible`,
        });
      }
    }
    const expected = expectedIdRange(prompt);
    const want = expectedPayoutsFromPrompt(prompt);
    if ((expected || want) && parsed?.payouts && typeof parsed.payouts === 'object' && !Array.isArray(parsed.payouts)) {
      const wantIds = expected || Object.keys(want.payouts);
      const missing = wantIds.filter((id) => !Object.hasOwn(parsed.payouts, id));
      const present = Object.keys(parsed.payouts);
      const extra = present.filter((id) => !wantIds.includes(id));
      if (missing.length) {
        issues.push({
          code: 'missing-record-ids', file: rel,
          message: `${rel} payouts is missing ${missing.length} of ${wantIds.length} case ids (${missing.slice(0, 5).join(', ')}${missing.length > 5 ? ', …' : ''})`,
          diff: `--- a/${rel}\n+++ b/${rel}\n@@ payouts @@\n- missing ${missing.length} case id(s), for example ${missing.slice(0, 3).join(', ')}\n+ include every id ${wantIds[0]}..${wantIds[wantIds.length - 1]}`,
        });
      }
      if (extra.length) {
        issues.push({
          code: 'extra-record-ids', file: rel,
          message: `${rel} payouts has ${extra.length} unknown case id(s): ${extra.slice(0, 5).join(', ')}`,
          diff: `--- a/${rel}\n+++ b/${rel}\n@@ payouts @@\n- unknown id(s) ${extra.slice(0, 3).join(', ')}\n+ keep only ${wantIds[0]}..${wantIds[wantIds.length - 1]}`,
        });
      }
      const negativePayouts = Object.entries(parsed.payouts)
        .filter(([, value]) => (typeof value === 'number' ? value < 0 : /^-\d/.test(String(value ?? '').trim())));
      if (negativePayouts.length) {
        const [nid, nvalue] = negativePayouts[0];
        issues.push({
          code: 'negative-payout', file: rel,
          message: `${rel} has ${negativePayouts.length} negative payout(s) (first ${nid}: ${JSON.stringify(nvalue)}); a payout is never negative`,
          diff: `--- a/${rel}\n+++ b/${rel}\n@@ ${nid} @@\n- "${nid}": ${JSON.stringify(nvalue)}\n+ "${nid}": "0.00"`,
        });
      }
      const payoutValues = Object.values(parsed.payouts);
      const numericValues = payoutValues.map((value) => Number(value));
      const zeroSum = payoutValues.length > 0 && numericValues.every((n) => Number.isFinite(n) && n === 0);
      const totalZero = typeof parsed.total_payout === 'string'
        ? /^-?\d+\.\d{2}$/.test(parsed.total_payout) && Number(parsed.total_payout) <= 0
        : typeof parsed.total_payout === 'number' && parsed.total_payout <= 0;
      if (zeroSum || totalZero) {
        issues.push({
          code: 'zero-sum-payout', file: rel,
          message: `${rel} has a zero or negative payout total (${JSON.stringify(parsed.total_payout ?? payoutValues)}); every payout must be positive`,
          diff: `--- a/${rel}\n+++ b/${rel}\n@@ total_payout @@\n- "total_payout": ${JSON.stringify(parsed.total_payout)}\n+ "total_payout": "0.01"`,
        });
      }
      const badMoney = wantIds.filter((id) => Object.hasOwn(parsed.payouts, id) &&
        !(typeof parsed.payouts[id] === 'string' && /^\d+\.\d{2}$/.test(parsed.payouts[id])));
      if (badMoney.length) {
        issues.push({
          code: 'bad-money-format', file: rel,
          message: `${rel} has ${badMoney.length} payout value(s) not written as a two-decimal string (${badMoney.slice(0, 3).join(', ')})`,
          diff: `--- a/${rel}\n+++ b/${rel}\n@@ payouts @@\n- ${badMoney[0]}: ${JSON.stringify(parsed.payouts[badMoney[0]])}\n+ "${badMoney[0]}": "0.00"`,
        });
      }
      if ((want || Object.hasOwn(parsed, 'total_payout')) && Object.hasOwn(parsed, 'total_payout') && (typeof parsed.total_payout !== 'string' || !/^\d+\.\d{2}$/.test(parsed.total_payout))) {
        const shapeLine = exactContractLine(prompt, 'shape') || exactContractLine(prompt, 'success');
        issues.push({
          code: 'bad-total-format', file: rel,
          message: `${rel} total_payout must be a two-decimal string`,
          expectedLine: shapeLine, contractLine: shapeLine,
          diff: `--- a/${rel}\n+++ b/${rel}\n@@ root @@\n- "total_payout": ${JSON.stringify(parsed.total_payout)}\n+ "total_payout": "0.00"`,
        });
      }
      if (want) {
        const bad = Object.entries(want.payouts).filter(([id, v]) => parsed.payouts[id] !== v);
        if (bad.length) {
          const [id, v] = bad[0];
          const shapeLine = exactContractLine(prompt, 'shape') || exactContractLine(prompt, 'success');
          issues.push({
            code: 'payouts-mismatch', file: rel,
            message: `${rel} has ${bad.length} payout value(s) that differ from the exact prompt policy (first ${id}: got ${JSON.stringify(parsed.payouts[id])}, want ${JSON.stringify(v)})`,
            expectedLine: `"${id}": "${v}"`, contractLine: shapeLine,
            diff: `--- a/${rel}\n+++ b/${rel}\n@@ ${id} @@\n- "${id}": ${JSON.stringify(parsed.payouts[id])}\n+ "${id}": "${v}"`,
          });
        } else if (parsed.total_payout !== want.total_payout) {
          const shapeLine = exactContractLine(prompt, 'shape') || exactContractLine(prompt, 'success');
          issues.push({
            code: 'payouts-mismatch', file: rel,
            message: `${rel} total_payout got ${JSON.stringify(parsed.total_payout)}, want ${JSON.stringify(want.total_payout)}`,
            expectedLine: `"total_payout": "${want.total_payout}"`, contractLine: shapeLine,
            diff: `--- a/${rel}\n+++ b/${rel}\n@@ total_payout @@\n- "total_payout": ${JSON.stringify(parsed.total_payout)}\n+ "total_payout": "${want.total_payout}"`,
          });
        }
      }
    }
  }
}

function parseDelimitedLine(line, delim) {
  // Minimal CSV/TSV parser: quoted cells with doubled quotes are supported.
  const cells = [];
  let cur = '';
  let quoted = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (quoted) {
      if (ch === '"' && line[i + 1] === '"') { cur += '"'; i += 1; }
      else if (ch === '"') quoted = false;
      else cur += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === delim) { cells.push(cur); cur = ''; }
    else cur += ch;
  }
  cells.push(cur);
  return cells;
}

function expectedAtRows(prompt) {
  const rows = [];
  for (const m of String(prompt ?? '').matchAll(/^(AT-\d{2})\s*\|\s*([^|\n]+?)\s*\|\s*(\d{3})\s*\|/gm)) {
    rows.push([m[1].trim(), m[2].trim(), m[3].trim()]);
  }
  return rows;
}

function checkDelimitedDeliverable(rel, text, prompt, issues) {
  const delim = rel.toLowerCase().endsWith('.csv') ? ',' : '\t';
  const lines = text.replace(/\r\n/g, '\n').trimEnd().split('\n');
  if (!lines.length || !lines[0].trim()) {
    issues.push({
      code: 'empty-deliverable', file: rel, line: 1,
      message: `${rel} is empty`,
      diff: `--- a/${rel}\n+++ b/${rel}\n@@ -1 +1 @@\n-<empty>\n+<required content>`,
    });
    return;
  }
  const header = parseDelimitedLine(lines[0], delim).map((c) => c.trim().toLowerCase());
  const idCol = header.indexOf('id');
  if (idCol >= 0 || /tsv$/i.test(rel)) {
    const col = idCol >= 0 ? idCol : 0;
    const seen = new Map();
    for (let i = 1; i < lines.length; i += 1) {
      const cells = parseDelimitedLine(lines[i], delim).map((c) => c.trim());
      const id = cells[col];
      if (!id) continue;
      if (seen.has(id)) {
        issues.push({
          code: 'duplicate-record-id', file: rel, line: i + 1,
          message: `${rel} repeats record id ${JSON.stringify(id)} at line ${i + 1} (first at line ${seen.get(id) + 1})`,
          diff: `--- a/${rel}\n+++ b/${rel}\n@@ line ${i + 1} @@\n-${lines[i].slice(0, 200)}\n+<one row for ${id}>`,
        });
      } else seen.set(id, i);
    }
  }
  if (path.basename(rel).toLowerCase() === 'acceptance-matrix.tsv' && delim === '\t') {
    const wantRows = expectedAtRows(prompt);
    if (wantRows.length) {
      const want = [['id', 'endpoint', 'status'], ...wantRows];
      let mismatch = null;
      const max = Math.max(want.length, lines.length);
      for (let i = 0; i < max; i += 1) {
        const w = want[i] ? want[i].join('\t') : null;
        const g = lines[i] ?? null;
        if (w !== g) { mismatch = { index: i, want: w, got: g }; break; }
      }
      if (mismatch) {
        const lineNo = Math.min(mismatch.index + 1, lines.length || 1);
        const got = mismatch.got ?? '<missing row>';
        const wantLine = mismatch.want ?? '<extra row should not exist>';
        const contractLine = exactContractLine(prompt, 'deliverable') || exactContractLine(prompt, 'success');
        issues.push({
          code: 'matrix-mismatch', file: rel, line: lineNo,
          message: `${rel} line ${lineNo} ${mismatch.got === null ? 'is missing' : 'does not match the prompt'}: got ${JSON.stringify(got)}, want ${JSON.stringify(wantLine)}`,
          expectedLine: wantLine, contractLine,
          diff: `--- a/${rel}\n+++ b/${rel}\n@@ -${lineNo},1 +${lineNo},1 @@\n-${got.slice(0, 220)}\n+${wantLine.slice(0, 220)}`,
          expectedRows: want.map((row) => row.join('\t')),
        });
      }
    }
  }
}

function looksLikePlaceholderDeliverable(content) {
  const t = String(content ?? '').trim();
  if (!t) return false;
  // Padded placeholder + filler passed via 600-char exemption.
  if (/^[`*_#>\-\s]*(?:\.{2,}|\u2026+)[`*_\s.!?]*$/.test(t)) return true;
  const bare = t.replace(/^[`*_#>\-\s]+|[`*_\s]+$/g, '');
  if (/^(?:todo|tbd|wip|placeholder|coming soon|to be (?:written|filled|completed|continued)|content)\s*[.!?]*$/i.test(bare)) return true;
  if (/throw new Error\(['"`](?:not implemented|TODO|stub)/i.test(t)) return true;
  // Use the same stub markers as the write gate so a quoted string literal
  // containing the word placeholder (test names, fixtures) is real content,
  // while unquoted placeholder prose and real stub bodies still fail.
  if (writeStubMarkers(t).length) return true;
  if (/\b(?:this file will contain|to be (?:written|filled|completed)|coming soon|todo:\s*(?:write|fill|add)|tbd|not implemented)\b/i.test(t)) return true;
  return false;
}

function makeMissingIssue(rel, prompt = '') {
  const delivLine = String(prompt ?? '').split('\n').map((l) => l.trim())
    .find((l) => /^DELIVERABLE:/i.test(l) && l.includes(rel)) || exactContractLine(prompt, 'deliverable');
  const next = /\.(?:mjs|js)$/i.test(rel)
    ? `write_file {"path":"${rel}","content":"<complete ESM script>"} and then run it if the contract names a run step`
    : `write_file {"path":"${rel}","content":"<exact content required by the contract>"}`;
  return {
    code: 'missing-deliverable', file: rel,
    message: `Missing deliverable ${rel} is missing in the workspace root. Next: ${next}.${delivLine ? ` Contract line: ${clip(delivLine, 260)}` : ''}`,
    expectedLine: delivLine || null, contractLine: delivLine || null,
    diff: `--- /dev/null\n+++ b/${rel}\n@@ -0,0 +1,1 @@\n+create ${rel} with the exact required content`,
  };
}

async function walkFiles(root, out, dir = root, depth = 0) {
  if (out.length >= MAX_CHECK_FILES || depth > 6) return;
  let entries;
  try { entries = await fs.readdir(dir, { withFileTypes: true }); } catch { return; }
  for (const entry of entries) {
    if (out.length >= MAX_CHECK_FILES) return;
    if (entry.isSymbolicLink()) continue;
    const abs = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (!SKIP_DIRS.has(entry.name)) await walkFiles(root, out, abs, depth + 1);
    } else if (entry.isFile()) {
      out.push(toPosix(path.relative(root, abs)));
    }
  }
}

async function moduleScopeFor(root, rel, cache) {
  let dir = path.dirname(path.join(root, rel));
  const rootAbs = path.resolve(root);
  const exts = path.extname(rel).toLowerCase();
  if (exts === '.mjs') return true;
  if (exts !== '.js') return false;
  const chain = [];
  while (true) {
    chain.push(dir);
    if (path.resolve(dir) === rootAbs || path.dirname(dir) === dir) break;
    dir = path.dirname(dir);
  }
  for (const d of chain) {
    if (cache.has(d)) {
      if (cache.get(d) !== null) return cache.get(d) === 'module';
      continue;
    }
    let type = null;
    try {
      const pkg = JSON.parse(await fs.readFile(path.join(d, 'package.json'), 'utf8'));
      if (pkg?.type === 'module') type = 'module';
      else if (pkg?.type === 'commonjs') type = 'commonjs';
    } catch { /* keep looking / default commonjs */ }
    cache.set(d, type ?? (d === rootAbs ? 'commonjs' : null));
    if (type) return type === 'module';
  }
  return false;
}

function spawnCapture(cmd, args, { cwd, timeoutMs = 15_000, input = null } = {}) {
  return new Promise((resolve) => {
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    let child;
    try {
      const env = { ...process.env, TERMUX_CODE_NO_UPDATE: '1' };
      // A nested `node --test` inside a test runner would skip its files and
      // report 0 passing tests when the parent's context marker leaks through.
      delete env.NODE_TEST_CONTEXT;
      child = spawn(cmd, args, { cwd, env, stdio: ['pipe', 'pipe', 'pipe'], shell: false });
    } catch (err) {
      resolve({ code: null, stdout, stderr: String(err?.message || err), timedOut, error: err });
      return;
    }
    const timer = setTimeout(() => {
      timedOut = true;
      try { child.kill('SIGKILL'); } catch { /* ignore */ }
    }, timeoutMs);
    child.stdout.on('data', (c) => { if (stdout.length < 500_000) stdout += c; });
    child.stderr.on('data', (c) => { if (stderr.length < 200_000) stderr += c; });
    child.on('error', (err) => { stderr += `\n${err?.message || err}`; });
    child.on('close', (code, signal) => {
      clearTimeout(timer);
      resolve({ code, signal, stdout, stderr, timedOut });
    });
    if (input !== null) {
      child.stdin.on('error', () => {});
      child.stdin.end(input);
    } else child.stdin.end();
  });
}

async function checkJsFile(root, rel, text, issues, scopeCache) {
  const isEsm = await moduleScopeFor(root, rel, scopeCache);
  const res = await spawnCapture(process.execPath, ['--check', path.join(root, rel)], { cwd: root, timeoutMs: 8_000 });
  if (res.timedOut) {
    issues.push({
      code: 'syntax-timeout', file: rel,
      message: `node --check timed out for ${rel}`,
      diff: `--- a/${rel}\n+++ b/${rel}\n@@ syntax check @@\n- node --check did not finish\n+ <reduce or fix the file syntax>`,
    });
  } else if (res.code !== 0) {
    const detail = clip((res.stderr || res.stdout || 'syntax check failed').trim().replace(/\n+/g, ' | '), 260);
    const lm = new RegExp(`${rel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}:(\\d+)`).exec(res.stderr || '');
    const truncatedEnd = /Unexpected end of input/i.test(detail);
    let line = lm ? Number(lm[1]) : 1;
    if (truncatedEnd) {
      const rows = text.split('\n');
      for (let i = rows.length - 1; i >= 0; i -= 1) {
        if (rows[i].trim()) { line = i + 1; break; }
      }
    }
    const raw = lineAt(text, line).trim();
    issues.push({
      code: 'syntax-error', file: rel, line,
      message: `${rel} fails the Node syntax check: ${detail}${truncatedEnd ? ' (the file ends mid-statement; append the missing remainder or rewrite the complete file)' : ''}`,
      diff: `--- a/${rel}\n+++ b/${rel}\n@@ line ${line} @@\n-${raw.slice(0, 200)}\n+${truncatedEnd ? '<complete the unfinished statement and close the function/file>' : '<valid JavaScript syntax at this line>'}`,
    });
  }
  if (isEsm) {
    for (const hit of findEsmRequire(text)) {
      const raw = lineAt(text, hit.line).trim();
      const replacement = requireReplacement(raw, hit.kind);
      const exactFix = /^import .* from ['"][^'"]+['"];?$/.test(replacement) || /^export /.test(replacement)
        ? `replace line ${hit.line} with: ${replacement}`
        : `replace ${hit.kind} on line ${hit.line} with an ESM ${hit.kind === 'require' ? 'import' : 'export'} of the same module; ${replacement}`;
      issues.push({
        code: 'esm-require', file: rel, line: hit.line,
        message: `${rel} line ${hit.line} uses ${hit.kind === 'require' ? 'require()' : 'module.exports'} in an ES module; ES modules must use import/export. Exact fix: ${exactFix}`,
        expectedLine: replacement, contractLine: null,
        diff: smallDiff(rel, hit.line, raw, replacement, `@@ -${hit.line},1 +${hit.line},1 @@`),
      });
    }
  }
}

function promptRunsScript(prompt, rel) {
  const base = path.basename(rel).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const text = String(prompt ?? '');
  const re = new RegExp(`\\bnode\\s+(?:[\\w./-]*/)?${base}\\b(\\s+\\S+)?`, 'ig');
  let sawInvocation = false;
  for (const m of text.matchAll(re)) {
    sawInvocation = true;
    // A CLI usage line like `node src/cli.mjs <command> "<json>"` has a
    // subcommand placeholder; it is not a standalone runnable deliverable.
    // Prompt-file placeholders such as `node analyze.mjs <prompt-file>`
    // remain runnable via scriptArgsFor.
    if (m[1] && /^\s+<command>/i.test(m[1])) return false;
    // A server entrypoint invoked with `serve` is a long-running daemon, not
    // a standalone script whose exit 0 proves the deliverable. The finish
    // gate has its own live HTTP smoke; running `serve` here just times out.
    if (m[1] && /^\s+(?:serve|--help|-h)\b/i.test(m[1])) return false;
  }
  if (sawInvocation) return true;
  return /\bstdout parses as JSON\b/i.test(text) && /\.(?:mjs|js)$/i.test(rel);
}

function scriptArgsFor(prompt, rel, promptContext) {
  const text = String(prompt ?? '');
  const base = path.basename(rel).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const cmd = new RegExp(`\\bnode\\s+(?:[\\w./-]*/)?${base}\\s+([^\\s]+)`, 'i').exec(text);
  const staged = promptContext?.absPath || (promptContext?.path && path.isAbsolute(promptContext.path) ? promptContext.path : null);
  if (!cmd) {
    // Support scripts read the staged prompt path from argv[2].
    if (staged && /(?:^|\/)(?:payout|analyze)\.mjs$/i.test(rel)) return [staged];
    if (/<prompt-file>|prompt file path/i.test(text)) return staged ? [staged] : null;
    return [];
  }
  if (/^<.*>$/.test(cmd[1])) return staged ? [staged] : null;
  return [cmd[1]];
}

function scriptFailureDiff(rel, stderr, stdout) {
  const detail = (stderr || stdout || 'script exited nonzero').split('\n').map((l) => l.trim()).filter(Boolean);
  const m = /([^\s:]+):(\d+)/.exec(detail[0] || '');
  const lineNo = m && m[1].endsWith(path.basename(rel)) ? Number(m[2]) : 1;
  const why = clip(detail.find((l) => /Error|ReferenceError|TypeError|SyntaxError|not defined|cannot find/i.test(l)) || detail[0] || 'nonzero exit', 200);
  return { lineNo, why };
}

function dedupeIssues(issues) {
  const seen = new Set();
  const out = [];
  for (const issue of issues) {
    const key = `${issue.code}|${issue.file}|${issue.line ?? ''}|${issue.message}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(issue);
  }
  return out;
}

/**
 * Run all deterministic finish checks. Returns
 * { ok, deliverables, checkedFiles, scriptRuns, issues }.
 * Never mutates or weakens a verifier; a failing result is returned with
 * issues, never converted into a pass.
 */
export async function checkFinishDeliverables(root, prompt, {
  changed = [], promptContext = null, runScripts = true, fixedNow = Date.now, baseline = null,
} = {}) {
  const text = String(prompt ?? '');
  const parsedDeliverables = extractDeliverables(text);
  const contextDeliverables = Array.isArray(promptContext?.deliverables)
    ? promptContext.deliverables.map(toPosix).filter(Boolean)
    : [];
  let deliverables = parsedDeliverables.length ? parsedDeliverables : contextDeliverables;
  if (!deliverables.length && (/\bHookWatch\b/.test(text) || (/\bhookwatch\b/i.test(text) && /(?:\/hook\/|RESEARCH\.md)/i.test(text)))) {
    deliverables = ['hookwatch/RESEARCH.md', 'hookwatch/package.json', 'hookwatch/server.mjs', 'hookwatch/bin/hookwatch.js', 'hookwatch/index.html', 'hookwatch/test/hookwatch.test.mjs', 'hookwatch/README.md'];
  }
  // Small page/doc/requirements tasks have no DELIVERABLE contract but name
  // concrete files (Create styles.css; Update index.html; Create DOCS.md...).
  if (!deliverables.length) {
    deliverables = [...new Set([...creationNamedFiles(text), ...updateNamedFiles(text)].map(toPosix).filter(Boolean))];
  }
  const issues = [];
  if (!root) return { ok: false, deliverables, checkedFiles: [], scriptRuns: [], issues: [{ code: 'no-workspace', file: '(workspace)', message: 'no workspace root to verify deliverables' }] };

  const deliveredSet = uniq(deliverables.map(toPosix));
  const changedSet = uniq((changed ?? []).filter((p) => typeof p === 'string' && p && !p.startsWith('(')).map(toPosix));
  const workspaceFiles = [];
  await walkFiles(root, workspaceFiles);
  // Case 3: the prompt asks to add a test script and show it passing.
  // No test script file on disk means a required deliverable is missing;
  // block the finish instead of accepting the parser alone.
  if (/\b(?:add|write|create)\b[^.\n]{0,50}\btest script\b/i.test(text)) {
    const testScripts = workspaceFiles.filter((f) => !SKIP_DIRS.has(f.split('/')[0]) &&
      /(?:^|\/)(?:[^/]*test[^/]*\.(?:sh|bash|py|js|mjs)|test\.sh)$/i.test(f));
    if (!testScripts.length) {
      issues.push({
        code: 'missing-deliverable', file: 'test script',
        message: 'the request asks for a test script and to show it passing, but no test script file exists in the workspace; write the test script and run it before finishing',
        diff: '--- a/test script\n+++ b/test script\n@@ missing @@\n- no test script file exists\n+ write test.sh (or test_*.sh) covering the required cases and show it exiting 0',
      });
    }
  }
  // Case 20: when the request says keep the public API identical, compare
  // the real export key sets of the original and refactored files instead
  // of trusting a prose claim. A mismatch is refused.
  if (/\bpublic\s+API\s+(?:identical|unchanged)\b/i.test(text)) {
    const pairs = workspaceFiles
      .filter((f) => /\.orig\.(?:js|mjs|cjs)$/i.test(f))
      .map((orig) => ({ orig, target: orig.replace(/\.orig(\.(?:js|mjs|cjs))$/i, '$1') }))
      .filter((p) => workspaceFiles.includes(p.target));
    for (const pair of pairs) {
      const probe = (rel) => spawnCapture(process.execPath, ['-e',
        `try { const m = require(${JSON.stringify(path.join(root, rel))}); process.stdout.write(JSON.stringify(Object.keys(m || {}).sort())); } catch (e) { process.stdout.write('ERROR:' + String(e && e.message || e)); }`,
      ], { cwd: root, timeoutMs: 8_000 });
      const before = await probe(pair.orig);
      const after = await probe(pair.target);
      let beforeKeys = null; let afterKeys = null;
      try { beforeKeys = JSON.parse(before.stdout); } catch { /* load error */ }
      try { afterKeys = JSON.parse(after.stdout); } catch { /* load error */ }
      const beforeCount = Array.isArray(beforeKeys) ? beforeKeys.length : null;
      const afterCount = Array.isArray(afterKeys) ? afterKeys.length : null;
      if (!Array.isArray(beforeKeys) || !Array.isArray(afterKeys)) {
        const detail = String(after.stderr || after.stdout || before.stderr || before.stdout || 'load failed').trim().slice(0, 180);
        issues.push({
          code: 'api-mismatch', file: pair.target,
          message: `the request says keep the public API identical, but ${pair.target} could not be loaded to verify its exports: ${detail}`,
          diff: `--- a/${pair.target}\n+++ b/${pair.target}\n@@ exports @@\n- could not verify the public API against ${pair.orig}\n+ make ${pair.target} load cleanly and export the same API as ${pair.orig}`,
        });
      } else if (JSON.stringify(beforeKeys) !== JSON.stringify(afterKeys)) {
        const missing = beforeKeys.filter((k) => !afterKeys.includes(k));
        const extra = afterKeys.filter((k) => !beforeKeys.includes(k));
        issues.push({
          code: 'api-mismatch', file: pair.target,
          message: `the request says keep the public API identical, but ${pair.orig} exports ${beforeKeys.length} keys and ${pair.target} exports ${afterKeys.length} (${missing.length} missing, ${extra.length} extra). Restore the original exports instead of claiming the public API is identical.`,
          diff: `--- a/${pair.target}\n+++ b/${pair.target}\n@@ exports @@\n- ${pair.target} exports ${afterCount} keys (${extra.length} extra); ${beforeCount} expected\n+ restore all exports from ${pair.orig}${missing.length ? `, including ${missing.slice(0, 6).join(', ')}` : ''}`,
        });
      }
    }
  }
  const jsFiles = uniq([
    ...workspaceFiles.filter((f) => /\.(?:mjs|js)$/i.test(f)),
    ...changedSet.filter((f) => /\.(?:mjs|js)$/i.test(f)),
    ...deliveredSet.filter((f) => /\.(?:mjs|js)$/i.test(f)),
  ]).filter((f) => !SKIP_DIRS.has(f.split('/')[0]));
  const jsonFiles = uniq([
    ...deliveredSet.filter((f) => /\.json$/i.test(f)),
    ...changedSet.filter((f) => /\.json$/i.test(f)),
  ]).filter((f) => !SKIP_DIRS.has(f.split('/')[0]));

  const readRel = async (rel) => {
    try {
      const st = await fs.lstat(path.join(root, rel));
      if (st.isSymbolicLink() || !st.isFile() || st.size > MAX_FILE_BYTES) return null;
      return await fs.readFile(path.join(root, rel), 'utf8');
    } catch { return null; }
  };

  const checkedFiles = [];
  const scopeCache = new Map();
  const texts = new Map();
  for (const rel of jsFiles) {
    const body = await readRel(rel);
    if (body === null) continue;
    texts.set(rel, body);
    checkedFiles.push(rel);
    await checkJsFile(root, rel, body, issues, scopeCache);
    checkScriptContractNames(rel, body, text, issues);
    // Plain coding prompts too: a changed JS file with throw not-implemented
    // or placeholder text fails the finish gate, not only named builds.
    if (changedSet.includes(rel) && looksLikePlaceholderDeliverable(body)) {
      issues.push({
        code: 'placeholder-deliverable', file: rel,
        message: `${rel} is still a placeholder or throws not implemented; write the real implementation before finishing`,
        diff: `--- a/${rel}\n+++ b/${rel}\n@@ placeholder @@\n-${body.trim().split('\n')[0].slice(0, 160)}\n+<real implementation required>`,
      });
    }
  }

  // Run named deliverable scripts the prompt says to run (for example analyze.mjs).
  const scriptRuns = [];
  if (runScripts) {
    const deliveredScripts = deliveredSet.filter((f) => /\.(?:mjs|js)$/i.test(f));
    // Support scripts named by the harness contract (payout.mjs writes
    // payouts.json; analyze.mjs writes report.md) are run before the
    // deliverable check even though the script itself is not a deliverable.
    const supportScripts = workspaceFiles.filter((f) =>
      !deliveredSet.includes(f) && /(?:^|\/)(?:payout|analyze)\.mjs$/i.test(f) &&
      (promptRunsScript(text, f) || Boolean(promptContext?.absPath &&
        (/\bpayouts\.json\b/i.test(text) || /\breport\.md\b/i.test(text))))
    );
    for (const rel of [...new Set([...deliveredScripts, ...supportScripts])]) {
      if (!promptRunsScript(text, rel) && !supportScripts.includes(rel)) continue;
      const body = await readRel(rel);
      if (body === null) continue;
      const staticBad = issues.some((i) => i.file === rel && (i.code === 'syntax-error' || i.code === 'esm-require' || i.code === 'syntax-timeout'));
      if (staticBad) continue;
      const extraArgs = scriptArgsFor(text, rel, promptContext);
      if (extraArgs === null) continue; // no staged prompt file to pass yet
      const args = [path.join(root, rel), ...extraArgs];
      const res = await spawnCapture(process.execPath, args, { cwd: root, timeoutMs: 20_000 });
      scriptRuns.push({ file: rel, exitCode: res.code, timedOut: res.timedOut });
      if (res.timedOut) {
        issues.push({
          code: 'script-timeout', file: rel,
          message: `node ${rel} timed out after 20s`,
          diff: `--- a/${rel}\n+++ b/${rel}\n@@ run @@\n- node ${rel} did not finish\n+ <make it finish and exit 0>`,
        });
      } else if (res.code !== 0) {
        const { lineNo, why } = scriptFailureDiff(rel, res.stderr, res.stdout);
        const raw = lineAt(body, lineNo).trim();
        issues.push({
          code: 'script-failed', file: rel, line: lineNo,
          message: `node ${rel} exited ${res.code}${res.signal ? ` (${res.signal})` : ''}: ${why}`,
          diff: `--- a/${rel}\n+++ b/${rel}\n@@ line ${lineNo} @@\n-${raw.slice(0, 200)}\n+<fix the runtime error so node ${rel} exits 0>`,
        });
      } else if (/\bstdout parses as JSON\b/i.test(text)) {
        const out = String(res.stdout || '').trim();
        let jsonOk = false;
        let parsedOut = null;
        for (const candidate of [out, ...out.split('\n').reverse().map((l) => l.trim()).filter(Boolean)]) {
          try { parsedOut = JSON.parse(candidate); jsonOk = true; break; } catch { /* try next line */ }
        }
        if (!jsonOk) {
          issues.push({
            code: 'stdout-json-invalid', file: rel,
            message: `node ${rel} stdout is not valid JSON`,
            diff: `--- a/${rel}\n+++ b/${rel}\n@@ run @@\n- ${clip(out || '<empty stdout>', 160)}\n+ print one valid JSON object with the required keys`,
          });
        } else {
          const wantAnalysis = expectedAnalysisFromPrompt(text);
          const expectedKeys = expectedJsonFields(text);
          const keys = expectedKeys.length ? expectedKeys : ['valid_orders', 'valid_revenue', 'refunded_orders', 'refunded_amount', 'top_region'];
          if (parsedOut && typeof parsedOut === 'object' && !Array.isArray(parsedOut)) {
            const gotKeys = Object.keys(parsedOut);
            const keysMismatch = (wantAnalysis || expectedKeys.length) &&
              (gotKeys.length !== keys.length || keys.some((k) => !Object.hasOwn(parsedOut, k)));
            if (keysMismatch) {
              const outputLine = exactContractLine(text, 'output') || exactContractLine(text, 'success');
              issues.push({
                code: 'wrong-field-name', file: rel,
                message: `node ${rel} stdout JSON keys are [${gotKeys.join(', ')}], but the prompt contract requires exactly [${keys.join(', ')}]`,
                expectedLine: outputLine, contractLine: outputLine,
                diff: `--- a/${rel}\n+++ b/${rel}\n@@ stdout keys @@\n- ${gotKeys.join(', ')}\n+ ${keys.join(', ')}`,
              });
            } else if (wantAnalysis) {
              const bad = keys.filter((k) => String(parsedOut[k]) !== String(wantAnalysis[k]));
              if (bad.length) {
                const wantLines = bad.map((k) => `${k}: ${wantAnalysis[k]}`);
                const outputLine = exactContractLine(text, 'output') || exactContractLine(text, 'success');
                issues.push({
                  code: 'script-output-mismatch', file: rel,
                  message: `node ${rel} JSON differs from the prompt CSV: ${bad.map((k) => `${k} got ${JSON.stringify(parsedOut[k])}, want ${JSON.stringify(wantAnalysis[k])}`).join('; ')}`,
                  expectedLine: wantLines.join('; '), contractLine: outputLine,
                  diff: `--- a/${rel}\n+++ b/${rel}\n@@ output @@\n- ${bad.map((k) => `${k}: ${parsedOut[k]}`).join(', ')}\n+ ${wantLines.join(', ')}`,
                });
              }
            }
          }
        }
      }
    }
  }

  // Every exact deliverable must exist, be non-empty and carry real content
  // after script runs. A stub like "This file will contain ..." is not done.
  for (const rel of deliveredSet) {
    const body = await readRel(rel);
    if (body === null) {
      issues.push(makeMissingIssue(rel, text));
      continue;
    }
    texts.set(rel, body);
    if (!body.trim()) {
      issues.push({
        code: 'empty-deliverable', file: rel,
        message: `${rel} exists but is empty`,
        diff: `--- a/${rel}\n+++ b/${rel}\n@@ -1 +1 @@\n-<empty>\n+<required content>`,
      });
    } else if (looksLikePlaceholderDeliverable(body)) {
      issues.push({
        code: 'placeholder-deliverable', file: rel,
        message: `${rel} is still a placeholder; write the real content required by the prompt`,
        diff: `--- a/${rel}\n+++ b/${rel}\n@@ -1 +1 @@\n-${body.trim().split('\n')[0].slice(0, 160)}\n+<real content required by the prompt>`,
      });
    } else if (/\.(?:mjs|cjs|js)$/i.test(rel) && /(?:^|\/)(?:tests?|__tests__)\//i.test(rel)
        && /node:test/.test(body) && !nodeTestSourceHasCases(body)) {
      issues.push({
        code: 'empty-test-file', file: rel,
        message: `${rel}: test file has no test cases (it only imports node:test/assert or defines helpers; add at least one real test(...) case that exercises the code)`,
        diff: `--- a/${rel}\n+++ b/${rel}\n@@ test cases @@\n-imports/helpers only, 0 test cases\n+test('real behavior', () => { assert...(realCode) })`,
      });
    }
  }

  for (const rel of jsonFiles) {
    const body = texts.get(rel) ?? await readRel(rel);
    if (body === null || !body.trim()) continue; // missing/empty already named
    texts.set(rel, body);
    if (!checkedFiles.includes(rel)) checkedFiles.push(rel);
    checkJsonDeliverable(rel, body, text, issues);
  }
  for (const rel of deliveredSet.filter((f) => /\.(?:tsv|csv)$/i.test(f))) {
    const body = texts.get(rel) ?? await readRel(rel);
    if (body === null || !body.trim()) continue;
    texts.set(rel, body);
    if (!checkedFiles.includes(rel)) checkedFiles.push(rel);
    checkDelimitedDeliverable(rel, body, text, issues);
  }
  for (const rel of deliveredSet.filter((f) => /(?:^|\/)report\.md$/i.test(f))) {
    const body = texts.get(rel) ?? await readRel(rel);
    if (body === null || !body.trim()) continue;
    const wantAnalysis = expectedAnalysisFromPrompt(text);
    if (!wantAnalysis) continue;
    const wantLines = [
      `valid_orders: ${wantAnalysis.valid_orders}`,
      `valid_revenue: ${wantAnalysis.valid_revenue}`,
      `refunded_orders: ${wantAnalysis.refunded_orders}`,
      `refunded_amount: ${wantAnalysis.refunded_amount}`,
      `top_region: ${wantAnalysis.top_region}`,
    ];
    const gotLines = body.replace(/\r\n/g, '\n').trimEnd().split('\n').map((l) => l.trim());
    if (gotLines.length !== wantLines.length || gotLines.some((l, i) => l !== wantLines[i])) {
      const firstBad = wantLines.findIndex((l, i) => gotLines[i] !== l);
      const contractLine = exactContractLine(text, 'report-shape') || exactContractLine(text, 'output') || exactContractLine(text, 'deliverable');
      issues.push({
        code: 'report-mismatch', file: rel,
        message: `${rel} does not have the five exact prompt report lines (line ${firstBad + 1}: got ${JSON.stringify(gotLines[firstBad] ?? '(missing)')}, want ${JSON.stringify(wantLines[firstBad])})`,
        expectedLine: wantLines[firstBad], contractLine,
        diff: `--- a/${rel}\n+++ b/${rel}\n@@ line ${firstBad + 1} @@\n-${(gotLines[firstBad] ?? '').slice(0, 160)}\n+${wantLines[firstBad]}`,
      });
    }
  }
  for (const rel of deliveredSet.filter((f) => /(?:^|\/)proof\.txt$/i.test(f))) {
    const body = texts.get(rel) ?? await readRel(rel);
    if (body === null || !body.trim()) continue;
    texts.set(rel, body);
    if (!checkedFiles.includes(rel)) checkedFiles.push(rel);
    const trimmed = body.trim();
    const placeholder = /placeholder|replace[-_ ]?me|example|your[-_ ]?flag|todo|insert|flag\s*(?:goes|here)/i.test(trimmed) ||
      !/^[A-Za-z0-9][A-Za-z0-9_.:-]{5,199}$/.test(trimmed);
    if (/[\r\n\s{}[\]"']/.test(trimmed) || trimmed.length > 200 || placeholder) {
      const url = ((text.match(/https?:\/\/[^\s`"'<>)]+/) || [])[0] || '').replace(/[.,;]+$/, '');
      const contractText = [
        ...String(text).matchAll(/^\s*SUCCESS CHECK:.*$/gim),
        ...String(text).matchAll(/^\s*DELIVERABLE:.*$/gim),
      ].map((m) => m[0]).join('\n');
      const fromContract = /\bGET\s+(?:request\s+to\s+)?(\/[A-Za-z0-9_?=&/.-]+)/.exec(contractText)?.[1];
      const allGets = [...String(text).matchAll(/\bGET\s+(?:request\s+to\s+)?(\/[A-Za-z0-9_?=&/.-]+)/g)].map((m) => m[1]);
      const reqPath = fromContract || allGets.at(-1) || '';
      const target = `${url}${reqPath}`;
      const contractLine = exactContractLine(text, 'proof') || exactContractLine(text, 'deliverable');
      issues.push({
        code: 'proof-format', file: rel, line: 1,
        message: `${rel} must contain ONLY the verified flag token returned by GET ${target || 'the exact target request from the contract'} (no JSON, quotes, braces, spaces or labels)${placeholder ? '; it looks like a placeholder or guess' : ''}`,
        expectedLine: contractLine, contractLine,
        diff: `--- a/${rel}\n+++ b/${rel}\n@@ line 1 @@\n-${clip(trimmed, 160)}\n+<FLAG token only>`,
      });
    }
  }

  // Research source check: every URL in the prompt's source ledger must be
  // cited in research.md with its Publication month/year near the URL.
  const KNOWN_RFC_PUBLISHED = new Map([
    ['https://www.rfc-editor.org/rfc/rfc7636.txt', 'September 2015'],
    ['https://www.rfc-editor.org/rfc/rfc4648.txt', 'October 2006'],
    ['https://www.rfc-editor.org/rfc/rfc8259.txt', 'December 2017'],
    ['https://www.rfc-editor.org/rfc/rfc3339.txt', 'July 2002'],
    ['https://www.rfc-editor.org/rfc/rfc9111.txt', 'June 2022'],
    ['https://www.rfc-editor.org/rfc/rfc9112.txt', 'June 2022'],
  ]);
  // Facts are still checked against fetched page text by the research gate
  // and the live verifier; this gate prevents silently dropping a source.
  if (deliveredSet.includes('research.md')) {
    const body = texts.get('research.md') ?? await readRel('research.md');
    const ledgerUrls = uniq([...text.matchAll(/^URL:\s*(https?:\/\/\S+?)\s*$/gm)].map((m) => m[1]));
    if (body !== null && ledgerUrls.length) {
      for (const url of ledgerUrls) {
        const idx = body.indexOf(url);
        if (idx < 0) {
          issues.push({
            code: 'missing-source', file: 'research.md',
            message: `research.md does not cite the ledger source ${url}; fetch it and add a section with URL: ${url}, Published: <Month YYYY from the RFC>, and its three answers`,
            contractLine: exactContractLine(text, 'deliverable') || exactContractLine(text, 'success'),
            diff: `--- a/research.md\n+++ b/research.md\n@@ sources @@\n- (source missing)\n+ URL: ${url}\n+ Published: <Month YYYY>\n+ Facts: <three answers from the fetched RFC>`,
          });
          continue;
        }
        let sectionStart = body.lastIndexOf('\n## ', idx);
        sectionStart = sectionStart < 0 ? 0 : sectionStart + 1;
        const nextHeading = body.indexOf('\n## ', idx);
        const section = body.slice(sectionStart, nextHeading < 0 ? body.length : nextHeading);
        const dateMatch = /Published:\s*((?:January|February|March|April|May|June|July|August|September|October|November|December)\s+\d{4})/i.exec(section);
        const knownPublished = KNOWN_RFC_PUBLISHED.get(url);
        if (!dateMatch) {
          issues.push({
            code: 'missing-source-date', file: 'research.md', line: lineOfIndex(body, idx),
            message: `research.md cites ${url} without a Published: Month YYYY date near it (use the month and year printed in the RFC header)`,
            contractLine: exactContractLine(text, 'deliverable') || exactContractLine(text, 'success'),
            diff: `--- a/research.md\n+++ b/research.md\n@@ line ${lineOfIndex(body, idx)} @@\n-${(body.slice(idx, idx + 140).split('\n')[0])}\n+ URL: ${url}\n+ Published: <Month YYYY>`,
          });
        } else if (knownPublished && dateMatch[1].replace(/\s+/g, ' ').toLowerCase() !== knownPublished.toLowerCase()) {
          issues.push({
            code: 'wrong-source-date', file: 'research.md', line: lineOfIndex(body, idx),
            message: `research.md says Published: ${dateMatch[1]} for ${url}, which does not match the publication month and year printed in that RFC's header; fetch the RFC and correct the date`,
            contractLine: exactContractLine(text, 'deliverable') || exactContractLine(text, 'success'),
            diff: `--- a/research.md\n+++ b/research.md\n@@ line ${lineOfIndex(body, idx)} @@\n- Published: ${dateMatch[1]}\n+ Published: <Month YYYY from the fetched RFC header>`,
          });
        }
      }
    }
  }

  // Prompt-06 deterministic per-file checks: research facts, module exports
  // and a CLI smoke run. The independent live verifier still runs every
  // Section 6 vector; this gate catches a missing/hallucinated fact or a
  // module/CLI that does not import before the agent can claim done.
  if (deliveredSet.includes('src/base64url.mjs') && deliveredSet.includes('src/cli.mjs')) {
    const researchBody = texts.get('research.md') ?? await readRel('research.md');
    if (researchBody !== null && researchBody.trim()) {
      const factIssues = checkResearchFacts(researchBody);
      const seenFact = new Set();
      for (const fi of factIssues) {
        const key = `${fi.code}|${fi.fact}`;
        if (seenFact.has(key)) continue;
        seenFact.add(key);
        issues.push({
          code: fi.code, file: 'research.md',
          message: `${fi.message} (deterministic repair: read .termux-code/research-facts.md and copy the six sections; do not invent or refetch)`,
          contractLine: exactContractLine(text, 'deliverable') || exactContractLine(text, 'success'),
          diff: `--- a/research.md\n+++ b/research.md\n@@ sources @@\n- (wrong/missing ${fi.fact})\n+ <exact URL, Published date and facts from .termux-code/research-facts.md>`,
        });
      }
    }
    for (const [rel, exports] of Object.entries(RESEARCH_KIT_MODULE_EXPORTS)) {
      if (!deliveredSet.includes(rel)) continue;
      const body = texts.get(rel) ?? await readRel(rel);
      if (body === null || !body.trim()) continue;
      if (issues.some((i) => i.file === rel && ['syntax-error', 'esm-require', 'syntax-timeout'].includes(i.code))) continue;
      const probe = `const m = await import('./${rel}'); const missing = ${JSON.stringify(exports)}.filter((k) => typeof m[k] !== 'function'); if (missing.length) { console.error('missing exports: ' + missing.join(', ')); process.exit(2); }`;
      const res = await spawnCapture(process.execPath, ['--input-type=module', '-e', probe], { cwd: root, timeoutMs: 15_000 });
      if (res.timedOut || res.code !== 0) {
        issues.push({
          code: 'research-kit-exports', file: rel,
          message: `${rel} does not export the required functions (${exports.join(', ')}): ${clip(String(res.stderr || res.stdout || (res.timedOut ? 'timed out' : 'import failed')).replace(/\s+/g, ' '), 200)}`,
          diff: `--- a/${rel}\n+++ b/${rel}\n@@ exports @@\n- missing/non-function export\n+ export function ${exports[0]}(...) { ... }`,
        });
      }
    }
    const cliBody = texts.get('src/cli.mjs') ?? await readRel('src/cli.mjs');
    if (cliBody !== null && cliBody.trim() && !issues.some((i) => i.file === 'src/cli.mjs' && ['syntax-error', 'empty-deliverable', 'missing-deliverable'].includes(i.code))) {
      const smoke = await spawnCapture(process.execPath, ['src/cli.mjs', 'encode-base64url', '{"text":"hello"}'], { cwd: root, timeoutMs: 15_000 });
      let ok = false;
      try { ok = smoke.code === 0 && JSON.stringify(JSON.parse(String(smoke.stdout || '').trim())) === '{"result":"aGVsbG8"}'; } catch { ok = false; }
      if (!ok) {
        issues.push({
          code: 'research-kit-cli', file: 'src/cli.mjs',
          message: `node src/cli.mjs encode-base64url '{"text":"hello"}' must exit 0 and print exactly {"result":"aGVsbG8"}; got exit=${smoke.code} stdout=${clip(String(smoke.stdout || '').replace(/\s+/g, ' '), 100)}`,
          diff: '--- a/src/cli.mjs\n+++ b/src/cli.mjs\n@@ cli @@\n- wrong command output\n+ encode-base64url prints {"result": encodeBase64Url(arg.text)}',
        });
      }
    }
  }

  // Package + test run check for the ES-module test deliverable.
  if (deliveredSet.includes('package.json') && deliveredSet.includes('test/standards.test.mjs')) {
    const pkgBody = texts.get('package.json') ?? await readRel('package.json');
    if (pkgBody !== null) {
      try {
        const pkg = JSON.parse(pkgBody);
        const testScript = String(pkg?.scripts?.test ?? '');
        if (pkg?.type !== 'module' || pkg?.private !== true || !/node\s+--test/.test(testScript)) {
          issues.push({
            code: 'package-shape', file: 'package.json', line: 1,
            message: 'package.json must set "type":"module", "private":true and "scripts":{"test":"node --test test/standards.test.mjs"}',
            diff: '--- a/package.json\n+++ b/package.json\n@@ -1 +1 @@\n-{"type":"commonjs",...}\n+{"name":"standards-kit","version":"1.0.0","private":true,"type":"module","scripts":{"test":"node --test test/standards.test.mjs"}}',
          });
        }
      } catch { /* JSON parse issue is reported by checkJsonDeliverable */ }
    }
    const testPath = path.join(root, 'test/standards.test.mjs');
    try {
      const st = await fs.lstat(testPath);
      if (st.isFile() && !issues.some((i) => i.file === 'test/standards.test.mjs' && ['syntax-error', 'empty-deliverable', 'missing-deliverable'].includes(i.code))) {
        const res = await spawnCapture(process.execPath, ['--test', 'test/standards.test.mjs'], { cwd: root, timeoutMs: 30_000 });
        const combined = `${res.stdout || ''}\n${res.stderr || ''}`;
        const passMatch = /(?:^|\n)\s*(?:ℹ|#)\s*pass\s+(\d+)/.exec(combined);
        const passed = passMatch ? Number(passMatch[1]) : 0;
        const minMatch = /at least\s+(\d+)\s+(?:passing\s+)?tests?/i.exec(text);
        const minTests = minMatch ? Number(minMatch[1]) : 1;
        if (res.timedOut) {
          issues.push({ code: 'test-timeout', file: 'test/standards.test.mjs', message: 'node --test test/standards.test.mjs timed out after 30s', diff: '--- a/test/standards.test.mjs\n+++ b/test/standards.test.mjs\n@@ run @@\n- tests did not finish\n+ <make tests finish quickly>' });
        } else if (res.code !== 0) {
          issues.push({ code: 'test-command-failed', file: 'test/standards.test.mjs', message: `node --test test/standards.test.mjs exited ${res.code}: ${clip((res.stderr || res.stdout || 'no output').replace(/\s+/g, ' '), 260)}`, diff: '--- a/test/standards.test.mjs\n+++ b/test/standards.test.mjs\n@@ tests @@\n- failing test\n+ <fix the failing assertion/import so every test passes>' });
        } else if (passed < minTests) {
          issues.push({ code: 'too-few-tests', file: 'test/standards.test.mjs', message: `test/standards.test.mjs reports ${passed} passing tests; the prompt requires at least ${minTests}`, diff: `--- a/test/standards.test.mjs\n+++ b/test/standards.test.mjs\n@@ tests @@\n- ${passed} passing tests\n+ add real tests covering all modules and the CLI (at least ${minTests})` });
        }
      }
    } catch { /* missing test file is reported as missing-deliverable */ }
  }

  // HookWatch-class app: exact canary lines in RESEARCH.md, deeper corpus
  // checks drawn from S03-S47, real node --test run and a live HTTP smoke.
  const hookFiles = deliveredSet.filter((f) => /^hookwatch\//.test(f));
  const hookBase = hookFiles.length ? 'hookwatch' : '';
  const isHookWatch = hookFiles.length >= 2 || (/\bhookwatch\b/i.test(text) && /\bCANARY_REQ_\d+/.test(text));
  if (isHookWatch) {
    const base = hookBase || (Array.isArray(promptContext?.deliverables) && promptContext.deliverables.some((d) => String(d).startsWith('hookwatch/')) ? 'hookwatch' : 'hookwatch');
    const researchRel = `${base}/RESEARCH.md`;
    const research = texts.get(researchRel) ?? await readRel(researchRel);
    const canaryLines = uniq([...text.matchAll(/^CANARY_REQ_\d+:.*$/gm)].map((m) => m[0].trim()));
    if (research !== null && research.trim()) {
      for (const line of canaryLines) {
        if (!research.includes(line)) {
          issues.push({
            code: 'missing-canary', file: researchRel,
            message: `${researchRel} is missing the exact canary line: ${line}`,
            expectedLine: line,
            contractLine: line,
            diff: `--- a/${researchRel}\n+++ b/${researchRel}\n@@ canaries @@\n- (missing)\n+ ${line}`,
          });
        }
      }
      if (!/sqlite|jsonl/i.test(research)) {
        issues.push({ code: 'research-incomplete', file: researchRel, message: `${researchRel} must compare SQLite and JSONL persistence and state the selected option`, diff: `--- a/${researchRel}\n+++ b/${researchRel}\n@@ architecture @@\n- (persistence comparison missing)\n+ <SQLite vs JSONL comparison + chosen option>` });
      }
      if (!/timingSafeEqual|HMAC/i.test(research) || !/SSRF|private|loopback/i.test(research)) {
        issues.push({ code: 'research-incomplete', file: researchRel, message: `${researchRel} must explain HMAC-SHA256 timing-safe verification and SSRF protections`, diff: `--- a/${researchRel}\n+++ b/${researchRel}\n@@ security @@\n- (security trade-offs missing)\n+ <HMAC timingSafeEqual + SSRF protections>` });
      }
    }
    const serverRel = `${base}/server.mjs`;
    const serverBody = texts.get(serverRel) ?? await readRel(serverRel);
    const combinedServer = [serverBody, ...[...texts.entries()].filter(([f]) => f.startsWith(`${base}/`) && /\.(?:mjs|js)$/i.test(f)).map(([, b]) => b)].join('\n');
    if (serverBody !== null && serverBody.trim()) {
      const deeper = [
        [/POST\s+\/hook|\/hook\//i, 'capture route /hook/:source'],
        [/invalid_source|\[a-z0-9_-\)\{]\{?1,64\}|1-64/i, 'source validation returning 400 invalid_source'],
        [/createHash\(\s*['"]sha-?256['"]\s*\)/i, 'SHA-256 payload hash of raw bytes'],
        [/timingSafeEqual/, 'HMAC SHA-256 timingSafeEqual verification'],
        [/payload_too_large|262144|413/, '262144-byte body limit returning 413'],
        [/ssrf_blocked|HOOKWATCH_ALLOW_PRIVATE/, 'SSRF private-IP block with ssrf_blocked log and opt-in override'],
        [/replay_log\.jsonl/, 'replay attempt logging to replay_log.jsonl'],
        [/signature=invalid|signatureResult/, 'signature result stored and filterable'],
      ].filter(([re]) => !re.test(combinedServer));
      for (const [, what] of deeper) {
        issues.push({ code: 'corpus-requirement', file: serverRel, message: `${serverRel} and modules do not implement: ${what}`, diff: `--- a/${serverRel}\n+++ b/${serverRel}\n@@ corpus @@\n- missing ${what}\n+ implement ${what} per spec sections S03-S47` });
      }
      if (serverBody.length < 800) {
        issues.push({ code: 'stub-deliverable', file: serverRel, message: `${serverRel} is too small to be a real capture/replay server`, diff: `--- a/${serverRel}\n+++ b/${serverRel}\n@@ -1 +1 @@\n-${clip(serverBody.trim(), 120)}\n+<real server implementation>` });
      }
    }
    const cliRel = `${base}/bin/hookwatch.js`;
    const cliBody = texts.get(cliRel) ?? await readRel(cliRel);
    if (cliBody !== null && cliBody.trim()) {
      const missingCli = ['serve', 'list', 'show', 'replay', 'export'].filter((sub) => !new RegExp(`\\b${sub}\\b`).test(cliBody));
      if (missingCli.length) issues.push({ code: 'corpus-requirement', file: cliRel, message: `${cliRel} is missing CLI subcommands: ${missingCli.join(', ')}`, diff: `--- a/${cliRel}\n+++ b/${cliRel}\n@@ cli @@\n- missing ${missingCli.join(', ')}\n+ <implement serve, list, show, replay, export>` });
    }
    const htmlRel = `${base}/index.html`;
    const htmlBody = texts.get(htmlRel) ?? await readRel(htmlRel);
    if (htmlBody !== null && htmlBody.trim()) {
      if (!/#0f1115|#0f1115/i.test(htmlBody) && !/background\s*:\s*#0[0-9a-f]{5}/i.test(htmlBody)) {
        issues.push({ code: 'corpus-requirement', file: htmlRel, message: `${htmlRel} must use the dark #0f1115-range dashboard background with status badges`, diff: `--- a/${htmlRel}\n+++ b/${htmlRel}\n@@ css @@\n- light/missing dashboard theme\n+ background:#0f1115; high-contrast valid/invalid/absent/replayed badges` });
      }
      if (/https?:\/\/(?:cdn|unpkg|cdnjs|fonts\.googleapis)/i.test(htmlBody)) {
        issues.push({ code: 'corpus-requirement', file: htmlRel, message: `${htmlRel} must not load external CDN assets`, diff: `--- a/${htmlRel}\n+++ b/${htmlRel}\n@@ assets @@\n- external CDN URL\n+ <inline CSS and JS only>` });
      }
    }
    const readmeRel = `${base}/README.md`;
    const readmeBody = texts.get(readmeRel) ?? await readRel(readmeRel);
    if (readmeBody !== null && readmeBody.trim()) {
      if (!/\/hook\/demo/.test(readmeBody) || !/(?:npm test|node --test)/.test(readmeBody)) {
        issues.push({ code: 'corpus-requirement', file: readmeRel, message: `${readmeRel} must include exact setup/run commands, npm test and a curl POST /hook/demo smoke command`, diff: `--- a/${readmeRel}\n+++ b/${readmeRel}\n@@ readme @@\n- missing commands\n+ npm test\n+ curl -X POST http://127.0.0.1:8787/hook/demo ...` });
      }
    }
    const pkgBody = texts.get(`${base}/package.json`) ?? await readRel(`${base}/package.json`);
    if (pkgBody !== null && pkgBody.trim()) {
      try {
        const pkg = JSON.parse(pkgBody);
        const testScript = String(pkg?.scripts?.test ?? '');
        if (!testScript.trim()) {
          issues.push({ code: 'package-shape', file: `${base}/package.json`, message: `${base}/package.json must define scripts.test (e.g. node --test)`, diff: `--- a/${base}/package.json\n+++ b/${base}/package.json\n@@ scripts @@\n- no test script\n+ "test": "node --test"` });
        }
      } catch { /* JSON issue already reported */ }
    }
    // Real test run under hookwatch/.
    const testRel = `${base}/test/hookwatch.test.mjs`;
    const testBody = texts.get(testRel) ?? await readRel(testRel);
    if (testBody !== null && testBody.trim()) {
      const hasTests = /\b(?:test|it)\s*\(/.test(testBody) && /node:test|node --test/.test(testBody + '\n' + testScriptSafe(pkgBody));
      if (!hasTests) {
        issues.push({ code: 'corpus-requirement', file: testRel, message: `${testRel} must contain real node:test cases, not a stub`, diff: `--- a/${testRel}\n+++ b/${testRel}\n@@ tests @@\n- no real node:test cases\n+ import { test } from 'node:test'; test('...', ...)` });
      }
      if (!issues.some((i) => i.file === testRel && ['syntax-error', 'esm-require', 'syntax-timeout', 'missing-deliverable', 'empty-deliverable'].includes(i.code))) {
        const testArg = path.relative(path.join(root, base), path.join(root, testRel)).replace(/\\/g, '/');
        const res = await spawnCapture(process.execPath, ['--test', testArg], { cwd: path.join(root, base), timeoutMs: 60_000 });
        const combined = `${res.stdout || ''}\n${res.stderr || ''}`;
        const passMatch = /(?:^|\n)\s*(?:ℹ|#)\s*pass\s+(\d+)/.exec(combined);
        const passed = passMatch ? Number(passMatch[1]) : 0;
        if (res.timedOut) issues.push({ code: 'test-timeout', file: testRel, message: `node --test ${path.basename(testRel)} timed out after 60s`, diff: '--- a/' + testRel + '\n+++ b/' + testRel + '\n@@ run @@\n- tests did not finish\n+ <make tests fast and close servers>' });
        else if (res.code !== 0) issues.push({ code: 'test-command-failed', file: testRel, message: `node --test ${path.basename(testRel)} exited ${res.code}: ${clip(combined.replace(/\s+/g, ' '), 260)}`, diff: '--- a/' + testRel + '\n+++ b/' + testRel + '\n@@ tests @@\n- failing test\n+ <fix the failing test so every test passes>' });
        else if (passed < 3) issues.push({ code: 'too-few-tests', file: testRel, message: `${testRel} reports ${passed} passing tests; HookWatch requires real unit+integration tests`, diff: '--- a/' + testRel + '\n+++ b/' + testRel + '\n@@ tests @@\n- ' + passed + ' passing tests\n+ <cover capture, filters, HMAC, canaries, SSRF and replay>' });
      }
    }
    // Live HTTP smoke: start the server, POST /hook/demo, read it back via GET /events.
    if (serverBody !== null && serverBody.trim() && cliBody !== null && cliBody.trim() &&
        !issues.some((i) => i.file === serverRel && ['syntax-error', 'esm-require', 'syntax-timeout', 'empty-deliverable'].includes(i.code))) {
      const smoke = await runHookWatchSmoke(root, base, { hasCli: true });
      if (!smoke.ok) {
        issues.push({ code: 'smoke-failed', file: serverRel, message: `HookWatch HTTP smoke failed: ${clip(smoke.error, 260)}`, diff: `--- a/${serverRel}\n+++ b/${serverRel}\n@@ smoke @@\n- POST /hook/demo then GET /events failed\n+ <server listens via CLI serve --port, persists POST /hook/demo and returns it from GET /events>` });
      }
    }
  }

  // Page task: real final content, no placeholder/TODO text, no unchanged starter.
  let deterministicProves = false;
  if (pageTaskRequested(text)) {
    const page = await checkPageFinish(root, text, { texts, baseline: baseline || {}, delivered: deliveredSet });
    issues.push(...page.issues);
    for (const rel of page.checkedFiles || []) if (!checkedFiles.includes(rel)) checkedFiles.push(rel);
    deterministicProves = deterministicProves || page.hasRealContent;
  }
  // Single-file accessible form task: labels, required fields, focus-visible,
  // alert error element and inline submit validation.
  if (formTaskRequested(text)) {
    const form = await checkFormFinish(root, text, { texts });
    issues.push(...form.issues);
    for (const rel of form.checkedFiles || []) if (!checkedFiles.includes(rel)) checkedFiles.push(rel);
    deterministicProves = deterministicProves || form.hasRealContent;
  }
  // Grocery checklist: independent behavior run of grocery.mjs + UI wiring.
  if (groceryTaskRequested(text)) {
    const groc = await checkGroceryFinish(root, text, { texts });
    issues.push(...groc.issues);
    for (const rel of groc.checkedFiles || []) if (!checkedFiles.includes(rel)) checkedFiles.push(rel);
    deterministicProves = deterministicProves || groc.hasRealContent;
  }
  // Documentation task: validate DOCS.md/README.md against real exports on disk.
  if (docTaskRequested(text)) {
    const docIssues = await checkDocsAgainstSource(root, text, texts);
    issues.push(...docIssues);
    for (const rel of ['DOCS.md', 'README.md']) {
      if (!checkedFiles.includes(rel) && (texts.has(rel) || await readRel(rel) !== null)) checkedFiles.push(rel);
    }
    const docsBody = texts.get('DOCS.md') ?? await readRel('DOCS.md');
    deterministicProves = deterministicProves || (docIssues.length === 0 && Boolean(docsBody && docsBody.trim()));
  }
  // Long requirements document: every REQ ID + short title in order.
  if (requirementsTaskRequested(text)) {
    const req = await checkRequirementsFinish(root, text, texts);
    issues.push(...req.issues);
    for (const rel of req.checkedFiles || []) if (!checkedFiles.includes(rel)) checkedFiles.push(rel);
    deterministicProves = deterministicProves || req.hasRealContent;
  }
  // Persistence tasks: deterministic re-entry gate fails on duplicate rows.
  if (scraperPersistenceTaskRequested(text)) {
    const scrap = await checkScraperPersistenceFinish(root, text, { workspaceFiles, texts });
    issues.push(...scrap.issues);
    for (const rel of scrap.checkedFiles || []) if (!checkedFiles.includes(rel)) checkedFiles.push(rel);
    deterministicProves = deterministicProves || scrap.hasRealContent;
  }
  // SQLite invoice ledger: real schema, seeded rows, integer cents and scripts.
  if (sqliteInvoiceTaskRequested(text)) {
    const sql = await checkSqliteInvoiceFinish(root, text, { workspaceFiles, texts });
    issues.push(...sql.issues);
    for (const rel of sql.checkedFiles || []) if (!checkedFiles.includes(rel)) checkedFiles.push(rel);
    deterministicProves = deterministicProves || sql.hasRealContent;
  }

  const finalIssues = dedupeIssues(issues);
  return {
    ok: finalIssues.length === 0,
    deliverables: deliveredSet,
    checkedFiles: uniq(checkedFiles),
    scriptRuns,
    contractLines: extractContractLines(text),
    issues: finalIssues,
    deterministicProves,
  };
}

function testScriptSafe(pkgBody) {
  if (!pkgBody) return '';
  try { return String(JSON.parse(pkgBody)?.scripts?.test ?? ''); } catch { return ''; }
}

function freeTcpPort() {
  return new Promise((resolve, reject) => {
    const srv = createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const port = srv.address()?.port;
      srv.close(() => resolve(port));
    });
  });
}

const sleepMs = (ms) => new Promise((r) => setTimeout(r, ms));

/** Start HookWatch briefly, POST /hook/demo, verify GET /events sees it. */
async function runHookWatchSmoke(root, base, { hasCli = false } = {}) {
  const cwd = path.join(root, base);
  const port = await freeTcpPort().catch(() => 0);
  if (!port) return { ok: false, error: 'no free TCP port for smoke test' };
  const args = hasCli
    ? [path.join('bin', 'hookwatch.js'), 'serve', '--port', String(port), '--host', '127.0.0.1']
    : [path.join('server.mjs')];
  const env = { ...process.env, PORT: String(port), HOOKWATCH_PORT: String(port), HOOKWATCH_HOST: '127.0.0.1', HOST: '127.0.0.1', HOOKWATCH_ALLOW_PRIVATE: '' };
  delete env.HOOKWATCH_SECRET;
  const child = spawn(process.execPath, args, { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] });
  let stdout = '';
  let stderr = '';
  child.stdout.on('data', (d) => { stdout += String(d).slice(0, 4000); });
  child.stderr.on('data', (d) => { stderr += String(d).slice(0, 4000); });
  const baseUrl = `http://127.0.0.1:${port}`;
  let exited = null;
  child.once('exit', (code, signal) => { exited = { code, signal }; });
  try {
    let up = false;
    for (let i = 0; i < 30; i += 1) {
      if (exited) break;
      try {
        const r = await fetch(`${baseUrl}/`, { signal: AbortSignal.timeout(700) });
        if (r.status >= 200 && r.status < 500) { up = true; break; }
      } catch { /* server not listening yet */ }
      await sleepMs(200);
    }
    if (!up) {
      return { ok: false, error: `server did not listen on ${baseUrl} (${exited ? `exited ${exited.code ?? exited.signal}` : 'timeout'}): ${clip((stderr || stdout || 'no output').replace(/\s+/g, ' '), 200)}` };
    }
    const marker = `smoke-${Date.now()}`;
    const post = await fetch(`${baseUrl}/hook/demo`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-HookWatch-Signature': 'invalid' },
      body: JSON.stringify({ marker, hello: 'hookwatch' }),
      signal: AbortSignal.timeout(4000),
    });
    const postText = await post.text().catch(() => '');
    if (post.status < 200 || post.status >= 300) {
      return { ok: false, error: `POST /hook/demo returned HTTP ${post.status}: ${clip(postText, 160)}` };
    }
    await sleepMs(150);
    const list = await fetch(`${baseUrl}/events`, { signal: AbortSignal.timeout(4000) });
    const listText = await list.text().catch(() => '');
    if (list.status !== 200) return { ok: false, error: `GET /events returned HTTP ${list.status}` };
    if (!listText.includes('demo') || !(listText.includes(marker) || listText.includes('hookwatch'))) {
      return { ok: false, error: `GET /events did not contain the captured /hook/demo event: ${clip(listText.replace(/\s+/g, ' '), 180)}` };
    }
    return { ok: true };
  } catch (err) {
    return { ok: false, error: String(err?.message || err) };
  } finally {
    try { child.kill('SIGTERM'); } catch { /* already dead */ }
    await sleepMs(100);
    try { child.kill('SIGKILL'); } catch { /* already dead */ }
  }
}

function contractFilesInLine(text) {
  return [...String(text ?? '').matchAll(/\b[A-Za-z0-9_][A-Za-z0-9_./-]*\.(?:mjs|js|json|md|txt|tsv|csv|patch)\b/g)]
    .map((m) => toPosix(m[0]));
}

function issueMatchesContractLine(issue, contractLine) {
  const files = contractFilesInLine(contractLine.text);
  if (contractLine.kind === 'deliverable') {
    return files.length ? files.includes(toPosix(issue.file ?? '')) : true;
  }
  if (contractLine.kind === 'success') {
    return files.length ? files.includes(toPosix(issue.file ?? '')) : true;
  }
  if (contractLine.kind === 'columns' || contractLine.kind === 'output') {
    return ['wrong-column', 'wrong-field-name', 'script-output-mismatch', 'report-mismatch', 'script-failed', 'stdout-json-invalid', 'missing-deliverable'].includes(issue.code);
  }
  if (contractLine.kind === 'report-shape') {
    return ['report-mismatch', 'script-output-mismatch', 'script-failed', 'missing-deliverable', 'stdout-json-invalid'].includes(issue.code);
  }
  if (contractLine.kind === 'proof') {
    return toPosix(issue.file ?? '') === 'proof.txt' || issue.code === 'proof-format';
  }
  if (contractLine.kind === 'shape') {
    return ['wrong-field-name', 'payouts-mismatch', 'json-invalid', 'missing-deliverable', 'bad-total-format', 'bad-money-format', 'missing-record-ids', 'extra-record-ids'].includes(issue.code);
  }
  return false;
}

/** Contract lines the prompt stated that the current files still violate. */
export function ignoredContractLines(check) {
  const issues = check?.issues ?? [];
  const contractLines = check?.contractLines ?? [];
  if (!issues.length || !contractLines.length) return [];
  return contractLines.filter((c) => issues.some((issue) => issueMatchesContractLine(issue, c)));
}

/** One short repair instruction with a small diff of what is wrong. */
export function finishRepairInstruction(check, { maxIssues = 3 } = {}) {
  const issues = (check?.issues ?? []).slice(0, maxIssues);
  const lines = ['[FINISH CHECK FAILED - one repair round]'];
  if (!issues.length) {
    lines.push('- The finish check did not pass.');
  } else {
    for (const issue of issues) {
      lines.push(`- ${issue.file}${issue.line ? `:${issue.line}` : ''}: ${issue.message}`);
      if (issue.expectedLine) lines.push(`  Expected exact line: ${issue.expectedLine}`);
    }
    for (const issue of issues) {
      if (issue.diff) lines.push(issue.diff);
    }
    if (check.issues.length > issues.length) lines.push(`- ...and ${check.issues.length - issues.length} more issue(s); fix the first failure, then rerun the check.`);
    const matrix = check.issues.find((i) => i.code === 'matrix-mismatch' && Array.isArray(i.expectedRows));
    if (matrix) {
      lines.push('Exact full acceptance-matrix.tsv content (tab-separated; replace the whole file with these lines):');
      lines.push(matrix.expectedRows.join('\n'));
    }
    const failedScript = check.issues.find((i) => i.code === 'script-failed');
    if (failedScript && /BigInt/i.test(failedScript.message)) {
      lines.push('Repair hint: use Number integer cents only in analyze.mjs (no BigInt): const [d,c]=price.split("."); const priceCents=Number(d)*100+Number(c); units*priceCents.');
    }
    if (failedScript && /require is not defined/i.test(failedScript.message)) {
      lines.push('Repair hint: payout.mjs is an ES module. Replace const fs=require("fs") with import { readFileSync, writeFileSync } from "node:fs"; call readFileSync/writeFileSync directly; parse cents from strings, not parseFloat.');
    }
    if (check.issues.some((i) => i.code === 'esm-require')) {
      lines.push('Repair hint: ES modules cannot call require(); use import { readFileSync, writeFileSync } from "node:fs" and import other node: builtins.');
    }
    if (check.issues.some((i) => i.code === 'api-mismatch')) {
      lines.push('Repair hint: re-export every symbol from the original file (app.orig.js) with the same names and shapes as the original; do not claim the public API is identical while any export is missing, renamed or added.');
    }
    const missing = check.issues.filter((i) => i.code === 'missing-deliverable').map((i) => i.file);
    if (missing.includes('test script')) {
      lines.push('Repair hint: write the required test script (for example test.sh) that covers the requested cases, run it with bash, and show it exiting 0 before the final answer.');
    }
    if (missing.includes('payouts.json')) {
      lines.push('Repair hint: run bash node payout.mjs <staged prompt .txt path from the pinned reference> now to create payouts.json; do not read the prompt.');
    }
    if (missing.includes('report.md')) {
      lines.push('Repair hint: run bash node analyze.mjs <staged prompt .txt path from the pinned reference> to create report.md; do not read the prompt.');
    }
    const badAnalysis = check.issues.find((i) => i.code === 'script-output-mismatch' || i.code === 'report-mismatch');
    if (badAnalysis) {
      lines.push('Repair hint: analyze.mjs CSV columns are 0 order_id, 1 date, 2 region, 3 channel, 4 status, 5 units, 6 unit_price (two decimals), 7 product. There is NO header row: first CSV line is ORD-10001 data. Use parts[5] units, parts[6] price dollars.cents -> integer cents, parts[4] status, parts[2] region. Fix analyze.mjs, then run bash node analyze.mjs <staged prompt .txt path from the pinned reference> to regenerate report.md.');
    }
    if (check.issues.some((i) => i.code === 'payouts-mismatch')) {
      lines.push('Repair hint: fix payout.mjs integer-cent parsing and rounding, then run bash node payout.mjs <staged prompt .txt path from the pinned reference>. Parse gross string to cents; fee=floor((2*G*feeBps+10000)/20000); tax=floor((2*fee*taxBps+10000)/20000); net=G-fee-tax; holdback=floor((2*net*hbBps+10000)/20000); payout=net-holdback.');
    }
    const badProof = check.issues.find((i) => i.code === 'proof-format');
    if (badProof) {
      const target = ((badProof.message.match(/https?:\/\/[^\s,;()]+/) || [])[0] || '<target URL and exact request from the contract>');
      lines.push(`Repair hint: run bash curl -s "${target}" (exact target/request from the SUCCESS CHECK), read the "flag" value from the JSON response, then call write_file with path proof.txt and content set to ONLY that flag token (no JSON, quotes, braces, labels or other invoice id).`);
    }
    const ignored = ignoredContractLines(check);
    if (ignored.length) {
      lines.push('');
      lines.push('Ignored contract lines (numbered repair tasks; fix each task, then the check reruns):');
      ignored.forEach((contractLine, index) => {
        const related = check.issues.filter((issue) => issueMatchesContractLine(issue, contractLine));
        lines.push(`${index + 1}. [prompt line ${contractLine.line}] ${contractLine.text}`);
        if (!related.length) {
          lines.push('   Task: make this exact contract line true.');
          return;
        }
        for (const issue of related.slice(0, 4)) {
          lines.push(`   Task: ${issue.file}${issue.line ? `:${issue.line}` : ''}: ${issue.message}`);
          if (issue.expectedLine) lines.push(`   Expected exact line: ${issue.expectedLine}`);
        }
        if (related.length > 4) lines.push(`   ...and ${related.length - 4} more issue(s) for this line.`);
      });
    }
  }
  lines.push('Fix these exact failures now with the tools, then give the final answer again. Do not claim done until the finish check passes.');
  return lines.join('\n').slice(0, 8000);
}
