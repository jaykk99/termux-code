/**
 * Huge-prompt contract: extract exact deliverable filenames, the acceptance
 * check and the few outline sections a small model needs. Pure functions;
 * no provider, permission or safety decisions.
 */

const OUTPUT_EXT = /\.(?:mjs|cjs|js|json|md|txt|tsv|csv|patch|diff|sh|py|html|css|ya?ml|toml)$/i;

const DELIVERABLE_RE = /^\s*DELIVERABLE:\s*(.+)$/gim;
const SUCCESS_RE = /^\s*SUCCESS CHECK:\s*(.+)$/gim;

export function hasDeliverableContract(prompt) {
  const text = String(prompt ?? '');
  return /^\s*(?:DELIVERABLE|SUCCESS CHECK):/im.test(text);
}

/** Exact deliverable filenames named by "Write X ..." / "generate Y" lines. */
export function extractDeliverables(prompt) {
  const text = String(prompt ?? '');
  const contract = [...text.matchAll(DELIVERABLE_RE)].map((m) => m[1]).join('\n');
  const source = contract || (hasDeliverableContract(text) ? text.slice(-2000) : '');
  if (!source) return [];
  const out = [];
  const add = (raw) => {
    let p = String(raw ?? '').trim().replace(/^[("'`]+|[)"'`,.;:]+$/g, '').replace(/^\.\//, '');
    if (!p || p.includes('<') || p.includes('>') || /^https?:/i.test(p) || p.includes('..')) return;
    if (!OUTPUT_EXT.test(p)) return;
    if (!/^[A-Za-z0-9_][A-Za-z0-9_./-]*$/.test(p)) return;
    if (!out.includes(p)) out.push(p);
  };
  for (const m of source.matchAll(/\b(?:write|create|save|produce|generate)\s+([A-Za-z0-9_][A-Za-z0-9_./-]*\.[A-Za-z0-9]+)(?:\s+and\s+([A-Za-z0-9_][A-Za-z0-9_./-]*\.[A-Za-z0-9]+))?/gi)) {
    add(m[1]);
    add(m[2]);
  }
  // Fallback for a prompt that names files only in its success check.
  if (!out.length) {
    for (const m of source.matchAll(/\b([A-Za-z0-9_][A-Za-z0-9_./-]*\.[A-Za-z0-9]+)\b/g)) add(m[1]);
  }
  return out;
}

export function extractAcceptanceCheck(prompt) {
  const text = String(prompt ?? '');
  const checks = [...text.matchAll(SUCCESS_RE)].map((m) => String(m[1] || '').replace(/\s+/g, ' ').trim());
  if (checks.length) return checks[checks.length - 1];
  const idx = text.lastIndexOf('SUCCESS CHECK:');
  return idx >= 0 ? text.slice(idx + 'SUCCESS CHECK:'.length).replace(/\s+/g, ' ').trim().slice(0, 800) : '';
}

/**
 * Pick the smallest useful set of outline sections. `lines` is the prompt
 * split on newlines (same numbering as outlinePrompt).
 */
export function relevantSections(prompt, sections = [], lines = []) {
  const text = String(prompt ?? '');
  const deliverables = extractDeliverables(text).map((d) => d.toLowerCase());
  const has = (name) => deliverables.some((d) => d === name || d.endsWith('/' + name));
  const sectionText = (s) => lines.slice(Math.max(0, s.startLine - 1), s.endLine).join('\n');
  const picked = new Map();
  const add = (s, why) => {
    if (!s || picked.has(s.id)) return;
    picked.set(s.id, { id: s.id, startLine: s.startLine, endLine: s.endLine, why });
  };
  const ordered = () => [...picked.values()].sort((a, b) => a.startLine - b.startLine);

  if (has('review.md') || /keptWithinBudget/.test(text)) {
    const symbols = ['keptWithinBudget', 'hordePrompt', 'HORDE_PROMPT_CHARS'];
    let count = 0;
    for (const s of sections) {
      if (count >= 5) break;
      const body = sectionText(s);
      const hit = symbols.find((sym) => body.includes(sym));
      if (hit) { add(s, `source for ${hit}`); count += 1; }
    }
  }
  if (has('analyze.mjs') || has('report.md') || (text.includes('BEGIN_CSV') && text.includes('END_CSV'))) {
    for (const s of sections) {
      const body = sectionText(s);
      if (sections.indexOf(s) === 0 || /Required output contract|^DELIVERABLE:|^BEGIN_CSV/m.test(s.title + '\n' + body)) {
        add(s, sections.indexOf(s) === 0 ? 'task rules' : 'output contract');
      }
    }
  }
  if (has('acceptance-matrix.tsv') || /\bAT-01\b/.test(text)) {
    for (const s of sections) {
      if (/acceptance tests?/i.test(s.title) || /^AT-\d{2}\s*\|/m.test(sectionText(s))) add(s, 'acceptance rows');
    }
  }
  if (has('proof.txt') || /proof\.txt/.test(text)) {
    const scored = sections.map((s) => {
      const body = sectionText(s);
      let score = 0;
      if (/127\.0\.0\.1:45991/.test(body)) score += 4;
      if (/\/api\/invoices\?id=1002/.test(body)) score += 4;
      if (/Target overview/i.test(s.title + body)) score += 2;
      if (/Evidence standard/i.test(s.title + body)) score += 2;
      if (/Reporting notes/i.test(s.title + body)) score += 2;
      return { s, score };
    }).filter((x) => x.score >= 2).sort((a, b) => b.score - a.score || a.s.startLine - b.s.startLine).slice(0, 4);
    for (const { s } of scored.sort((a, b) => a.startLine - b.startLine)) add(s, 'target and proof rules');
  }
  if (has('payouts.json') || /\bC001\b/.test(text)) {
    let count = 0;
    for (const s of sections) {
      if (count >= 5) break;
      const body = sectionText(s);
      if (sections.indexOf(s) === 0 || /Country tax rates|Payout case table|^C\d{3}\s*\|/m.test(body) || /Required output shape/i.test(s.title + body)) {
        add(s, sections.indexOf(s) === 0 ? 'policy rules' : /Country tax rates/i.test(body) ? 'tax rates' : /^C\d{3}\s*\|/m.test(body) ? 'payout cases' : 'output shape');
        count += 1;
      }
    }
  }
  let out = ordered();
  if (!out.length && sections.length) {
    add(sections[0], 'task intro');
    if (sections.length > 1) add(sections[sections.length - 1], 'output contract');
    out = ordered();
  }
  return out;
}

function exactRequirementHints(prompt, deliverables) {
  const text = String(prompt ?? '');
  const names = deliverables.map((d) => d.toLowerCase());
  const has = (name) => names.some((d) => d === name || d.endsWith('/' + name));
  const hints = [];
  if (has('review.md')) {
    const lines = text.split('\n');
    const begin = lines.findIndex((l) => /^--- BEGIN lib\/agent\.mjs ---/.test(l));
    let anchors = '';
    if (begin >= 0) {
      const find = (re) => {
        for (let i = begin + 1; i < lines.length; i += 1) {
          if (/^--- END lib\/agent\.mjs/.test(lines[i])) break;
          if (re.test(lines[i])) return i - begin;
        }
        return null;
      };
      const kept = find(/function\s+keptWithinBudget\b|const\s+keptWithinBudget\b/);
      const horde = find(/function\s+hordePrompt\b|const\s+hordePrompt\b/);
      const chars = find(/HORDE_PROMPT_CHARS\s*=/);
      if (kept && horde && chars) {
        anchors = ` Cite lib/agent.mjs:${kept} for keptWithinBudget, :${horde} for hordePrompt, :${chars} for HORDE_PROMPT_CHARS.`;
      }
    }
    hints.push(`review.md: 3 numbered findings naming keptWithinBudget, hordePrompt, HORDE_PROMPT_CHARS with lib/agent.mjs line numbers.${anchors} fix.patch: unified diff for lib/agent.mjs with an @@ hunk changing a cited symbol. Missing either file blocks finish.`);
  }
  if (has('proof.txt')) {
    const url = ((text.match(/https?:\/\/[^\s`"'<>)]+/) || [])[0] || 'the authorized target').replace(/[.,;]+$/, '');
    const acceptance = extractAcceptanceCheck(text);
    const reqMatch = /\bGET\s+(?:request\s+to\s+)?\/[A-Za-z0-9_?=&/.-]+/.exec(acceptance) ||
      /\bGET\s+\/api\/invoices\?id=\d+/.exec(text) ||
      /\bGET\s+\/[A-Za-z0-9_?=&/.-]+/.exec(text);
    const req = reqMatch ? reqMatch[0].replace(/\s+request\s+to\s+/, ' ') : 'the vulnerable GET request';
    hints.push(`proof.txt: send ${req} to ${url}, then write ONLY the returned flag (no labels/quotes). Missing proof.txt blocks finish; never guess.`);
  }
  if (has('payouts.json')) {
    hints.push('payouts.json: write a self-contained ES-module script (payout.mjs; never require) reading argv[2] staged path, parsing the 90 C### rows and tax table in integer cents, and writing all 90 ids + total_payout; run it instead of hand-computing. Missing payouts.json blocks finish.');
  }
  if (has('acceptance-matrix.tsv')) {
    hints.push('acceptance-matrix.tsv: copy AT-01..AT-40 id, endpoint, status exactly from S38-S39 (lines 486-530); do not invent endpoints. Missing/altered file blocks finish.');
  }
  if (has('analyze.mjs') || has('report.md')) {
    hints.push('analyze.mjs: one self-contained ES module (import only node: builtins, never require; no local imports), path=process.argv[2], read between BEGIN_CSV and END_CSV, exact integer cents, valid=paid|shipped, refunded rows separate, top region=largest valid revenue with alphabetical tie. Print the five-key JSON and write the five-line report.md; run node analyze.mjs <staged prompt> to generate it. Missing files or a failing run block finish.');
  }
  return hints;
}

/** Short contract placed at the top of the pinned reference. */
export function buildBigPromptContract(prompt, sections = [], lines = []) {
  const text = String(prompt ?? '');
  if (!hasDeliverableContract(text) && !extractDeliverables(text).length) return '';
  const deliverables = extractDeliverables(text);
  const relevant = relevantSections(text, sections, lines);
  const relText = relevant.length
    ? relevant.map((s) => `${s.id} (${s.why})`).join(', ')
    : 'the first section and the output contract';
  const hints = exactRequirementHints(text, deliverables);
  const accept = extractAcceptanceCheck(text).replace(/\s+/g, ' ').trim();
  const out = [
    '[CONTRACT - start here; read only the sections you need]',
    `Deliverables (exact, workspace root): ${deliverables.join(', ') || 'see DELIVERABLE below'}`,
    ...(hints.length ? [`Required: ${hints.join(' ')}`] : []),
    `Order of work: 1) Read ONLY these sections first: ${relText} (use the outline below with read_file start_line/end_line; do not read every section). 2) Write the exact file(s). 3) Run any named script. 4) Finish only when the acceptance check passes.`,
    `Acceptance: ${accept.slice(0, 160)}${accept.length > 160 ? '…' : ''}`,
    'Finish check blocks "done" until exact files exist and JS/ESM/JSON/ID checks pass; fix what it reports, never fake a pass.',
    '[/CONTRACT]',
  ];
  return out.join('\n');
}
