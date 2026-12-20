/**
 * Repeat guard for staged-prompt paths and off-contract section reads.
 *
 * A huge prompt has exactly two valid files under .termux-code/prompts:
 * the staged full prompt and its .outline.md. Small models sometimes invent
 * near-miss hash names or nested paths and loop on "File not found", or they
 * ignore the contract and read every section of the staged prompt instead of
 * the few needed sections. This guard holds the first off-contract or
 * invented prompt access with the exact valid path/sections, and stops when
 * the model repeats the loop.
 */
const PROMPT_TOOLS = new Set([
  'read_file', 'read_range', 'read_files', 'write_file', 'append_file',
  'edit_file', 'multi_edit', 'apply_patch', 'grep', 'glob', 'list_dir',
  'file_info',
]);
const READ_TOOLS = new Set(['read_file', 'read_range', 'read_files']);

function callPaths(call) {
  const a = call?.args ?? {};
  if (Array.isArray(a.paths)) return a.paths.filter((p) => typeof p === 'string');
  const one = a.path ?? a.file ?? a.from ?? null;
  return typeof one === 'string' ? [one] : [];
}

function normalizeRel(raw) {
  return String(raw ?? '').replace(/\\/g, '/').replace(/^\.\//, '');
}

function relevantText(relevant) {
  return relevant
    .map((s) => `${s.id} lines ${s.startLine}-${s.endLine}${s.why ? ` (${s.why})` : ''}`)
    .join(', ');
}

function sectionNote(promptContext, relevant, { rel, why, deliverables, stop }) {
  const first = relevant[0];
  const ranges = relevantText(relevant);
  return (
    `${why}: ${rel}. ` +
    `Read ONLY these needed sections, one bounded call each: ${ranges}. ` +
    (first
      ? `Next call: read_file {"path":"${promptContext.path}","start_line":${first.startLine},"end_line":${first.endLine}}. `
      : '') +
    (deliverables.length ? `Required exact deliverable(s) in workspace root: ${deliverables.join(', ')}. ` : '') +
    'Do not read other prompt sections or invent prompt filenames. ' +
    (stop
      ? 'STOP: prompt read loop repeated; write the deliverable now using only the needed sections above.'
      : 'Use only the exact path and sections above on the next call, then write the deliverable.')
  );
}

function mergedRanges(relevant) {
  const sorted = relevant.map((s) => ({ start: s.startLine, end: s.endLine }))
    .sort((a, b) => a.start - b.start);
  const out = [];
  for (const r of sorted) {
    const last = out[out.length - 1];
    if (last && r.start <= last.end + 2) last.end = Math.max(last.end, r.end);
    else out.push({ ...r });
  }
  return out;
}

function rangeAllowed(call, relevant) {
  const a = call?.args ?? {};
  const startRaw = a.start_line ?? a.startLine ?? a.start;
  const endRaw = a.end_line ?? a.endLine ?? a.end;
  const start = Number(startRaw);
  if (!Number.isFinite(start) || startRaw === undefined || startRaw === null) return false;
  const end = Number(endRaw);
  if (!Number.isFinite(end) || endRaw === undefined || endRaw === null) return false;
  if (start > end) return false;
  if (!relevant.length) return true;
  return mergedRanges(relevant).some((r) => start >= r.start - 2 && end <= r.end + 2);
}

export class PromptPathGuard {
  constructor({ max = 2 } = {}) {
    this.max = Math.max(1, Number(max) || 2);
    this.misses = 0;
    this.paths = [];
    this.sectionReads = new Map();
    this.maxSectionReads = 2;
    this.pathRepairs = 0;
    this.stepRepairs = 0;
    this.stepId = 0;
    this.lastRepairStep = -1;
    this.stepOpen = false;
  }

  /** Start one assistant step; several invented reads proposed together are repaired together. */
  beginStep() {
    this.stepId += 1;
    this.stepRepairs = 0;
    this.stepOpen = true;
  }

  /** Returns null when allowed, or { miss, count, stop, note }. */
  check(call, promptContext) {
    if (!promptContext?.path) return null;
    if (!PROMPT_TOOLS.has(call?.name)) return null;
    const rawPaths = callPaths(call);
    if (!rawPaths.length) return null;
    const relevant = Array.isArray(promptContext.relevant) ? promptContext.relevant : [];
    const deliverables = Array.isArray(promptContext.deliverables) ? promptContext.deliverables : [];
    for (const raw of rawPaths) {
      const rel = normalizeRel(raw);
      if (!rel.startsWith('.termux-code/prompts/')) continue;
      if (rel === promptContext.outlinePath) continue;
      let why = null;
      if (rel === promptContext.path) {
        if (!READ_TOOLS.has(call?.name)) continue;
        if (!relevant.length) continue; // no contract section list: leave to loop guards
        if (!rangeAllowed(call, relevant)) {
          why = 'READ_ONLY_CONTRACT: staged prompt full-file or off-contract read held';
        } else {
          const a = call?.args ?? {};
          const start = Number(a.start_line ?? a.startLine ?? a.start);
          const end = Number(a.end_line ?? a.endLine ?? a.end);
          let covered = relevant.filter((s) => start >= s.startLine && end <= s.endLine);
          if (!covered.length) covered = relevant.filter((s) => start <= s.endLine && end >= s.startLine);
          const key = covered.length ? covered.map((s) => s.id).join('-') : '';
          if (key) {
            // Re-reading a needed section is allowed (small models often
            // re-read before writing); only off-contract sections, invented
            // paths and the loop breaker are held.
            this.sectionReads.set(key, (this.sectionReads.get(key) || 0) + 1);
            continue;
          }
          continue;
        }
      } else {
        why = 'INVENTED_PROMPT_PATH';
        const canRepair = this.stepOpen
          ? (this.lastRepairStep === this.stepId ? this.stepRepairs < 6 : this.pathRepairs === 0)
          : this.pathRepairs === 0;
        if (canRepair) {
          this.pathRepairs += 1;
          this.stepRepairs += 1;
          this.lastRepairStep = this.stepId;
          const a = call?.args ?? {};
          const hasRange = (a.start_line ?? a.startLine ?? a.start) !== undefined
            && (a.end_line ?? a.endLine ?? a.end) !== undefined;
          const first = relevant[0];
          const repairArgs = {
            path: promptContext.path,
            ...(call.name === 'read_file' && !hasRange && first
              ? { start_line: first.startLine, end_line: first.endLine }
              : {}),
          };
          return {
            miss: true, count: this.misses, stop: false, repairArgs,
            note: `INVENTED_PROMPT_PATH: ${rel} does not exist; repaired to the exact staged path ${promptContext.path}. ` +
              (deliverables.length ? `Required exact deliverable(s): ${deliverables.join(', ')}. ` : '') +
              'Read only the needed sections and write the deliverable.',
          };
        }
      }
      this.misses += 1;
      if (!this.paths.includes(rel)) this.paths.push(rel);
      const stop = this.misses >= this.max;
      const note = why === 'INVENTED_PROMPT_PATH'
        ? `INVENTED_PROMPT_PATH: ${rel} does not exist and was not used. ` +
          `Only these staged prompt files exist: ${promptContext.path} (full prompt) and ` +
          `${promptContext.outlinePath} (outline). Read one bounded section with ` +
          `read_file {"path":"${promptContext.path}","start_line":N,"end_line":M}. ` +
          (deliverables.length ? `Required exact deliverable(s) in workspace root: ${deliverables.join(', ')}. ` : '') +
          'Do not invent prompt filenames. ' +
          (stop
            ? 'STOP: invented prompt paths repeated; change approach and use the exact staged path above.'
            : 'Use the exact path above on the next call.')
        : sectionNote(promptContext, relevant, { rel, why, deliverables, stop });
      return { miss: true, count: this.misses, stop, note };
    }
    return null;
  }
}
