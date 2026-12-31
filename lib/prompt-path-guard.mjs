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
  'read_file', 'read_range', 'read_files', 'read_spec_section', 'write_file', 'append_file',
  'edit_file', 'multi_edit', 'apply_patch', 'grep', 'glob', 'list_dir',
  'file_info',
]);
const READ_TOOLS = new Set(['read_file', 'read_range', 'read_files', 'read_spec_section']);

function callPaths(call) {
  const a = call?.args ?? {};
  if (Array.isArray(a.paths)) return a.paths.filter((p) => typeof p === 'string');
  const one = a.path ?? a.file ?? a.from ?? null;
  return typeof one === 'string' ? [one] : [];
}

function normalizeRel(raw) {
  return String(raw ?? '').replace(/\\/g, '/').replace(/^\.\//, '');
}

function isStagedScriptInvocation(cmd, promptContext) {
  const text = String(cmd ?? '').trim();
  if (!/^node\s+(?:[\w./-]+\/)?[\w.-]+\.(?:mjs|js)\s+/.test(text)) return false;
  if (/[;&|`<>]|\$\(/.test(text)) return false;
  const refs = [promptContext?.path, promptContext?.absPath].filter(Boolean);
  return refs.some((ref) => text.includes(ref)) || text.includes('.termux-code/prompts/');
}

function relevantText(relevant) {
  return relevant
    .map((s) => `${s.id} lines ${s.startLine}-${s.endLine}${s.why ? ` (${s.why})` : ''}`)
    .join(', ');
}

/** Exact next action for the current step, so a repeated section refusal
 *  never returns a bare SECTION_ALREADY_READ with no way forward. */
export function sectionNextAction(promptContext, sectionId = '') {
  const ctx = promptContext || {};
  const explicit = String(ctx.nextAction || '').trim();
  if (explicit) return explicit;
  let deliverable = String(ctx.focusDeliverable || ctx.currentDeliverable || '').replace(/^\.\//, '').trim();
  if (!deliverable) {
    const phase = String(ctx.currentPhase || '');
    const tail = phase.includes('—') ? phase.split('—').pop().trim() : '';
    const m = /((?:[\w.-]+\/)*[\w.-]+\.(?:mjs|cjs|js|json|md|html|txt))/.exec(tail || phase);
    if (m) deliverable = m[1].replace(/^\.\//, '');
  }
  if (!deliverable && Array.isArray(ctx.deliverables) && ctx.deliverables.length) {
    deliverable = String(ctx.deliverables[0]).replace(/^\.\//, '');
  }
  const verify = String(ctx.nextVerify || '').trim();
  const fromSection = sectionId ? ` (section ${sectionId} was already read)` : '';
  if (deliverable) {
    return `NEXT ACTION: call write_file with {"name":"write_file","args":{"path":"${deliverable}","content":"<complete file text>"}} now${verify ? `, then run: ${verify}` : ''}; do not call read_spec_section again${fromSection}.`;
  }
  return `NEXT ACTION: follow the current work order and write the current deliverable now; do not call read_spec_section again${fromSection}.`;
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
  constructor({ max = 2, sectionReadCounts } = {}) {
    this.max = Math.max(1, Number(max) || 2);
    this.misses = 0;
    this.paths = [];
    this.sectionReads = new Map();
    this.maxSectionReads = 2;
    this.sectionReadCounts = sectionReadCounts instanceof Map
      ? new Map(sectionReadCounts)
      : new Map(Object.entries(sectionReadCounts || {}));
    this.maxSectionRepeats = 2;
    this.readSections = new Set();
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

  /** Section ids read through read_spec_section or bounded prompt reads. */
  readSectionIds() {
    return [...this.readSections].sort();
  }

  /** Returns null when allowed, or { miss, count, stop, note }. */
  check(call, promptContext) {
    if (!promptContext?.path) return null;
    // A shell read of the staged prompt dumps the whole 100k task back into
    // context and defeats the one-file-at-a-time compact prompt. Hold it.
    if (call?.name === 'bash' || call?.name === 'run_tests') {
      const cmd = String(call?.args?.command ?? '');
      const refs = [promptContext.path, promptContext.absPath].filter(Boolean);
      const mentionsPrompt = refs.some((ref) => cmd.includes(ref)) || cmd.includes('.termux-code/prompts/');
      if (mentionsPrompt) {
        // The deliverable contract tells the model to run its script with
        // the staged prompt path as argv (`node payout.mjs <path>`), not
        // to print it. Allow that exact node-script shape; hold shell reads.
        if (isStagedScriptInvocation(cmd, promptContext)) return null;
        return {
          miss: true, count: 0, stop: false,
          note: 'PROMPT_READ_HELD: the staged prompt is not needed and reading it is held. Work only on the current deliverable with the short work order; write the file now or run its verify command.',
        };
      }
      return null;
    }
    if (!PROMPT_TOOLS.has(call?.name)) return null;
    const relevant = Array.isArray(promptContext.relevant) ? promptContext.relevant : [];
    const deliverables = Array.isArray(promptContext.deliverables) ? promptContext.deliverables : [];
    const sections = Array.isArray(promptContext.sections) ? promptContext.sections : [];
    const entireCorpus = promptContext.entireCorpus === true;
    const recordCovered = (start, end, { allowAll = false } = {}) => {
      for (const s of sections) {
        if (start <= s.endLine && end >= s.startLine) {
          if (allowAll || !relevant.length || relevant.some((r) => s.id === r.id || (start <= r.endLine && end >= r.startLine))) {
            this.readSections.add(s.id);
          }
        }
      }
    };
    if (call?.name === 'read_spec_section') {
      const idRaw = String(call?.args?.section ?? call?.args?.id ?? call?.args?.section_id ?? '').trim().toUpperCase();
      const id = /^\d+$/.test(idRaw) ? `S${idRaw.padStart(2, '0')}` : idRaw;
      const section = sections.find((s) => String(s.id).toUpperCase() === id);
      const allowedByContract = entireCorpus || !relevant.length || relevant.some((r) => r.id === section?.id);
      if (section && allowedByContract) {
        // Permission to read is not evidence that output was returned.
        // read_spec_section records complete tool results after the read.
        const count = (this.sectionReadCounts.get(section.id) || 0) + 1;
        this.sectionReadCounts.set(section.id, count);
        if (count === 2) {
          // First repeat: return the section text in full once more, with a
          // one-line note that it was already read. The note is appended to
          // the tool result by the turn loop; the read itself is not held.
          return {
            miss: false, count, allowWithNote: true,
            note: `NOTE: section ${section.id} was already read; returning the full text once more. ${sectionNextAction(promptContext, section.id)}`,
          };
        }
        if (count > 2) {
          return {
            miss: true, count, stop: false,
            note: `SECTION_ALREADY_READ: section ${section.id} was already read and returned again on the first repeat; it is now held. ${sectionNextAction(promptContext, section.id)}`,
          };
        }
        return null;
      }
      this.misses += 1;
      const stop = this.misses >= this.max; // max branch? fixed below
      const first = relevant[0] || sections[0];
      const ranges = entireCorpus ? `all ${sections.length} sections are allowed` : relevantText(relevant);
      const note = section
        ? `READ_ONLY_CONTRACT: section ${id} is outside the needed list (${ranges}). Next call: read_spec_section {"section":"${first?.id || 'S01'}"}. `
        : `UNKNOWN_SECTION: ${idRaw || '(missing)'} does not exist. Valid ids: ${sections.map((s) => s.id).join(', ') || 'S01-S48'}. Next call: read_spec_section {"section":"${first?.id || 'S01'}"}. `;
      return { miss: true, count: this.misses, stop: this.misses >= this.max, note };
    }
    const rawPaths = callPaths(call);
    if (!rawPaths.length) return null;
    for (const raw of rawPaths) {
      const rel = normalizeRel(raw);
      if (!rel.startsWith('.termux-code/prompts/')) continue;
      if (rel === promptContext.outlinePath) continue;
      let why = null;
      if (rel === promptContext.path) {
        if (!READ_TOOLS.has(call?.name)) continue;
        if (!relevant.length && !entireCorpus) continue; // no contract section list: leave to loop guards
        const a = call?.args ?? {};
        const startRaw = a.start_line ?? a.startLine ?? a.start;
        const endRaw = a.end_line ?? a.endLine ?? a.end;
        const hasRange = startRaw !== undefined && startRaw !== null && endRaw !== undefined && endRaw !== null;
        if (entireCorpus) {
          if (!hasRange) {
            why = 'READ_ONLY_CONTRACT: staged prompt full-file read held; pass start_line/end_line or use read_spec_section';
          } else {
            const start = Number(startRaw);
            const end = Number(endRaw);
            if (!Number.isFinite(start) || !Number.isFinite(end) || start < 1 || end < start) {
              why = 'READ_ONLY_CONTRACT: invalid staged prompt line range';
            } else {
              recordCovered(start, end, { allowAll: true });
              continue;
            }
          }
        } else if (!rangeAllowed(call, relevant)) {
          why = 'READ_ONLY_CONTRACT: staged prompt full-file or off-contract read held';
        } else {
          const start = Number(startRaw);
          const end = Number(endRaw);
          let covered = relevant.filter((s) => start >= s.startLine && end <= s.endLine);
          if (!covered.length) covered = relevant.filter((s) => start <= s.endLine && end >= s.startLine);
          const key = covered.length ? covered.map((s) => s.id).join('-') : '';
          if (key) {
            // Re-reading a needed section is allowed (small models often
            // re-read before writing); only off-contract sections, invented
            // paths and the loop breaker are held.
            this.sectionReads.set(key, (this.sectionReads.get(key) || 0) + 1);
            recordCovered(start, end);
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
