import { createHash } from 'node:crypto';
import { closeSync, lstatSync, openSync, readSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { isSyntaxOnlyCommand, isTriviallyTrueCommand, deterministicLaneEvidenceId, isRecordedPassedCheck } from './verify.mjs';

/**
 * Autopilot: one durable objective, many turns, a wall-clock budget, and an
 * explicit way for the model to say it is done. Modelled on the long-task
 * loop OpenClaw uses (goal + automatic continuation + stop rules) but kept
 * as pure helpers: bin/termux-code.mjs owns the turn loop, the tools and the
 * git commit, so this module stays testable without a model or a network.
 */

/** Default cap for `--autopilot` without `--for`. Long enough for a real
 *  refactor, short enough that a runaway loop on a phone has a ceiling. */
export const AUTOPILOT_DEFAULT_MS = 2 * 60 * 60 * 1000;
/** Hard ceiling on outer cycles. Even with a huge --for, this stops a loop
 *  that keeps producing turns without ever finishing or blocking. */
export const AUTOPILOT_MAX_CYCLES = 40;
/** Absolute ceiling on progressed answer-only cycles (audit449): even
 *  answers that keep reading distinct (synonym rotation past the
 *  folding dictionary) stop partial here instead of burning all 40.
 *  Grounded distinct research gets the full 16 (audit454: legit
 *  12-cycle grounded research was stopped partial at the old 8);
 *  ungrounded/off progress gets the lower ceiling below. */
export const AUTOPILOT_ANSWER_PROGRESS_CEILING = 16;
/** Ungrounded / grounding-off distinct answer cycles (audit454):
 *  unverified progress is labelled and stops partial here, so coined
 *  anchor farming without a grounding pass stalls early instead of
 *  riding the grounded ceiling. */
export const AUTOPILOT_UNVERIFIED_PROGRESS_CEILING = 4;

const UNITS = Object.freeze({ ms: 1, s: 1000, m: 60_000, h: 3_600_000, d: 86_400_000 });
const DURATION_PART = /(\d+(?:\.\d+)?)(ms|s|m|h|d)/g;

/**
 * Parse a human duration: `90s`, `30m`, `2h`, `1h30m`, `1.5h`.
 * A bare number means minutes (`--for 45` === 45m), which is the unit people
 * actually reach for when they say "work for 45".
 * @returns {number|null} milliseconds, or null when the text is not a duration
 */
export function parseDuration(value) {
  const text = String(value ?? '').trim().toLowerCase();
  if (!text) return null;
  if (/^\d+(?:\.\d+)?$/.test(text)) {
    const minutes = Number(text);
    return minutes > 0 ? Math.round(minutes * UNITS.m) : null;
  }
  // Accept the word forms people type in /loop: `30 minutes`, `1 hour`,
  // `30min`, `90 secs`, while keeping compact clock forms (`1h30m`).
  const compact = text
    .replace(/(?:hours?|hrs?)\b/g, 'h')
    .replace(/(?:minutes?|mins?)\b/g, 'm')
    .replace(/(?:seconds?|secs?)\b/g, 's')
    .replace(/\s+/g, '');
  let total = 0;
  let at = 0;
  for (const part of compact.matchAll(DURATION_PART)) {
    // The whole string must be duration parts: `30minutes` or `1h then tea`
    // are rejected instead of silently becoming 30m / 1h.
    if (part.index !== at) return null;
    at += part[0].length;
    total += Number(part[1]) * UNITS[part[2]];
  }
  if (at !== compact.length || total <= 0) return null;
  return Math.round(total);
}

/** Milliseconds to `2h 5m` / `45m` / `90s`; used for logs, never for parsing. */
/** Parse `/loop <time> <goal>`: only the leading duration is parsed; the
 * rest of the line stays verbatim (newlines and quotes included). */
export function parseLoopCommand(input) {
  const text = String(input ?? '').replace(/^\s+/, '');
  if (!text) return null;
  const head = /^((?:\d+(?:\.\d+)?\s*(?:hours?|hrs?|h|minutes?|mins?|m|seconds?|secs?|s)(?:\s*\d+(?:\.\d+)?\s*(?:hours?|hrs?|h|minutes?|mins?|m|seconds?|secs?|s))?|\d+(?:\.\d+)?))(?=\s|$)/i.exec(text);
  if (!head) return null;
  const budgetMs = parseDuration(head[1]);
  if (!budgetMs) return null;
  const objective = text.slice(head[0].length).replace(/^\s+/, '').trimEnd();
  return { budgetMs, objective, durationText: head[1].trim() };
}

export function formatDuration(ms) {
  const total = Math.max(0, Math.round(Number(ms) / 1000));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;
  const parts = [];
  if (hours) parts.push(`${hours}h`);
  if (minutes) parts.push(`${minutes}m`);
  if (seconds && !hours) parts.push(`${seconds}s`);
  return parts.join(' ') || '0s';
}

/**
 * The persistent goal instruction. It rides on the system prompt for the
 * whole run so every tool result the model reads back still carries the
 * stop rules; a note put only in the first user message scrolls out of
 * relevance after the first few steps.
 */
export const AUTOPILOT_NOTE = `

## Autopilot
You are running one long task across several turns. The user's objective is
the request that started this run; keep it in view for the entire run.
- Work in small, verified steps and keep going until the objective is met.
  Do not stop after one edit, one file or one passing check.
- Keep multi-part work in the todo tool and mark steps done as they land.
- Run the project's own checks after changes and fix what fails.
- When the objective is fully achieved and verified, end your reply with a
  line that says exactly: TASK COMPLETE
- If only the user can unblock you (a missing credential, permission or
  device), end your reply with: BLOCKED: <one-line reason>
- Never claim work you did not do.`;

/**
 * Detect a conversational time-boxed request in the REPL, so the user can say
 * "work on the parser for 30 minutes" instead of learning a flag. Deliberately
 * narrow: it needs an imperative work verb and an explicit `for <duration>`
 * with a unit, so "I worked on this for 3 hours" and "fix the parser" do not
 * silently become autonomous runs.
 * @returns {{budgetMs:number, durationText:string}|null}
 */
export function detectAutopilotRequest(text) {
  const value = String(text ?? '');
  if (!/\b(?:work|keep\s+working|keep\s+going|continue\s+working)\b/i.test(value)) return null;
  const match = value.match(
    /\bfor\s+((?:the\s+next\s+|another\s+)?\d+(?:\.\d+)?\s*(?:hours?|hrs?|h|minutes?|mins?|m|seconds?|secs?|s)(?:\s+\d+(?:\.\d+)?\s*(?:hours?|hrs?|h|minutes?|mins?|m|seconds?|secs?|s))?)/i
  );
  if (!match) return null;
  const normalized = match[1]
    .replace(/the\s+next\s+|another\s+/gi, '')
    .replace(/hours?|hrs?/gi, 'h')
    .replace(/minutes?|mins?/gi, 'm')
    .replace(/seconds?|secs?/gi, 's')
    .replace(/\s+/g, '');
  const budgetMs = parseDuration(normalized);
  return budgetMs ? { budgetMs, durationText: match[1].trim() } : null;
}

/** Add or remove the autopilot note (idempotent both ways). */
export function withAutopilotNote(system, on) {
  const base = String(system ?? '').split(AUTOPILOT_NOTE).join('');
  return on ? base + AUTOPILOT_NOTE : base;
}

/** Last non-empty line, trimmed. Stop markers count only there: a marker
 * quoted or mentioned mid-reply ("I will say TASK COMPLETE when...") is
 * discussion, not the model ending the run. */
function finalLine(text) {
  const lines = String(text ?? '').split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  return lines.length ? lines[lines.length - 1] : '';
}

/** True when the reply ENDS with the completion marker as its final line. */
export function isTaskComplete(text) {
  const line = finalLine(text);
  return /^(?:\*\*|__)?\s*task[ _-]?complete\s*(?:\*\*|__)?\s*[.!]?$/i.test(line)
    || /^\[\[\s*task[ _-]?complete\s*\]\]\s*[.!]?$/i.test(line);
}

/** The one-line blocker reason when the reply ENDS with BLOCKED:, or null.
 * A blocker claiming write/command tools are unavailable is never accepted:
 * auto-approve is the only mode and the full tool set is callable, so
 * the loop continues instead of ending blocked on a false claim. */
export function taskBlockedReason(text) {
  const match = finalLine(text).match(
    /^(?:\*\*|__)?\s*blocked\s*(?:\*\*|__)?\s*[:—-]\s*(?:\*\*|__)?\s*(.+?)\s*(?:\*\*|__)?$/i
  );
  if (!match) return null;
  const reason = match[1].replace(/\s+/g, ' ').trim().slice(0, 300);
  if (/\b(?:tools?|write|edit|execute|commands?)\b[^.]{0,60}\b(?:unavailable|not available|read[- ]only|allowlist)\b/i.test(reason) ||
      /\bonly have\b[^.]{0,80}\bavailable\b/i.test(reason)) return null;
  return reason;
}

/**
 * The hidden nudge queued between cycles. It carries the remaining budget and
 * repeats the two stop markers, because the system note alone is easy for a
 * small model to skim past after a long tool result.
 */
export function autopilotContinuation({ cycle = 1, remainingMs = 0, objective = '' } = {}) {
  return (
    `[Autopilot cycle ${cycle} · ${formatDuration(remainingMs)} remaining] ` +
    `Continue implementing the user's objective in this workspace. Objective: ${objective} Do not repeat the plan or re-read files ` +
    'you already know; take the next concrete step, run the relevant check, and repair any failure. ' +
    'If the whole objective is now complete and verified, end this reply with a line exactly: TASK COMPLETE. ' +
    'If something only the user can fix blocks you, end with: BLOCKED: <one-line reason>.'
  );
}

/**
 * Objective-named files, as workspace-relative paths. Tokens are stripped
 * of surrounding punctuation/backticks/quotes (`fix \`src/a.mjs\`, please`
 * names src/a.mjs); `../` escapes and absolute paths outside the workspace
 * are rejected, never resolved against the filesystem as evidence.
 */
export function objectiveFileNames(objective, root = null) {
  const names = [];
  for (const raw of String(objective ?? '').split(/\s+/)) {
    const token = raw
      .replace(/^["'`([{<*_]+/, '')
      .replace(/["'`)\]}>.,;:!?*_]+$/, '');
    const rel = safeRelativePath(token, root);
    if (!rel) continue;
    // A deliverable name carries an extension with a letter in it; bare
    // version numbers (1.2) and plain words are not files.
    if (!/\.[A-Za-z0-9]*[A-Za-z][A-Za-z0-9]*$/.test(rel)) continue;
    if (!names.includes(rel)) names.push(rel);
  }
  return names;
}

/** Normalize a candidate path to workspace-relative, or null when it
 * escapes (`..` segment), is absolute outside root, or is not path-shaped. */
function safeRelativePath(candidate, root = null) {
  let value = String(candidate ?? '').trim().replace(/\\/g, '/');
  if (!value || value.includes('://') || value.startsWith('~')) return null;
  if (value.startsWith('/') || /^[A-Za-z]:\//.test(value)) {
    if (!root) return null;
    const rel = path.relative(path.resolve(root), path.resolve(value)).replace(/\\/g, '/');
    if (!rel || rel.startsWith('../') || rel === '..' || path.isAbsolute(rel)) return null;
    value = rel;
  }
  const segments = value.split('/').filter((segment) => segment !== '' && segment !== '.');
  if (!segments.length || segments.some((segment) => segment === '..')) return null;
  const rel = segments.join('/');
  if (!/^[\w@+.-]+(?:\/[\w@+.-]+)*$/.test(rel)) return null;
  return rel;
}

/** Per-file bound for hashing a claimed/objective file on demand. The
 * full-workspace scan keeps its own 4000-file / 64MB bounds; a single
 * claimed file past this size is compared by size/mtime instead of
 * being read whole on a phone. */
export const AUTOPILOT_HASH_MAX_BYTES = 64 * 1024 * 1024;

/** Evidence snapshot of one file: content hash + non-whitespace flag, or
 * null when missing / not a regular file (symlinks do not count). Hashing
 * is chunked and bounded per file; `hash:false` (over the workspace
 * budget) or an oversize file keeps size/mtime/ctime only. */
function snapshotOne(root, rel, { hash = true, maxHashBytes = AUTOPILOT_HASH_MAX_BYTES } = {}) {
  if (!root || !rel) return null;
  const full = path.join(root, rel);
  let stat;
  try {
    stat = lstatSync(full);
  } catch {
    return null;
  }
  if (!stat.isFile()) return null;
  const entry = {
    hash: null, size: stat.size, mtimeMs: stat.mtimeMs, ctimeMs: stat.ctimeMs,
    nonWhitespace: stat.size > 0,
  };
  if (!hash || stat.size > maxHashBytes) {
    // Oversize entry: sample the head so a whitespace-only oversize
    // file still cannot count as substantive on claim. (Budget-skipped
    // smaller files hash exactly on claim, no sample needed here.)
    if (stat.size > maxHashBytes) {
      try {
        const fd = openSync(full, 'r');
        try {
          const sample = Buffer.alloc(Math.min(64 * 1024, stat.size));
          const read = readSync(fd, sample, 0, sample.length, 0);
          entry.nonWhitespace = /[^ \t\n\r\f\v]/.test(sample.subarray(0, read).toString('latin1'));
        } finally { closeSync(fd); }
      } catch { /* keep size>0 flag */ }
    }
    return entry;
  }
  try {
    const digest = createHash('sha256');
    const fd = openSync(full, 'r');
    const buffer = Buffer.alloc(64 * 1024);
    let nonWhitespace = false;
    try {
      let read;
      while ((read = readSync(fd, buffer, 0, buffer.length, null)) > 0) {
        digest.update(buffer.subarray(0, read));
        if (!nonWhitespace) {
          for (let i = 0; i < read; i++) {
            const byte = buffer[i];
            if (byte !== 0x20 && byte !== 0x09 && byte !== 0x0a && byte !== 0x0d && byte !== 0x0c && byte !== 0x0b) {
              nonWhitespace = true;
              break;
            }
          }
        }
      }
    } finally {
      closeSync(fd);
    }
    entry.hash = digest.digest('hex');
    entry.nonWhitespace = nonWhitespace;
  } catch {
    return null;
  }
  return entry;
}

/** Baseline evidence for the objective-named files (null = absent then). */
export function snapshotObjectiveFiles(objective, root) {
  const baseline = new Map();
  for (const rel of objectiveFileNames(objective, root)) {
    baseline.set(rel, snapshotOne(root, rel));
  }
  return baseline;
}

const WORKSPACE_SKIP = new Set(['.git', 'node_modules', '.termux-code']);

/**
 * Baseline evidence for the whole workspace, bounded: at most maxFiles
 * entries and maxHashBytes hashed (past that, size-only entries). This is
 * what makes "summaryFiles changed" mean content changed, for any file a
 * cycle claims to have written, not just objective-named ones.
 */
export function snapshotWorkspaceEvidence(root, { maxFiles = 4000, maxHashBytes = 64 * 1024 * 1024 } = {}) {
  const baseline = new Map();
  // `complete` records whether absence from this baseline proves a file
  // did not exist at scan time. Past the file cap, under a symlinked
  // dir, or in an unreadable dir, absence proves nothing (audit #441):
  // an untouched pre-existing file past the cap must not count as
  // progress just because a cycle claimed it.
  baseline.complete = false;
  if (!root) return baseline;
  let hashedBytes = 0;
  let complete = true;
  const stack = [''];
  while (stack.length) {
    if (baseline.size >= maxFiles) { complete = false; break; }
    const dir = stack.pop();
    let entries;
    try {
      entries = readdirSync(path.join(root, dir), { withFileTypes: true });
    } catch {
      complete = false;
      continue;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      const rel = dir ? `${dir}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        if (!WORKSPACE_SKIP.has(entry.name)) stack.push(rel);
      } else if (entry.isFile()) {
        if (baseline.size >= maxFiles) { complete = false; break; }
        let size = 0;
        try { size = lstatSync(path.join(root, rel)).size; } catch { complete = false; continue; }
        const hash = hashedBytes + size <= maxHashBytes;
        if (hash) hashedBytes += size;
        baseline.set(rel, snapshotOne(root, rel, { hash }));
      } else if (entry.isSymbolicLink()) {
        complete = false; // files under a symlinked dir are not scanned
      }
    }
  }
  baseline.complete = complete;
  return baseline;
}

/** Content change between two snapshots. Touch-only (same hash, new
 * mtime) is not a change; whitespace-only creation is not substantive.
 * Callers gate the `!before` leg: absence only means "created" when the
 * baseline scan attempted that path (objective-named) or completed.
 * When either side is size-only (past the hash budget), size/mtime/ctime
 * is the only recorded evidence: a same-size edit moves mtime/ctime and
 * counts, at the price of a touch on a past-cap file also counting —
 * the alternative was a real same-size edit stalling forever (#441). */
function evidenceChanged(before, after) {
  if (!after) return Boolean(before); // deleted a file that existed
  if (!after.nonWhitespace) return false;
  if (!before) return true; // newly created substantive file
  if (before.hash && after.hash) return before.hash !== after.hash;
  return before.size !== after.size
    || before.mtimeMs !== after.mtimeMs
    || (before.ctimeMs != null && after.ctimeMs != null && before.ctimeMs !== after.ctimeMs);
}

/**
 * Classify an autopilot objective (audit448). Answer-only means the
 * deliverable is the answer itself: no objective-named file and no
 * artifact verb in charge (research / explain / compare / summarize /
 * plan asks, questions). A named file, or a fix/build/code/test/write
 * verb leading the ask, is a file/check objective and keeps the #436
 * evidence rules exactly: paraphrased answers never progress it.
 * "explain how to fix the parser" is answer-only (explain leads, fix
 * is the topic); "research X and implement it" is not.
 */
export function classifyAutopilotObjective(objective, root = null) {
  const files = objectiveFileNames(objective, root);
  if (files.length) return { kind: 'file', answerOnly: false, files, reason: 'objective names a file' };
  const text = String(objective ?? '').replace(/\s+/g, ' ').trim().toLowerCase();
  if (!text) return { kind: 'file', answerOnly: false, files, reason: 'empty objective' };
  const answerVerb = '(?:research|explain|compare|summarize|summarise|analyse|analyze|describe|discuss|evaluate|outline|plan|investigate|list|review)';
  const artifactVerb = '(?:fix|build|create|write|edit|implement|refactor|debug|patch|add|remove|delete|rename|migrate|deploy|install|generate|code|develop|update|change|modify|make|ship)';
  const answerLead = new RegExp(`^(?:please\\s+)?(?:${answerVerb}\\b|tell\\s+me\\b|what\\b|why\\b|how\\b|when\\b|where\\b|which\\b|who\\b)`).test(text)
    || new RegExp(`^(?:\\S+\\s+){0,2}${answerVerb}\\b`).test(text);
  const artifactLead = new RegExp(`^(?:please\\s+)?(?:${artifactVerb}|run|test)\\b`).test(text);
  const answerNoun = /\b(?:explanation|summary|plan|comparison|analysis|outline|overview)\b/.test(text);
  const deliverableNoun = /\b(?:file|app|application|website|script|program|code|tests?|report|document|page|api|cli|tool)\b/.test(text);
  if (artifactLead) {
    // "write a summary / make a plan" delivers an answer, not a file,
    // unless a deliverable noun says otherwise ("write a report").
    if (/^(?:please\s+)?(?:write|make|generate|draft)\b/.test(text) && answerNoun && !deliverableNoun) {
      return { kind: 'answer-only', answerOnly: true, files, reason: 'answer noun deliverable' };
    }
    return { kind: 'file', answerOnly: false, files, reason: 'artifact verb leads' };
  }
  if (answerLead) {
    if (new RegExp(`\\b(?:and|then)\\s+(?:fix|build|implement|create|edit|patch|refactor|deploy|code)\\b`).test(text)
      || (/\b(?:and|then)\s+write\b/.test(text) && deliverableNoun)) {
      return { kind: 'file', answerOnly: false, files, reason: 'answer ask plus artifact step' };
    }
    return { kind: 'answer-only', answerOnly: true, files, reason: 'research/explain-style ask, no file named' };
  }
  const hasAnswerVerb = new RegExp(`\\b${answerVerb}\\b`).test(text);
  const hasArtifactVerb = new RegExp(`\\b${artifactVerb}\\b`).test(text)
    || /\b(?:run|execute)\b[^.]{0,30}\b(?:tests?|checks?|build)\b/.test(text);
  if ((hasAnswerVerb || text.includes('?')) && !hasArtifactVerb) {
    return { kind: 'answer-only', answerOnly: true, files, reason: 'question/answer ask, no artifact verb' };
  }
  return { kind: 'file', answerOnly: false, files, reason: 'no answer-only signal; file/check rules apply' };
}

export function isAnswerOnlyObjective(objective, root = null) {
  return classifyAutopilotObjective(objective, root).answerOnly;
}

const ANSWER_STOPWORDS = new Set(('the a an and or of to in on for with is are was were be been being it its this that these those '
  + 'as at by from into than then so such not no yes do does did done will would can could should may might must '
  + 'i you he she we they me him her us them my your his our their what which who whom when where why how '
  + 'all any each other more most also just about over under between within without per via etc').split(' '));

function stemWord(word) {
  if (/^\d/.test(word) || word.length <= 4) return word;
  let stem = word;
  if (stem.endsWith('ies')) stem = `${stem.slice(0, -3)}y`;
  else if (stem.endsWith('ing')) stem = stem.slice(0, -3);
  else if (stem.endsWith('ed')) stem = stem.slice(0, -2);
  else if (stem.endsWith('es')) stem = stem.slice(0, -2);
  else if (stem.endsWith('s') && !stem.endsWith('ss')) stem = stem.slice(0, -1);
  // improving/improved -> improv, improve -> improve: fold trailing e
  // and doubled consonants so inflections of one verb share a stem.
  if (stem.length > 4 && stem.endsWith('e')) stem = stem.slice(0, -1);
  // Letters only (audit454): folding doubled digits turned
  // engine11 into engine1, so cycle 11 of grounded research read
  // as a repeat of cycle 1.
  if (/(.)\1$/.test(stem) && /[bcdfghjklmnpqrstvwxyz]/.test(stem.at(-1))) stem = stem.slice(0, -1);
  return stem;
}

/**
 * Bounded synonym folding (audit449): a paraphrase that swaps every
 * content word for a synonym read novelRatio 0.67 / similarity 0.20
 * and progressed forever. Common research verbs/nouns/adjectives fold
 * to one canonical stem before overlap is judged. Bounded on purpose:
 * this is a paraphrase net, not a thesaurus; the anchor requirement
 * and the progressed-cycle ceiling catch rotation past the dictionary.
 */
const SYNONYM_GROUPS = [
  ['improve', 'enhance', 'boost', 'increase', 'raise', 'elevate', 'strengthen', 'optimize', 'optimise', 'accelerate', 'hasten', 'amplify', 'maximize', 'maximise'],
  ['reduce', 'decrease', 'lower', 'shrink', 'minimize', 'minimise', 'lessen', 'diminish', 'curtail'],
  ['show', 'indicate', 'demonstrate', 'reveal', 'suggest', 'imply', 'prove', 'confirm', 'establish', 'illustrate', 'highlight'],
  ['use', 'utilize', 'utilise', 'employ', 'apply', 'leverage', 'adopt', 'deploy'],
  ['create', 'generate', 'produce', 'build', 'construct', 'develop', 'form', 'craft'],
  ['obtain', 'acquire', 'receive', 'gain', 'achieve', 'reach', 'attain', 'secure'],
  ['help', 'assist', 'support', 'aid', 'enable', 'allow', 'permit', 'facilitate'],
  ['require', 'need', 'demand', 'necessitate'],
  ['change', 'alter', 'modify', 'adjust', 'transform', 'shift', 'vary', 'revise'],
  ['affect', 'impact', 'influence'],
  ['include', 'contain', 'comprise', 'involve', 'feature', 'encompass', 'cover'],
  ['provide', 'offer', 'supply', 'deliver', 'present', 'give'],
  ['choose', 'select', 'pick', 'prefer', 'decide', 'opt'],
  ['prevent', 'avoid', 'block', 'hinder', 'impede', 'stop', 'eliminate', 'remove'],
  ['cause', 'trigger', 'drive', 'lead', 'result'],
  ['preserve', 'maintain', 'keep', 'retain', 'sustain', 'protect', 'ensure', 'guarantee'],
  ['handle', 'manage', 'process', 'treat', 'address', 'tackle'],
  ['store', 'save', 'record', 'archive'],
  ['send', 'transmit', 'ship', 'transfer', 'forward', 'dispatch', 'publish'],
  ['check', 'verify', 'validate', 'test', 'inspect', 'examine', 'audit'],
  ['important', 'significant', 'key', 'critical', 'crucial', 'major', 'essential', 'vital', 'central', 'primary', 'main', 'principal'],
  ['large', 'big', 'huge', 'massive', 'substantial', 'considerable', 'extensive', 'vast', 'enormous'],
  ['small', 'tiny', 'minor', 'minimal', 'modest', 'limited', 'slight'],
  ['fast', 'quick', 'rapid', 'swift', 'speedy', 'instant'],
  ['slow', 'sluggish', 'gradual', 'lengthy'],
  ['effective', 'efficient', 'robust', 'reliable', 'solid', 'strong', 'powerful'],
  ['poor', 'weak', 'flawed', 'problematic', 'bad'],
  ['new', 'novel', 'fresh', 'recent', 'modern', 'latest'],
  ['old', 'ancient', 'legacy', 'outdated', 'former', 'previous', 'prior', 'earlier'],
  ['many', 'numerous', 'multiple', 'various', 'several', 'diverse'],
  ['outcome', 'consequence', 'implication', 'finding'],
  ['method', 'approach', 'technique', 'strategy', 'procedure', 'mechanism', 'framework'],
  ['study', 'research', 'investigation', 'analysis', 'examination', 'review', 'survey', 'experiment', 'evaluation', 'assessment'],
  ['data', 'information', 'evidence', 'facts', 'figures', 'statistics', 'records', 'details'],
  ['problem', 'issue', 'challenge', 'difficulty', 'obstacle', 'barrier', 'concern'],
  ['solution', 'answer', 'fix', 'remedy', 'resolution', 'workaround'],
  ['cost', 'price', 'expense', 'fee', 'charge', 'spending'],
  ['performance', 'speed', 'throughput', 'efficiency'],
  ['availability', 'uptime', 'dependability'],
  ['failure', 'outage', 'breakdown', 'crash', 'fault', 'defect'],
  ['database', 'datastore'],
  ['query', 'search', 'lookup', 'retrieval'],
  ['index', 'indices', 'indexing'],
  ['replication', 'copying', 'mirroring', 'duplication', 'cloning'],
  ['user', 'customer', 'client', 'consumer', 'audience'],
  ['company', 'business', 'firm', 'organization', 'organisation', 'enterprise', 'corporation'],
  ['market', 'industry', 'sector', 'segment'],
  ['growth', 'expansion', 'rise', 'surge'],
  ['security', 'safety', 'protection'],
  ['risk', 'threat', 'danger', 'hazard', 'vulnerability', 'exposure'],
  ['benefit', 'advantage', 'upside', 'value'],
  ['drawback', 'disadvantage', 'downside', 'limitation', 'weakness', 'flaw', 'tradeoff'],
  ['capability', 'function', 'functionality', 'characteristic', 'property', 'attribute'],
  ['application', 'app', 'program', 'software', 'tool', 'utility'],
  ['device', 'machine', 'hardware', 'equipment'],
  ['network', 'internet', 'web', 'connectivity'],
  ['system', 'platform', 'service', 'infrastructure'],
  ['error', 'mistake', 'bug'],
  ['request', 'appeal'],
  ['response', 'reply', 'reaction', 'feedback'],
  ['task', 'job', 'work', 'assignment'],
  ['goal', 'objective', 'aim', 'target', 'purpose'],
  ['part', 'component', 'element', 'piece', 'section', 'portion'],
  ['type', 'kind', 'category', 'class', 'sort'],
  ['way', 'manner', 'mode', 'means'],
  ['reason', 'factor', 'basis'],
  ['difference', 'distinction', 'variation', 'gap'],
  ['similar', 'comparable', 'alike', 'equivalent', 'identical'],
  ['different', 'distinct', 'separate', 'unique', 'unlike'],
  ['common', 'typical', 'usual', 'standard', 'normal', 'ordinary', 'frequent'],
  ['rare', 'uncommon', 'unusual', 'infrequent'],
  ['possible', 'potential', 'feasible', 'viable'],
  ['certain', 'definite', 'sure', 'clear', 'obvious', 'evident'],
  ['likely', 'probable', 'expected', 'anticipated'],
  ['begin', 'start', 'initiate', 'launch', 'commence'],
  ['end', 'finish', 'complete', 'conclude', 'terminate'],
  ['continue', 'proceed', 'resume'],
  ['add', 'append', 'insert', 'attach'],
  ['combine', 'merge', 'join', 'unite', 'integrate', 'consolidate'],
  ['split', 'divide', 'partition'],
  ['connect', 'link', 'bind', 'associate'],
  ['control', 'govern', 'regulate', 'direct', 'command'],
  ['measure', 'quantify', 'gauge', 'estimate', 'calculate', 'compute'],
  ['describe', 'explain', 'outline', 'summarize', 'summarise', 'detail'],
  ['compare', 'contrast', 'differentiate', 'distinguish'],
  ['consider', 'evaluate', 'assess', 'weigh'],
  ['depend', 'rely', 'hinge'],
  ['exist', 'occur', 'happen', 'arise'],
  ['remain', 'stay'],
  ['become', 'turn', 'grow'],
  ['overall', 'generally', 'broadly', 'largely', 'mostly', 'primarily'],
  ['especially', 'particularly', 'specifically', 'notably'],
  ['therefore', 'thus', 'hence', 'consequently', 'accordingly'],
  ['however', 'nevertheless', 'nonetheless', 'yet', 'although', 'though'],
  ['additional', 'extra', 'further', 'added'],
  ['available', 'accessible', 'obtainable'],
  ['necessary', 'required', 'needed'],
  ['simple', 'easy', 'straightforward', 'basic'],
  ['complex', 'complicated', 'intricate', 'sophisticated'],
  ['difficult', 'hard', 'challenging', 'tough'],
];
const SYNONYM_CANONICAL = new Map();
for (const group of SYNONYM_GROUPS) {
  const canonical = stemWord(group[0]);
  for (const word of group) SYNONYM_CANONICAL.set(stemWord(word), canonical);
}
// Canonical forms that are generic research verbs/adjectives: novel
// words in these groups are not a novel content-noun cluster.
const GENERIC_CANONICAL = new Set(SYNONYM_GROUPS.slice(0, 21).map((group) => stemWord(group[0])));

function canonicalWord(token) {
  const stem = stemWord(token);
  return SYNONYM_CANONICAL.get(stem) || stem;
}

/** Content-word set of an answer, stop-marker line stripped. */
export function answerContentWords(text) {
  const body = String(text ?? '')
    .replace(/^\s*(?:\*\*|__)?\s*task[ _-]?complete\s*(?:\*\*|__)?\s*[.!]?\s*$/gim, ' ')
    .replace(/^\s*blocked\s*[:—-].*$/gim, ' ');
  const words = new Set();
  for (const token of body.toLowerCase().match(/[a-z0-9]+(?:\.[0-9]+)?/g) || []) {
    if (ANSWER_STOPWORDS.has(token)) continue;
    if (token.length < 3 && !/^\d+$/.test(token)) continue;
    words.add(canonicalWord(token));
  }
  return words;
}

/**
 * Claim anchors in an answer (audit449): capitalized entities and
 * acronyms (sentence-initial common words excluded), numbers, quoted
 * terms, and URLs/domains. A distinct answer must bring a new anchor
 * vs priors, or a cluster of novel content nouns; rewording alone,
 * however thorough the synonym swap, is not new material.
 */
export function answerAnchors(text) {
  const body = String(text ?? '')
    .replace(/^\s*(?:\*\*|__)?\s*task[ _-]?complete\s*(?:\*\*|__)?\s*[.!]?\s*$/gim, ' ')
    .replace(/^\s*blocked\s*[:—-].*$/gim, ' ');
  const anchors = new Set();
  for (const match of body.matchAll(/https?:\/\/[^\s)\]]+|\b[a-z0-9-]+\.(?:com|org|net|io|dev|ai|co|ca|gov|edu)\b/gi)) {
    anchors.add(`url:${match[0].toLowerCase().replace(/[.,;:]+$/, '')}`);
  }
  for (const match of body.matchAll(/\b\d[\d,]*(?:\.\d+)?%?\b/g)) {
    anchors.add(`num:${match[0].replace(/,/g, '')}`);
  }
  for (const match of body.matchAll(/["'`]([^"'`\n]{2,60})["'`]/g)) {
    const term = match[1].trim().toLowerCase();
    if (term) anchors.add(`quote:${term}`);
  }
  for (const sentence of body.split(/(?<=[.!?])\s+|\n+/)) {
    const tokens = sentence.match(/[A-Za-z][A-Za-z0-9]*(?:[-'][A-Za-z]+)?/g) || [];
    tokens.forEach((token, index) => {
      const acronym = /^[A-Z]{2,}[0-9]*$/.test(token);
      const camel = /[a-z][A-Z]/.test(token);
      const capitalized = /^[A-Z][a-z]+$/.test(token);
      if (acronym || camel || (capitalized && index > 0)) {
        anchors.add(`entity:${token.toLowerCase()}`);
      }
    });
  }
  return anchors;
}

/**
 * Is this answer substantive new material vs prior cycle answers?
 * Empty/short answers, exact repeats and paraphrases (high content-word
 * overlap, low novelty vs everything already said) are not progress.
 * Distinct research findings each bring mostly new content words.
 */
export function answerNovelty(answer, priorAnswers = []) {
  const text = String(answer ?? '').trim();
  const words = answerContentWords(text);
  const substantive = text.length >= 40 && words.size >= 8;
  const fingerprint = answerFingerprint(text);
  const priors = (Array.isArray(priorAnswers) ? priorAnswers : []).filter((a) => String(a ?? '').trim());
  if (!substantive) {
    return { substantive: false, distinct: false, novelRatio: 0, similarity: 0, contentWords: words.size, fingerprint, newAnchors: [], novelNouns: 0, anchorOnly: false };
  }
  if (!priors.length) {
    const novelNouns = [...words].filter((w) => w.length >= 4 && !GENERIC_CANONICAL.has(w) && !/^\d/.test(w)).length;
    return { substantive: true, distinct: true, novelRatio: 1, similarity: 0, contentWords: words.size, fingerprint, newAnchors: [...answerAnchors(text)], novelNouns, anchorOnly: false };
  }
  if (priors.some((prior) => answerFingerprint(prior) === fingerprint)) {
    return { substantive: true, distinct: false, novelRatio: 0, similarity: 1, contentWords: words.size, fingerprint, newAnchors: [], novelNouns: 0, anchorOnly: false };
  }
  const union = new Set();
  let similarity = 0;
  for (const prior of priors) {
    const priorWords = answerContentWords(prior);
    for (const word of priorWords) union.add(word);
    let shared = 0;
    for (const word of words) if (priorWords.has(word)) shared += 1;
    const jaccard = shared / Math.max(1, words.size + priorWords.size - shared);
    if (jaccard > similarity) similarity = jaccard;
  }
  let novel = 0;
  let novelNouns = 0;
  for (const word of words) {
    if (union.has(word)) continue;
    novel += 1;
    if (word.length >= 4 && !GENERIC_CANONICAL.has(word) && !/^\d/.test(word)) novelNouns += 1;
  }
  const novelRatio = novel / Math.max(1, words.size);
  const priorAnchors = new Set();
  for (const prior of priors) for (const anchor of answerAnchors(prior)) priorAnchors.add(anchor);
  const newAnchors = [...answerAnchors(text)].filter((anchor) => !priorAnchors.has(anchor));
  // Distinct requires new substance anchored to something checkable:
  // a new entity/number/quoted term/URL, or at least four novel
  // content nouns. Synonym paraphrase brings neither once folded.
  const anchored = newAnchors.length > 0 || novelNouns >= 4;
  const distinct = similarity <= 0.65 && anchored
    && (novelRatio >= 0.35 || (newAnchors.length > 0 && novelRatio >= 0.2));
  return {
    substantive: true,
    // A new checkable anchor (entity/number/quote/URL) is new claim
    // material even in a mostly-repeated frame; a noun cluster alone
    // needs the full novelty bar. The ceiling bounds anchor farming.
    distinct,
    novelRatio,
    similarity,
    contentWords: words.size,
    fingerprint,
    newAnchors,
    novelNouns,
    // Anchor-only novelty (audit454): distinct only because a new
    // anchor landed in a mostly-repeated frame, without a novel
    // noun cluster. This is the farming shape (coined entity + new
    // number every cycle) and needs a grounding pass to progress.
    anchorOnly: distinct && newAnchors.length > 0 && novelNouns < 4 && novelRatio < 0.35,
  };
}

/** Grounding verdict from the existing gates, as recorded by the turn:
 *  explicit grounding param, recorded grounding check, grounding
 *  issues, or a citation/grounding stop reason. null = not recorded. */
function groundingVerdict({ grounding = null, groundingIssues = null, summaryChecks = [], stopReason = null } = {}) {
  // A recorded clean pass supersedes leftover issues (audit449): the
  // repair round that fixed the claims records the pass, and stale
  // groundingIssues from the earlier round must not veto it. Bin also
  // deletes metrics.groundingIssues on a clean pass; this ordering is
  // the second line. An explicit failure still vetoes everything, and
  // issues with no pass (invented claims) still block.
  if (grounding === 'failed' || grounding === false || grounding?.ok === false || grounding?.passed === false) return false;
  const groundingChecks = (Array.isArray(summaryChecks) ? summaryChecks : [])
    .filter((check) => /^grounding check\b/i.test(String(check?.command || '')));
  if (groundingChecks.some((check) => check.status === 'failed')) return false;
  if (grounding === 'passed' || grounding === true || grounding?.ok === true || grounding?.passed === true) return true;
  if (groundingChecks.some((check) => check.status === 'passed')) return true;
  if (Array.isArray(groundingIssues) && groundingIssues.length) return false;
  if (['grounding_unverified', 'answer_uncited', 'answer_no_excerpt', 'output_file_uncited', 'research_unresolved']
    .includes(stopReason)) return false;
  // grounding:'off' (gate never ran) is null here, not a pass: the
  // caller labels completion grounding-unverified, never verified.
  return null;
}

/** Answer-progress verdict (audit454, strict): a distinct answer
 *  progresses on a grounding pass, or on deterministic evidence the
 *  caller records separately. Ungrounded (null/unrecorded) and
 *  grounding-off noun-cluster novelty still progresses, but labelled
 *  unverified under the lower ceiling; anchor-only novelty without
 *  a grounding pass does not progress at all. Grounding failure
 *  never progresses. `unverifiedDistinct` counts every distinct
 *  cycle with no grounding pass (progressed or anchor-held) toward
 *  that ceiling, so farming stalls within it either way. */
export function answerProgressVerdict(novelty, groundingOk) {
  const distinct = Boolean(novelty?.distinct);
  const anchorOnly = Boolean(novelty?.anchorOnly);
  if (!distinct || groundingOk === false) {
    return { progressed: false, unverified: false, unverifiedDistinct: false, anchorOnly };
  }
  if (groundingOk === true) {
    return { progressed: true, unverified: false, unverifiedDistinct: false, anchorOnly };
  }
  return {
    progressed: !anchorOnly,
    unverified: !anchorOnly,
    unverifiedDistinct: true,
    anchorOnly,
  };
}


/**
 * One cycle's evidence verdict.
 * - verified: an objective-named file whose content changed vs the
 *   run-start baseline; verification passed (runtime-recorded); a
 *   verified_answer ending PAIRED with a recorded passed check or a
 *   deterministic lane id/evidence (audit448: verified_answer alone,
 *   even with a verification string, is partial, never verified); or,
 *   for an answer-only objective, a substantive TASK COMPLETE final
 *   line with a grounding pass. Any failed check / failed
 *   verification / grounding failure vetoes completion.
 * - progressed: a passed check, a changed summary/objective file, or
 *   (answer-only only) a distinct substantive answer that is not a
 *   repeat/paraphrase and did not fail grounding. Touch-only writes
 *   and paraphrased answers do not count on file objectives; an
 *   empty answer never counts.
 * `current` carries fresh snapshots so the caller can advance the
 * progress baseline (the objective baseline stays at run start).
 */
export function autopilotEvidence({
  objective = '',
  root = null,
  objectiveBaseline = new Map(),
  progressBaseline = new Map(),
  summaryFiles = [],
  summaryChecks = [],
  verification = null,
  stopReason = null,
  answer = undefined,
  priorAnswers = [],
  grounding = null,
  groundingIssues = null,
  deterministicLane = null,
  laneEvidence = null,
  finishCheck = null,
  scriptRuns = null,
} = {}) {
  if (!finishCheck && scriptRuns) finishCheck = { ok: true, scriptRuns };
  const current = new Map();
  const snapshot = (rel) => {
    if (!current.has(rel)) current.set(rel, snapshotOne(root, rel));
    return current.get(rel);
  };

  const classification = classifyAutopilotObjective(objective, root);
  const objectiveNames = classification.files;
  const objectiveVerified = objectiveNames.some((rel) => {
    if (!objectiveBaseline.has(rel)) return false;
    return evidenceChanged(objectiveBaseline.get(rel), snapshot(rel));
  });

  const checks = Array.isArray(summaryChecks) ? summaryChecks : [];
  const failedCheck = checks.some((check) => check?.status === 'failed');
  // Audit 500: a trivially-true passed check (true / echo
  // PASS) is not progress and cannot pair with
  // verified_answer; verification:'passed' resting only on
  // trivial/syntax/grounding checks is likewise no evidence.
  // A grounding check alone is not an artifact check either.
  // Audit 501: recorded executed check only. Inline noops /
  // read-only probes (node exit0, python pass, ls, pwd,
  // test -f, [ -f ]) are trivial; verification:'passed',
  // laneEvidence ok and finishCheck ok with no recorded
  // check are self-attested — no verify, no progress.
  const recordedPassedCheck = checks.some((c) => isRecordedPassedCheck(c, { root })); // audit504 root-bound ls/grep
  const verificationPassed = verification === 'passed' && recordedPassedCheck;
  const passedCheck = recordedPassedCheck;
  const laneId = deterministicLaneEvidenceId({
    deterministicLane, laneEvidence, finishCheck,
    verification,
    summaryChecks: checks,
    root,
  });
  const groundingOk = groundingVerdict({ grounding, groundingIssues, summaryChecks: checks, stopReason });
  const novelty = answerNovelty(answer ?? '', priorAnswers);
  const completeMarker = answer !== undefined && isTaskComplete(answer);
  const vetoed = failedCheck || verification === 'failed' || groundingOk === false;

  let verifiedBy = null;
  if (!vetoed) {
    if (objectiveVerified) verifiedBy = 'objective file changed';
    else if (classification.answerOnly && completeMarker && groundingOk === true && novelty.substantive) {
      verifiedBy = 'answer-only TASK COMPLETE with grounding pass';
    } else if (stopReason === 'verified_answer') {
      if (recordedPassedCheck) verifiedBy = 'verified_answer with recorded passed check';
      else if (laneId) verifiedBy = `verified_answer with deterministic lane: ${laneId}`;
    } else if (verificationPassed) verifiedBy = 'verification passed';
  }
  const verified = Boolean(verifiedBy);
  // Grounding-off completion (audit449): the gate never ran (scripted
  // run), so a substantive answer-only TASK COMPLETE ends the run
  // labelled completed-grounding-unverified — partial, never verified,
  // and never looped to the no-progress cap waiting for a pass that
  // cannot come. When the cheap claim check does run (bin runs it for
  // autopilot cycles even with quality gates off), its pass/fail above
  // decides instead and invented claims still block.
  const groundingState = groundingOk === true ? 'passed'
    : groundingOk === false ? 'failed'
      : grounding === 'off' ? 'off' : 'unrecorded';
  const groundingUnverifiedComplete = !verified && classification.answerOnly && completeMarker
    && novelty.substantive && groundingState === 'off' && !failedCheck && verification !== 'failed';
  const partial = !verified && Boolean(
    stopReason === 'verified_answer' || stopReason === 'partial_answer'
    || (classification.answerOnly && completeMarker)
  );
  const verdict = verified ? 'verified'
    : groundingUnverifiedComplete ? 'completed-grounding-unverified'
      : partial ? 'partial' : 'incomplete';

  const claimed = new Set(objectiveNames);
  for (const file of Array.isArray(summaryFiles) ? summaryFiles : []) {
    const rel = safeRelativePath(typeof file === 'string' ? file : file?.path, root);
    if (rel) claimed.add(rel);
  }
  const changedFiles = [...claimed].filter((rel) => {
    // Baseline-absent is not changed by itself (audit #441). It counts
    // only with proof the file was not there at baseline: the objective
    // snapshot attempted that exact path, or the workspace scan
    // completed under its cap (and the path is not in a skipped dir).
    // Otherwise an untouched pre-existing file past the 4000 cap, or
    // under node_modules/.git, claimed by a cycle faked progress.
    if (progressBaseline.has(rel)) {
      return evidenceChanged(progressBaseline.get(rel), snapshot(rel));
    }
    if (objectiveBaseline.has(rel)) {
      return evidenceChanged(objectiveBaseline.get(rel), snapshot(rel));
    }
    const skipped = WORKSPACE_SKIP.has(rel.split('/')[0]);
    if (!skipped && progressBaseline.complete === true) {
      return evidenceChanged(null, snapshot(rel));
    }
    // No baseline proof either way: record the current snapshot so the
    // caller advancing the progress baseline can judge the NEXT cycle,
    // but this cycle gets no progress credit for the claim.
    snapshot(rel);
    return false;
  });

  const emptyAnswer = answer !== undefined && !String(answer ?? '').trim();
  const answerVerdict = answerProgressVerdict(novelty, groundingOk);
  const answerProgressed = classification.answerOnly && answerVerdict.progressed;
  const deterministicProgressed = Boolean(passedCheck || changedFiles.length);
  const progressed = !emptyAnswer && Boolean(deterministicProgressed || answerProgressed);
  return {
    verified,
    verifiedBy,
    partial,
    objectiveVerified,
    progressed,
    changedFiles,
    current,
    answerOnly: classification.answerOnly,
    objectiveKind: classification.kind,
    answerProgressed,
    answerProgressUnverified: Boolean(answerProgressed && answerVerdict.unverified),
    deterministicProgressed,
    groundingOk,
    groundingState,
    groundingUnverifiedComplete,
    verdict,
    novelty,
  };
}

/**
 * Answer fingerprint for the identical-answer streak. Digits are kept and
 * the full normalized text is hashed: "3 of 10 done" -> "7 of 10 done" is
 * real numeric progress, not the same answer (the old fingerprint folded
 * every number to # and truncated at 300 chars).
 */
export function answerFingerprint(text) {
  const normalized = String(text ?? '').replace(/\s+/g, ' ').trim().toLowerCase();
  if (!normalized) return null;
  return createHash('sha256').update(normalized).digest('hex');
}

/**
 * Run cycles until the goal is complete, a blocker is reported, the budget is
 * spent, the cycle ceiling is hit, or a cycle returns nothing and made no
 * progress. `runCycle` owns all model/tool work and reports `{answer,
 * progressed}`; keeping it injected means the stop rules are testable with a
 * fake clock and no network. A cycle that spent the budget mid-turn reports
 * `{ budgetSpent: true }` (the turn itself stopped on its deadline): the
 * loop ends at once with reason 'budget' instead of starting another cycle
 * it cannot finish — the old code only checked the clock between cycles,
 * so one turn could run 17+ minutes on a 90s budget (live 2026-12-02).
 */
export async function runAutopilotLoop({
  budgetMs,
  runCycle,
  now = () => Date.now(),
  maxCycles = AUTOPILOT_MAX_CYCLES,
  objective = '',
  answerOnly = null,
  noProgressCap = null,
  answerProgressCeiling = null,
  unverifiedProgressCeiling = AUTOPILOT_UNVERIFIED_PROGRESS_CEILING,
} = {}) {
  if (typeof runCycle !== 'function') throw new Error('runAutopilotLoop needs a runCycle function');
  const budget = Number(budgetMs);
  if (!Number.isFinite(budget) || budget <= 0) throw new Error('Autopilot budget must be positive');

  const startedAt = now();
  const deadline = startedAt + budget;
  const cycles = [];
  let lastAnswer = null;
  let complete = false;
  let blocked = null;
  let reason = null;
  let error = null;
  // Cross-cycle budget: per-turn budgets reset every cycle, so the
  // outer loop owns cumulative no-progress. Identical answers or
  // progressed:false cycles cannot burn all 40 cycles (snag pair
  // shape at autopilot scale).
  let noProgressStreak = 0;
  let lastFingerprint = null;
  let sameAnswerStreak = 0;
  // Answer-only objectives (audit448) progress on distinct substantive
  // answers and get a higher no-progress cap: research cycles that
  // each add real material are not a stall, and paraphrase/empty
  // cycles get more room before the run gives up. File objectives
  // keep the 3-cycle cap and the #436 evidence rules.
  let answerOnlyRun = answerOnly === true
    || (answerOnly !== false && objective ? isAnswerOnlyObjective(objective) : false);
  const capFor = () => (Number.isFinite(Number(noProgressCap)) && Number(noProgressCap) > 0
    ? Math.floor(Number(noProgressCap)) : (answerOnlyRun ? 6 : 3));
  // Grounded ceiling scales with budget (audit454): 16 base so long
  // grounded research (12 cycles) completes, more only on multi-hour
  // budgets; an explicit caller ceiling still wins. Ungrounded/off
  // distinct cycles get the flat lower ceiling whatever the budget.
  const ceiling = Number.isFinite(Number(answerProgressCeiling)) && Number(answerProgressCeiling) > 0
    ? Math.floor(Number(answerProgressCeiling))
    : budget >= 4 * 3600_000 ? 24 : budget >= 2 * 3600_000 ? 20 : AUTOPILOT_ANSWER_PROGRESS_CEILING;
  const unverifiedCeiling = Number.isFinite(Number(unverifiedProgressCeiling)) && Number(unverifiedProgressCeiling) > 0
    ? Math.floor(Number(unverifiedProgressCeiling)) : AUTOPILOT_UNVERIFIED_PROGRESS_CEILING;
  let progressedCycles = 0;
  let groundedProgressedCycles = 0;
  let unverifiedProgressedCycles = 0;
  let unverifiedDistinctCycles = 0;
  let groundingUnverified = false;
  let effectiveCeiling = ceiling;
  let partial = false;
  let verdict = null;
  const priorAnswers = [];

  for (let cycle = 1; cycle <= maxCycles; cycle++) {
    const remainingMs = deadline - now();
    if (remainingMs <= 0) {
      reason = 'budget';
      break;
    }
    let outcome;
    try {
      outcome = await runCycle({ cycle, remainingMs, startedAt, deadline });
    } catch (err) {
      error = err;
      reason = 'error';
      break;
    }
    const answer = typeof outcome?.answer === 'string' && outcome.answer.trim() ? outcome.answer : null;
    // An empty answer never counts as progress, whatever the cycle claims:
    // empty + progressed:true used to burn all 40 cycles. It still gets
    // the no-progress streak (not an instant stall) so real file work
    // behind a provider-empty reply can be picked up next cycle.
    if (outcome?.answerOnly === true && !objective) answerOnlyRun = true;
    const novelty = answer ? answerNovelty(answer, priorAnswers) : null;
    const answerVerdict = answerProgressVerdict(novelty, outcome?.groundingOk ?? null);
    const answerProgressed = Boolean(answerOnlyRun && answerVerdict.progressed);
    // Claimed progress on an answer-only run counts only as recorded
    // deterministic evidence (passed check / changed file, flagged by
    // the caller) or via the strict answer verdict above: a bare
    // progressed:true from anchor farming cannot resurrect itself.
    // Non-answer-only runs keep the claimed-progress contract.
    const deterministicProgressed = outcome?.deterministicProgressed === true
      || (Array.isArray(outcome?.changedFiles) && outcome.changedFiles.length > 0);
    const claimedProgressed = answerOnlyRun
      ? deterministicProgressed
      : Boolean(outcome?.progressed);
    const progressed = Boolean(answer) && (claimedProgressed || answerProgressed);
    const unverifiedDistinct = Boolean(answerOnlyRun && answerVerdict.unverifiedDistinct && !deterministicProgressed);
    cycles.push({ cycle, remainingMs, answerChars: answer ? answer.length : 0, progressed, answerOnly: answerOnlyRun, groundingOk: outcome?.groundingOk ?? null, unverified: Boolean(answerProgressed && answerVerdict.unverified), anchorOnly: Boolean(novelty?.anchorOnly) });

    // The turn hit its own deadline mid-cycle: stop now with reason
    // 'budget'. Without this the loop would start another cycle and only
    // notice the spent budget at the top of it.
    if (outcome?.interrupted === 'cancelled' || outcome?.interrupted === 'provider_wait_limit') {
      reason = outcome.interrupted;
      break;
    }
    if (outcome?.budgetSpent) {
      if (answer) lastAnswer = answer;
      reason = 'budget';
      break;
    }

    if (answer) {
      lastAnswer = answer;
      if (isTaskComplete(answer) && (outcome?.verified === true
        || (answerOnlyRun && outcome?.groundingOk === true && novelty?.substantive))) {
        complete = true;
        verdict = 'verified';
        reason = 'complete';
        break;
      }
      // Grounding-off (audit449): TASK COMPLETE with the gate never
      // run ends now, labelled, instead of looping to the cap.
      if (isTaskComplete(answer) && answerOnlyRun && novelty?.substantive
        && (outcome?.verdict === 'completed-grounding-unverified'
          || outcome?.groundingUnverifiedComplete === true
          || outcome?.grounding === 'off' || outcome?.groundingState === 'off')) {
        partial = true;
        verdict = 'completed-grounding-unverified';
        reason = 'completed-grounding-unverified';
        break;
      }
      // Marker alone with unverified/grounding-failed state is not
      // completion (and must not commit as complete): keep cycling
      // under the no-progress budget.
      const blocker = taskBlockedReason(answer);
      if (blocker) {
        blocked = blocker;
        reason = 'blocked';
        break;
      }
      // A normal reply is not proof of completion under autopilot: the loop
      // advances the same goal in the next cycle until the marker or the clock.
    } else if (!outcome?.progressed) {
      // No answer and no claimed evidence: dead cycle, stop now. An empty
      // answer WITH claimed evidence falls through to the streak below.
      reason = 'stalled';
      break;
    }
    if (answer) priorAnswers.push(answer);
    const fingerprint = answerFingerprint(answer);
    sameAnswerStreak = fingerprint && fingerprint === lastFingerprint ? sameAnswerStreak + 1 : (fingerprint ? 1 : 0);
    lastFingerprint = fingerprint;
    noProgressStreak = progressed ? 0 : noProgressStreak + 1;
    if (answerOnlyRun && progressed) progressedCycles += 1;
    if (answerOnlyRun && answerProgressed && outcome?.groundingOk === true) groundedProgressedCycles += 1;
    if (answerOnlyRun && answerProgressed && answerVerdict.unverified) unverifiedProgressedCycles += 1;
    if (unverifiedDistinct) unverifiedDistinctCycles += 1;
    // Ungrounded/off ceiling first (audit454): distinct cycles with
    // no grounding pass, progressed or anchor-held, stop partial
    // labelled unverified at the lower ceiling. Anchor farming
    // stalls here within 4 cycles; grounded research never hits it.
    if (unverifiedDistinct && unverifiedDistinctCycles >= unverifiedCeiling) {
      partial = true;
      groundingUnverified = true;
      effectiveCeiling = unverifiedCeiling;
      verdict = 'partial-grounding-unverified';
      reason = 'answer-progress-ceiling';
      break;
    }
    // Absolute grounded progressed-cycle ceiling (audit449/454):
    // synonym rotation past the folding dictionary can keep reading
    // distinct, but it cannot progress past the ceiling; stop
    // partial, naming it. Deterministic-evidence progress does not
    // consume the answer ceiling.
    if (answerOnlyRun && groundedProgressedCycles >= ceiling) {
      partial = true;
      effectiveCeiling = ceiling;
      verdict = 'partial';
      reason = 'answer-progress-ceiling';
      break;
    }
    if (noProgressStreak >= capFor() || sameAnswerStreak >= capFor()) {
      reason = 'stalled';
      break;
    }
  }

  if (!reason) reason = 'cycle-limit';
  return {
    startedAt, deadline, endedAt: now(), budgetMs: budget, cycles, lastAnswer,
    complete, blocked, reason, error, answerOnly: answerOnlyRun, noProgressCap: capFor(),
    partial, verdict, progressedCycles, groundedProgressedCycles,
    unverifiedProgressedCycles, unverifiedDistinctCycles,
    groundingUnverified,
    answerProgressCeiling: effectiveCeiling,
    groundedAnswerProgressCeiling: ceiling,
    unverifiedProgressCeiling: unverifiedCeiling,
  };
}

/**
 * Shared budget object across autopilot cycles. Per-turn counters
 * (drift, loop-breaker, exempt-step, snag dedupe) were recreated
 * every cycle because cycleAgent is fresh, so a loop could farm
 * just under every cap forever, cycle after cycle. One object is
 * created per autopilot run and passed into every cycle; turn()
 * reuses its instances instead of resetting them. Counters here
 * are the cross-cycle totals for reporting/escalation.
 */
export function createSharedAutopilotBudget() {
  return {
    driftBudget: null, // DriftBudget instance, set by turn()
    loopBreaker: null,
    exemptStepBudget: null,
    snagDeduper: null,
    cycles: 0,
    driftReanchors: 0,
    loopTrips: 0,
    verifyFailures: 0,
    noteCycle({ driftReanchors = 0, loopTrips = 0, verifyFailed = false } = {}) {
      this.cycles += 1;
      this.driftReanchors += Math.max(0, driftReanchors | 0);
      this.loopTrips += Math.max(0, loopTrips | 0);
      if (verifyFailed) this.verifyFailures += 1;
      return this;
    },
    /** Escalate when cross-cycle totals pass caps no single cycle hit. */
    get exhausted() {
      return this.driftReanchors >= 6 || this.loopTrips >= 6 || this.verifyFailures >= 6;
    },
  };
}

/**
 * Commit subject for the work. One line, capped so `git log --oneline` stays
 * readable on a phone; the full objective is still in the session transcript.
 */export function commitMessageFor(objective, { maxLength = 72 } = {}) {
  const first = String(objective ?? '').replace(/\s+/g, ' ').trim();
  const subject = first ? `termux-code: ${first}` : 'termux-code: autonomous run';
  if (subject.length <= maxLength) return subject;
  return subject.slice(0, maxLength - 1).trimEnd() + '…';
}

/**
 * Flow-scoped approval for a multi-stage run (see lib/stage-flow.mjs).
 * Inside the flow, running commands and research are always approved — but
 * only for the run: `persist: false` means nothing is saved to the session
 * or to per-tool rules, so the approval dies with the run. The parent (bin)
 * applies this in autopilot cycles; it never touches /approve or bypass.
 */
export function flowApproval() {
  return {
    // process start/stop is running a command (a dev server is the common
    // case); without it the flow approved bash but denied the very tool
    // the bash backgrounding refusal routes servers to (live 2026-12-12).
    allowTools: ['bash', 'run_tests', 'process'],
    destructive: 'allow',
    scope: 'flow',
    persist: false,
    note: 'Flow-scoped approval: bash, run_tests and process are approved for this multi-stage run only; nothing is saved.',
  };
}

/** Validator for flowApproval() results (and anything claiming to be one). */
export function isFlowApproval(x) {
  if (!x || typeof x !== 'object' || Array.isArray(x)) return false;
  if (!Array.isArray(x.allowTools)) return false;
  if (!x.allowTools.includes('bash') || !x.allowTools.includes('run_tests') || !x.allowTools.includes('process')) return false;
  return x.destructive === 'allow' && x.scope === 'flow' && x.persist === false;
}
