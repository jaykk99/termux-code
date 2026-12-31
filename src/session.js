// Persistent session storage, project memory (AGENTS.md), and cost ledger.

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

function sessionsDir(rootDir) {
  return path.join(rootDir, '.termux-code', 'sessions');
}

export function loadAgentsMemory(rootDir) {
  const candidates = ['AGENTS.md', '.termux-code/AGENTS.md'];
  for (const rel of candidates) {
    const full = path.join(rootDir, rel);
    if (fs.existsSync(full)) {
      try {
        return fs.readFileSync(full, 'utf8').trim();
      } catch {
        return '';
      }
    }
  }
  return '';
}

export function createSession({ rootDir, title = 'session', model = 'auto' } = {}) {
  return {
    id: `${Date.now().toString(36)}-${crypto.randomBytes(3).toString('hex')}`,
    title,
    model,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    messages: [],
    ledger: {
      promptTokens: 0,
      completionTokens: 0,
      totalTokens: 0,
      costUsd: 0,
      turns: 0,
      byModel: {},
    },
  };
}

export function saveSession(rootDir, session) {
  const dir = sessionsDir(rootDir);
  fs.mkdirSync(dir, { recursive: true });
  session.updatedAt = new Date().toISOString();
  const file = path.join(dir, `${session.id}.json`);
  fs.writeFileSync(file, JSON.stringify(session, null, 2), 'utf8');
  return file;
}

export function loadLatestSession(rootDir) {
  const dir = sessionsDir(rootDir);
  if (!fs.existsSync(dir)) return null;
  const files = fs
    .readdirSync(dir)
    .filter((f) => f.endsWith('.json'))
    .map((f) => {
      const full = path.join(dir, f);
      return { full, mtime: fs.statSync(full).mtimeMs };
    })
    .sort((a, b) => b.mtime - a.mtime);

  if (files.length === 0) return null;
  try {
    return JSON.parse(fs.readFileSync(files[0].full, 'utf8'));
  } catch {
    return null;
  }
}

export function forkSession(rootDir, session, title) {
  const forked = createSession({
    rootDir,
    title: title || `${session.title}-fork`,
    model: session.model,
  });
  forked.messages = JSON.parse(JSON.stringify(session.messages));
  forked.ledger = JSON.parse(JSON.stringify(session.ledger));
  saveSession(rootDir, forked);
  return forked;
}

export function recordUsage(session, { model, usage, costUsd = 0 }) {
  const prompt = usage?.prompt_tokens || 0;
  const completion = usage?.completion_tokens || 0;
  const total = usage?.total_tokens || prompt + completion;

  session.ledger.promptTokens += prompt;
  session.ledger.completionTokens += completion;
  session.ledger.totalTokens += total;
  session.ledger.costUsd += costUsd;
  session.ledger.turns += 1;

  if (!session.ledger.byModel[model]) {
    session.ledger.byModel[model] = { tokens: 0, costUsd: 0, calls: 0 };
  }
  session.ledger.byModel[model].tokens += total;
  session.ledger.byModel[model].costUsd += costUsd;
  session.ledger.byModel[model].calls += 1;
}

export function formatLedger(session) {
  const l = session.ledger;
  const lines = [
    `Session: ${session.title} (${session.id})`,
    `Turns: ${l.turns}`,
    `Tokens: ${l.totalTokens} (in: ${l.promptTokens}, out: ${l.completionTokens})`,
    `Est. cost: $${l.costUsd.toFixed(5)}`,
  ];
  const models = Object.entries(l.byModel);
  if (models.length > 0) {
    lines.push('By model:');
    for (const [m, stats] of models) {
      lines.push(`  - ${m}: ${stats.calls} call(s), ${stats.tokens} tokens, $${stats.costUsd.toFixed(5)}`);
    }
  }
  return lines.join('\n');
}

/**
 * Keep the context window lean for Termux / free-tier providers.
 * Never starts the window with an orphaned `tool` message (which breaks
 * OpenAI-compatible APIs), and always keeps at least the newest exchange.
 */
export function trimMessages(messages, maxChars = 24_000) {
  let total = 0;
  const kept = [];
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    const size = typeof m.content === 'string' ? m.content.length : JSON.stringify(m).length;
    if (kept.length >= 2 && total + size > maxChars) break;
    kept.push(m);
    total += size;
  }
  kept.reverse();

  // Drop orphaned leading tool results so the first message is a valid turn.
  while (kept.length > 1 && kept[0].role === 'tool') {
    kept.shift();
  }
  return kept;
}
