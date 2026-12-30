/**
 * Round 25 loop guards:
 * - RepeatedActionGuard holds the same tool call with the same input when it
 *   repeats and no file has changed since it last ran.
 * - NoProgressGuard ends a step loop after K steps with no file change and no
 *   new command.
 * - buildTestFailureFeedback gives the next step the failing test name, the
 *   assertion diff, the current file content, and a fix-the-code instruction.
 */
import { promises as fs } from 'node:fs';
import path from 'node:path';

export const NO_PROGRESS_STEPS_DEFAULT = 6;

function stableValue(value) {
  if (Array.isArray(value)) return value.map(stableValue);
  if (value && typeof value === 'object') {
    const out = {};
    for (const key of Object.keys(value).sort()) out[key] = stableValue(value[key]);
    return out;
  }
  return value;
}

export function callFingerprint(call) {
  const name = String(call?.name ?? '');
  let args = call?.args ?? {};
  try { args = stableValue(args); } catch { /* keep raw */ }
  return `${name}|${JSON.stringify(args)}`;
}

export class RepeatedActionGuard {
  constructor({ maxRepeats = 4, maxTracked = 240 } = {}) {
    this.maxRepeats = Math.max(1, Number(maxRepeats) || 4);
    this.maxTracked = Math.max(10, Number(maxTracked) || 240);
    this.seen = new Map();
    this.held = 0;
  }

  noteProgress() {
    this.seen.clear();
  }

  check(call) {
    const fp = callFingerprint(call);
    const count = this.seen.get(fp) || 0;
    if (count >= this.maxRepeats) {
      this.held += 1;
      const name = String(call?.name ?? 'tool');
      const target = call?.args?.path ?? call?.args?.command ?? call?.args?.query ?? call?.args?.url ?? '';
      return {
        blocked: true,
        fingerprint: fp,
        note: `[Repeated action] ${name}${target ? ` (${String(target).slice(0, 120)})` : ''} with the same input already ran and no file changed since. It was not run again. Use a different action: edit a file, run a new command, read something else, or finish.`,
      };
    }
    return { blocked: false, fingerprint: fp, note: '' };
  }

  record(call) {
    const fp = callFingerprint(call);
    this.seen.set(fp, (this.seen.get(fp) || 0) + 1);
    if (this.seen.size > this.maxTracked) {
      const first = this.seen.keys().next().value;
      this.seen.delete(first);
    }
  }
}

export class NoProgressGuard {
  constructor({ limit = NO_PROGRESS_STEPS_DEFAULT } = {}) {
    this.limit = Math.max(2, Number(limit) || NO_PROGRESS_STEPS_DEFAULT);
    this.streak = 0;
    this.fired = false;
  }

  note({ fileChanged = false, newCommand = false, checkProgress = false } = {}) {
    if (fileChanged || newCommand || checkProgress) {
      this.streak = 0;
      return { stop: false, count: 0 };
    }
    this.streak += 1;
    if (this.streak >= this.limit) {
      this.fired = true;
      return { stop: true, count: this.streak };
    }
    return { stop: false, count: this.streak };
  }
}

export function parseTestFailure(output) {
  const text = String(output ?? '').replace(/\r/g, '');
  const lines = text.split('\n');
  const names = [];
  for (const line of lines) {
    const spec = /^\s*✖\s+(.+?)(?:\s+\([\d.]+m?s\))?\s*$/.exec(line);
    if (spec && !/^failing tests:?$/i.test(spec[1])) names.push(spec[1].trim());
    const tap = /^\s*not ok\s+\d+\s*-\s*(.+?)\s*$/.exec(line);
    if (tap) names.push(tap[1].trim());
  }
  const uniqueNames = [...new Set(names)].filter(Boolean);
  // Assertion detail block: keep from the first AssertionError through the
  // next few lines that carry actual/expected/operator (bounded).
  let diff = '';
  const idx = lines.findIndex((l) => /AssertionError|ERR_ASSERTION/.test(l));
  if (idx >= 0) {
    const block = [];
    for (let i = idx; i < lines.length && block.length < 24; i += 1) {
      block.push(lines[i]);
      if (block.length > 3 && /^\s*at\s+/.test(lines[i]) && !/actual|expected|operator|!=|===/.test(lines[i])) {
        if (block.length > 8) break;
      }
      if (/^\s*(?:code:|generatedMessage:|diff:)/.test(lines[i]) && block.length > 3) break;
    }
    diff = block.join('\n').trim();
  }
  if (!diff) {
    const picked = lines.filter((l) => /\b(?:actual|expected|operator|AssertionError|ERR_ASSERTION|!==|===|expected:|actual:)\b/.test(l)).slice(-12);
    if (picked.length) diff = picked.join('\n').trim();
  }
  if (!diff) diff = lines.filter(Boolean).slice(-10).join('\n').trim();
  return {
    failingTests: uniqueNames.slice(0, 4),
    assertionDiff: diff.slice(0, 1400),
    tail: lines.filter(Boolean).slice(-12).join('\n').slice(-900),
  };
}

export async function buildTestFailureFeedback({ root, output, command = '', focusFile = '' } = {}) {
  const parsed = parseTestFailure(output);
  let file = String(focusFile || '').replace(/^\.\//, '');
  let content = '';
  if (root && file) {
    try {
      const abs = path.resolve(root, file);
      const rel = path.relative(path.resolve(root), abs);
      if (rel && !rel.startsWith('..') && !path.isAbsolute(rel)) {
        content = await fs.readFile(abs, 'utf8');
      }
    } catch { /* missing or unreadable file */ }
  }
  const nameLine = parsed.failingTests.length
    ? parsed.failingTests.map((n) => `- ${n}`).join('\n')
    : '(test runner did not print a test name)';
  return [
    '',
    `[Test failure feedback${command ? `: ${command}` : ''}]`,
    `Exact failing test${parsed.failingTests.length > 1 ? 's' : ''}:`,
    nameLine,
    'Assertion diff:',
    parsed.assertionDiff || '(no assertion output captured)',
    `Current file content${file ? ` (${file})` : ''}:`,
    content ? content.slice(0, 6000) : '(no current source file captured)',
    'Fix the code that causes this failure. Do NOT replace the module, do NOT delete or weaken the test, and do NOT drop an export other files import. Make a targeted edit and rerun the same test.',
  ].join('\n');
}
