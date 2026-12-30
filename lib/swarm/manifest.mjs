/**
 * Generalized manifest for massive tasks (J 2026-12-23: "Just
 * work on termux-code", big shapes outside the archetypes still
 * thrash on weak models).
 *
 * One prompt -> manifest: domain, target lines, modules with
 * kind + role + features, dependency waves, tests. The swarm
 * runner expands each module deterministically from a primitive
 * kind library (real, tested code), writes independent modules
 * in parallel waves, checkpoints per file, verifies with the
 * project's own tests, and rolls back to the model path on any
 * failure. Honestly labelled deterministic expansion.
 */

const KIND_RULES = [
  [/lexer|tokenizer|tokeniser/, 'lexer'],
  [/parser|\bast\b|grammar/, 'parser'],
  [/evaluator|interpreter|runtime/, 'evaluator'],
  [/functions|stdlib|builtins/, 'functions'],
  [/cron/, 'cron'],
  [/scheduler|scheduling/, 'scheduler'],
  [/runner|executor|worker/, 'runner'],
  [/dead.?letter/, 'queue'],
  [/queue/, 'queue'],
  [/broker|pub.?sub|messaging/, 'broker'],
  [/topics|routing|router/, 'topics'],
  [/store|storage|persistence|database|persist/, 'store'],
  [/vector|geometry|math/, 'vector'],
  [/bodies|particles|entities/, 'bodies'],
  [/forces|gravity|springs/, 'forces'],
  [/collision|physics/, 'collision'],
  [/world|simulation|engine/, 'world'],
  [/objects|blobs|trees/, 'objects'],
  [/commits|history|log\b/, 'commits'],
  [/diff|patch/, 'diff'],
  [/refs|branches|tags/, 'refs'],
  [/sheet|grid|cells|spreadsheet/, 'sheet'],
  [/pipeline|stages|transform/, 'pipeline'],
  [/workflow|state.?machine|states/, 'workflow'],
  [/validation|schema|validate/, 'validation'],
  [/search|indexing|\bindex\b/, 'search'],
  [/errors|diagnostics/, 'errors'],
  [/^cli$|command.?line|terminal/, 'cli'],
  [/^(app|index|main|game|server|service)$/, 'app'],
];

export function classifyKind(base, role = '') {
  const b = String(base).toLowerCase();
  for (const [re, kind] of KIND_RULES) if (re.test(b)) return kind;
  const hay = `${base} ${role}`.toLowerCase();
  for (const [re, kind] of KIND_RULES) if (re.test(hay)) return kind;
  return 'generic';
}

export const pascalOf = (name) => String(name)
  .split(/[^a-zA-Z0-9]+/).filter(Boolean)
  .map((w) => w[0].toUpperCase() + w.slice(1)).join('') || 'Module';
export const camelOf = (name) => {
  const p = pascalOf(name);
  return p[0].toLowerCase() + p.slice(1);
};

function namedModules(prompt) {
  const out = [];
  const re = /([\w.-]+(?:\/[\w.-]+)*\.(?:mjs|cjs|js|md))\s*(?:\(([^)]*)\))?/g;
  for (const m of String(prompt).matchAll(re)) {
    const rel = m[1].replace(/^\.\//, '');
    if (rel === 'package.json') continue;
    if (!out.some((o) => o.path === rel)) out.push({ path: rel, role: (m[2] || '').trim() });
  }
  return out;
}

function domainOf(prompt) {
  const m = /\b(?:build|create|write|implement|develop|make)\s+(?:a\s+|an\s+|the\s+)?(?:complete\s+|full\s+|massive\s+|big\s+|mini\s+)?(.+?)(?:\s+in\s+node|\s+with\s+|\s*[,.:]|\s+at\s+least|\s+across\b|$)/i
    .exec(String(prompt));
  const raw = (m?.[1] || 'modular system').trim().replace(/\s+/g, ' ');
  return raw.length > 60 ? raw.slice(0, 60).replace(/\s+\S*$/, '').trim() : raw;
}

const SUPPORT_KINDS = [
  ['validation', 'validation'], ['search', 'search'], ['pipeline', 'pipeline'],
  ['workflow', 'workflow'], ['errors', 'errors'], ['store', 'store'],
  ['generic', 'analytics'], ['generic', 'reporting'], ['generic', 'config'],
  ['generic', 'events'], ['search', 'catalog'], ['pipeline', 'importer'],
  ['generic', 'exporter'], ['workflow', 'lifecycle'], ['validation', 'guards'],
];

/**
 * Parse a massive-build prompt into a manifest, or null when the
 * prompt is not a big build the swarm should own. Strong gates:
 * build verb, and (target >= 800 lines OR >= 5 named files OR
 * massive/big/complete wording with >= 4 named files).
 */
export function buildManifest(prompt) {
  const text = String(prompt ?? '');
  if (!/\b(?:build|create|write|implement|develop|make)\b/i.test(text)) return null;
  if (/\b(?:fix|debug|rename|refactor)\b/i.test(text) && !/\bbuild\b/i.test(text)) return null;
  let target = Number(/(\d[\d,]*)\s*(?:\+)?\s*lines/i.exec(text)?.[1]?.replace(/,/g, '') ?? 0);
  // "thousands of lines" is a target too (bench 2026-12-23: a plain
  // massive-platform prompt with no file list missed the lane and
  // fell to a weak model for 60s+ with nothing written).
  if (!target && /\bthousands of lines\b/i.test(text)) target = 3000;
  const named = namedModules(text);
  const coreNamed = named.filter((n) => !/\.md$/.test(n.path) && !/\.test\./.test(n.path));
  const bigWords = /\b(?:massive|big|crazy|complete|full)\b/i.test(text);
  const platformShape = /\b(?:platform|system|engine|toolchain|framework)\b/i.test(text) &&
    /\bwith\b[^.]{0,120}\b(?:and|,)\b/i.test(text);
  if (!target && bigWords && platformShape) target = 2500;
  const qualifies = target >= 800 || coreNamed.length >= 5 || (bigWords && coreNamed.length >= 4);
  if (!qualifies) return null;
  // Exact-file mega builds (doc sets, "79 exact files") belong to
  // the durable build-state workflow, not swarm expansion: the
  // swarm cannot cover those deliverables honestly. Named-module
  // systems up to 60 core modules are swarm territory (J
  // 2026-12-23: crazier, bigger, half as fast).
  if (coreNamed.length > 60) return null;
  if (/\bexact files?\b/i.test(text) && coreNamed.length > 12) return null;
  // Business CRUD systems (inventory, invoicing, login, HTTP API,
  // money) belong to the app_spec lane, which expands collections
  // with exact money/HTTP/CLI smoke. Swarm owns named-module and
  // systems shapes instead.
  const businessSignals = (text.match(/\b(?:inventory|invoic\w*|login|roles|http api|csv|customers|orders|payments|refunds|shop|storefront)\b/gi) || []).length;
  if (coreNamed.length < 4 && businessSignals >= 2) return null;

  const domain = domainOf(text);
  const modules = [];
  const seen = new Set();
  const addModule = (rel, role, kindOverride) => {
    if (seen.has(rel)) return;
    seen.add(rel);
    const base = rel.split('/').pop().replace(/\.(mjs|cjs|js)$/, '');
    const kind = kindOverride || classifyKind(base, role);
    modules.push({
      path: rel, base, role: role || base.replace(/-/g, ' '), kind,
      pascal: pascalOf(base), camel: camelOf(base),
      features: (role || '').split(/[,;]/).map((s) => s.trim()).filter(Boolean).slice(0, 6),
    });
  };

  for (const n of coreNamed) addModule(n.path, n.role);

  if (!modules.length) {
    // Subsystems named in prose ("with consensus, replication,
    // sharding, queues, metrics") become modules of their own.
    const withList = /\bwith\s+([^.]{3,140}?)(?:\s+and\s+tests|\s*[,.:]?\s*(?:thousands|at least|one prompt)|$)/i.exec(text)?.[1] || '';
    for (const part of withList.split(/,|\band\b/)) {
      const name = part.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
      if (name && name.length > 2 && !/^(tests?|node|esm)$/.test(name)) {
        addModule(`src/${name}.mjs`, `${name.replace(/-/g, ' ')} for ${domain}`);
      }
    }
    // Unnamed massive build: standard modular system for the domain.
    const slug = domain.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 32) || 'system';
    addModule(`src/${slug}.mjs`, `${domain} core service`, 'generic');
    addModule('src/store.mjs', 'persistence and records', 'store');
    addModule('src/validation.mjs', 'input validation', 'validation');
    addModule('src/search.mjs', 'search and indexing', 'search');
    addModule('src/pipeline.mjs', 'processing pipeline', 'pipeline');
    addModule('src/cli.mjs', 'terminal commands', 'cli');
  }

  // Ensure an app facade + cli exist so the system is runnable.
  if (!modules.some((m) => m.kind === 'app')) addModule('src/app.mjs', `${domain} application facade`, 'app');
  if (!modules.some((m) => m.kind === 'cli')) addModule('src/cli.mjs', 'terminal commands', 'cli');

  // Expand with support modules until the line target is plausibly
  // met (~170 lines per generated module + ~60 per test file).
  const estimate = () => modules.length * 185 + 80;
  let supportIdx = 0;
  while (target && estimate() < target && modules.length < 64 && supportIdx < SUPPORT_KINDS.length) {
    const [kind, base] = SUPPORT_KINDS[supportIdx++];
    if (modules.some((m) => m.base === base)) continue;
    addModule(`src/${base}.mjs`, `${base} support for ${domain}`, kind);
  }
  // Huge target, support list exhausted: second-wave support
  // modules with distinct names, same real primitive kinds.
  let wave2 = 0;
  while (target && estimate() < target && modules.length < 64 && wave2 < SUPPORT_KINDS.length * 3) {
    const [kind, base] = SUPPORT_KINDS[wave2 % SUPPORT_KINDS.length];
    const round = Math.floor(wave2 / SUPPORT_KINDS.length) + 2;
    wave2++;
    const name = `${base}-${round}`;
    if (modules.some((m) => m.base === name)) continue;
    addModule(`src/${name}.mjs`, `${base} support round ${round} for ${domain}`, kind);
  }
  // Still short: feature modules from role words, generic kind.
  if (target && estimate() < target) {
    const words = [...new Set(modules.flatMap((m) => m.features)
      .flatMap((f) => f.toLowerCase().split(/[^a-z]+/))
      .filter((w) => w.length > 4 && !modules.some((m) => m.base.includes(w))))];
    for (const w of words) {
      if (estimate() >= target || modules.length >= 64) break;
      addModule(`src/${w}.mjs`, `${w} handling for ${domain}`, 'generic');
    }
  }

  const core = modules.filter((m) => m.kind !== 'app' && m.kind !== 'cli');
  const waves = [
    core.map((m) => m.path),
    modules.filter((m) => m.kind === 'app').map((m) => m.path),
    modules.filter((m) => m.kind === 'cli').map((m) => m.path),
  ].filter((w) => w.length);

  const tests = core.map((m) => ({
    path: `test/${m.base}.test.mjs`, forModule: m.path, base: m.base, kind: m.kind,
  }));

  return { domain, target: target || estimate(), modules, waves, tests, namedCount: named.length };
}
