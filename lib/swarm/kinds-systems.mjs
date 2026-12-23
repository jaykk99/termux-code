// Deterministic generators for systems module kinds.
// Each generator returns self-contained Node ESM code plus node:test tests.
// Generated code has no external dependencies and no network access.

function pascalCase(value) {
  const parts = String(value || 'Module').split(/[^A-Za-z0-9]+/).filter(Boolean);
  let out = parts.map((p) => p.charAt(0).toUpperCase() + p.slice(1)).join('');
  if (!out) out = 'Module';
  if (/^[0-9]/.test(out)) out = 'M' + out;
  return out;
}
function camelCase(value) {
  const p = pascalCase(value);
  return p.charAt(0).toLowerCase() + p.slice(1);
}
function norm(raw) {
  const ctx = raw || {};
  const name = String(ctx.name || ctx.kind || 'module');
  const pascal = /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(ctx.pascal || '') ? ctx.pascal : pascalCase(name);
  const camel = /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(ctx.camel || '') ? ctx.camel : camelCase(pascal);
  return {
    pascal,
    camel,
    name,
    kind: String(ctx.kind || 'systems'),
    features: Array.isArray(ctx.features) ? ctx.features.map(String) : [],
    importPath: String(ctx.importPath || ('./' + name + '.mjs')),
    domain: String(ctx.domain || 'general'),
  };
}
const q = (v) => JSON.stringify(String(v));

function common(ctx, description) {
  return `// ${ctx.name} (${ctx.kind}) for ${ctx.domain}: ${description}
// Generated deterministic module. No external dependencies, no network.
export const ${ctx.camel}Info = {
  name: ${q(ctx.name)},
  kind: ${q(ctx.kind)},
  domain: ${q(ctx.domain)},
  features: ${JSON.stringify(ctx.features)},
  version: 1,
  description: ${q(description)},
};
const MODULE_NAME = ${q(ctx.name)};
const MODULE_KIND = ${q(ctx.kind)};
const MODULE_DOMAIN = ${q(ctx.domain)};
function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
function cloneValue(value) {
  if (value === null || typeof value !== 'object') return value;
  if (value instanceof Date) return new Date(value.getTime());
  if (Array.isArray(value)) return value.map(cloneValue);
  const out = {};
  for (const key of Object.keys(value)) out[key] = cloneValue(value[key]);
  return out;
}
function assertNonEmptyString(value, label) {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new TypeError(MODULE_NAME + ': ' + label + ' must be a non-empty string');
  }
  return value;
}
function assertFiniteNumber(value, label) {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new TypeError(MODULE_NAME + ': ' + label + ' must be a finite number');
  }
  return value;
}
function toTime(value, fallback) {
  if (value === undefined || value === null) return fallback;
  if (value instanceof Date) return value.getTime();
  if (typeof value === 'number') return value;
  const parsed = Date.parse(String(value));
  if (Number.isNaN(parsed)) throw new TypeError(MODULE_NAME + ': invalid date or time value');
  return parsed;
}
function toDate(value, fallback) {
  return new Date(toTime(value, fallback));
}
function errorMessage(error) {
  if (error && typeof error.message === 'string') return error.message;
  return String(error);
}
function compareText(a, b) {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}
function pickClock(options) {
  if (options && typeof options.now === 'function') return options.now;
  if (options && typeof options.clock === 'function') return options.clock;
  if (options && options.clock && typeof options.clock.now === 'function') {
    return () => options.clock.now();
  }
  return () => Date.now();
}
`;
}

function testHeader(ctx) {
  return `import test from 'node:test';
import assert from 'node:assert/strict';
import { create${ctx.pascal}, ${ctx.pascal} } from ${q(ctx.importPath)};
`;
}

function cronKind(raw) {
  const ctx = norm({ ...raw, kind: 'cron' });
  const P = ctx.pascal;
  const code = common(ctx, 'cron expression parsing, matching and next run calculation') + `
const MONTH_NAMES = { JAN: 1, FEB: 2, MAR: 3, APR: 4, MAY: 5, JUN: 6, JUL: 7, AUG: 8, SEP: 9, OCT: 10, NOV: 11, DEC: 12 };
const DAY_NAMES = { SUN: 0, MON: 1, TUE: 2, WED: 3, THU: 4, FRI: 5, SAT: 6 };
const FIELD_SPECS = [
  { key: 'minutes', label: 'minute', min: 0, max: 59, names: null },
  { key: 'hours', label: 'hour', min: 0, max: 23, names: null },
  { key: 'daysOfMonth', label: 'day of month', min: 1, max: 31, names: null },
  { key: 'months', label: 'month', min: 1, max: 12, names: MONTH_NAMES },
  { key: 'daysOfWeek', label: 'day of week', min: 0, max: 7, names: DAY_NAMES },
];
function fieldValue(token, spec, expression) {
  const upper = token.toUpperCase();
  if (spec.names && Object.prototype.hasOwnProperty.call(spec.names, upper)) {
    return spec.names[upper];
  }
  if (spec.names && upper.length > 3) {
    const short = upper.slice(0, 3);
    if (Object.prototype.hasOwnProperty.call(spec.names, short)) return spec.names[short];
  }
  if (!/^[0-9]+$/.test(token)) {
    throw new Error(MODULE_NAME + ': invalid ' + spec.label + ' value "' + token + '" in cron expression "' + expression + '"');
  }
  const value = Number(token);
  if (value < spec.min || value > spec.max) {
    throw new Error(MODULE_NAME + ': ' + spec.label + ' value ' + value + ' out of range ' + spec.min + '-' + spec.max + ' in cron expression "' + expression + '"');
  }
  return value;
}
function parseField(text, spec, expression) {
  const values = new Set();
  for (const part of text.split(',')) {
    if (part === '') throw new Error(MODULE_NAME + ': empty list item in ' + spec.label + ' field of cron expression "' + expression + '"');
    const slash = part.split('/');
    if (slash.length > 2) throw new Error(MODULE_NAME + ': invalid step in "' + part + '" for ' + spec.label);
    let step = 1;
    if (slash.length === 2) {
      if (!/^[0-9]+$/.test(slash[1]) || Number(slash[1]) < 1) {
        throw new Error(MODULE_NAME + ': step must be a positive integer in "' + part + '" for ' + spec.label);
      }
      step = Number(slash[1]);
    }
    const base = slash[0];
    let low;
    let high;
    if (base === '*') {
      low = spec.min;
      high = spec.max;
    } else if (base.indexOf('-') !== -1) {
      const bits = base.split('-');
      if (bits.length !== 2 || bits[0] === '' || bits[1] === '') {
        throw new Error(MODULE_NAME + ': invalid range "' + base + '" for ' + spec.label);
      }
      low = fieldValue(bits[0], spec, expression);
      high = fieldValue(bits[1], spec, expression);
      if (low > high) throw new Error(MODULE_NAME + ': range start exceeds end in "' + base + '" for ' + spec.label);
    } else {
      low = fieldValue(base, spec, expression);
      high = slash.length === 2 ? spec.max : low;
    }
    for (let value = low; value <= high; value += step) {
      values.add(spec.key === 'daysOfWeek' && value === 7 ? 0 : value);
    }
  }
  return Array.from(values).sort((a, b) => a - b);
}
export function parseCron(expression) {
  assertNonEmptyString(expression, 'cron expression');
  const trimmed = expression.trim().replace(/\\s+/g, ' ');
  const fields = trimmed.split(' ');
  if (fields.length !== 5) {
    throw new Error(MODULE_NAME + ': cron expression must have exactly 5 fields (minute hour day-of-month month day-of-week), got ' + fields.length + ' in "' + expression + '"');
  }
  const parsed = { expression: trimmed, fields: fields.slice(), name: MODULE_NAME, domain: MODULE_DOMAIN };
  FIELD_SPECS.forEach((spec, index) => {
    parsed[spec.key] = parseField(fields[index], spec, trimmed);
  });
  parsed.domRestricted = fields[2] !== '*' && fields[2] !== '*/1';
  parsed.dowRestricted = fields[4] !== '*' && fields[4] !== '*/1';
  return parsed;
}
function ensureParsed(expressionOrParsed) {
  if (typeof expressionOrParsed === 'string') return parseCron(expressionOrParsed);
  if (isPlainObject(expressionOrParsed) && Array.isArray(expressionOrParsed.minutes)) return expressionOrParsed;
  throw new TypeError(MODULE_NAME + ': expected a cron expression string or a parsed cron object');
}
function dayMatches(parsed, date) {
  const domHit = parsed.daysOfMonth.indexOf(date.getDate()) !== -1;
  const dowHit = parsed.daysOfWeek.indexOf(date.getDay()) !== -1;
  if (parsed.domRestricted && parsed.dowRestricted) return domHit || dowHit;
  if (parsed.domRestricted) return domHit;
  if (parsed.dowRestricted) return dowHit;
  return true;
}
export function matches(expressionOrParsed, date) {
  const parsed = ensureParsed(expressionOrParsed);
  const when = toDate(date, Date.now());
  if (Number.isNaN(when.getTime())) throw new TypeError(MODULE_NAME + ': matches needs a valid date');
  if (parsed.minutes.indexOf(when.getMinutes()) === -1) return false;
  if (parsed.hours.indexOf(when.getHours()) === -1) return false;
  if (parsed.months.indexOf(when.getMonth() + 1) === -1) return false;
  return dayMatches(parsed, when);
}
export const matchesCron = matches;
export function nextRun(expressionOrParsed, fromDate) {
  const parsed = ensureParsed(expressionOrParsed);
  const from = toDate(fromDate, Date.now());
  if (Number.isNaN(from.getTime())) throw new TypeError(MODULE_NAME + ': nextRun needs a valid from date');
  const cursor = new Date(from.getTime());
  cursor.setSeconds(0, 0);
  cursor.setMinutes(cursor.getMinutes() + 1);
  const limit = new Date(from.getTime());
  limit.setFullYear(limit.getFullYear() + 2);
  limit.setDate(limit.getDate() + 2);
  let guard = 0;
  while (cursor.getTime() <= limit.getTime()) {
    guard += 1;
    if (guard > 300000) break;
    if (parsed.months.indexOf(cursor.getMonth() + 1) === -1) {
      cursor.setDate(1);
      cursor.setHours(0, 0, 0, 0);
      cursor.setMonth(cursor.getMonth() + 1);
      continue;
    }
    if (!dayMatches(parsed, cursor)) {
      cursor.setDate(cursor.getDate() + 1);
      cursor.setHours(0, 0, 0, 0);
      continue;
    }
    if (parsed.hours.indexOf(cursor.getHours()) === -1) {
      cursor.setHours(cursor.getHours() + 1, 0, 0, 0);
      continue;
    }
    if (parsed.minutes.indexOf(cursor.getMinutes()) === -1) {
      cursor.setMinutes(cursor.getMinutes() + 1);
      continue;
    }
    return new Date(cursor.getTime());
  }
  throw new Error(MODULE_NAME + ': no run found within about 2 years for cron expression "' + parsed.expression + '"');
}
export function nextRuns(expressionOrParsed, fromDate, count) {
  const total = count === undefined ? 5 : count;
  if (!Number.isInteger(total) || total < 1 || total > 1000) {
    throw new TypeError(MODULE_NAME + ': nextRuns count must be an integer from 1 to 1000');
  }
  const out = [];
  let cursor = toDate(fromDate, Date.now());
  for (let i = 0; i < total; i += 1) {
    const next = nextRun(expressionOrParsed, cursor);
    out.push(next);
    cursor = next;
  }
  return out;
}
export function isValidCron(expression) {
  try {
    parseCron(expression);
    return true;
  } catch (error) {
    return false;
  }
}
export class ${P} {
  constructor(options) {
    const opts = options || {};
    this.name = MODULE_NAME;
    this.kind = MODULE_KIND;
    this.domain = MODULE_DOMAIN;
    this.features = ${ctx.camel}Info.features.slice();
    this.clock = pickClock(opts);
    this.defaultExpression = opts.expression || opts.cron || null;
    if (this.defaultExpression) parseCron(this.defaultExpression);
  }
  info() { return cloneValue(${ctx.camel}Info); }
  parseCron(expression) { return parseCron(expression || this.defaultExpression); }
  parse(expression) { return this.parseCron(expression); }
  matches(expressionOrParsed, date) {
    const expr = expressionOrParsed === undefined ? this.defaultExpression : expressionOrParsed;
    const when = date === undefined ? new Date(toTime(this.clock(), Date.now())) : date;
    return matches(expr, when);
  }
  nextRun(expressionOrParsed, fromDate) {
    let expr = expressionOrParsed;
    let from = fromDate;
    if (expr instanceof Date || typeof expr === 'number') { from = expr; expr = this.defaultExpression; }
    if (expr === undefined || expr === null) expr = this.defaultExpression;
    if (from === undefined) from = new Date(toTime(this.clock(), Date.now()));
    return nextRun(expr, from);
  }
  nextRuns(expressionOrParsed, fromDate, count) {
    return nextRuns(expressionOrParsed || this.defaultExpression, fromDate, count);
  }
  isValid(expression) { return isValidCron(expression || this.defaultExpression); }
  describe(expression) {
    const parsed = this.parseCron(expression);
    return MODULE_NAME + ' (' + MODULE_DOMAIN + ') cron "' + parsed.expression + '" minutes=' + parsed.minutes.join(',') + ' hours=' + parsed.hours.join(',');
  }
}
export function create${P}(options) {
  return new ${P}(options);
}
`;
  const test = testHeader(ctx) + `
test('${ctx.name} parses lists ranges steps and names', () => {
  const cron = create${P}();
  const parsed = cron.parseCron('*/15 9-17 * JAN-MAR MON,WED,FRI');
  assert.deepEqual(parsed.minutes, [0, 15, 30, 45]);
  assert.deepEqual(parsed.hours, [9, 10, 11, 12, 13, 14, 15, 16, 17]);
  assert.deepEqual(parsed.months, [1, 2, 3]);
  assert.deepEqual(parsed.daysOfWeek, [1, 3, 5]);
});
test('${ctx.name} matches a date and rejects a non matching date', () => {
  const cron = new ${P}();
  assert.equal(cron.matches('30 9 * * *', new Date(2026, 0, 5, 9, 30)), true);
  assert.equal(cron.matches('30 9 * * *', new Date(2026, 0, 5, 9, 31)), false);
  assert.equal(cron.matches('0 12 15 * *', new Date(2026, 5, 15, 12, 0)), true);
});
test('${ctx.name} uses OR when day of month and day of week are both restricted', () => {
  const cron = create${P}();
  const monday = new Date(2026, 0, 5, 0, 0);
  assert.equal(monday.getDay(), 1);
  assert.equal(cron.matches('0 0 20 * MON', monday), true);
  assert.equal(cron.matches('0 0 20 * MON', new Date(2026, 0, 20, 0, 0)), true);
  assert.equal(cron.matches('0 0 20 * MON', new Date(2026, 0, 6, 0, 0)), false);
});
test('${ctx.name} computes the next daily run', () => {
  const cron = create${P}();
  const next = cron.nextRun('30 9 * * *', new Date(2026, 0, 5, 9, 30));
  assert.deepEqual([next.getFullYear(), next.getMonth(), next.getDate(), next.getHours(), next.getMinutes()], [2026, 0, 6, 9, 30]);
  const sameDay = cron.nextRun('30 9 * * *', new Date(2026, 0, 5, 8, 0));
  assert.equal(sameDay.getDate(), 5);
});
test('${ctx.name} computes stepped and leap day next runs', () => {
  const cron = create${P}();
  const stepped = cron.nextRun('*/15 * * * *', new Date(2026, 0, 5, 10, 7));
  assert.equal(stepped.getMinutes(), 15);
  const leap = cron.nextRun('0 0 29 FEB *', new Date(2027, 0, 1, 0, 0));
  assert.deepEqual([leap.getFullYear(), leap.getMonth(), leap.getDate()], [2028, 1, 29]);
});
test('${ctx.name} rejects invalid expressions with a clear error', () => {
  const cron = create${P}();
  assert.throws(() => cron.parseCron('61 * * * *'), /out of range/);
  assert.throws(() => cron.parseCron('* * * *'), /exactly 5 fields/);
  assert.throws(() => cron.parseCron('*/0 * * * *'), /step/);
  assert.throws(() => cron.parseCron('* * * FOO *'), /invalid month/);
  assert.equal(cron.isValid('0 9 * * MON'), true);
  assert.equal(cron.isValid('nope'), false);
});
test('${ctx.name} nextRuns returns a sequence and info is exposed', () => {
  const cron = create${P}({ expression: '0 * * * *' });
  const runs = cron.nextRuns('0 * * * *', new Date(2026, 0, 5, 0, 0), 3);
  assert.deepEqual(runs.map((d) => d.getHours()), [1, 2, 3]);
  assert.equal(cron.info().name, ${q(ctx.name)});
  assert.equal(cron.info().domain, ${q(ctx.domain)});
  assert.ok(cron.describe().includes(${q(ctx.name)}));
});
test('${ctx.name} accepts day 7 as Sunday and name ranges', () => {
  const cron = create${P}();
  assert.deepEqual(cron.parseCron('0 0 * * 7').daysOfWeek, [0]);
  assert.deepEqual(cron.parseCron('0 0 * * MON-FRI').daysOfWeek, [1, 2, 3, 4, 5]);
  assert.deepEqual(cron.parseCron('0 0 * * SUN,SAT').daysOfWeek, [0, 6]);
});
`;
  return { code, test };
}

function queueKind(raw) {
  const ctx = norm({ ...raw, kind: 'queue' });
  const P = ctx.pascal;
  const code = common(ctx, 'priority queue with delay, acknowledgement, redelivery and dead letters') + `
export class ${P} {
  constructor(options) {
    const opts = options || {};
    this.name = MODULE_NAME;
    this.kind = MODULE_KIND;
    this.domain = MODULE_DOMAIN;
    this.features = ${ctx.camel}Info.features.slice();
    this.clock = pickClock(opts);
    this.maxAttempts = opts.maxAttempts === undefined ? 3 : opts.maxAttempts;
    if (!Number.isInteger(this.maxAttempts) || this.maxAttempts < 1) {
      throw new TypeError(MODULE_NAME + ': maxAttempts must be a positive integer');
    }
    this.items = new Map();
    this.dead = [];
    this.sequence = 0;
    this.counters = { enqueued: 0, dequeued: 0, acked: 0, nacked: 0, deadLettered: 0 };
  }
  info() { return cloneValue(${ctx.camel}Info); }
  nowMs(value) { return toTime(value, toTime(this.clock(), Date.now())); }
  enqueue(payload, options) {
    if (payload === undefined) throw new TypeError(MODULE_NAME + ': enqueue payload must not be undefined');
    const opts = options || {};
    const now = this.nowMs(opts.now);
    const priority = opts.priority === undefined ? 0 : assertFiniteNumber(opts.priority, 'priority');
    const delayMs = opts.delayMs === undefined ? 0 : assertFiniteNumber(opts.delayMs, 'delayMs');
    if (delayMs < 0) throw new TypeError(MODULE_NAME + ': delayMs must not be negative');
    const availableAt = opts.availableAt === undefined ? now + delayMs : toTime(opts.availableAt, now);
    this.sequence += 1;
    const id = opts.id === undefined ? MODULE_NAME + '-' + this.sequence : String(opts.id);
    if (this.items.has(id)) throw new Error(MODULE_NAME + ': duplicate queue id "' + id + '"');
    const item = {
      id: id,
      payload: cloneValue(payload),
      priority: priority,
      delayMs: delayMs,
      availableAt: availableAt,
      enqueuedAt: now,
      attempts: 0,
      sequence: this.sequence,
      status: 'pending',
      lastError: null,
    };
    this.items.set(id, item);
    this.counters.enqueued += 1;
    return id;
  }
  sortedPending(now) {
    const ready = [];
    for (const item of this.items.values()) {
      if (item.status === 'pending' && item.availableAt <= now) ready.push(item);
    }
    ready.sort((a, b) => (b.priority - a.priority) || (a.sequence - b.sequence));
    return ready;
  }
  peek(nowValue) {
    const now = this.nowMs(nowValue);
    const ready = this.sortedPending(now);
    return ready.length ? cloneValue(ready[0]) : null;
  }
  dequeue(nowValue) {
    const now = this.nowMs(nowValue);
    const ready = this.sortedPending(now);
    if (!ready.length) return null;
    const item = ready[0];
    item.status = 'inflight';
    item.attempts += 1;
    item.dequeuedAt = now;
    this.counters.dequeued += 1;
    return cloneValue(item);
  }
  ack(id) {
    const item = this.items.get(String(id));
    if (!item) return false;
    this.items.delete(item.id);
    this.counters.acked += 1;
    return true;
  }
  nack(id, options) {
    const opts = options || {};
    const item = this.items.get(String(id));
    if (!item) return false;
    const now = this.nowMs(opts.now);
    const delayMs = opts.delayMs === undefined ? 0 : assertFiniteNumber(opts.delayMs, 'delayMs');
    if (delayMs < 0) throw new TypeError(MODULE_NAME + ': delayMs must not be negative');
    item.lastError = opts.error === undefined ? item.lastError : errorMessage(opts.error);
    this.counters.nacked += 1;
    const limit = opts.maxAttempts === undefined ? this.maxAttempts : opts.maxAttempts;
    if (item.attempts >= limit) {
      item.status = 'dead';
      item.deadAt = now;
      this.items.delete(item.id);
      this.dead.push(item);
      this.counters.deadLettered += 1;
      return 'dead';
    }
    item.status = 'pending';
    item.availableAt = now + delayMs;
    return 'pending';
  }
  get(id) {
    const item = this.items.get(String(id));
    if (item) return cloneValue(item);
    const dead = this.dead.find((entry) => entry.id === String(id));
    return dead ? cloneValue(dead) : null;
  }
  remove(id) {
    const key = String(id);
    if (this.items.delete(key)) return true;
    const before = this.dead.length;
    this.dead = this.dead.filter((entry) => entry.id !== key);
    return this.dead.length !== before;
  }
  list(status) {
    const rows = Array.from(this.items.values());
    const filtered = status ? rows.filter((item) => item.status === status) : rows;
    return filtered.sort((a, b) => a.sequence - b.sequence).map(cloneValue);
  }
  deadLetters() { return this.dead.map(cloneValue); }
  get deadLetter() { return this.deadLetters(); }
  size() {
    let count = 0;
    for (const item of this.items.values()) if (item.status === 'pending') count += 1;
    return count;
  }
  get length() { return this.size(); }
  isEmpty(nowValue) { return this.peek(nowValue) === null; }
  clear() {
    this.items.clear();
    this.dead = [];
  }
  stats() {
    let pending = 0;
    let inflight = 0;
    let delayed = 0;
    const now = this.nowMs(undefined);
    for (const item of this.items.values()) {
      if (item.status === 'pending') {
        pending += 1;
        if (item.availableAt > now) delayed += 1;
      }
      if (item.status === 'inflight') inflight += 1;
    }
    return {
      name: MODULE_NAME,
      domain: MODULE_DOMAIN,
      pending: pending,
      inflight: inflight,
      delayed: delayed,
      dead: this.dead.length,
      size: pending,
      maxAttempts: this.maxAttempts,
      enqueued: this.counters.enqueued,
      dequeued: this.counters.dequeued,
      acked: this.counters.acked,
      nacked: this.counters.nacked,
      deadLettered: this.counters.deadLettered,
    };
  }
  snapshot() {
    return {
      name: MODULE_NAME,
      kind: MODULE_KIND,
      domain: MODULE_DOMAIN,
      maxAttempts: this.maxAttempts,
      sequence: this.sequence,
      counters: cloneValue(this.counters),
      items: Array.from(this.items.values()).map(cloneValue),
      dead: this.dead.map(cloneValue),
    };
  }
  restore(snapshot) {
    const data = typeof snapshot === 'string' ? JSON.parse(snapshot) : snapshot;
    if (!isPlainObject(data) || !Array.isArray(data.items)) {
      throw new TypeError(MODULE_NAME + ': restore needs a queue snapshot object or JSON string');
    }
    this.items = new Map();
    for (const item of data.items) {
      if (!isPlainObject(item) || item.id === undefined) throw new TypeError(MODULE_NAME + ': snapshot item is missing an id');
      this.items.set(String(item.id), cloneValue(item));
    }
    this.dead = Array.isArray(data.dead) ? data.dead.map(cloneValue) : [];
    this.sequence = Number.isInteger(data.sequence) ? data.sequence : this.items.size;
    if (Number.isInteger(data.maxAttempts) && data.maxAttempts > 0) this.maxAttempts = data.maxAttempts;
    if (isPlainObject(data.counters)) this.counters = Object.assign({}, this.counters, cloneValue(data.counters));
    return this;
  }
}
export function create${P}(options) {
  return new ${P}(options);
}
`;
  const test = testHeader(ctx) + `
test('${ctx.name} dequeues in FIFO order at equal priority', () => {
  const queue = create${P}({ now: () => 1000 });
  queue.enqueue('first');
  queue.enqueue('second');
  assert.equal(queue.dequeue(1000).payload, 'first');
  assert.equal(queue.dequeue(1000).payload, 'second');
  assert.equal(queue.dequeue(1000), null);
});
test('${ctx.name} respects priority then FIFO', () => {
  const queue = new ${P}({ now: () => 0 });
  queue.enqueue('low', { priority: 1 });
  queue.enqueue('high-a', { priority: 10 });
  queue.enqueue('high-b', { priority: 10 });
  assert.deepEqual([queue.dequeue(0).payload, queue.dequeue(0).payload, queue.dequeue(0).payload], ['high-a', 'high-b', 'low']);
});
test('${ctx.name} respects delay and peek does not consume', () => {
  const queue = create${P}({ now: () => 1000 });
  queue.enqueue('later', { delayMs: 500 });
  queue.enqueue('now');
  assert.equal(queue.peek(1000).payload, 'now');
  assert.equal(queue.size(), 2);
  assert.equal(queue.dequeue(1000).payload, 'now');
  assert.equal(queue.dequeue(1200), null);
  assert.equal(queue.dequeue(1500).payload, 'later');
});
test('${ctx.name} ack removes an inflight item', () => {
  const queue = create${P}({ now: () => 0 });
  const id = queue.enqueue({ job: 1 });
  const item = queue.dequeue(0);
  assert.equal(item.id, id);
  assert.equal(item.attempts, 1);
  assert.equal(queue.ack(id), true);
  assert.equal(queue.ack(id), false);
  assert.equal(queue.stats().acked, 1);
});
test('${ctx.name} nack redelivers with an attempt count', () => {
  const queue = create${P}({ now: () => 0, maxAttempts: 3 });
  const id = queue.enqueue('retry-me');
  assert.equal(queue.dequeue(0).attempts, 1);
  assert.equal(queue.nack(id, { now: 0 }), 'pending');
  assert.equal(queue.dequeue(0).attempts, 2);
  assert.equal(queue.nack(id, { now: 10, delayMs: 100 }), 'pending');
  assert.equal(queue.dequeue(50), null);
  assert.equal(queue.dequeue(110).attempts, 3);
});
test('${ctx.name} dead letters after max attempts', () => {
  const queue = create${P}({ now: () => 0, maxAttempts: 2 });
  const id = queue.enqueue('doomed');
  queue.dequeue(0);
  queue.nack(id, { now: 0, error: new Error('boom') });
  queue.dequeue(0);
  assert.equal(queue.nack(id, { now: 0 }), 'dead');
  assert.equal(queue.deadLetters().length, 1);
  assert.equal(queue.deadLetters()[0].payload, 'doomed');
  assert.equal(queue.stats().dead, 1);
  assert.equal(queue.size(), 0);
});
test('${ctx.name} snapshot and restore round trip', () => {
  const queue = create${P}({ now: () => 5 });
  queue.enqueue('a', { priority: 2 });
  queue.enqueue('b');
  const snap = JSON.stringify(queue.snapshot());
  const restored = create${P}({ now: () => 5 }).restore(snap);
  assert.equal(restored.size(), 2);
  assert.equal(restored.dequeue(5).payload, 'a');
  assert.equal(restored.info().name, ${q(ctx.name)});
});
test('${ctx.name} validates payloads and duplicate ids', () => {
  const queue = create${P}();
  assert.throws(() => queue.enqueue(undefined), /payload/);
  queue.enqueue('x', { id: 'fixed' });
  assert.throws(() => queue.enqueue('y', { id: 'fixed' }), /duplicate/);
  assert.throws(() => queue.enqueue('z', { delayMs: -1 }), /delayMs/);
});
`;
  return { code, test };
}

function topicHelpers(ctx) {
  return `
function splitTopic(value, label) {
  assertNonEmptyString(value, label);
  const parts = value.split('.');
  for (const part of parts) {
    if (part === '') throw new Error(MODULE_NAME + ': ' + label + ' "' + value + '" has an empty segment');
  }
  return parts;
}
export function validateTopic(topic) {
  const parts = splitTopic(topic, 'topic');
  for (const part of parts) {
    if (part === '*' || part === '#') {
      throw new Error(MODULE_NAME + ': topic "' + topic + '" must not contain wildcards');
    }
    if (part.indexOf('*') !== -1 || part.indexOf('#') !== -1) {
      throw new Error(MODULE_NAME + ': topic segment "' + part + '" must not contain wildcard characters');
    }
  }
  return true;
}
export function validatePattern(pattern) {
  const parts = splitTopic(pattern, 'pattern');
  parts.forEach((part, index) => {
    if (part === '#') {
      if (index !== parts.length - 1) throw new Error(MODULE_NAME + ': # wildcard must be the last segment in pattern "' + pattern + '"');
      return;
    }
    if (part === '*') return;
    if (part.indexOf('*') !== -1 || part.indexOf('#') !== -1) {
      throw new Error(MODULE_NAME + ': wildcard must be a whole segment in pattern "' + pattern + '"');
    }
  });
  return true;
}
export function matchTopic(pattern, topic) {
  validatePattern(pattern);
  validateTopic(topic);
  const wanted = pattern.split('.');
  const actual = topic.split('.');
  for (let i = 0; i < wanted.length; i += 1) {
    const part = wanted[i];
    if (part === '#') return true;
    if (i >= actual.length) return false;
    if (part === '*') continue;
    if (part !== actual[i]) return false;
  }
  return wanted.length === actual.length;
}
function patternSpecificity(pattern) {
  let score = 0;
  for (const part of pattern.split('.')) {
    if (part === '#') score += 1;
    else if (part === '*') score += 10;
    else score += 100;
  }
  return score;
}
`;
}

function brokerKind(raw) {
  const ctx = norm({ ...raw, kind: 'broker' });
  const P = ctx.pascal;
  const code = common(ctx, 'publish and subscribe broker with wildcard topic matching') + topicHelpers(ctx) + `
export class ${P} {
  constructor(options) {
    const opts = options || {};
    this.name = MODULE_NAME;
    this.kind = MODULE_KIND;
    this.domain = MODULE_DOMAIN;
    this.features = ${ctx.camel}Info.features.slice();
    this.clock = pickClock(opts);
    this.subscriptions = new Map();
    this.sequence = 0;
    this.counters = { published: 0, delivered: 0, errors: 0, subscribed: 0, unsubscribed: 0 };
    this.lastErrors = [];
    this.topicCounts = new Map();
  }
  info() { return cloneValue(${ctx.camel}Info); }
  subscribe(pattern, handler, options) {
    validatePattern(pattern);
    if (typeof handler !== 'function') throw new TypeError(MODULE_NAME + ': subscribe handler must be a function');
    const opts = options || {};
    this.sequence += 1;
    const id = opts.id === undefined ? MODULE_NAME + '-sub-' + this.sequence : String(opts.id);
    if (this.subscriptions.has(id)) throw new Error(MODULE_NAME + ': duplicate subscription id "' + id + '"');
    const sub = {
      id: id,
      pattern: pattern,
      handler: handler,
      once: Boolean(opts.once),
      createdAt: toTime(opts.now, toTime(this.clock(), Date.now())),
      deliveries: 0,
      errors: 0,
      sequence: this.sequence,
    };
    this.subscriptions.set(id, sub);
    this.counters.subscribed += 1;
    return id;
  }
  once(pattern, handler) { return this.subscribe(pattern, handler, { once: true }); }
  unsubscribe(id) {
    const removed = this.subscriptions.delete(String(id));
    if (removed) this.counters.unsubscribed += 1;
    return removed;
  }
  matchingSubscriptions(topic) {
    validateTopic(topic);
    const rows = [];
    for (const sub of this.subscriptions.values()) {
      if (matchTopic(sub.pattern, topic)) rows.push(sub);
    }
    rows.sort((a, b) => a.sequence - b.sequence);
    return rows;
  }
  publish(topic, message, options) {
    validateTopic(topic);
    const opts = options || {};
    const publishedAt = toTime(opts.now, toTime(this.clock(), Date.now()));
    const targets = this.matchingSubscriptions(topic);
    this.counters.published += 1;
    this.topicCounts.set(topic, (this.topicCounts.get(topic) || 0) + 1);
    let delivered = 0;
    for (const sub of targets) {
      if (!this.subscriptions.has(sub.id)) continue;
      const envelope = {
        topic: topic,
        pattern: sub.pattern,
        subscriptionId: sub.id,
        publishedAt: publishedAt,
        name: MODULE_NAME,
        domain: MODULE_DOMAIN,
      };
      try {
        sub.handler(cloneValue(message), envelope);
        sub.deliveries += 1;
        delivered += 1;
        this.counters.delivered += 1;
      } catch (error) {
        sub.errors += 1;
        this.counters.errors += 1;
        this.lastErrors.push({ topic: topic, pattern: sub.pattern, subscriptionId: sub.id, message: errorMessage(error), at: publishedAt });
        if (this.lastErrors.length > 50) this.lastErrors.shift();
      } finally {
        if (sub.once) this.subscriptions.delete(sub.id);
      }
    }
    return delivered;
  }
  async publishAsync(topic, message, options) {
    validateTopic(topic);
    const opts = options || {};
    const publishedAt = toTime(opts.now, toTime(this.clock(), Date.now()));
    const targets = this.matchingSubscriptions(topic);
    this.counters.published += 1;
    this.topicCounts.set(topic, (this.topicCounts.get(topic) || 0) + 1);
    let delivered = 0;
    for (const sub of targets) {
      try {
        await sub.handler(cloneValue(message), { topic: topic, pattern: sub.pattern, subscriptionId: sub.id, publishedAt: publishedAt, name: MODULE_NAME, domain: MODULE_DOMAIN });
        sub.deliveries += 1;
        delivered += 1;
        this.counters.delivered += 1;
      } catch (error) {
        sub.errors += 1;
        this.counters.errors += 1;
        this.lastErrors.push({ topic: topic, pattern: sub.pattern, subscriptionId: sub.id, message: errorMessage(error), at: publishedAt });
      } finally {
        if (sub.once) this.subscriptions.delete(sub.id);
      }
    }
    return delivered;
  }
  listSubscriptions() {
    return Array.from(this.subscriptions.values())
      .sort((a, b) => a.sequence - b.sequence)
      .map((sub) => ({
        id: sub.id,
        pattern: sub.pattern,
        once: sub.once,
        createdAt: sub.createdAt,
        deliveries: sub.deliveries,
        errors: sub.errors,
      }));
  }
  subscriberCount(topic) {
    if (topic === undefined) return this.subscriptions.size;
    return this.matchingSubscriptions(topic).length;
  }
  hasSubscription(id) { return this.subscriptions.has(String(id)); }
  clear() {
    this.subscriptions.clear();
    this.lastErrors = [];
  }
  stats() {
    const topics = {};
    for (const entry of this.topicCounts.entries()) topics[entry[0]] = entry[1];
    return {
      name: MODULE_NAME,
      domain: MODULE_DOMAIN,
      subscriptions: this.subscriptions.size,
      published: this.counters.published,
      delivered: this.counters.delivered,
      errors: this.counters.errors,
      subscribed: this.counters.subscribed,
      unsubscribed: this.counters.unsubscribed,
      topics: topics,
      lastErrors: cloneValue(this.lastErrors),
    };
  }
}
export function create${P}(options) {
  return new ${P}(options);
}
`;
  const test = testHeader(ctx) + `
test('${ctx.name} delivers exact topic messages', () => {
  const broker = create${P}({ now: () => 42 });
  const seen = [];
  broker.subscribe('orders.created', (message, envelope) => seen.push([message, envelope.topic, envelope.publishedAt]));
  assert.equal(broker.publish('orders.created', { id: 1 }), 1);
  assert.equal(broker.publish('orders.shipped', { id: 2 }), 0);
  assert.deepEqual(seen, [[{ id: 1 }, 'orders.created', 42]]);
});
test('${ctx.name} star wildcard matches exactly one segment', () => {
  const broker = new ${P}();
  const seen = [];
  broker.subscribe('orders.*', (m) => seen.push(m));
  assert.equal(broker.publish('orders.created', 'a'), 1);
  assert.equal(broker.publish('orders.created.today', 'b'), 0);
  assert.equal(broker.publish('orders', 'c'), 0);
  assert.deepEqual(seen, ['a']);
});
test('${ctx.name} hash wildcard matches the rest including zero segments', () => {
  const broker = create${P}();
  const seen = [];
  broker.subscribe('orders.#', (m) => seen.push(m));
  broker.publish('orders', 'root');
  broker.publish('orders.created.today', 'deep');
  broker.publish('users.created', 'other');
  assert.deepEqual(seen, ['root', 'deep']);
});
test('${ctx.name} unsubscribe stops delivery', () => {
  const broker = create${P}();
  const seen = [];
  const id = broker.subscribe('news.#', (m) => seen.push(m));
  broker.publish('news.tech', 1);
  assert.equal(broker.unsubscribe(id), true);
  assert.equal(broker.unsubscribe(id), false);
  assert.equal(broker.publish('news.tech', 2), 0);
  assert.deepEqual(seen, [1]);
});
test('${ctx.name} handler errors are collected and not thrown', () => {
  const broker = create${P}();
  const seen = [];
  broker.subscribe('jobs.#', () => { throw new Error('handler broke'); });
  broker.subscribe('jobs.#', (m) => seen.push(m));
  assert.equal(broker.publish('jobs.run', 'go'), 1);
  assert.deepEqual(seen, ['go']);
  assert.equal(broker.stats().errors, 1);
  assert.equal(broker.stats().lastErrors[0].message, 'handler broke');
});
test('${ctx.name} validates patterns topics and handlers', () => {
  const broker = create${P}();
  assert.throws(() => broker.subscribe('a.#.b', () => {}), /last segment/);
  assert.throws(() => broker.subscribe('a..b', () => {}), /empty segment/);
  assert.throws(() => broker.subscribe('a.b', 'nope'), /handler/);
  assert.throws(() => broker.publish('a.*', 1), /wildcards/);
  assert.throws(() => broker.publish('', 1), /non-empty/);
});
test('${ctx.name} once subscriptions and listing work', () => {
  const broker = create${P}();
  const seen = [];
  broker.once('ping', (m) => seen.push(m));
  broker.subscribe('ping', () => {});
  assert.equal(broker.listSubscriptions().length, 2);
  assert.equal(broker.publish('ping', 'one'), 2);
  assert.equal(broker.publish('ping', 'two'), 1);
  assert.deepEqual(seen, ['one']);
  assert.equal(broker.subscriberCount('ping'), 1);
});
test('${ctx.name} stats track published delivered and topics', async () => {
  const broker = create${P}();
  broker.subscribe('a.#', async () => {});
  assert.equal(await broker.publishAsync('a.b', 1), 1);
  broker.publish('a.c', 2);
  const stats = broker.stats();
  assert.equal(stats.published, 2);
  assert.equal(stats.delivered, 2);
  assert.equal(stats.topics['a.b'], 1);
  assert.equal(broker.info().name, ${q(ctx.name)});
});
`;
  return { code, test };
}

function topicsKind(raw) {
  const ctx = norm({ ...raw, kind: 'topics' });
  const P = ctx.pascal;
  const code = common(ctx, 'topic pattern registry with wildcard matching and segment statistics') + topicHelpers(ctx) + `
export class ${P} {
  constructor(options) {
    const opts = options || {};
    this.name = MODULE_NAME;
    this.kind = MODULE_KIND;
    this.domain = MODULE_DOMAIN;
    this.features = ${ctx.camel}Info.features.slice();
    this.clock = pickClock(opts);
    this.patterns = new Map();
    this.counters = { added: 0, removed: 0, matched: 0, checked: 0 };
    if (Array.isArray(opts.patterns)) {
      for (const pattern of opts.patterns) this.addPattern(pattern);
    }
  }
  info() { return cloneValue(${ctx.camel}Info); }
  matchTopic(pattern, topic) { return matchTopic(pattern, topic); }
  matches(pattern, topic) { return matchTopic(pattern, topic); }
  validatePattern(pattern) { return validatePattern(pattern); }
  validateTopic(topic) { return validateTopic(topic); }
  isValidPattern(pattern) {
    try { validatePattern(pattern); return true; } catch (error) { return false; }
  }
  isValidTopic(topic) {
    try { validateTopic(topic); return true; } catch (error) { return false; }
  }
  addPattern(pattern, metadata) {
    validatePattern(pattern);
    const existing = this.patterns.get(pattern);
    const entry = {
      pattern: pattern,
      metadata: metadata === undefined ? (existing ? existing.metadata : null) : cloneValue(metadata),
      addedAt: existing ? existing.addedAt : toTime(this.clock(), Date.now()),
      hits: existing ? existing.hits : 0,
      segments: pattern.split('.').length,
      specificity: patternSpecificity(pattern),
    };
    this.patterns.set(pattern, entry);
    if (!existing) this.counters.added += 1;
    return pattern;
  }
  add(pattern, metadata) { return this.addPattern(pattern, metadata); }
  removePattern(pattern) {
    const removed = this.patterns.delete(pattern);
    if (removed) this.counters.removed += 1;
    return removed;
  }
  remove(pattern) { return this.removePattern(pattern); }
  hasPattern(pattern) { return this.patterns.has(pattern); }
  listPatterns() {
    return Array.from(this.patterns.keys()).sort(compareText);
  }
  entries() {
    return Array.from(this.patterns.values())
      .sort((a, b) => compareText(a.pattern, b.pattern))
      .map(cloneValue);
  }
  matching(topic) {
    validateTopic(topic);
    this.counters.checked += 1;
    const hits = [];
    for (const entry of this.patterns.values()) {
      if (matchTopic(entry.pattern, topic)) {
        entry.hits += 1;
        hits.push(entry);
      }
    }
    if (hits.length) this.counters.matched += 1;
    hits.sort((a, b) => (b.specificity - a.specificity) || compareText(a.pattern, b.pattern));
    return hits.map((entry) => entry.pattern);
  }
  matchesAny(topic) { return this.matching(topic).length > 0; }
  explain(topic) {
    validateTopic(topic);
    const actual = topic.split('.');
    return this.entries().map((entry) => ({
      pattern: entry.pattern,
      topic: topic,
      matched: matchTopic(entry.pattern, topic),
      specificity: entry.specificity,
      patternSegments: entry.pattern.split('.'),
      topicSegments: actual.slice(),
    })).sort((a, b) => Number(b.matched) - Number(a.matched) || b.specificity - a.specificity);
  }
  segmentStats() {
    let segments = 0;
    let stars = 0;
    let hashes = 0;
    let literals = 0;
    const bySegmentCount = {};
    const literalCounts = new Map();
    for (const pattern of this.patterns.keys()) {
      const parts = pattern.split('.');
      segments += parts.length;
      bySegmentCount[parts.length] = (bySegmentCount[parts.length] || 0) + 1;
      for (const part of parts) {
        if (part === '*') stars += 1;
        else if (part === '#') hashes += 1;
        else {
          literals += 1;
          literalCounts.set(part, (literalCounts.get(part) || 0) + 1);
        }
      }
    }
    const topSegments = Array.from(literalCounts.entries())
      .map((pair) => ({ segment: pair[0], count: pair[1] }))
      .sort((a, b) => (b.count - a.count) || compareText(a.segment, b.segment))
      .slice(0, 10);
    return {
      name: MODULE_NAME,
      domain: MODULE_DOMAIN,
      patterns: this.patterns.size,
      segments: segments,
      literals: literals,
      stars: stars,
      hashes: hashes,
      wildcards: stars + hashes,
      averageSegments: this.patterns.size ? segments / this.patterns.size : 0,
      bySegmentCount: bySegmentCount,
      topSegments: topSegments,
    };
  }
  stats() {
    const base = this.segmentStats();
    base.added = this.counters.added;
    base.removed = this.counters.removed;
    base.checked = this.counters.checked;
    base.matched = this.counters.matched;
    return base;
  }
  clear() { this.patterns.clear(); }
  get size() { return this.patterns.size; }
  count() { return this.patterns.size; }
  snapshot() {
    return { name: MODULE_NAME, domain: MODULE_DOMAIN, patterns: this.entries() };
  }
  restore(snapshot) {
    const data = typeof snapshot === 'string' ? JSON.parse(snapshot) : snapshot;
    if (!isPlainObject(data) || !Array.isArray(data.patterns)) {
      throw new TypeError(MODULE_NAME + ': restore needs a topics snapshot');
    }
    this.clear();
    for (const entry of data.patterns) {
      if (typeof entry === 'string') this.addPattern(entry);
      else this.addPattern(entry.pattern, entry.metadata);
    }
    return this;
  }
}
export function create${P}(options) {
  return new ${P}(options);
}
`;
  const test = testHeader(ctx) + `
test('${ctx.name} matchTopic handles exact star and hash', () => {
  const topics = create${P}();
  assert.equal(topics.matchTopic('orders.created', 'orders.created'), true);
  assert.equal(topics.matchTopic('orders.*', 'orders.created'), true);
  assert.equal(topics.matchTopic('orders.*', 'orders.created.today'), false);
  assert.equal(topics.matchTopic('orders.#', 'orders.created.today'), true);
  assert.equal(topics.matchTopic('orders.#', 'orders'), true);
  assert.equal(topics.matchTopic('#', 'anything.at.all'), true);
});
test('${ctx.name} add list and remove patterns', () => {
  const topics = new ${P}();
  topics.addPattern('orders.#');
  topics.addPattern('orders.created');
  topics.addPattern('orders.created');
  assert.deepEqual(topics.listPatterns(), ['orders.#', 'orders.created']);
  assert.equal(topics.hasPattern('orders.#'), true);
  assert.equal(topics.removePattern('orders.#'), true);
  assert.equal(topics.removePattern('orders.#'), false);
  assert.deepEqual(topics.listPatterns(), ['orders.created']);
});
test('${ctx.name} matching returns most specific patterns first', () => {
  const topics = create${P}({ patterns: ['orders.#', 'orders.*', 'orders.created', 'users.#'] });
  assert.deepEqual(topics.matching('orders.created'), ['orders.created', 'orders.*', 'orders.#']);
  assert.deepEqual(topics.matching('users.new'), ['users.#']);
  assert.deepEqual(topics.matching('billing.new'), []);
});
test('${ctx.name} validates patterns and topics', () => {
  const topics = create${P}();
  assert.equal(topics.validatePattern('a.*.c'), true);
  assert.equal(topics.validateTopic('a.b.c'), true);
  assert.throws(() => topics.addPattern('a.#.c'), /last segment/);
  assert.throws(() => topics.addPattern('a.b*'), /whole segment/);
  assert.throws(() => topics.matching('a.*'), /wildcards/);
  assert.equal(topics.isValidPattern('a..b'), false);
  assert.equal(topics.isValidTopic('a.b'), true);
});
test('${ctx.name} segment stats count literals and wildcards', () => {
  const topics = create${P}({ patterns: ['orders.created', 'orders.*', 'users.#'] });
  const stats = topics.segmentStats();
  assert.equal(stats.patterns, 3);
  assert.equal(stats.segments, 6);
  assert.equal(stats.stars, 1);
  assert.equal(stats.hashes, 1);
  assert.equal(stats.literals, 4);
  assert.equal(stats.topSegments[0].segment, 'orders');
  assert.equal(stats.topSegments[0].count, 2);
});
test('${ctx.name} metadata entries and explain work', () => {
  const topics = create${P}({ now: () => 7 });
  topics.addPattern('orders.#', { owner: 'ops' });
  const entries = topics.entries();
  assert.equal(entries[0].metadata.owner, 'ops');
  assert.equal(entries[0].addedAt, 7);
  const explained = topics.explain('orders.created');
  assert.equal(explained[0].matched, true);
  assert.deepEqual(explained[0].topicSegments, ['orders', 'created']);
});
test('${ctx.name} snapshot restore and stats', () => {
  const topics = create${P}({ patterns: ['a.b', 'a.#'] });
  topics.matching('a.b');
  const restored = create${P}().restore(JSON.stringify(topics.snapshot()));
  assert.deepEqual(restored.listPatterns(), ['a.#', 'a.b']);
  assert.equal(topics.stats().checked, 1);
  assert.equal(topics.stats().matched, 1);
  assert.equal(topics.info().domain, ${q(ctx.domain)});
});
`;
  return { code, test };
}

function storeKind(raw) {
  const ctx = norm({ ...raw, kind: 'store' });
  const P = ctx.pascal;
  const code = common(ctx, 'in-memory record store with indexes, queries, snapshots and transactions') + `
function indexKey(value) {
  if (value === null) return 'null:';
  return typeof value + ':' + String(value);
}
function valuesEqual(a, b) {
  if (Object.is(a, b)) return true;
  if (a instanceof Date && b instanceof Date) return a.getTime() === b.getTime();
  if (Array.isArray(a) && Array.isArray(b)) {
    return a.length === b.length && a.every((item, index) => valuesEqual(item, b[index]));
  }
  if (isPlainObject(a) && isPlainObject(b)) {
    const aKeys = Object.keys(a);
    const bKeys = Object.keys(b);
    return aKeys.length === bKeys.length && aKeys.every((key) => valuesEqual(a[key], b[key]));
  }
  return false;
}
export class ${P} {
  constructor(options) {
    const opts = options || {};
    this.name = MODULE_NAME;
    this.kind = MODULE_KIND;
    this.domain = MODULE_DOMAIN;
    this.features = ${ctx.camel}Info.features.slice();
    this.clock = pickClock(opts);
    this.fs = opts.fs || null;
    this.path = opts.path || opts.filePath || null;
    this.requiredFields = Array.isArray(opts.requiredFields) ? opts.requiredFields.slice() : [];
    this.validator = typeof opts.validator === 'function' ? opts.validator : null;
    this.records = new Map();
    this.indexes = new Map();
    this.counters = { puts: 0, gets: 0, deletes: 0, queries: 0, transactions: 0, rollbacks: 0 };
    if (Array.isArray(opts.records)) {
      for (const record of opts.records) this.put(record);
    }
    if (Array.isArray(opts.indexes)) {
      for (const field of opts.indexes) this.indexBy(field);
    }
  }
  info() { return cloneValue(${ctx.camel}Info); }
  validateRecord(record) {
    if (!isPlainObject(record)) throw new TypeError(MODULE_NAME + ': record must be a plain object');
    for (const field of this.requiredFields) {
      if (record[field] === undefined || record[field] === null || record[field] === '') {
        throw new TypeError(MODULE_NAME + ': record is missing required field "' + field + '"');
      }
    }
    if (this.validator) {
      const verdict = this.validator(cloneValue(record));
      if (verdict === false) throw new TypeError(MODULE_NAME + ': record failed validation for ' + MODULE_DOMAIN);
      if (typeof verdict === 'string') throw new TypeError(MODULE_NAME + ': ' + verdict);
    }
    return true;
  }
  normalizeId(id) {
    if (typeof id !== 'string' && typeof id !== 'number') {
      throw new TypeError(MODULE_NAME + ': record id must be a string or number');
    }
    if (String(id).trim() === '') throw new TypeError(MODULE_NAME + ': record id must not be empty');
    return String(id);
  }
  addToIndexes(id, record) {
    for (const pair of this.indexes.entries()) {
      const field = pair[0];
      const index = pair[1];
      if (record[field] === undefined) continue;
      const key = indexKey(record[field]);
      if (!index.has(key)) index.set(key, new Set());
      index.get(key).add(id);
    }
  }
  removeFromIndexes(id, record) {
    for (const pair of this.indexes.entries()) {
      const field = pair[0];
      const index = pair[1];
      if (!record || record[field] === undefined) continue;
      const key = indexKey(record[field]);
      const bucket = index.get(key);
      if (bucket) {
        bucket.delete(id);
        if (bucket.size === 0) index.delete(key);
      }
    }
  }
  rebuildIndexes() {
    const fields = Array.from(this.indexes.keys());
    this.indexes = new Map();
    for (const field of fields) this.indexBy(field);
  }
  put(idOrRecord, maybeRecord) {
    let id;
    let record;
    if (maybeRecord === undefined) {
      record = idOrRecord;
      if (!isPlainObject(record) || record.id === undefined) {
        throw new TypeError(MODULE_NAME + ': put(record) needs a record with an id, or use put(id, record)');
      }
      id = this.normalizeId(record.id);
    } else {
      id = this.normalizeId(idOrRecord);
      record = maybeRecord;
    }
    this.validateRecord(record);
    const stored = cloneValue(record);
    stored.id = id;
    const previous = this.records.get(id);
    if (previous) this.removeFromIndexes(id, previous);
    this.records.set(id, stored);
    this.addToIndexes(id, stored);
    this.counters.puts += 1;
    return cloneValue(stored);
  }
  upsert(idOrRecord, maybeRecord) { return this.put(idOrRecord, maybeRecord); }
  update(id, patch) {
    const key = this.normalizeId(id);
    const current = this.records.get(key);
    if (!current) throw new Error(MODULE_NAME + ': cannot update missing record "' + key + '"');
    if (!isPlainObject(patch)) throw new TypeError(MODULE_NAME + ': update patch must be a plain object');
    return this.put(key, Object.assign({}, cloneValue(current), cloneValue(patch), { id: key }));
  }
  get(id) {
    this.counters.gets += 1;
    const record = this.records.get(this.normalizeId(id));
    return record ? cloneValue(record) : undefined;
  }
  has(id) { return this.records.has(this.normalizeId(id)); }
  delete(id) {
    const key = this.normalizeId(id);
    const record = this.records.get(key);
    if (!record) return false;
    this.removeFromIndexes(key, record);
    this.records.delete(key);
    this.counters.deletes += 1;
    return true;
  }
  remove(id) { return this.delete(id); }
  list() {
    return Array.from(this.records.values())
      .sort((a, b) => compareText(String(a.id), String(b.id)))
      .map(cloneValue);
  }
  all() { return this.list(); }
  ids() { return this.list().map((record) => record.id); }
  query(criteria) {
    this.counters.queries += 1;
    const rows = this.list();
    if (criteria === undefined || criteria === null) return rows;
    if (typeof criteria === 'function') {
      return rows.filter((record) => criteria(cloneValue(record), record.id));
    }
    if (isPlainObject(criteria)) {
      const fields = Object.keys(criteria);
      return rows.filter((record) => fields.every((field) => valuesEqual(record[field], criteria[field])));
    }
    throw new TypeError(MODULE_NAME + ': query needs a predicate function or a field match object');
  }
  find(criteria) {
    const rows = this.query(criteria);
    return rows.length ? rows[0] : undefined;
  }
  indexBy(field) {
    assertNonEmptyString(field, 'index field');
    const index = new Map();
    this.indexes.set(field, index);
    for (const pair of this.records.entries()) {
      const record = pair[1];
      if (record[field] === undefined) continue;
      const key = indexKey(record[field]);
      if (!index.has(key)) index.set(key, new Set());
      index.get(key).add(pair[0]);
    }
    return field;
  }
  findBy(field, value) {
    assertNonEmptyString(field, 'index field');
    if (!this.indexes.has(field)) this.indexBy(field);
    const bucket = this.indexes.get(field).get(indexKey(value));
    if (!bucket) return [];
    return Array.from(bucket)
      .sort(compareText)
      .map((id) => cloneValue(this.records.get(id)))
      .filter(Boolean);
  }
  clear() {
    this.records.clear();
    for (const index of this.indexes.values()) index.clear();
  }
  get size() { return this.records.size; }
  count() { return this.records.size; }
  snapshot() {
    return {
      name: MODULE_NAME,
      kind: MODULE_KIND,
      domain: MODULE_DOMAIN,
      savedAt: toTime(this.clock(), Date.now()),
      indexes: Array.from(this.indexes.keys()),
      records: this.list(),
    };
  }
  restore(snapshot) {
    const data = typeof snapshot === 'string' ? JSON.parse(snapshot) : snapshot;
    if (!isPlainObject(data) || !Array.isArray(data.records)) {
      throw new TypeError(MODULE_NAME + ': restore needs a store snapshot object or JSON string');
    }
    const fields = Array.isArray(data.indexes) ? data.indexes.slice() : Array.from(this.indexes.keys());
    this.records = new Map();
    this.indexes = new Map();
    for (const field of fields) this.indexes.set(field, new Map());
    for (const record of data.records) this.put(record);
    return this;
  }
  transaction(fn) {
    if (typeof fn !== 'function') throw new TypeError(MODULE_NAME + ': transaction needs a function');
    const before = this.snapshot();
    const countersBefore = cloneValue(this.counters);
    this.counters.transactions += 1;
    try {
      const result = fn(this);
      if (result && typeof result.then === 'function') {
        return result.catch((error) => {
          this.restore(before);
          this.counters = countersBefore;
          this.counters.transactions += 1;
          this.counters.rollbacks += 1;
          throw error;
        });
      }
      return result;
    } catch (error) {
      this.restore(before);
      this.counters = countersBefore;
      this.counters.transactions += 1;
      this.counters.rollbacks += 1;
      throw error;
    }
  }
  save(pathOverride) {
    const target = pathOverride || this.path;
    if (!this.fs || !target) return false;
    const text = JSON.stringify(this.snapshot(), null, 2);
    if (typeof this.fs.writeFileSync === 'function') this.fs.writeFileSync(target, text);
    else if (typeof this.fs.writeFile === 'function') this.fs.writeFile(target, text, () => {});
    else throw new TypeError(MODULE_NAME + ': injected fs needs writeFileSync or writeFile');
    return true;
  }
  load(pathOverride) {
    const target = pathOverride || this.path;
    if (!this.fs || !target) return false;
    if (typeof this.fs.readFileSync !== 'function') throw new TypeError(MODULE_NAME + ': injected fs needs readFileSync');
    this.restore(String(this.fs.readFileSync(target, 'utf8')));
    return true;
  }
  stats() {
    const indexSizes = {};
    for (const pair of this.indexes.entries()) indexSizes[pair[0]] = pair[1].size;
    return {
      name: MODULE_NAME,
      domain: MODULE_DOMAIN,
      records: this.records.size,
      indexes: Array.from(this.indexes.keys()),
      indexSizes: indexSizes,
      puts: this.counters.puts,
      gets: this.counters.gets,
      deletes: this.counters.deletes,
      queries: this.counters.queries,
      transactions: this.counters.transactions,
      rollbacks: this.counters.rollbacks,
    };
  }
}
export function create${P}(options) {
  return new ${P}(options);
}
`;
  const test = testHeader(ctx) + `
test('${ctx.name} put get list and delete records', () => {
  const store = create${P}();
  store.put('b', { name: 'Bee' });
  store.put({ id: 'a', name: 'Ay' });
  assert.equal(store.get('a').name, 'Ay');
  assert.deepEqual(store.ids(), ['a', 'b']);
  assert.equal(store.size, 2);
  assert.equal(store.delete('a'), true);
  assert.equal(store.get('a'), undefined);
  assert.equal(store.delete('a'), false);
});
test('${ctx.name} stored records are copies not references', () => {
  const store = new ${P}();
  const record = { id: 'x', tags: ['one'] };
  store.put(record);
  record.tags.push('two');
  const fetched = store.get('x');
  fetched.tags.push('three');
  assert.deepEqual(store.get('x').tags, ['one']);
});
test('${ctx.name} query supports predicates and field matches', () => {
  const store = create${P}();
  store.put('1', { city: 'Winnipeg', score: 10 });
  store.put('2', { city: 'Winnipeg', score: 3 });
  store.put('3', { city: 'Brandon', score: 9 });
  assert.deepEqual(store.query({ city: 'Winnipeg' }).map((r) => r.id), ['1', '2']);
  assert.deepEqual(store.query((r) => r.score >= 9).map((r) => r.id), ['1', '3']);
  assert.equal(store.find({ city: 'Brandon' }).id, '3');
});
test('${ctx.name} indexBy and findBy stay current after updates and deletes', () => {
  const store = create${P}();
  store.indexBy('city');
  store.put('1', { city: 'Winnipeg' });
  store.put('2', { city: 'Brandon' });
  assert.deepEqual(store.findBy('city', 'Winnipeg').map((r) => r.id), ['1']);
  store.update('1', { city: 'Brandon' });
  assert.deepEqual(store.findBy('city', 'Winnipeg'), []);
  assert.deepEqual(store.findBy('city', 'Brandon').map((r) => r.id), ['1', '2']);
  store.delete('2');
  assert.deepEqual(store.findBy('city', 'Brandon').map((r) => r.id), ['1']);
});
test('${ctx.name} snapshot and restore round trip through JSON', () => {
  const store = create${P}({ now: () => 99 });
  store.indexBy('kind');
  store.put('a', { kind: 'tool' });
  const restored = create${P}().restore(JSON.stringify(store.snapshot()));
  assert.equal(restored.get('a').kind, 'tool');
  assert.deepEqual(restored.findBy('kind', 'tool').map((r) => r.id), ['a']);
  assert.equal(restored.info().name, ${q(ctx.name)});
});
test('${ctx.name} transaction rolls back on throw and commits otherwise', () => {
  const store = create${P}();
  store.put('keep', { value: 1 });
  assert.throws(() => store.transaction((tx) => {
    tx.put('temp', { value: 2 });
    tx.delete('keep');
    throw new Error('abort');
  }), /abort/);
  assert.equal(store.has('keep'), true);
  assert.equal(store.has('temp'), false);
  const result = store.transaction((tx) => { tx.put('done', { value: 3 }); return 'ok'; });
  assert.equal(result, 'ok');
  assert.equal(store.has('done'), true);
  assert.equal(store.stats().rollbacks, 1);
});
test('${ctx.name} validates records and required fields', () => {
  const store = create${P}({ requiredFields: ['name'] });
  assert.throws(() => store.put('x', {}), /required field/);
  assert.throws(() => store.put('x', 'nope'), /plain object/);
  assert.throws(() => store.put({ name: 'no id' }), /with an id/);
  store.put('x', { name: 'Fine' });
  assert.equal(store.get('x').name, 'Fine');
});
test('${ctx.name} injected fs save and load work in memory', () => {
  const files = new Map();
  const fakeFs = {
    writeFileSync: (path, text) => files.set(path, text),
    readFileSync: (path) => files.get(path),
  };
  const store = create${P}({ fs: fakeFs, path: 'data.json', now: () => 1 });
  store.put('a', { value: 1 });
  assert.equal(store.save(), true);
  const loaded = create${P}({ fs: fakeFs, path: 'data.json' });
  assert.equal(loaded.load(), true);
  assert.equal(loaded.get('a').value, 1);
  assert.equal(create${P}().save(), false);
});
`;
  return { code, test };
}

function schedulerKind(raw) {
  const ctx = norm({ ...raw, kind: 'scheduler' });
  const P = ctx.pascal;
  const code = common(ctx, 'job scheduler with interval and simplified cron jobs') + `
const CRON_SPECS = [
  { label: 'minute', min: 0, max: 59 },
  { label: 'hour', min: 0, max: 23 },
  { label: 'day of month', min: 1, max: 31 },
  { label: 'month', min: 1, max: 12 },
  { label: 'day of week', min: 0, max: 7 },
];
function parseCronField(text, spec, expression) {
  const values = new Set();
  for (const part of text.split(',')) {
    if (part === '') throw new Error(MODULE_NAME + ': empty list item in cron expression "' + expression + '"');
    const slash = part.split('/');
    if (slash.length > 2) throw new Error(MODULE_NAME + ': invalid cron step "' + part + '"');
    let step = 1;
    if (slash.length === 2) {
      if (!/^[0-9]+$/.test(slash[1]) || Number(slash[1]) < 1) throw new Error(MODULE_NAME + ': cron step must be a positive integer in "' + part + '"');
      step = Number(slash[1]);
    }
    let low;
    let high;
    if (slash[0] === '*') {
      low = spec.min;
      high = spec.max;
    } else if (slash[0].indexOf('-') !== -1) {
      const bits = slash[0].split('-');
      if (bits.length !== 2) throw new Error(MODULE_NAME + ': invalid cron range "' + slash[0] + '"');
      low = Number(bits[0]);
      high = Number(bits[1]);
    } else {
      low = Number(slash[0]);
      high = slash.length === 2 ? spec.max : low;
    }
    if (!Number.isInteger(low) || !Number.isInteger(high) || low < spec.min || high > spec.max || low > high) {
      throw new Error(MODULE_NAME + ': cron ' + spec.label + ' value out of range in "' + part + '" for expression "' + expression + '"');
    }
    for (let value = low; value <= high; value += step) {
      values.add(spec.label === 'day of week' && value === 7 ? 0 : value);
    }
  }
  return Array.from(values).sort((a, b) => a - b);
}
export function parseCron(expression) {
  assertNonEmptyString(expression, 'cron expression');
  const fields = expression.trim().replace(/\\s+/g, ' ').split(' ');
  if (fields.length !== 5) throw new Error(MODULE_NAME + ': cron expression must have exactly 5 fields, got ' + fields.length);
  const parsed = { expression: fields.join(' '), fields: fields.slice() };
  const keys = ['minutes', 'hours', 'daysOfMonth', 'months', 'daysOfWeek'];
  keys.forEach((key, index) => { parsed[key] = parseCronField(fields[index], CRON_SPECS[index], expression); });
  parsed.domRestricted = fields[2] !== '*' && fields[2] !== '*/1';
  parsed.dowRestricted = fields[4] !== '*' && fields[4] !== '*/1';
  return parsed;
}
function cronDayMatches(parsed, date) {
  const dom = parsed.daysOfMonth.indexOf(date.getDate()) !== -1;
  const dow = parsed.daysOfWeek.indexOf(date.getDay()) !== -1;
  if (parsed.domRestricted && parsed.dowRestricted) return dom || dow;
  if (parsed.domRestricted) return dom;
  if (parsed.dowRestricted) return dow;
  return true;
}
export function matchesCron(expressionOrParsed, date) {
  const parsed = typeof expressionOrParsed === 'string' ? parseCron(expressionOrParsed) : expressionOrParsed;
  const when = toDate(date, Date.now());
  return parsed.minutes.indexOf(when.getMinutes()) !== -1
    && parsed.hours.indexOf(when.getHours()) !== -1
    && parsed.months.indexOf(when.getMonth() + 1) !== -1
    && cronDayMatches(parsed, when);
}
function nextCronRun(parsed, fromMs, inclusive) {
  const cursor = new Date(fromMs);
  cursor.setSeconds(0, 0);
  if (!inclusive) cursor.setMinutes(cursor.getMinutes() + 1);
  const limit = new Date(fromMs);
  limit.setFullYear(limit.getFullYear() + 2);
  limit.setDate(limit.getDate() + 2);
  let guard = 0;
  while (cursor.getTime() <= limit.getTime() && guard < 300000) {
    guard += 1;
    if (parsed.months.indexOf(cursor.getMonth() + 1) === -1) {
      cursor.setDate(1);
      cursor.setHours(0, 0, 0, 0);
      cursor.setMonth(cursor.getMonth() + 1);
      continue;
    }
    if (!cronDayMatches(parsed, cursor)) {
      cursor.setDate(cursor.getDate() + 1);
      cursor.setHours(0, 0, 0, 0);
      continue;
    }
    if (parsed.hours.indexOf(cursor.getHours()) === -1) {
      cursor.setHours(cursor.getHours() + 1, 0, 0, 0);
      continue;
    }
    if (parsed.minutes.indexOf(cursor.getMinutes()) === -1) {
      cursor.setMinutes(cursor.getMinutes() + 1);
      continue;
    }
    return cursor.getTime();
  }
  throw new Error(MODULE_NAME + ': no cron run found within about 2 years for "' + parsed.expression + '"');
}
export class ${P} {
  constructor(options) {
    const opts = options || {};
    this.name = MODULE_NAME;
    this.kind = MODULE_KIND;
    this.domain = MODULE_DOMAIN;
    this.features = ${ctx.camel}Info.features.slice();
    this.clock = pickClock(opts);
    this.jobs = new Map();
    this.historyLog = [];
    this.counters = { added: 0, runs: 0, errors: 0, cancelled: 0 };
  }
  info() { return cloneValue(${ctx.camel}Info); }
  nowMs(value) { return toTime(value, toTime(this.clock(), Date.now())); }
  addJob(jobOrId, maybeSchedule, maybeHandler) {
    let spec = jobOrId;
    if (typeof jobOrId === 'string') {
      spec = { id: jobOrId, handler: maybeHandler };
      if (typeof maybeSchedule === 'string') spec.cron = maybeSchedule;
      else if (typeof maybeSchedule === 'number') spec.intervalMs = maybeSchedule;
      else if (isPlainObject(maybeSchedule)) Object.assign(spec, maybeSchedule);
    }
    if (!isPlainObject(spec)) throw new TypeError(MODULE_NAME + ': addJob needs a job object');
    const id = String(assertNonEmptyString(String(spec.id || ''), 'job id'));
    if (typeof spec.handler !== 'function') throw new TypeError(MODULE_NAME + ': job "' + id + '" handler must be a function');
    const hasCron = spec.cron !== undefined && spec.cron !== null;
    const hasInterval = spec.intervalMs !== undefined && spec.intervalMs !== null;
    if (hasCron === hasInterval) throw new TypeError(MODULE_NAME + ': job "' + id + '" needs exactly one of cron or intervalMs');
    if (this.jobs.has(id) && !spec.replace) throw new Error(MODULE_NAME + ': duplicate job id "' + id + '"');
    const now = this.nowMs(spec.now);
    const job = {
      id: id,
      cron: hasCron ? String(spec.cron) : null,
      parsedCron: hasCron ? parseCron(String(spec.cron)) : null,
      intervalMs: hasInterval ? assertFiniteNumber(spec.intervalMs, 'intervalMs') : null,
      handler: spec.handler,
      paused: Boolean(spec.paused),
      createdAt: now,
      lastRunAt: null,
      runCount: 0,
      errorCount: 0,
      nextRunAt: null,
    };
    if (hasInterval && job.intervalMs <= 0) throw new TypeError(MODULE_NAME + ': intervalMs must be positive');
    job.nextRunAt = hasCron ? nextCronRun(job.parsedCron, now, true) : now + job.intervalMs;
    this.jobs.set(id, job);
    this.counters.added += 1;
    return id;
  }
  getJob(id) {
    const job = this.jobs.get(String(id));
    return job ? this.describeJob(job) : null;
  }
  describeJob(job) {
    return {
      id: job.id,
      cron: job.cron,
      intervalMs: job.intervalMs,
      paused: job.paused,
      createdAt: job.createdAt,
      lastRunAt: job.lastRunAt,
      nextRunAt: job.nextRunAt,
      runCount: job.runCount,
      errorCount: job.errorCount,
    };
  }
  listJobs() {
    return Array.from(this.jobs.values()).map((job) => this.describeJob(job));
  }
  pause(id) {
    const job = this.jobs.get(String(id));
    if (!job) return false;
    job.paused = true;
    return true;
  }
  resume(id, nowValue) {
    const job = this.jobs.get(String(id));
    if (!job) return false;
    job.paused = false;
    const now = this.nowMs(nowValue);
    if (job.nextRunAt !== null && job.nextRunAt < now) {
      job.nextRunAt = job.cron ? nextCronRun(job.parsedCron, now, true) : now + job.intervalMs;
    }
    return true;
  }
  cancel(id) {
    const removed = this.jobs.delete(String(id));
    if (removed) this.counters.cancelled += 1;
    return removed;
  }
  remove(id) { return this.cancel(id); }
  dueJobs(nowValue) {
    const now = this.nowMs(nowValue);
    const due = [];
    for (const job of this.jobs.values()) {
      if (!job.paused && job.nextRunAt !== null && job.nextRunAt <= now) due.push(job);
    }
    due.sort((a, b) => (a.nextRunAt - b.nextRunAt) || compareText(a.id, b.id));
    return due.map((job) => this.describeJob(job));
  }
  nextRunFor(id, fromValue) {
    const job = this.jobs.get(String(id));
    if (!job) throw new Error(MODULE_NAME + ': unknown job "' + id + '"');
    const from = this.nowMs(fromValue);
    if (job.cron) return new Date(nextCronRun(job.parsedCron, from, false));
    if (job.lastRunAt === null && fromValue === undefined) return new Date(job.nextRunAt);
    let next = (job.lastRunAt === null ? job.createdAt : job.lastRunAt) + job.intervalMs;
    while (next <= from) next += job.intervalMs;
    return new Date(next);
  }
  scheduleAfter(job, now) {
    if (job.cron) {
      job.nextRunAt = nextCronRun(job.parsedCron, now, false);
      return;
    }
    let next = job.nextRunAt + job.intervalMs;
    while (next <= now) next += job.intervalMs;
    job.nextRunAt = next;
  }
  async runJob(id, nowValue) {
    const job = this.jobs.get(String(id));
    if (!job) throw new Error(MODULE_NAME + ': unknown job "' + id + '"');
    const now = this.nowMs(nowValue);
    const entry = { id: job.id, startedAt: now, finishedAt: null, status: 'ok', result: undefined, error: null };
    try {
      entry.result = await job.handler({ id: job.id, now: new Date(now), name: MODULE_NAME, domain: MODULE_DOMAIN });
    } catch (error) {
      entry.status = 'error';
      entry.error = errorMessage(error);
      job.errorCount += 1;
      this.counters.errors += 1;
    }
    entry.finishedAt = this.nowMs(undefined) >= now ? now : now;
    job.lastRunAt = now;
    job.runCount += 1;
    this.counters.runs += 1;
    this.historyLog.push(cloneValue(entry));
    if (this.historyLog.length > 200) this.historyLog.shift();
    this.scheduleAfter(job, now);
    return entry;
  }
  async tick(nowValue) {
    const now = this.nowMs(nowValue);
    const due = this.dueJobs(now);
    const results = [];
    for (const described of due) {
      if (!this.jobs.has(described.id)) continue;
      results.push(await this.runJob(described.id, now));
    }
    return results;
  }
  history(limit) {
    const rows = this.historyLog.map(cloneValue);
    if (limit === undefined) return rows;
    return rows.slice(-Math.max(0, limit));
  }
  clearHistory() { this.historyLog = []; }
  stats() {
    let paused = 0;
    for (const job of this.jobs.values()) if (job.paused) paused += 1;
    return {
      name: MODULE_NAME,
      domain: MODULE_DOMAIN,
      jobs: this.jobs.size,
      paused: paused,
      active: this.jobs.size - paused,
      added: this.counters.added,
      runs: this.counters.runs,
      errors: this.counters.errors,
      cancelled: this.counters.cancelled,
      history: this.historyLog.length,
    };
  }
}
export function create${P}(options) {
  return new ${P}(options);
}
`;
  const test = testHeader(ctx) + `
test('${ctx.name} interval jobs become due and tick runs them', async () => {
  const scheduler = create${P}({ now: () => 1000 });
  const seen = [];
  scheduler.addJob({ id: 'poll', intervalMs: 500, handler: () => seen.push('ran') });
  assert.deepEqual(scheduler.dueJobs(1200), []);
  assert.equal(scheduler.dueJobs(1500)[0].id, 'poll');
  const results = await scheduler.tick(1500);
  assert.equal(results[0].status, 'ok');
  assert.deepEqual(seen, ['ran']);
  assert.equal(scheduler.getJob('poll').nextRunAt, 2000);
});
test('${ctx.name} cron jobs run on matching minutes', async () => {
  const start = new Date(2026, 0, 5, 9, 0).getTime();
  const scheduler = create${P}({ now: () => start });
  const seen = [];
  scheduler.addJob({ id: 'standup', cron: '30 9 * * *', handler: () => seen.push(1) });
  assert.deepEqual(await scheduler.tick(new Date(2026, 0, 5, 9, 29)), []);
  const results = await scheduler.tick(new Date(2026, 0, 5, 9, 30));
  assert.equal(results.length, 1);
  assert.deepEqual(seen, [1]);
  assert.equal(scheduler.nextRunFor('standup', new Date(2026, 0, 5, 9, 30)).getDate(), 6);
});
test('${ctx.name} simplified cron supports steps lists and ranges', () => {
  const start = new Date(2026, 0, 5, 8, 0);
  const scheduler = create${P}({ now: () => start.getTime() });
  scheduler.addJob({ id: 'work', cron: '*/20 9-10 * * 1-5', handler: () => {} });
  const next = scheduler.nextRunFor('work', start);
  assert.deepEqual([next.getHours(), next.getMinutes()], [9, 0]);
  const after = scheduler.nextRunFor('work', new Date(2026, 0, 5, 9, 20));
  assert.equal(after.getMinutes(), 40);
});
test('${ctx.name} pause resume and cancel control jobs', async () => {
  const scheduler = new ${P}({ now: () => 0 });
  let runs = 0;
  scheduler.addJob({ id: 'a', intervalMs: 100, handler: () => { runs += 1; } });
  assert.equal(scheduler.pause('a'), true);
  assert.deepEqual(await scheduler.tick(1000), []);
  assert.equal(scheduler.resume('a', 1000), true);
  assert.deepEqual(await scheduler.tick(1000), []);
  await scheduler.tick(1100);
  assert.equal(runs, 1);
  assert.equal(scheduler.cancel('a'), true);
  assert.equal(scheduler.cancel('a'), false);
  assert.equal(scheduler.listJobs().length, 0);
});
test('${ctx.name} tick collects async results and handler errors', async () => {
  const scheduler = create${P}({ now: () => 0 });
  scheduler.addJob({ id: 'ok', intervalMs: 10, handler: async () => 'done' });
  scheduler.addJob({ id: 'bad', intervalMs: 10, handler: async () => { throw new Error('nope'); } });
  const results = await scheduler.tick(10);
  assert.equal(results.find((r) => r.id === 'ok').result, 'done');
  assert.equal(results.find((r) => r.id === 'bad').status, 'error');
  assert.equal(results.find((r) => r.id === 'bad').error, 'nope');
  assert.equal(scheduler.history().length, 2);
  assert.equal(scheduler.stats().errors, 1);
});
test('${ctx.name} validates jobs and duplicate ids', () => {
  const scheduler = create${P}({ now: () => 0 });
  assert.throws(() => scheduler.addJob({ id: 'x', handler: () => {} }), /exactly one/);
  assert.throws(() => scheduler.addJob({ id: 'x', cron: 'bad', handler: () => {} }), /5 fields/);
  assert.throws(() => scheduler.addJob({ id: 'x', intervalMs: 0, handler: () => {} }), /positive/);
  scheduler.addJob({ id: 'x', intervalMs: 10, handler: () => {} });
  assert.throws(() => scheduler.addJob({ id: 'x', intervalMs: 10, handler: () => {} }), /duplicate/);
  assert.throws(() => scheduler.nextRunFor('missing'), /unknown job/);
});
test('${ctx.name} history and stats are reported', async () => {
  const scheduler = create${P}({ now: () => 0 });
  scheduler.addJob({ id: 'one', intervalMs: 5, handler: () => 1 });
  await scheduler.tick(5);
  await scheduler.tick(10);
  assert.equal(scheduler.history(1).length, 1);
  assert.equal(scheduler.stats().runs, 2);
  assert.equal(scheduler.info().name, ${q(ctx.name)});
  assert.equal(scheduler.getJob('one').runCount, 2);
});
`;
  return { code, test };
}

function runnerKind(raw) {
  const ctx = norm({ ...raw, kind: 'runner' });
  const P = ctx.pascal;
  const code = common(ctx, 'async task runner with retries, exponential backoff and timeouts') + `
function defaultSleep(ms) {
  return new Promise((resolve) => { setTimeout(resolve, ms); });
}
function normalizeRunOptions(base, options) {
  const opts = Object.assign({}, base || {}, options || {});
  const retries = opts.retries === undefined ? 0 : opts.retries;
  const backoffMs = opts.backoffMs === undefined ? 100 : opts.backoffMs;
  const timeoutMs = opts.timeoutMs === undefined ? null : opts.timeoutMs;
  if (!Number.isInteger(retries) || retries < 0) {
    throw new TypeError(MODULE_NAME + ': retries must be a non-negative integer');
  }
  assertFiniteNumber(backoffMs, 'backoffMs');
  if (backoffMs < 0) throw new TypeError(MODULE_NAME + ': backoffMs must not be negative');
  if (timeoutMs !== null) {
    assertFiniteNumber(timeoutMs, 'timeoutMs');
    if (timeoutMs <= 0) throw new TypeError(MODULE_NAME + ': timeoutMs must be positive');
  }
  return {
    retries: retries,
    backoffMs: backoffMs,
    timeoutMs: timeoutMs,
    maxBackoffMs: opts.maxBackoffMs === undefined ? null : opts.maxBackoffMs,
    factor: opts.factor === undefined ? 2 : opts.factor,
    name: opts.name === undefined ? null : String(opts.name),
    stopOnError: Boolean(opts.stopOnError),
    onRetry: typeof opts.onRetry === 'function' ? opts.onRetry : null,
  };
}
export class ${P} {
  constructor(options) {
    const opts = options || {};
    this.name = MODULE_NAME;
    this.kind = MODULE_KIND;
    this.domain = MODULE_DOMAIN;
    this.features = ${ctx.camel}Info.features.slice();
    this.clock = pickClock(opts);
    this.sleep = typeof opts.sleep === 'function' ? opts.sleep : defaultSleep;
    this.setTimer = typeof opts.setTimeout === 'function' ? opts.setTimeout : setTimeout;
    this.clearTimer = typeof opts.clearTimeout === 'function' ? opts.clearTimeout : clearTimeout;
    this.defaults = {
      retries: opts.retries === undefined ? 0 : opts.retries,
      backoffMs: opts.backoffMs === undefined ? 100 : opts.backoffMs,
      timeoutMs: opts.timeoutMs === undefined ? null : opts.timeoutMs,
      maxBackoffMs: opts.maxBackoffMs,
      factor: opts.factor,
    };
    normalizeRunOptions(this.defaults, {});
    this.counters = { runs: 0, successes: 0, failures: 0, retries: 0, timeouts: 0, attempts: 0 };
    this.lastErrorValue = null;
    this.lastRunAt = null;
    this.lastSuccessAt = null;
  }
  info() { return cloneValue(${ctx.camel}Info); }
  get lastError() { return this.lastErrorValue; }
  nowMs() { return toTime(this.clock(), Date.now()); }
  backoffFor(attempt, opts) {
    let delay = opts.backoffMs * Math.pow(opts.factor, attempt - 1);
    if (opts.maxBackoffMs !== null && opts.maxBackoffMs !== undefined) {
      delay = Math.min(delay, opts.maxBackoffMs);
    }
    return delay;
  }
  withTimeout(promise, timeoutMs, label) {
    if (timeoutMs === null) return promise;
    let timer = null;
    const timeout = new Promise((resolve, reject) => {
      timer = this.setTimer(() => {
        const error = new Error(MODULE_NAME + ': task' + (label ? ' "' + label + '"' : '') + ' timed out after ' + timeoutMs + 'ms');
        error.code = 'ETIMEDOUT';
        error.timeoutMs = timeoutMs;
        reject(error);
      }, timeoutMs);
      if (timer && typeof timer.unref === 'function') timer.unref();
    });
    return Promise.race([promise, timeout]).finally(() => {
      if (timer !== null) this.clearTimer(timer);
    });
  }
  async runWithMeta(taskFn, options) {
    if (typeof taskFn !== 'function') throw new TypeError(MODULE_NAME + ': run needs a task function');
    const opts = normalizeRunOptions(this.defaults, options);
    const startedAt = this.nowMs();
    this.counters.runs += 1;
    this.lastRunAt = startedAt;
    let attempt = 0;
    let lastError = null;
    while (attempt <= opts.retries) {
      attempt += 1;
      this.counters.attempts += 1;
      try {
        const value = await this.withTimeout(
          Promise.resolve().then(() => taskFn({ attempt: attempt, name: opts.name, runner: MODULE_NAME, domain: MODULE_DOMAIN })),
          opts.timeoutMs,
          opts.name
        );
        this.counters.successes += 1;
        this.lastSuccessAt = this.nowMs();
        return { status: 'ok', value: value, attempts: attempt, startedAt: startedAt, finishedAt: this.nowMs(), name: opts.name };
      } catch (error) {
        lastError = error;
        this.lastErrorValue = error;
        if (error && error.code === 'ETIMEDOUT') this.counters.timeouts += 1;
        if (attempt > opts.retries) break;
        this.counters.retries += 1;
        const delay = this.backoffFor(attempt, opts);
        if (opts.onRetry) opts.onRetry({ attempt: attempt, delayMs: delay, error: error, name: opts.name });
        if (delay > 0) await this.sleep(delay);
      }
    }
    this.counters.failures += 1;
    const failure = lastError || new Error(MODULE_NAME + ': task failed');
    failure.attempts = attempt;
    throw failure;
  }
  async run(taskFn, options) {
    const meta = await this.runWithMeta(taskFn, options);
    return meta.value;
  }
  async tryRun(taskFn, options) {
    try {
      return await this.runWithMeta(taskFn, options);
    } catch (error) {
      return {
        status: 'error',
        error: errorMessage(error),
        attempts: error.attempts || 1,
        name: options && options.name ? String(options.name) : null,
      };
    }
  }
  normalizeTask(task, index) {
    if (typeof task === 'function') return { fn: task, name: task.name || ('task-' + (index + 1)), options: {} };
    if (isPlainObject(task)) {
      const fn = task.fn || task.run || task.task || task.handler;
      if (typeof fn !== 'function') throw new TypeError(MODULE_NAME + ': task at index ' + index + ' needs a function');
      return {
        fn: fn,
        name: task.name === undefined ? ('task-' + (index + 1)) : String(task.name),
        options: task.options || task,
      };
    }
    throw new TypeError(MODULE_NAME + ': task at index ' + index + ' must be a function or an object');
  }
  async runAll(tasks, options) {
    if (!Array.isArray(tasks)) throw new TypeError(MODULE_NAME + ': runAll needs an array of tasks');
    const shared = options || {};
    const results = [];
    for (let index = 0; index < tasks.length; index += 1) {
      const task = this.normalizeTask(tasks[index], index);
      const merged = Object.assign({}, shared, task.options, { name: task.name });
      try {
        const meta = await this.runWithMeta(task.fn, merged);
        results.push({ index: index, name: task.name, status: 'ok', value: meta.value, attempts: meta.attempts });
      } catch (error) {
        results.push({ index: index, name: task.name, status: 'error', error: errorMessage(error), attempts: error.attempts || 1 });
        if (shared.stopOnError || merged.stopOnError) break;
      }
    }
    return results;
  }
  async runSequential(tasks, options) { return this.runAll(tasks, options); }
  resetStats() {
    this.counters = { runs: 0, successes: 0, failures: 0, retries: 0, timeouts: 0, attempts: 0 };
    this.lastErrorValue = null;
    this.lastRunAt = null;
    this.lastSuccessAt = null;
  }
  stats() {
    return {
      name: MODULE_NAME,
      domain: MODULE_DOMAIN,
      runs: this.counters.runs,
      successes: this.counters.successes,
      failures: this.counters.failures,
      retries: this.counters.retries,
      timeouts: this.counters.timeouts,
      attempts: this.counters.attempts,
      lastError: this.lastErrorValue ? errorMessage(this.lastErrorValue) : null,
      lastRunAt: this.lastRunAt,
      lastSuccessAt: this.lastSuccessAt,
    };
  }
}
export function create${P}(options) {
  return new ${P}(options);
}
`;
  const test = testHeader(ctx) + `
function fakeSleep(delays) {
  return async (ms) => { delays.push(ms); };
}
test('${ctx.name} run returns the task value', async () => {
  const runner = create${P}({ sleep: fakeSleep([]), now: () => 10 });
  assert.equal(await runner.run(async () => 42), 42);
  assert.equal(runner.stats().successes, 1);
  assert.equal(runner.lastError, null);
});
test('${ctx.name} run retries with exponential backoff', async () => {
  const delays = [];
  const runner = new ${P}({ sleep: fakeSleep(delays) });
  let calls = 0;
  const value = await runner.run(async () => {
    calls += 1;
    if (calls < 3) throw new Error('try again');
    return 'done';
  }, { retries: 5, backoffMs: 10 });
  assert.equal(value, 'done');
  assert.equal(calls, 3);
  assert.deepEqual(delays, [10, 20]);
  assert.equal(runner.stats().retries, 2);
});
test('${ctx.name} run throws after retries and records lastError', async () => {
  const delays = [];
  const runner = create${P}({ sleep: fakeSleep(delays) });
  await assert.rejects(
    runner.run(async () => { throw new Error('always bad'); }, { retries: 2, backoffMs: 5 }),
    /always bad/
  );
  assert.deepEqual(delays, [5, 10]);
  assert.equal(runner.lastError.message, 'always bad');
  assert.equal(runner.stats().failures, 1);
  assert.equal(runner.stats().attempts, 3);
});
test('${ctx.name} timeout rejects a task that never finishes', async () => {
  const runner = create${P}({ sleep: fakeSleep([]) });
  await assert.rejects(
    runner.run(() => new Promise(() => {}), { timeoutMs: 5, retries: 0 }),
    /timed out after 5ms/
  );
  assert.equal(runner.stats().timeouts, 1);
});
test('${ctx.name} fast tasks pass with a timeout set', async () => {
  const runner = create${P}({ sleep: fakeSleep([]) });
  assert.equal(await runner.run(async () => 'quick', { timeoutMs: 1000 }), 'quick');
  assert.equal(runner.stats().timeouts, 0);
});
test('${ctx.name} runAll runs sequentially and collects results', async () => {
  const runner = create${P}({ sleep: fakeSleep([]) });
  const order = [];
  const results = await runner.runAll([
    async () => { order.push('a'); return 1; },
    { name: 'second', fn: async () => { order.push('b'); return 2; } },
    async () => { order.push('c'); throw new Error('third failed'); },
    async () => { order.push('d'); return 4; },
  ]);
  assert.deepEqual(order, ['a', 'b', 'c', 'd']);
  assert.deepEqual(results.map((r) => r.status), ['ok', 'ok', 'error', 'ok']);
  assert.equal(results[1].name, 'second');
  assert.equal(results[2].error, 'third failed');
  assert.equal(results[3].value, 4);
});
test('${ctx.name} runAll can stop on error and retry per task', async () => {
  const delays = [];
  const runner = create${P}({ sleep: fakeSleep(delays) });
  let flaky = 0;
  const results = await runner.runAll([
    { name: 'flaky', retries: 1, backoffMs: 3, fn: async () => { flaky += 1; if (flaky === 1) throw new Error('once'); return 'ok'; } },
    async () => { throw new Error('stop here'); },
    async () => 'never',
  ], { stopOnError: true });
  assert.equal(results.length, 2);
  assert.equal(results[0].attempts, 2);
  assert.deepEqual(delays, [3]);
});
test('${ctx.name} validates options and task functions', async () => {
  const runner = create${P}({ sleep: fakeSleep([]) });
  await assert.rejects(runner.run('nope'), /task function/);
  await assert.rejects(runner.run(async () => 1, { retries: -1 }), /retries/);
  await assert.rejects(runner.runAll('nope'), /array/);
  assert.equal(runner.info().name, ${q(ctx.name)});
  runner.resetStats();
  assert.equal(runner.stats().runs, 0);
});
`;
  return { code, test };
}

export const SYSTEMS_KINDS = {
  cron: cronKind,
  queue: queueKind,
  broker: brokerKind,
  topics: topicsKind,
  store: storeKind,
  scheduler: schedulerKind,
  runner: runnerKind,
};
