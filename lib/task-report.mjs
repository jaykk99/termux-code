/**
 * Full end-of-task report: everything the run actually did, printed
 * whole at the end of the turn and saved to
 * .termux-code/last-report.md (`/report` reprints it).
 *
 * Live complaint (2026-12-17): the closing summary was "a little
 * glimpse of what it done" — the user could not see the full task,
 * the prompt they gave, or every step the AI took. So this report
 * carries the original prompt verbatim (never truncated), the plan's
 * final state, every recorded step in order, files with line counts,
 * every check with its exact command and result, the provider routes
 * used and the ones that failed or were parked with the reason, the
 * time and step count, and what is verified versus what remains and
 * why. Rendered only from facts the CLI recorded itself (tool
 * results, checks, files, routes) — never from model prose.
 */
import { taskSummaryLines, taskSummaryTitle, unverifiedDetail } from './task-summary.mjs';
import { turnOutcome } from './turn-outcome.mjs';
import { completionState, completionLine } from './completion-state.mjs';
import { sanitizeNarrationText, safeUrlLabel, formatElapsed } from './narration.mjs';
import { doneNotDoneLines, taskVerdict } from './not-done.mjs';
import { wealthReportLines } from './evidence.mjs';
import { detectMoneyTask } from './money.mjs';
import { redactAllSecrets } from './secret-guard.mjs';
import { formatRunErrorSummary } from './run-errors.mjs';
import { deriveRealTxState, realTxReportLine } from './real-tx.mjs';
import { capacityTodayLine } from './model-capacity.mjs';
import { readdirSync, statSync, readFileSync } from 'node:fs';
import path from 'node:path';

export const REPORT_REL_PATH = '.termux-code/last-report.md';

/** Redact secrets and flatten to one plain line. Targets/results only. */
export function reportLine(value, max = 200) {
  return sanitizeNarrationText(value, { max });
}

/**
 * The safe target of a tool call for the step list: path, command,
 * pattern, query or URL host+path. File contents, prompts and raw
 * argument payloads are never recorded.
 */
export function stepTarget(call = {}) {
  const args = call.args && typeof call.args === 'object' ? call.args : {};
  if (args.url) return safeUrlLabel(args.url, { max: 160 });
  const raw = args.path || args.command || args.pattern || args.query ||
    args.tool_slug || args.action || args.from || args.subcommand ||
    (Array.isArray(args.paths) ? args.paths.join(', ') : '') || '';
  return reportLine(raw, 200);
}

/**
 * One plain result line for a finished tool call, from its observed
 * result. Reads report their size, not their content; shell/test
 * calls report the exit code the runner saw.
 */
export function stepResult(call = {}, result, ok) {
  // Raw internal codes never reach the screen or report (J 2026-12-17
  // INVALID_ARGS pile): plain cause, same fact.
  const text = String(result ?? '')
    .replace(/^INVALID_ARGS:\s*/m, 'edit arguments needed fixing: ')
    .replace(/^REPEAT_ERROR:\s*/m, 'repeated call stopped: ')
    .replace(/^UNKNOWN_TOOL:\s*/m, 'unknown tool: ')
    .replace(/\b\w+: File not found \(ENOENT\): ([^\.]+)\..*/m, 'that file was not there ($1); checked what exists instead')
    .replace(/\(ENOENT\)/g, '');
  if (['read_file', 'read_files', 'read_range', 'fetch_url'].includes(call.name)) {
    return ok ? `ok · ${text.length} chars returned` : `failed · ${reportLine(text.split('\n').find((l) => l.trim()) || 'no output', 160)}`;
  }
  const exit = /^exit (\d+)\r?(?:\n|$)/.exec(text);
  if (exit && (call.name === 'bash' || call.name === 'run_tests')) {
    const body = text.slice(exit[0].length).trim();
    const first = body && body !== '(no output)' ? reportLine(body.split('\n').find((l) => l.trim()) || '', 140) : '';
    return `${ok ? 'ok' : 'failed'} · exit ${exit[1]}${first ? ` · ${first}` : ''}`;
  }
  const first = reportLine(text.split('\n').find((l) => l.trim()) || '', 180);
  return `${ok ? 'ok' : 'failed'}${first ? ` · ${first}` : ''}`;
}

/** Record one finished tool call, in order. Mutates `steps`. */
export function recordReportStep(steps, call, result, ok) {
  if (!Array.isArray(steps)) return steps;
  steps.push({
    tool: reportLine(call?.name || 'tool', 80) || 'tool',
    target: stepTarget(call),
    ok: ok === true,
    result: stepResult(call, result, ok === true),
  });
  return steps;
}

/**
 * Record one provider-route fact: used, failed, or skipped/parked,
 * with the plain reason. Consecutive repeats of the same fact are
 * folded with a count so a long chain walk stays readable without
 * dropping anything. Mutates `routes`.
 */
export function recordReportRoute(routes, route, status, reason = '') {
  if (!Array.isArray(routes)) return routes;
  const name = reportLine(route, 120);
  if (!name || !['used', 'failed', 'skipped', 'parked'].includes(status)) return routes;
  const why = reportLine(reason, 160);
  const last = routes[routes.length - 1];
  if (last && last.route === name && last.status === status && last.reason === why) {
    last.count = (last.count || 1) + 1;
    return routes;
  }
  routes.push({ route: name, status, reason: why, count: 1 });
  return routes;
}

/** Plain reason for a route the failover walk skipped, from the event's
 *  trusted reason code plus its sanitized reasonText. Never falls back to
 *  a Horde queue message for a non-Horde route. */
export function routeSkipReportReason(event = {}) {
  const reason = String(event.reason || '').trim().toLowerCase();
  const detail = reportLine(String(event.reasonText || '').replace(/^capped:\s*/i, ''), 130).replace(/\.$/, '');
  const withDetail = (base) => detail ? `${base} — ${detail}` : base;
  switch (reason) {
    case 'quota': return 'quota/rate limit — parked for this walk';
    case 'daily-cap': return detail ? `capped — ${detail}` : 'daily cap reached — resets 00:00 UTC';
    case 'rate-limit': return withDetail('rate-limited — try again shortly');
    case 'blocked': return withDetail('blocked by the provider');
    case 'pool-empty': return withDetail('pool out of credit — resets 00:00 UTC');
    case 'horde-network': return 'Horde API route unreachable this turn — parked';
    case 'horde-queue':
    case 'horde-queue-too-long': return withDetail('queue too long — skipped before submit');
    case 'parked': return 'parked after a failed attempt — skipped for this walk';
    case 'slow-cap': return withDetail('slow fallback cap reached');
    case 'slow-banned': return withDetail('slow fallback temporarily skipped');
    case 'capped':
    case 'guest-failed-parked': return withDetail(reason === 'capped' ? 'capped — resets 00:00 UTC' : 'guest route parked after a failed attempt');
    default: return detail || 'skipped for this walk';
  }
}

/**
 * Record one piece of side work: work done that is not part of the
 * user's task deliverables, with why it was done. Slice C (drift
 * detection) feeds this; the report lists it separately so side work
 * never reads as task progress. Mutates `sideWork`.
 */
export function recordReportSideWork(sideWork, what, why = '') {
  if (!Array.isArray(sideWork)) return sideWork;
  const item = reportLine(what, 200);
  if (!item) return sideWork;
  sideWork.push({ what: item, why: reportLine(why, 200) });
  return sideWork;
}

/**
 * Side-work entries from recorded metrics, tolerating the shapes a
 * drift slice may record: metrics.sideWork / reportSideWork /
 * driftSideWork, entries as strings or { what|text|title, why|reason }.
 */
export function reportSideWork(metrics = {}) {
  const raw = metrics.sideWork || metrics.reportSideWork || metrics.driftSideWork || [];
  if (!Array.isArray(raw)) return [];
  return raw.map((entry) => {
    if (typeof entry === 'string') return { what: reportLine(entry, 200), why: '' };
    if (!entry || typeof entry !== 'object') return null;
    return {
      what: reportLine(entry.what || entry.text || entry.title || entry.work || '', 200),
      why: reportLine(entry.why || entry.reason || '', 200),
    };
  }).filter((entry) => entry && entry.what);
}

/** The original task in one plain line, for the top of the report. */
export function reportGoalLine(prompt) {
  const text = String(prompt ?? '').trim();
  if (!text) return '(prompt not recorded)';
  const firstLine = text.split('\n').map((l) => l.trim()).find(Boolean) || text;
  const sentence = firstLine.length > 160
    ? (firstLine.match(/^[^.!?]{20,160}[.!?]/)?.[0] || firstLine.slice(0, 157).trimEnd() + '…')
    : firstLine;
  return reportLine(sentence, 200);
}

const CHECK_WORD = {
  passed: 'passed',
  failed: 'FAILED',
  timed_out: 'timed out',
  runner_error: 'could not run to completion',
  stale: 'check pending — it passed, then an edit landed after it, so the pass covered the old files',
};

const FILE_WORD = {
  created: 'created',
  wrote: 'wrote',
  edited: 'edited',
  moved: 'moved',
  deleted: 'deleted',
  changed: 'changed',
};

/**
 * Is there a task to report? A plain chat answer with no tools, no
 * files, no checks and no plan is its own story; everything else —
 * including a file-only task and a provider-dead stop — gets the
 * full report.
 */
export function hasTaskReport(metrics = {}) {
  // Plain chat prints no task report (live battery 2026-12-18 case
  // 1: a one-word chat prompt got the full Done/verified report).
  if (metrics.plainChat) return false;
  const steps = Array.isArray(metrics.reportSteps) ? metrics.reportSteps : [];
  if (steps.length) return true;
  if (taskSummaryLines(metrics).length > 0) return true;
  // Every non-chat ending gets the full total (J 2026-12-18: errors
  // showed just a file it made). Provider death, outage, stall or
  // abort before the first tool call used to skip the report
  // entirely because no steps/files/checks existed yet.
  const outcome = turnOutcome(metrics);
  if (outcome.status === 'answered' || outcome.status === 'awaiting_input') return false;
  return Boolean(
    String(metrics.reportPrompt ?? '').trim() ||
    (Array.isArray(metrics.reportRoutes) && metrics.reportRoutes.length) ||
    (Array.isArray(metrics.providerFailures) && metrics.providerFailures.length) ||
    metrics.completionCalls > 0 ||
    metrics.reportError,
  );
}

/** Plain error facts recorded for the report, deduped, capped. */
export function reportErrors(metrics = {}) {
  const raw = [
    ...(Array.isArray(metrics.reportErrors) ? metrics.reportErrors : []),
    ...(Array.isArray(metrics.providerFailures) ? metrics.providerFailures : []),
    ...(metrics.providerFailureLine ? [metrics.providerFailureLine] : []),
    ...(metrics.reportError ? [metrics.reportError] : []),
  ];
  const seen = new Set();
  const out = [];
  for (const entry of raw) {
    const line = reportLine(
      typeof entry === 'string' ? entry : entry?.message || entry?.reason || '', 240);
    if (!line || seen.has(line)) continue;
    seen.add(line);
    out.push(line);
    if (out.length >= 12) break;
  }
  return out;
}

/**
 * The full report text. `metrics` carries the recorded facts:
 * reportPrompt (verbatim), reportSteps, reportRoutes,
 * reportStartedAt, summaryFiles (optionally enriched with `lines`),
 * summaryChecks, summaryPlan, plus the usual outcome fields.
 */
export function workspaceFilesSnapshot(root) {
  if (!root) return [];
  const out = [];
  const skip = new Set(['.git', 'node_modules', '.termux-code']);
  const walk = (dir, relBase) => {
    let entries = [];
    try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
      if (skip.has(entry.name)) continue;
      const full = path.join(dir, entry.name);
      const rel = relBase ? `${relBase}/${entry.name}` : entry.name;
      if (entry.isDirectory()) { walk(full, rel); continue; }
      if (!entry.isFile()) continue;
      try {
        const st = statSync(full);
        if (st.size > 2_000_000) { out.push({ path: rel, action: 'changed', detail: `${st.size} bytes` }); continue; }
        const text = readFileSync(full, 'utf8');
        const lines = text === '' ? 0 : text.split('\n').length - (text.endsWith('\n') ? 1 : 0);
        out.push({ path: rel, action: 'changed', lines });
      } catch { /* unreadable */ }
    }
  };
  walk(root, '');
  return out.sort((a, b) => a.path.localeCompare(b.path));
}

export function taskReportText(metrics = {}, { verifyCommand = null, reportPath = null, root = null, now = Date.now() } = {}) {
  const outcome = turnOutcome(metrics);
  const cs = completionState(metrics);
  const realTx = deriveRealTxState({ prompt: metrics.reportPrompt || '', metrics });
  const realTxLine = realTx.required ? realTxReportLine(realTx) : null;
  const title = taskSummaryTitle(metrics);
  const steps = Array.isArray(metrics.reportSteps) ? metrics.reportSteps : [];
  const routes = Array.isArray(metrics.reportRoutes) ? metrics.reportRoutes : [];
  let files = Array.isArray(metrics.summaryFiles) ? [...metrics.summaryFiles] : [];
  if (!files.length) files = workspaceFilesSnapshot(root || metrics.root || null);
  if (files.length && !(Array.isArray(metrics.summaryFiles) && metrics.summaryFiles.length)) {
    metrics = { ...metrics, summaryFiles: files };
  }
  const checks = Array.isArray(metrics.summaryChecks) ? metrics.summaryChecks : [];
  const plan = (Array.isArray(metrics.summaryPlan) ? metrics.summaryPlan : [])
    .filter((s) => s && String(s.text ?? '').trim());
  const elapsedMs = Number.isFinite(metrics.reportStartedAt)
    ? Math.max(0, now - metrics.reportStartedAt) : null;

  const out = [];
  out.push(`# Full task report (${title})`);
  out.push('');
  out.push(`Goal: ${reportGoalLine(redactAllSecrets(metrics.reportPrompt))}`);
  out.push('');
  // The total, up top (J 2026-12-18): not just a file it made.
  const totalLines = files.reduce((n, f) => n + (Number.isFinite(f.lines) ? f.lines : 0), 0);
  const checksPassed = checks.filter((c) => c.status === 'passed').length;
  const checksFailed = checks.filter((c) => c.status === 'failed').length;
  const planDone = plan.filter((s) => s.done && !s.blocked).length;
  out.push('## Total');
  out.push('');
  out.push(`- Outcome: ${outcome.label}`);
  out.push(`- Route configured: ${routes.length ? routes.map((r) => r.route || `${r.provider}/${r.id}`).join(', ') : (metrics.routesUsed?.length ? metrics.routesUsed.map((r) => `${r.provider}/${r.id}`).join(', ') : 'catalogue/config only; this does not prove route health or inference success')}`);
  out.push(`- Route health: ${metrics.routeHealthSummary ? reportLine(metrics.routeHealthSummary, 200) : 'not probed this run (separate from route configured and inference success)'}`);
  out.push(`- Inference success: ${metrics.inferenceSuccess?.route ? `usable reply received via ${reportLine(metrics.inferenceSuccess.route, 100)} — task completion is separate` : 'no usable inference recorded this run'}`);
  out.push(`- Task complete: ${cs.state} (from the independent check state, separate from route health and inference success)`);
  out.push(`- ${completionLine(metrics)}`);
  if (realTxLine) out.push(`- ${realTxLine}`);
  out.push(`- Files: ${files.length} changed${totalLines ? `, ${totalLines} lines in them now` : ''}`);
  out.push(`- Checks: ${checks.length} run, ${checksPassed} passed, ${checksFailed} failed`);
  if (Number(metrics.inLoopTestRuns) > 0) out.push(`- In-loop tests: ${Number(metrics.inLoopTestRuns)} run, ${Number(metrics.inLoopTestFailures) || 0} failing`);
  out.push(`- Steps: ${steps.length} tool calls, ${metrics.completionCalls ?? 0} model calls`);
  if (plan.length) out.push(`- Plan: ${planDone}/${plan.length} done`);
  if (metrics.planTruncated?.total) {
    out.push(`- Plan truncated: showing ${Math.min(Number(metrics.planTruncated.kept) || plan.length, plan.length)} of ${metrics.planTruncated.total} steps; ${Math.max(0, Number(metrics.planTruncated.total) - (Number(metrics.planTruncated.kept) || plan.length))} step(s) over the shared plan cap were not recorded.`);
  }
  if (metrics.runLimits) {
    const r = metrics.runLimits;
    out.push(`- Run limits: at most ${r.maxSlices} time slices and ${formatElapsed(r.maxTotalWallMs)} (${r.maxTotalWallMs} ms) total wall time; auto-continue cap ${r.cap}, hard ceiling ${r.hardCap}; used ${r.slices} slice(s), ${formatElapsed(r.elapsedMs)}${r.stop ? ` · stopped: ${reportLine(r.stop, 220)}` : ''}`);
  }
  out.push(`- Errors: ${reportErrors(metrics).length}`);
  out.push('');
  for (const line of taskSummaryLines(metrics, { verifyCommand })) out.push(line);
  // Done / Not done yet / Next, always explicit (J 2026-12-17): the
  // report used to say what was done and never what was not.
  out.push('');
  for (const line of doneNotDoneLines(metrics, { verifyCommand })) out.push(line);
  out.push('');
  out.push(`Time: ${elapsedMs === null ? 'not recorded' : formatElapsed(elapsedMs)} · ` +
    `Steps: ${steps.length} tool call${steps.length === 1 ? '' : 's'} · ` +
    `Model calls: ${metrics.completionCalls ?? 0}`);
  if (metrics.swarmTiming) {
    const t = metrics.swarmTiming;
    const sec = (v) => (Number.isFinite(Number(v)) ? `${(Number(v) / 1000).toFixed(1)}s` : 'n/a');
    out.push(`Provider wait: ${sec(t.providerWaitMs)} · app: ${sec(t.appMs)} · elapsed: ${sec(t.elapsedMs)} · ` +
      `route calls: ${t.routeCalls ?? 0} (wasted: ${t.wastedCalls ?? 0}) · first action: ${t.firstActionMs === null ? 'n/a' : sec(t.firstActionMs)} · ` +
      `interruptions: ${t.interruptions ?? 0} · false success: ${t.falseSuccess ?? 0}`);
    const ph = t.phaseMs || {};
    const routeBits = Object.entries(t.routeMs || {}).map(([r, ms]) => `${r}=${sec(ms)}`).join(', ');
    out.push(`Phase timing: queue ${sec(ph.queueMs || 0)} · stream ${sec(ph.streamMs || 0)} · tool ${sec(ph.toolMs || 0)} · finish gate ${sec(ph.finishGateMs || 0)} · retry sleep ${sec(ph.retrySleepMs || 0)}${routeBits ? ` · routes: ${routeBits}` : ''}`);
  }

  if (Array.isArray(metrics.buildReportLines) && metrics.buildReportLines.length) {
    out.push('');
    out.push('## Build verification');
    out.push('');
    for (const line of metrics.buildReportLines) out.push(`- ${reportLine(line, 400)}`);
  }

  out.push('');
  out.push('## Your prompt (verbatim)');
  out.push('');
  // Verbatim, however long: never truncated, never wrapped by us.
  // Verbatim except secret values: case 9 leaked the value here and
  // into last-report.md. Scrubbed on render, whatever upstream did.
  out.push(redactAllSecrets(String(metrics.reportPrompt ?? '(prompt not recorded)')));

  out.push('');
  out.push('## Plan (final state)');
  out.push('');
  if (!plan.length) out.push('No plan was recorded for this task.');
  for (const item of plan) {
    const mark = item.blocked ? 'blocked' : item.done ? 'x' : ' ';
    out.push(`- [${mark}] ${reportLine(item.text, 300)}`);
  }

  out.push('');
  out.push(`## Every step the AI took (${steps.length})`);
  out.push('');
  if (!steps.length) out.push('No tool calls ran this turn.');
  steps.forEach((step, i) => {
    out.push(`${i + 1}. ${step.tool}${step.target ? ` — ${step.target}` : ''} — ${step.result}`);
  });

  out.push('');
  out.push('## Files created / changed / deleted');
  out.push('');
  if (!files.length) out.push('No files changed.');
  for (const file of files) {
    const lines = Number.isFinite(file.lines)
      ? `${file.lines} line${file.lines === 1 ? '' : 's'} now`
      : file.detail || '';
    out.push(`- ${FILE_WORD[file.action] || 'changed'}: ${file.path}${lines ? ` (${lines})` : ''}`);
  }

  out.push('');
  out.push('## Side work (not part of your task)');
  out.push('');
  const sideWork = reportSideWork(metrics);
  if (!sideWork.length) out.push('None recorded. Everything above was for your task.');
  for (const entry of sideWork) {
    out.push(`- ${entry.what}${entry.why ? ` — why: ${entry.why}` : ''}`);
  }

  out.push('');
  out.push('## Checks run (exact command + result)');
  out.push('');
  if (!checks.length) {
    out.push(verifyCommand
      ? `None run. The check for this work is: ${reportLine(verifyCommand, 200)}`
      : 'None run, and no check command was found for this work.');
  }
  for (const check of checks) {
    out.push(`- ${check.command} — ${CHECK_WORD[check.status] || check.status}`);
  }

  out.push('');
  out.push('## In-loop checks');
  out.push('');
  const loopChecks = Array.isArray(metrics.inLoopChecks) ? metrics.inLoopChecks : [];
  if (!loopChecks.length) out.push('None recorded.');
  for (const c of loopChecks) {
    if (!c) continue;
    const syn = c.syntaxOk ? 'syntax ok' : `syntax error${c.syntaxError ? `: ${reportLine(c.syntaxError, 160)}` : ''}`;
    const tests = c.tests
      ? `${Number(c.tests.tests) || 0} tests, ${Number(c.tests.pass) || 0} pass, ${Number(c.tests.fail) || 0} fail`
      : 'not run';
    out.push(`- step ${c.step ?? '?'}: ${c.file || 'file'} — ${syn}; tests: ${tests}`);
  }

  out.push('');
  out.push('## Provider routes');
  out.push('');
  if (!routes.length) out.push('No provider route was recorded (no model call completed).');
  // Aggregate per model: one line per model with used/failed/skipped/parked
  // counts, so a long walk that alternated facts stays readable.
  const byRoute = new Map();
  for (const r of routes) {
    if (!r || !r.route) continue;
    let entry = byRoute.get(r.route);
    if (!entry) {
      entry = { route: r.route, total: 0, counts: new Map(), reasons: [] };
      byRoute.set(r.route, entry);
    }
    const count = Math.max(1, Number(r.count) || 1);
    entry.total += count;
    entry.counts.set(r.status, (entry.counts.get(r.status) || 0) + count);
    if (r.reason && !entry.reasons.includes(r.reason)) entry.reasons.push(r.reason);
  }
  for (const entry of byRoute.values()) {
    if (entry.total === 1) {
      const only = entry.counts.keys().next().value;
      out.push(`- ${entry.route} — ${only}${entry.reasons[0] ? `: ${entry.reasons[0]}` : ''}`);
      continue;
    }
    const parts = [...entry.counts.entries()].map(([status, count]) => `${status} x${count}`);
    out.push(`- ${entry.route} — ${parts.join(', ')}${entry.reasons.length ? `: ${entry.reasons.join('; ')}` : ''}`);
  }
  const failures = (Array.isArray(metrics.providerFailures) ? metrics.providerFailures : [])
    .map((f) => reportLine(f, 160)).filter(Boolean);
  if (failures.length && !routes.some((r) => r.status === 'failed' || r.status === 'parked')) {
    for (const failure of failures) out.push(`- failed: ${failure}`);
  }
  out.push(`- ${capacityTodayLine()}`);

  // Wealth proof (J 2026-12-17, tightened 2026-12-19): only render
  // when real or paper evidence was actually recorded. A money task
  // with no live chain/API evidence must NOT print an unverified
  // "Real: $0" claim or block the build; mock/fixture/paper stays
  // under Paper/sim, separate from real balances.
  if ((Array.isArray(metrics.wealthEvidence) && metrics.wealthEvidence.length) ||
      (Array.isArray(metrics.paperEvidence) && metrics.paperEvidence.length) ||
      (Array.isArray(metrics.mockEvidence) && metrics.mockEvidence.length)) {
    out.push('');
    const paperAndMock = [
      ...(Array.isArray(metrics.paperEvidence) ? metrics.paperEvidence : []),
      ...(Array.isArray(metrics.mockEvidence) ? metrics.mockEvidence : []).map((e) => ({
        ...e,
        kind: 'mock/fixture',
        note: [e?.kind ? `source kind ${e.kind}` : '', e?.note, 'local mock/fixture check — not a real chain or balance read'].filter(Boolean).join(' — '),
      })),
    ];
    for (const line of wealthReportLines({
      realEvidence: metrics.wealthEvidence || [],
      paperEvidence: paperAndMock,
    })) out.push(line);
  }

  out.push('');
  out.push('## Errors (plain words)');
  out.push('');
  const errors = reportErrors(metrics);
  const runErr = metrics.runErrors;
  if (runErr && Number.isFinite(Number(runErr.total))) {
    out.push(`${formatRunErrorSummary(runErr).split('\n').join(' ')}`);
    if (runErr.fixedMessages?.length) out.push(`- fixed by retry: ${runErr.fixedMessages.slice(0, 5).map((m) => reportLine(m, 500)).join('; ')}`);
    if (runErr.openMessages?.length) {
      for (const entry of runErr.openMessages) {
        const text = reportLine(entry?.problem || entry?.message || entry, 800);
        const count = Math.max(1, Number(entry?.count) || 1);
        out.push(`- still open: ${text}${count > 1 ? ` (seen ${count} times)` : ''}`);
      }
    }
  }
  if (!errors.length && !(runErr && Number(runErr.total) > 0)) out.push('None recorded.');
  for (const error of errors) out.push(`- ${error}`);
  if (errors.length && cs.state !== 'verified') {
    out.push(`Next step: ${unverifiedDetail(metrics, { verifyCommand })?.next || 'type /resume to pick it up'}.`);
  }

  const testedEvidence = metrics.requestSelfCheck?.tested || metrics.tested || [];
  const assumedEvidence = metrics.requestSelfCheck?.assumed || metrics.assumed || [];
  if (testedEvidence.length || assumedEvidence.length) {
    out.push('');
    out.push('## Tested vs assumed');
    out.push('');
    out.push('Tested by a command, test or page:');
    if (!testedEvidence.length) out.push('- none');
    for (const item of testedEvidence.slice(0, 12)) out.push(`- ${reportLine(item, 220)}`);
    out.push('');
    out.push('Assumed (not tested):');
    if (!assumedEvidence.length) out.push('- none');
    for (const item of assumedEvidence.slice(0, 12)) out.push(`- ${reportLine(item, 220)}`);
  }

  out.push('');
  out.push('## Verified vs remains');
  out.push('');
  const passed = checks.filter((c) => c.status === 'passed');
  if (cs.state === 'verified') {
    out.push(`Verified: ${passed.length
      ? passed.map((c) => `${c.command} passed`).join('; ')
      : 'a project check passed after the last edit'}.`);
  } else if (cs.state === 'blocked') {
    out.push(`Blocked — waiting on user input: ${cs.reason}.`);
  } else if (cs.state === 'not_started') {
    out.push('Not started — no work ran.');
  } else if (passed.length) {
    out.push(`Partly verified: ${passed.map((c) => `${c.command} passed`).join('; ')} — but the run is partial (see unmet requirements below).`);
  } else {
    out.push('No check passed after the last edit yet.');
  }
  const unverified = unverifiedDetail(metrics, { verifyCommand });
  if (unverified) {
    out.push(`Check pending — check: ${unverified.check}. Why: ${unverified.reason}. Next: ${unverified.next}.`);
  }
  const open = plan.filter((s) => !s.done);
  if (open.length && cs.state !== 'verified') {
    out.push(`Remains open in the plan: ${open.map((s) => reportLine(s.text, 160)).join('; ')}`);
  }
  if (cs.state !== 'verified' && cs.state !== 'blocked' && cs.state !== 'not_started') {
    const remaining = (Array.isArray(metrics.remainingDeliverables) ? metrics.remainingDeliverables : [])
      .map((d) => reportLine(d, 240)).filter(Boolean);
    out.push(`Remaining deliverables: ${remaining.length
      ? remaining.join('; ')
      : open.length
        ? open.map((s) => reportLine(s.text, 160)).join('; ')
        : 'the deliverables in your prompt above were not confirmed complete — the plan may read done, but the turn ended before completion was verified'}.`);
    out.push(`Next step: ${unverified?.next || metrics.verifyBlocker?.next || 'type /resume to pick it up'}.`);
  }
  if (realTxLine) out.push(`${realTxLine}.`);
  if (metrics.hordePause || (metrics.providerAttemptDetails || []).some((l) => /IP access block/i.test(l))) out.push('Horde blocked access from this connection. Other Horde models were skipped.');
  if (metrics.hordePauseRecovery) out.push(metrics.hordePauseRecovery);
  else if ((metrics.providerAttemptDetails || []).some((l) => /IP access block/i.test(l))) out.push('I saved the work. Type /resume when a free route is available.');
  out.push('');
  out.push('## Verdict');
  out.push('');
  out.push(taskVerdict(metrics, { verifyCommand }));
  if (reportPath) {
    out.push('');
    out.push(`Saved to ${reportPath} — /report reprints this.`);
  }
  // Final scrub of the whole rendered report (case 9): prompt, goal,
  // steps, errors, remaining — no detected secret value prints or
  // lands in last-report.md, whatever upstream recorded.
  return redactAllSecrets(out.join('\n'));
}
