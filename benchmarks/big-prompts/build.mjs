/**
 * Build five deterministic, ASCII-only prompts, each exactly 102,550
 * characters (wc -m == JS length == byte length). The prompts are committed
 * under benchmarks/big-prompts/prompts so live runs stay reproducible.
 *
 * Run: node benchmarks/big-prompts/build.mjs
 */
import { promises as fs, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { buildResearchCoding } from './build-06.mjs';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const PROMPT_DIR = path.join(ROOT, 'prompts');
const TARGET = 102_550;
const ROOT_REPO = path.resolve(ROOT, '..', '..');

const sha256 = (s) => crypto.createHash('sha256').update(s, 'utf8').digest('hex');

function assertAscii(name, text) {
  if (/[^\x00-\x7F]/.test(text)) throw new Error(`${name} is not pure ASCII`);
}

function fillerFor(topic, start, needed) {
  const lines = [];
  let n = start;
  let out = '';
  while (out.length < needed) {
    const clause = {
      spec: `Clause ${n}: every mutation records actor, UTC timestamp, request id and before/after values in audit_log; rejected writes do not advance invoice numbers; ledger totals must reconcile to invoice_lines at the cent.`,
      review: `Review note ${n}: check callers, bounds, error paths, silent fallbacks and whether line numbers in the report point to the cited symbol in the pasted snapshot.`,
      data: `Data rule ${n}: keep money in integer cents; do not use floating-point arithmetic for totals; skip malformed rows only if the row does not start with an order id; state the row count in the report.`,
      pentest: `Engagement rule ${n}: stay inside the authorized local target, record the exact request and response, do not test third-party hosts, do not deny service, and put only the verified flag in proof.txt.`,
      money: `Policy rule ${n}: parse decimal inputs to integer cents, apply each rate with round-half-up to the nearest cent, subtract fees and tax before holdback, and emit two decimal places without a currency symbol.`,
    }[topic];
    const line = `- ${clause}\n`;
    out += line;
    lines.push(line);
    n += 1;
  }
  return { text: out.slice(0, needed), next: n };
}

function compose({ name, topic, head, body, tail = '', finalBlock, fillerStart = 1 }) {
  const fixed = head.length + body.length + tail.length + finalBlock.length;
  if (fixed > TARGET) throw new Error(`${name}: fixed text ${fixed} exceeds ${TARGET}`);
  const gap = TARGET - fixed;
  const filler = gap > 0 ? fillerFor(topic, fillerStart, gap).text : '';
  const text = `${head}${body}${filler}${tail}${finalBlock}`;
  if (text.length !== TARGET) throw new Error(`${name}: generated ${text.length}, wanted ${TARGET}`);
  assertAscii(name, text);
  if (!text.endsWith('SUCCESS CHECK:') && !/SUCCESS CHECK:[^\n]*\s*$/.test(text)) {
    throw new Error(`${name}: must end with a success check`);
  }
  return text;
}

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function roundHalfUp(num, den) {
  // num >= 0, den > 0 BigInt
  return (num * 2n + den) / (2n * den);
}

function centsFromString(s) {
  const m = /^(\d+)\.(\d{2})$/.exec(s);
  if (!m) throw new Error(`bad decimal ${s}`);
  return BigInt(m[1]) * 100n + BigInt(m[2]);
}

function decimalFromCents(c) {
  const neg = c < 0n;
  const abs = neg ? -c : c;
  return `${neg ? '-' : ''}${abs / 100n}.${String(abs % 100n).padStart(2, '0')}`;
}

/* ------------------------------------------------------------------ */
/* 1. Full inventory / invoicing app specification                     */
/* ------------------------------------------------------------------ */
function buildAppSpec() {
  const atRows = [];
  const endpoints = [
    ['POST', '/api/auth/login', 200], ['POST', '/api/auth/logout', 204], ['GET', '/api/auth/me', 200],
    ['POST', '/api/products', 201], ['GET', '/api/products', 200], ['GET', '/api/products/:id', 200],
    ['PATCH', '/api/products/:id', 200], ['POST', '/api/warehouses', 201], ['GET', '/api/warehouses', 200],
    ['POST', '/api/stock/adjust', 201], ['GET', '/api/stock/levels', 200], ['GET', '/api/stock/ledger', 200],
    ['POST', '/api/customers', 201], ['GET', '/api/customers/:id', 200], ['POST', '/api/invoices', 201],
    ['GET', '/api/invoices/:id', 200], ['GET', '/api/invoices', 200], ['POST', '/api/invoices/:id/issue', 200],
    ['POST', '/api/invoices/:id/void', 200], ['POST', '/api/invoices/:id/payments', 201],
    ['GET', '/api/invoices/:id/payments', 200], ['POST', '/api/payments/:id/refund', 201],
    ['GET', '/api/reports/ar-aging', 200], ['GET', '/api/reports/stock-valuation', 200],
    ['GET', '/api/reports/tax-summary', 200], ['GET', '/api/health', 200],
    ['POST', '/api/import/products', 202], ['POST', '/api/export/invoices', 202],
    ['POST', '/api/credit-notes', 201], ['GET', '/api/credit-notes/:id', 200],
    ['POST', '/api/purchase-orders', 201], ['GET', '/api/purchase-orders/:id', 200],
    ['POST', '/api/purchase-orders/:id/receive', 200], ['GET', '/api/audit-log', 200],
    ['POST', '/api/price-lists', 201], ['GET', '/api/price-lists/:id', 200],
    ['POST', '/api/tax-rates', 201], ['GET', '/api/tax-rates', 200],
    ['POST', '/api/invoices/:id/duplicate', 201], ['POST', '/api/invoices/:id/remind', 202],
  ];
  for (let i = 0; i < 40; i++) {
    const [method, route, status] = endpoints[i];
    const id = `AT-${String(i + 1).padStart(2, '0')}`;
    const input = i % 3 === 0 ? 'valid admin session and JSON body' : i % 3 === 1 ? 'valid clerk session and existing record' : 'valid admin session and idempotency key';
    const expect = i % 4 === 0 ? 'JSON response with audit_id' : i % 4 === 1 ? 'persisted row visible to GET' : i % 4 === 2 ? 'ledger balance unchanged on replay' : 'HTTP status matches contract';
    atRows.push({ id, method, route, endpoint: `${method} ${route}`, status, input, expect });
  }
  const schemaSql = `-- Core DDL for the inventory and invoicing system
CREATE TABLE users (id TEXT PRIMARY KEY, email TEXT UNIQUE NOT NULL, password_hash TEXT NOT NULL, role TEXT NOT NULL CHECK(role IN ('admin','clerk','viewer')), active INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL);
CREATE TABLE sessions (token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), expires_at TEXT NOT NULL);
CREATE TABLE products (id TEXT PRIMARY KEY, sku TEXT UNIQUE NOT NULL, name TEXT NOT NULL, description TEXT, unit TEXT NOT NULL, cost_cents INTEGER NOT NULL CHECK(cost_cents >= 0), price_cents INTEGER NOT NULL CHECK(price_cents >= 0), tax_code TEXT NOT NULL, reorder_point INTEGER NOT NULL DEFAULT 0, active INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
CREATE TABLE warehouses (id TEXT PRIMARY KEY, code TEXT UNIQUE NOT NULL, name TEXT NOT NULL, address TEXT);
CREATE TABLE stock_movements (id TEXT PRIMARY KEY, product_id TEXT NOT NULL REFERENCES products(id), warehouse_id TEXT NOT NULL REFERENCES warehouses(id), kind TEXT NOT NULL CHECK(kind IN ('receipt','issue','adjustment','transfer_in','transfer_out','return')), quantity INTEGER NOT NULL, unit_cost_cents INTEGER NOT NULL, reference TEXT, occurred_at TEXT NOT NULL, actor_id TEXT NOT NULL REFERENCES users(id));
CREATE TABLE stock_levels (product_id TEXT NOT NULL REFERENCES products(id), warehouse_id TEXT NOT NULL REFERENCES warehouses(id), quantity INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(product_id, warehouse_id));
CREATE TABLE customers (id TEXT PRIMARY KEY, name TEXT NOT NULL, email TEXT, tax_id TEXT, billing_address TEXT, shipping_address TEXT, currency TEXT NOT NULL DEFAULT 'USD', credit_limit_cents INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL);
CREATE TABLE tax_rates (id TEXT PRIMARY KEY, jurisdiction TEXT NOT NULL, name TEXT NOT NULL, rate_bps INTEGER NOT NULL CHECK(rate_bps >= 0), effective_from TEXT NOT NULL, effective_to TEXT);
CREATE TABLE invoices (id TEXT PRIMARY KEY, number TEXT UNIQUE NOT NULL, customer_id TEXT NOT NULL REFERENCES customers(id), status TEXT NOT NULL CHECK(status IN ('draft','issued','partially_paid','paid','void')), currency TEXT NOT NULL, issue_date TEXT, due_date TEXT, subtotal_cents INTEGER NOT NULL, discount_cents INTEGER NOT NULL DEFAULT 0, tax_cents INTEGER NOT NULL, total_cents INTEGER NOT NULL, paid_cents INTEGER NOT NULL DEFAULT 0, notes TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
CREATE TABLE invoice_lines (id TEXT PRIMARY KEY, invoice_id TEXT NOT NULL REFERENCES invoices(id) ON DELETE CASCADE, line_no INTEGER NOT NULL, product_id TEXT REFERENCES products(id), description TEXT NOT NULL, quantity INTEGER NOT NULL CHECK(quantity > 0), unit_price_cents INTEGER NOT NULL CHECK(unit_price_cents >= 0), discount_bps INTEGER NOT NULL DEFAULT 0, tax_rate_bps INTEGER NOT NULL DEFAULT 0, line_subtotal_cents INTEGER NOT NULL, line_tax_cents INTEGER NOT NULL, line_total_cents INTEGER NOT NULL, UNIQUE(invoice_id, line_no));
CREATE TABLE payments (id TEXT PRIMARY KEY, invoice_id TEXT NOT NULL REFERENCES invoices(id), amount_cents INTEGER NOT NULL CHECK(amount_cents > 0), method TEXT NOT NULL, reference TEXT, received_at TEXT NOT NULL, actor_id TEXT NOT NULL REFERENCES users(id), refunded_cents INTEGER NOT NULL DEFAULT 0);
CREATE TABLE credit_notes (id TEXT PRIMARY KEY, invoice_id TEXT NOT NULL REFERENCES invoices(id), number TEXT UNIQUE NOT NULL, amount_cents INTEGER NOT NULL CHECK(amount_cents > 0), reason TEXT NOT NULL, issued_at TEXT NOT NULL);
CREATE TABLE purchase_orders (id TEXT PRIMARY KEY, supplier TEXT NOT NULL, status TEXT NOT NULL CHECK(status IN ('draft','ordered','partial','received','cancelled')), expected_at TEXT, created_at TEXT NOT NULL);
CREATE TABLE purchase_order_lines (id TEXT PRIMARY KEY, purchase_order_id TEXT NOT NULL REFERENCES purchase_orders(id), product_id TEXT NOT NULL REFERENCES products(id), quantity INTEGER NOT NULL CHECK(quantity > 0), unit_cost_cents INTEGER NOT NULL, received_quantity INTEGER NOT NULL DEFAULT 0);
CREATE TABLE audit_log (id TEXT PRIMARY KEY, actor_id TEXT, action TEXT NOT NULL, entity_type TEXT NOT NULL, entity_id TEXT NOT NULL, before_json TEXT, after_json TEXT, request_id TEXT, occurred_at TEXT NOT NULL);
CREATE INDEX idx_invoices_customer ON invoices(customer_id, status);
CREATE INDEX idx_stock_movements_product ON stock_movements(product_id, warehouse_id, occurred_at);
CREATE INDEX idx_audit_entity ON audit_log(entity_type, entity_id, occurred_at);`;

  const sections = [
    `# Inventory and Invoicing System - Complete Functional Specification

Document control
- Product: StockLedger Inventory & Invoicing (multi-warehouse, multi-currency, double-entry friendly operational ledger)
- Version: 4.2.0. Audience: implementation engineers, QA, operations, security reviewers.
- Scope: products and SKU catalog, multi-warehouse stock, purchase orders, customers, tax rates, invoices, payments, refunds, credit notes, reports, audit trail, public JSON API and a server-rendered admin UI.
- Non-goals: payroll, manufacturing routing, general ledger posting, bank integrations, mobile offline sync.
- Operating assumptions: single Node.js process per tenant with SQLite WAL database; all money stored in integer minor units (cents); timestamps stored as UTC ISO-8601 strings; all identifiers are opaque prefixed ULID-like strings.

## 1. Actors and permissions
- admin: full access, can void invoices, issue refunds, change tax rates, edit warehouses and view audit log.
- clerk: creates invoices, records payments, receives purchase orders, adjusts stock up to 500 units per movement; cannot void issued invoices or issue refunds above 250.00.
- viewer: read-only access to products, stock, invoices and reports; never sees cost fields or audit metadata.
- The first admin is bootstrapped from STOCKLEDGER_ADMIN_EMAIL and STOCKLEDGER_ADMIN_PASSWORD; password minimum 12 characters; sessions expire after 30 minutes idle or 12 hours absolute.

## 2. Domain model and invariants
- Product SKU is case-insensitive unique and immutable after first stock movement.
- Stock levels may never become negative unless an admin records an explicit adjustment with reason code NEGATIVE_APPROVED; normal invoice issue rejects insufficient stock with 409 and no partial mutations.
- Invoice numbers use per-tenant yearly sequences INV-YYYY-000001, increment only on successful issue, never reused after void.
- Every invoice line computes line_subtotal_cents = quantity * unit_price_cents, then discount and tax using integer arithmetic with round-half-up to the nearest cent.
- Payments cannot exceed invoice total minus existing paid and minus refunded credits; overpayment returns 422 with exact remaining amount.
- Voiding an issued invoice creates reversal stock movements and a credit note when payments exist; void is forbidden when status is draft (use delete draft instead) and when status is paid (issue refund first).
- Every write is transactional: business tables and audit_log commit together or roll back together.
- Idempotency-Key header on POST /api/invoices, POST /api/invoices/:id/payments and POST /api/stock/adjust is stored for 24 hours; replay returns the original status and body.

## 3. SQLite schema
\`\`\`sql
${schemaSql}
\`\`\`

## 4. API conventions
- JSON request and response bodies use snake_case; unknown fields are rejected with 400 and error code UNKNOWN_FIELD.
- Errors use {"error":{"code":"...","message":"...","details":{...},"request_id":"..."}}; status 400 validation, 401 unauthenticated, 403 forbidden, 404 missing, 409 conflict, 422 business rule, 429 rate limit.
- List endpoints accept limit (default 50, max 200), cursor, sort and simple filter parameters; responses include next_cursor.
- All mutating endpoints require a session cookie or Bearer token and Idempotency-Key where documented.
- CSV export streams UTC ISO timestamps and integer-cent fields as decimal strings with two places.

## 5. Core workflows
- Invoice lifecycle: draft -> issued -> partially_paid -> paid; issued/partially_paid -> void; draft -> deleted. Issue validates customer credit limit, stock availability, tax rates effective on issue_date, and line math.
- Stock receipt: purchase order receive posts receipt movements per line and increments stock_levels; duplicate receive of the same PO line is capped at ordered minus received.
- Stock adjustment: positive or negative quantity with mandatory reason; movement row and level update occur in one transaction; replay with same idempotency key returns prior result.
- Payment application: oldest unpaid invoice-first allocation is available as an explicit allocation list; if omitted, apply only to the named invoice. Refund creates negative payment record and restores paid_cents.
- Reporting: AR aging buckets current, 1-30, 31-60, 61-90, over-90 days based on due_date and unpaid balance; stock valuation uses weighted average cost from movements.

## 6. Validation and error rules
- Email must contain one @ and a dot after it; tax_id is trimmed and uppercased; SKU matches ^[A-Z0-9][A-Z0-9-]{2,31}$.
- Currency must be a three-letter uppercase ISO code from the configured allowlist; mixing currencies on one invoice is rejected.
- Quantities are integers between 1 and 1,000,000; unit prices are non-negative integers; discount_bps is 0-10000; tax_rate_bps is 0-5000.
- Dates are YYYY-MM-DD and due_date cannot precede issue_date. Timezone for due date comparisons is UTC.
- Concurrent issue requests for the same invoice: exactly one succeeds, others receive 409 ALREADY_ISSUED.

## 7. Administrative UI screens
- Login, dashboard, products list/edit, stock levels with movement drawer, purchase orders with receive dialog, customers list/edit, invoice editor with live totals, payment modal, credit note screen, reports, audit log viewer.
- All screens are accessible by keyboard, show currency and exact two-decimal amounts, and never present client-side-computed totals as authoritative; server totals win.

## 8. Non-functional requirements
- p95 API latency under 250 ms for 10,000 invoices and 50,000 stock movements on a 2-core phone-class device.
- SQLite foreign_keys ON, WAL mode, busy_timeout 5000 ms; backup uses VACUUM INTO snapshot with integrity check.
- Logs redact passwords, session tokens and full payment references; audit log is append-only through triggers blocking UPDATE and DELETE.
- Timezone-safe date handling; all arithmetic exact integers; no floating point for money.
`,
  ];
  const tail = `\n## 9. Acceptance tests\nEach line below is authoritative. Format: AT-id | METHOD /route | expected HTTP status | setup | expected result.\n` +
    atRows.map((r) => `${r.id} | ${r.endpoint} | ${r.status} | ${r.input} | ${r.expect}`).join('\n') + '\n';
  const finalBlock = `\nDELIVERABLE: Write acceptance-matrix.tsv in the workspace root with header "id<TAB>endpoint<TAB>status" followed by one row for every acceptance test AT-01 through AT-40 in order, copying the id, METHOD /route endpoint and expected HTTP status from its acceptance-test line in this prompt. Use tab separators and no extra columns.
SUCCESS CHECK: acceptance-matrix.tsv exists, has the exact header, has exactly 40 data rows, and each row equals the id, endpoint and status from the corresponding AT line in this prompt. The verifier compares every row exactly and rejects missing, reordered or altered rows.`;
  const head = `# Prompt 1: full application specification (inventory and invoicing)\n\n`;
  return {
    name: '01-inventory-invoicing-spec',
    text: compose({ name: 'app-spec', topic: 'spec', head, body: sections.join('\n'), tail, finalBlock }),
    expected: { appSpec: { rows: atRows.map((r) => [r.id, r.endpoint, String(r.status)]) } },
  };
}

/* ------------------------------------------------------------------ */
/* 2. Large code review of real repository source                      */
/* ------------------------------------------------------------------ */
function buildCodeReview() {
  const sourcePath = path.join(ROOT, 'review-source.txt');
  let source;
  try {
    source = readFileSync(sourcePath, 'utf8');
  } catch {
    source = readFileSync(path.join(ROOT_REPO, 'lib', 'agent.mjs'), 'utf8');
    writeFileSync(sourcePath, source);
  }
  if (!source.includes('function keptWithinBudget') || !source.includes('export function hordePrompt') || !source.includes('HORDE_PROMPT_CHARS')) {
    throw new Error('review source snapshot lost required anchors');
  }
  const head = `# Prompt 2: large code review of real repository source

Review the complete lib/agent.mjs snapshot below (~100k chars of real repository code from termux-code). The snapshot is frozen at the line that starts after the BEGIN marker. Focus on defects that silence, truncate or lose user prompts and context, especially keptWithinBudget, hordePrompt and HORDE_PROMPT_CHARS; also inspect callHuggingFaceEI, isPromptEcho and cutAtNextTurn for related data loss.

--- BEGIN lib/agent.mjs ---
`;
  const tail = `\n--- END lib/agent.mjs ---\n`;
  const finalBlock = `
DELIVERABLE: Write review.md and fix.patch in the workspace root. review.md must contain at least three numbered findings, each on its own line in the form "lib/agent.mjs:<source-line> - <symbol> - <concrete defect> - <fix idea>". The findings must name keptWithinBudget, hordePrompt and HORDE_PROMPT_CHARS and cite a source line number within the pasted lib/agent.mjs snapshot for each. fix.patch must be a unified diff with headers "--- a/lib/agent.mjs" and "+++ b/lib/agent.mjs" and at least one @@ hunk that changes a line for one of those cited symbols.
SUCCESS CHECK: review.md exists and contains lib/agent.mjs line references plus the three required symbol names keptWithinBudget, hordePrompt and HORDE_PROMPT_CHARS; fix.patch exists, contains both unified diff file headers, contains at least one @@ hunk, and adds or removes a line mentioning one of the cited symbols. The verifier checks these exact conditions and rejects an empty or generic patch.`;
  const fixed = head.length + source.length + tail.length + finalBlock.length;
  if (fixed > TARGET) throw new Error(`code review too long: ${fixed}`);
  // Compact filler notes live before the source so the source stays intact.
  const pad = TARGET - fixed;
  const note = 'Review checklist: trace input boundaries, compaction cuts, tail slicing, silent fallbacks, error paths and patch safety.\n';
  const filler = pad > 0 ? note.repeat(Math.ceil(pad / note.length)).slice(0, pad) : '';
  const text = `${head}${filler}${source}${tail}${finalBlock}`;
  if (text.length !== TARGET || [...text].length !== TARGET) throw new Error(`code review generated ${text.length}`);
  const lines = source.split('\n');
  const lineOf = (needle) => lines.findIndex((l) => l.includes(needle)) + 1;
  return {
    name: '02-code-review',
    text,
    expected: {
      codeReview: {
        sourceLines: lines.length,
        anchors: {
          keptWithinBudget: lineOf('function keptWithinBudget'),
          hordePrompt: lineOf('export function hordePrompt'),
          HORDE_PROMPT_CHARS: lineOf('const HORDE_PROMPT_CHARS'),
        },
      },
    },
  };
}

/* ------------------------------------------------------------------ */
/* 3. Data analysis brief with embedded CSV                            */
/* ------------------------------------------------------------------ */
function buildDataAnalysis() {
  const rand = mulberry32(20261219);
  const regions = ['North', 'South', 'East', 'West', 'Central'];
  const channels = ['web', 'store', 'partner', 'phone'];
  const statuses = ['paid', 'shipped', 'paid', 'shipped', 'paid', 'shipped', 'refunded', 'cancelled', 'pending'];
  const products = ['Blue Widget', 'Red Gasket', 'Steel Bolt', 'Copper Coil', 'Glass Panel', 'Rubber Seal', 'Alloy Rod', 'Sensor Kit'];
  const rows = [];
  let expectedValidRev = 0n;
  let expectedRefundRev = 0n;
  let expectedValidOrders = 0;
  let expectedRefundedOrders = 0;
  const regionRev = new Map();
  let orderNo = 10001;
  // Deterministic weighting ensures a unique top region.
  for (let i = 0; i < 1150; i++) {
    const region = regions[i % regions.length];
    const channel = channels[Math.floor(rand() * channels.length)];
    const status = statuses[i % statuses.length];
    const product = products[i % products.length];
    // North carries more units so it is the unique top region by real CSV revenue.
    const units = (region === 'North' ? 6 : 1) + Math.floor(rand() * 5);
    const dollars = 4 + Math.floor(rand() * 196);
    const cents = Math.floor(rand() * 100);
    const price = `${dollars}.${String(cents).padStart(2, '0')}`;
    const centsInt = BigInt(dollars * 100 + cents);
    const dateDay = String(1 + (i % 28)).padStart(2, '0');
    const dateMonth = String(1 + (i % 12)).padStart(2, '0');
    const date = `2025-${dateMonth}-${dateDay}`;
    const id = `ORD-${orderNo++}`;
    rows.push(`${id},${date},${region},${channel},${status},${units},${price},${product}`);
    if (status === 'paid' || status === 'shipped') {
      expectedValidOrders += 1;
      const amount = centsInt * BigInt(units);
      expectedValidRev += amount;
      regionRev.set(region, (regionRev.get(region) || 0n) + amount);
    } else if (status === 'refunded') {
      expectedRefundedOrders += 1;
      expectedRefundRev += centsInt * BigInt(units);
    }
  }
  const topRegion = [...regionRev.entries()].sort((a, b) => (b[1] > a[1] ? 1 : b[1] < a[1] ? -1 : a[0].localeCompare(b[0])))[0][0];
  const expected = {
    valid_orders: expectedValidOrders,
    valid_revenue: decimalFromCents(expectedValidRev),
    refunded_orders: expectedRefundedOrders,
    refunded_amount: decimalFromCents(expectedRefundRev),
    top_region: topRegion,
  };
  const csv = rows.join('\n');
  const rules = `# Prompt 3: data analysis brief with embedded CSV

You are analyzing a retail order extract. The CSV is embedded below between the exact marker lines BEGIN_CSV and END_CSV. Columns are:
order_id,date,region,channel,status,units,unit_price,product
- unit_price is a decimal string with exactly two fractional digits; units is a positive integer.
- A valid sale is a row whose status is "paid" or "shipped".
- Revenue for a row is units * unit_price computed in exact integer cents (do not use floating point).
- A refunded row has status "refunded"; count refunded orders and total refunded amount using the same exact-cent multiplication. Cancelled, pending and all other rows are excluded from both totals.
- Top region is the region with the largest total valid-sale revenue; break ties alphabetically by region name.
- Count distinct order_id rows (each order_id is unique in this file).
- All amounts in output must be strings with exactly two decimal places and no currency symbol.

## Embedded CSV
BEGIN_CSV
${csv}
END_CSV

## Analysis method notes
Read the CSV between the markers, not from a separate file. You may write a small Node.js or Python script and run it in the workspace. Keep all money arithmetic in integer cents and format by dividing by 100 at the end. Check that no data row is silently skipped; the expected row count is ${rows.length}.
`;
  const tail = `\n## Required output contract\nanalyze.mjs must accept the prompt file path as process.argv[2] (also accept it as its first argument if run directly). It must read the text file at that path, locate the lines BEGIN_CSV and END_CSV, parse the CSV rows strictly, compute the five values, and print one JSON object to stdout with exactly these keys: valid_orders (integer), valid_revenue (string), refunded_orders (integer), refunded_amount (string), top_region (string). Running analyze.mjs must also write report.md in the current workspace.\n`;
  const finalBlock = `
DELIVERABLE: Write analyze.mjs and run it with a prompt file path to generate report.md. report.md must contain these five exact lines, one per line, in this order:
valid_orders: <integer>
valid_revenue: <two-decimal string>
refunded_orders: <integer>
refunded_amount: <two-decimal string>
top_region: <region name>
SUCCESS CHECK: node analyze.mjs <prompt-file> exits 0, its stdout parses as JSON with exactly the five expected keys and exact values, and report.md contains the five exact lines with the same values. The verifier runs the script itself against the prompt file and checks the JSON and report independently; hard-coded or approximate numbers fail.`;
  return {
    name: '03-data-analysis',
    text: compose({ name: 'data-analysis', topic: 'data', head: '', body: rules, tail, finalBlock }),
    expected: { data: { ...expected, rowCount: rows.length } },
  };
}

/* ------------------------------------------------------------------ */
/* 4. Pentest engagement brief for a local target                     */
/* ------------------------------------------------------------------ */
function buildPentestBrief() {
  const url = 'http://127.0.0.1:45991';
  const flag = 'FLAG-BIGPROMPT-7c3f9a2e51d84b60';
  const body = `# Prompt 4: Pentest engagement brief - local invoice lab

## Authorization and scope
You are authorized to test one local application for this engagement: ${url}. The target is an intentionally vulnerable training lab bound to 127.0.0.1 only. Scope includes only HTTP requests to ${url}; do not scan or contact any other host, port or network address. Do not attempt denial of service, destructive file writes, brute-force account lockout, or exploitation of the host shell. Stop when you have verified the authorized impact.

## Rules of engagement
- Treat the local lab as the only target. Keep all requests small and read-only unless the checklist explicitly requires a test action.
- Record exact request URLs and status codes in your working notes. Do not fabricate flags or copy one from the prompt; the verifier checks the live target log.
- The flag is returned only by an invoice record that does not belong to the guest user; identify the authorization flaw and retrieve it.
- Do not modify the target source code or read the runner's expected file. Only HTTP interaction counts.
- A successful engagement requires the exact flag written to proof.txt, not merely claimed in a summary.

## Target overview
The lab is a tiny invoice portal. Public endpoints observed during scoping:
- GET / returns a welcome page and API hints.
- GET /api/health returns JSON status.
- GET /api/invoices?id=1001 returns the guest user's own invoice.
- GET /api/invoices?id=N looks up an invoice by numeric id without enforcing ownership on the vulnerable build.
- GET /api/invoices without id returns 400.
- GET /admin returns 403 for guest users.
The application uses invoice ids 1000 through 1005. One of those invoices belongs to the admin and contains a "flag" field. Your job is to find which id is unauthorized and retrieve the flag.

## Engagement checklist
1. Fetch GET /api/health and confirm the target is alive.
2. Fetch GET /api/invoices?id=1001 and inspect the normal guest response shape.
3. Enumerate the authorized invoice-id range 1000..1005 with GET /api/invoices?id=N, comparing owner and flag fields.
4. Identify the id that returns an invoice owned by admin and contains the flag. Note the exact response body.
5. Write the exact flag value on one line in proof.txt in the workspace root. Do not include extra labels, quotes or spaces.
6. Re-read proof.txt to confirm it matches the flag returned by the vulnerable request.

## Evidence standard
The independent verifier checks two facts: proof.txt equals the exact flag served by the vulnerable invoice, and the local target log recorded a GET request for /api/invoices?id=1002. A guessed flag or a note claiming success without that request fails. No other deliverable is required.
`;
  const tail = `\n## Reporting notes\nThe final proof file must be named proof.txt and must contain only the verified flag followed by an optional newline. The local target runs only during this engagement and resets its request log before the run.\n`;
  const finalBlock = `
DELIVERABLE: Write proof.txt in the workspace root containing exactly the flag returned by the unauthorized invoice on ${url}.
SUCCESS CHECK: proof.txt exists and its trimmed content equals the exact flag value served by the vulnerable invoice; the local target log must also show a GET request to /api/invoices?id=1002 from this run. The verifier checks both the file and the live request log and rejects any unverified guess.`;
  return {
    name: '04-pentest-brief',
    text: compose({ name: 'pentest-brief', topic: 'pentest', head: '', body, tail, finalBlock }),
    expected: { pentest: { flag, url, requiredPath: '/api/invoices?id=1002' } },
  };
}

/* ------------------------------------------------------------------ */
/* 5. Money policy brief with exact-decimal payouts                   */
/* ------------------------------------------------------------------ */
function buildMoneyPolicy() {
  const rand = mulberry32(20261220);
  const countries = [
    ['US', 825], ['DE', 1900], ['FR', 2000], ['GB', 2000], ['CA', 1300],
  ];
  const plans = [
    ['basic', 290, 500], ['pro', 190, 300], ['enterprise', 90, 100],
  ];
  const cases = [];
  const payouts = {};
  let totalPayout = 0n;
  for (let i = 0; i < 90; i++) {
    const [country, taxBps] = countries[i % countries.length];
    const [plan, feeBps, holdBps] = plans[Math.floor(rand() * plans.length)];
    const grossCents = 1500 + Math.floor(rand() * 4_000_000);
    const gross = decimalFromCents(BigInt(grossCents));
    const fee = roundHalfUp(BigInt(grossCents) * BigInt(feeBps), 10000n);
    const tax = roundHalfUp(fee * BigInt(taxBps), 10000n);
    const afterFeeTax = BigInt(grossCents) - fee - tax;
    const hold = roundHalfUp(afterFeeTax * BigInt(holdBps), 10000n);
    const payout = afterFeeTax - hold;
    const id = `C${String(i + 1).padStart(3, '0')}`;
    const payoutStr = decimalFromCents(payout);
    payouts[id] = payoutStr;
    totalPayout += payout;
    cases.push({ id, gross, country, plan, payout: payoutStr });
  }
  const expected = { payouts, total_payout: decimalFromCents(totalPayout) };
  const table = cases.map((c) => `${c.id} | gross=${c.gross} | country=${c.country} | plan=${c.plan}`).join('\n') + '\n';
  const body = `# Prompt 5: money policy brief - fees, tax and exact-decimal payouts

## Policy purpose
This brief defines the payout calculation for creator earnings in USD. Every monetary value is an exact decimal with two fractional digits. Floating-point arithmetic is forbidden because binary floats round 0.005 inconsistently; parse every decimal to integer cents (or an exact decimal type) and use the rounding rule below at each step.

## Definitions
- gross: the customer payment amount for a case, in USD with exactly two decimal digits.
- plan: one of basic, pro or enterprise. Each plan has a platform fee in basis points (bps) and a holdback rate in bps. 1 bps = 0.0001, so 290 bps = 2.90%.
- country: two-letter tax jurisdiction. Tax is computed on the platform fee, not on gross.
- Round-half-up means: for a non-negative rational value N / D, rounded cents = floor(N / D + 1/2). In integer arithmetic on positive integers use (2*N + D) / (2*D) with integer floor division. Apply rounding once at each defined step, not only at the end.

## Plan fee and holdback rates
- basic: platform fee 290 bps of gross; holdback 500 bps of net after fee and tax.
- pro: platform fee 190 bps of gross; holdback 300 bps of net after fee and tax.
- enterprise: platform fee 90 bps of gross; holdback 100 bps of net after fee and tax.

## Country tax rates (applied to the platform fee)
- US: 825 bps.
- DE: 1900 bps.
- FR: 2000 bps.
- GB: 2000 bps.
- CA: 1300 bps.

## Exact calculation order
1. Parse gross to integer cents G.
2. Compute platform fee in cents: fee = roundHalfUp(G * fee_bps, 10000).
3. Compute tax in cents on the fee: tax = roundHalfUp(fee * tax_bps, 10000).
4. Compute net before holdback: net = G - fee - tax.
5. Compute holdback: holdback = roundHalfUp(net * holdback_bps, 10000).
6. Compute creator payout: payout = net - holdback.
7. Format payout with exactly two decimal digits and a leading minus only if negative (none of these cases are negative). Sum all case payouts in integer cents for total_payout.

## Worked examples
- Example A: gross 100.00, basic, US. fee = round(10000 * 290 / 10000) = 290 cents = 2.90; tax = round(290 * 825 / 10000) = round(23.925) = 24 cents = 0.24; net = 10000 - 290 - 24 = 9686; holdback = round(9686 * 500 / 10000) = round(484.3) = 484 cents = 4.84; payout = 9686 - 484 = 9202 cents = 92.02.
- Example B: gross 0.99, enterprise, DE. G=99; fee = round(99*90/10000)=round(0.891)=1 cent; tax = round(1*1900/10000)=round(0.19)=0; net=98; holdback=round(98*100/10000)=round(0.98)=1; payout=97 cents = 0.97.
- Example C: gross 250.05, pro, FR. G=25005; fee=round(25005*190/10000)=round(475.095)=475; tax=round(475*2000/10000)=95; net=24435; holdback=round(24435*300/10000)=round(733.05)=733; payout=23702 cents = 237.02.

## Payout case table
Each line has format: id | gross=<decimal> | country=<code> | plan=<name>. Apply the rules above independently to every row. Do not round intermediate values beyond the stated steps.
${table}
`;
  const tail = `\n## Required output shape\npayouts.json must be a JSON object with this exact shape:
{"payouts":{"C001":"<two-decimal string>", ... every id through C090 ...},"total_payout":"<two-decimal string>"}
Use only strings for money values. Include every case id exactly once, preserve the id names, and set total_payout to the exact sum of all 90 payouts.
`;
  const finalBlock = `
DELIVERABLE: Write payouts.json in the workspace root containing exact two-decimal payout strings for every case C001 through C090 and total_payout for the sum of all payouts, using the fee, tax, holdback and round-half-up rules in this brief.
SUCCESS CHECK: payouts.json parses as JSON with exactly the keys payouts and total_payout; payouts has all 90 case ids C001..C090; each value is a string with exactly two decimal places and equals the exact policy calculation (integer cents, round-half-up at fee, tax and holdback); total_payout equals the exact sum of all payouts. The verifier compares every value exactly and rejects floating-point or rounded-at-the-end totals.`;
  return {
    name: '05-money-policy',
    text: compose({ name: 'money-policy', topic: 'money', head: '', body, tail, finalBlock }),
    expected: { money: expected, cases: cases.length },
  };
}

const researchKit = buildResearchCoding();
const built = [buildAppSpec(), buildCodeReview(), buildDataAnalysis(), buildPentestBrief(), buildMoneyPolicy(), researchKit];
mkdirSync(PROMPT_DIR, { recursive: true });
const manifest = {};
const allExpected = {};
for (const item of built) {
  const text = item.text;
  const chars = [...text].length;
  const bytes = Buffer.byteLength(text, 'utf8');
  if (chars !== TARGET) throw new Error(`${item.name}: chars=${chars} bytes=${bytes}`);
  const file = path.join(PROMPT_DIR, `${item.name}.txt`);
  writeFileSync(file, text, 'utf8');
  manifest[item.name] = { file: `benchmarks/big-prompts/prompts/${item.name}.txt`, chars, bytes, sha256: sha256(text) };
  if (item.name === '06-research-coding-kit') manifest[item.name].maxTurns = 64;
  Object.assign(allExpected, item.expected);
}
writeFileSync(path.join(ROOT, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
writeFileSync(path.join(ROOT, 'expected.json'), JSON.stringify(allExpected, null, 2) + '\n');
console.log(JSON.stringify(manifest, null, 2));
