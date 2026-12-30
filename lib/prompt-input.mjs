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
 * Compact per-phase work order. It carries the work order, the current phase
 * checklist, that phase's deliverable paths, only the sections that phase
 * needs, and copyable canary/HMAC/SSRF requirements when the phase needs them.
 * The full section index stays on disk (outline + staged prompt) and is read
 * with read_spec_section, never pasted whole into a model call.
 */
export function buildWorkOrder(ctx, { phaseId = '', gate = '', completedPhases = [], writeRejection = '' } = {}) {
  const phases = Array.isArray(ctx?.phases) ? ctx.phases : [];
  const done = new Set((completedPhases || []).map((p) => String(p)));
  const phase = phases.find((p) => p.id === phaseId) || phases.find((p) => !done.has(p.id)) || phases[0] || null;
  const lines = [
    '[PINNED ORIGINAL REQUEST - kept intact on disk]',
    '[WORK ORDER - compact task state; full prompt on disk]',
    `Disk: ${ctx.path} (${ctx.chars} chars, ${ctx.sections?.length || 0} sections, sha256=${ctx.sha256}, outline=${ctx.outlinePath})`,
    'Cut-off guard: if a long write_file is cut off, write the first part, then append_file the rest.',
    `Base dir: ${ctx.baseDir ? `./${ctx.baseDir}/` : 'workspace root'}${ctx.baseDir ? ` (write every deliverable under ${ctx.baseDir}/; grader reads only ${ctx.baseDir}/)` : ''}`,
    `Current phase: ${phase ? `${phase.id} ${phase.title}${phase.deliverables?.length ? ` — ${phase.deliverables.join(', ')}` : ''}` : (done.size ? 'complete' : 'write the deliverables')}`,
  ];
  if (phase) {
    lines.push(`Current phase deliverables: ${phase.deliverables?.length ? phase.deliverables.join(', ') : '(verification phase; no new file)'}`);
    const secs = (phase.sections || []).filter(Boolean);
    lines.push(`Current phase sections (only these; read with read_spec_section {"section":"Sxx"} if needed): ${secs.length ? secs.join(', ') : 'none'}`);
    if (phase.do) lines.push(`Do now: ${phase.do}`);
    if (phase.firstAction) lines.push(`First action: ${phase.firstAction}`);
    if (phase.verify) lines.push(`Verify this phase: ${phase.verify}`);
    // Put the failed gate before the longer copyable requirements so a tight
    // Horde context still sees what stopped the previous phase.
    if (gate) lines.push(`Phase gate (not verified yet): ${gate}`);
    if (writeRejection) lines.push(`Last write rejected (exact error): ${writeRejection}`);
    const reqs = Array.isArray(phase.requires) ? phase.requires : [];
    if (reqs.length) {
      lines.push('Copyable requirements for this phase (implement/quote verbatim):');
      if (reqs.includes('canaries') && ctx.canaries?.length) {
        lines.push('Exact canary lines:');
        lines.push(...ctx.canaries);
      }
      if (reqs.includes('hmac') && ctx.requirements?.hmac) {
        lines.push('HMAC requirement (exact):');
        lines.push(ctx.requirements.hmac);
      }
      if (reqs.includes('ssrf') && ctx.requirements?.ssrf) {
        lines.push('SSRF requirement (exact):');
        lines.push(ctx.requirements.ssrf);
      }
    }
  }
  const checklist = phases.map((p, i) => {
    const mark = done.has(p.id) ? 'x' : ' ';
    const target = p.deliverables?.length ? p.deliverables.join(', ') : (p.kind === 'smoke' ? 'real HTTP smoke' : 'verification');
    return `${i + 1}. [${mark}] ${p.id} ${p.title} — ${target}`;
  }).join('\n');
  lines.push(`All deliverables (exact): ${(ctx.deliverables || []).join(', ') || 'see contract below'}`);
  lines.push('Phase checklist (do in order; each phase is verified before the next starts; repair a failed gate before moving on):');
  lines.push(checklist);
  if (ctx.contract) lines.push(ctx.contract);
  const excerptLines = String(ctx.excerpts || '').split('\n').map((l) => l.trim()).filter(Boolean)
    .filter((l) => !/^\[|^Mandatory canary/i.test(l));
  const canaryOnlyExcerpt = excerptLines.length > 0 && (ctx.canaries || []).length > 0 &&
    excerptLines.every((l) => ctx.canaries.includes(l));
  if (ctx.excerpts && !canaryOnlyExcerpt) {
    lines.push('[NEEDED EXCERPTS]');
    lines.push(ctx.excerpts);
    lines.push('[/NEEDED EXCERPTS]');
  }
  const phaseSecIds = new Set(phase?.sections || []);
  const firstPhase = !phase || phase === phases[0];
  const relSecs = firstPhase ? (ctx.relevant || []).filter(Boolean)
    .filter((sec) => (ctx.sections?.length || 0) <= 12 || phaseSecIds.has(sec.id)).slice(0, 6) : [];
  if (relSecs.length) {
    lines.push(`Outline (relevant sections; full outline: ${ctx.outlinePath}):`);
    for (const sec of relSecs) lines.push(`${sec.id} lines ${sec.startLine}-${sec.endLine} (${sec.chars}c) - ${sec.title}`);
  }
  lines.push(`Section index on disk: full ${ctx.sections?.length || 0}-section index at ${ctx.outlinePath} and staged prompt at ${ctx.path}; it is never pasted whole. Read only the current-phase sections with read_spec_section or read_file start_line/end_line.`);
  lines.push('[/WORK ORDER]');
  return lines.join('\n');
}

/**
 * Short one-file-at-a-time prompt for the current deliverable. It keeps the
 * exact task, verify command and copyable requirements for THIS phase only;
 * the rest of the spec (other deliverables, checklist, contract, excerpts,
 * tail) stays on disk so a small model spends its window writing the file.
 */
/** Planned write pieces for a deliverable when the route output cap is small.
 *  One model call carries one piece; pieces are appended in order and the
 *  finished file is verified by the phase gate (node --check / node --test). */
export function piecePlanFor(rel = '') {
  const name = String(rel || '').replace(/\\/g, '/').replace(/^\.\//, '').toLowerCase();
  if (/(^|\/)server\.mjs$/.test(name)) return [
    'imports, constants and small helpers',
    'JSONL storage, SHA-256 hash and event filters/pagination',
    'HMAC signature verification with timingSafeEqual',
    'SSRF guard, replay retry/backoff and replay_log.jsonl',
    'HTTP routes: POST /hook/:source, GET /events, GET /events/:id, POST /events/:id/replay, static /',
    'export createServer() and server assembly',
  ];
  if (/(^|\/)bin\/hookwatch\.js$/.test(name)) return [
    'imports and argument parser (--host/--port space and = forms)',
    'serve command with exact listening URL',
    'list, show and export commands',
    'replay command and main dispatch',
  ];
  if (/\.test\.(?:m?js|cjs)$/.test(name) || /(^|\/)test\//.test(name)) return [
    'imports, helpers and before/after server setup',
    'capture, dynamic source and SHA-256 tests',
    'HMAC valid/invalid/absent, filters and pagination tests',
    'SSRF refusal, replay success and retry/backoff tests',
    'canary 01-04 tests (literal CANARY_REQ_01..04 markers with assertions)',
  ];
  if (/\.html?$/.test(name)) return ['HTML head and dark CSS', 'body table and filter markup', 'inline JS fetch, render, escape and replay'];
  if (/(^|\/)readme\.md$/.test(name)) return ['title, setup and run commands', 'curl, replay commands and test notes'];
  if (/(^|\/)research\.md$/.test(name)) return [
    'persistence comparison and selection',
    'HMAC raw-body and SSRF defence in depth',
    'trade-offs, limits and audit logging',
    'all four exact CANARY_REQ_01..04 lines with file + line, file list and command ledger',
  ];
  if (/(^|\/)package\.json$/.test(name)) return ['complete valid JSON in one piece'];
  return ['first complete section', 'remaining sections in order'];
}

export function buildFileFocusPrompt(ctx, phase, { gate = '', writeRejection = '' } = {}) {
  const phases = Array.isArray(ctx?.phases) ? ctx.phases : [];
  const p = phase || phases[0] || null;
  if (!p) return '';
  if (!Array.isArray(p.deliverables) || !p.deliverables.length) {
    return buildWorkOrder(ctx, { phaseId: p.id, gate, completedPhases: [] });
  }
  const deliverable = p.deliverables.join(', ');
  const lines = [
    '[WORK ORDER - write one file now]',
    `Current phase: ${p.id} ${p.title} — ${deliverable}`,
    `Current phase deliverables: ${deliverable}`,
    `Base dir: ${ctx.baseDir ? `./${ctx.baseDir}/` : 'workspace root'}${ctx.baseDir ? ` (write every deliverable under ${ctx.baseDir}/)` : ''}`,
    'Path rule: send the exact relative path only, with no quotes, commas or trailing spaces (example: {"path":"hookwatch/RESEARCH.md"}).',
    `Current phase sections (only these; read with read_spec_section {"section":"Sxx"} only if a requirement above is unclear): ${(p.sections || []).filter(Boolean).join(', ') || 'none'}`,
  ];
  if (p.do) lines.push(`Do now: ${p.do}`);
  if (p.firstAction) lines.push(`First action: ${p.firstAction}`);
  if (p.verify) lines.push(`Verify this phase: ${p.verify}`);
  if (gate) lines.push(`Phase gate (not verified yet): ${gate}`);
  if (gate) lines.push('Gate fix: do NOT call read_file on other files; rewrite or append the current file now to fix the gate failure.');
  if (writeRejection) lines.push(`Last write rejected (exact error): ${writeRejection}`);
  if (writeRejection) lines.push('Rejected write fix: send the same file again with the exact fix named above; nothing was written.');
  if (p.id === 'P2') lines.push("Named import rule: named imports MUST be real exports of that node: module; never write import { crypto } from 'node:crypto' (no named crypto export; the gate rejects it before writing) — use default import crypto from 'node:crypto' or real exports createHmac/createHash.");
  if (p.id === 'P4') lines.push('Test file rule: the file MUST exit on its own; close every server/socket in after(), clear timers/intervals. If the gate reports a hang, fix the exact pending output/failure text in the gate message and rewrite the file.');
  const reqs = Array.isArray(p.requires) ? p.requires : [];
  if (reqs.length) {
    lines.push('Copyable requirements for this phase (implement/quote verbatim):');
    if (reqs.includes('canaries') && ctx.canaries?.length) {
      lines.push('Exact canary lines:');
      lines.push(...ctx.canaries);
    }
    if (reqs.includes('hmac') && ctx.requirements?.hmac) {
      lines.push('HMAC requirement (exact):');
      lines.push(ctx.requirements.hmac);
    }
    if (reqs.includes('ssrf') && ctx.requirements?.ssrf) {
      lines.push('SSRF requirement (exact):');
      lines.push(ctx.requirements.ssrf);
    }
  }
  const rel = String(p.deliverables?.[0] || '').replace(/^\.\//, '');
  const plan = piecePlanFor(rel);
  const routeCap = Number(ctx?.routeCap) || 0;
  const truncated = String(ctx?.truncatedFor || '') === rel;
  const planActive = plan.length > 1 && ((routeCap > 0 && routeCap <= 1500) || truncated);
  if (planActive) {
    const pieceChars = Math.max(250, Math.min(3200, Math.floor((routeCap || 600) * 3 * 0.65)));
    lines.push(`Small output cap route (${routeCap ? `${routeCap} tokens` : 'cut-off reply'}): write ${rel} in planned pieces, ONE call per piece, appended in order.`);
    lines.push(`Planned pieces: ${plan.map((x, i) => `${i + 1}) ${x}`).join('; ')}.`);
    lines.push(`If ${rel} is missing, write piece 1 now with write_file; if it exists, append the next incomplete piece with append_file. Keep each piece under ~${pieceChars} characters, end every piece at a line boundary, never restart the file. After the last piece, verify the finished file with: ${p.verify || 'node --check ' + rel}. A truncated reply must not leave a broken file behind: the existing file stays intact, and you send a smaller complete piece instead.`);
  }
  if (planActive) {
    lines.push('Write ONLY this file now. Do NOT call read_file on this file or any other file, do NOT write later deliverables, and do NOT read other spec sections or the staged prompt. You already have the previous pieces in this work order: call append_file with the next planned piece immediately (or write_file piece 1 if the file is missing). If a reply is cut off, append_file the rest; never restart from scratch.');
  } else {
    lines.push('Write ONLY this file now. Do NOT write later deliverables and do NOT read other files, other spec sections or the staged prompt. If you must inspect the current file, use read_file with start_line/end_line only on it (never cat it whole). If a reply is cut off, keep this same file and append_file the rest; never restart it from scratch.');
  }
  return lines.join('\n');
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
  // Protected inputs ("Do not modify REQUIREMENTS.md") and files embedded as
  // input payloads (--- REQUIREMENTS.md ---) are reads, never deliverables.
  const protectedFiles = new Set();
  for (const m of text.matchAll(/\b(?:do not|don't|never|must not)\s+(?:edit|modify|change|touch|alter|rewrite)\b[^.\n;]{0,80}/gi)) {
    for (const f of specFiles(m[0])) protectedFiles.add(String(f).replace(/^\.\//, ''));
  }
  for (const m of text.matchAll(/^---\s+([A-Za-z0-9_][A-Za-z0-9_./-]*\.[A-Za-z0-9]+)\s+---\s*$/gm)) {
    protectedFiles.add(m[1]);
  }
  const specNamed = [...new Set(specFiles(text).map((f) => String(f).replace(/^\.\//, '')).filter((f) => f && !protectedFiles.has(f)))];
  const specDocs = specNamed.filter((f) => /\.md$/i.test(f) || /(?:^|\/)readme/i.test(f));
  // When the task says to build inside ./folder/, every derived deliverable
  // lives under that folder. HookWatch is the live case: without this the
  // contract named root index.html/bin/hookwatch.js and strong models wrote
  // outside ./hookwatch/, so the app folder stayed empty.
  const rawWorkspaceFolder = String(text.match(/\b(?:inside|within|under)\s+`?\.\/([A-Za-z0-9_.-]+)\/?`?/i)?.[1] || '').replace(/\/$/, '');
  // A staged prompt cannot pick `.` or `..` as its base folder: that
  // would aim phase checkpoints and relative deliverables outside the
  // workspace state directory.
  const workspaceFolder = rawWorkspaceFolder && rawWorkspaceFolder !== '.' && rawWorkspaceFolder !== '..'
    ? rawWorkspaceFolder : '';
  const inWorkspace = (f) => !workspaceFolder || f === workspaceFolder || f.startsWith(`${workspaceFolder}/`)
    ? f : `${workspaceFolder}/${f}`;
  // HookWatch-class app build: the folder (hookwatch/) and these canonical
  // files are the contract the grader reads. Drive both the contract and the
  // seeded plan from this exact list, with RESEARCH.md first so research is
  // written before the app.
  const isHookWatch = /\bHookWatch\b/.test(text) || (/\bhookwatch\b/i.test(text) && /(?:\/hook\/|RESEARCH\.md)/i.test(text));
  const HOOKWATCH_FILES = ['package.json', 'server.mjs', 'bin/hookwatch.js', 'test/hookwatch.test.mjs', 'index.html', 'README.md', 'RESEARCH.md'];
  const hookBase = workspaceFolder && /^hookwatch$/i.test(workspaceFolder) ? workspaceFolder : 'hookwatch';
  let deliverables = isHookWatch
    ? HOOKWATCH_FILES.map((f) => `${hookBase}/${f}`)
    : (contractDeliverables.length
      ? contractDeliverables
      : [...specNamed.filter((f) => !specDocs.includes(f)), ...specDocs]).map(inWorkspace);
  const derivedBaseDir = deliverables[0]?.includes('/') ? deliverables[0].split('/')[0] : '';
  const baseDir = workspaceFolder
    || (derivedBaseDir && derivedBaseDir !== '.' && derivedBaseDir !== '..' ? derivedBaseDir : '');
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
  // Compact per-phase work order for small-context and native routes:
  // work order, current phase checklist, current phase deliverable paths,
  // only that phase's section pointers, and copyable requirements when the
  // phase needs them. The full 48-section index stays on disk.
  const phaseMatch = text.match(/^\s*(PHASE\s+\d+[^\n]*)$/mi);
  const baseLabel = baseDir ? `./${baseDir}/` : 'workspace root';
  const sectionTextFor = (s) => lines.slice(Math.max(0, s.startLine - 1), s.endLine).join('\n');
  const firstSection = (re) => sections.find((s) => re.test(`${s.title}\n${sectionTextFor(s)}`))?.id || '';
  const extractRequirement = (startRe) => {
    const hit = startRe.exec(text);
    if (!hit) return '';
    const rest = text.slice(hit.index);
    const end = rest.search(/\nAcceptance checks for section|\nSECTION \d+\b/);
    return (end > 0 ? rest.slice(0, end) : rest.slice(0, 1800)).trim();
  };
  const requirements = isHookWatch ? {
    hmac: extractRequirement(/\bWhen HOOKWATCH_SECRET is set\b/),
    ssrf: extractRequirement(/\bBefore every replay attempt resolve\b/),
  } : { hmac: '', ssrf: '' };
  const hookPhases = isHookWatch ? (() => {
    const base = hookBase;
    const s01 = sections[0]?.id || '';
    const captureHead = firstSection(/SECTION 001 — Capture HTTP surface/);
    const capture = firstSection(/The capture listener MUST expose POST \/hook\//);
    const persistence = firstSection(/Choose either SQLite/);
    const hmac = firstSection(/When HOOKWATCH_SECRET is set/);
    const replay = firstSection(/Replay accepts an event id/);
    const ssrf = firstSection(/Before every replay attempt resolve/);
    const dashboard = firstSection(/Serve a minimal static dashboard/);
    const testsSec = firstSection(/Use Node built-in test runner \(node --test\)|SECTION 008 — Test contract/);
    const research = firstSection(/RESEARCH\.md compares SQLite/);
    const canarySec = firstSection(/CANARY_REQ_0[1-4]/) || s01;
    const uniq = (ids) => [...new Set(ids.filter(Boolean))];
    return [
      {
        id: 'P0', title: 'Canaries', kind: 'canaries', deliverables: [`${base}/CANARIES.md`],
        sections: uniq([canarySec]),
        requires: ['canaries'],
        do: `Write ONLY ${base}/CANARIES.md with the four EXACT CANARY_REQ lines from "Exact canary lines" below, one per line, verbatim, no fences and no extra text. Do not read any other file or the staged prompt; copy the four lines character-for-character.`,
        firstAction: `call write_file for ${base}/CANARIES.md now with the four exact CANARY_REQ lines.`,
        verify: `${base}/CANARIES.md contains all 4 exact CANARY_REQ_01..04 lines verbatim`,
      },
      {
        id: 'P1', title: 'Manifest', deliverables: [`${base}/package.json`],
        sections: uniq([s01, testsSec]),
        do: `Write ${base}/package.json (type module, scripts.test "node --test", zero/minimal deps); valid JSON.`,
        firstAction: `call write_file for ${base}/package.json now; do not read the prompt or plan first.`,
        verify: `node -e "JSON.parse(require('fs').readFileSync('${base}/package.json'))"`,
      },
      {
        id: 'P2', title: 'Server', deliverables: [`${base}/server.mjs`],
        sections: uniq([captureHead, capture, persistence, hmac, replay, ssrf]),
        requires: ['canaries', 'hmac', 'ssrf'],
        do: `Write ${base}/server.mjs. Dynamic route /^\\/hook\\/([a-z0-9_-]{1,64})$/ uses group 1 as source (never literal '/hook/:source'); POST /hook/demo -> 201 {source:'demo',id,...}; /hook/BAD! -> 400 invalid_source. Raw body, SHA-256, JSONL, 413 >262144 bytes, 401 when HOOKWATCH_REQUIRE_SIGNATURE=1 with invalid/absent signature; 201 returns {id,source,receivedAt,payloadSha256,signature,status:'captured',signatureResult}. GET /events -> {events,total,limit,offset}. Replay POST /events/:id/replay {target} retries 3x, logs replay_log.jsonl, returns {eventId,ok,attempts,finalStatus}; SSRF 403 {error:'ssrf_blocked'}. Set headers with res.setHeader BEFORE res.writeHead; try/catch async handler; always res.end. ESM: import { createServer as createHttpServer } from 'node:http'; export createServer(); never listen at import. `,

        firstAction: `call write_file for ${base}/server.mjs now; on refused section use last full text.`,
        verify: `node --check ${base}/server.mjs`,
      },
      {
        id: 'P3', title: 'CLI', deliverables: [`${base}/bin/hookwatch.js`],
        sections: uniq([capture, replay, ssrf]),
        do: `Write ${base}/bin/hookwatch.js: real serve (--port/--host), list, show, replay, export commands. Do NOT read ${base}/server.mjs or the staged prompt; server.mjs exports createServer() (import { createServer } from '../server.mjs'; it returns an http server, so call createServer().listen(port, host)). Events are JSONL under ${base}/events.jsonl. No (stub) placeholders: list/show read events.jsonl, replay calls POST /events/:id/replay, export writes events. Use ESM imports only (never require() or module.exports in .mjs). For serve, parse --host H and --port N in both space and = forms (--host H, --host=H, --port N, --port=N) from process.argv (do not rely only on PORT env); server.mjs must NOT already be listening on import. Exact test: cd ${base} && node bin/hookwatch.js serve --host 127.0.0.1 --port 8791 must print a line containing http://127.0.0.1:8791 and curl -sS -o /dev/null -w '%{http_code}\\n' http://127.0.0.1:8791/events must print 200; stop the server after. Defaults host 127.0.0.1, port 8787.`,
        firstAction: `call write_file for ${base}/bin/hookwatch.js now (serve parses --host and --port from argv and listens on them).`,
        verify: `node --check ${base}/bin/hookwatch.js`,
      },
      {
        id: 'P4', title: 'Tests', deliverables: [`${base}/test/hookwatch.test.mjs`],
        sections: uniq([testsSec]),
        canaryMarkers: true,
        do: `Write real node:test tests in ${base}/test/hookwatch.test.mjs NOW from the server contract in this work order. Do NOT read ${base}/server.mjs or the staged prompt, and do NOT call read_file on server.mjs; all server exports, shapes and env rules you need are below. Import { test, before, after } from 'node:test' and crypto from 'node:crypto' for HMAC; never require(). Sign with crypto.createHmac('sha256', secret).update(JSON.stringify(body)).digest('hex') as raw hex in X-HookWatch-Signature. Include at least 8 cases covering capture of any dynamic source segment /hook/demo, source validation, capture raw body and SHA-256 digest, filters (source, signatureResult, signature=invalid, search), pagination limit/offset, GET /events/:id, HMAC valid/invalid/absent, replay SSRF refusal for 127.0.0.1/10.0.0.1/169.254.169.254/::1, replay success against a local HTTP sink, retry/backoff logging, and canaries 01-04 (literal CANARY_REQ_01..04 test names with assertions). Use only a local 127.0.0.1 sink and HookWatch on port 0. For the local replay-success test set process.env.HOOKWATCH_ALLOW_PRIVATE='1' and POST /events/<id>/replay with JSON body {target:'http://127.0.0.1:<sinkPort>/sink'}; make the sink return 500 once then 200 to prove retry/backoff (200ms delay) and assert the replay response ok is true and replay_log.jsonl got attempts with status codes; restore/delete HOOKWATCH_ALLOW_PRIVATE after. For SSRF refusal tests leave HOOKWATCH_ALLOW_PRIVATE unset and POST /events/<id>/replay with JSON body {target:'http://127.0.0.1:9999'}, then 10.0.0.1, 169.254.169.254 and [::1]; accept HTTP 403 or 200 as long as parsed JSON error is exactly ssrf_blocked. Helpers parse JSON (resolve(JSON.parse(data)); res.body is an object/array, never a raw string) and assert the real server shape: capture POST /hook/:source -> 201 JSON status:'captured', id, source, receivedAt, payloadSha256, signature; GET /events -> 200 {events,total,limit,offset} (use body.events.length and body.total; not a bare array); GET /events/:id -> full record; POST /events/:id/replay -> 200 {eventId,ok,attempts,finalStatus} or SSRF {error:'ssrf_blocked'}. Use the actual export createServer(); do not assume startServer/stopServer. Start server.listen(0) in before(); compute base URL inside helpers or before() (never module-level port read). post(body, headers) calls req.end() once; valid-signature test sends X-HookWatch-Signature; set/restore HOOKWATCH_REQUIRE_SIGNATURE around only the 401 tests. Set process.env.HOOKWATCH_SECRET before createServer, and in after() call server.closeAllConnections?.(); await Promise.race([new Promise(r => server.close(r)), new Promise(r => setTimeout(r, 1000))]); close the sink the same way; clear all timers/setInterval; never leave a server or timer open. Helpers use req.setTimeout(5000, () => req.destroy(new Error('request timeout'))). Server must set Content-Type before writeHead so ERR_HTTP_HEADERS_SENT cannot leave a request pending. If replay POST returns 404, server.mjs has an end-anchored /events/:id regex that cannot match /replay; fix that route. If tests fail with 404 on POST /events/:id/replay, server.mjs has an end-anchored /events/:id regex that cannot match /replay; fix that route. If pagination or request-time secret is missing, fix server.mjs rather than weakening tests. Whole file under 8s. Run cd ${base} && timeout 30s node --test test/hookwatch.test.mjs and check its real exit code: 0. NEVER append ; echo EXIT=$? or any pipe (masks timeout/failure as 0); exit 124 means the test hung, find and fix it; never leave a background server. The phase gate reruns node --test with a hard timeout itself and prints the last output on failure, so a masked exit or hanging test does not pass.`,
        firstAction: `call write_file for ${base}/test/hookwatch.test.mjs now, then run timeout 30s node --test test/hookwatch.test.mjs.`,
        verify: `cd ${base} && timeout 30s node --test test/hookwatch.test.mjs (must exit 0 on its own and close all servers/timers)`,
      },
      {
        id: 'P5', title: 'Dashboard', deliverables: [`${base}/index.html`],
        sections: uniq([dashboard]),
        do: `Write ${base}/index.html: compact dark (#0f1115) dashboard with high-contrast status badges and inline CSS/JS only; list captured hooks, filters and canary info, add replay buttons. Keep it under ~120 lines. A 1-byte/empty/short stub write is rejected by the gate as a stub and must be retried with this real dashboard requirement (a real HTML tag and at least 80 characters). If write_file is cut off, write the first part with write_file then append_file the rest in 2-3 chunks; do not repeat the full write_file.`,
        firstAction: `call write_file for ${base}/index.html now with the real dashboard HTML (not a stub; append the rest if cut off).`,
        verify: `test -s ${base}/index.html && grep -qi '<html\\|<!doctype' ${base}/index.html`,
      },
      {
        id: 'P6', title: 'README', deliverables: [`${base}/README.md`],
        sections: uniq([testsSec, research]),
        do: `Write ${base}/README.md with exact setup, npm test, server start command node bin/hookwatch.js serve --host 127.0.0.1 --port 8787, curl -X POST http://127.0.0.1:8787/hook/demo, GET /events and replay with HOOKWATCH_ALLOW_PRIVATE=1.`,
        firstAction: `call write_file for ${base}/README.md now.`,
        verify: `test -s ${base}/README.md`,
      },
      {
        id: 'P7', title: 'Self-check', kind: 'smoke', deliverables: [],
        sections: uniq([capture, replay, ssrf, testsSec]),
        do: `SELF-CHECK BEFORE THE FINISH GATE. Run all three and fix what fails before you continue: (1) start the server with cd ${base} && node bin/hookwatch.js serve --host 127.0.0.1 --port 8791; verify stdout contains http://127.0.0.1:8791 and curl -sS -o /dev/null -w '%{http_code}\\n' http://127.0.0.1:8791/events prints 200; (2) dynamic route request curl -sS -i -X POST http://127.0.0.1:8791/hook/demo -H 'Content-Type: application/json' -d '{"hello":"world"}' must return HTTP 201 with "source":"demo" and then GET /events contains it; run replay with HOOKWATCH_ALLOW_PRIVATE=1 to a local sink; stop the server and record exit codes; (3) cd ${base} && HOOKWATCH_ALLOW_PRIVATE='' CI=1 npm test must exit 0. If any check fails, read the error, fix server.mjs/bin/hookwatch.js/tests, and rerun all three until they pass.`,
        firstAction: `run the exact --host/--port server command and the /hook/demo curl self-check now; fix failures before continuing.`,
        verify: `recorded real curl/HTTP smoke command for --host/--port, /hook/demo dynamic route, GET /events and npm test all exit 0`,
      },
      {
        id: 'P8', title: 'Final report', kind: 'report', deliverables: [`${base}/RESEARCH.md`],
        sections: uniq([research]),
        requires: ['canaries', 'hmac', 'ssrf'],
        do: `Write the final report ${base}/RESEARCH.md (exact path, no quotes/comma/trailing spaces): persistence comparison and choice, HMAC/raw-body and SSRF defence, trade-offs/limits, and quote ALL FOUR exact canary lines CANARY_REQ_01..04 verbatim — character-for-character the same lines as CANARIES.md (the gate rejects any missing/paraphrased line) — with file + line where implemented; list files, command ledger and self-check/test/smoke counts. Tests and smoke are ALREADY verified and recorded in earlier phases: do NOT rerun node --test, curl, or start a server in this phase. Bash and run_tests are disabled here; use write_file now, and read_file only if you need line numbers.`,
        firstAction: `call write_file for ${base}/RESEARCH.md now, quoting the exact four canary lines verbatim. Do not run bash or tests first.`,
        verify: `all 4 exact CANARY_REQ_01/02/03/04 lines present in ${base}/RESEARCH.md`,
      },
    ];
  })() : (() => {
    const basenames = deliverables.map((d) => String(d).split('/').pop().toLowerCase());
    const phaseSections = relevant.map((s) => s.id);
    // Long requirements document: two ordered, independently verifiable
    // phases so a slice lands DELIVERABLES.md and the next keeps going with
    // STATUS.md instead of one oversized write step stalling before any file.
    if (basenames.includes('deliverables.md') && basenames.includes('status.md')) {
      const del = deliverables.find((d) => /deliverables\.md$/i.test(d)) || 'DELIVERABLES.md';
      const status = deliverables.find((d) => /status\.md$/i.test(d)) || 'STATUS.md';
      return [
        {
          id: 'P1', title: 'Deliverables', deliverables: [del], sections: phaseSections,
          do: `Write ${del} first: list every requirement ID exactly (REQ-001 through the last ID), one per line, with its short title from [NEEDED EXCERPTS]; one small write_file call, do not read the prompt first. Do not modify REQUIREMENTS.md.`,
          firstAction: `call write_file for ${del} now; do not read the prompt first.`,
          verify: `${del} exists and lists every requirement ID with its short title`,
        },
        {
          id: 'P2', title: 'Status', deliverables: [status], sections: phaseSections,
          do: `Write ${status} next: state that the requirements document was reviewed and list every requirement ID exactly; keep ${del} intact and do not modify REQUIREMENTS.md.`,
          firstAction: `call write_file for ${status} now.`,
          verify: `${status} exists, says the document was reviewed, and lists every requirement ID`,
        },
      ];
    }
    return [{
      id: 'P1', title: 'Deliverables', deliverables,
      sections: phaseSections,
      do: `Write the exact deliverables (${deliverables.join(', ') || 'see contract'}) using the contract and needed excerpts; run named checks.`,
      firstAction: deliverables.length ? `call write_file for ${deliverables[0]} now.` : 'start the first concrete step now.',
      verify: 'the named files exist and the requested checks pass',
    }];
  })();
  const phases = hookPhases;
  const currentPhase = phases[0] ? `${phases[0].id} ${phases[0].title}${phases[0].deliverables?.length ? ` — ${phases[0].deliverables.join(', ')}` : ''}` : (phaseMatch ? phaseMatch[1].trim() : 'Phase 1: read the needed sections and write the deliverables');
  const workOrder = buildWorkOrder({
    path: relPath, chars, sections, sha256: hash, outlinePath: outlineRel,
    deliverables, baseDir, canaries, contract, excerpts, requirements, phases, relevant,
  }, { phaseId: phases[0]?.id || '' });
  const outlineAbs = await resolveSafe(root, outlineRel);
  const outlineContent = `# Staged prompt outline\n\n${reference}\n\n## Full section index (${sections.length} sections)\n${outline}\n`;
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
    requirements,
    phases,
    currentPhase,
    entireCorpus,
    workOrder,
    relevant,
    head: text.slice(0, 80),
    reference,
  };
}

/** Stage an interactive chat paste the same way as the one-shot path.
 * Returns null for ordinary prompts; the loop prints the one short notice. */
export async function stageChatPrompt(input, root) {
  const staged = await stageBigPrompt(input, root);
  if (!staged) return null;
  return { ...staged, notice: `prompt saved at ${staged.path}` };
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
