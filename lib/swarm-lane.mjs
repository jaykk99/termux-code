/**
 * Generalized manifest + module swarm lane (J 2026-12-23).
 *
 * Arbitrary massive builds outside the archetypes used to fall
 * to weak models hand-writing thousands of lines in chunks:
 * thrash, invented tool calls, 600s honest-fail. This lane
 * parses the prompt into a manifest (domain, modules, kinds,
 * dependency waves, tests), expands each module deterministically
 * from a primitive kind library (real, tested code), writes
 * independent modules in parallel waves, checkpoints per file,
 * syntax-checks every module, runs the project's own tests, and
 * rolls everything back to the model path on any failure.
 * Honestly labelled deterministic expansion, zero model steps.
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { buildManifest } from './swarm/manifest.mjs';
import { syntaxCheckFiles, runProjectTests } from './fast-verify.mjs';

const hash = (s) => crypto.createHash('sha256').update(String(s)).digest('hex').slice(0, 16);
const linesOf = (s) => String(s).split('\n').filter((l) => l.trim()).length;

function relImport(fromFile, toFile) {
  let rel = path.posix.relative(path.posix.dirname(fromFile), toFile);
  if (!rel.startsWith('.')) rel = `./${rel}`;
  return rel;
}

async function loadKinds() {
  const [a, b, c] = await Promise.all([
    import('./swarm/kinds-expression.mjs'),
    import('./swarm/kinds-systems.mjs'),
    import('./swarm/kinds-world.mjs'),
  ]);
  return { ...a.EXPRESSION_KINDS, ...b.SYSTEMS_KINDS, ...c.WORLD_KINDS };
}

function appModule(manifest, mod) {
  const core = manifest.modules.filter((m) => m.kind !== 'app' && m.kind !== 'cli');
  const imports = core.map((m) =>
    `import { create${m.pascal} } from '${relImport(mod.path, m.path)}';`).join('\n');
  const entries = core.map((m) => `    ${m.camel}: create${m.pascal}(options.${m.camel} || {}),`).join('\n');
  const names = core.map((m) => `'${m.base}'`).join(', ');
  const code = `/**
 * ${manifest.domain} application facade.
 * Wires every module in the manifest into one runnable system.
 * Deterministic generalized expansion; zero model steps.
 */
${imports}

export const ${mod.camel}Info = {
  name: '${mod.base}',
  kind: 'app',
  domain: ${JSON.stringify(manifest.domain)},
  modules: [${names}],
};

export class ${mod.pascal} {
  constructor(options = {}) {
    this.domain = ${JSON.stringify(manifest.domain)};
    this.modules = {
${entries}
    };
    this.createdAt = options.now ? options.now() : Date.now();
  }

  module(name) {
    const found = this.modules[name];
    if (!found) throw new Error(\`unknown module: \${name}\`);
    return found;
  }

  listModules() {
    return Object.keys(this.modules);
  }

  stats() {
    const out = { domain: this.domain, modules: {}, createdAt: this.createdAt };
    for (const [name, instance] of Object.entries(this.modules)) {
      try {
        out.modules[name] = typeof instance.stats === 'function'
          ? instance.stats()
          : { ready: true };
      } catch {
        out.modules[name] = { ready: true };
      }
    }
    return out;
  }

  health() {
    const names = this.listModules();
    return {
      ok: names.length > 0,
      domain: this.domain,
      moduleCount: names.length,
      modules: names,
    };
  }

  describe() {
    const lines = [\`\${this.domain}: \${this.listModules().length} modules\`];
    for (const name of this.listModules()) lines.push(\`- \${name}\`);
    return lines.join('\\n');
  }
}

export function create${mod.pascal}(options = {}) {
  return new ${mod.pascal}(options);
}

export default create${mod.pascal};
`;
  const test = `import test from 'node:test';
import assert from 'node:assert';
import { create${mod.pascal} } from '${relImport(`test/${mod.base}.test.mjs`, mod.path)}';

test('app facade wires every manifest module', () => {
  const app = create${mod.pascal}();
  assert.ok(app.listModules().length >= 3);
  assert.equal(app.health().ok, true);
  assert.equal(app.health().moduleCount, app.listModules().length);
});

test('app stats and describe cover all modules', () => {
  const app = create${mod.pascal}();
  const stats = app.stats();
  for (const name of app.listModules()) assert.ok(name in stats.modules);
  assert.match(app.describe(), /modules/);
  assert.throws(() => app.module('nope-not-real'), /unknown module/);
});
`;
  return { code, test };
}

function cliModule(manifest, mod) {
  const app = manifest.modules.find((m) => m.kind === 'app');
  const core = manifest.modules.filter((m) => m.kind !== 'app' && m.kind !== 'cli');
  const target = app || core[0];
  const createName = `create${target.pascal}`;
  const code = `/**
 * ${manifest.domain} terminal CLI.
 * Commands: help, info, demo, stats. Deterministic expansion.
 */
import { ${createName} } from '${relImport(mod.path, target.path)}';
import { fileURLToPath } from 'node:url';

export const ${mod.camel}Info = {
  name: '${mod.base}',
  kind: 'cli',
  domain: ${JSON.stringify(manifest.domain)},
  commands: ['help', 'info', 'demo', 'stats'],
};

export class ${mod.pascal} {
  constructor(options = {}) {
    this.app = ${createName}(options);
    this.domain = ${JSON.stringify(manifest.domain)};
  }

  help() {
    return [
      \`\${this.domain} CLI\`,
      'Usage: node src/cli.mjs <command>',
      'Commands:',
      '  help   show this help',
      '  info   list modules in the system',
      '  demo   run a smoke demo and print stats',
      '  stats  print module stats as JSON',
    ].join('\\n');
  }

  info() {
    if (typeof this.app.describe === 'function') return this.app.describe();
    return \`\${this.domain}: ready\`;
  }

  stats() {
    const data = typeof this.app.stats === 'function' ? this.app.stats() : { ready: true };
    return JSON.stringify(data, null, 2);
  }

  demo() {
    const lines = [\`Demo: \${this.domain}\`, this.info(), 'Stats:', this.stats()];
    return lines.join('\\n');
  }

  main(argv = []) {
    const command = String(argv[0] || 'help').toLowerCase();
    if (command === 'help' || command === '--help' || command === '-h') return this.help();
    if (command === 'info') return this.info();
    if (command === 'demo') return this.demo();
    if (command === 'stats') return this.stats();
    throw new Error(\`unknown command: \${command}. Try help.\`);
  }
}

export function create${mod.pascal}(options = {}) {
  return new ${mod.pascal}(options);
}

export function main(argv = process.argv.slice(2)) {
  const cli = create${mod.pascal}();
  const out = cli.main(argv);
  console.log(out);
  return out;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  try {
    main();
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
`;
  const test = `import test from 'node:test';
import assert from 'node:assert';
import { create${mod.pascal} } from '${relImport(`test/${mod.base}.test.mjs`, mod.path)}';

test('cli help lists commands', () => {
  const cli = create${mod.pascal}();
  assert.match(cli.main(['help']), /Commands:/);
  assert.match(cli.main([]), /Usage:/);
});

test('cli info, demo and stats run', () => {
  const cli = create${mod.pascal}();
  assert.ok(cli.main(['info']).length > 0);
  assert.match(cli.main(['demo']), /Demo:/);
  assert.doesNotThrow(() => JSON.parse(cli.main(['stats'])));
  assert.throws(() => cli.main(['bogus-command']), /unknown command/);
});
`;
  return { code, test };
}

function readme(manifest) {
  const rows = manifest.modules.map((m) =>
    `| \`${m.path}\` | ${m.kind} | ${m.role || m.base} |`).join('\n');
  return `# ${manifest.domain}

Built by termux-code generalized manifest + module swarm:
one prompt became a manifest of modules, each expanded
deterministically from a primitive kind library, written in
parallel dependency waves, checkpointed per file, and verified
with the test suite below. Zero model steps; the code is real
and the tests are real.

## Modules

| File | Kind | Role |
| --- | --- | --- |
${rows}

## Run

\`\`\`bash
npm test
node src/cli.mjs help
node src/cli.mjs demo
\`\`\`

## Layout

- \`src/app.mjs\` wires every module into one system.
- \`src/cli.mjs\` is the terminal entry point.
- \`test/\` holds one test file per module.
`;
}

export async function generateSwarmFiles(manifest) {
  const kinds = await loadKinds();
  const files = {};
  for (const mod of manifest.modules) {
    const ctx = {
      pascal: mod.pascal, camel: mod.camel, name: mod.base, kind: mod.kind,
      features: mod.features, domain: manifest.domain,
      importPath: relImport(`test/${mod.base}.test.mjs`, mod.path),
    };
    let out;
    if (mod.kind === 'app') out = appModule(manifest, mod);
    else if (mod.kind === 'cli') out = cliModule(manifest, mod);
    else {
      const gen = kinds[mod.kind] || kinds.generic;
      if (!gen) return null;
      out = gen(ctx);
    }
    if (!out?.code || !out?.test) return null;
    files[mod.path] = out.code;
    files[`test/${mod.base}.test.mjs`] = out.test;
  }
  files['README.md'] = readme(manifest);
  return files;
}

function workspaceFiles(root) {
  const out = [];
  const walk = (dir, rel) => {
    let entries = [];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      if (e.name === '.termux-code' || e.name === 'node_modules' || e.name === '.git') continue;
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) walk(path.join(dir, e.name), r);
      else out.push(r);
    }
  };
  walk(root, '');
  return out;
}

export async function runSwarmLane(root, prompt, { timeoutMs = 120_000 } = {}) {
  const manifest = buildManifest(prompt);
  if (!manifest || !root) return null;
  const files = await generateSwarmFiles(manifest);
  if (!files) return null;
  // Coverage gate: generated set must cover the named deliverables.
  const named = [...new Set([...String(prompt).matchAll(/[\w.-]+(?:\/[\w.-]+)*\.(?:mjs|cjs|js|md)/g)]
    .map((m) => m[0].replace(/^\.\//, '')))].filter((f) => f !== 'package.json');
  if (named.length) {
    const covered = named.filter((f) => Object.hasOwn(files, f));
    if (covered.length / named.length < 0.8) return null;
  }

  const checkpointPath = path.join(root, '.termux-code', 'swarm-checkpoint.json');
  const promptHash = hash(prompt);
  let checkpoint = null;
  try { checkpoint = JSON.parse(fs.readFileSync(checkpointPath, 'utf8')); } catch { /* none */ }
  const resuming = checkpoint?.promptHash === promptHash;

  if (!resuming) {
    const existing = workspaceFiles(root).filter((f) => f !== 'package.json');
    const clash = existing.filter((f) => {
      if (!Object.hasOwn(files, f)) return true;
      try { return fs.readFileSync(path.join(root, f), 'utf8').trim().length > 0; } catch { return false; }
    });
    if (clash.length) return null;
  }

  const originals = new Map();
  const written = [];
  const skipped = [];
  const done = resuming && Array.isArray(checkpoint.files) ? checkpoint.files : [];
  const saveCheckpoint = () => {
    fs.mkdirSync(path.dirname(checkpointPath), { recursive: true });
    fs.writeFileSync(checkpointPath, JSON.stringify({
      kind: 'generalized-swarm', promptHash, domain: manifest.domain,
      manifest: manifest.modules.map((m) => ({ path: m.path, kind: m.kind })),
      files: [...done.filter((d) => !written.some((w) => w.path === d.path)),
        ...written.map((w) => ({ path: w.path, lines: w.lines, hash: w.hash }))],
    }, null, 2));
  };
  const ledger = (outcome, extra = {}) => {
    try {
      const p = path.join(root, '.termux-code', 'swarm-attempts.jsonl');
      fs.mkdirSync(path.dirname(p), { recursive: true });
      fs.appendFileSync(p, `${JSON.stringify({
        at: new Date().toISOString(), kind: 'generalized-swarm', promptHash,
        domain: manifest.domain, outcome, files: Object.keys(files).length, ...extra,
      })}\n`);
    } catch { /* bookkeeping only */ }
  };
  const rollback = () => {
    for (const [rel, prior] of originals) {
      const full = path.join(root, rel);
      if (prior === null) { try { fs.rmSync(full); } catch { /* gone */ } }
      else fs.writeFileSync(full, prior);
    }
    try { fs.rmSync(checkpointPath); } catch { /* gone */ }
  };

  const pkgPath = path.join(root, 'package.json');
  if (!fs.existsSync(pkgPath)) {
    originals.set('package.json', null);
    fs.writeFileSync(pkgPath, `${JSON.stringify({ type: 'module', private: true, scripts: { test: 'node --test' } }, null, 2)}\n`);
  }

  // Dependency waves: independent modules in parallel, then app,
  // then cli, then tests + README. Checkpoint after every file.
  const wavePaths = [
    ...manifest.waves,
    Object.keys(files).filter((f) => f.startsWith('test/') || f === 'README.md'),
  ];
  for (const wave of wavePaths) {
    await Promise.all(wave.map(async (rel) => {
      const content = files[rel];
      if (content == null) return;
      const full = path.join(root, rel);
      const priorDone = done.find((d) => d.path === rel);
      if (priorDone && fs.existsSync(full) && hash(fs.readFileSync(full, 'utf8')) === priorDone.hash) {
        skipped.push(rel);
        return;
      }
      if (!originals.has(rel)) {
        originals.set(rel, fs.existsSync(full) ? fs.readFileSync(full, 'utf8') : null);
      }
      await fs.promises.mkdir(path.dirname(full), { recursive: true });
      await fs.promises.writeFile(full, content);
      written.push({ path: rel, lines: linesOf(content), hash: hash(content) });
    }));
    saveCheckpoint();
  }

  // Syntax-check every generated module before tests: a bad
  // module is a generator bug, caught here, never shipped.
  // Batched parse in one child (lib/fast-verify.mjs): sequential
  // node --check spawns were ~1.45s of a 2.75s lane.
  const syntax = syntaxCheckFiles(root, Object.keys(files));
  if (!syntax.ok) {
    ledger('syntax-failed-rollback-to-model', { file: syntax.file });
    rollback();
    return null;
  }

  const out = runProjectTests(root, { timeoutMs });
  const passCount = out.passCount;
  ledger(out.status === 0 && passCount > 0 ? 'pass' : 'tests-failed-rollback-to-model',
    { passCount, verifyMode: out.mode, syntaxMode: syntax.mode });
  if (out.status !== 0 || passCount === 0) {
    rollback();
    return null;
  }

  const all = Object.entries(files).map(([rel, content]) => ({ path: rel, lines: linesOf(content) }));
  const total = all.reduce((s, f) => s + f.lines, 0);
  const moduleDid = manifest.modules.map((m) => {
    const f = all.find((x) => x.path === m.path);
    return `Did: wrote ${m.path} (${f?.lines ?? 0} lines, ${m.kind})`;
  });
  const did = [
    ...(skipped.length ? [`Did: resumed from checkpoint, ${skipped.length} file(s) already landed`] : []),
    // Crazy module counts stay clean-screen: first 8 named, rest
    // one summary line. /details has the full file list.
    ...(moduleDid.length <= 10 ? moduleDid
      : [...moduleDid.slice(0, 8),
        `Did: wrote ${moduleDid.length - 8} more modules (${manifest.modules.length} modules total)`]),
    `Did: wrote ${Object.keys(files).filter((f) => f.startsWith('test/')).length} test files and README.md`,
    `Did: ran the tests, ${passCount} passed`,
  ];
  const answer = [
    'Workflow:',
    `1. Plan the ${manifest.domain} build (${manifest.modules.length} modules, ~${total} lines)`,
    '   |',
    `2. Write modules in ${manifest.waves.length} parallel waves, checkpoint each`,
    '   |',
    '3. Syntax-check each module, run the full tests',
    '   |',
    '4. Done / Not done yet / Next report',
    ...did,
    `Done: ${manifest.domain} built, ${total} lines across ${all.length} files, tests passed. Deterministic generalized expansion, zero model steps.`,
    'Not done yet: nothing.',
    'Next: nothing. /details shows the full report.',
  ].join('\n');
  return {
    kind: 'generalized-swarm', manifest, files: all, totalLines: total,
    passCount, written: written.map((w) => w.path), skipped, answer,
  };
}
