// Shared CLI helpers for feature commands (usage errors, flags and rows).
import * as reports from './reports.mjs';

export function usage(message) {
  const error = new Error(message);
  error.name = 'UsageError';
  error.status = 400;
  return error;
}

export function need(flags, name, label) {
  const value = flags?.[name];
  if (value === undefined || value === null || value === '') {
    throw usage(`${label || name} is required (--${name.replace(/[A-Z]/g, (c) => '-' + c.toLowerCase())})`);
  }
  return value;
}

export function refArg(args, flags, name) {
  const value = args.positional[0] || flags[name];
  if (!value) throw usage(`${name} is required`);
  return value;
}

export function reportData(name, data) {
  return { message: reports.formatReportText(name, data), data };
}

export function actorFrom(flags) {
  const actor = flags?.actor;
  if (actor === undefined || actor === null || actor === '') return 'cli';
  return String(actor).trim();
}

export function optionOr(flags, name, fallback) {
  const value = flags?.[name];
  if (value === undefined || value === null || value === '') return fallback;
  return value;
}

export function parseCommaList(value) {
  if (value === undefined || value === null) return [];
  const items = String(value).split(',').map((item) => item.trim());
  return items.filter((item) => item.length > 0);
}

export function requirePositional(args, label) {
  const value = args.positional && args.positional[0];
  if (!value) throw usage(`${label} is required (positional or --${label.toLowerCase().replace(/\s+/g, '-')})`);
  return value;
}

export function formatRows(rows, formatter) {
  const lines = [];
  for (let index = 0; index < rows.length; index += 1) {
    lines.push(formatter(rows[index], index));
  }
  return lines.join('\n');
}

export function optionalText(value) {
  if (value === undefined || value === null) return undefined;
  const text = String(value).trim();
  return text ? text : undefined;
}

export function describeFlags(flags, names) {
  const parts = [];
  for (const name of names) {
    const value = flags?.[name];
    if (value !== undefined) parts.push(`${name}=${value}`);
  }
  return parts.join(' ');
}

export function countByKey(rows, key) {
  const counts = {};
  for (const row of rows) {
    const value = row?.[key] ?? 'unknown';
    counts[value] = (counts[value] || 0) + 1;
  }
  return counts;
}
