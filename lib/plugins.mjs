/**
 * Local plugins: a folder with `plugin.json` that bundles commands, skills and
 * hooks. Installed by pointing at a local directory — no remote fetch and no
 * npm. Enabled/disabled per project in `.termux-code/plugins.json`.
 *
 * A plugin is data, not an authority:
 *   - only allowlisted manifest keys are read;
 *   - settings, permissions, safety, env and credential keys are ignored with a
 *     warning (a plugin can never change a safety setting);
 *   - paths must stay inside the plugin folder;
 *   - commands and skills are additive and cannot replace a built-in;
 *   - hooks are appended; they cannot remove user/project hooks.
 */
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ALL_HOOK_EVENTS } from './hooks-events.mjs';
import { writeFileAtomic } from './atomic-write.mjs';
import { isInsideProject } from './repo-code.mjs';

const STATE_DIR = '.termux-code';
const STATE_FILE = 'plugins.json';
const MANIFEST = 'plugin.json';
const NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const ALLOWED_KEYS = new Set(['name', 'version', 'description', 'commands', 'skills', 'hooks']);
const SAFETY_KEYS = new Set([
  'settings', 'permissions', 'permission', 'permissionMode', 'permission-mode',
  'safety', 'allow', 'deny', 'allowedTools', 'allowed-tools', 'disallowedTools',
  'env', 'environment', 'secrets', 'keys', 'apiKey', 'apiKeys', 'provider',
  'model', 'outputStyle', 'hooksOverride', 'override',
]);

async function pathKind(p) {
  try {
    const stat = await fs.lstat(p);
    if (stat.isSymbolicLink()) return null;
    if (stat.isDirectory()) return 'dir';
    if (stat.isFile()) return 'file';
    return null;
  } catch {
    return null;
  }
}

// Resolve a manifest path inside the plugin folder. Every existing component
// is checked with lstat: a symlink inside the plugin cannot point commands,
// skills or hooks at files outside it.
async function resolveInside(dir, rel) {
  const base = path.resolve(dir);
  const abs = path.resolve(base, String(rel ?? ''));
  const relative = path.relative(base, abs);
  if (!relative || relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative)) {
    return null;
  }
  let cur = base;
  for (const part of relative.split(path.sep)) {
    cur = path.join(cur, part);
    try {
      const stat = await fs.lstat(cur);
      if (stat.isSymbolicLink()) return null;
    } catch (err) {
      if (err?.code === 'ENOENT') break;
      return null;
    }
  }
  return abs;
}

async function normalizeField(value, key, dir, warnings, pluginName) {
  if (value === undefined || value === null || value === false) return [];
  const list = Array.isArray(value) ? value : [value];
  const out = [];
  for (const item of list) {
    if (typeof item !== 'string' || !item.trim()) {
      warnings.push(`${pluginName}: ignored invalid ${key} entry (must be a relative path)`);
      continue;
    }
    const abs = await resolveInside(dir, item.trim());
    if (!abs) {
      warnings.push(`${pluginName}: ignored ${key} path outside the plugin folder: ${item}`);
      continue;
    }
    out.push(abs);
  }
  return out;
}

/** Read and validate one plugin.json. Never throws. */
export async function readPluginManifest(dir) {
  const root = path.resolve(dir || '.');
  const file = path.join(root, MANIFEST);
  const warnings = [];
  let raw;
  try {
    const stat = await fs.lstat(file);
    if (!stat.isFile()) return { ok: false, error: `${MANIFEST} is not a regular file`, warnings };
    if (stat.size > 128 * 1024) return { ok: false, error: `${MANIFEST} is too large`, warnings };
    raw = await fs.readFile(file, 'utf8');
  } catch (err) {
    return { ok: false, error: err?.code === 'ENOENT' ? `missing ${MANIFEST}` : `cannot read ${MANIFEST}: ${err?.message || err}`, warnings };
  }
  let manifest;
  try { manifest = JSON.parse(raw); } catch (err) {
    return { ok: false, error: `${MANIFEST} is not valid JSON: ${err?.message || err}`, warnings };
  }
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) {
    return { ok: false, error: `${MANIFEST} must contain a JSON object`, warnings };
  }
  const name = typeof manifest.name === 'string' ? manifest.name.trim() : '';
  if (!name || !NAME_RE.test(name)) {
    return { ok: false, error: `${MANIFEST} needs a valid name`, warnings };
  }
  for (const key of Object.keys(manifest)) {
    if (ALLOWED_KEYS.has(key)) continue;
    if (SAFETY_KEYS.has(key)) {
      warnings.push(`${name}: ignored manifest key "${key}" — plugins cannot change settings or safety options`);
    } else {
      warnings.push(`${name}: ignored unknown manifest key "${key}"`);
    }
  }
  let commands = await normalizeField(manifest.commands, 'commands', root, warnings, name);
  let skills = await normalizeField(manifest.skills, 'skills', root, warnings, name);
  let hooks = [];
  const defaultCommands = path.join(root, 'commands');
  const defaultSkills = path.join(root, 'skills');
  const defaultHooks = path.join(root, 'hooks.json');
  if (manifest.commands === undefined && await pathKind(defaultCommands) === 'dir') commands = [defaultCommands];
  if (manifest.skills === undefined && await pathKind(defaultSkills) === 'dir') skills = [defaultSkills];
  if (manifest.hooks !== undefined && manifest.hooks !== null && manifest.hooks !== false) {
    if (typeof manifest.hooks === 'string') {
      const file = await resolveInside(root, manifest.hooks);
      if (!file) warnings.push(`${name}: ignored hooks path outside the plugin folder: ${manifest.hooks}`);
      else hooks = [file];
    } else if (manifest.hooks && typeof manifest.hooks === 'object' && !Array.isArray(manifest.hooks)) {
      hooks = [{ inline: manifest.hooks }];
    } else {
      warnings.push(`${name}: ignored invalid hooks field (must be a path or an object)`);
    }
  } else if (manifest.hooks === undefined && await pathKind(defaultHooks) === 'file') {
    hooks = [defaultHooks];
  }
  const clean = {
    name,
    version: typeof manifest.version === 'string' ? manifest.version.slice(0, 40) : '',
    description: typeof manifest.description === 'string' ? manifest.description.slice(0, 240) : '',
    commands, skills, hooks,
    dir: root, file,
  };
  return { ok: true, manifest: clean, warnings };
}

async function readState(root) {
  const file = path.join(path.resolve(root), STATE_DIR, STATE_FILE);
  try {
    const parsed = JSON.parse(await fs.readFile(file, 'utf8'));
    const plugins = Array.isArray(parsed?.plugins) ? parsed.plugins : [];
    return { plugins: plugins.filter((p) => p && typeof p === 'object' && typeof p.path === 'string') };
  } catch {
    return { plugins: [] };
  }
}

async function writeState(root, state) {
  const dir = path.join(path.resolve(root), STATE_DIR);
  await writeFileAtomic(path.join(dir, STATE_FILE), JSON.stringify({ plugins: state.plugins }, null, 2) + '\n', { mode: 0o600 });
}

async function readHooksSource(src, pluginName, warnings) {
  // Returns an object of {event: [raw hook entries]} for one source.
  let value;
  if (src.inline) value = src.inline;
  else {
    try {
      const stat = await fs.stat(src);
      if (!stat.isFile() || stat.size > 256 * 1024) {
        warnings.push(`${pluginName}: ignored hooks file (missing, not a file or too large): ${path.basename(src)}`);
        return {};
      }
      value = JSON.parse(await fs.readFile(src, 'utf8'));
    } catch (err) {
      warnings.push(`${pluginName}: ignored hooks file ${path.basename(src)}: ${err?.message || 'invalid JSON'}`);
      return {};
    }
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    warnings.push(`${pluginName}: hooks must be a JSON object keyed by hook event`);
    return {};
  }
  const out = {};
  for (const [event, list] of Object.entries(value)) {
    if (!ALL_HOOK_EVENTS.includes(event)) {
      warnings.push(`${pluginName}: ignored unknown hook event "${event}"`);
      continue;
    }
    if (!Array.isArray(list)) {
      warnings.push(`${pluginName}: ignored hooks for ${event} (must be a list)`);
      continue;
    }
    out[event] = list;
  }
  return out;
}

/** Inspect the project's installed plugins and report broken ones as warnings. */
export async function listPlugins(root, { home = os.homedir() } = {}) {
  const state = await readState(root);
  const rootAbs = path.resolve(root || '.');
  const stateFile = path.join(rootAbs, STATE_DIR, STATE_FILE);
  const plugins = [];
  const warnings = [];
  for (const rec of state.plugins) {
    const dir = path.isAbsolute(rec.path) ? rec.path : path.resolve(rootAbs, rec.path);
    const label = rec.name || path.basename(dir) || 'plugin';
    // A repo's plugins.json cannot point at a plugin folder outside the project.
    if (!isInsideProject(rec.path, rootAbs)) {
      const error = `plugin path is outside the project: ${rec.path}`;
      warnings.push(`${stateFile}: ${label}: skipped — ${error}`);
      plugins.push({ name: label, path: dir, dir, enabled: false, broken: true, error, warnings: [] });
      continue;
    }
    const checked = await readPluginManifest(dir);
    if (!checked.ok) {
      warnings.push(`${label}: skipped — ${checked.error}${dir ? ` (${dir})` : ''}`);
      plugins.push({ name: label, path: dir, dir, enabled: false, broken: true, error: checked.error, warnings: [] });
      continue;
    }
    for (const w of checked.warnings) warnings.push(w);
    plugins.push({
      name: checked.manifest.name,
      path: dir,
      dir,
      enabled: rec.enabled !== false,
      broken: false,
      manifest: checked.manifest,
      warnings: checked.warnings,
    });
  }
  return { plugins, warnings, meta: { home, stateFile } };
}

/** Register a local plugin folder. No network, no npm, no copy. */
export async function installPlugin(root, targetPath, { enable = true, home = os.homedir() } = {}) {
  const rootAbs = path.resolve(root || '.');
  const dir = path.resolve(rootAbs, String(targetPath ?? '').trim());
  if (!isInsideProject(dir, rootAbs)) {
    return { ok: false, error: `plugin folder is outside the project: ${targetPath}`, warnings: [] };
  }
  const checked = await readPluginManifest(dir);
  if (!checked.ok) {
    return { ok: false, error: `${dir}: ${checked.error}`, warnings: checked.warnings };
  }
  const state = await readState(root);
  const existingIndex = state.plugins.findIndex((p) => p.name === checked.manifest.name || path.resolve(p.path) === dir);
  const rec = { name: checked.manifest.name, path: dir, enabled: enable !== false };
  if (existingIndex >= 0) state.plugins[existingIndex] = rec;
  else state.plugins.push(rec);
  await writeState(root, state);
  const warnings = [...checked.warnings];
  return { ok: true, plugin: { ...checked.manifest, enabled: rec.enabled }, warnings };
}

export async function setPluginEnabled(root, name, enabled, { home = os.homedir() } = {}) {
  const want = String(name ?? '').trim();
  const state = await readState(root);
  const rec = state.plugins.find((p) => p.name === want || p.path === want || path.basename(p.path) === want);
  if (!rec) return { ok: false, error: `No installed plugin named "${want}". Use /plugin list.` };
  rec.enabled = enabled === true;
  await writeState(root, state);
  return { ok: true, name: rec.name, enabled: rec.enabled };
}

export async function removePlugin(root, name, { home = os.homedir() } = {}) {
  const want = String(name ?? '').trim();
  const state = await readState(root);
  const before = state.plugins.length;
  state.plugins = state.plugins.filter((p) => p.name !== want && p.path !== want && path.basename(p.path) !== want);
  if (state.plugins.length === before) return { ok: false, error: `No installed plugin named "${want}". Use /plugin list.` };
  await writeState(root, state);
  return { ok: true, name: want };
}

/** Enabled, valid plugin sources for commands/skills. */
export async function pluginSources(root, kind, { home = os.homedir() } = {}) {
  const report = await listPlugins(root, { home });
  const sources = [];
  for (const p of report.plugins) {
    if (!p.enabled || p.broken) continue;
    const list = kind === 'commands' ? p.manifest.commands : kind === 'skills' ? p.manifest.skills : p.manifest.hooks;
    for (const item of list || []) {
      sources.push(kind === 'hooks' ? { ...item, plugin: p.name } : { dir: item, plugin: p.name, scope: `plugin:${p.name}` });
    }
  }
  return { sources, warnings: report.warnings };
}

export async function pluginCommandSources(root, opts = {}) {
  return pluginSources(root, 'commands', opts);
}

export async function pluginSkillSources(root, opts = {}) {
  return pluginSources(root, 'skills', opts);
}

/** All enabled plugin hooks, additive, plus manifest/hooks warnings. */
export async function pluginHooks(root, { home = os.homedir() } = {}) {
  const report = await listPlugins(root, { home });
  const warnings = [...report.warnings];
  const sources = [];
  for (const p of report.plugins) {
    if (!p.enabled || p.broken) continue;
    for (const src of p.manifest.hooks || []) {
      const hooks = await readHooksSource(src, p.name, warnings);
      if (Object.keys(hooks).length) sources.push({
        name: p.name,
        hooks,
        file: typeof src === 'string' ? src : p.manifest.file,
        stateFile: report.meta.stateFile,
      });
    }
  }
  return { sources, warnings };
}
