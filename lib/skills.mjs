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

/** Replace any earlier skills section so a resumed session never doubles it. */
export function withSkills(system, note) {
  const base = String(system ?? '').replace(/\n\n<!-- termux-code:skills:start -->\n[\s\S]*?\n<!-- termux-code:skills:end -->/g, '');
  return note ? base + note : base;
}
