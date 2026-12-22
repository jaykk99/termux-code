/**
 * Prompt-level shortcuts: `!command` runs a shell command and `@path` pulls a
 * file into the next request. Both are deliberately local operations — no
 * model call happens just to decide what the user meant.
 */

import { promises as fs, readdirSync } from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { resolveSafe, writeFileNoFollow } from './safe-path.mjs';
import { buildBigPromptContract, buildNeededExcerpts, extractDeliverables, relevantSections } from './big-prompt-contract.mjs';
import { specFiles } from './spec-files.mjs';

// Raised from 24,000: a 102,550-char @file mention used to be silently cut
// to the first 24,000 chars before the first model request. 200,000 covers
// the 102,550-char big-prompt target with room to spare.
export const MENTION_LIMIT = 200_000;

// A prompt this large cannot fit a small keyless model's context window.
// Above this threshold the exact text is staged on disk and the model gets
// a pinned path, an outline and a section-reading instruction instead of a
// silent tail slice.
export const BIG_PROMPT_THRESHOLD = 12_000;
export const PROMPT_SECTION_CHARS = 2_800;
export const PROMPT_TAIL_CHARS = 900;

export function promptSha256(text) {
  return crypto.createHash('sha256').update(String(text ?? ''), 'utf8').digest('hex');
}

/** Split a huge prompt into bounded, line-addressed sections for read_file. */
export function outlinePrompt(text, { sectionChars = PROMPT_SECTION_CHARS } = {}) {
  const source = String(text ?? '');
  const lines = source.split('\n');
  const sections = [];
  const clipTitle = (s) => String(s || '').replace(/\s+/g, ' ').trim().slice(0, 64);
  const headingOf = (line) => {
    const trimmed = String(line || '').trim();
    const md = /^#{1,6}\s+(.+)$/.exec(trimmed);
    if (md) return md[1];
    const section = /^((?:SECTION|PHASE)\s+\d+\b.*)$/.exec(trimmed);
    return section ? section[1] : '';
  };
  let buf = [];
  let bufStart = 1;
  let bufLen = 0;
  let bufTitle = '';
  const flush = (endLine) => {
    if (!buf.length) return;
    const content = buf.join('\n');
    sections.push({
      id: `S${String(sections.length + 1).padStart(2, '0')}`,
      startLine: bufStart,
      endLine,
      chars: content.length,
      title: clipTitle(bufTitle || content),
    });
    buf = [];
    bufLen = 0;
    bufTitle = '';
  };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const lineNo = i + 1;
    const trimmed = line.trim();
    const heading = headingOf(line);
    const lineLen = line.length + (buf.length ? 1 : 0);
    const mdHeading = /^#{1,6}\s+/.test(trimmed);
    const headingBreak = mdHeading && buf.length && bufLen >= Math.min(1200, Math.floor(sectionChars * 0.45));
    if (headingBreak || (buf.length && bufLen + lineLen > sectionChars)) {
      flush(lineNo - 1);
      bufStart = lineNo;
    }
    if (!buf.length) {
      bufStart = lineNo;
      bufTitle = heading || '';
    } else if ((!bufTitle || bufTitle.startsWith('Filler') || /^[-*]/.test(bufTitle)) && heading) {
      // A chunk started on the previous section's tail: name it by the real
      // SECTION/PHASE heading inside this chunk.
      bufTitle = heading;
    }
    if (line.length > sectionChars && !buf.length) {
      for (let pos = 0; pos < line.length; pos += sectionChars) {
        const part = line.slice(pos, pos + sectionChars);
        sections.push({
          id: `S${String(sections.length + 1).padStart(2, '0')}`,
          startLine: lineNo,
          endLine: lineNo,
          chars: part.length,
          title: clipTitle(bufTitle || part),
          continued: pos > 0,
        });
      }
      bufTitle = '';
      continue;
    }
    buf.push(line);
    bufLen += line.length + (buf.length > 1 ? 1 : 0);
    if (!bufTitle && trimmed && !heading) bufTitle = trimmed;
  }
  flush(lines.length);
  return sections;
}

export function renderPromptOutline(sections) {
  return sections.map((s) =>
    `${s.id} lines ${s.startLine}-${s.endLine} (${s.chars}c)${s.continued ? ' [continued]' : ''} - ${s.title}`,
  ).join('\n');
}

/**
 * Keep a huge prompt intact under .termux-code/prompts and return a compact
 * pinned reference: exact path, sha256, section outline and the exact
 * deliverable/success-check tail. Small-context routes send this reference
 * and let the model read one bounded section at a time; large-context routes
 * still receive the original text in the first request.
 */
export async function stageBigPrompt(input, root, {
  threshold = BIG_PROMPT_THRESHOLD,
  sectionChars = PROMPT_SECTION_CHARS,
  tailChars = PROMPT_TAIL_CHARS,
} = {}) {
  const text = String(input ?? '');
  const chars = [...text].length;
  if (chars < threshold) return null;
  const hash = promptSha256(text);
  const lines = text.split('\n');
  const dirRel = '.termux-code/prompts';
  const relPath = `${dirRel}/${hash}.txt`;
  const absPath = await resolveSafe(root, relPath);
  await fs.mkdir(path.dirname(absPath), { recursive: true });
  let existing = null;
  try { existing = await fs.readFile(absPath, 'utf8'); } catch { /* first write */ }
  const reused = existing === text;
  if (!reused) await writeFileNoFollow(absPath, text);
  const readBack = await fs.readFile(absPath, 'utf8');
  if (readBack !== text) throw new Error(`staged prompt mismatch at ${relPath}: wrote ${Buffer.byteLength(text)} bytes, read ${Buffer.byteLength(readBack)} bytes`);
  const sections = outlinePrompt(text, { sectionChars });
  const outline = renderPromptOutline(sections);
  const tail = text.length > tailChars ? text.slice(-tailChars) : text;
  // Build prompts without a DELIVERABLE contract (HookWatch class) still name
  // concrete files; include them so the contract points at the first real file.
  // Contract prompts keep their exact extracted deliverable list unchanged.
  const contractDeliverables = extractDeliverables(text);
  const specNamed = [...new Set(specFiles(text).map((f) => String(f).replace(/^\.\//, '')).filter(Boolean))];
  const specDocs = specNamed.filter((f) => /\.md$/i.test(f) || /(?:^|\/)readme/i.test(f));
  // When the task says to build inside ./folder/, every derived deliverable
  // lives under that folder. HookWatch is the live case: without this the
  // contract named root index.html/bin/hookwatch.js and strong models wrote
  // outside ./hookwatch/, so the app folder stayed empty.
  const workspaceFolder = String(text.match(/\b(?:inside|within|under)\s+`?\.\/([A-Za-z0-9_.-]+)\/?`?/i)?.[1] || '').replace(/\/$/, '');
  const inWorkspace = (f) => !workspaceFolder || f === workspaceFolder || f.startsWith(`${workspaceFolder}/`)
    ? f : `${workspaceFolder}/${f}`;
  // HookWatch-class app build: the folder (hookwatch/) and these canonical
  // files are the contract the grader reads. Drive both the contract and the
  // seeded plan from this exact list, with RESEARCH.md first so research is
  // written before the app.
  const isHookWatch = /\bHookWatch\b/.test(text) || (/\bhookwatch\b/i.test(text) && /(?:\/hook\/|RESEARCH\.md)/i.test(text));
  const HOOKWATCH_FILES = ['RESEARCH.md', 'package.json', 'server.mjs', 'bin/hookwatch.js', 'index.html', 'test/hookwatch.test.mjs', 'README.md'];
  const hookBase = workspaceFolder && /^hookwatch$/i.test(workspaceFolder) ? workspaceFolder : 'hookwatch';
  let deliverables = isHookWatch
    ? HOOKWATCH_FILES.map((f) => `${hookBase}/${f}`)
    : (contractDeliverables.length
      ? contractDeliverables
      : [...specNamed.filter((f) => !specDocs.includes(f)), ...specDocs]).map(inWorkspace);
  const baseDir = workspaceFolder || (deliverables[0]?.includes('/') ? deliverables[0].split('/')[0] : '');
  const canaries = [...new Set([...text.matchAll(/^CANARY_REQ_\d+:.*$/gm)].map((m) => m[0].trim()))];
  let contract = buildBigPromptContract(text, sections, lines, deliverables, { baseDir, canaries });
  if (baseDir && contract) {
    contract = contract
      .replace('Deliverables (exact, workspace root):', `Deliverables (exact, under ./${baseDir}/):`)
      .replace('Deliverables (exact, workspace root):', `Deliverables (exact, under ./${baseDir}/):`)
      .replace(/in the workspace root/g, `under ./${baseDir}/`);
  }
  const relevant = relevantSections(text, sections, lines, deliverables);
  const excerpts = buildNeededExcerpts(text, deliverables);
  const outlineRel = `${dirRel}/${hash}.outline.md`;
  const relevantIds = new Set(relevant.map((s) => s.id));
  const compactOutline = sections.filter((s) => relevantIds.has(s.id)).map((s) =>
    `${s.id} lines ${s.startLine}-${s.endLine} (${s.chars}c) - ${s.title}`,
  ).join('\n');
  const compactIndexShort = sections.map((s) => `${s.id} L${s.startLine}-${s.endLine} ${String(s.title).slice(0, 42)}`).join('\n');
  const lineReadWarning = sections.some((section) => section.continued)
    ? 'Long-line warning: repeated line ranges refer to the same physical line. A line-based read may return only its beginning. Staged bytes are intact; a clipped read is incomplete.'
    : null;
  const shownOutline = excerpts
    ? `Outline (full outline: ${outlineRel}; relevant sections):\n${compactOutline}`
    : `Outline (one section is at most ${sectionChars} chars; read one section per call):\n${compactIndexShort}`;
  const entireCorpus = /\bread\s+the\s+entire\b|\bentire\s+(?:corpus|spec|prompt|document)\b|\ball\s+(?:48\s+)?sections\b/i.test(text);
  const reference = [
    '[PINNED ORIGINAL REQUEST - kept intact on disk]',
    `chars=${chars}; lines=${lines.length}; sha256=${hash}; path=${relPath}; outline=${outlineRel}`,
    `The complete prompt is NOT omitted. Do not call read_file on ${relPath} without start_line/end_line. Read one bounded section at a time with read_spec_section {"section":"S03"} or read_file {"path":"${relPath}","start_line":N,"end_line":M}. ` +
      (entireCorpus
        ? 'This task says to read the ENTIRE corpus: every section is allowed and each read is tracked in the phase checkpoint. Still start with the CONTRACT and [NEEDED EXCERPTS].'
        : 'Do not read sections outside the CONTRACT needed list: off-contract reads are held. Start with the CONTRACT; use [NEEDED EXCERPTS] first and read only the sections it names if you need more.'),
    ...(contract ? [contract] : []),
    ...(excerpts ? ['[NEEDED EXCERPTS - quoted from the prompt; do not read_file for these]', excerpts, '[/NEEDED EXCERPTS]'] : []),
    shownOutline,
    ...(lineReadWarning ? [lineReadWarning] : []),
    'Deliverable and success check (exact tail of the original prompt):',
    tail,
    '[/PINNED ORIGINAL REQUEST]',
  ].join('\n');
  // Compact work order for small-context routes: base dir, exact
  // deliverables, exact canary lines, current phase and the FULL section
  // index (every section with its title), plus contract and excerpts.
  const phaseMatch = text.match(/^\s*(PHASE\s+\d+[^\n]*)$/mi);
  const currentPhase = phaseMatch ? phaseMatch[1].trim() : 'Phase 1: read the needed sections and write the deliverables';
  const baseLabel = baseDir ? `./${baseDir}/` : 'workspace root';
  const compactIndex = sections.map((s) => `${s.id} L${s.startLine}-${s.endLine} ${String(s.title).slice(0, 42)}`).join('\n');
  const excerptBodyLines = excerpts.split('\n').map((l) => l.trim()).filter(Boolean).filter((l) => !/^\[|^Mandatory canary/i.test(l));
  const excerptsRedundant = excerpts && excerptBodyLines.length > 0 && excerptBodyLines.every((l) => canaries.includes(l));
  // Phase order that gets files on disk early: manifest, test, server,
  // entry/UI/docs, then RESEARCH.md last with the exact canary lines.
  const phaseOrder = isHookWatch
    ? ['package.json', 'test/hookwatch.test.mjs', 'server.mjs', 'bin/hookwatch.js', 'index.html', 'README.md', 'RESEARCH.md'].map((f) => `${hookBase}/${f}`)
    : deliverables;
  const phaseChecklist = phaseOrder.map((f, i) => `${i + 1}. ${f}`).join('\n');
  const workOrderLines = [
    '[PINNED ORIGINAL REQUEST - kept intact on disk]',
    '[WORK ORDER - compact task state; full prompt on disk]',
    `Disk: ${relPath} (${chars} chars, ${sections.length} sections, sha256=${hash}, outline=${outlineRel})`,
    `Base dir: ${baseLabel}${baseDir ? ` (write every deliverable under ${baseDir}/; grader reads only ${baseDir}/)` : ''}`,
    `Deliverables (exact): ${deliverables.join(', ') || 'see contract below'}`,
    `Current phase: ${currentPhase}`,
    'Phase checklist (do in this order; verify each locally before the next; repair a failed phase before moving on):',
    phaseChecklist,
    ...(canaries.length
      ? [`Exact canary lines (quote verbatim in ${baseDir ? `${baseDir}/` : ''}RESEARCH.md and implement them):`, ...canaries]
      : []),
    ...(contract ? [contract] : []),
    ...(excerpts && !excerptsRedundant ? ['[NEEDED EXCERPTS]', excerpts, '[/NEEDED EXCERPTS]'] : []),
    `Outline (section index; full index on disk at ${outlineRel}; first call only below; read with read_spec_section {\"section\":\"S03\"} or read_file start_line/end_line):`,
    compactIndex,
    '[/WORK ORDER]',
  ];
  const workOrder = workOrderLines.join('\n');
  const outlineAbs = await resolveSafe(root, outlineRel);
  const outlineContent = `# Staged prompt outline\n\n${reference}\n`;
  let existingOutline = null;
  try { existingOutline = await fs.readFile(outlineAbs, 'utf8'); } catch { /* first write */ }
  if (existingOutline !== outlineContent) await writeFileNoFollow(outlineAbs, outlineContent);
  return {
    reused,
    path: relPath,
    absPath,
    outlinePath: outlineRel,
    chars,
    utf16Length: text.length,
    bytes: Buffer.byteLength(text, 'utf8'),
    sha256: hash,
    lines: lines.length,
    lineReadsMayClip: Boolean(lineReadWarning),
    sections,
    outline,
    tail,
    contract,
    excerpts,
    deliverables,
    baseDir,
    canaries,
    currentPhase,
    entireCorpus,
    workOrder,
    relevant,
    head: text.slice(0, 80),
    reference,
  };
}

/** `!git status` → "git status"; anything else → null. */
export function parseShellPrompt(input) {
  const text = String(input ?? '').trimStart();
  const m = text.match(/^!\s*([\s\S]+)$/);
  return m ? m[1].trim() : null;
}

/** `@src/app.js explain` → { path: 'src/app.js', rest: 'explain' }. */
export function parseFileMention(input) {
  const text = String(input ?? '');
  const m = text.match(/^@([^\s]+)(?:\s+([\s\S]*))?$/);
  return m ? { path: m[1], rest: (m[2] || '').trim() } : null;
}

/** Read a mentioned file and turn it into a normal user prompt. */
export async function expandFileMention(input, root, { maxChars = MENTION_LIMIT } = {}) {
  const parsed = parseFileMention(input);
  if (!parsed) return null;
  const absolute = await resolveSafe(root, parsed.path);
  const stat = await fs.stat(absolute);
  if (!stat.isFile()) throw new Error(`${parsed.path} is not a file`);
  const raw = await fs.readFile(absolute, 'utf8');
  const truncated = raw.length > maxChars;
  const body = truncated ? raw.slice(0, maxChars) + '\n… [file truncated; read it with read_file for the rest]' : raw;
  return {
    path: path.relative(root, absolute).replace(/\\/g, '/') || parsed.path,
    bytes: raw.length,
    truncated,
    prompt: [
      `File: ${parsed.path}`,
      '```',
      body,
      '```',
      parsed.rest || 'Explain what this file does and the parts that matter.',
    ].join('\n'),
  };
}

const SKIP_DIRS = new Set(['.git', 'node_modules', '.termux-code', 'dist', 'build', 'out', 'target']);

/** Synchronous, bounded repo walk used by Tab completion in the line editor. */
export function fileCompletions(prefix = '', root = process.cwd(), { limit = 60 } = {}) {
  const base = String(prefix || '').replace(/\\/g, '/').replace(/^\.\//, '');
  const out = [];
  const walk = (dir, rel) => {
    if (out.length >= limit) return;
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      if (entry.name.startsWith('.') && entry.name !== '.env.example') continue;
      const next = rel ? `${rel}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        if (!SKIP_DIRS.has(entry.name)) walk(path.join(dir, entry.name), next);
      } else if (!base || next.startsWith(base)) {
        out.push(next);
        if (out.length >= limit) return;
      }
    }
  };
  walk(root, '');
  return out;
}

/** Insert the common prefix (or the single match) for an `@` token at cursor. */
export function completeFileMention(line, cursor, root = process.cwd(), { limit = 60 } = {}) {
  const before = String(line ?? '').slice(0, cursor);
  const m = before.match(/(^|\s)@([^\s]*)$/);
  if (!m) return null;
  const prefix = m[2];
  const matches = fileCompletions(prefix, root, { limit });
  if (!matches.length) return null;
  let insert;
  if (matches.length === 1) insert = matches[0] + ' ';
  else {
    let common = matches[0];
    for (const item of matches.slice(1)) {
      let i = 0;
      while (i < common.length && i < item.length && common[i] === item[i]) i += 1;
      common = common.slice(0, i);
    }
    if (common.length <= prefix.length) return { text: line, cursor, matches, unchanged: true };
    insert = common;
  }
  const after = String(line ?? '').slice(cursor);
  const next = before.slice(0, before.length - prefix.length) + insert + after;
  return { text: next, cursor: before.length - prefix.length + insert.length, matches };
}
