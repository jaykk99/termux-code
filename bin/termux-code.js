#!/usr/bin/env node
// Termux-code CLI entry point (Node 18+, zero external dependencies).

import readline from 'node:readline/promises';
import { stdin as input, stdout as output } from 'node:process';
import { formatModelsTable, getProviderStats, poolProviders, probePool, formatProbeReport, TARGET_UNCENSORED_MODEL } from '../src/providers.js';
import { formatToolsList } from '../src/tools.js';
import { createSession, loadLatestSession, forkSession, saveSession, formatLedger } from '../src/session.js';
import { runDoctor } from '../src/doctor.js';
import { runAgentTurn } from '../src/agent.js';
import { formatComposioStatus, listOpenPullRequests, mergePullRequest } from '../src/composio.js';
import { gitStatus, gitDiff, gitLog, gitBranches } from '../src/git.js';
import { buildRepoMap } from '../src/repomap.js';
import { VENICE_GUEST_DEFAULT_MODEL } from '../lib/venice-guest-models.mjs';

function formatStats() {
  const rows = getProviderStats();
  const lines = ['Provider stats (EWMA latency, cooldowns):'];
  for (const r of rows) {
    const lat = r.latencyMs == null ? 'n/a' : `${r.latencyMs} ms`;
    const cool = r.cooldownMs > 0 ? ` [cooldown ${Math.ceil(r.cooldownMs / 1000)}s]` : '';
    lines.push(`  - ${r.name}: latency ${lat}${cool}`);
  }
  return lines.join('\n');
}

function formatPool() {
  const slots = poolProviders();
  if (slots.length === 0) {
    return [
      'Guest pool: EMPTY',
      'Add up to 12 workers behind one endpoint:',
      '  export VENICE_WORKER_URLS="https://w1.workers.dev,https://w2.workers.dev,..."',
    ].join('\n');
  }
  const stats = getProviderStats();
  const lines = [
    `Venice guest pool: ${slots.length} slot(s) behind one endpoint — no API keys needed`,
    slots.length === 1 && slots[0].id === 'venice-guest'
      ? '  (single direct slot: set VENICE_WORKER_URLS to rotate across worker slots)'
      : '',
  ].filter(Boolean);
  for (const s of slots) {
    const st = stats.find((x) => x.id === s.id);
    const used = st && st.cooldownMs > 0;
    lines.push(
      `  - #${s.id.replace('venice-w', '')} ${s.baseUrl} — ${used ? `USED UP (rotates back in ${Math.ceil(st.cooldownMs / 60000)} min)` : 'available'}`
    );
  }
  lines.push('Rotation: a slot answering 401/402/403/429 is parked and the next slot takes over.');
  lines.push('Quota cooldown: ' + Math.round((Number(process.env.TERMUX_CODE_QUOTA_COOLDOWN_MS) || 6 * 60 * 60 * 1000) / 60000) + ' min (TERMUX_CODE_QUOTA_COOLDOWN_MS).');
  return lines.join('\n');
}

function parseArgs(argv) {
  const opts = {
    freeOnly: process.env.TERMUX_CODE_FREE_ONLY === '1',
    model: '',
    prompt: '',
    doctor: false,
    help: false,
    models: false,
  };

  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--free-only') opts.freeOnly = true;
    else if (a === '--doctor') opts.doctor = true;
    else if (a === '--models') opts.models = true;
    else if (a === '-h' || a === '--help') opts.help = true;
    else if (a === '--model' && argv[i + 1]) opts.model = argv[++i];
    else if ((a === '-p' || a === '--prompt') && argv[i + 1]) opts.prompt = argv[++i];
  }
  return opts;
}

function helpText() {
  return [
    'Termux-code v2.1.0',
    '',
    'Usage:',
    '  termux-code [options]',
    '',
    'Options:',
    '  --free-only           Restrict inference to keyless/free-tier routes',
    `  --model <id>          Model id (e.g. ${VENICE_GUEST_DEFAULT_MODEL})`,
    '  -p, --prompt <text>   Run one prompt and exit',
    '  --models              Show configured providers and exit',
    '  --doctor              Run environment & provider diagnostics and exit',
    '  -h, --help            Show help',
    '',
    'Slash commands inside chat:',
    '  /models [--free]      Show provider routes & keyless status',
    '  /model <id>           Switch active model',
    '  /resume               Reopen latest saved session',
    '  /fork [title]         Fork current session',
    '  /cost                 Show token usage & cost ledger',
    '  /tools [filter]       List workspace tools',
    '  /composio             Show Composio configuration status',
    '  /prs <owner/repo>     List open PRs (or /prs <owner/repo> merge <#>)',
    '  /git [status|diff|staged|log|branches]',
    '  /map                  Show the workspace map given to the model',
    '  /stats                Show provider latency and cooldown stats',
    '  /pool                 Show the guest pool slots and rotation state',
    '  /usage                Probe ready slots with a 1-token request (parked slots are skipped; --all forces all)',
    '  /doctor               Run diagnostics',
    '  /clear                Clear chat history',
    '  /help                 Show this command list',
    '  /exit                 Quit',
  ].join('\n');
}

async function main() {
  const rootDir = process.cwd();
  const opts = parseArgs(process.argv.slice(2));

  if (opts.help) {
    console.log(helpText());
    return;
  }
  if (opts.doctor) {
    console.log(runDoctor(rootDir));
    return;
  }
  if (opts.models) {
    console.log(formatModelsTable({ freeOnly: opts.freeOnly, activeModel: opts.model }));
    return;
  }

  let session = createSession({ rootDir, model: opts.model || 'auto' });

  const onEvent = (ev) => {
    if (ev.type === 'tool') {
      console.log(`  [tool] ${ev.name} ${ev.args.slice(0, 120)}`);
    } else if (ev.type === 'model') {
      console.log(`  [${ev.provider} · ${ev.model}]`);
    }
  };

  // One-shot prompt mode
  if (opts.prompt) {
    try {
      const result = await runAgentTurn({
        rootDir,
        session,
        userPrompt: opts.prompt,
        freeOnly: opts.freeOnly,
        onEvent,
      });
      console.log('\n' + result.text);
    } catch (err) {
      console.error(`\nError: ${err.message}`);
      process.exitCode = 1;
    }
    return;
  }

  // Interactive Termux REPL
  console.log('Termux-code v2.1.0 — zero-dependency coding agent');
  console.log(`Mode: Venice guest pool (no keys) | Model: ${session.model}`);
  console.log('Type /help for commands, /models to inspect routes, or /exit to quit.\n');

  const rl = readline.createInterface({ input, output });
  try {
    while (true) {
      let line;
      try {
        line = (await rl.question('termux-code> ')).trim();
      } catch {
        break;
      }
      if (!line) continue;

      if (line === '/exit' || line === '/quit') break;
      if (line === '/help') {
        console.log(helpText() + '\n');
        continue;
      }
      if (line === '/doctor') {
        console.log(runDoctor(rootDir) + '\n');
        continue;
      }
      if (line === '/models' || line === '/models --free' || line === '/free') {
        console.log(
          formatModelsTable({
            freeOnly: opts.freeOnly || line.includes('--free') || line === '/free',
            activeModel: session.model,
          }) + '\n'
        );
        continue;
      }
      if (line.startsWith('/model ')) {
        const nextModel = line.slice('/model '.length).trim();
        session.model = nextModel || 'auto';
        saveSession(rootDir, session);
        console.log(`Active model set to: ${session.model}`);
        if (session.model.toLowerCase().includes(TARGET_UNCENSORED_MODEL)) {
          console.log('Using the Venice guest pool (no keys). Run /pool to see slot rotation.\n');
        }
        continue;
      }
      if (line === '/resume') {
        const loaded = loadLatestSession(rootDir);
        if (!loaded) {
          console.log('No saved session found.\n');
        } else {
          session = loaded;
          console.log(`Resumed session "${session.title}" (${session.messages.length} messages, model: ${session.model}).\n`);
        }
        continue;
      }
      if (line.startsWith('/fork')) {
        const title = line.slice('/fork'.length).trim();
        session = forkSession(rootDir, session, title);
        console.log(`Forked into new session "${session.title}" (${session.id}).\n`);
        continue;
      }
      if (line === '/cost') {
        console.log(formatLedger(session) + '\n');
        continue;
      }
      if (line.startsWith('/tools')) {
        const filter = line.slice('/tools'.length).trim();
        console.log(formatToolsList(filter) + '\n');
        continue;
      }
      if (line === '/composio') {
        console.log(formatComposioStatus() + '\n');
        continue;
      }
      if (line === '/git' || line.startsWith('/git ')) {
        const sub = (line.slice(4).trim() || 'status').toLowerCase();
        if (sub === 'status') console.log(gitStatus(rootDir) + '\n');
        else if (sub === 'diff') console.log(gitDiff(rootDir, { staged: false }) + '\n');
        else if (sub === 'staged') console.log(gitDiff(rootDir, { staged: true }) + '\n');
        else if (sub === 'log') console.log(gitLog(rootDir) + '\n');
        else if (sub === 'branches') console.log(gitBranches(rootDir) + '\n');
        else console.log('Usage: /git [status|diff|staged|log|branches]\n');
        continue;
      }
      if (line.startsWith('/prs')) {
        const parts = line.split(/\s+/).slice(1);
        const repo = parts[0];
        if (!repo) {
          console.log('Usage: /prs <owner/repo>  or  /prs <owner/repo> merge <number>\n');
          continue;
        }
        try {
          if (parts[1] === 'merge' && parts[2]) {
            const res = await mergePullRequest(repo, parts[2]);
            console.log(`Merged PR #${parts[2]} in ${repo}:`, JSON.stringify(res?.data || res).slice(0, 300), '\n');
          } else {
            const prs = await listOpenPullRequests(repo);
            if (prs.length === 0) {
              console.log(`No open pull requests for ${repo}.\n`);
            } else {
              for (const p of prs) {
                console.log(`  #${p.number} ${p.draft ? '[DRAFT] ' : ''}${p.title} (${p.head} -> ${p.base}) by ${p.user}`);
              }
              console.log('');
            }
          }
        } catch (err) {
          console.error(`Composio error: ${err.message}\n`);
        }
        continue;
      }
      if (line === '/map') {
        console.log(buildRepoMap(rootDir, { force: true }) + '\n');
        continue;
      }
      if (line === '/stats') {
        console.log(formatStats() + '\n');
        continue;
      }
      if (line === '/pool') {
        console.log(formatPool() + '\n');
        continue;
      }
      if (line === '/usage' || line === '/usage --probe' || line === '/usage --all') {
        const includeParked = line.endsWith('--all');
        console.log(
          includeParked
            ? 'Probing every slot, including parked ones (spends one minimal request per slot)...\n'
            : 'Checking ready slots with a minimal request; parked slots are reported without spending quota...\n'
        );
        try {
          const results = await probePool({ includeParked });
          console.log(formatProbeReport(results) + '\n');
        } catch (err) {
          console.error(`Usage probe failed: ${err.message}\n`);
        }
        continue;
      }
      if (line === '/clear') {
        session.messages = [];
        saveSession(rootDir, session);
        console.log('Chat history cleared (AGENTS.md preserved).\n');
        continue;
      }

      try {
        const res = await runAgentTurn({
          rootDir,
          session,
          userPrompt: line,
          freeOnly: opts.freeOnly,
          onEvent,
        });
        console.log('\n' + res.text + '\n');
      } catch (err) {
        console.error(`\nError: ${err.message}\n`);
      }
    }
  } finally {
    rl.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
