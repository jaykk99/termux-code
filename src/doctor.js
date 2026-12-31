// /doctor diagnostics for Termux-code.

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execSync } from 'node:child_process';
import { getProviders, isProviderConfigured, isOnCooldown, MAX_POOL_SLOTS, TARGET_UNCENSORED_MODEL } from './providers.js';
import { loadAgentsMemory } from './session.js';
import { isComposioConfigured } from './composio.js';

function checkCommand(cmd) {
  try {
    const out = execSync(`${cmd} --version`, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 3000 });
    return out.trim().split('\n')[0];
  } catch {
    return null;
  }
}

export function runDoctor(rootDir) {
  const lines = [];
  const isTermux = Boolean(process.env.TERMUX_VERSION || fs.existsSync('/data/data/com.termux'));

  lines.push('=== Termux-code Doctor ===');
  lines.push(`Platform: ${os.platform()} ${os.arch()}${isTermux ? ' (Termux detected)' : ''}`);
  lines.push(`Node.js:  ${process.version}`);
  lines.push(`Free RAM: ${(os.freemem() / 1024 / 1024).toFixed(0)} MB / ${(os.totalmem() / 1024 / 1024).toFixed(0)} MB`);
  lines.push('');

  lines.push('Tools:');
  for (const bin of ['git', 'rg', 'python3', 'npm']) {
    const ver = checkCommand(bin);
    lines.push(`  ${ver ? 'OK  ' : 'MISS'} ${bin}${ver ? ` — ${ver}` : ''}`);
  }
  lines.push('');

  let writable = false;
  try {
    const probe = path.join(rootDir, '.termux-code', '.write-test');
    fs.mkdirSync(path.dirname(probe), { recursive: true });
    fs.writeFileSync(probe, 'ok');
    fs.unlinkSync(probe);
    writable = true;
  } catch {
    writable = false;
  }
  lines.push(`Workspace writable: ${writable ? 'YES' : 'NO'} (${rootDir})`);
  lines.push(`AGENTS.md loaded:   ${loadAgentsMemory(rootDir) ? 'YES' : 'NO'}`);
  lines.push(`Composio configured:${isComposioConfigured() ? ' YES (COMPOSIO_API_KEY)' : ' NO (optional)'}`);
  lines.push('');

  lines.push('Venice guest pool (no API keys needed):');
  const all = getProviders({ includeUnconfigured: true });
  let readyCount = 0;
  for (const p of all) {
    const ready = isProviderConfigured(p);
    if (ready) readyCount++;
    const status = !ready ? 'WAIT ' : isOnCooldown(p.id) ? 'USED ' : 'READY';
    lines.push(`  ${status} ${p.name} — ${p.baseUrl}`);
  }

  lines.push('');
  lines.push(`Summary: ${readyCount}/${MAX_POOL_SLOTS} Venice guest slot(s) configured (model: ${TARGET_UNCENSORED_MODEL}).`);
  if (all.length <= 1) {
    lines.push(
      'Note: running on a single slot. Set VENICE_WORKER_URLS to a comma-separated list of worker URLs to rotate across slots automatically.'
    );
  }

  return lines.join('\n');
}
