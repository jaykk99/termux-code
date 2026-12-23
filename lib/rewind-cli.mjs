/**
 * D7 scriptable rewind: `termux-code rewind` lists checkpoints, previews with
 * --dry-run, and applies with a checkpoint id or turn number. No prompt.
 */
import { promises as fs } from 'node:fs';
import path from 'node:path';
import {
  listCheckpoints, rewindTo, formatRewindList, formatRewindPreview,
} from './rewind.mjs';

async function readRunSession(root, runId) {
  if (!runId) return null;
  try {
    const raw = await fs.readFile(path.join(path.resolve(root), '.termux-code', 'runs', runId, 'run.json'), 'utf8');
    const record = JSON.parse(raw);
    return record?.sessionId || null;
  } catch {
    return null;
  }
}

function parseRewindArgs(args = []) {
  const out = {
    root: process.cwd(), sessionId: null, runId: null, target: null,
    dryRun: false, json: false, mode: 'both', help: false,
  };
  for (let i = 0; i < args.length; i++) {
    const arg = String(args[i]);
    if (arg === '--dry-run' || arg === '-n') out.dryRun = true;
    else if (arg === '--json') out.json = true;
    else if (arg === '--help' || arg === '-h') out.help = true;
    else if (arg === '--session' || arg === '--session-id') { out.sessionId = args[i + 1] ?? null; i += 1; }
    else if (arg.startsWith('--session=')) out.sessionId = arg.split('=').slice(1).join('=');
    else if (arg === '--run-id' || arg === '--run') { out.runId = args[i + 1] ?? null; i += 1; }
    else if (arg.startsWith('--run-id=')) out.runId = arg.split('=').slice(1).join('=');
    else if (arg.startsWith('--run=')) out.runId = arg.split('=').slice(1).join('=');
    else if (arg === '--mode') { out.mode = args[i + 1] ?? 'both'; i += 1; }
    else if (arg.startsWith('--mode=')) out.mode = arg.split('=').slice(1).join('=');
    else if (arg === '-C' || arg === '--cwd' || arg === '--root') { out.root = path.resolve(args[i + 1] ?? '.'); i += 1; }
    else if (arg.startsWith('--cwd=') || arg.startsWith('--root=')) out.root = path.resolve(arg.split('=').slice(1).join('='));
    else if (arg.startsWith('-')) { out.error = `unknown option ${arg}`; return out; }
    else if (out.target === null) out.target = arg;
  }
  return out;
}

export async function runRewindCli({
  root = process.cwd(), args = [], stdout = process.stdout,
} = {}) {
  const opts = parseRewindArgs(args);
  if (opts.error) {
    stdout.write(`termux-code: ${opts.error}\n`);
    return 2;
  }
  if (opts.help) {
    stdout.write('Usage: termux-code rewind [list] [--session <id> | --run-id <id>]\n' +
      '       termux-code rewind --dry-run [<checkpointId|turn>] [--session <id>]\n' +
      '       termux-code rewind [code|chat|both] <checkpointId|turn> [--session <id>]\n');
    return 0;
  }
  const workspace = path.resolve(root);
  const runSession = await readRunSession(workspace, opts.runId);
  const sessionId = opts.sessionId || runSession || (opts.runId ? 'no-session' : 'no-session');
  if (!['code', 'chat', 'both'].includes(opts.mode)) {
    stdout.write('termux-code: mode must be code, chat or both\n');
    return 2;
  }
  let manifests = await listCheckpoints(sessionId, { root: workspace, home: opts.home });
  if (opts.runId) {
    const scoped = manifests.filter((m) => m.runId === opts.runId);
    if (scoped.length) manifests = scoped;
  }
  if (!opts.target || opts.target === 'list') {
    if (!opts.dryRun) {
      if (opts.json) stdout.write(JSON.stringify({ sessionId, checkpoints: manifests }) + '\n');
      else if (!manifests.length) stdout.write('No rewind checkpoints for this session yet.\n');
      else stdout.write(formatRewindList(manifests).join('\n') + '\n');
      return 0;
    }
    if (!manifests.length) {
      stdout.write('No rewind checkpoints for this session yet.\n');
      return 1;
    }
    opts.target = manifests[manifests.length - 1].id;
  }
  const target = opts.target;
  // Accept the "code|chat|both" mode as a leading positional token.
  const modeToken = /^(code|chat|both)$/.exec(String(target));
  if (modeToken && !opts.target) opts.mode = modeToken[1];
  let finalTarget = target;
  if (modeToken && args.indexOf(target) === 0) {
    // `rewind code <id>`: mode then target
    opts.mode = modeToken[1];
    const rest = args.filter((a) => !String(a).startsWith('-') && a !== target);
    if (rest.length) finalTarget = rest[0];
  }
  const result = await rewindTo(sessionId, finalTarget, {
    root: workspace, mode: opts.mode, dryRun: opts.dryRun, runId: opts.runId || null,
  });
  if (!result.ok) {
    if (opts.json) stdout.write(JSON.stringify(result) + '\n');
    else stdout.write(`Rewind failed: ${result.error || result.summary || 'unknown error'}\n`);
    return 1;
  }
  if (opts.json) {
    stdout.write(JSON.stringify({
      sessionId, target: result.target, turn: result.turn, targetAt: result.targetAt,
      module: result.module, stepId: result.stepId, dryRun: result.dryRun,
      restore: result.restore, delete: result.delete, unchanged: result.unchanged,
      kept: result.kept, leftOutsideBuildState: result.leftOutsideBuildState,
      restored: result.restored, deleted: result.deleted, failed: result.failed,
      outsideEffectsWarning: result.outsideEffectsWarning,
      completionState: result.completionState, summary: result.summary,
    }) + '\n');
    return 0;
  }
  if (opts.dryRun) {
    stdout.write(formatRewindPreview(result) + '\n');
    return 0;
  }
  const lines = [
    `rewound to ${result.target} (turn ${result.turn}, module ${result.module || '-'}, step ${result.stepId || '-'})`,
    result.summary,
    ...(result.kept || []).map((k) => `kept ${k.path} — ${k.reason}`),
    ...(result.leftOutsideBuildState || []).map((p) => `left ${p} — outside build state, changed after target checkpoint`),
    `outside effects: ${result.outsideEffectsWarning}`,
    `completion state: ${result.completionState}`,
    ...(result.buildState?.next ? [`build state next: ${result.buildState.next}`] : []),
  ];
  stdout.write(lines.join('\n') + '\n');
  return 0;
}
