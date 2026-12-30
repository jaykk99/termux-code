// Expense tracker template: a complete, dependency-free Node ESM
// CLI app as a { relativePath: content } map, for the big-task lane
// to write out in one local step instead of spending model steps
// re-deriving a shape that is asked for again and again.
//
//   src/storage.mjs        JSON data file: load/save, add/list/remove
//   src/expenses.mjs       validation, category/month filters, totals
//   src/cli.mjs            add/list/total/delete commands, --help
//   test/expenses.test.mjs node:test coverage of the domain logic
//   test/storage.test.mjs  node:test coverage of the JSON storage
//   README.md              usage, commands, data file format
//
// The generated app needs no install step: with a package.json of
// { "type": "module", "scripts": { "test": "node --test" } },
// `npm test` runs the suite and `node src/cli.mjs --help` shows the
// commands. Template literals below escape backslashes, backticks
// and ${ sequences in the embedded sources, so trackerFiles()
// returns each file byte for byte as authored.

const STORAGE = `// JSON file storage for expense records.
//
// The data file holds one JSON array of record objects, e.g.
//   [{ "id": 1, "description": "Groceries", "amount": 42.5,
//      "category": "food", "date": "2026-12-01" }]
//
// A missing file is not an error: it reads as an empty list, so the
// first \`add\` creates the file. A file that exists but does not hold
// a JSON array IS an error, and it is reported instead of being
// silently overwritten, so a typo or a half-finished edit never
// destroys the records that were already there.
//
// Writes are atomic from the reader's point of view: the new content
// goes to a sibling temp file first and is then renamed over the
// data file, so a crash mid-write cannot leave a truncated file.

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

function requireFilePath(filePath) {
  if (typeof filePath !== 'string' || filePath.trim() === '') {
    throw new TypeError('a data file path is required');
  }
  return resolve(filePath);
}

function requireRecords(records) {
  if (!Array.isArray(records)) {
    throw new TypeError('records must be an array');
  }
  for (const record of records) {
    if (record === null || typeof record !== 'object' || Array.isArray(record)) {
      throw new TypeError('every record must be an object');
    }
  }
  return records;
}

/**
 * Load every record from the JSON data file.
 * Returns [] when the file does not exist yet.
 * Throws when the file exists but is not a JSON array of objects.
 */
export function loadRecords(filePath) {
  const path = requireFilePath(filePath);
  if (!existsSync(path)) {
    return [];
  }
  const text = readFileSync(path, 'utf8');
  if (text.trim() === '') {
    return [];
  }
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    throw new Error('data file ' + path + ' is not valid JSON: ' + error.message);
  }
  if (!Array.isArray(parsed)) {
    throw new Error('data file ' + path + ' must contain a JSON array of records');
  }
  return requireRecords(parsed);
}

/**
 * Save the full record list to the JSON data file, creating parent
 * directories as needed. Returns the records that were written.
 */
export function saveRecords(filePath, records) {
  const path = requireFilePath(filePath);
  requireRecords(records);
  mkdirSync(dirname(path), { recursive: true });
  const tempPath = path + '.tmp-' + process.pid;
  writeFileSync(tempPath, JSON.stringify(records, null, 2) + '\\n', 'utf8');
  renameSync(tempPath, path);
  return records;
}

/** Append one record to the data file and return that record. */
export function addRecord(filePath, record) {
  if (record === null || typeof record !== 'object' || Array.isArray(record)) {
    throw new TypeError('record must be an object');
  }
  const records = loadRecords(filePath);
  records.push(record);
  saveRecords(filePath, records);
  return record;
}

/** List every record currently in the data file. */
export function listRecords(filePath) {
  return loadRecords(filePath);
}

/**
 * Remove the record with the given id from the data file.
 * Returns the removed record, or null when no record has that id
 * (in which case the file is left untouched).
 */
export function removeRecord(filePath, id) {
  const records = loadRecords(filePath);
  const index = records.findIndex((record) => String(record.id) === String(id));
  if (index === -1) {
    return null;
  }
  const [removed] = records.splice(index, 1);
  saveRecords(filePath, records);
  return removed;
}
`;

const EXPENSES = `// Expense domain logic: validation, filtering and totals.
//
// These functions work on a plain array of expense records and do no
// file I/O, so they are trivial to unit test. src/storage.mjs owns
// reading and writing that array, and src/cli.mjs wires the two
// together.
//
// An expense record is:
//   { id, description, amount, category, date }
//   id          positive integer, unique within the list
//   description non-empty string, stored trimmed
//   amount      number > 0, rounded to cents
//   category    non-empty string, stored trimmed and lower-cased
//   date        calendar date as YYYY-MM-DD
//
// Money is summed in integer cents internally so totals never drift
// into 0.30000000000000004 territory.

const DATE_PATTERN = /^\\d{4}-\\d{2}-\\d{2}$/;
const MONTH_PATTERN = /^\\d{4}-\\d{2}$/;

function toCents(amount) {
  return Math.round(amount * 100);
}

function fromCents(cents) {
  return cents / 100;
}

/** Round a money amount to cents, e.g. roundMoney(1.005) -> 1.01. */
export function roundMoney(amount) {
  return fromCents(toCents(amount));
}

/** Format a money amount with exactly two decimals, e.g. "42.50". */
export function formatMoney(amount) {
  return roundMoney(amount).toFixed(2);
}

function today() {
  const now = new Date();
  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, '0');
  const day = String(now.getDate()).padStart(2, '0');
  return year + '-' + month + '-' + day;
}

/** True when value is a real calendar date in YYYY-MM-DD form. */
export function isValidDate(value) {
  if (typeof value !== 'string' || !DATE_PATTERN.test(value)) {
    return false;
  }
  const [year, month, day] = value.split('-').map(Number);
  if (month < 1 || month > 12 || day < 1 || day > 31) {
    return false;
  }
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day;
}

/** True when value is a month in YYYY-MM form with month 01-12. */
export function isValidMonth(value) {
  if (typeof value !== 'string' || !MONTH_PATTERN.test(value)) {
    return false;
  }
  const month = Number(value.slice(5, 7));
  return month >= 1 && month <= 12;
}

function requireMonth(month) {
  if (!isValidMonth(month)) {
    throw new Error('month must be in YYYY-MM form, got: ' + month);
  }
  return month;
}

function normalizeCategory(category) {
  if (typeof category !== 'string' || category.trim() === '') {
    throw new Error('category is required');
  }
  return category.trim().toLowerCase();
}

/**
 * Validate raw expense input and return the normalized fields
 * { description, amount, category, date } without an id.
 * Date defaults to today when omitted. Throws Error with a plain
 * message naming the bad field.
 */
export function validateExpense(input) {
  if (input === null || typeof input !== 'object' || Array.isArray(input)) {
    throw new Error('expense details are required');
  }
  const description = typeof input.description === 'string'
    ? input.description.trim()
    : '';
  if (description === '') {
    throw new Error('description is required');
  }
  const amount = typeof input.amount === 'string' && input.amount.trim() !== ''
    ? Number(input.amount)
    : input.amount;
  if (typeof amount !== 'number' || !Number.isFinite(amount)) {
    throw new Error('amount must be a number, got: ' + input.amount);
  }
  if (amount <= 0) {
    throw new Error('amount must be greater than zero, got: ' + amount);
  }
  const category = normalizeCategory(input.category);
  const date = input.date === undefined || input.date === null || input.date === ''
    ? today()
    : input.date;
  if (!isValidDate(date)) {
    throw new Error('date must be a real date in YYYY-MM-DD form, got: ' + date);
  }
  return { description, amount: roundMoney(amount), category, date };
}

function nextId(records) {
  let highest = 0;
  for (const record of records) {
    const id = Number(record.id);
    if (Number.isInteger(id) && id > highest) {
      highest = id;
    }
  }
  return highest + 1;
}

/**
 * Validate input, append it to records with the next free id, and
 * return the stored expense. The records array is mutated so the
 * caller can hand it straight to saveRecords.
 */
export function addExpense(records, input) {
  if (!Array.isArray(records)) {
    throw new TypeError('records must be an array');
  }
  const fields = validateExpense(input);
  const expense = { id: nextId(records), ...fields };
  records.push(expense);
  return expense;
}

/**
 * List expenses, optionally filtered by category (case-insensitive)
 * and/or month (YYYY-MM). Results are copies sorted by date, then
 * by id, so output order is stable whatever order records were
 * added in. The input array is not mutated.
 */
export function listExpenses(records, filters = {}) {
  if (!Array.isArray(records)) {
    throw new TypeError('records must be an array');
  }
  const options = filters ?? {};
  const category = options.category === undefined || options.category === null
    ? null
    : normalizeCategory(options.category);
  const month = options.month === undefined || options.month === null
    ? null
    : requireMonth(options.month);
  return records
    .filter((expense) => category === null ||
      String(expense.category).toLowerCase() === category)
    .filter((expense) => month === null ||
      String(expense.date).slice(0, 7) === month)
    .map((expense) => ({ ...expense }))
    .sort((a, b) => {
      if (a.date !== b.date) return a.date < b.date ? -1 : 1;
      return Number(a.id) - Number(b.id);
    });
}

/**
 * Total spent per category as { category: total }, with categories
 * in alphabetical order. Pass a month (YYYY-MM) to limit the totals
 * to that month. An empty list totals to {}.
 */
export function totalByCategory(records, month = null) {
  const scoped = month === null || month === undefined
    ? listExpenses(records)
    : listExpenses(records, { month });
  const centsByCategory = new Map();
  for (const expense of scoped) {
    const category = String(expense.category).toLowerCase();
    centsByCategory.set(
      category,
      (centsByCategory.get(category) ?? 0) + toCents(Number(expense.amount)),
    );
  }
  const totals = {};
  for (const category of [...centsByCategory.keys()].sort()) {
    totals[category] = fromCents(centsByCategory.get(category));
  }
  return totals;
}

/** Total spent in one month (YYYY-MM); 0 when nothing matches. */
export function monthlyTotal(records, month) {
  requireMonth(month);
  let cents = 0;
  for (const expense of listExpenses(records, { month })) {
    cents += toCents(Number(expense.amount));
  }
  return fromCents(cents);
}

/**
 * Total across expenses matching the same filters listExpenses
 * accepts ({ category, month }); no filters means the grand total.
 */
export function totalExpenses(records, filters = {}) {
  let cents = 0;
  for (const expense of listExpenses(records, filters)) {
    cents += toCents(Number(expense.amount));
  }
  return fromCents(cents);
}

/**
 * Remove the expense with the given id from records (mutated in
 * place). Returns the removed expense, or null when no expense has
 * that id, so the caller can tell "deleted" from "not found".
 */
export function deleteExpense(records, id) {
  if (!Array.isArray(records)) {
    throw new TypeError('records must be an array');
  }
  const index = records.findIndex((expense) => String(expense.id) === String(id));
  if (index === -1) {
    return null;
  }
  const [removed] = records.splice(index, 1);
  return removed;
}
`;

const CLI = `#!/usr/bin/env node
// Expense tracker command line interface.
//
//   node src/cli.mjs add --description "Groceries" --amount 42.50 --category food
//   node src/cli.mjs add --description "Bus pass" --amount 30 --category transport --date 2026-12-01
//   node src/cli.mjs list [--category food] [--month 2026-12]
//   node src/cli.mjs total [--month 2026-12] [--category food]
//   node src/cli.mjs delete <id>
//   node src/cli.mjs --help
//
// Records live in a JSON data file. Pick it with --file <path> on
// any command, or the EXPENSES_FILE environment variable; the
// default is expenses.json in the current directory. No third-party
// dependencies: Node's built-ins only.

import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { loadRecords, saveRecords } from './storage.mjs';
import {
  addExpense,
  deleteExpense,
  formatMoney,
  listExpenses,
  monthlyTotal,
  totalByCategory,
  totalExpenses,
} from './expenses.mjs';

export const HELP = [
  'Expense tracker',
  '',
  'Usage:',
  '  node src/cli.mjs add --description <text> --amount <number> --category <name> [--date YYYY-MM-DD]',
  '  node src/cli.mjs list [--category <name>] [--month YYYY-MM]',
  '  node src/cli.mjs total [--month YYYY-MM] [--category <name>]',
  '  node src/cli.mjs delete <id>',
  '  node src/cli.mjs --help',
  '',
  'Options:',
  '  --file <path>   JSON data file (default: $EXPENSES_FILE or ./expenses.json)',
  '  --description   what the money was spent on (add)',
  '  --amount        amount spent, greater than zero (add)',
  '  --category      category name, e.g. food, rent, transport',
  '  --date          date spent, YYYY-MM-DD (add; default: today)',
  '  --month         limit list/total to one month, YYYY-MM',
  '  --help, -h      show this help',
  '',
  'Examples:',
  '  node src/cli.mjs add --description "Groceries" --amount 42.50 --category food',
  '  node src/cli.mjs list --month 2026-12',
  '  node src/cli.mjs total --month 2026-12',
  '  node src/cli.mjs delete 3',
].join('\\n');

/**
 * Split argv into positionals and --flag values. Supports both
 * "--flag value" and "--flag=value"; a flag with no following value
 * (like --help) is stored as true.
 */
export function parseArgs(argv) {
  const positional = [];
  const flags = {};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') {
      flags.help = true;
    } else if (arg.startsWith('--')) {
      const equals = arg.indexOf('=');
      if (equals !== -1) {
        flags[arg.slice(2, equals)] = arg.slice(equals + 1);
      } else if (i + 1 < argv.length && !argv[i + 1].startsWith('--')) {
        flags[arg.slice(2)] = argv[i + 1];
        i += 1;
      } else {
        flags[arg.slice(2)] = true;
      }
    } else {
      positional.push(arg);
    }
  }
  return { positional, flags };
}

function dataFile(flags) {
  const chosen = typeof flags.file === 'string' && flags.file !== ''
    ? flags.file
    : process.env.EXPENSES_FILE || 'expenses.json';
  return resolve(chosen);
}

function filtersFrom(flags) {
  const filters = {};
  if (typeof flags.category === 'string') filters.category = flags.category;
  if (typeof flags.month === 'string') filters.month = flags.month;
  return filters;
}

function describe(expense) {
  return '#' + expense.id + '  ' + expense.date + '  ' +
    String(expense.category).padEnd(14) + '  ' +
    formatMoney(expense.amount).padStart(10) + '  ' + expense.description;
}

function commandAdd(flags, out) {
  const file = dataFile(flags);
  const records = loadRecords(file);
  const expense = addExpense(records, {
    description: flags.description,
    amount: flags.amount,
    category: flags.category,
    date: flags.date,
  });
  saveRecords(file, records);
  out('Added expense ' + describe(expense));
  return 0;
}

function commandList(flags, out) {
  const records = loadRecords(dataFile(flags));
  const expenses = listExpenses(records, filtersFrom(flags));
  if (expenses.length === 0) {
    out('No expenses found.');
    return 0;
  }
  for (const expense of expenses) {
    out(describe(expense));
  }
  out(expenses.length + ' expense(s), total ' +
    formatMoney(totalExpenses(expenses)));
  return 0;
}

function commandTotal(flags, out) {
  const records = loadRecords(dataFile(flags));
  const month = typeof flags.month === 'string' ? flags.month : null;
  const category = typeof flags.category === 'string' ? flags.category : null;
  if (category !== null) {
    const total = totalExpenses(records, filtersFrom(flags));
    const scope = month === null ? '' : ' in ' + month;
    out('Total for ' + category.toLowerCase() + scope + ': ' + formatMoney(total));
    return 0;
  }
  const byCategory = totalByCategory(records, month);
  const categories = Object.keys(byCategory);
  if (categories.length === 0) {
    out(month === null
      ? 'No expenses found.'
      : 'No expenses found in ' + month + '.');
    return 0;
  }
  if (month !== null) {
    out('Totals for ' + month + ':');
  }
  for (const name of categories) {
    out(name.padEnd(14) + '  ' + formatMoney(byCategory[name]).padStart(10));
  }
  const grand = month === null
    ? totalExpenses(records)
    : monthlyTotal(records, month);
  out('total'.padEnd(14) + '  ' + formatMoney(grand).padStart(10));
  return 0;
}

function commandDelete(positional, flags, out) {
  const id = positional[1];
  if (id === undefined || String(id).trim() === '') {
    throw new Error('delete needs an expense id, e.g. delete 3');
  }
  const file = dataFile(flags);
  const records = loadRecords(file);
  const removed = deleteExpense(records, id);
  if (removed === null) {
    throw new Error('no expense with id ' + id);
  }
  saveRecords(file, records);
  out('Deleted expense ' + describe(removed));
  return 0;
}

/**
 * Run one CLI invocation. argv excludes node and the script path.
 * Returns the exit code instead of calling process.exit, and takes
 * output functions so tests can capture what would be printed.
 */
export function main(argv, io = {}) {
  const out = io.out ?? ((line) => console.log(line));
  const err = io.err ?? ((line) => console.error(line));
  const { positional, flags } = parseArgs(argv);
  const command = positional[0];
  try {
    if (flags.help === true || command === 'help' || command === undefined) {
      out(HELP);
      return 0;
    }
    switch (command) {
      case 'add':
        return commandAdd(flags, out);
      case 'list':
        return commandList(flags, out);
      case 'total':
        return commandTotal(flags, out);
      case 'delete':
      case 'remove':
        return commandDelete(positional, flags, out);
      default:
        err('Unknown command: ' + command);
        err(HELP);
        return 1;
    }
  } catch (error) {
    err('Error: ' + error.message);
    return 1;
  }
}

const invokedDirectly = process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href;
if (invokedDirectly) {
  process.exitCode = main(process.argv.slice(2));
}
`;

const EXPENSES_TEST = `import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  addExpense,
  deleteExpense,
  formatMoney,
  isValidDate,
  isValidMonth,
  listExpenses,
  monthlyTotal,
  totalByCategory,
  totalExpenses,
  validateExpense,
} from '../src/expenses.mjs';

function seed() {
  const records = [];
  addExpense(records, {
    description: 'Groceries', amount: 42.5, category: 'Food', date: '2026-12-01',
  });
  addExpense(records, {
    description: 'Bus pass', amount: 30, category: 'transport', date: '2026-12-02',
  });
  addExpense(records, {
    description: 'Coffee', amount: 4.25, category: 'food', date: '2026-11-15',
  });
  addExpense(records, {
    description: 'Rent', amount: 900, category: 'housing', date: '2026-12-01',
  });
  return records;
}

describe('addExpense and validateExpense', () => {
  it('adds an expense with the next id and normalized fields', () => {
    const records = [];
    const expense = addExpense(records, {
      description: '  Groceries  ',
      amount: '42.50',
      category: ' Food ',
      date: '2026-12-01',
    });
    assert.deepEqual(expense, {
      id: 1,
      description: 'Groceries',
      amount: 42.5,
      category: 'food',
      date: '2026-12-01',
    });
    assert.equal(records.length, 1);
    assert.equal(records[0], expense);
  });

  it('assigns increasing ids and defaults the date to today', () => {
    const records = seed();
    const expense = addExpense(records, {
      description: 'Notebook', amount: 6, category: 'supplies',
    });
    assert.equal(expense.id, 5);
    assert.equal(isValidDate(expense.date), true);
    const now = new Date();
    const expected = now.getFullYear() + '-' +
      String(now.getMonth() + 1).padStart(2, '0') + '-' +
      String(now.getDate()).padStart(2, '0');
    assert.equal(expense.date, expected);
  });

  it('rounds amounts to cents', () => {
    const fields = validateExpense({
      description: 'Split bill', amount: 10.005, category: 'food', date: '2026-12-03',
    });
    assert.equal(fields.amount, 10.01);
    assert.equal(formatMoney(4.2), '4.20');
    assert.equal(formatMoney(900), '900.00');
  });

  it('rejects a missing or blank description', () => {
    assert.throws(
      () => validateExpense({ amount: 5, category: 'food' }),
      /description is required/,
    );
    assert.throws(
      () => validateExpense({ description: '   ', amount: 5, category: 'food' }),
      /description is required/,
    );
  });

  it('rejects non-numeric, zero and negative amounts', () => {
    const base = { description: 'Thing', category: 'misc' };
    assert.throws(() => validateExpense({ ...base, amount: 'abc' }), /amount must be a number/);
    assert.throws(() => validateExpense({ ...base, amount: Number.NaN }), /amount must be a number/);
    assert.throws(() => validateExpense({ ...base }), /amount must be a number/);
    assert.throws(() => validateExpense({ ...base, amount: 0 }), /greater than zero/);
    assert.throws(() => validateExpense({ ...base, amount: -3 }), /greater than zero/);
  });

  it('rejects a missing category', () => {
    assert.throws(
      () => validateExpense({ description: 'Thing', amount: 5 }),
      /category is required/,
    );
    assert.throws(
      () => validateExpense({ description: 'Thing', amount: 5, category: ' ' }),
      /category is required/,
    );
  });

  it('rejects malformed and impossible dates', () => {
    const base = { description: 'Thing', amount: 5, category: 'misc' };
    assert.throws(() => validateExpense({ ...base, date: '12/01/2026' }), /YYYY-MM-DD/);
    assert.throws(() => validateExpense({ ...base, date: '2026-2-1' }), /YYYY-MM-DD/);
    assert.throws(() => validateExpense({ ...base, date: '2026-02-30' }), /YYYY-MM-DD/);
    assert.throws(() => validateExpense({ ...base, date: '2026-13-01' }), /YYYY-MM-DD/);
    assert.equal(isValidDate('2024-02-29'), true);
    assert.equal(isValidDate('2026-02-29'), false);
  });

  it('does not add anything when validation fails', () => {
    const records = seed();
    assert.throws(() => addExpense(records, {
      description: '', amount: 5, category: 'food',
    }));
    assert.equal(records.length, 4);
  });
});

describe('listExpenses', () => {
  it('lists everything sorted by date then id, without mutating input', () => {
    const records = seed();
    const listed = listExpenses(records);
    assert.deepEqual(listed.map((e) => e.id), [3, 1, 4, 2]);
    assert.deepEqual(records.map((e) => e.id), [1, 2, 3, 4]);
    listed[0].description = 'changed copy';
    assert.equal(records[2].description, 'Coffee');
  });

  it('filters by category case-insensitively', () => {
    const records = seed();
    const food = listExpenses(records, { category: 'FOOD' });
    assert.deepEqual(food.map((e) => e.description), ['Coffee', 'Groceries']);
    assert.deepEqual(listExpenses(records, { category: 'travel' }), []);
  });

  it('filters by month and by category plus month together', () => {
    const records = seed();
    assert.deepEqual(
      listExpenses(records, { month: '2026-12' }).map((e) => e.id),
      [1, 4, 2],
    );
    assert.deepEqual(
      listExpenses(records, { month: '2026-12', category: 'food' }).map((e) => e.id),
      [1],
    );
    assert.deepEqual(listExpenses(records, { month: '2026-10' }), []);
  });

  it('rejects a malformed month filter', () => {
    const records = seed();
    assert.throws(() => listExpenses(records, { month: '2026-13' }), /YYYY-MM/);
    assert.throws(() => listExpenses(records, { month: 'Dec 2026' }), /YYYY-MM/);
    assert.equal(isValidMonth('2026-01'), true);
    assert.equal(isValidMonth('2026-00'), false);
  });
});

describe('totals', () => {
  it('totals by category across all records', () => {
    assert.deepEqual(totalByCategory(seed()), {
      food: 46.75,
      housing: 900,
      transport: 30,
    });
  });

  it('totals by category within one month only', () => {
    assert.deepEqual(totalByCategory(seed(), '2026-12'), {
      food: 42.5,
      housing: 900,
      transport: 30,
    });
    assert.deepEqual(totalByCategory(seed(), '2026-10'), {});
    assert.deepEqual(totalByCategory([]), {});
  });

  it('computes a monthly total, zero when nothing matches', () => {
    const records = seed();
    assert.equal(monthlyTotal(records, '2026-12'), 972.5);
    assert.equal(monthlyTotal(records, '2026-11'), 4.25);
    assert.equal(monthlyTotal(records, '2026-10'), 0);
    assert.throws(() => monthlyTotal(records, '2026-1'), /YYYY-MM/);
  });

  it('sums in cents so float drift never shows', () => {
    const records = [];
    addExpense(records, { description: 'A', amount: 0.1, category: 'misc', date: '2026-12-01' });
    addExpense(records, { description: 'B', amount: 0.2, category: 'misc', date: '2026-12-01' });
    assert.equal(totalExpenses(records), 0.3);
    assert.equal(totalExpenses(records, { category: 'misc', month: '2026-12' }), 0.3);
    assert.equal(totalExpenses(seed()), 976.75);
  });
});

describe('deleteExpense', () => {
  it('removes by id and returns the removed expense', () => {
    const records = seed();
    const removed = deleteExpense(records, 2);
    assert.equal(removed.description, 'Bus pass');
    assert.deepEqual(records.map((e) => e.id), [1, 3, 4]);
    assert.equal(totalExpenses(records), 946.75);
  });

  it('accepts a string id, as the CLI passes one', () => {
    const records = seed();
    assert.equal(deleteExpense(records, '3').description, 'Coffee');
    assert.equal(records.length, 3);
  });

  it('returns null and changes nothing for an unknown id', () => {
    const records = seed();
    assert.equal(deleteExpense(records, 99), null);
    assert.equal(records.length, 4);
  });
});
`;

const STORAGE_TEST = `import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import {
  addRecord,
  listRecords,
  loadRecords,
  removeRecord,
  saveRecords,
} from '../src/storage.mjs';

describe('storage', () => {
  let dir;
  let file;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'expense-tracker-'));
    file = join(dir, 'expenses.json');
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('loads a missing file as an empty list', () => {
    assert.deepEqual(loadRecords(file), []);
    assert.deepEqual(listRecords(file), []);
  });

  it('loads an empty file as an empty list', () => {
    writeFileSync(file, '  \\n', 'utf8');
    assert.deepEqual(loadRecords(file), []);
  });

  it('saves and loads records back unchanged', () => {
    const records = [
      { id: 1, description: 'Groceries', amount: 42.5, category: 'food', date: '2026-12-01' },
      { id: 2, description: 'Bus pass', amount: 30, category: 'transport', date: '2026-12-02' },
    ];
    saveRecords(file, records);
    assert.deepEqual(loadRecords(file), records);
    const onDisk = JSON.parse(readFileSync(file, 'utf8'));
    assert.deepEqual(onDisk, records);
  });

  it('creates parent directories when saving', () => {
    const nested = join(dir, 'a', 'b', 'expenses.json');
    saveRecords(nested, [{ id: 1, description: 'Tea', amount: 3 }]);
    assert.deepEqual(loadRecords(nested), [{ id: 1, description: 'Tea', amount: 3 }]);
  });

  it('addRecord appends to whatever is already stored', () => {
    const first = { id: 1, description: 'Groceries', amount: 42.5 };
    const second = { id: 2, description: 'Coffee', amount: 4.25 };
    assert.equal(addRecord(file, first), first);
    assert.equal(addRecord(file, second), second);
    assert.deepEqual(listRecords(file), [first, second]);
  });

  it('removeRecord deletes by id and returns the removed record', () => {
    saveRecords(file, [
      { id: 1, description: 'Groceries', amount: 42.5 },
      { id: 2, description: 'Coffee', amount: 4.25 },
      { id: 3, description: 'Rent', amount: 900 },
    ]);
    const removed = removeRecord(file, 2);
    assert.deepEqual(removed, { id: 2, description: 'Coffee', amount: 4.25 });
    assert.deepEqual(listRecords(file).map((r) => r.id), [1, 3]);
  });

  it('removeRecord accepts a string id', () => {
    saveRecords(file, [{ id: 7, description: 'Tea', amount: 3 }]);
    assert.equal(removeRecord(file, '7').description, 'Tea');
    assert.deepEqual(listRecords(file), []);
  });

  it('removeRecord returns null and leaves the file alone for an unknown id', () => {
    const records = [{ id: 1, description: 'Groceries', amount: 42.5 }];
    saveRecords(file, records);
    const before = readFileSync(file, 'utf8');
    assert.equal(removeRecord(file, 99), null);
    assert.equal(readFileSync(file, 'utf8'), before);
    assert.deepEqual(listRecords(file), records);
  });

  it('refuses to load a file that is not valid JSON', () => {
    writeFileSync(file, '{not json', 'utf8');
    assert.throws(() => loadRecords(file), /not valid JSON/);
  });

  it('refuses to load JSON that is not an array of records', () => {
    writeFileSync(file, '{"id":1}', 'utf8');
    assert.throws(() => loadRecords(file), /JSON array/);
    writeFileSync(file, '[1, 2]', 'utf8');
    assert.throws(() => loadRecords(file), /every record must be an object/);
  });

  it('validates its arguments instead of writing garbage', () => {
    assert.throws(() => loadRecords(''), /data file path is required/);
    assert.throws(() => saveRecords(file, 'nope'), /records must be an array/);
    assert.throws(() => saveRecords(file, [42]), /every record must be an object/);
    assert.throws(() => addRecord(file, null), /record must be an object/);
    assert.deepEqual(loadRecords(file), []);
  });
});
`;

const README = `# Expense Tracker

A small command line expense tracker for Node.js. It records what
you spent, lists it back with filters, totals it by category or by
month, and deletes entries by id. Records are stored in a plain
JSON file you can read, edit, back up, or put under version
control. There are no third-party dependencies, only Node built-ins
(Node 18 or newer, for the built-in test runner).

## Quick start

\`\`\`sh
node src/cli.mjs add --description "Groceries" --amount 42.50 --category food --date 2026-12-01
node src/cli.mjs add --description "Bus pass" --amount 30 --category transport --date 2026-12-01
node src/cli.mjs list
node src/cli.mjs total --month 2026-12
node src/cli.mjs delete 2
node src/cli.mjs --help
\`\`\`

Example output:

\`\`\`text
Added expense #1  2026-12-01  food                 42.50  Groceries
#1  2026-12-01  food                 42.50  Groceries
1 expense(s), total 42.50
\`\`\`

## Commands

### add

\`\`\`sh
node src/cli.mjs add --description <text> --amount <number> --category <name> [--date YYYY-MM-DD]
\`\`\`

Description and category must be non-empty, the amount must be a
number greater than zero, and the date (today when omitted) must be
a real calendar date. Categories are stored lower-cased, so \`Food\`
and \`food\` are the same category. Amounts are rounded to cents.

### list

\`\`\`sh
node src/cli.mjs list [--category <name>] [--month YYYY-MM]
\`\`\`

Lists expenses sorted by date, then id, with a count and total at
the end. Both filters can be combined.

### total

\`\`\`sh
node src/cli.mjs total [--month YYYY-MM] [--category <name>]
\`\`\`

With no options, prints the total per category and the grand
total. \`--month\` limits every figure to that month, and
\`--category\` prints just that category's total.

### delete

\`\`\`sh
node src/cli.mjs delete <id>
\`\`\`

Removes the expense with that id (\`remove\` works too). Ids are the
\`#n\` numbers shown by \`add\` and \`list\`. Deleting an id that does
not exist is an error and changes nothing.

## Data file

By default records live in \`expenses.json\` in the current
directory. Override it per command with \`--file <path>\`, or for a
whole shell session with the \`EXPENSES_FILE\` environment variable:

\`\`\`sh
node src/cli.mjs --file ~/money.json list
EXPENSES_FILE=~/money.json node src/cli.mjs list
\`\`\`

The file holds one JSON array:

\`\`\`json
[
  {
    "id": 1,
    "description": "Groceries",
    "amount": 42.5,
    "category": "food",
    "date": "2026-12-01"
  }
]
\`\`\`

A missing file reads as an empty list and is created on the first
\`add\`. A file that exists but is not a JSON array is reported as
an error rather than overwritten. Writes go to a temp file first
and are renamed into place, so an interrupted write cannot leave a
half-written data file.

## Project layout

- \`src/storage.mjs\` - load/save the JSON data file, plus
  add/list/remove of raw records.
- \`src/expenses.mjs\` - expense validation, filtering by category
  and month, totals by category, monthly totals, deletion. Pure
  functions over a records array, no file I/O.
- \`src/cli.mjs\` - argument parsing and the add/list/total/delete
  commands; wires storage and expenses together.
- \`test/expenses.test.mjs\` - validation, filtering, totals and
  deletion tests.
- \`test/storage.test.mjs\` - JSON round-trip, append, removal and
  corrupt-file tests, each in its own temp directory.

## Tests

\`\`\`sh
npm test
\`\`\`

That runs \`node --test\`, which discovers both test files. No
install step is needed because there are no dependencies.
`;

/**
 * The expense tracker app as { relativePath: contentString }.
 * A fresh object is returned on every call; the content strings
 * themselves are immutable and shared.
 */
export function trackerFiles() {
  return {
    'src/storage.mjs': STORAGE,
    'src/expenses.mjs': EXPENSES,
    'src/cli.mjs': CLI,
    'test/expenses.test.mjs': EXPENSES_TEST,
    'test/storage.test.mjs': STORAGE_TEST,
    'README.md': README,
  };
}
