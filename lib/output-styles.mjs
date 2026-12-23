/**
 * Output styles: how much detail the assistant gives in answers and in
 * context summaries. Stored in `.termux-code/settings.json` (project) with a
 * user-level fallback, never in a plugin file.
 *
 *   concise  short answers, shorter summaries
 *   normal   balanced (default)
 *   detailed longer explanations, longer summaries
 */
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { writeFileAtomic } from './atomic-write.mjs';

const STATE_DIR = '.termux-code';
const SETTINGS = 'settings.json';

export const OUTPUT_STYLES = Object.freeze({
  concise: Object.freeze({
    name: 'concise',
    description: 'Short answers and shorter summaries.',
    prompt: '## Output style: concise\nAnswer in the fewest useful lines. Lead with the result, list only changed files and test results, and skip background, repetition and filler. Keep final answers to about 6 lines or 120 words unless the user asks for more.',
    summaryMaxChars: 800,
    summaryInstruction: 'Write the summary in at most 120 words / 800 characters.',
  }),
  normal: Object.freeze({
    name: 'normal',
    description: 'Balanced answers and summaries.',
    prompt: '## Output style: normal\nGive a clear, balanced answer: what changed, what was verified and anything still open. Use short paragraphs or bullets and skip filler.',
    summaryMaxChars: 2000,
    summaryInstruction: 'Write the summary in at most 250 words / 2000 characters.',
  }),
  detailed: Object.freeze({
    name: 'detailed',
    description: 'Thorough explanations and longer summaries.',
    prompt: '## Output style: detailed\nExplain the reasoning, include the important trade-offs and edge cases, and list verification evidence explicitly. Keep it organized with headings when that helps.',
    summaryMaxChars: 4000,
    summaryInstruction: 'Write a thorough summary, up to about 700 words / 4000 characters, naming decisions, files, evidence and open risks.',
  }),
});

export const OUTPUT_STYLE_NAMES = Object.freeze(Object.keys(OUTPUT_STYLES));

export function normalizeStyleName(name) {
  const key = String(name ?? '').trim().toLowerCase();
  return Object.hasOwn(OUTPUT_STYLES, key) ? key : null;
}

/** Marker-wrapped section applied to the system prompt. */
export function styleNote(style) {
  const key = normalizeStyleName(style) || 'normal';
  return '\n\n<!-- termux-code:style:start -->\n' + OUTPUT_STYLES[key].prompt + '\n<!-- termux-code:style:end -->';
}

/** Replace any earlier style section so a refresh never doubles it. */
export function withStyle(system, style) {
  const base = String(system ?? '').replace(/\n\n<!-- termux-code:style:start -->\n[\s\S]*?\n<!-- termux-code:style:end -->/g, '');
  return base + styleNote(style);
}

/** Summary guidance for the compactor prompt. */
export function styleSummaryInstruction(style) {
  const key = normalizeStyleName(style) || 'normal';
  return '\n\n' + OUTPUT_STYLES[key].summaryInstruction;
}

export function styleSummaryMaxChars(style) {
  const key = normalizeStyleName(style) || 'normal';
  return OUTPUT_STYLES[key].summaryMaxChars;
}

async function readSettings(file) {
  try {
    const raw = await fs.readFile(file, 'utf8');
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

export async function loadOutputStyle(root, { home = os.homedir() } = {}) {
  const project = await readSettings(path.join(path.resolve(root), STATE_DIR, SETTINGS));
  const fromProject = normalizeStyleName(project.outputStyle ?? project.output_style);
  if (fromProject) return fromProject;
  if (home) {
    const user = await readSettings(path.join(home, STATE_DIR, SETTINGS));
    const fromUser = normalizeStyleName(user.outputStyle ?? user.output_style);
    if (fromUser) return fromUser;
  }
  return 'normal';
}

/** Save outputStyle in the project settings file, preserving every other key. */
export async function saveOutputStyle(root, style, { home = os.homedir() } = {}) {
  const key = normalizeStyleName(style);
  if (!key) {
    return { ok: false, error: `Unknown style "${style}". Choose: ${OUTPUT_STYLE_NAMES.join(', ')}.` };
  }
  const dir = path.join(path.resolve(root), STATE_DIR);
  const file = path.join(dir, SETTINGS);
  const current = await readSettings(file);
  const next = { ...current, outputStyle: key };
  try {
    await writeFileAtomic(file, JSON.stringify(next, null, 2) + '\n', { mode: 0o600 });
    return { ok: true, style: key, file, home };
  } catch (err) {
    return { ok: false, error: err?.message || 'could not save settings' };
  }
}
