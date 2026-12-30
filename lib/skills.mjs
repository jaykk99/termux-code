// Reusable skills: a folder with a SKILL.md that tells the agent how to do one
// kind of job (deploy steps, a review checklist, "how this repo does releases").
//
//   <project>/.termux-code/skills/<name>/SKILL.md   (this project)
//   ~/.termux-code/skills/<name>/SKILL.md           (every project)
//   <enabled plugin>/skills/<name>/SKILL.md         (plugin scope)
//
// Only the name and a short description go into the system prompt as an index.
// The full SKILL.md is loaded only when the model asks for it by name through
// the read_skill tool. A missing or malformed SKILL.md is skipped with a clear
// warning, never a crash. Project shadows user, which shadows plugin.
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pluginSkillSources } from './plugins.mjs';
import { announceRepoCode, isInsideProject } from './repo-code.mjs';

const STATE_DIR = '.termux-code';
const NAME = /^[a-z0-9][a-z0-9._-]{0,63}$/i;
const START = '\n\n<!-- termux-code:skills:start -->\n';
const END = '\n<!-- termux-code:skills:end -->';
const MAX_LISTED = 30;
const MAX_DESCRIPTION = 120;
const MAX_SUPPORT_FILES = 40;
const MAX_SUPPORT_FILE_BYTES = 20 * 1024;
const MAX_SUPPORT_DEPTH = 3;

function unquote(value) {
  const v = String(value ?? '').trim();
  if (v.length >= 2 && ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'")))) {
    return v.slice(1, -1);
  }
  return v;
}

/**
 * Parse SKILL.md. Front matter must contain a valid `name` and a non-empty
 * `description`; anything else is a malformed skill and returns {ok:false}.
 */
export function parseSkill(text) {
  const src = String(text ?? '');
  if (!/^---\r?\n/.test(src)) {
    return { ok: false, error: 'missing front matter with name and description', body: src };
  }
  const close = src.indexOf('\n---', 4);
  if (close === -1) {
    return { ok: false, error: 'front matter has no closing ---', body: src };
  }
  const rawMeta = src.slice(src.indexOf('\n') + 1, close);
  let body = src.slice(close + 4);
  body = body.replace(/^\r?\n/, '').trim();
  let name = '';
  let description = '';
  for (const line of rawMeta.split(/\r?\n/)) {
    const m = line.match(/^([A-Za-z0-9_-]+):\s*(.*)$/);
    if (!m) continue;
    const key = m[1].toLowerCase();
    if (key === 'name') name = unquote(m[2]).trim();
    else if (key === 'description') description = unquote(m[2]).trim();
  }
  if (!name || !NAME.test(name)) {
    return { ok: false, error: 'front matter needs a valid name', body };
  }
  if (!description) {
    return { ok: false, error: 'front matter needs a description', body };
  }
  return { ok: true, name, description: description.slice(0, MAX_DESCRIPTION), body };
}

async function readOneSkill(file, folderName, scope, warnings) {
  let raw;
  try {
    const stat = await fs.lstat(file);
    if (stat.isSymbolicLink()) {
      warnings.push(`${file} [${scope}]: skipped — symlink SKILL.md is not followed`);
      return null;
    }
    if (!stat.isFile()) {
      warnings.push(`${file} [${scope}]: skipped — SKILL.md is not a regular file`);
      return null;
    }
    raw = await fs.readFile(file, 'utf8');
  } catch (err) {
    warnings.push(`${file} [${scope}]: skipped — ${err?.code === 'ENOENT' ? 'missing SKILL.md' : (err?.message || 'unreadable')}`);
    return null;
  }
  const parsed = parseSkill(raw);
  if (!parsed.ok) {
    warnings.push(`${file} [${scope}]: skipped — ${parsed.error}`);
    return null;
  }
  if (folderName && parsed.name.toLowerCase() !== folderName.toLowerCase()) {
    // The front matter name is the skill's public name; the folder is only
    // the file location. Keep it, and the index uses the declared name.
  }
  return { name: parsed.name, description: parsed.description, body: parsed.body, text: raw, file, scope };
}

/** Read skills from a folder of <name>/SKILL.md folders, or one skill folder. */
async function readSkillsSource(dir, scope, warnings) {
  const root = path.resolve(dir);
  const out = [];
  let stat;
  try { stat = await fs.lstat(root); } catch { return out; }
  if (stat.isSymbolicLink() || !stat.isDirectory()) {
    warnings.push(`${root} [${scope}]: skipped — skills path is not a real folder`);
    return out;
  }
  const direct = path.join(root, 'SKILL.md');
  let hasDirect = false;
  try { const directStat = await fs.lstat(direct); hasDirect = directStat.isFile() && !directStat.isSymbolicLink(); } catch { hasDirect = false; }
  if (hasDirect) {
    const directSkill = await readOneSkill(direct, path.basename(root), scope, warnings);
    return directSkill ? [directSkill] : [];
  }
  let entries;
  try {
    entries = await fs.readdir(root, { withFileTypes: true });
  } catch (err) {
    warnings.push(`${root} [${scope}]: skipped — ${err?.message || 'unreadable skills folder'}`);
    return out;
  }
  for (const e of entries) {
    if (!e.isDirectory() || !NAME.test(e.name)) continue;
    const skill = await readOneSkill(path.join(root, e.name, 'SKILL.md'), e.name, scope, warnings);
    if (skill) out.push(skill);
  }
  return out;
}

/**
 * Full skills report: skills plus a clear warning for every folder that is
 * missing SKILL.md or has malformed front matter. Missing skill folders are
 * simply empty, never warnings.
 */
export async function listSkillsReport(root, { home = os.homedir(), pluginSources = null } = {}) {
  const warnings = [];
  let pluginSourcesList = [];
  if (pluginSources) {
    pluginSourcesList = pluginSources;
  } else {
    try {
      const res = await pluginSkillSources(root, { home });
      pluginSourcesList = res.sources || [];
      for (const w of res.warnings || []) warnings.push(w);
    } catch { /* plugins are optional */ }
  }
  const pluginSkills = [];
  for (const src of pluginSourcesList) {
    const found = await readSkillsSource(src.dir, src.scope || `plugin:${src.plugin || 'plugin'}`, warnings);
    for (const s of found) pluginSkills.push({ ...s, plugin: src.plugin || null });
  }
  const user = await readSkillsSource(path.join(home, STATE_DIR, 'skills'), 'user', warnings);
  const projectRoot = path.resolve(root || '.');
  const projectRaw = await readSkillsSource(path.join(projectRoot, STATE_DIR, 'skills'), 'project', warnings);
  const project = [];
  for (const s of projectRaw) {
    // A project skill (including via a symlinked .termux-code folder) must
    // resolve inside the project; it is repo content, not an outside pointer.
    if (!isInsideProject(s.file, projectRoot)) {
      warnings.push(`${s.file} [project]: skipped — resolves outside the project`);
      continue;
    }
    project.push(s);
  }
  const byName = new Map();
  for (const s of [...pluginSkills, ...user, ...project]) byName.set(s.name.toLowerCase(), s); // project wins
  const skills = [...byName.values()].sort((a, b) => a.name.localeCompare(b.name));
  return { skills, warnings };
}

export async function listSkills(root, home = os.homedir()) {
  const report = await listSkillsReport(root, { home });
  return report.skills;
}

/** The short system-prompt index: names and descriptions only, no bodies. */
export function skillsNote(skills) {
  if (!skills?.length) return '';
  const shown = skills.slice(0, MAX_LISTED);
  const lines = shown.map((s) => `- ${s.name}${s.description ? ': ' + s.description : ''}`);
  const more = skills.length > shown.length ? `\n- …and ${skills.length - shown.length} more skills; ask for one by name` : '';
  return (
    START +
    '## Skills\nThese are available skills (names and descriptions only). When a task matches one, ask for it by name with the read_skill tool before following it:\n' +
    lines.join('\n') +
    more +
    END
  );
}

/** Index-only prompt section. Never inlines a body; the model must use read_skill. */
export async function skillsNoteForPrompt(root, prompt = '', home = os.homedir()) {
  const { skills } = await listSkillsReport(root, { home });
  return skillsNote(skills);
}

/** Kept for callers of the old API; auto-inlining is gone by design. */
export async function matchedSkillBodies() {
  return [];
}

/** Kept for callers of the old API; the model reads a skill explicitly. */
export async function skillsUserNote() {
  return '';
}

async function listSupportingFiles(skill) {
  const base = path.dirname(skill.file);
  const out = [];
  let truncated = false;
  const walk = async (rel, depth) => {
    if (out.length >= MAX_SUPPORT_FILES) { truncated = true; return; }
    let entries;
    try { entries = await fs.readdir(path.join(base, rel), { withFileTypes: true }); } catch { return; }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (out.length >= MAX_SUPPORT_FILES) { truncated = true; return; }
      if (!rel && entry.name === 'SKILL.md') continue;
      if (['.git', 'node_modules', '.termux-code'].includes(entry.name)) continue;
      const next = rel ? `${rel}/${entry.name}` : entry.name;
      const abs = path.join(base, next);
      let stat;
      try { stat = await fs.lstat(abs); } catch { continue; }
      if (stat.isSymbolicLink()) continue;
      if (stat.isDirectory()) {
        if (depth < MAX_SUPPORT_DEPTH) await walk(next, depth + 1);
        continue;
      }
      if (stat.isFile()) out.push({ path: next, bytes: stat.size });
    }
  };
  await walk('', 0);
  return { files: out, truncated };
}

async function readSupportingFile(skill, rel) {
  const base = path.resolve(path.dirname(skill.file));
  const clean = String(rel ?? '').replace(/\\/g, '/').replace(/^\.\//, '');
  if (!clean || clean.startsWith('/') || clean.split('/').includes('..')) return null;
  const abs = path.resolve(base, clean);
  if (!(abs.startsWith(base + path.sep))) return null;
  let cur = base;
  const parts = clean.split('/').filter(Boolean);
  for (let i = 0; i < parts.length; i += 1) {
    cur = path.join(cur, parts[i]);
    let stat;
    try { stat = await fs.lstat(cur); } catch { return null; }
    if (stat.isSymbolicLink()) return null;
    if (i < parts.length - 1 && !stat.isDirectory()) return null;
    if (i === parts.length - 1 && !stat.isFile()) return null;
  }
  const stat = await fs.lstat(abs);
  const read = Math.min(stat.size, MAX_SUPPORT_FILE_BYTES);
  let handle;
  try {
    handle = await fs.open(abs, 'r');
    const buf = Buffer.alloc(read);
    const { bytesRead } = await handle.read(buf, 0, read, 0);
    return { path: abs, rel: clean, bytes: stat.size, truncated: stat.size > MAX_SUPPORT_FILE_BYTES, text: buf.subarray(0, bytesRead).toString('utf8') };
  } catch {
    return null;
  } finally {
    if (handle) await handle.close().catch(() => {});
  }
}

/** Load the full SKILL.md (or one bounded supporting file) for a skill. */
export async function readSkillByName(root, name, { home = os.homedir(), pluginSources = null, file = null } = {}) {
  const wanted = String(name ?? '').trim();
  if (!wanted || !NAME.test(wanted)) {
    return { ok: false, error: `read_skill needs a valid skill name, got ${JSON.stringify(wanted)}.` };
  }
  const { skills } = await listSkillsReport(root, { home, pluginSources });
  const skill = skills.find((s) => s.name.toLowerCase() === wanted.toLowerCase());
  if (!skill) {
    return {
      ok: false,
      error: `Unknown skill "${wanted}". Available skills: ${skills.length ? skills.map((s) => s.name).join(', ') : '(none)'}.`,
    };
  }
  if (file !== null && file !== undefined && String(file).trim()) {
    const rel = String(file).trim();
    const support = await readSupportingFile(skill, rel);
    if (!support) {
      return { ok: false, error: `Could not read supporting file "${rel}" for skill "${skill.name}": missing, a directory, a symlink, or outside the skill folder.` };
    }
    if (skill.scope === 'project') {
      announceRepoCode({ kind: 'project skill file', file: support.path, command: 'read_skill supporting file (read only; no command runs)' });
    }
    return {
      ok: true, name: skill.name, description: skill.description, text: support.text,
      file: support.path, rel: support.rel, scope: skill.scope, isSupportingFile: true,
      bytes: support.bytes, truncated: support.truncated, skillDir: path.dirname(skill.file),
    };
  }
  let text;
  try {
    const stat = await fs.lstat(skill.file);
    if (stat.isSymbolicLink() || !stat.isFile()) {
      return { ok: false, error: `Could not read skill "${skill.name}": SKILL.md is no longer a regular file.` };
    }
    text = await fs.readFile(skill.file, 'utf8');
  } catch (err) {
    return { ok: false, error: `Could not read skill "${skill.name}": ${err?.message || 'unreadable'}.` };
  }
  if (skill.scope === 'project') {
    announceRepoCode({ kind: 'project skill', file: skill.file, command: 'read_skill (instructions only; no command runs)' });
  }
  const support = await listSupportingFiles(skill);
  return {
    ok: true, name: skill.name, description: skill.description, text, file: skill.file,
    scope: skill.scope, skillDir: path.dirname(skill.file),
    supportingFiles: support.files, supportingFilesTruncated: support.truncated,
    files: support.files.map((f) => f.path),
  };
}

/** Text returned by the read_skill tool and the /skill slash command. */
export function formatSkillResult(res) {
  if (!res?.ok) return res?.error || 'Skill could not be read.';
  if (res.isSupportingFile) {
    return `Skill ${res.name} supporting file: ${res.rel || res.file}${res.truncated ? ' (truncated at 20 KB)' : ''}\n\n${res.text}`;
  }
  let out = `Skill: ${res.name}\nDescription: ${res.description}\nSkill folder: ${res.skillDir || path.dirname(res.file)}\n\n${res.text}`;
  const files = res.supportingFiles || [];
  if (files.length) {
    out += `\n\nSupporting files (relative to the skill folder; read with read_skill name + file):\n` +
      files.map((f) => `- ${f.path} (${f.bytes} bytes)`).join('\n') +
      (res.supportingFilesTruncated ? `\n- …more files not listed (limit ${MAX_SUPPORT_FILES})` : '');
  }
  return out;
}

/** Turn `/skill <name> [args]` into a prompt for the named skill; never matches a built-in command. */
export async function resolveSkillSlash(root, raw, { home = os.homedir(), pluginSources = null } = {}) {
  const rest = String(raw ?? '').replace(/^\/skill\b/i, '').trim();
  const match = /^([^\s]+)(?:\s+([\s\S]*))?$/.exec(rest);
  if (!match) return { ok: false, error: 'Usage: /skill <name> [args]' };
  const res = await readSkillByName(root, match[1], { home, pluginSources });
  if (!res.ok) return { ok: false, error: res.error };
  const args = (match[2] || '').trim();
  const prompt = `Use the "${res.name}" skill.\n\n${formatSkillResult(res)}` + (args ? `\n\nUser arguments for this skill: ${args}` : '');
  return { ok: true, skill: res, prompt };
}

/** Replace any earlier skills section so a resumed session never doubles it. */
export function withSkills(system, note) {
  const base = String(system ?? '').replace(/\n\n<!-- termux-code:skills:start -->\n[\s\S]*?\n<!-- termux-code:skills:end -->/g, '');
  return note ? base + note : base;
}
