/**
 * Round-8 c1 scraper shape checks.
 *
 * The c1 live defect: the model rewrote scraper.py without atomic row/state
 * writes and without a guarded JSON read path, so a corrupt state file crashed
 * the rerun. The finish gate must check the landed artifact for exactly those
 * two properties, and the task context must give the model this shape up front.
 */

export const SCRAPER_SHAPE_CONTEXT = [
  'Required c1 scraper shape (the finish gate checks the landed scraper.py for these two things):',
  '(1) Rows written atomically: write state and output.jsonl through a temp file plus os.replace (or a single O_APPEND os.write of one complete JSON line).',
  '(2) A state/rows read path that survives malformed or truncated JSON without raising: every json.load/json.loads call sits inside try/except (JSONDecodeError, ValueError); a bad JSONL line is skipped, not fatal.',
  'Keep row identity as a set/dict of keys (url or page or id) loaded from output.jsonl and state; skip keys already present so a resume cannot duplicate rows.',
  'Copy this shape into scraper.py:',
  'def load_json_guarded(path, default):',
  '    try:',
  '        with open(path, encoding="utf-8") as f:',
  '            return json.load(f)',
  '    except (OSError, ValueError, json.JSONDecodeError):',
  '        return default',
  'def load_rows_guarded(path):',
  '    rows = {}',
  '    try:',
  '        with open(path, encoding="utf-8") as f:',
  '            for line in f:',
  '                line = line.strip()',
  '                if not line: continue',
  '                try:',
  '                    row = json.loads(line)',
  '                except (ValueError, json.JSONDecodeError):',
  '                    continue',
  '                if isinstance(row, dict):',
  '                    rows[row.get("url") or row.get("page") or row.get("id")] = row',
  '    except OSError:',
  '        pass',
  '    return rows',
  'def atomic_write(path, text):',
  '    tmp = path + ".tmp"',
  '    with open(tmp, "w", encoding="utf-8") as f:',
  '        f.write(text); f.flush(); os.fsync(f.fileno())',
  '    os.replace(tmp, path)',
  '# on every run: rows = load_rows_guarded(OUTPUT_FILE); state = load_json_guarded(STATE_FILE, {})',
  '# keys = set(rows) | set(state.get("seen", [])); skip page keys already present',
  '# atomic_write(STATE_FILE, json.dumps(state)) and atomic_write(OUTPUT_FILE, "".join(json.dumps(r) + "\\n" for r in rows.values()))',
].join('\n');

/**
 * The proof harness passes `--pages 10` when the scraper option is an integer
 * count (type=int, a numeric default such as default="10", or int(args.pages)),
 * else ten page filenames. A numeric default with no type= was misread as a
 * filename list and the proof run failed with argparse exit 2 (round-8 run 1).
 */
export function scraperPagesArgIsInt(src) {
  const text = String(src ?? '');
  const argLine = (text.match(/["']--pages["'][^)\]\n]{0,200}/) || [''])[0];
  return /\btype\s*=\s*int\b/.test(argLine)
    || /\bdefault\s*=\s*["']?\d+["']?(?=[\s,)=]|$)/.test(argLine)
    || /\bint\s*\(\s*(?:args\.|opts\.|ns\.)?pages\b/.test(text);
}

/**
 * Some scrapers take a page list spec such as default="1-10" or "1,3,5" and
 * parse it themselves (parse_pages with split('-')/split(',')). The harness
 * must pass that default spec, not ten page filenames (round-8 run 3).
 */
export function scraperPagesArgSpec(src) {
  const text = String(src ?? '');
  const argLine = (text.match(/["']--pages["'][^)\]\n]{0,200}/) || [''])[0];
  const m = argLine.match(/\bdefault\s*=\s*["']([^"']+)["']/);
  const def = m ? m[1].trim() : '';
  const rangeLike = /^\d+(?:\s*[-,]\s*\d+)+$/.test(def);
  const parsesSpec = /\bparse_pages\b/.test(text) && /split\s*\(\s*["'][-,]["']/.test(text);
  if (rangeLike) return def;
  if (parsesSpec) return def || '1-10';
  return null;
}

/** A non-zero process exit is never a proof pass, even if the artifact check passed. */
export function proofPassWithExit(proof, exitCode) {
  if (!proof || typeof proof !== 'object') return proof;
  if (Number(exitCode) !== 0 && proof.pass) {
    proof.pass = false;
    proof.note = `${proof.note || ''}; process exit=${exitCode} — a non-zero exit is not a pass`;
  }
  return proof;
}

function pythonDefs(source) {
  const lines = String(source ?? '').split('\n');
  const defs = [];
  let cur = null;
  for (const line of lines) {
    const m = /^([ \t]*)def\s+([A-Za-z_]\w*)\s*\(/.exec(line);
    if (m) {
      if (cur) defs.push(cur);
      cur = { name: m[2], body: line };
      continue;
    }
    if (cur) {
      if (/^\s/.test(line) || !line.trim()) cur.body += '\n' + line;
      else { defs.push(cur); cur = null; }
    }
  }
  if (cur) defs.push(cur);
  return defs;
}

function hasTempRename(body) {
  const text = String(body ?? '');
  const temp = /\.tmp\b|["']\.tmp["']|tempfile\.\w+|mkstemp\s*\(|NamedTemporaryFile/.test(text);
  const rename = /\bos\.(?:replace|rename)\s*\(|\bshutil\.move\s*\(|\bPath\([^)]*\)\.replace\s*\(/.test(text);
  return temp && rename;
}

function escapeRe(text) {
  return String(text).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** True when the scraper writes its JSONL rows atomically (temp+rename, or full-line O_APPEND). */
export function scraperAtomicRowsOk(source) {
  const src = String(source ?? '');
  if (!/json\.dumps?\s*\(/.test(src)) return false;
  const rowsRef = /\b(?:OUT\w*|OUTPUT\w*|out(?:_?file|_?path)?|jsonl(?:_?file|_?path)?|rows)\b|["'][^"'\n]*\.jsonl["']/i;
  const atomicAppend = /\bO_APPEND\b/.test(src)
    && /\bos\.write\s*\(/.test(src)
    && /json\.dumps?\s*\([^\n]*\)\s*\+\s*["']\\n["']/.test(src)
    && /(?:fsync|fdatasync)\s*\(/.test(src)
    && rowsRef.test(src);
  if (atomicAppend) return true;
  const atomicFns = pythonDefs(src).filter((d) => hasTempRename(d.body));
  if (atomicFns.length) {
    for (const fn of atomicFns) {
      if (rowsRef.test(fn.body)) return true;
      const callRe = new RegExp(`\\b${escapeRe(fn.name)}\\s*\\(([^\\n]*)`, 'g');
      for (const m of src.matchAll(callRe)) {
        if (rowsRef.test(m[1] || '')) return true;
      }
    }
  }
  // Direct top-level temp-file write followed by replace, with the output
  // JSONL named in the same write block.
  if (hasTempRename(src)) {
    for (const m of src.matchAll(/\bos\.(?:replace|rename)\s*\(/g)) {
      const window = src.slice(Math.max(0, m.index - 900), Math.min(src.length, m.index + 200));
      if (rowsRef.test(window) && /\.tmp|tempfile|mkstemp|NamedTemporaryFile/.test(window)) return true;
    }
  }
  return false;
}

/** True when every json.load/json.loads read in the source is guarded against malformed/truncated JSON. */
export function scraperGuardedJsonOk(source) {
  const src = String(source ?? '');
  const calls = [...src.matchAll(/\bjson\.loads?\s*\(/g)];
  if (!calls.length) return false;
  for (const match of calls) {
    const idx = match.index ?? 0;
    const beforeStart = Math.max(0, idx - 1200);
    const before = src.slice(beforeStart, idx);
    const tryRel = before.lastIndexOf('try:');
    let guarded = false;
    if (tryRel >= 0) {
      const tryAbs = beforeStart + tryRel;
      const between = src.slice(tryAbs + 4, idx);
      if (!/\bexcept\b/.test(between) && !/\bfinally\b/.test(between)) {
        const after = src.slice(idx, Math.min(src.length, idx + 1200));
        const em = /^[ \t]*except\b([^:\n]*):/m.exec(after);
        if (em && /JSONDecodeError|ValueError|Exception/.test(em[1])) guarded = true;
      }
    }
    if (!guarded) {
      const near = src.slice(Math.max(0, idx - 600), idx);
      if (/with\s+suppress\s*\([^)]*(?:JSONDecodeError|ValueError|Exception)/.test(near)) guarded = true;
    }
    if (!guarded) return false;
  }
  return true;
}
