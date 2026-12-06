import { mkdtemp, writeFile, rm, lstat, readFile } from 'node:fs/promises';
import path from 'node:path';
import { createInterface } from 'node:readline';

// A one-shot run cannot answer an interview. If the workspace already holds
// the answers (a brief file the user wrote), use those instead of stopping.
const BRIEF_FILES = ['brief.md', 'BRAND.md', 'brand.md', 'brand-brief.md'];
const BRIEF_LIMIT = 64 * 1024;

/** The first readable brand brief in the workspace, or null. */
export async function findBrandBrief(root) {
  for (const rel of BRIEF_FILES) {
    const file = path.join(root, rel);
    try {
      const info = await lstat(file);
      if (!info.isFile() || info.size > BRIEF_LIMIT) continue;
      const text = await readFile(file, 'utf8');
      if (text.trim()) return { rel, text };
    } catch { /* not there */ }
  }
  return null;
}

const questions = [
  'What is the brand name?',
  'Who is the audience?',
  'What two-letter monogram should appear on the mark?',
  'What accent colour should it use (six-digit hex, e.g. #2563eb)?',
  'Should the lettering be modern, classic, or technical?',
];

// An explicit interview is a conversation turn of its own. Design files come
// after the user's answers. Leave the visual direction open until then.
export function brandInterview(prompt) {
  const text = String(prompt || '');
  if (!/\b(?:interview|ask) me\b/i.test(text) ||
      !/\b(?:5|five)\s+(?:quick\s+|brand\s+|design\s+)?questions\b/i.test(text) ||
      !/\b(?:logos?|brand)\b/i.test(text) || !/\bsvg\b/i.test(text) ||
      !/\b(?:first|(?:once|after|when) I answer)\b/i.test(text) ||
      /\b(?:don['’]t|do not|never)\s+(?:interview|ask)\b/i.test(text)) return null;
  return [
    questions[0], questions[1],
    'What should people associate with the brand when they see the logo?',
    'Which colours, symbols or styles should the concepts use or avoid?',
    'Where will you use the logo most often?',
  ].map((question, index) => (index + 1) + '. ' + question).join('\n');
}

const escape = value => value.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[c]);
const frames = {
  roundel: '<circle cx="32" cy="32" r="30"/>',
  shield: '<path d="M6 7h52v27q-2 17-26 28Q8 51 6 34z"/>',
  ticket: '<path d="M2 12h60v14a6 6 0 0 0 0 12v14H2V38a6 6 0 0 0 0-12z"/>',
};

export async function brandStudio(root, input = process.stdin, output = process.stdout) {
  const rl = createInterface({ input, crlfDelay: Infinity });
  const lines = rl[Symbol.asyncIterator]();
  const answers = [];
  try {
    for (const question of questions) {
      output.write(question + '\n');
      const { value, done } = await lines.next();
      if (done || !value.trim()) throw new Error('Five nonempty answers are required.');
      answers.push(value.trim());
    }
  } finally {
    rl.close();
  }
  const [name, audience, initials, accent, style] = answers;
  if (!/^\p{L}{1,2}$/u.test(initials)) throw new Error('Use one or two letters for the monogram.');
  if (!/^#[a-f0-9]{6}$/i.test(accent)) throw new Error('Use a six-digit hex accent colour.');
  const fonts = new Map([['classic', 'serif'], ['modern', 'sans-serif'], ['technical', 'monospace']]);
  const font = fonts.get(style.toLowerCase());
  if (!font) throw new Error('Choose modern, classic or technical lettering.');
  const channels = accent.slice(1).match(/../g).map(hex => {
    const n = parseInt(hex, 16) / 255;
    return n <= 0.04045 ? n / 12.92 : ((n + 0.055) / 1.055) ** 2.4;
  });
  const ink = channels[0]*0.2126 + channels[1]*0.7152 + channels[2]*0.0722 > 0.179 ? '#000' : '#fff';
  const folder = await mkdtemp(path.join(root, 'brand-concepts-'));
  try {
    const cards = [];
    for (const [concept, shape] of Object.entries(frames)) {
      const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" role="img"><title>${escape(name)} — ${concept}</title><g fill="${accent}">${shape}</g><text x="32" y="39" text-anchor="middle" font-family="${font}" font-weight="bold" font-size="24" fill="${ink}">${escape(initials)}</text></svg>`;
      await writeFile(path.join(folder, concept + '.svg'), svg);
      cards.push(`<article><h2>${concept}</h2>${['light','dark'].map(theme => `<section class="${theme}"><img alt="${concept} on ${theme}" width="112" src="${concept}.svg"><img alt="Favicon" width="16" height="16" src="${concept}.svg"></section>`).join('')}</article>`);
    }
    await writeFile(path.join(folder, 'index.html'), `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escape(name)} concepts</title><style>body{font:1rem system-ui;margin:4vw;background:#eee}main{display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:1rem}section{display:flex;align-items:center;gap:2rem;padding:1rem}.light{background:white}.dark{background:#14171a}</style><h1>${escape(name)}</h1><p>Audience · ${escape(audience)}</p><main>${cards.join('')}</main></html>`);
  } catch (error) {
    await rm(folder, { recursive: true, force: true });
    throw error;
  }
  output.write(path.join(folder, 'index.html') + '\n');
}
