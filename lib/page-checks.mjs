/**
 * Static page finish validation: real final content, no placeholder markers,
 * and no unchanged starter text. Prompt-driven structure checks only fire
 * when the prompt explicitly names that structure.
 */
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { specFiles, creationNamedFiles, updateNamedFiles } from './spec-files.mjs';

const PAGE_EXT = /\.(?:html?|css)$/i;
const PLACEHOLDER_RE = /\b(?:TODO|FIXME|TBD|WIP|placeholder|lorem ipsum|coming soon|old page|replace me|your (?:content|heading|title) here|add (?:content|text) here|insert .* here)\b/i;

function cleanPath(p) {
  return String(p ?? '').replace(/\\/g, '/').replace(/^\.\//, '');
}

export function pageTaskRequested(prompt) {
  const text = String(prompt ?? '');
  const pageWords = /\b(?:landing page|static (?:web )?page|web page|webpage|call-to-action|semantic html)\b/i.test(text);
  // A larger app can ship an index.html dashboard without being a page task
  // (HookWatch does). Require page wording plus a named html/css file, or the
  // explicit static-page pair index.html + styles.css; a vague "build a
  // landing page" chat prompt with no named file is not a page-file gate.
  const anyPageFile = /\.(?:html?|css)\b/i.test(text);
  const staticPair = /\bindex\.html?\b/i.test(text) && /\bstyles\.css\b/i.test(text);
  return staticPair || (pageWords && anyPageFile);
}

export function pageDeliverables(prompt) {
  const text = String(prompt ?? '');
  const listed = [...specFiles(text), ...creationNamedFiles(text), ...updateNamedFiles(text)]
    .map(cleanPath)
    .filter((f) => PAGE_EXT.test(f));
  return [...new Set(listed)];
}

/** Capture existing content of files a task may update (for unchanged-starter checks). */
export async function captureWorkspaceBaseline(root, prompt) {
  const out = {};
  if (!root) return out;
  const candidates = [...new Set([
    ...pageDeliverables(prompt),
    ...specFiles(prompt).map(cleanPath),
  ])];
  for (const rel of candidates.slice(0, 80)) {
    try {
      const st = await fs.lstat(path.join(root, rel));
      if (st.isSymbolicLink() || !st.isFile() || st.size > 1_000_000) continue;
      out[rel] = await fs.readFile(path.join(root, rel), 'utf8');
    } catch { /* file does not exist yet */ }
  }
  return out;
}

function normalize(s) {
  return String(s ?? '').replace(/\r\n/g, '\n').replace(/\s+/g, ' ').trim();
}

function issue(rel, code, message, diff = '') {
  return {
    code, file: rel, message,
    diff: diff || `--- a/${rel}\n+++ b/${rel}\n@@ page content @@\n- placeholder or starter text\n+ <real final page content required by the prompt>`,
  };
}

/**
 * Validate page deliverables. `texts` is a Map or object of rel -> content;
 * falls back to disk. `baseline` holds pre-edit content for starter checks.
 * Returns { issues, checkedFiles, hasRealContent }.
 */
export async function checkPageFinish(root, prompt, {
  texts = new Map(), baseline = {}, delivered = [],
} = {}) {
  if (!root || !pageTaskRequested(prompt)) return { issues: [], checkedFiles: [], hasRealContent: false };
  const text = String(prompt ?? '');
  const files = [...new Set([...pageDeliverables(text), ...(delivered || []).filter((f) => PAGE_EXT.test(f))])];
  const issues = [];
  const checkedFiles = [];
  const readBody = async (rel) => {
    if (texts instanceof Map && texts.has(rel)) return texts.get(rel);
    if (texts && typeof texts === 'object' && Object.hasOwn(texts, rel)) return texts[rel];
    try { return await fs.readFile(path.join(root, rel), 'utf8'); } catch { return null; }
  };
  const h1Name = /hero heading naming\s+['"`]?([A-Za-z0-9][A-Za-z0-9 &.-]{1,60}?)['"`]?(?=[,.;]|\s+(?:a|an|and|with)\b|$)/i.exec(text)?.[1]
    || /hero heading (?:that )?(?:names?|naming)\s+['"`]?([A-Za-z0-9][A-Za-z0-9 &.-]{1,60})['"`]?/i.exec(text)?.[1]
    || '';
  const featureCount = Number(/features? section with at least\s+(\d+)\s+feature/i.exec(text)?.[1] || 0);
  const year = /\b(20\d{2})\b/.exec(text)?.[1] || '';
  const noExternal = /no external URLs?/i.test(text);

  for (const rel of files) {
    const body = await readBody(rel);
    if (body === null) continue; // missing deliverables are reported by the main finish check
    checkedFiles.push(rel);
    const trimmed = String(body).trim();
    const prev = baseline?.[rel];
    if (!trimmed) {
      issues.push(issue(rel, 'empty-deliverable', `${rel} exists but is empty; write the final page content`));
      continue;
    }
    if (prev !== undefined && normalize(prev) === normalize(trimmed)) {
      issues.push(issue(rel, 'unchanged-starter', `${rel} still contains the unchanged starter content; replace it with the real final page content requested`));
      continue;
    }
    const badMarker = PLACEHOLDER_RE.exec(trimmed);
    if (badMarker) {
      issues.push(issue(rel, 'placeholder-deliverable', `${rel} still contains placeholder/TODO text ("${badMarker[0]}"); remove every placeholder and write the real final content`));
      continue;
    }
    if (/\.html?$/i.test(rel)) {
      const visibleText = trimmed.replace(/<script[\s\S]*?<\/script>/gi, ' ').replace(/<style[\s\S]*?<\/style>/gi, ' ')
        .replace(/<!--[\s\S]*?-->/g, ' ').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
      if (!/<(?:html|body|main|header|footer|section|h1|div)\b/i.test(trimmed) || visibleText.length < 30) {
        issues.push(issue(rel, 'page-too-thin', `${rel} has no real page content (need a real HTML structure and visible text, not a stub)`));
      }
      if (/\b<header\b/i.test(text) && !/<header\b/i.test(trimmed)) {
        issues.push(issue(rel, 'page-missing-structure', `${rel} is missing the requested <header> element`));
      }
      if (/\b<main\b/i.test(text) && !/<main\b/i.test(trimmed)) {
        issues.push(issue(rel, 'page-missing-structure', `${rel} is missing the requested <main> element`));
      }
      if (/\bfooter\b/i.test(text) && !/<footer\b/i.test(trimmed)) {
        issues.push(issue(rel, 'page-missing-structure', `${rel} is missing the requested <footer> element`));
      }
      if (h1Name && !new RegExp(`<h1\\b[^>]*>[^<]*${h1Name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`, 'i').test(trimmed)) {
        issues.push(issue(rel, 'page-missing-hero', `${rel} must have a hero <h1> heading naming ${h1Name}`));
      }
      if (/href=["']#signup["']/i.test(text) && !/<a\b[^>]*href=["']#signup["']/i.test(trimmed)) {
        issues.push(issue(rel, 'page-missing-cta', `${rel} must include a call-to-action link with href="#signup"`));
      }
      if (featureCount > 0) {
        const featureItems = [...trimmed.matchAll(/<li\b/gi)].length;
        const featureBlocks = [...trimmed.matchAll(/class=["'][^"']*feature[^"']*["']/gi)].length;
        const sectionMatch = /<section\b[^>]*\bfeatures?\b[^>]*>([\s\S]*?)<\/section>/i.exec(trimmed);
        const sectionItems = sectionMatch ? Math.max([...sectionMatch[1].matchAll(/<li\b/gi)].length, [...sectionMatch[1].matchAll(/<(?:article|div)\b/gi)].length) : 0;
        const count = Math.max(featureItems, featureBlocks, sectionItems);
        if (count < featureCount) {
          issues.push(issue(rel, 'page-too-few-features', `${rel} must include a features section with at least ${featureCount} feature items (found ${count})`));
        }
      }
      if (year && /\bfooter\b/i.test(text) && !trimmed.includes(year)) {
        issues.push(issue(rel, 'page-missing-footer-year', `${rel} footer must include ${year}`));
      }
      if (/\bstyles\.css\b/i.test(text) && /\blink styles\.css\b/i.test(text) && !/<link\b[^>]*href=["'](?:\.\/)?styles\.css["']/i.test(trimmed)) {
        issues.push(issue(rel, 'page-missing-stylesheet', `${rel} must link styles.css with <link rel="stylesheet" href="styles.css">`));
      }
      if (noExternal && /https?:\/\//i.test(trimmed)) {
        issues.push(issue(rel, 'page-external-url', `${rel} uses an external URL but the prompt forbids external URLs; use local/inline assets only`));
      }
    } else if (/\.css$/i.test(rel)) {
      const rules = [...trimmed.matchAll(/\{[^}]*\}/g)].length;
      if (rules < 2 || trimmed.length < 40) {
        issues.push(issue(rel, 'page-too-thin', `${rel} has no real stylesheet rules (need real CSS rules, not a stub)`));
      }
      if (noExternal && /https?:\/\//i.test(trimmed)) {
        issues.push(issue(rel, 'page-external-url', `${rel} uses an external URL but the prompt forbids external URLs; keep CSS local`));
      }
    }
  }
  return {
    issues,
    checkedFiles,
    hasRealContent: files.length > 0 && issues.length === 0,
    files,
  };
}
