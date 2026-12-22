// Personal Finance Tracker - command line interface. Generated from spec by termux-code templates;
// edit the spec or the domain module, not this file by hand.

import { accountsCrud, transactionsCrud, budgetsCrud } from './store.mjs';
import { FIELD_SCHEMAS } from './validation.mjs';
import { searchAccounts, searchTransactions, searchBudgets } from './search.mjs';
import { transitionAccount, summarizeAccounts,
  overdueAccounts, lowStockParts, formatMoney } from './domain.mjs';

export class UsageError extends Error {
  constructor(message) {
    super(message);
    this.name = 'UsageError';
    this.status = 400;
  }
}
export function buildFlagTable(text) {
  const table = {};
  for (const entry of String(text || '').split(',')) {
    if (!entry) continue;
    const cut = entry.indexOf(':');
    const flag = entry.slice(0, cut);
    const type = entry.slice(cut + 1);
    const field = flag.replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
    table[flag] = { field, type };
  }
  return table;
}
export function flagNameFor(fieldName) {
  return String(fieldName).replace(/[A-Z]/g, (c) => '-' + c.toLowerCase());
}
export function buildCollectionFlagTable(collectionName) {
  const schema = FIELD_SCHEMAS[collectionName] || {};
  const table = {};
  for (const [fieldName, spec] of Object.entries(schema)) {
    table[flagNameFor(fieldName)] = { field: fieldName, type: spec.type };
  }
  return table;
}
export const FLAG_TABLES = Object.fromEntries(
  Object.keys(FIELD_SCHEMAS).map((name) => [name, buildCollectionFlagTable(name)]),
);
const GLOBAL_FLAGS_BASE = 'limit:integer,offset:integer,sort-by:string,direction:string,version:integer,status:string,json:boolean,db:string';
const GLOBAL_FLAGS = Object.assign({},
  buildFlagTable(GLOBAL_FLAGS_BASE),
  {});
export function coerceFlagValue(spec, raw, flagName) {
  if (spec.type === 'integer') {
    const num = Number(raw);
    if (!Number.isInteger(num)) throw new UsageError('--' + flagName + ' must be a whole number, got "' + raw + '"');
    return num;
  }
  if (spec.type === 'number') {
    const num = Number(raw);
    if (!Number.isFinite(num)) throw new UsageError('--' + flagName + ' must be a number, got "' + raw + '"');
    return num;
  }
  if (spec.type === 'boolean') {
    if (raw === undefined) return true;
    if (['true', 'yes', '1'].includes(String(raw).toLowerCase())) return true;
    if (['false', 'no', '0'].includes(String(raw).toLowerCase())) return false;
    throw new UsageError('--' + flagName + ' must be true or false, got "' + raw + '"');
  }
  if (spec.type === 'stringArray') {
    return String(raw).split(',').map((item) => item.trim()).filter(Boolean);
  }
  return raw;
}
export function parseArgs(argv, collectionName) {
  const table = { ...GLOBAL_FLAGS, ...(FLAG_TABLES[collectionName] || {}) };
  const flags = {};
  const positional = [];
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--') { positional.push(...argv.slice(i + 1)); break; }
    if (arg.startsWith('--')) {
      const eq = arg.indexOf('=');
      const name = eq === -1 ? arg.slice(2) : arg.slice(2, eq);
      const spec = table[name];
      if (!spec) throw new UsageError('unknown flag --' + name + '; see help');
      let raw = eq === -1 ? undefined : arg.slice(eq + 1);
      if (raw === undefined && spec.type !== 'boolean') {
        raw = argv[++i];
        if (raw === undefined) throw new UsageError('--' + name + ' needs a value');
      }
      flags[spec.field] = coerceFlagValue(spec, raw, name);
    } else if (arg.startsWith('-') && arg.length > 1) {
      throw new UsageError('short flags are not supported: ' + arg + ' (use --name value)');
    } else {
      positional.push(arg);
    }
  }
  return { flags, positional };
}
export function requireId(args, kind) {
  const id = args.positional[0] || args.flags.id;
  if (!id) throw new UsageError('a ' + kind + ' id is required');
  return id;
}
export function formatRecord(record) {
  if (!record || typeof record !== 'object') return String(record);
  const preferred = ['id', 'title', 'name', 'status', 'priority', 'scheduledDate', 'dueDate'];
  const keys = [...preferred.filter((k) => k in record),
    ...Object.keys(record).filter((k) => !preferred.includes(k))];
  return keys.map((key) => {
    const value = record[key];
    const shown = Array.isArray(value) ? value.join(',') : String(value);
    return key + '=' + shown;
  }).join('  ');
}
export function formatTable(rows, columns) {
  if (!rows.length) return '(no rows)';
  const cols = columns || Object.keys(rows[0]).filter((k) => k !== 'version');
  const widths = cols.map((col) => Math.max(col.length,
    ...rows.map((row) => String(Array.isArray(row[col]) ? row[col].join(',') : row[col] ?? '').length)));
  const line = (cells) => cells.map((cell, i) => String(cell).padEnd(widths[i])).join('  ').trimEnd();
  const out = [line(cols), line(widths.map((w) => '-'.repeat(w)))];
  for (const row of rows) {
    out.push(line(cols.map((col) => Array.isArray(row[col]) ? row[col].join(',') : row[col] ?? '')));
  }
  return out.join('\n');
}
export function parseGlobalFlags(argv) {
  const out = { db: null, json: false, rest: [] };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--db') out.db = argv[++i] ?? null;
    else if (argv[i] === '--json') out.json = true;
    else if (argv[i] === '--data') out.db = argv[++i] ?? null;
    else out.rest.push(argv[i]);
  }
  return out;
}
export function formatResult(result, { json = false } = {}) {
  if (json) return JSON.stringify(result.data, null, 2);
  const lines = [result.message];
  const data = result.data;
  if (Array.isArray(data)) {
    for (const row of data) lines.push('  ' + formatRecord(row));
  } else if (data && Array.isArray(data.rows)) {
    for (const row of data.rows) lines.push('  ' + formatRecord(row));
    if (data.hasMore) lines.push('  ... more (use --offset ' + (data.offset + data.rows.length) + ')');
  } else if (data && typeof data === 'object' && data.id) {
    lines.push('  ' + formatRecord(data));
  }
  return lines.join('\n');
}
export function cmdAdd(ctx, args) {
  const record = accountsCrud.create(ctx.store, args.flags);
  ctx.persist();
  return { message: 'created account ' + record.id, data: record };
}

export function cmdList(ctx, args) {
  const { limit, offset, sortBy, direction, ...filters } = args.flags;
  const result = searchAccounts(ctx.store, args.positional.join(' '),
    { filters, limit, offset, sortBy, direction });
  return { message: result.total + ' accounts', data: result };
}

export function cmdShow(ctx, args) {
  const id = requireId(args, 'account');
  const record = accountsCrud.get(ctx.store, id);
  return { message: 'account ' + record.id, data: record };
}

export function cmdUpdate(ctx, args) {
  const id = requireId(args, 'account');
  const { version, ...patch } = args.flags;
  if (!Object.keys(patch).length) throw new UsageError('update needs at least one --field value');
  const record = accountsCrud.update(ctx.store, id, patch, version);
  ctx.persist();
  return { message: 'updated account ' + record.id + ' to version ' + record.version, data: record };
}

export function cmdRemove(ctx, args) {
  const id = requireId(args, 'account');
  const record = accountsCrud.remove(ctx.store, id);
  ctx.persist();
  return { message: 'removed account ' + record.id, data: record };
}

export function cmdSearch(ctx, args) {
  const query = args.positional.join(' ').trim();
  if (!query) throw new UsageError('search needs a query, e.g. search "roof leak"');
  const { limit, offset, ...filters } = args.flags;
  const result = searchAccounts(ctx.store, query, { filters, limit, offset });
  return { message: result.total + ' match(es) for "' + query + '"', data: result };
}

export function cmdTransition(ctx, args) {
  const id = requireId(args, 'account');
  const to = args.flags.status || args.positional[1];
  if (!to) throw new UsageError('transition needs a target status, e.g. transition <id> scheduled');
  const record = transitionAccount(ctx.store, id, to);
  ctx.persist();
  return { message: 'account ' + record.id + ' is now ' + record.status, data: record };
}

export function cmdTransactions(ctx, args) {
  const { limit, offset, sortBy, direction, ...filters } = args.flags;
  const result = searchTransactions(ctx.store, args.positional.join(' '),
    { filters, limit, offset, sortBy, direction });
  return { message: result.total + ' transactions', data: result };
}

export function cmdReport(ctx) {
  const summary = summarizeAccounts(ctx.store);
  const overdue = overdueAccounts(ctx.store);
  return { message: summary.total + ' jobs, ' + summary.overdueCount + ' overdue, outstanding ' +
    formatMoney(summary.outstandingCents), data: { summary, overdue } };
}

export function cmdExport(ctx) {
  return { message: 'exported ' + Object.values(ctx.store.counts()).reduce((a, b) => a + b, 0) + ' records',
    data: JSON.parse(ctx.exportJson()) };
}

export const COMMANDS = {
  'add': { help: "Add a account", run: cmdAdd },
  'list': { help: "List accounts", run: cmdList },
  'show': { help: "Show one by id", run: cmdShow },
  'update': { help: "Update fields", run: cmdUpdate },
  'remove': { help: "Remove by id", run: cmdRemove },
  'search': { help: "Search accounts", run: cmdSearch },
  'transition': { help: "Move to a new status", run: cmdTransition },
  'transactions': { help: "List transactions", run: cmdTransactions },
  'report': { help: "Summary report", run: cmdReport },
  'export': { help: "Export all data as JSON", run: cmdExport },
};
export function helpText() {
  const lines = ["Personal Finance Tracker - usage: finance-tracker <command> [flags]", ''];
  for (const [name, cmd] of Object.entries(COMMANDS)) {
    lines.push('  ' + name.padEnd(18) + cmd.help);
  }
  lines.push('', 'Global flags: --db <path> --json --limit <n> --offset <n>');
  lines.push('Field flags use kebab-case, e.g. --price-cents 12500 --scheduled-date 2026-12-20');
  return lines.join('\n');
}
export function runCommand(ctx, argv) {
  const [name, ...rest] = argv;
  if (!name || name === 'help' || name === '--help') {
    return { message: helpText(), data: { commands: Object.keys(COMMANDS) } };
  }
  const cmd = COMMANDS[name];
  if (!cmd) {
    throw new UsageError('unknown command "' + name + '"; commands: ' + Object.keys(COMMANDS).join(', '));
  }
  const collectionName = COMMAND_COLLECTIONS[name];
  const args = parseArgs(rest, collectionName);
  return cmd.run(ctx, args);
}
export const COMMAND_COLLECTIONS = {"add":"accounts","list":"accounts","show":"accounts","update":"accounts","remove":"accounts","search":"accounts","transition":"accounts","transactions":"transactions","report":null,"export":null};
