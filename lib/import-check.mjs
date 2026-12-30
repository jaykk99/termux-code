/**
 * Real-export check for named imports from Node builtins.
 *
 * A named import such as `import { crypto } from 'node:crypto'` passes
 * `node --check` but throws at runtime (node:crypto has a default export and
 * named exports like createHash, not `crypto`). For every named specifier we
 * read the actual export names of the module with dynamic import() instead of
 * guessing from a fixed list, then reject the write before it lands.
 */
const exportCache = new Map();

/** Actual export names of one module, cached by specifier. */
export async function moduleExportNames(spec) {
  const key = String(spec || '');
  if (exportCache.has(key)) return exportCache.get(key);
  let result;
  try {
    const mod = await import(key);
    result = { ok: true, names: Object.keys(mod), error: '' };
  } catch (err) {
    result = { ok: false, names: [], error: String(err?.code || err?.message || err) };
  }
  exportCache.set(key, result);
  return result;
}

/** Named specifiers from static `import { ... } from 'node:...'` declarations. */
export function namedBuiltinImports(text) {
  const src = String(text ?? '');
  const found = [];
  const re = /\bimport\s+([^;'"`]*?)\s+from\s*['"](node:[A-Za-z0-9_./-]+)['"]/g;
  for (const m of src.matchAll(re)) {
    const clause = m[1] || '';
    const braces = /\{([\s\S]*?)\}/.exec(clause);
    if (!braces) continue;
    const inner = braces[1];
    for (const raw of inner.split(',')) {
      const part = raw.trim();
      if (!part) continue;
      const imported = part.split(/\s+as\s+/)[0].trim();
      if (!imported) continue;
      found.push({ spec: m[2], imported, raw: part });
    }
  }
  return found;
}

/**
 * Return one exact failure message per bad named builtin import, or [].
 * The export names come from the real module namespace (await import()).
 */
export async function checkNamedBuiltinImports(text, rel = '') {
  const imports = namedBuiltinImports(text);
  if (!imports.length) return [];
  const bySpec = new Map();
  for (const item of imports) {
    if (!bySpec.has(item.spec)) bySpec.set(item.spec, []);
    bySpec.get(item.spec).push(item);
  }
  const reasons = [];
  for (const [spec, items] of bySpec) {
    const actual = await moduleExportNames(spec);
    if (!actual.ok) {
      reasons.push(`${rel || 'the file'} imports from ${spec}, which cannot be loaded as a Node builtin (${actual.error}); use a real node: module`);
      continue;
    }
    const names = new Set(actual.names);
    const missing = [...new Set(items.map((i) => i.imported).filter((name) => !names.has(name)))];
    if (!missing.length) continue;
    for (const name of missing) {
      if (spec === 'node:crypto' && name === 'crypto') {
        reasons.push(`${rel || 'the file'} imports { crypto } from node:crypto, which has no named crypto export; use default import crypto from 'node:crypto'`);
        continue;
      }
      const sample = actual.names.filter((n) => n !== 'default').slice(0, 8).join(', ');
      const useDefault = names.has('default') ? `, or import ${name} from '${spec}' as a default import` : '';
      reasons.push(`${rel || 'the file'} imports { ${name} } from ${spec}, which has no named export '${name}'; real exports include ${sample}; use a real exported name${useDefault}`);
    }
  }
  return reasons;
}
