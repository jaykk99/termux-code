// CLI command registry for the business feature suite.
import { AUTH_STOCK_COMMANDS } from './cli-auth-commands.mjs';
import { BILLING_COMMANDS } from './cli-billing-commands.mjs';
import { DATA_COMMANDS } from './cli-data-commands.mjs';

export const FEATURE_COMMANDS = {
  ...AUTH_STOCK_COMMANDS,
  ...BILLING_COMMANDS,
  ...DATA_COMMANDS,
};

export function featureCommandNames() {
  const names = Object.keys(FEATURE_COMMANDS);
  return names.sort();
}

export function describeFeatureCommand(name) {
  const command = FEATURE_COMMANDS[name];
  if (!command) return null;
  return `${String(name).padEnd(18)} ${command.help}`;
}

export function featureCommandHelpLines() {
  const names = featureCommandNames();
  return names.map((name) => describeFeatureCommand(name));
}

export function featureCommandCount() {
  const names = Object.keys(FEATURE_COMMANDS);
  return names.length;
}

export function findFeatureCommands(prefix) {
  const needle = String(prefix || '').toLowerCase();
  return featureCommandNames().filter((name) => name.startsWith(needle));
}

export function featureCommandsByGroup() {
  return {
    authStock: Object.keys(AUTH_STOCK_COMMANDS),
    billing: Object.keys(BILLING_COMMANDS),
    data: Object.keys(DATA_COMMANDS),
  };
}

export function validateFeatureCommands() {
  const invalid = [];
  for (const [name, command] of Object.entries(FEATURE_COMMANDS)) {
    if (!command || typeof command.run !== 'function') invalid.push(name);
    else if (typeof command.help !== 'string' || !command.help.trim()) invalid.push(name);
  }
  return { ok: invalid.length === 0, invalid, count: featureCommandCount() };
}

export function featureCommandAliases() {
  return {
    auth: 'login',
    stock: 'stock-list',
    invoices: 'invoice-list',
    payments: 'payment-record',
    reports: 'report-dashboard',
    audit: 'audit-list',
  };
}

export function resolveFeatureCommand(input) {
  const name = String(input || '').trim().toLowerCase();
  if (FEATURE_COMMANDS[name]) return FEATURE_COMMANDS[name];
  const matches = findFeatureCommands(name).filter((candidate) => candidate !== name);
  if (matches.length === 1) return FEATURE_COMMANDS[matches[0]];
  return null;
}

export function featureCommandSummary() {
  const validation = validateFeatureCommands();
  return { count: validation.count, groups: featureCommandsByGroup(), valid: validation.ok };
}

export function featureCommandHelpText() {
  const lines = featureCommandHelpLines();
  return lines.join('\n');
}

export function featureCommandsMatching(prefix) {
  const matches = findFeatureCommands(prefix);
  const names = matches.map((name) => String(name));
  return names;
}

export function featureCommandUsageLine(name) {
  const command = FEATURE_COMMANDS[name];
  if (!command) return '';
  const padded = String(name).padEnd(18);
  return `${padded} ${command.help}`;
}
