/**
 * Identical failing tool-call guard.
 *
 * Live 2026-12-17 (J): "tool calls kept repeating error and read and
 * write errors as well", then Stopped. Reproduced: a model repeating
 * read_file on a missing file, read_file on a directory, or write_file
 * on a directory burned the whole 12-step budget every time. The loop
 * detector only counted no-work batches, and failing read/write
 * results counted as work, so neither it nor the error streak fired.
 *
 * This guard is the missing layer, independent of result wording:
 * the same call (or the same tool on the same target with varied
 * args) failing twice with nothing written in between means a third
 * identical attempt will fail identically. It is held before it runs,
 * the route escalates, and the model is told to change approach or
 * name the blocker. A successful write clears only failures on the
 * paths it touched (scoped noteWrite): an unrelated write does not
 * resurrect a held missing-file read into another loop.
 * A success of the same call clears just that call.
 *
 * Bash/run_tests are exempt: a rerun check is debugging, and the
 * repeated-failing-check guard owns that shape. Recon polling is
 * exempt for the same reason it is in the loop detector.
 */

const EXEMPT = new Set(['bash', 'run_tests', 'recon_anything', 'process']);

/** Stable stringify: sorted keys, long strings hashed so a 50k write
 *  does not become a 50k map key. */
function stable(value) {
  if (typeof value === 'string') {
    if (value.length <= 200) return JSON.stringify(value);
    let h = 0x811c9dc5;
    for (let i = 0; i < value.length; i++) { h ^= value.charCodeAt(i); h = Math.imul(h, 0x01000193); }
    return `"#${value.length}:${(h >>> 0).toString(16)}"`;
  }
  if (Array.isArray(value)) return `[${value.map(stable).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value).sort().map((k) => `${JSON.stringify(k)}:${stable(value[k])}`).join(',')}}`;
  }
  return JSON.stringify(value ?? null);
}

export function callSignature(call) {
  return `${call?.name}:${stable(call?.args ?? {})}`;
}

/** Same tool, same target, args may vary (read_file start_line games,
 *  edit_file re-guessing old_string on one file). */
/** Lexical path normalize: src/../app.mjs == app.mjs, ./x == x.
 *  No case folding: Foo.txt and foo.txt are different files. */
export function normalizeTargetPath(v) {
  const raw = String(v ?? '').trim();
  if (/^https?:\/\//i.test(raw)) {
    try { const u = new URL(raw); return `${u.protocol}//${u.host}${u.pathname}${u.search}`; } catch { return raw; }
  }
  const abs = raw.startsWith('/');
  const parts = [];
  for (const seg of raw.split('/')) {
    if (!seg || seg === '.') continue;
    if (seg === '..') { if (parts.length && parts[parts.length - 1] !== '..') parts.pop(); else if (!abs) parts.push('..'); }
    else parts.push(seg);
  }
  return `${abs ? '/' : ''}${parts.join('/')}`;
}
export function targetSignature(call) {
  const a = call?.args ?? {};
  let target = a.path ?? a.file ?? a.url ?? a.query ?? a.pattern ?? null;
  if (typeof target !== 'string' || !target) {
    if (Array.isArray(a.paths) && a.paths.length) target = a.paths.map(normalizeTargetPath).sort().join(',');
    else if (typeof a.patch === 'string') {
      const files = [...a.patch.matchAll(/^\+\+\+ (?:b\/)?(\S+)/gm)].map((m) => normalizeTargetPath(m[1])).filter((f) => f !== '/dev/null');
      if (files.length) target = [...new Set(files)].sort().join(',');
    }
  }
  if (typeof target !== 'string' || !target) return null;
  const isPath = a.path ?? a.file;
  return `${call?.name}@${isPath ? normalizeTargetPath(target) : target}`;
}

export class RepeatGuard {
  constructor({ holdAt = 2 } = {}) {
    this.holdAt = holdAt;
    this.failures = new Map(); // sig -> { count, epoch, result }
    this.epoch = 0;
  }

  /** A write landed. With paths, clear only failures whose target
   *  is that path, under it, or its parent (creating src/x.mjs can
   *  fix a failed list_dir src; writing other.txt cannot fix a
   *  missing nope.txt). No paths = legacy whole-state change
   *  (restore/checkpoint), clear all. Returns cleared count. */
  noteWrite(paths = null) {
    if (!Array.isArray(paths) || !paths.length) {
      const n = this.failures.size;
      this.epoch += 1;
      this.failures.clear();
      return n;
    }
    const norm = (v) => normalizeTargetPath(v);
    const touched = paths.map(norm).filter(Boolean);
    let cleared = 0;
    for (const [key, rec] of [...this.failures.entries()]) {
      const t = norm(rec.target);
      if (!t) continue;
      if (touched.some((w) => w === t || t.startsWith(`${w}/`) || w.startsWith(`${t}/`))) {
        this.failures.delete(key); cleared += 1;
      }
    }
    return cleared;
  }

  /**
   * Before a call runs: should it be held as an identical repeat?
   * Returns { count, result } when held, else null.
   */
  shouldHold(call) {
    if (!call || EXEMPT.has(call.name)) return null;
    for (const sig of [callSignature(call), targetSignature(call)]) {
      if (!sig) continue;
      const rec = this.failures.get(sig);
      if (rec && rec.epoch === this.epoch && rec.count >= this.holdAt) {
        return { count: rec.count, result: rec.result, sig };
      }
    }
    return null;
  }

  /**
   * After a call ran. Returns { count, warn } for a failure: warn is
   * true on the failure that arms the hold, so the caller can append
   * a change-approach note to that result and escalate the route
   * before the model spends another step repeating itself.
   */
  record(call, result, { ok } = {}) {
    if (!call || EXEMPT.has(call.name)) return { count: 0, warn: false };
    const sigs = [callSignature(call), targetSignature(call)].filter(Boolean);
    if (ok) {
      for (const sig of sigs) this.failures.delete(sig);
      // A successful read of a path is new information about it:
      // write_file refused for "not read yet" or "changed since
      // read" tells the model to read, then retry the same write.
      // Holding that retry would break the recovery the error asked
      // for, so reading a path clears every failure on that path.
      if (['read_file', 'read_files', 'read_range', 'list_dir', 'grep', 'outline', 'file_info', 'glob'].includes(call.name)) {
        const paths = new Set([call.args?.path, call.args?.file, ...(Array.isArray(call.args?.paths) ? call.args.paths : [])]
          .filter((p) => typeof p === 'string')
          .map((p) => normalizeTargetPath(p)));
        for (const [key, rec] of [...this.failures.entries()]) {
          if (!rec.target) continue;
          const t = normalizeTargetPath(rec.target);
          // Exact target, or list_dir of its parent: new information
          // about the state the failure was measured against.
          if (paths.has(t) || [...paths].some((p) => t.startsWith(`${p}/`))) this.failures.delete(key);
        }
      }
      return { count: 0, warn: false };
    }
    let count = 0;
    const target = targetSignature(call)?.split('@').slice(1).join('@') ?? null;
    for (const sig of sigs) {
      const rec = this.failures.get(sig);
      const next = rec && rec.epoch === this.epoch ? rec.count + 1 : 1;
      this.failures.set(sig, { count: next, epoch: this.epoch, target, result: String(result ?? '').slice(0, 400) });
      count = Math.max(count, next);
    }
    return { count, warn: count === this.holdAt };
  }
}

/** The held result handed back instead of running the call again. */
export function repeatHoldNote(call, held) {
  const target = call?.args?.path ?? call?.args?.file ?? call?.args?.url ?? call?.args?.query ?? '';
  return `REPEAT_ERROR: ${call?.name}${target ? ` on ${target}` : ''} already failed ${held.count} times with nothing changed since, so it was not run again. Last error: ${held.result} ` +
    'Do not send this call again. Re-plan the remaining steps (update .termux-code/thinking-notes.md with a different step and its runnable check), then change approach: list_dir to see what exists, read the real path, create a missing file with write_file, or fix the argument the error names. If you are truly blocked, ask one clear question and stop.';
}

/** Appended to the failure that arms the hold. */
export function repeatWarnNote(call, count) {
  return `\n[Repeat guard] That is failure ${count} for the same ${call?.name} call with nothing changed. One more identical attempt will be held and the turn will stop incomplete. Change approach now: check what exists with list_dir/glob, use the real path, create the missing file, or fix the exact argument the error names.`;
}

/**
 * Path-miss counting, screen coalescing and escalation.
 *
 * The repeat guard above only sees the SAME target failing. Live
 * 2026-12-17 (J) the pile was varied guesses — nope.txt, then
 * src/nope.txt, then nope.md — each a fresh target, each printed in
 * full in red, none of them tripping a guard. This tracker counts
 * every read/write miss in the turn (repaired ones included, once
 * per tool+path+kind in the record), coalesces the screen to one
 * work-narration line per miss streak, and escalates the route with
 * a re-anchor note at 3 and 6 misses in a row, like thrash/drift.
 * The record is the seam the end-of-task report renders once for
 * anything still unrecovered: path, cause and next step, no pile.
 */

const FILE_TOOLS = new Set([
  'read_file', 'read_files', 'read_range', 'list_dir', 'write_file', 'append_file',
  'edit_file', 'multi_edit', 'apply_patch', 'grep', 'file_info', 'outline',
]);

const MISS_KINDS = [
  ['edit-anchor', /old_string was not found|old_string appears \d+ times/],
  ['directory-target', /this is a directory|That is a folder, not a file|directory; use list_dir/],
  ['not-a-folder', /Not a folder \(ENOTDIR\)|is a file, not a folder|not a directory/],
  ['outside-workspace', /Path is outside the workspace/],
  ['permission', /Permission denied|Operation not permitted|read-only|Read-only filesystem/],
  ['invalid-path', /Invalid path|Invalid file name|path must be a string/],
  ['invalid-args', /^(?:content|edits|patch) must be|old_string and new_string must|old_string is empty/],
  ['binary', /binary file/],
  ['missing', /File not found|does not exist|directory not found|not found\.|not a regular file/],
];

const SCREEN_LINES = {
  missing: (p) => `${p} isn't there; checking what exists instead.`,
  'directory-target': (p) => `${p} is a folder; looking for the right file instead.`,
  'not-a-folder': (p) => `${p} has a file where a folder should be; checking the real layout.`,
  permission: (p) => `${p} can't be written there; checking where it can go.`,
  'outside-workspace': (p) => `${p} is outside the workspace; staying inside it.`,
  'invalid-path': (p) => `That path name won't work; fixing the name.`,
  'invalid-args': () => `That call shape won't work; fixing the arguments.`,
  'edit-anchor': (p) => `The exact text to edit isn't in ${p}; re-reading it.`,
  binary: (p) => `${p} isn't text; checking what it is instead.`,
};

function missRecord(tool, path, kind, text) {
  const firstLine = String(text ?? '').split('\n')[0].replace(/\s+/g, ' ').trim();
  const next = /Next: ([^.]*\.)/.exec(String(text ?? ''))?.[1] ?? '';
  return {
    tool,
    path: String(path ?? ''),
    kind,
    cause: firstLine.slice(0, 240),
    next: next.slice(0, 200),
    count: 1,
  };
}

/**
 * Classify one tool result into path misses (usually 0 or 1;
 * read_files can miss several). A repaired read is a miss that
 * recovered in the same call: kind 'repaired', path is what was
 * asked, repairedTo is what was actually read. Policy refusals
 * (excluded paths, deny rules) are not misses and never counted.
 */
export function classifyPathMiss(call, result) {
  const tool = call?.name ?? '';
  if (!FILE_TOOLS.has(tool)) return [];
  const text = String(result ?? '');
  if (/is excluded by|Permission denied by rule|is denied by toolPermissions|Plan mode is on/.test(text)) return [];

  const repaired = /\[Path repaired: asked (.+?), (?:read|listed) (.+?)\. Use /.exec(text);
  if (repaired) {
    return [{ ...missRecord(tool, repaired[1], 'repaired', text), repairedTo: repaired[2] }];
  }
  if (tool === 'read_files') {
    const misses = [];
    for (const line of text.split('\n')) {
      const header = /^--- (.+?) \(asked (.+?)\) ---$/.exec(line);
      if (header) {
        misses.push({ ...missRecord(tool, header[2], 'repaired', line), repairedTo: header[1] });
        continue;
      }
      const err = /^(.+?): (File not found|directory;|not a regular file|binary file|too large|Invalid path|Path is outside)/.exec(line);
      if (err) {
        const kind = MISS_KINDS.find(([, re]) => re.test(line))?.[0] ?? 'missing';
        misses.push(missRecord(tool, err[1], kind, line));
      }
    }
    return misses;
  }

  const kind = MISS_KINDS.find(([, re]) => re.test(text))?.[0];
  if (!kind) return [];
  // Only an error-shaped head counts: a successful read whose file
  // contents mention "does not exist" is not a miss. Successful
  // writes/edits name themselves; numbered read content is content.
  if (/^(?:Wrote|Edited|Created|Patched|Deleted) /.test(text)) return [];
  if (/^\s*\d+\t/.test(text)) return [];
  const path = call?.args?.path ?? call?.args?.file ?? '';
  return [missRecord(tool, path, kind, text)];
}

/** Model-facing re-anchor appended when a miss streak escalates. */
export function pathMissNote(streak, records = []) {
  const paths = records.slice(-6).map((r) => r.path).filter(Boolean).join(', ');
  return `\n[Path misses] That is ${streak} read/write misses in a row${paths ? ` (${paths})` : ''}. Stop guessing path variants. ` +
    'Re-anchor on the task: list_dir "." or project_map to see what actually exists, copy one exact path from that listing, and use only paths you have seen. ' +
    'If the deliverable file does not exist yet, create it with write_file instead of reading for it. ' +
    'If a write was refused (folder, read-only, outside the workspace), follow the Next step in that result exactly; do not retry it unchanged.';
}

export class PathMissTracker {
  constructor({ escalateAt = [3, 6] } = {}) {
    this.escalateAt = escalateAt;
    this.records = new Map(); // tool|path|kind -> record (counted once each in reports)
    this.total = 0;
    this.streak = 0;
  }

  /** Metrics/report seam: every miss once, with its repeat count. */
  snapshot() {
    return { count: this.total, misses: [...this.records.values()].map((r) => ({ ...r })) };
  }

  /**
   * Record one finished call. Returns { misses, total, streak,
   * escalate, screenLine, note }: escalate/note fire when the streak
   * crosses a threshold (caller escalates the route and appends the
   * note for the model); screenLine is the one narration line for
   * this streak, or null when the screen should stay quiet because
   * the streak already said it. A successful file call ends the
   * streak; a repaired read is recovery, not a streak step.
   */
  record(call, result, { ok } = {}) {
    const misses = classifyPathMiss(call, result);
    const unrepaired = misses.filter((m) => m.kind !== 'repaired');
    for (const miss of misses) {
      const key = `${miss.tool}|${miss.path.toLowerCase()}|${miss.kind}`;
      const existing = this.records.get(key);
      if (existing) {
        existing.count += 1;
        existing.cause = miss.cause;
        existing.next = miss.next;
        if (miss.repairedTo) existing.repairedTo = miss.repairedTo;
      } else {
        this.records.set(key, { ...miss });
      }
      this.total += 1;
    }
    if (!unrepaired.length) {
      if (ok && FILE_TOOLS.has(call?.name)) this.streak = 0;
      return { misses, total: this.total, streak: this.streak, escalate: false, screenLine: null, note: '' };
    }
    const before = this.streak;
    this.streak += unrepaired.length;
    const escalate = this.escalateAt.some((at) => before < at && this.streak >= at);
    const first = unrepaired[0];
    const screenLine = before === 0
      ? (SCREEN_LINES[first.kind] ?? SCREEN_LINES.missing)(first.path || 'That path')
      : escalate
        ? `${this.streak} path misses in a row; escalating and re-anchoring on the real files.`
        : null;
    return {
      misses,
      total: this.total,
      streak: this.streak,
      escalate,
      screenLine,
      note: escalate ? pathMissNote(this.streak, [...this.records.values()]) : '',
    };
  }
}
