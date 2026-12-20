/**
 * Repeat guard for invented staged-prompt paths.
 *
 * A huge prompt has exactly two valid files under .termux-code/prompts:
 * the staged full prompt and its .outline.md. Small models sometimes invent
 * near-miss hash names or nested paths and loop on "File not found". This
 * guard holds the first invented prompt path with the exact valid paths and
 * stops further invented prompt paths.
 */
const PROMPT_TOOLS = new Set([
  'read_file', 'read_range', 'read_files', 'write_file', 'append_file',
  'edit_file', 'multi_edit', 'apply_patch', 'grep', 'glob', 'list_dir',
  'file_info',
]);

export class PromptPathGuard {
  constructor({ max = 2 } = {}) {
    this.max = Math.max(1, Number(max) || 2);
    this.misses = 0;
    this.paths = [];
  }

  /** Returns null when allowed, or { miss, count, stop, note }. */
  check(call, promptContext) {
    if (!promptContext?.path) return null;
    if (!PROMPT_TOOLS.has(call?.name)) return null;
    const raw = call?.args?.path ?? call?.args?.file ?? call?.args?.from ?? null;
    if (typeof raw !== 'string') return null;
    const rel = raw.replace(/\\/g, '/').replace(/^\.\//, '');
    if (!rel.startsWith('.termux-code/prompts/')) return null;
    if (rel === promptContext.path || rel === promptContext.outlinePath) return null;
    this.misses += 1;
    if (!this.paths.includes(rel)) this.paths.push(rel);
    const stop = this.misses >= this.max;
    const deliverables = Array.isArray(promptContext.deliverables) ? promptContext.deliverables : [];
    const note =
      `INVENTED_PROMPT_PATH: ${rel} does not exist and was not used. ` +
      `Only these staged prompt files exist: ${promptContext.path} (full prompt) and ` +
      `${promptContext.outlinePath} (outline). Read one bounded section with ` +
      `read_file {"path":"${promptContext.path}","start_line":N,"end_line":M}. ` +
      (deliverables.length ? `Required exact deliverable(s) in workspace root: ${deliverables.join(', ')}. ` : '') +
      'Do not invent prompt filenames. ' +
      (stop
        ? 'STOP: invented prompt paths repeated; change approach and use the exact staged path above.'
        : 'Use the exact path above on the next call.');
    return { miss: true, count: this.misses, stop, note };
  }
}
