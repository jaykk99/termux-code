// Built-in local Git helpers for Termux-code (no external API key required).

import { execFileSync } from 'node:child_process';

function runGit(rootDir, args, maxChars = 10_000) {
  try {
    const out = execFileSync('git', args, {
      cwd: rootDir,
      encoding: 'utf8',
      timeout: 8000,
      stdio: ['ignore', 'pipe', 'pipe'],
      maxBuffer: 1024 * 1024,
    });
    const trimmed = out.trim();
    if (!trimmed) return '(empty output)';
    return trimmed.length > maxChars
      ? `${trimmed.slice(0, maxChars)}\n\n... [truncated ${trimmed.length - maxChars} chars]`
      : trimmed;
  } catch (err) {
    const stderr = (err.stderr || '').toString().trim();
    if (stderr.includes('not a git repository')) {
      return 'Not a git repository (run "git init" or open a cloned repo).';
    }
    return `git ${args.join(' ')} failed: ${stderr || err.message}`;
  }
}

export function gitStatus(rootDir) {
  return runGit(rootDir, ['status', '--short', '--branch']);
}

export function gitDiff(rootDir, { staged = false, file = '' } = {}) {
  const args = ['diff', '--no-color'];
  if (staged) args.push('--staged');
  if (file) args.push('--', file);
  return runGit(rootDir, args);
}

export function gitLog(rootDir, { limit = 10 } = {}) {
  const n = Math.min(50, Math.max(1, Number(limit) || 10));
  return runGit(rootDir, ['log', `-n`, String(n), '--oneline', '--decorate']);
}

export function gitBranches(rootDir) {
  return runGit(rootDir, ['branch', '-a']);
}
