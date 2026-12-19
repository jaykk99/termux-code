import { cap, js, header, collectionByName, cid } from './spec-util.mjs';

// CLI generator: a typed argument parser plus one handler per spec
// command. Flags are derived from collection fields with per-type
// coercion, so --price-cents 5000 lands as a number and --tags a,b
// as an array before validation ever sees them.

const kebab = (s) => s.replace(/[A-Z]/g, (c) => '-' + c.toLowerCase());

function flagTable(col) {
  return col.fields.map((f) =>
    `    '${kebab(f.name)}': { field: '${f.name}', type: '${f.type}' },`).join('\n');
}

function commandHandler(spec, cmd) {
  const name = 'cmd' + cap(cmd.name.replace(/-(\w)/g, (_, c) => c.toUpperCase()));
  const col = cmd.collection ? collectionByName(spec, cmd.collection) : null;
  const S = col ? cap(col.singular) : '';
  switch (cmd.action) {
    case 'create':
      return `export function ${name}(ctx, args) {
  const record = ${cid(col.name)}Crud.create(ctx.store, args.flags);
  ctx.persist();
  return { message: 'created ${col.singular} ' + record.id, data: record };
}`;
    case 'list':
      return `export function ${name}(ctx, args) {
  const { limit, offset, sortBy, direction, ...filters } = args.flags;
  const result = search${cap(cid(col.name))}(ctx.store, args.positional.join(' '),
    { filters, limit, offset, sortBy, direction });
  return { message: result.total + ' ${col.name}', data: result };
}`;
    case 'get':
      return `export function ${name}(ctx, args) {
  const id = requireId(args, '${col.singular}');
  const record = ${cid(col.name)}Crud.get(ctx.store, id);
  return { message: '${col.singular} ' + record.id, data: record };
}`;
    case 'update':
      return `export function ${name}(ctx, args) {
  const id = requireId(args, '${col.singular}');
  const { version, ...patch } = args.flags;
  if (!Object.keys(patch).length) throw new UsageError('update needs at least one --field value');
  const record = ${cid(col.name)}Crud.update(ctx.store, id, patch, version);
  ctx.persist();
  return { message: 'updated ${col.singular} ' + record.id + ' to version ' + record.version, data: record };
}`;
    case 'remove':
      return `export function ${name}(ctx, args) {
  const id = requireId(args, '${col.singular}');
  const record = ${cid(col.name)}Crud.remove(ctx.store, id);
  ctx.persist();
  return { message: 'removed ${col.singular} ' + record.id, data: record };
}`;
    case 'search':
      return `export function ${name}(ctx, args) {
  const query = args.positional.join(' ').trim();
  if (!query) throw new UsageError('search needs a query, e.g. search "roof leak"');
  const { limit, offset, ...filters } = args.flags;
  const result = search${cap(cid(col.name))}(ctx.store, query, { filters, limit, offset });
  return { message: result.total + ' match(es) for "' + query + '"', data: result };
}`;
    case 'transition':
      return `export function ${name}(ctx, args) {
  const id = requireId(args, '${col.singular}');
  const to = args.flags.status || args.positional[1];
  if (!to) throw new UsageError('transition needs a target status, e.g. transition <id> scheduled');
  const record = transition${S}(ctx.store, id, to);
  ctx.persist();
  return { message: '${col.singular} ' + record.id + ' is now ' + record.status, data: record };
}`;
    case 'lowStock':
      return `export function ${name}(ctx) {
  const rows = lowStockParts(ctx.store);
  return { message: rows.length + ' part(s) at or below reorder level', data: rows };
}`;
    case 'summary':
      return `export function ${name}(ctx) {
  const summary = summarize${cap(cid(collectionByName(spec, spec.domain.primary).name))}(ctx.store);
  const overdue = overdue${cap(cid(collectionByName(spec, spec.domain.primary).name))}(ctx.store);
  return { message: summary.total + ' jobs, ' + summary.overdueCount + ' overdue, outstanding ' +
    formatMoney(summary.outstandingCents), data: { summary, overdue } };
}`;
    case 'export':
      return `export function ${name}(ctx) {
  return { message: 'exported ' + Object.values(ctx.store.counts()).reduce((a, b) => a + b, 0) + ' records',
    data: JSON.parse(ctx.exportJson()) };
}`;
    default:
      return `export function ${name}(ctx) {
  return { message: '${cmd.name}', data: ctx.store.counts() };
}`;
  }
}

export function generateCli(spec) {
  const primary = collectionByName(spec, spec.domain.primary);
  const handlers = spec.commands.map((cmd) => {
    const fn = 'cmd' + cap(cmd.name.replace(/-(\w)/g, (_, c) => c.toUpperCase()));
    return `  '${cmd.name}': { help: ${js(cmd.help || cmd.name)}, run: ${fn} },`;
  }).join('\n');
  const createFns = spec.collections.map((c) => cid(c.name) + 'Crud').join(', ');
  const searchFns = spec.collections.map((c) => `search${cap(cid(c.name))}`).join(', ');
  return `${header(spec, 'command line interface')}
import { ${createFns} } from './store.mjs';
import { ${searchFns} } from './search.mjs';
import { transition${cap(primary.singular)}, summarize${cap(cid(primary.name))},
  overdue${cap(cid(primary.name))}, lowStockParts, formatMoney } from './domain.mjs';

export class UsageError extends Error {
  constructor(message) {
    super(message);
    this.name = 'UsageError';
    this.status = 400;
  }
}
export const FLAG_TABLES = {
${spec.collections.map((col) => `  ${js(col.name)}: {\n${flagTable(col)}\n  },`).join('\n')}
};
const GLOBAL_FLAGS = {
  'limit': { field: 'limit', type: 'integer' },
  'offset': { field: 'offset', type: 'integer' },
  'sort-by': { field: 'sortBy', type: 'string' },
  'direction': { field: 'direction', type: 'string' },
  'version': { field: 'version', type: 'integer' },
  'status': { field: 'status', type: 'string' },
  'json': { field: 'json', type: 'boolean' },
  'db': { field: 'db', type: 'string' },
};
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
  return out.join('\\n');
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
  return lines.join('\\n');
}
${spec.commands.map((cmd) => commandHandler(spec, cmd)).join('\n\n')}

export const COMMANDS = {
${handlers}
};
export function helpText() {
  const lines = [${js(spec.app.title + ' - usage: ' + spec.app.name + ' <command> [flags]')}, ''];
  for (const [name, cmd] of Object.entries(COMMANDS)) {
    lines.push('  ' + name.padEnd(14) + cmd.help);
  }
  lines.push('', 'Global flags: --db <path> --json --limit <n> --offset <n>');
  lines.push('Field flags use kebab-case, e.g. --price-cents 12500 --scheduled-date 2026-12-20');
  return lines.join('\\n');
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
export const COMMAND_COLLECTIONS = ${js(Object.fromEntries(spec.commands.map((c) => [c.name, c.collection || null])))};
`;
}
