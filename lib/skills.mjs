// Reusable skills: a folder with a SKILL.md that tells the agent how to do one
// kind of job (deploy steps, a review checklist, "how this repo does releases").
//
//   <project>/.termux-code/skills/<name>/SKILL.md   (this project)
//   ~/.termux-code/skills/<name>/SKILL.md           (every project)
//
// Only the name and a one-line description go into the system prompt; the model
// reads the full SKILL.md with read_file when the task matches. That keeps the
// prompt small on a phone no matter how many skills exist. A project skill
// shadows a user skill of the same name.
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const STATE_DIR = '.termux-code';
const NAME = /^[a-z0-9][a-z0-9._-]{0,63}$/i;
const START = '\n\n<!-- termux-code:skills:start -->\n';
const END = '\n<!-- termux-code:skills:end -->';
const MAX_LISTED = 30;

/** Pull `description:` out of optional --- frontmatter, else the first prose line. */
export function parseSkill(text) {
  const src = String(text ?? '');
  let body = src;
  let description = '';
  const fm = src.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?/);
  if (fm) {
    body = src.slice(fm[0].length);
    const d = fm[1].match(/^description:\s*(.+)$/im);
    if (d) description = d[1].trim().replace(/^["']|["']$/g, '');
  }
  if (!description) {
    const line = body.split('\n').map((l) => l.trim()).find((l) => l && !l.startsWith('#'));
    description = line ?? '';
  }
  return { description: description.slice(0, 160), body };
}

async function readSkillsDir(dir, scope) {
  let entries;
  try {
    entries = await fs.readdir(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  const out = [];
  for (const e of entries) {
    if (!e.isDirectory() || !NAME.test(e.name)) continue;
    const file = path.join(dir, e.name, 'SKILL.md');
    try {
      const { description } = parseSkill(await fs.readFile(file, 'utf8'));
      out.push({ name: e.name, description, file, scope });
    } catch {
      /* a folder without SKILL.md is not a skill */
    }
  }
  return out;
}

export async function listSkills(root, home = os.homedir()) {
  const user = await readSkillsDir(path.join(home, STATE_DIR, 'skills'), 'user');
  const project = await readSkillsDir(path.join(root, STATE_DIR, 'skills'), 'project');
  const byName = new Map();
  for (const s of [...user, ...project]) byName.set(s.name, s); // project wins
  return [...byName.values()].sort((a, b) => a.name.localeCompare(b.name));
}

/** The system-prompt section. Empty string when there are no skills. */
export function skillsNote(skills) {
  if (!skills?.length) return '';
  const shown = skills.slice(0, MAX_LISTED);
  const lines = shown.map((s) => `- ${s.name}${s.description ? ': ' + s.description : ''} (read ${s.file})`);
  const more = skills.length > shown.length ? `\n- …and ${skills.length - shown.length} more in the skills folders` : '';
  return (
    START +
    '## Skills\nThe user keeps reusable instructions for certain jobs. When a task matches one, read its SKILL.md with read_file first and follow it:\n' +
    lines.join('\n') +
    more +
    END
  );
}

const MAX_INLINE_SKILLS = 3;
const MAX_INLINE_BODY = 2000;
const MAX_INLINE_TOTAL = 6000;

function contentWords(text) {
  return String(text ?? '').toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length >= 3 && !SKILL_STOPWORDS.has(w));
}

const SKILL_STOPWORDS = new Set(
  'a an the and or for with to of in on at by is it its this that these those be are was were has have had do does did not no yes you your we our they their he she his her as from into over under after before when then than so such very just can could should would will shall may might must i me my us him them what which who whom how why where all any both each few more most other some only own same too'.split(' '),
);

/**
 * The skills section for a known user prompt. When the prompt matches a
 * skill (name/description words overlap the prompt), that skill's full
 * SKILL.md is inlined — small Horde models never read the file on their own
 * (live 2026-12-02: the model saw the list entry and still never read it),
 * so a list-only note is a dead letter for them. No match falls back to the
 * plain list. Bodies are capped so a big skill folder cannot bloat the
 * prompt.
 */
export async function skillsNoteForPrompt(root, prompt, home = os.homedir()) {
  const skills = await listSkills(root, home);
  if (!skills.length) return '';
  const promptWords = new Set(contentWords(prompt));
  const matched = skills.filter((s) => {
    const words = new Set([...contentWords(s.name), ...contentWords(s.description)]);
    for (const w of words) if (promptWords.has(w)) return true;
    return false;
  }).slice(0, MAX_INLINE_SKILLS);
  if (!matched.length) return skillsNote(skills);
  let used = 0;
  const bodies = [];
  for (const s of matched) {
    let body = '';
    try { body = parseSkill(await fs.readFile(s.file, 'utf8')).body.trim(); } catch { /* unreadable: list it only */ }
    if (!body) continue;
    const room = Math.min(MAX_INLINE_BODY, MAX_INLINE_TOTAL - used);
    if (room <= 0) break;
    bodies.push(`### ${s.name}\n${body.slice(0, room)}`);
    used += Math.min(body.length, room);
  }
  const listed = skillsNote(skills);
  if (!bodies.length) return listed;
  return listed.replace(END, `\n\nMatching skills, inlined — follow these directly, do not re-read the files:\n${bodies.join('\n\n')}${END}`);
}

/** Replace any earlier skills section so a resumed session never doubles it. */
export function withSkills(system, note) {
  const base = String(system ?? '').replace(/\n\n<!-- termux-code:skills:start -->\n[\s\S]*?\n<!-- termux-code:skills:end -->/g, '');
  return note ? base + note : base;
}
