#!/usr/bin/env node
/**
 * Run the four money workflow cases live on the real configured default route.
 *
 * No `-m` model override, no scripted gateway, no stub and no fixture: the
 * real CLI child calls the real provider pool with the prompt data and the
 * independent Python Decimal check decides each pass. Records provider/model,
 * turns, time and the deciding check per case.
 *
 *   node benchmarks/run-money-live.mjs
 *   node benchmarks/run-money-live.mjs --case 26 --timeout 180 --keep
 *   node benchmarks/run-money-live.mjs --report benchmarks/money-workflows-report.md
 */
import { execFileSync } from 'node:child_process';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadLiveSuite } from './live-suites.mjs';
import { makeLiveExecutor } from '../lib/bench-live.mjs';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const MONEY_IDS = [26, 27, 28, 29];

function parseArgs(argv) {
  const opts = {
    report: path.join(ROOT, 'benchmarks', 'money-workflows-report.md'),
    json: null, cases: [], timeoutSec: 900, maxTurns: 12, keep: false, merge: [],
  };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    const next = () => {
      const v = argv[++i];
      if (v === undefined) throw new Error(`${a} needs a value`);
      return v;
    };
    if (a === '--report') opts.report = path.resolve(next());
    else if (a === '--json') opts.json = path.resolve(next());
    else if (a === '--merge') opts.merge.push(...String(next()).split(',').map((f) => path.resolve(f.trim())));
    else if (a === '--case') opts.cases.push(...String(next()).split(',').map((n) => Number(n.trim())));
    else if (a === '--timeout') opts.timeoutSec = Math.max(5, Number(next()) || 900);
    else if (a === '--max-turns') opts.maxTurns = Math.max(1, Number(next()) || 12);
    else if (a === '--keep') opts.keep = true;
    else if (a === '-h' || a === '--help') {
      console.log('usage: node benchmarks/run-money-live.mjs [--case 26,27,28,29] [--timeout 900] [--max-turns 12] [--keep] [--report file.md] [--json file.json] [--merge a.json,b.json]');
      process.exit(0);
    } else throw new Error(`unknown option ${a}`);
  }
  return opts;
}

function mdEscape(s) {
  return String(s ?? '').replace(/\|/g, '\\|').replace(/\r?\n/g, ' ').trim();
}

function seconds(ms) {
  return `${(Number(ms || 0) / 1000).toFixed(1)}s`;
}

function gitHead() {
  try { return execFileSync('git', ['rev-parse', 'HEAD'], { cwd: ROOT, encoding: 'utf8' }).trim(); } catch { return 'unknown'; }
}

function reportMarkdown({ rows, startedAt, baseCommit, opts }) {
  const passed = rows.filter((r) => r.status === 'pass').length;
  const errors = rows.filter((r) => r.status === 'error').length;
  const fails = rows.filter((r) => r.status === 'fail').length;
  const lines = [
    '# termux-code — live money workflows',
    '',
    `- Run: ${startedAt}`,
    `- Base commit: \`${baseCommit}\``,
    '- Mode: **live** — real CLI, real configured default route (no `-m` override), real models; no scripted gateway, stubs or fixtures',
    `- Timeout: ${opts.timeoutSec}s per case · max turns: ${opts.maxTurns} per case`,
    `- Node: ${process.version} on ${process.platform}/${process.arch}`,
    `- Score: **${passed}/${rows.length}** (fail ${fails}, error ${errors})`,
    '',
    '| # | Case | Result | Provider / model | Turns | Time | Deciding check / blocker |',
    '|---:|---|---|---|---:|---:|---|',
  ];
  for (const r of rows) {
    const route = [r.provider, r.model].filter(Boolean).join(' / ') || 'not recorded';
    lines.push(`| ${r.id} | ${mdEscape(r.name)} | ${String(r.status || 'error').toUpperCase()} | ${mdEscape(route)} | ${r.turns ?? '—'} | ${seconds(r.elapsedMs)} | ${mdEscape(r.reason || r.evidence || '')} |`);
  }
  lines.push('');
  lines.push('A pass is decided only by the independent check: every expected figure is recomputed with Python `decimal.Decimal` (exact decimal, half-up rounding) and compared to the last digit, and the report must list its input values and provenance. The model\'s own prose is never evidence.');
  lines.push('');
  lines.push('## Case details');
  for (const r of rows) {
    lines.push('');
    lines.push(`### ${r.id}. ${r.name} — ${String(r.status || 'error').toUpperCase()}`);
    lines.push('');
    const route = [r.provider, r.model].filter(Boolean).join(' / ') || 'not recorded';
    lines.push(`- Route: ${route}${r.jobId ? ` · job_id=${r.jobId}` : ''}`);
    lines.push(`- Turns: ${r.turns ?? '—'} · time: ${seconds(r.elapsedMs)} · exit: ${r.exit ?? '—'}`);
    lines.push(`- Check / blocker: ${r.reason || r.evidence || 'no reason recorded'}`);
    if (r.evidence && r.reason && r.evidence !== r.reason) lines.push(`- Evidence: ${mdEscape(r.evidence)}`);
    if (Array.isArray(r.tools) && r.tools.length) lines.push(`- Tools: ${r.tools.join(', ')}`);
    if (r.status !== 'pass' && r.answer) {
      lines.push('- Answer tail:');
      lines.push('');
      lines.push('```');
      lines.push(String(r.answer).slice(-1200));
      lines.push('```');
    }
  }
  lines.push('');
  return lines.join('\n');
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.merge.length) {
    const sets = await Promise.all(opts.merge.map(async (f) => JSON.parse(await fs.readFile(f, 'utf8'))));
    const rows = sets.flatMap((s) => s.rows || [])
      .filter((r, i, a) => a.findIndex((x) => Number(x.id) === Number(r.id)) === i)
      .sort((a, b) => Number(a.id) - Number(b.id));
    if (!rows.length) throw new Error('merge: no rows in ' + opts.merge.join(', '));
    const startedAt = sets.map((s) => s.startedAt).filter(Boolean).sort()[0] || new Date().toISOString();
    const baseCommit = sets.find((s) => s.baseCommit)?.baseCommit || gitHead();
    const timeoutSec = Math.max(...sets.map((s) => Number(s.options?.timeoutSec) || 0)) || opts.timeoutSec;
    const maxTurns = Math.max(...sets.map((s) => Number(s.options?.maxTurns) || 0)) || opts.maxTurns;
    const markdown = reportMarkdown({ rows, startedAt, baseCommit, opts: { ...opts, timeoutSec, maxTurns } });
    await fs.writeFile(opts.report, markdown, 'utf8');
    if (opts.json) await fs.writeFile(opts.json, JSON.stringify({ startedAt, baseCommit, options: { ...opts, timeoutSec, maxTurns }, rows }, null, 2) + '\n', 'utf8');
    const passed = rows.filter((r) => r.status === 'pass').length;
    process.stderr.write(`merged ${rows.length} row(s); score ${passed}/${rows.length}; report: ${opts.report}\n`);
    process.exitCode = passed === rows.length ? 0 : 1;
    return;
  }
  const all = await loadLiveSuite('25');
  const wanted = opts.cases.length ? new Set(opts.cases) : new Set(MONEY_IDS);
  const tasks = all.filter((t) => wanted.has(Number(t.id)));
  if (!tasks.length) throw new Error('no money cases selected');
  const execute = await makeLiveExecutor({
    suite: '25', model: null, maxTurns: opts.maxTurns, keep: opts.keep, timeoutSec: opts.timeoutSec,
  });
  const startedAt = new Date().toISOString();
  const baseCommit = gitHead();
  const rows = [];
  process.stderr.write(`money live: ${tasks.length} case(s), default route, timeout ${opts.timeoutSec}s, max ${opts.maxTurns} turns\n`);
  for (const task of tasks) {
    process.stderr.write(`[${task.id}] ${task.name} ...\n`);
    const started = Date.now();
    let row;
    try {
      const out = await execute(task, { maxTurns: opts.maxTurns });
      row = {
        id: task.id, name: task.name || task.id,
        status: out.status || 'error',
        reason: out.reason || '',
        evidence: out.evidence || '',
        model: out.model || null,
        provider: out.provider || null,
        jobId: out.jobId || null,
        turns: out.turns ?? null,
        elapsedMs: out.elapsedMs ?? Date.now() - started,
        exit: out.exit ?? null,
        tools: Array.isArray(out.tools) ? out.tools : [],
        answer: out.answer || '',
        logTail: out.logTail || '',
      };
    } catch (err) {
      row = {
        id: task.id, name: task.name || task.id, status: 'error',
        reason: `runner error: ${String(err?.message || err).slice(0, 400)}`,
        evidence: '', model: null, provider: null, jobId: null, turns: null,
        elapsedMs: Date.now() - started, exit: null, tools: [], answer: '', logTail: '',
      };
    }
    rows.push(row);
    process.stderr.write(`  ${String(row.status).toUpperCase()} ${seconds(row.elapsedMs)} turns=${row.turns ?? '—'} model=${row.model || '—'} :: ${row.reason || ''}\n`);
  }
  const passed = rows.filter((r) => r.status === 'pass').length;
  const markdown = reportMarkdown({ rows, startedAt, baseCommit, opts });
  await fs.writeFile(opts.report, markdown, 'utf8');
  process.stderr.write(`score ${passed}/${rows.length}; report: ${opts.report}\n`);
  if (opts.json) await fs.writeFile(opts.json, JSON.stringify({ startedAt, baseCommit, options: opts, rows }, null, 2) + '\n', 'utf8');
  process.exitCode = passed === rows.length ? 0 : 1;
}

main().catch((err) => {
  console.error('run-money-live: ' + (err?.stack || err));
  process.exitCode = 2;
});
