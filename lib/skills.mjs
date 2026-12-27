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

/** Load the full SKILL.md for one skill by name, on explicit request. */
export async function readSkillByName(root, name, { home = os.homedir(), pluginSources = null } = {}) {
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
  return { ok: true, name: skill.name, description: skill.description, text, file: skill.file, scope: skill.scope };
}

/** Replace any earlier skills section so a resumed session never doubles it. */
export function withSkills(system, note) {
  const base = String(system ?? '').replace(/\n\n<!-- termux-code:skills:start -->\n[\s\S]*?\n<!-- termux-code:skills:end -->/g, '');
  return note ? base + note : base;
}
