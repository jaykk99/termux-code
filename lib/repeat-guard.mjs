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
 * name the blocker. A successful write bumps the epoch and clears
 * every record, because the state the call failed against is gone.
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
export function targetSignature(call) {
  const a = call?.args ?? {};
  const target = a.path ?? a.file ?? a.url ?? a.query ?? a.pattern ?? null;
  if (typeof target !== 'string' || !target) return null;
  return `${call?.name}@${target.toLowerCase().replace(/^\.\//, '')}`;
}

export class RepeatGuard {
  constructor({ holdAt = 2 } = {}) {
    this.holdAt = holdAt;
    this.failures = new Map(); // sig -> { count, epoch, result }
    this.epoch = 0;
  }

  /** A write landed: the state every failure was measured against
   *  changed, so no record survives. */
  noteWrite() {
    this.epoch += 1;
    this.failures.clear();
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
      if (['read_file', 'read_files', 'read_range', 'list_dir'].includes(call.name)) {
        const paths = new Set([call.args?.path, ...(Array.isArray(call.args?.paths) ? call.args.paths : [])]
          .filter((p) => typeof p === 'string')
          .map((p) => p.toLowerCase().replace(/^\.\//, '')));
        for (const [key, rec] of [...this.failures.entries()]) {
          if (rec.target && paths.has(rec.target)) this.failures.delete(key);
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
    'Do not send this call again. Change approach: list_dir to see what exists, read the real path, create a missing file with write_file, or fix the argument the error names. If you are truly blocked, say exactly what blocks you in one line and stop.';
}

/** Appended to the failure that arms the hold. */
export function repeatWarnNote(call, count) {
  return `\n[Repeat guard] That is failure ${count} for the same ${call?.name} call with nothing changed. One more identical attempt will be held and the turn will stop incomplete. Change approach now: check what exists with list_dir/glob, use the real path, create the missing file, or fix the exact argument the error names.`;
}
