#!/usr/bin/env node
import { open } from 'node:fs/promises';
import { constants } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';

const MAX_BYTES = 2 * 1024 * 1024;
const labels = {
  verified: 'Verified end to end', fixture_pass: 'Fixture checks passed',
  deadline: 'Harness deadline', provider_error: 'Provider error', tool_protocol_error: 'Tool format error',
  blocked: 'Blocked', partial: 'Partial evidence', failed: 'Failed checks',
  unfinished: 'Started, no result', not_run: 'Not run',
};
const signalLabels = {
  empty_reply: 'empty model reply', tool_protocol: 'malformed tool request',
  approval_denied: 'approval denied', provider_queue: 'provider queue timeout',
};
const modes = new Set(['live', 'controlled', 'offline']);
const isRecord = x => x !== null && typeof x === 'object' && !Array.isArray(x);
const has = (x, key) => Object.hasOwn(x, key);
const safeText = (s, max = 160) => String(s ?? '').replace(/[\p{Cc}\p{Cf}]/gu, ' ').slice(0, max);
const textCell = s => safeText(s, 400).replace(/[&<>"'`|\\*_#\[\]()]/g, x => '&#' + x.charCodeAt(0) + ';');
const count = n => Number.isSafeInteger(n) && n >= 0 ? n : null;

export function parseManifest(value) {
  if (!isRecord(value) || typeof value.suite !== 'string' || !value.suite || !Array.isArray(value.cases) || !value.cases.length) {
    throw new Error('Expected a prompt catalog with a suite and nonempty cases.');
  }
  const ids = new Set();
  for (const c of value.cases) {
    if (!isRecord(c) || count(c.id) === null || c.id === 0 || ids.has(c.id) ||
        !['name', 'prompt', 'acceptance'].every(k => typeof c[k] === 'string' && c[k].trim())) {
      throw new Error('Catalog needs unique positive case IDs, names, prompts, and acceptance criteria.');
    }
    ids.add(c.id);
  }
  return value;
}

export function parseRun(raw, catalog) {
  const list = raw.split(/\r?\n/).flatMap((line, index) => {
    if (!line.trim()) return [];
    try {
      const obj = JSON.parse(line);
      if (!isRecord(obj)) throw new Error();
      return [obj];
    } catch {
      throw new Error('Invalid JSONL record on line ' + (index + 1) + '.');
    }
  });
  const [header, ...events] = list;
  if (header?.stage !== 'suite' || header.suite !== catalog.suite || !modes.has(header.mode)) {
    throw new Error('Run must start with a suite record matching the catalog and an explicit mode (live, controlled, or offline).');
  }
  if (header.profile !== undefined &&
      (typeof header.profile !== 'string' || !/^[a-z0-9][a-z0-9._-]{0,63}$/.test(header.profile))) {
    throw new Error('Run profile must be a lowercase identifier of 1 to 64 characters.');
  }
  const known = new Set(catalog.cases.map(x => x.id));
  const started = new Set(), results = new Map();
  let finished = false;
  for (const e of events) {
    if (finished) throw new Error('Unexpected event after run completed.');
    if (e.stage === 'complete') { finished = true; continue; }
    if (e.stage === 'stop') continue;
    if (!known.has(e.id)) throw new Error('Unknown case ID in run.');
    if (e.stage === 'start' && !started.has(e.id)) started.add(e.id);
    else if (e.stage === 'result' && started.has(e.id) && !results.has(e.id)) results.set(e.id, e);
    else throw new Error('Unexpected or duplicate event for case ' + e.id + '.');
  }
  return { header, started, results, finished };
}

function assess(r, started, mode) {
  if (!r) return started ? 'unfinished' : 'not_run';
  if (r.deadline === true) return 'deadline';
  if (r.reason === 'provider_error' || r.reason === 'model_not_found') return 'provider_error';
  if (r.reason === 'tool_protocol_error') return 'tool_protocol_error';
  if (['task_blocked', 'verification_declined', 'verification_runner_error', 'resume_unverified'].includes(r.reason)) return 'blocked';
  // A passing rubric is not an end-to-end test. End-to-end is opt-in from a
  // trusted benchmark verifier, never a claim inferred from answer text.
  if (r.checked === true && r.pass === false) return 'failed';
  if (mode === 'offline' && r.verification === 'local_cli' &&
      r.pass === true && r.checked === true && r.exit === 0) return 'fixture_pass';
  const evidence = r.pass === true && r.checked === true && r.exit === 0 && (count(r.tools) ?? 0) > 0;
  if (evidence) return mode === 'live' && r.verification === 'end_to_end' ? 'verified' : 'fixture_pass';
  return (count(r.tools) ?? 0) > 0 || r.checked === true ? 'partial' : 'failed';
}

export function buildScorecard(catalog, inputs) {
  const runs = inputs.map(({header,started,results,finished})=>{
    const rows = catalog.cases.map(c=>{
      const r = results.get(c.id);
      const status = assess(r,started.has(c.id),header.mode);
      const signals = Array.isArray(r?.signals)
        ? [...new Set(r.signals.filter(s=>typeof s === 'string' && has(signalLabels,s)))] : [];
      const requests = Array.isArray(r?.toolTrace) ? r.toolTrace.length : null;
      return { id:c.id, name:safeText(c.name), status, reason:safeText(r?.reason) || null,
        toolResults:count(r?.tools), toolRequests:requests, elapsedMs:count(r?.elapsedMs), signals };
    });
    const totals = Object.fromEntries(Object.keys(labels).map(k=>[k,rows.filter(row=>row.status===k).length]));
    return {mode:header.mode,source:safeText(header.source)||'Unnamed run',revision:safeText(header.revision)||null,
      revisionScope:safeText(header.revisionScope)||null,finished,attempted:started.size,totals,rows};
  });
  const byProfile = new Map();
  const noOutcome = new Set(['not_run', 'unfinished']);
  for (const [index, run] of runs.entries()) {
    // Keep the most recent result for each case. An interrupted or focused
    // rerun must not erase the last known outcome for an untouched case.
    const key = JSON.stringify([run.mode, inputs[index].header.profile ?? null]);
    const prior = byProfile.get(key) ?? new Map();
    if (inputs[index].header.profile !== undefined) run.profile = inputs[index].header.profile;
    run.changes = prior.size === 0 ? null : [];
    for (const row of run.rows) {
      if (noOutcome.has(row.status)) continue;
      const from = prior.get(row.id);
      if (from && from !== row.status) run.changes.push({id:row.id,from,to:row.status});
      prior.set(row.id, row.status);
    }
    byProfile.set(key, prior);
  }
  return {suite:safeText(catalog.suite),runs};
}

export function markdownReport(catalog, report) {
  const out = ['# Termux Code prompt scorecard', '', 'Suite: ' + textCell(report.suite), '',
    'Live verification requires actual tool results and an explicit end-to-end check. A fixture pass or a model answer alone is not a live pass.', ''];
  for (const r of report.runs) {
    out.push('## ' + textCell(r.source) + ' (' + r.mode + ')', '',
      'Attempted **' + r.attempted + '/' + r.rows.length + '** · verified **' + r.totals.verified + '** · fixture passes **' + r.totals.fixture_pass +
      '** · deadlines **' + r.totals.deadline + '** · started without result **' + r.totals.unfinished + '** · not run **' + r.totals.not_run + '**', '');
    if (r.revision) out.push('Revision: ' + textCell(r.revision) + (r.revisionScope ? ' (' + textCell(r.revisionScope) + ')' : ''), '');
    if (r.profile) out.push('Comparison profile: ' + textCell(r.profile), '');
    if (!r.finished) out.push('This run has no completion marker.', '');
    if (r.changes) out.push(r.changes.length ? 'Changes from prior comparable results: ' + r.changes
      .map(c => '#' + c.id + ' ' + labels[c.from] + ' → ' + labels[c.to]).join('; ') + '.' :
      'No outcome changes among cases with a prior comparable result.', '');
    out.push('| # | Prompt | Outcome | Observed blockers | Tool requests | Tool results | Time |',
      '| -: | --- | --- | --- | ---: | ---: | ---: |');
    for (const row of r.rows) {
      out.push('| ' + [row.id, textCell(row.name), labels[row.status],
        row.signals.map(s=>signalLabels[s]).join(', ') || '—',
        row.toolRequests ?? '—', row.toolResults ?? '—', row.elapsedMs === null ? '—' : (row.elapsedMs / 1000).toFixed(1) + ' s'].join(' | ') + ' |');
    }
    out.push('');
  }
  out.push('## Acceptance criteria', '');
  for (const c of catalog.cases) out.push(c.id + '. **' + textCell(c.name) + ':** ' + textCell(c.acceptance));
  return out.join('\n') + '\n';
}

async function readSmall(file) {
  const fh = await open(file, constants.O_RDONLY | constants.O_NONBLOCK);
  try {
    const stat = await fh.stat();
    if (!stat.isFile() || stat.size > MAX_BYTES) throw new Error('Expected a regular file of at most 2 MiB.');
    const buffer = Buffer.alloc(stat.size + 1);
    let used = 0;
    while (used < buffer.length) {
      const { bytesRead } = await fh.read(buffer, used, buffer.length - used, used);
      if (!bytesRead) break;
      used += bytesRead;
    }
    if (used !== stat.size) throw new Error('Input changed size while reading.');
    return buffer.subarray(0, used).toString('utf8');
  } finally { await fh.close(); }
}

const here = name => fileURLToPath(new URL('../benchmarks/' + name, import.meta.url));
export async function main(args = []) {
  const usage = 'Usage: node scripts/prompt-scorecard.mjs [--json] [--catalog file.json] [--run file.jsonl ...]';
  if (args.includes('--help')) return usage + '\n';
  let manifestFile = here('prompt-catalog.json'), json = false;
  const logFiles = [];
  for (let i=0; i<args.length; i++) {
    const arg = args[i];
    if (arg === '--json') json = true;
    else if (arg === '--catalog' || arg === '--run') {
      const filename = args[++i];
      if (!filename || filename.startsWith('--')) throw new Error('Missing filename after ' + arg + '.');
      if (arg === '--catalog') manifestFile = filename;
      else logFiles.push(filename);
    } else throw new Error(usage);
  }
  const catalog = parseManifest(JSON.parse(await readSmall(manifestFile)));
  const inputs = [];
  for (const filename of logFiles.length ? logFiles : [here('advanced-baseline.jsonl')]) {
    inputs.push(parseRun(await readSmall(filename),catalog));
  }
  const report = buildScorecard(catalog,inputs);
  return json ? JSON.stringify(report,null,2) + '\n' : markdownReport(catalog,report);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try { process.stdout.write(await main(process.argv.slice(2))); }
  catch (err) { console.error('prompt-scorecard: ' + safeText(err.message, 350)); process.exitCode = 2; }
}
