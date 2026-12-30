/**
 * Portable home/temp/shell-path lookup for Termux and Android.
 *
 * No Android path is guessed: HOME is read first, then os.homedir(), then
 * PREFIX (Termux sets /data/data/com.termux/files/usr) and finally the
 * caller's fallback. Temp uses TMPDIR when configured, then a writable
 * fallback under the home directory or app folder.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

function nonEmpty(value) {
  return typeof value === 'string' && value.trim() ? value.trim() : '';
}

/** Resolve the user's home directory with real lookups and a fallback. */
export function resolveHomeDir({
  env = process.env,
  homedir = () => os.homedir(),
  fallback = process.cwd(),
} = {}) {
  const fromEnv = nonEmpty(env?.HOME);
  if (fromEnv) return path.resolve(fromEnv);
  try {
    const fromOs = nonEmpty(homedir());
    if (fromOs) return path.resolve(fromOs);
  } catch { /* fall through to PREFIX / fallback */ }
  const prefix = nonEmpty(env?.PREFIX);
  if (prefix) {
    const normalized = prefix.replace(/[\\/]+$/, '');
    // Termux PREFIX is <files>/usr; its home is the sibling <files>/home.
    if (/(?:^|[\\/])files[\\/]usr$/.test(normalized)) {
      return path.resolve(normalized, '..', 'home');
    }
    return path.resolve(normalized, '..', 'home');
  }
  return path.resolve(nonEmpty(fallback) || '.');
}

/** Resolve a writable temp directory, creating it if needed. */
export function resolveTempDir({
  env = process.env,
  homeDir = resolveHomeDir({ env }),
  tmpdir = () => os.tmpdir(),
  fallback = path.join(homeDir, '.termux-code', 'tmp'),
  ensure = true,
  exists = fs.existsSync,
  mkdir = fs.mkdirSync,
  access = fs.accessSync,
} = {}) {
  const candidates = [];
  const add = (value) => {
    const text = nonEmpty(value);
    if (!text) return;
    const resolved = path.resolve(text);
    if (!candidates.includes(resolved)) candidates.push(resolved);
  };
  add(env?.TMPDIR);
  try { add(tmpdir()); } catch { /* use home fallback */ }
  add(fallback);
  add(path.join(process.cwd(), '.termux-code', 'tmp'));
  for (const candidate of candidates) {
    try {
      if (ensure) mkdir(candidate, { recursive: true, mode: 0o700 });
      if (!ensure && !exists(candidate)) continue;
      access(candidate, fs.constants.W_OK);
      return candidate;
    } catch { /* try the next writable candidate */ }
  }
  return candidates[0] || path.resolve('.termux-code', 'tmp');
}

/** PATH for helper subprocesses (python3): real PATH plus Termux PREFIX/bin. */
export function pythonSearchPath({ env = process.env, delimiter = path.delimiter } = {}) {
  const parts = [];
  const prefix = nonEmpty(env?.PREFIX);
  if (prefix) parts.push(path.join(prefix, 'bin'));
  for (const entry of String(env?.PATH || '').split(delimiter)) {
    const text = nonEmpty(entry);
    if (text) parts.push(text);
  }
  parts.push('/usr/local/bin', '/usr/bin', '/bin');
  return [...new Set(parts)].join(delimiter);
}

export function pythonChildEnv({ env = process.env, delimiter = path.delimiter } = {}) {
  return { ...env, PATH: pythonSearchPath({ env, delimiter }) };
}
