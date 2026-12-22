/**
 * Finish checks for long requirements-document tasks: DELIVERABLES.md must
 * list every requirement ID on its own line with the short title from the
 * input document, and STATUS.md must say the document was reviewed and list
 * every ID. REQ facts come from the prompt/input file, never invented.
 */
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { creationNamedFiles } from './spec-files.mjs';

function cleanPath(p) {
  return String(p ?? '').replace(/\\/g, '/').replace(/^\.\//, '');
}

export function requirementsTaskRequested(prompt) {
  const text = String(prompt ?? '');
  if (!/\bREQ-\d{3}\b/.test(text)) return false;
  const created = creationNamedFiles(text).map(cleanPath);
  return created.includes('DELIVERABLES.md') || created.includes('STATUS.md') ||
    (/\bDELIVERABLES\.md\b/i.test(text) && /\bSTATUS\.md\b/i.test(text));
}

/** Parse "## REQ-001: Requirement 001" headings from the prompt/input. */
export function requirementEntriesFromText(text) {
  const out = [];
  const seen = new Set();
  for (const m of String(text ?? '').matchAll(/^##\s+(REQ-\d{3})\s*:\s*(.+?)\s*$/gm)) {
    if (seen.has(m[1])) continue;
    seen.add(m[1]);
    out.push({ id: m[1], title: m[2].trim() });
  }
  // Fallback to range form ("REQ-001 through REQ-050") when no headings exist.
  const range = /\b(REQ-(\d{3}))\s+(?:through|to|-)\s+(REQ-(\d{3}))/i.exec(String(text ?? ''));
  if (!out.length && range) {
    const start = Number(range[2]);
    const end = Number(range[4]);
    for (let n = start; n <= end; n += 1) {
      const id = `REQ-${String(n).padStart(3, '0')}`;
      out.push({ id, title: '' });
    }
  }
  return out;
}

function issue(rel, code, message, diff = '') {
  return {
    code, file: rel, message,
    diff: diff || `--- a/${rel}\n+++ b/${rel}\n@@ requirements list @@\n- missing requirement IDs/titles\n+ list every REQ-NNN with its short title from REQUIREMENTS.md`,
  };
}

export async function checkRequirementsFinish(root, prompt, texts = new Map()) {
  const text = String(prompt ?? '');
  if (!root || !requirementsTaskRequested(text)) return { issues: [], checkedFiles: [], hasRealContent: false };
  let entries = requirementEntriesFromText(text);
  if (!entries.length) {
    try {
      const disk = await fs.readFile(path.join(root, 'REQUIREMENTS.md'), 'utf8');
      entries = requirementEntriesFromText(disk);
    } catch { /* no input file */ }
  }
  if (!entries.length) return { issues: [], checkedFiles: [], hasRealContent: false };
  const readBody = async (rel) => {
    if (texts instanceof Map && texts.has(rel)) return texts.get(rel);
    try { return await fs.readFile(path.join(root, rel), 'utf8'); } catch { return null; }
  };
  const issues = [];
  const checkedFiles = [];

  const deliverables = await readBody('DELIVERABLES.md');
  if (deliverables !== null) checkedFiles.push('DELIVERABLES.md');
  if (deliverables !== null) {
    const lines = deliverables.replace(/\r\n/g, '\n').split('\n');
    for (const { id, title } of entries) {
      const matching = lines.filter((l) => new RegExp(`(^|[^A-Za-z0-9-])${id}([^A-Za-z0-9-]|$)`).test(l));
      if (!matching.length) {
        issues.push(issue('DELIVERABLES.md', 'missing-requirement-id', `DELIVERABLES.md is missing requirement ${id}${title ? ` (${title})` : ''}; list every requirement ID exactly, one per line`));
        continue;
      }
      if (title && !matching.some((l) => l.toLowerCase().includes(title.toLowerCase()))) {
        issues.push(issue('DELIVERABLES.md', 'missing-requirement-title', `DELIVERABLES.md line for ${id} is missing the short title "${title}" from the requirements document`));
      }
    }
    const wanted = new Set(entries.map((e) => e.id));
    const listed = [...new Set([...deliverables.matchAll(/\bREQ-\d{3}\b/g)].map((m) => m[0]))];
    for (const id of listed) {
      if (!wanted.has(id)) issues.push(issue('DELIVERABLES.md', 'unexpected-requirement-id', `DELIVERABLES.md lists ${id}, which is not in the requirements document`));
    }
  }

  const status = await readBody('STATUS.md');
  if (status !== null) checkedFiles.push('STATUS.md');
  if (status !== null) {
    if (!/\breview(?:ed)?\b/i.test(status)) {
      issues.push(issue('STATUS.md', 'status-not-reviewed', 'STATUS.md must say that the requirements document was reviewed'));
    }
    for (const { id } of entries) {
      if (!new RegExp(`(^|[^A-Za-z0-9-])${id}([^A-Za-z0-9-]|$)`).test(status)) {
        issues.push(issue('STATUS.md', 'missing-requirement-id', `STATUS.md is missing requirement ${id}; list every requirement ID`));
      }
    }
  }

  const required = ['DELIVERABLES.md', 'STATUS.md'];
  const missing = [];
  for (const rel of required) {
    if (!(await readBody(rel))) missing.push(rel);
  }
  if (missing.length) {
    issues.push(issue(missing[0], 'missing-deliverable', `Missing deliverable ${missing.join(', ')}; the requirements task needs both files`));
  }
  return {
    issues,
    checkedFiles,
    hasRealContent: issues.length === 0 && missing.length === 0,
    entries,
  };
}
