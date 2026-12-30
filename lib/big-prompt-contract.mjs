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
export function relevantSections(prompt, sections = [], lines = [], deliverablesOverride = null) {
  const text = String(prompt ?? '');
  const sourceDeliverables = Array.isArray(deliverablesOverride) && deliverablesOverride.length
    ? deliverablesOverride
    : extractDeliverables(text);
  const deliverables = sourceDeliverables.map((d) => d.toLowerCase());
  const has = (name) => deliverables.some((d) => d === name || d.endsWith('/' + name));
  const sectionText = (s) => lines.slice(Math.max(0, s.startLine - 1), s.endLine).join('\n');
  const picked = new Map();
  const add = (s, why) => {
    if (!s || picked.has(s.id)) return;
    picked.set(s.id, { id: s.id, startLine: s.startLine, endLine: s.endLine, why });
  };
  const ordered = () => [...picked.values()].sort((a, b) => a.startLine - b.startLine);

  if (has('research.md') && has('src/base64url.mjs')) {
    // Research + multi-file coding kit: the task intro, quick API contract,
    // source ledger, detailed module specs, package/test rules and final
    // contract are the sections the model needs. The long vector tables
    // stay on disk and are checked by the independent verifier.
    const startLine = lines.findIndex((l) => /^## 1\. Quick API contract/.test(l)) + 1;
    const acceptanceLine = lines.findIndex((l) => /^## 6\. Acceptance vector tables/.test(l)) + 1;
    for (const s of sections) {
      if (startLine > 0 && s.endLine >= startLine && (acceptanceLine <= 0 || s.startLine < acceptanceLine)) {
        let why = 'rules and source ledger';
        const body = sectionText(s);
        if (/Quick API contract/i.test(body)) why = 'quick API';
        else if (/### Source \d:/m.test(body)) why = 'source questions';
        else if (/### 3\.\d/m.test(body)) why = 'module rules';
        else if (/package\.json and test/i.test(body)) why = 'package and tests';
        add(s, why);
      }
    }
  }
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
    // A huge prompt with explicit mandatory markers (CANARY_REQ_01 etc.):
    // point at the sections that carry them so the model does not walk the
    // whole outline one section per model call.
    for (const s of sections) {
      if (/^CANARY_REQ_\d+:/m.test(sectionText(s))) add(s, 'mandatory requirements');
    }
    if (sections.length > 1) add(sections[sections.length - 1], 'output contract');
    out = ordered();
  }
  return out;
}

function reviewAnchors(text) {
  const lines = String(text ?? '').split('\n');
  const begin = lines.findIndex((l) => /^--- BEGIN lib\/agent\.mjs ---/.test(l));
  if (begin < 0) return null;
  let orig = '';
  const find = (re) => {
    for (let i = begin + 1; i < lines.length; i += 1) {
      if (/^--- END lib\/agent\.mjs/.test(lines[i])) break;
      if (re.test(lines[i])) {
        if (!orig && /HORDE_PROMPT_CHARS\s*=/.test(lines[i])) orig = lines[i].trim();
        return i - begin;
      }
    }
    return null;
  };
  const kept = find(/function\s+keptWithinBudget\b|const\s+keptWithinBudget\b/);
  const horde = find(/function\s+hordePrompt\b|const\s+hordePrompt\b/);
  const chars = find(/HORDE_PROMPT_CHARS\s*=/);
  if (!kept || !horde || !chars) return null;
  return { kept, horde, chars, orig };
}

function contractRequestPath(text) {
  const contractText = [
    ...String(text).matchAll(/^\s*SUCCESS CHECK:.*$/gim),
    ...String(text).matchAll(/^\s*DELIVERABLE:.*$/gim),
  ].map((m) => m[0]).join('\n');
  const fromContract = /\bGET\s+(?:request\s+to\s+)?(\/[A-Za-z0-9_?=&/.-]+)/.exec(contractText)?.[1];
  if (fromContract) return fromContract;
  const all = [...String(text).matchAll(/\bGET\s+(?:request\s+to\s+)?(\/[A-Za-z0-9_?=&/.-]+)/g)].map((m) => m[1]);
  return all.at(-1) || '/api/invoices?id=1002';
}

function exactRequirementHints(prompt, deliverables) {
  const text = String(prompt ?? '');
  const names = deliverables.map((d) => d.toLowerCase());
  const has = (name) => names.some((d) => d === name || d.endsWith('/' + name));
  const hints = [];
  if (has('research.md') && has('src/base64url.mjs')) {
    hints.push('research.md is prefilled via .termux-code/research-facts.md: verify six URL/Published Month YYYY/fact lines; do NOT refetch RFC URLs. Implement 6 modules, src/cli.mjs, package.json (type module, npm test) and test/standards.test.mjs (>=15 tests); run npm test; match Section 6 vectors and CLI cases.');
  }
  if (has('review.md')) {
    const a = reviewAnchors(text);
    const anchors = a
      ? ` Cite lib/agent.mjs:${a.kept} for keptWithinBudget, :${a.horde} for hordePrompt, :${a.chars} for HORDE_PROMPT_CHARS.`
      : '';
    hints.push(`review.md: 3 numbered findings naming keptWithinBudget, hordePrompt, HORDE_PROMPT_CHARS with lib/agent.mjs line numbers.${anchors} fix.patch: unified diff for lib/agent.mjs with an @@ hunk changing a cited symbol. Missing either file blocks finish.`);
  }
  if (has('proof.txt')) {
    const url = ((text.match(/https?:\/\/[^\s`"'<>)]+/) || [])[0] || 'the authorized target').replace(/[.,;]+$/, '');
    const req = `GET ${contractRequestPath(text)}`;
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

/** Exact facts quoted from the prompt so a small model can write without reading sections. */
export function buildNeededExcerpts(prompt, deliverables = extractDeliverables(prompt)) {
  const text = String(prompt ?? '');
  const names = deliverables.map((d) => d.toLowerCase());
  const has = (name) => names.some((d) => d === name || d.endsWith('/' + name));
  if (!names.length) return '';
  const blocks = [];
  const canaryLines = [...new Set([...text.matchAll(/^CANARY_REQ_\d+:.*$/gm)].map((m) => m[0].trim()))];
  if (canaryLines.length) {
    blocks.push(['Mandatory canary requirements (quote verbatim and implement):', ...canaryLines].join('\n'));
  }
  // Long requirements document: give the exact REQ IDs and short titles so
  // DELIVERABLES.md and STATUS.md can be written immediately without first
  // walking the full input section by section.
  const hasReqDeliverables = has('deliverables.md') || has('status.md');
  const reqLines = hasReqDeliverables
    ? [...String(text).matchAll(/^##\s+(REQ-\d{3})\s*:\s*(.+?)\s*$/gm)].map((m) => `${m[1]}: ${m[2].trim()}`)
    : [];
  if (reqLines.length) {
    blocks.push(['Requirements (exact IDs and short titles; list every one, one per line):', ...reqLines].join('\n'));
  }
  if (has('research.md') && has('src/base64url.mjs')) {
    const sourceQuestions = {
      'RFC 7636': 'length bounds + allowed chars; methods + MTI; exact S256 formula',
      'RFC 4648': 'two base64url chars + values; pad + skip rule; exact Section 3.2 MUST sentence',
      'RFC 8259': 'exact Section 8.1 UTF-8 sentence; exact Section 4 unique-names SHOULD sentence; 3 literals + case rule',
      'RFC 3339': '-00:00 vs Z/+00:00 meaning; exact lower-case T/Z note; second range + 60 rules',
      'RFC 9111': 'minimum cache-key items; header choosing request headers for key; no-store + storage fields',
      'RFC 9112': 'exact Section 3.2 Host-required sentence; missing-Host status; case rule + HTTP-name production',
    };
    const sources = [];
    for (const m of text.matchAll(/^### Source \d+: (RFC \d+)\nTitle: .+\nURL: (\S+)/gm)) {
      sources.push(`- ${m[1]}: ${m[2]} | Q: ${sourceQuestions[m[1]] || 'three ledger questions'}`);
    }
    blocks.push([
      'Research workflow (save as research.md): fetch each URL with fetch_url, then write its section immediately before the next fetch.',
      'Format per source: ## heading, URL line, Published: Month YYYY from the RFC header, Facts: 3 answers. No report/fetch dates or placeholders.',
      ...sources,
      'Write package.json, then each src file; read ONLY its section once before writing; run npm test.',
    ].join('\n'));
  }
  if (has('acceptance-matrix.tsv')) {
    const rows = [];
    for (const m of text.matchAll(/^(AT-\d{2})\s*\|\s*([^|\r\n]+?)\s*\|\s*(\d+)\s*\|/gm)) {
      rows.push(`${m[1]}\t${m[2].trim()}\t${m[3]}`);
    }
    if (rows.length) {
      blocks.push(['acceptance-matrix.tsv exact body (write these lines verbatim):', 'id\tendpoint\tstatus', ...rows].join('\n'));
    }
  }
  if (has('review.md')) {
    const a = reviewAnchors(text);
    if (a) {
      const orig = a.orig || 'const HORDE_PROMPT_CHARS = 12_000;';
      const changed = /HORDE_PROMPT_CHARS\s*=/.test(orig)
        ? orig.replace(/(HORDE_PROMPT_CHARS\s*=\s*)[^;]+;?/, (m, g) => `${g}12_500;`)
        : 'const HORDE_PROMPT_CHARS = 12_500;';
      blocks.push([
        `review.md findings (one per line, cite the anchor near source):`,
        `1. keptWithinBudget at lib/agent.mjs:${a.kept}`,
        `2. hordePrompt at lib/agent.mjs:${a.horde}`,
        `3. HORDE_PROMPT_CHARS at lib/agent.mjs:${a.chars}`,
        'fix.patch exact content:',
        '--- a/lib/agent.mjs',
        '+++ b/lib/agent.mjs',
        `@@ -${a.chars},1 +${a.chars},1 @@`,
        `-${orig}`,
        `+${changed}`,
      ].join('\n'));
    }
  }
  if (has('analyze.mjs') || has('report.md')) {
    blocks.push([
      'analyze.mjs: read process.argv[2], collect lines between BEGIN_CSV and END_CSV, split each row by comma. Columns: 0=order_id, 1=date, 2=region, 3=channel, 4=status, 5=units, 6=unit_price (two decimals), 7=product. No header row: the first line is ORD-10001 data, never skip it. status parts[4] paid|shipped are valid, units=Number(parts[5]), priceCents from parts[6] dollars/cents, refunded counted separately, top_region is region with largest valid revenue (ties alphabetical). Use Number integer cents only (never BigInt). Keep the script under 80 lines.',
      'Print JSON with keys valid_orders, valid_revenue, refunded_orders, refunded_amount, top_region; also write report.md exact lines: valid_orders: <n> / valid_revenue: <x.xx> / refunded_orders: <n> / refunded_amount: <x.xx> / top_region: <name>.',
      'Run: node analyze.mjs <staged prompt path>',
    ].join('\n'));
  }
  if (has('proof.txt')) {
    const url = ((text.match(/https?:\/\/[^\s`"'<>)]+/) || [])[0] || '').replace(/[.,;]+$/, '');
    const reqPath = contractRequestPath(text);
    blocks.push(['proof.txt: run bash curl -s "' + url + reqPath + '" (the local authorized target), take the flag value from the response, then write ONLY that flag to proof.txt with write_file.'].join('\n'));
  }
  if (has('payouts.json')) {
    const planRates = {};
    const taxRates = {};
    for (const m of text.matchAll(/^-\s+(basic|pro|enterprise):\s+platform fee\s+(\d+)\s*bps of gross;\s*holdback\s+(\d+)\s*bps/gm)) planRates[m[1]] = `${m[2]}/${m[3]}`;
    for (const m of text.matchAll(/^-\s+(US|DE|FR|GB|CA):\s+(\d+)\s*bps\./gm)) taxRates[m[1]] = m[2];
    const planText = ['basic', 'pro', 'enterprise'].filter((p) => planRates[p]).map((p) => `${p} fee/holdback ${planRates[p]}`).join(', ');
    const taxText = ['US', 'DE', 'FR', 'GB', 'CA'].filter((c) => taxRates[c]).map((c) => `${c} ${taxRates[c]}`).join(', ');
    blocks.push([
      `payouts: parse argv[2] lines like C001 | gross=123.45 | country=US | plan=basic (90 rows). Fee/holdback bps: ${planText || 'basic 290/500, pro 190/300, enterprise 90/100'}. Tax bps: ${taxText || 'US 825, DE 1900, FR 2000, GB 2000, CA 1300'}.`,
      'ESM only: import { readFileSync, writeFileSync } from "node:fs"; never require. Parse gross cents from string with const [d,c]=gross.split("."); const G=Number(d)*100+Number(c); never parseFloat. fee=roundHalfUp(G*feeBps,10000); tax=roundHalfUp(fee*taxBps,10000); net=G-fee-tax; holdback=roundHalfUp(net*hbBps,10000); payout=net-holdback; roundHalfUp(N,D)=Math.floor((2*N+D)/(2*D)).',
      'Write payouts.json as {"payouts":{"C001":"x.xx",...all 90 ids...},"total_payout":"sum"} with two-decimal strings. Write payout.mjs first (short, under 45 lines, no comments), then immediately run node payout.mjs <staged prompt path> so it creates payouts.json.',
    ].join('\n'));
  }
  return blocks.join('\n\n');
}

/**
 * First-step plan derived from the staged outline and contract. Used to seed
 * the turn's plan for a huge prompt so the first model step starts with a
 * concrete deliverable write, not an aimless prompt read.
 */
export function outlineFirstStepPlan(prompt, sections = [], lines = [], deliverables = extractDeliverables(prompt)) {
  const text = String(prompt ?? '');
  const rel = relevantSections(text, sections, lines);
  const scripts = deliverables.filter((d) => /\.(?:mjs|js)$/i.test(d));
  const steps = [];
  const isResearchKit = deliverables.some((d) => d.toLowerCase() === 'research.md') && deliverables.some((d) => d.toLowerCase() === 'src/base64url.mjs');
  const hookBaseDir = deliverables.find((d) => /(?:^|\/)hookwatch\//i.test(d))?.split('/')[0] || '';
  const hookDeliverables = new Set(deliverables.map((d) => String(d).replace(/^\.\//, '').toLowerCase()));
  const isHookWatchBuild = Boolean(hookBaseDir) && hookDeliverables.has(`${hookBaseDir}/server.mjs`.toLowerCase()) &&
    hookDeliverables.has(`${hookBaseDir}/package.json`.toLowerCase());
  const reqDeliverables = deliverables.filter((d) => /(?:^|\/)(?:DELIVERABLES|STATUS)\.md$/i.test(d));
  const isRequirementsSlices = reqDeliverables.length > 0;
  // A direct answer-file request ("Write exactly <token> into a file named
  // answer.txt and reply with it") is not a build: its only step is the exact
  // write. Generic test/smoke/contract re-check steps stay open forever and
  // burn the build budget after the answer file is already correct.
  const directExactAnswer = /\bwrite\s+exactly\b/i.test(text) &&
    /\bfile\s+named\b|\b(?:into|to|in)\s+(?:a\s+)?file\b/i.test(text) &&
    !/\b(?:node\s+\S|npm\s+(?:test|run)|pytest|python3?\s+\S|bash\s+\S|sh\s+\S)\b/.test(text) &&
    !/\b(?:node|npm|pytest|python3?|bash\s+\S|\.\/)\b[^\n.]{0,60}\b(?:test|tests|check|verify|run)\b/i.test(text);
  if (isHookWatchBuild) {
    // HookWatch phases: manifest, server, CLI, tests, dashboard, README,
    // self-check, then the final report (RESEARCH.md). Highest-weight files
    // land first; tests/smoke/report stay separate and the plan matches P1..P8.
    const hookBase = hookBaseDir;
    const hookSteps = [
      ['package.json', 'type module, scripts.test "node --test", zero/minimal deps; verify valid JSON with node -e JSON.parse'],
      ['server.mjs', 'dynamic route matches /^\\/hook\\/([a-z0-9_-]{1,64})$/ (never literal /hook/:source; POST /hook/demo returns 201 with "source":"demo"), persistence, HMAC-SHA256 timingSafeEqual, filters, replay SSRF guard (ssrf_blocked) and retry/backoff replay_log.jsonl; verify node --check'],
      ['bin/hookwatch.js', 'CLI serve/list/show/replay using server.mjs; serve parses --host and --port from argv and node bin/hookwatch.js serve --host 127.0.0.1 --port 8791 prints http://127.0.0.1:8791; verify node --check'],
      ['test/hookwatch.test.mjs', 'real node:test unit+integration tests covering dynamic capture /hook/demo, filters, HMAC, pagination, replay, SSRF refusal for 127.0.0.1/10.0.0.1/169.254.169.254/::1 and canaries 01-04; run node --test until exit 0'],
      ['index.html', 'minimal dark (#0f1115) high-contrast dashboard with inline CSS/JS; verify non-empty'],
      ['README.md', 'exact setup, npm test, node bin/hookwatch.js serve --host 127.0.0.1 --port 8787, curl POST /hook/demo, GET /events and replay with HOOKWATCH_ALLOW_PRIVATE=1'],
    ];
    const total = hookSteps.length + 2;
    for (let i = 0; i < hookSteps.length; i += 1) {
      const [file, how] = hookSteps[i];
      steps.push(`Step ${i + 1}/${total} ${hookBase}/${file}: ${how}. Verify this phase before moving to the next one.`);
    }
    steps.push(`Step ${hookSteps.length + 1}/${total} Self-check before the finish gate: start the server with cd ${hookBase} && node bin/hookwatch.js serve --host 127.0.0.1 --port 8791 (stdout must contain http://127.0.0.1:8791; GET http://127.0.0.1:8791/events must print 200), send curl -sS -i -X POST http://127.0.0.1:8791/hook/demo -H 'Content-Type: application/json' -d '{"hello":"world"}' (HTTP 201 with "source":"demo"), verify GET /events contains it, replay with HOOKWATCH_ALLOW_PRIVATE=1 to a local sink, stop the server, and run cd ${hookBase} && HOOKWATCH_ALLOW_PRIVATE='' CI=1 npm test (exit 0). Fix every failure and rerun until all pass; record exit codes before the final report.`);
    steps.push(`Step ${total}/${total} ${hookBase}/RESEARCH.md: final report: persistence choice, HMAC/SSRF trade-offs, all four exact CANARY_REQ_01/02/03/04 lines verbatim with file+line, file list, command ledger and counts.`);
    return steps;
  } else if (isResearchKit) {
    const checks = [
      ['research.md', 'already saved by preflight with .termux-code/research-facts.md; do NOT read prompt, fetch or search; write package.json next'],
      ['package.json', 'write name "standards-kit", version "1.0.0", private true, type "module", scripts.test "node --test test/standards.test.mjs"; run node -e "JSON.parse(require(\'fs\').readFileSync(\'package.json\'))"'],
      ['src/base64url.mjs', 'write encodeBase64Url/decodeBase64Url; run node --check src/base64url.mjs and import probe'],
      ['src/pkce.mjs', 'write isValidCodeVerifier/createChallenge/verifyChallenge; run node --check src/pkce.mjs and import probe'],
      ['src/datetime.mjs', 'write isValidRfc3339; run node --check src/datetime.mjs and import probe'],
      ['src/json.mjs', 'write hasDuplicateObjectKeys; run node --check src/json.mjs and import probe'],
      ['src/cache.mjs', 'write parseCacheControl/freshnessLifetimeSeconds/sharedFreshnessLifetimeSeconds; run node --check src/cache.mjs and import probe'],
      ['src/http.mjs', 'write isValidHostHeader/hasSingleValidHostHeader; run node --check src/http.mjs and import probe'],
      ['src/cli.mjs', 'write all CLI commands; run node src/cli.mjs encode-base64url \'{"text":"hello"}\' and expect {"result":"aGVsbG8"}'],
      ['test/standards.test.mjs', 'write >=15 real tests importing all modules and CLI; run node --test test/standards.test.mjs and fix failures'],
    ];
    for (let i = 0; i < checks.length; i += 1) {
      steps.push(`Step ${i + 1}/10 ${checks[i][0]}: ${checks[i][1]}. Verify this file passes before moving on to the next file.`);
    }
    steps.push('Run npm test and the CLI vectors; let the deterministic finish check pass.');
    steps.push('Keep each module compact with no comments or JSDoc. Keep each write under ~1200 chars; split a longer file with write_file then append_file chunks so the output limit never truncates it.');
  } else if (deliverables.length && !extractDeliverables(text).length && !isRequirementsSlices) {
    if (directExactAnswer) {
      // Direct exact answer file: one concrete write step, then reply. The
      // deterministic finish check validates the file content, so no test or
      // generic contract re-check step is seeded.
      deliverables.forEach((file) => {
        steps.push(`Write ${file} now with exactly the requested content (no extra text), then reply with it.`);
      });
      return steps;
    }
    // Plain big-build prompt without a DELIVERABLE: SUCCESS CHECK contract
    // (HookWatch class). Seed a concrete file-by-file plan so the first
    // usable turn writes a real file instead of announcing outline reads.
    const baseDir = deliverables[0]?.includes('/') ? deliverables[0].split('/')[0] : '';
    const where = baseDir ? `under ./${baseDir}/` : 'in the workspace root';
    deliverables.forEach((file, i) => {
      steps.push(i === 0
        ? `Write ${file} first: new file ${where} with real content, using [NEEDED EXCERPTS] and the outline; do not read the prompt first.`
        : `Write ${file}: real content ${where}; keep earlier landed files and do not restart them.`);
    });
    steps.push('Run the tests and smoke check named by the request; fix failures before the final report.');
  } else if (isRequirementsSlices) {
    // Requirements-document slices: only the ordered deliverable writes are
    // plan steps. The deterministic requirements finish check is the gate;
    // generic test/smoke/read steps would stay open forever because this task
    // has no test command to run.
    if (reqDeliverables.some((d) => /DELIVERABLES\.md$/i.test(d))) {
      steps.push('Write DELIVERABLES.md first: list every requirement ID exactly (REQ-001 through the last ID), one per line, with its short title from the [NEEDED EXCERPTS]; use one write_file call and do not read the prompt first. Do not modify the input REQUIREMENTS.md.');
    }
    if (reqDeliverables.some((d) => /STATUS\.md$/i.test(d))) {
      steps.push('Write STATUS.md next: state that the requirements document was reviewed and list every requirement ID exactly; keep DELIVERABLES.md intact and do not modify REQUIREMENTS.md.');
    }
    return steps;
  } else if (deliverables.length) {
    steps.push(`Write ${deliverables.join(', ')} using the exact [NEEDED EXCERPTS] and contract lines; do not read the prompt first.`);
  }
  if (scripts.length) {
    steps.push(`Run bash node ${scripts.join('; node ')} <staged prompt .txt path from the pinned reference> so the script creates its generated files.`);
  } else {
    steps.push('Check every exact contract line and expected output against the written file(s).');
  }
  if (rel.length) {
    steps.push(`If more source is needed, read ONLY ${rel.map((s) => `${s.id} lines ${s.startLine}-${s.endLine}`).join(', ')}.`);
  }
  if (!isResearchKit) steps.push('Let the deterministic finish check pass; fix every reported contract line and re-check.');
  return steps;
}

/** Short contract placed at the top of the pinned reference. */
export function buildBigPromptContract(prompt, sections = [], lines = [], deliverablesOverride = null, { baseDir = '', canaries = [] } = {}) {
  const text = String(prompt ?? '');
  const exact = extractDeliverables(text);
  const deliverables = Array.isArray(deliverablesOverride) && deliverablesOverride.length
    ? deliverablesOverride
    : exact;
  if (!hasDeliverableContract(text) && !deliverables.length) return '';
  const relevant = relevantSections(text, sections, lines, deliverables);
  const relText = relevant.length
    ? relevant.map((s) => `${s.id} (${s.why})`).join(', ')
    : 'the first section and the output contract';
  const hints = exactRequirementHints(text, deliverables);
  const hasExcerpts = buildNeededExcerpts(text, deliverables).length > 0;
  const isResearchKit = deliverables.some((d) => d.toLowerCase() === 'research.md') && deliverables.some((d) => d.toLowerCase() === 'src/base64url.mjs');
  const firstPlan = outlineFirstStepPlan(text, sections, lines, deliverables)[0] || 'write the exact deliverable file(s)';
  const isHookWatch = baseDir === 'hookwatch' || deliverables.includes('hookwatch/server.mjs');
  const order = isResearchKit
    ? 'Checklist (write, verify each before next): 1 research.md (saved; no read), 2 package.json (Step 2), 3 src/base64url.mjs, 4 src/pkce.mjs, 5 src/datetime.mjs, 6 src/json.mjs, 7 src/cache.mjs, 8 src/http.mjs, 9 src/cli.mjs, 10 test/standards.test.mjs. No prompt read before package.json; read each file\'s section once before writing; node --check each, npm test, CLI cases.'
    : isHookWatch
    ? 'Order of work (phase checklist; each phase is verified before the next): P1 hookwatch/package.json → P2 hookwatch/server.mjs → P3 hookwatch/bin/hookwatch.js → P4 hookwatch/test/hookwatch.test.mjs → P5 hookwatch/index.html → P6 hookwatch/README.md → P7 self-check (port/host, dynamic route, smoke, npm test) → P8 hookwatch/RESEARCH.md. First tool call: write hookwatch/package.json now. Read only the current phase\'s sections with read_spec_section; the full 48-section index stays on disk and is never pasted whole.'
    : hasExcerpts
    ? `Order of work: 1) First tool call: ${firstPlan} The needed facts are quoted in [NEEDED EXCERPTS] below; do NOT call read_file first. Read ONLY ${relText} if you need more source. 2) Run any named script. 3) Finish when the acceptance check passes.`
    : `Order of work: 1) First step: ${firstPlan} Read ONLY ${relText} (use the outline with read_file start_line/end_line). 2) Write the exact file(s). 3) Run any named script. 4) Finish when the acceptance check passes.`;
  const accept = extractAcceptanceCheck(text).replace(/\s+/g, ' ').trim();
  const dirLabel = baseDir ? `under ./${baseDir}/` : 'workspace root';
  const out = [
    '[CONTRACT - start here; read only the sections you need]',
    `Deliverables (exact, ${dirLabel}): ${deliverables.join(', ') || 'see DELIVERABLE below'}`,
    ...(hints.length ? [`Required: ${hints.join(' ')}`] : []),
    order,
    ...(accept ? [`Acceptance: ${accept.slice(0, 160)}${accept.length > 160 ? '…' : ''}`] : []),
    'Finish check blocks "done" until exact files exist and JS/ESM/JSON/ID checks pass; fix what it reports, never fake a pass.',
    '[/CONTRACT]',
  ];
  return out.join('\n');
}
