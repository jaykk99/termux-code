/**
 * `termux-code bench` — the phone-side measurement instrument.
 *
 * Pure parsing, scoring and the never-abort loop; the live provider call and
 * workspace are in bench-live.mjs so this half is testable without a model.
 *
 * A run is never aborted by one task. Provider failures, timeouts and crashes
 * become `error` rows with their reason, and the next task starts.
 */

export const BENCH_SUITES = ['ten', '25', 'pentest'];

export const BENCH_USAGE = `termux-code bench <ten|25|pentest> --live [options]

Runs a benchmark against the provider you have configured. There is no stub
mode: --live is required, so a score always means real model calls.

Options
  --model <id>        model id or label substring (default: your session model)
  --max-turns <n>     tool steps per task (default: 20; caps quota use)
  --timeout <s>       per-task wall limit in seconds (default: 900; each provider request waits at most 240s so a stalled route fails over)
  --case <id[,id]>    run only these task ids
  --json              one JSON object on stdout; progress goes to stderr
  --report <path>     also write a Markdown scoreboard
  --keep              keep each task workspace for inspection
  -h, --help          this text

Exit codes: 0 all judged tasks passed, 1 any fail, 2 any error and no fail,
3 bad arguments. Skipped tasks do not decide the exit code.`;

/** Parse argv after the `bench` subcommand. Pure. */
export function parseBenchArgs(argv = []) {
  const opts = {
    suite: null, live: false, model: null, maxTurns: 20, timeoutSec: 900,
    cases: [], json: false, report: null, keep: false, help: false, error: null,
  };
  const words = [];
  const value = (flag, i) => {
    const next = argv[i + 1];
    if (next === undefined || String(next).startsWith('-')) {
      opts.error = `${flag} needs a value`;
      return null;
    }
    return String(next);
  };
  for (let i = 0; i < argv.length; i++) {
    const a = String(argv[i]);
    if (a === '-h' || a === '--help') opts.help = true;
    else if (a === '--live') opts.live = true;
    else if (a === '--json') opts.json = true;
    else if (a === '--keep') opts.keep = true;
    else if (a === '--model') { const v = value(a, i); if (v === null) return opts; opts.model = v; i++; }
    else if (a === '--max-turns') {
      const v = value(a, i); if (v === null) return opts; i++;
      const n = Number(v);
      if (!Number.isInteger(n) || n < 1 || n > 200) { opts.error = '--max-turns must be 1..200'; return opts; }
      opts.maxTurns = n;
    } else if (a === '--timeout') {
      const v = value(a, i); if (v === null) return opts; i++;
      const n = Number(v);
      if (!Number.isFinite(n) || n < 5) { opts.error = '--timeout must be at least 5 seconds'; return opts; }
      opts.timeoutSec = Math.round(n);
    } else if (a === '--case') {
      const v = value(a, i); if (v === null) return opts; i++;
      opts.cases.push(...String(v).split(',').map((s) => s.trim()).filter(Boolean));
    } else if (a === '--report') {
      const v = value(a, i); if (v === null) return opts; i++;
      opts.report = v;
    } else if (!a.startsWith('-')) words.push(a);
    else { opts.error = `unknown option ${a}`; return opts; }
  }
  opts.suite = words[0] || null;
  if (opts.help) return opts;
  if (!opts.suite) opts.error = 'missing suite (ten, 25 or pentest)';
  else if (!BENCH_SUITES.includes(opts.suite)) opts.error = `unknown suite ${opts.suite}; choose ${BENCH_SUITES.join(', ')}`;
  else if (!opts.live) opts.error = '--live is required: bench never reports a stubbed score';
  return opts;
}

/** Count statuses; `skip` and `error` are not passes. */
export function benchScore(results = []) {
  const counts = { pass: 0, fail: 0, error: 0, skip: 0, total: results.length };
  for (const r of results) if (Object.hasOwn(counts, r.status)) counts[r.status] += 1;
  counts.judged = counts.pass + counts.fail;
  return counts;
}

export function benchExitCode(counts) {
  if (counts.fail > 0) return 1;
  if (counts.error > 0) return 2;
  return 0;
}

/**
 * Run each task once. `execute(task, { maxTurns })` must resolve
 * `{ status, reason, evidence, elapsedMs, turns }`. It may throw: that is an
 * `error` row, and the suite continues. `onResult` is called as each settles.
 */
export async function runBench({ tasks = [], execute, maxTurns = 20, onResult = null } = {}) {
  const results = [];
  for (const task of tasks) {
    const started = Date.now();
    let row;
    try {
      const out = await execute(task, { maxTurns });
      const status = ['pass', 'fail', 'error', 'skip'].includes(out?.status) ? out.status : 'error';
      row = {
        id: task.id, name: task.name || task.title || task.id,
        status,
        reason: out?.reason || '',
        evidence: out?.evidence || '',
        model: out?.model || null,
        provider: out?.provider || null,
        jobId: out?.jobId || null,
        ...(Array.isArray(out?.jobIds) && out.jobIds.length ? { jobIds: out.jobIds } : {}),
        ...(Array.isArray(out?.tools) ? { tools: out.tools } : {}),
        ...(out?.answer ? { answer: out.answer } : {}),
        ...(out?.logTail ? { logTail: out.logTail } : {}),
        ...(out?.workspace ? { workspace: out.workspace } : {}),
        ...(out?.exit !== undefined ? { exit: out.exit } : {}),
        turns: out?.turns ?? null,
        elapsedMs: out?.elapsedMs ?? Date.now() - started,
      };
    } catch (err) {
      row = {
        id: task.id, name: task.name || task.title || task.id,
        status: 'error', reason: String(err?.message || err).slice(0, 600),
        evidence: '', turns: null, elapsedMs: Date.now() - started,
      };
    }
    results.push(row);
    if (onResult) {
      try { onResult(row, results); } catch { /* a display failure must not stop the run */ }
    }
  }
  return results;
}

/** Markdown scoreboard, one row per task, with the deciding evidence. */
export function benchMarkdown({ suite, model, results, startedAt = null }) {
  const counts = benchScore(results);
  const lines = [
    `# bench: ${suite}`,
    '',
    `- model: ${model || '(configured default)'}`,
    `- started: ${startedAt || new Date().toISOString()}`,
    `- score: ${counts.pass}/${counts.judged} judged passed · fail ${counts.fail} · error ${counts.error} · skip ${counts.skip}`,
    '',
    '| # | task | status | why / evidence | turns | time |',
    '| --- | --- | --- | --- | --- | --- |',
  ];
  results.forEach((r, i) => {
    const whyRaw = String(r.reason || r.evidence || '') +
      (r.model ? ` · model=${r.model}` : '') +
      (r.jobId ? ` · job_id=${r.jobId}` : '') +
      (r.exit !== undefined && r.exit !== null ? ` · exit=${r.exit}` : '');
    const why = whyRaw.replace(/\|/g, '\\|').replace(/\n/g, ' ').slice(0, 220);
    lines.push(`| ${i + 1} | ${String(r.name).replace(/\|/g, '\\|')} | ${r.status} | ${why} | ${r.turns ?? '—'} | ${Math.round((r.elapsedMs || 0) / 100) / 10}s |`);
  });
  lines.push('', 'A pass is decided by the task\'s independent check, never by the model\'s reply. ' +
    '`error` means the provider or runner failed; it is not counted as a task failure or a pass.');
  return lines.join('\n') + '\n';
}
