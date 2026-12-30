/**
 * Split sessions and shared team jobs.
 *
 * `/split` opens extra termux-code sessions on the same project. Each session
 * is a real CLI process with its own session id, messages, queue, model and
 * checkpoint. A tmux window is used when tmux is available; otherwise the
 * session runs as a detached background process with a live log the user can
 * open. Every process this session starts is tracked and stopped on exit.
 *
 * `/split together` puts two or more sessions on one shared job:
 *   - one shared brief and plan, with each step owned by one session;
 *   - a short shared note board (handoffs like "done: server.mjs, next is tests");
 *   - a shared file log, including a plain warning when two sessions write the
 *     same file;
 *   - one shared finish check that reports once with who did what.
 *
 * State lives under `.termux-code/splits/` in the workspace so every session
 * (and the main terminal) reads the same facts.
 */
import { promises as fs, constants as fsConstants } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawn, spawnSync } from 'node:child_process';
import { randomBytes, createHash } from 'node:crypto';
import { writeFileAtomic } from './atomic-write.mjs';
import { registerSessionChild, stopSessionChild } from './session-children.mjs';
import { withFileLock } from './file-lock.mjs';

export const SPLITS_DIR = '.termux-code/splits';
export const SPLIT_DEFAULT_FILE = 'split.json';
const MAX_TEXT = 600;
const MAX_NOTE = 220;
const MAX_PLAN = 24;
const LOCK_STALE_MS = 15_000;
const LOCK_WAIT_MS = 30_000;

const cleanLine = (value, max = MAX_TEXT) => String(value ?? '')
  .replace(/[\u0000-\u001f\u007f]+/g, ' ')
  .replace(/\s+/g, ' ')
  .trim()
  .slice(0, max);

const nowIso = () => new Date().toISOString();

export function splitsRoot(root) {
  return path.join(path.resolve(root), SPLITS_DIR);
}
export function splitSessionsDir(root) {
  return path.join(splitsRoot(root), 'sessions');
}
export function splitLogsDir(root) {
  return path.join(splitsRoot(root), 'logs');
}
export function splitLogPath(root, id) {
  return path.join(splitLogsDir(root), `${id}.log`);
}
export function splitLogRel(root, id) {
  return path.posix.join(SPLITS_DIR, 'logs', `${id}.log`);
}
export function teamRoot(root, teamId) {
  return path.join(splitsRoot(root), 'teams', String(teamId || ''));
}
export function splitRecordPath(root, id) {
  return path.join(splitSessionsDir(root), `${id}.json`);
}

export function newSplitId(now = Date.now()) {
  const stamp = new Date(now).toISOString().replace(/[-:.TZ]/g, '').slice(0, 14);
  return `split-${stamp}-${randomBytes(3).toString('hex')}`;
}
const SPLIT_ID_RE = /^split-[A-Za-z0-9-]{6,80}$/;
const TEAM_ID_RE = /^team-[A-Za-z0-9-]{6,80}$/;
const NUMBER_RE = /^\d+$/;

function isFileStat(stat) {
  return Boolean(stat && stat.isFile());
}

async function ensureDir(dir) {
  await fs.mkdir(dir, { recursive: true, mode: 0o700 });
}

async function readJsonFile(file, limit = 256 * 1024) {
  let handle;
  try {
    handle = await fs.open(file, fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW | fsConstants.O_NONBLOCK);
    const stat = await handle.stat();
    if (!isFileStat(stat) || stat.size > limit) return null;
    const text = await handle.readFile('utf8');
    return JSON.parse(text);
  } catch {
    return null;
  } finally {
    if (handle) await handle.close().catch(() => {});
  }
}

async function writeJsonFile(file, value, mode = 0o600) {
  await ensureDir(path.dirname(file));
  await writeFileAtomic(file, JSON.stringify(value, null, 2) + '\n', { mode });
}

async function withLock(lockFile, fn, { waitMs = LOCK_WAIT_MS } = {}) {
  // Never steal a lock from a live owner: wait for release (or throw on
  // timeout) so an in-flight note/record write is never overwritten.
  return withFileLock(lockFile, fn, { waitMs, staleMs: LOCK_STALE_MS });
}

/* ---------- saved default ---------- */

export function splitDefaultPath(home = os.homedir()) {
  return path.join(home, '.termux-code', SPLIT_DEFAULT_FILE);
}

export async function readSplitDefault(home = os.homedir()) {
  const data = await readJsonFile(splitDefaultPath(home), 32 * 1024);
  return { together: data?.together === true };
}

export async function writeSplitDefault(home = os.homedir(), { together = false } = {}) {
  const value = { version: 1, together: together === true, updatedAt: nowIso() };
  await writeJsonFile(splitDefaultPath(home), value, 0o600);
  return value;
}

/* ---------- /split command parser ---------- */

function splitWords(input) {
  const words = [];
  const re = /"((?:\\.|[^"\\])*)"|'([^']*)'|(\S+)/g;
  let m;
  while ((m = re.exec(String(input ?? ''))) !== null) {
    words.push(m[1] !== undefined ? m[1].replace(/\\(.)/g, '$1') : m[2] !== undefined ? m[2] : m[3]);
  }
  return words;
}

/**
 * Parse one `/split` line. Options:
 *   /split [prompt]
 *   /split --model <name> [--route <name>] [prompt]
 *   /split together|--together|team [prompt]
 *   /split list | switch <n> | close <n>
 *   /split default together|separate
 *   /split note <text> | /split notes | /split team
 */
/** Read one whitespace-delimited token (quotes supported) and keep its raw
 * start offset so the prompt after leading options can stay verbatim. */
function splitToken(text, pos) {
  let i = pos;
  while (i < text.length && /\s/.test(text[i])) i += 1;
  if (i >= text.length) return null;
  const start = i;
  if (text[i] === '"' || text[i] === "'") {
    const q = text[i];
    i += 1;
    let value = '';
    while (i < text.length && text[i] !== q) {
      if (text[i] === '\\' && q === '"' && i + 1 < text.length) { value += text[i + 1]; i += 2; } else { value += text[i]; i += 1; }
    }
    if (i < text.length && text[i] === q) i += 1;
    return { raw: text.slice(start, i), value, start, next: i, quoted: true };
  }
  while (i < text.length && !/\s/.test(text[i])) i += 1;
  return { raw: text.slice(start, i), value: text.slice(start, i), start, next: i, quoted: false };
}

export function parseSplitCommand(input) {
  const raw = String(input ?? '').trim();
  const m = /^\/split(?:\s+([\s\S]*))?$/.exec(raw);
  if (!m) return null;
  const rest = (m[1] || '').trim();
  if (!rest) return { action: 'open', together: null, prompt: '', modelPin: null };
  const words = splitWords(rest);
  const head = (words[0] || '').toLowerCase();
  if (head === 'list' || head === 'ls' || head === 'status') return { action: 'list' };
  if (head === 'switch' || head === 'select' || head === 'focus') {
    return { action: 'switch', number: Number(words[1]) };
  }
  if (head === 'close' || head === 'stop' || head === 'kill') {
    return { action: 'close', number: Number(words[1]) };
  }
  if (head === 'notes' || head === 'board') return { action: 'board' };
  if (head === 'note' || head === 'say') {
    const first = splitToken(rest, 0);
    return { action: 'note', text: rest.slice(first ? first.next : 0).trim() };
  }
  if (head === 'default' || head === 'defaults') {
    const value = (words[1] || '').toLowerCase();
    if (['together', 'team', 'on', 'true', 'yes'].includes(value)) return { action: 'default', together: true };
    if (['separate', 'plain', 'off', 'false', 'no', 'solo'].includes(value)) return { action: 'default', together: false };
    return { action: 'default', show: true };
  }
  const firstTok = splitToken(rest, 0);
  const secondTok = firstTok ? splitToken(rest, firstTok.next) : null;
  const firstWord = (firstTok?.value || '').toLowerCase();
  const secondWord = (secondTok?.value || '').toLowerCase();
  if ((firstWord === 'together' || firstWord === 'team') && (!secondTok || ['on', 'off', 'true', 'false'].includes(secondWord))) {
    if (['on', 'true'].includes(secondWord)) return { action: 'default', together: true };
    if (['off', 'false'].includes(secondWord)) return { action: 'default', together: false };
    // `/split team` / `/split together` with no prompt opens a together session.
    return { action: 'open', together: true, prompt: '', modelPin: null };
  }
  let together = null;
  let modelPin = null;
  let routePin = null;
  let pos = 0;
  let promptStart = -1;
  while (pos < rest.length) {
    const tok = splitToken(rest, pos);
    if (!tok) break;
    if (tok.quoted) { promptStart = tok.start; break; }
    const lw = tok.value.toLowerCase();
    if (lw === '--together' || lw === 'together' || lw === 'team') { together = true; pos = tok.next; continue; }
    if (lw === '--separate' || lw === 'separate' || lw === 'solo') { together = false; pos = tok.next; continue; }
    if (lw === '--model' || lw === '--route') {
      const valueTok = splitToken(rest, tok.next);
      if (!valueTok) return { action: 'usage', error: `${tok.raw} needs a model or route name` };
      if (lw === '--model') modelPin = valueTok.value; else routePin = valueTok.value;
      pos = valueTok.next;
      continue;
    }
    if (lw.startsWith('--model=')) { modelPin = tok.value.slice(8); pos = tok.next; continue; }
    if (lw.startsWith('--route=')) { routePin = tok.value.slice(8); pos = tok.next; continue; }
    promptStart = tok.start;
    break;
  }
  if (routePin && !modelPin) modelPin = routePin;
  const prompt = promptStart >= 0 ? rest.slice(promptStart).trim() : '';
  return { action: 'open', together, prompt, modelPin, routePin };
}

export const SPLIT_USAGE =
  'usage: /split [--model <name>] [prompt] · /split together [prompt] · /split list · /split switch <n> · /split close <n> · /split default together|separate · /split note <text>';

/* ---------- split session records ---------- */

export function pidAlive(pid) {
  const n = Number(pid);
  if (!Number.isInteger(n) || n <= 0) return false;
  try { process.kill(n, 0); return true; } catch (err) { return err?.code === 'EPERM'; }
}

function validRecord(raw, id) {
  if (!raw || typeof raw !== 'object' || raw.id !== id) return null;
  return raw;
}

export async function readSplitRecord(root, id) {
  if (!SPLIT_ID_RE.test(String(id || ''))) return null;
  const data = await readJsonFile(splitRecordPath(root, id), 64 * 1024);
  return validRecord(data, id);
}

export async function writeSplitRecord(root, record) {
  if (!record?.id || !SPLIT_ID_RE.test(record.id)) throw new Error('invalid split record');
  const dir = splitSessionsDir(root);
  await ensureDir(dir);
  const file = splitRecordPath(root, record.id);
  const next = { ...record, updatedAt: nowIso() };
  await writeFileAtomic(file, JSON.stringify(next, null, 2) + '\n', { mode: 0o600 });
  return next;
}

export async function updateSplitRecord(root, id, patch = {}) {
  if (!SPLIT_ID_RE.test(String(id || ''))) return null;
  return withLock(path.join(splitsRoot(root), 'sessions.lock'), async () => {
    const existing = await readSplitRecord(root, id);
    if (!existing) return null;
    const next = { ...existing, ...patch, id, updatedAt: nowIso() };
    return writeSplitRecord(root, next);
  });
}

export async function listSplitRecords(root, { includeClosed = false } = {}) {
  const dir = splitSessionsDir(root);
  let entries = [];
  try { entries = await fs.readdir(dir, { withFileTypes: true }); } catch { return []; }
  const out = [];
  for (const ent of entries) {
    if (!ent.isFile() || !ent.name.endsWith('.json')) continue;
    const id = ent.name.slice(0, -5);
    if (!SPLIT_ID_RE.test(id)) continue;
    const record = await readSplitRecord(root, id);
    if (!record) continue;
    if (!includeClosed && (record.closed === true || record.state === 'closed')) continue;
    out.push(record);
  }
  out.sort((a, b) => Number(a.number || 0) - Number(b.number || 0) || String(a.createdAt || '').localeCompare(String(b.createdAt || '')));
  return out;
}

const NUMBER_RESERVATIONS_FILE = 'number-reservations.json';

export async function allocateSplitNumber(root) {
  // Allocate and reserve inside one lock critical section so two concurrent
  // opens can never share a number (which also shares a queue directory).
  return withLock(path.join(splitsRoot(root), 'sessions.lock'), async () => {
    const all = await listSplitRecords(root, { includeClosed: true });
    const used = new Set(all.map((r) => Number(r.number) || 0).filter((n) => n > 0));
    try {
      const queueDir = path.join(splitsRoot(root), 'queues');
      for (const ent of await fs.readdir(queueDir, { withFileTypes: true })) {
        const m = /^split-(\d+)$/.exec(ent.name);
        if (m && ent.isDirectory()) used.add(Number(m[1]));
      }
    } catch { /* no queues yet */ }
    const resFile = path.join(splitsRoot(root), NUMBER_RESERVATIONS_FILE);
    const data = await readJsonFile(resFile, 64 * 1024);
    const now = Date.now();
    const reservations = (Array.isArray(data?.numbers) ? data.numbers : [])
      .filter((r) => Number.isInteger(r?.number) && r.number > 0 && !used.has(r.number) && now - Number(r.at || 0) < 24 * 3600 * 1000);
    for (const r of reservations) used.add(r.number);
    let max = 1;
    for (const n of used) if (n > max) max = n;
    const next = max + 1;
    reservations.push({ number: next, pid: process.pid, at: now });
    await writeJsonFile(resFile, { version: 1, numbers: reservations.slice(-200) });
    return next;
  });
}

export function splitModelFields(model) {
  const m = model || {};
  return {
    modelId: String(m.id || ''),
    modelProvider: String(m.provider || ''),
    modelLabel: cleanLine(m.label || m.id || m.provider || 'model', 100),
  };
}

export function splitModelText(record = {}) {
  const label = record.modelLabel || record.modelId || 'model';
  const provider = record.modelProvider || '';
  const id = record.modelId || '';
  const props = [];
  if (provider) props.push(provider);
  if (id && id !== label) props.push(id);
  return props.length ? `${label} (${props.join(' · ')})` : label;
}

function normModelToken(value) {
  return String(value ?? '').toLowerCase().replace(/[^a-z0-9]+/g, '');
}

/** Pick a different usable model for a split session. */
export function pickSplitModel(models = [], { pin = null, used = [] } = {}) {
  const list = (Array.isArray(models) ? models : []).filter((m) => m && m.disabled !== true);
  if (!list.length) return { model: null, error: 'no models are available for a split session' };
  if (pin) {
    const wanted = normModelToken(pin);
    const exact = list.find((m) => [m.id, m.label, m.provider, m.providerLabel, `${m.provider}/${m.id}`]
      .filter(Boolean).some((v) => normModelToken(v) === wanted));
    if (exact) return { model: exact, error: null };
    const partial = list.find((m) => [m.id, m.label, m.providerLabel].filter(Boolean)
      .some((v) => normModelToken(v).includes(wanted)));
    if (partial) return { model: partial, error: null };
    return { model: null, error: `no model or route matches ${JSON.stringify(pin)}` };
  }
  const usedKeys = new Set(used.filter(Boolean).map((u) => typeof u === 'string' ? u : `${u.provider || ''}/${u.id || ''}`)
    .flatMap((u) => { const [prov, ...rest] = String(u).split('/'); const id = rest.join('/'); return [normModelToken(u), normModelToken(id), normModelToken(prov)]; }).filter(Boolean));
  const modelKey = (m) => [normModelToken(m.id), normModelToken(`${m.provider || ''}/${m.id || ''}`)];
  const fresh = list.find((m) => modelKey(m).every((k) => !usedKeys.has(k)) && !/venice-guest/i.test(`${m.provider} ${m.id}`));
  if (fresh) return { model: fresh, error: null };
  const fallback = list.find((m) => modelKey(m).every((k) => !usedKeys.has(k)));
  if (fallback) return { model: fallback, error: null };
  // Every route is already in use: still give this session a valid route.
  return { model: list[used.length % list.length], error: null };
}

export function readSplitEnv(env = process.env) {
  const id = String(env?.TERMUX_CODE_SPLIT_ID || '').trim();
  if (!SPLIT_ID_RE.test(id)) return null;
  const seatRaw = Number(env?.TERMUX_CODE_SPLIT_SEAT || 0);
  return {
    id,
    number: Number(env?.TERMUX_CODE_SPLIT_NUMBER || 0) || null,
    teamId: TEAM_ID_RE.test(String(env?.TERMUX_CODE_SPLIT_TEAM || '')) ? String(env.TERMUX_CODE_SPLIT_TEAM) : null,
    seat: Number.isInteger(seatRaw) && seatRaw > 0 ? seatRaw : null,
    prompt: typeof env?.TERMUX_CODE_SPLIT_PROMPT === 'string' ? env.TERMUX_CODE_SPLIT_PROMPT : '',
    waitNote: env?.TERMUX_CODE_SPLIT_WAIT_NOTE === '1',
    mode: env?.TERMUX_CODE_SPLIT_MODE === 'together' ? 'together' : 'separate',
    modelLabel: String(env?.TERMUX_CODE_SPLIT_MODEL_LABEL || ''),
  };
}

export async function updateSplitRecordFromEnv(root, env = process.env, patch = {}) {
  const info = readSplitEnv(env);
  if (!info) return null;
  return updateSplitRecord(root, info.id, patch);
}

export function isSplitRecordAlive(record, { tmuxAvailable } = {}) {
  if (!record || record.closed === true) return false;
  if (record.tmuxTarget && tmuxAvailable !== false) {
    const r = spawnSync('tmux', ['list-panes', '-t', String(record.tmuxTarget)], { encoding: 'utf8', timeout: 1500 });
    if (r.status === 0) return true;
  }
  return pidAlive(record.pid);
}

export function formatSplitList(records = [], main = null) {
  const lines = [];
  if (main) {
    lines.push(`  ${main.number}. session ${main.number} (main) · model ${main.model} · state ${main.state} · doing: ${main.activity || (main.state === 'running' ? 'working on the task' : 'waiting for a prompt')}${main.sessionId ? ` · session ${main.sessionId}` : ''}${main.teamId ? ` · together team ${main.teamId}` : ''}`);
  }
  for (const r of records) {
    const mode = r.mode === 'together' ? ` · together team ${r.teamId || ''}`.trimEnd() : '';
    const place = r.tmuxTarget ? ` · tmux ${r.tmuxTarget}` : r.log ? ` · live log ${r.log}` : '';
    const state = r.closed ? 'closed' : (r.state || 'idle');
    lines.push(`  ${r.number}. session ${r.number} · model ${splitModelText(r)} · state ${state} · doing: ${cleanLine(r.activity || 'waiting for a prompt', 120)}${mode}${place}${r.sessionId ? ` · session ${r.sessionId}` : ''}`);
  }
  if (!records.length && !main) lines.push('  No live split sessions. Use /split [prompt] to open one.');
  return lines;
}

/* ---------- team state ---------- */

export async function readTeam(root, teamId) {
  if (!TEAM_ID_RE.test(String(teamId || ''))) return null;
  const data = await readJsonFile(path.join(teamRoot(root, teamId), 'team.json'), 512 * 1024);
  if (!data || data.id !== teamId) return null;
  return data;
}

export async function listTeams(root) {
  const dir = path.join(splitsRoot(root), 'teams');
  let entries = [];
  try { entries = await fs.readdir(dir, { withFileTypes: true }); } catch { return []; }
  const out = [];
  for (const ent of entries) {
    if (!ent.isDirectory() || !TEAM_ID_RE.test(ent.name)) continue;
    const team = await readTeam(root, ent.name);
    if (team) out.push(team);
  }
  out.sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
  return out;
}

async function mutateTeam(root, teamId, fn) {
  if (!TEAM_ID_RE.test(String(teamId || ''))) throw new Error('invalid team id');
  const dir = teamRoot(root, teamId);
  return withLock(path.join(dir, 'team.lock'), async () => {
    const team = await readTeam(root, teamId);
    if (!team) throw new Error(`team ${teamId} not found`);
    const result = await fn(team);
    team.updatedAt = nowIso();
    await writeJsonFile(path.join(dir, 'team.json'), team);
    return result;
  });
}

function briefSteps(brief) {
  const text = String(brief ?? '').replace(/\r/g, '').trim();
  if (!text) return [];
  const lines = text.split('\n').map((l) => l.trim()).filter(Boolean);
  if (lines.length >= 2 && lines.length <= 12) {
    const stripped = lines.map((l) => l.replace(/^\s*(?:[-*+•]|\d+[.)])\s+/, '').trim()).filter((l) => l.length >= 3);
    if (stripped.length >= 2) return stripped.slice(0, MAX_PLAN);
  }
  const clauses = text.split(/;\s*|\s+(?:and then|then)\s+/i).map((s) => s.trim()).filter((s) => s.length >= 4);
  if (clauses.length >= 2 && clauses.length <= 8) return clauses.slice(0, MAX_PLAN);
  return [];
}

export function planStepsForBrief(brief, seats = [1, 2]) {
  const memberNumbers = (seats.length ? seats : [1, 2]).map(Number).filter((n) => Number.isInteger(n) && n > 0);
  const uniqueSeats = [...new Set(memberNumbers)];
  if (!uniqueSeats.length) uniqueSeats.push(1);
  const raw = briefSteps(brief);
  const firstSeat = uniqueSeats[0];
  const secondSeat = uniqueSeats[1] || firstSeat;
  const items = raw.length >= 2 ? raw : [
    `Start: ${cleanLine(brief || 'start the shared job', 140)}`,
    `Continue from session ${firstSeat}'s note and finish: ${cleanLine(brief || 'the shared job', 120)}`,
  ];
  const steps = [];
  items.forEach((title, i) => {
    const explicit = /^\s*(?:session|seat)\s+(\d+)\b/i.exec(title);
    let owner = explicit ? Number(explicit[1]) : uniqueSeats[i % uniqueSeats.length];
    if (!uniqueSeats.includes(owner)) owner = uniqueSeats[i % uniqueSeats.length];
    steps.push({
      id: `step-${i + 1}`,
      title: cleanLine(title.replace(/^(?:session|seat)\s+\d+\s*[:.\-]\s*/i, ''), 180),
      owner,
      status: 'open',
      doneBy: null,
      handedFrom: raw.length >= 2 && i > 0 ? firstSeat : null,
    });
  });
  // Every session owns at least one step.
  for (const seat of uniqueSeats) {
    if (!steps.some((s) => s.owner === seat)) {
      steps.push({
        id: `step-${steps.length + 1}`,
        title: `Help session ${firstSeat} and finish: ${cleanLine(brief || 'the shared job', 120)}`,
        owner: seat,
        status: 'open',
        doneBy: null,
        handedFrom: firstSeat,
      });
    }
  }
  return steps.slice(0, MAX_PLAN);
}

async function fileFingerprint(root, rel) {
  const rootAbs = path.resolve(root);
  const abs = path.resolve(rootAbs, rel);
  if (abs !== rootAbs && !abs.startsWith(rootAbs + path.sep)) return null;
  try {
    const stat = await fs.lstat(abs);
    if (!stat.isFile()) return null;
    return createHash('sha256').update(await fs.readFile(abs)).digest('hex');
  } catch {
    return null;
  }
}

export async function createTeam(root, { brief = '', seats = [], members = [], together = true } = {}) {
  const id = `team-${Date.now().toString(36)}-${randomBytes(3).toString('hex')}`;
  const seatList = (seats.length ? seats : members.map((m) => m.number)).map(Number).filter((n) => Number.isInteger(n) && n > 0);
  const plan = planStepsForBrief(brief, seatList.length ? seatList : [1, 2]);
  // Record each brief-named file's starting content so old untouched files
  // on disk never count as work done by this run.
  const baselineFiles = {};
  for (const rel of filesNamedInBrief(brief)) baselineFiles[rel] = await fileFingerprint(root, rel);
  const fullBrief = String(brief ?? '').replace(/\r/g, '').trim();
  const team = {
    version: 1,
    id,
    brief: fullBrief,
    together: together !== false,
    createdAt: nowIso(),
    updatedAt: nowIso(),
    members: (members || []).map((m) => ({
      number: Number(m.number), sessionId: m.sessionId || null,
      model: cleanLine(m.model || '', 120), role: cleanLine(m.role || '', 40),
    })),
    plan,
    notes: [],
    files: [],
    handoffs: [],
    baselineFiles,
    finishAttempts: [],
    finish: null,
    finishedAt: null,
  };
  await writeJsonFile(path.join(teamRoot(root, id), 'team.json'), team);
  return team;
}

export async function attachTeamMember(root, teamId, member) {
  return mutateTeam(root, teamId, (team) => {
    const number = Number(member?.number);
    if (!Number.isInteger(number) || number <= 0) return team;
    const idx = team.members.findIndex((m) => Number(m.number) === number);
    const entry = {
      number,
      sessionId: member.sessionId || null,
      model: cleanLine(member.model || '', 120),
      role: cleanLine(member.role || '', 40),
    };
    if (idx >= 0) team.members[idx] = { ...team.members[idx], ...entry };
    else team.members.push(entry);
    team.members.sort((a, b) => Number(a.number) - Number(b.number));
    return team;
  });
}

export function extractNextText(text) {
  const value = String(text ?? '');
  const m = /\bnext(?:\s+(?:is|step|up))?\s*[:=\-]?\s*([^\n.;]{2,120})/i.exec(value)
    || /\bNEXT\s*[:=\-]\s*([^\n.;]{2,120})/.exec(value);
  return m ? cleanLine(m[1].replace(/^(?:is|the|to)\s+/i, ''), 120) : null;
}

export function extractDoneText(text) {
  const value = String(text ?? '').replace(/\r/g, '');
  const line = value.split('\n').map((l) => l.trim()).find((l) => /\bdone\s*:/i.test(l));
  if (line) {
    const at = line.search(/\bdone\s*:/i);
    return cleanLine(line.slice(at), MAX_NOTE);
  }
  const inline = /\b(done\s*:\s*[^\n]{1,180})/i.exec(value);
  return inline ? cleanLine(inline[1], MAX_NOTE) : null;
}

export function buildTeamNote({ answer = '', files = [] } = {}) {
  const explicit = extractDoneText(answer);
  if (explicit) return explicit;
  const cleanFiles = (Array.isArray(files) ? files : []).map((f) => cleanLine(f, 120)).filter(Boolean);
  const next = extractNextText(answer);
  if (cleanFiles.length && next) return `done: ${cleanFiles.slice(0, 4).join(', ')}, next is ${next}`.slice(0, MAX_NOTE);
  if (cleanFiles.length) return `done: ${cleanFiles.slice(0, 4).join(', ')}`.slice(0, MAX_NOTE);
  if (next) return `done: turn, next is ${next}`.slice(0, MAX_NOTE);
  const first = String(answer ?? '').split(/\n+/).map((l) => l.trim()).find(Boolean);
  return first ? `note: ${cleanLine(first, 160)}` : null;
}

function nextMemberNumber(team, from, liveSeats = null, preferred = null) {
  const allMembers = (team.members || []).map((m) => Number(m.number)).filter((n) => Number.isInteger(n) && n > 0);
  const allowed = liveSeats && liveSeats.size ? [...liveSeats] : allMembers;
  const members = allowed.filter((n) => Number.isInteger(n) && n > 0 && n !== Number(from));
  if (preferred && members.includes(Number(preferred))) return Number(preferred);
  const after = members.filter((n) => n > Number(from)).sort((a, b) => a - b);
  if (after.length) return after[0];
  if (members.length) return members.sort((a, b) => a - b)[0];
  // No other live seat: keep the step with the caller instead of handing it
  // back to a dead/closed member.
  return Number(from);
}

async function teamLiveSeats(root, team, { caller = null } = {}) {
  const members = Array.isArray(team?.members) ? team.members : [];
  const records = await listSplitRecords(root, { includeClosed: true }).catch(() => []);
  const live = new Set();
  live.explicitDead = new Set();
  const callerNum = Number(caller);
  if (Number.isInteger(callerNum) && callerNum > 0 && (!members.length || members.some((m) => Number(m.number) === callerNum))) {
    live.add(callerNum);
  }
  for (const m of members) {
    const n = Number(m.number);
    if (!Number.isInteger(n) || n <= 0 || n === callerNum) continue;
    // Seat 1 is the main session that owns the team (split seats are >1);
    // it has no split record of its own and is live while the team runs.
    if (n === 1 || m.role === 'main') { live.add(n); continue; }
    const matched = records.filter((r) =>
      (r.teamId && r.teamId === team.id && Number(r.seat) === n) ||
      (m.sessionId && r.sessionId && String(r.sessionId) === String(m.sessionId)));
    if (matched.length) {
      const alive = matched.some((r) => r.closed !== true && r.state !== 'closed' && isSplitRecordAlive(r));
      if (alive) live.add(n);
      else live.explicitDead.add(n);
    } else if (m.sessionId) {
      // Attached seat without its own split record yet (unit/manual team).
      live.add(n);
    } else if (m.status === 'dead') {
      live.explicitDead.add(n);
    }
  }
  if (!live.size && members.length) {
    const first = Number(members[0].number);
    if (Number.isInteger(first) && first > 0) live.add(first);
  }
  return live;
}

function reassignDeadMemberSteps(team, liveSeats, callerSeat = null, { onlyExplicit = false } = {}) {
  if (!Array.isArray(team.members)) return [];
  const notices = [];
  for (const m of team.members) {
    const dead = Number(m.number);
    if (!Number.isInteger(dead) || dead <= 0 || liveSeats.has(dead)) continue;
    if (onlyExplicit && !liveSeats.explicitDead?.has(dead)) continue;
    const open = (team.plan || []).filter((s) => Number(s.owner) === dead && s.status !== 'done');
    if (!open.length) continue;
    const liveList = [...liveSeats].filter((n) => Number.isInteger(n) && n > 0 && n !== dead).sort((a, b) => a - b);
    if (!liveList.length) continue;
    const callerNum = Number(callerSeat);
    const target = Number.isInteger(callerNum) && liveList.includes(callerNum) ? callerNum : liveList[0];
    for (const s of open) {
      s.owner = target;
      s.reassignedFrom = dead;
      s.reassignedAt = nowIso();
    }
    m.status = 'dead';
    m.deadAt = nowIso();
    const titles = open.map((s) => `"${s.title}"`).join(', ');
    notices.push(`session ${dead} is not running; moved open step${open.length === 1 ? '' : 's'} ${titles} to session ${target}.`);
  }
  return notices;
}

function addHandoff(team, { from, to, step, title }) {
  const entry = {
    stepId: step.id, title: cleanLine(title || step.title, 160),
    from: Number(from), to: Number(to), at: nowIso(),
  };
  const key = `${entry.stepId}:${entry.from}:${entry.to}`;
  if (!team.handoffs.some((h) => `${h.stepId}:${h.from}:${h.to}` === key)) {
    team.handoffs.push(entry);
    if (team.handoffs.length > 50) team.handoffs = team.handoffs.slice(-50);
  }
  return entry;
}

export async function postTeamNote(root, teamId, { from, text, answer = '' } = {}) {
  const seat = Number(from);
  if (!Number.isInteger(seat) || seat <= 0) return null;
  const value = cleanLine(text || buildTeamNote({ answer }) || '', MAX_NOTE);
  if (!value) return null;
  return mutateTeam(root, teamId, async (team) => {
    team.plan = Array.isArray(team.plan) ? team.plan : [];
    team.notes = Array.isArray(team.notes) ? team.notes : [];
    team.handoffs = Array.isArray(team.handoffs) ? team.handoffs : [];
    const liveSeats = await teamLiveSeats(root, team, { caller: seat });
    const nextText = extractNextText(value) || extractNextText(answer);
    // A member with a closed/dead record is always reassigned; an ambiguous
    // seat with no record yet is only moved once a handoff actually targets
    // it, so a newly launched child is not flagged dead before it posts.
    const reassignNotices = reassignDeadMemberSteps(team, liveSeats, seat, { onlyExplicit: !nextText });
    const notice = reassignNotices.join(' ');
    const doneMatch = /^\s*(?:done|finished|completed)\s*:\s*/i.exec(value);
    let stepDone = null;
    if (doneMatch) {
      // Explicit completion marker only (leading `done:`), never a
      // substring like "not done yet". Bind the marker to this seat's step.
      const payload = value.slice(doneMatch[0].length).split(/\bnext\b/i)[0].replace(/[,;:\s-]+$/, '').trim();
      const ownedOpen = team.plan.filter((s) => Number(s.owner) === seat && s.status !== 'done');
      const wantedNorm = normModelToken(payload || value);
      const tokens = (payload || '').toLowerCase().match(/[a-z0-9_.-]{2,}/g) || [];
      let match = ownedOpen.find((s) => {
        const titleNorm = normModelToken(s.title);
        return wantedNorm && (normModelToken(s.id) === wantedNorm || titleNorm.includes(wantedNorm) || wantedNorm.includes(titleNorm));
      });
      if (!match && tokens.length) {
        match = ownedOpen.find((s) => tokens.some((t) => normModelToken(s.title).includes(normModelToken(t))));
      }
      if (!match && ownedOpen.length === 1) match = ownedOpen[0];
      if (match) {
        match.status = 'done';
        match.doneBy = seat;
        match.doneAt = nowIso();
        match.doneNote = value;
        stepDone = match;
      }
    }
    let handoff = null;
    if (nextText) {
      const wanted = normModelToken(nextText);
      let step = team.plan.find((s) => s.status !== 'done' && s !== stepDone &&
        (normModelToken(s.title).includes(wanted) || wanted.includes(normModelToken(s.title))));
      const to = nextMemberNumber(team, seat, liveSeats);
      if (!step) {
        // Reuse the target seat's open placeholder step instead of adding a
        // duplicate; its own done note then closes exactly this step.
        step = team.plan.find((s) => s.status !== 'done' && s !== stepDone &&
          Number(s.owner) === to && (s.handoff || /^(?:continue from session|help session)/i.test(String(s.title || ''))));
        if (step) step.title = cleanLine(nextText, 180);
      }
      if (step) {
        step.owner = to;
        step.handedFrom = seat;
        step.handoff = true;
      } else {
        step = {
          id: `step-${team.plan.length + 1}`,
          title: cleanLine(nextText, 180),
          owner: to,
          status: 'open',
          doneBy: null,
          handedFrom: seat,
          handoff: true,
        };
        team.plan.push(step);
        if (team.plan.length > MAX_PLAN) team.plan = team.plan.slice(0, MAX_PLAN);
      }
      handoff = addHandoff(team, { from: seat, to, step, title: nextText });
    }
    const note = {
      id: `note-${(team.notes?.length || 0) + 1}-${randomBytes(2).toString('hex')}`,
      from: seat,
      text: value,
      at: nowIso(),
      stepId: stepDone?.id || null,
      next: nextText || null,
    };
    team.notes.push(note);
    if (team.notes.length > 120) team.notes = team.notes.slice(-120);
    return { note, team, stepDone, handoff, notice, reassigned: reassignNotices };
  });
}

/** Real character size of the shared brief (never hidden by a display cut). */
export function teamBriefSize(team) {
  return [...String(team?.brief ?? '')].length;
}

/** Short one-line brief display with the real size when it is too long for a phone row. */
export function formatTeamBriefLine(team, { max = 600 } = {}) {
  const text = String(team?.brief ?? '');
  if (!text) return '(no brief)';
  const chars = [...text].length;
  if (chars <= max) return text;
  return `${[...text].slice(0, max).join('')}… (${chars} chars total; full brief saved)`;
}

/** The task text a team seat owns: only its own plan steps, never another seat's files. */
export function teamTaskFor(team, seat) {
  if (!team) return '';
  const me = Number(seat);
  const mine = (team.plan || []).filter((s) => Number(s.owner) === me && String(s.title || '').trim());
  if (mine.length) return mine.map((s) => String(s.title).trim()
    .replace(/\bwrites\b/gi, 'write').replace(/\bcreates\b/gi, 'create')
    .replace(/\badds\b/gi, 'add').replace(/\bruns\b/gi, 'run')).join('; ');
  return String(team.brief || '').trim();
}

/** Seats whose plan steps name this path (so a seat cannot write another seat's file). */
export function teamPathOwners(team, rel) {
  const path = String(rel ?? '').replace(/\\/g, '/').replace(/^\.\//, '').trim().toLowerCase();
  if (!path) return [];
  const out = [];
  for (const s of (team?.plan || [])) {
    if (String(s.title || '').toLowerCase().includes(path) && !out.includes(Number(s.owner))) out.push(Number(s.owner));
  }
  return out;
}

/** File paths named in another seat's plan steps (for the team write fence). */
export function teamOtherOwnedPaths(team, seat) {
  const own = new Set();
  for (const s of (team?.plan || [])) {
    if (Number(s.owner) === Number(seat)) continue;
    const found = String(s.title || '').match(/[A-Za-z0-9_./-]+\.(?:mjs|js|cjs|ts|tsx|json|md|txt|html|css|py|sh)\b/g) || [];
    for (const f of found) own.add(f.replace(/^\.\//, '').toLowerCase());
  }
  return [...own];
}

export function teamPathAllowed(team, seat, rel) {
  const owners = teamPathOwners(team, rel);
  if (!owners.length) return { allowed: true, owners };
  return { allowed: owners.includes(Number(seat)), owners };
}

export function teamBriefFor(team, seat) {
  if (!team) return '';
  const me = Number(seat);
  const lines = [
    `[Team mode · session ${me} · shared job ${team.id}]`,
    `Shared brief: ${team.brief || '(none yet)'} (${teamBriefSize(team)} chars)`,
    'Shared plan:',
  ];
  for (let i = 0; i < team.plan.length; i += 1) {
    const s = team.plan[i];
    const mark = s.status === 'done' ? 'done' : 'open';
    const hand = s.handedFrom ? ` · handed off by session ${s.handedFrom}` : '';
    lines.push(`  ${i + 1}. [session ${s.owner} · ${mark}] ${s.title}${hand}`);
  }
  const mine = team.plan.filter((s) => Number(s.owner) === me && s.status !== 'done');
  lines.push(mine.length
    ? `Your step(s): ${mine.map((s) => s.title).join(' ; ')}`
    : 'Your step(s): help with any open step and finish cleanly.');
  const notes = (team.notes || []).slice(-10);
  lines.push('Shared note board:');
  if (notes.length) for (const n of notes) lines.push(`  - session ${n.from}: ${n.text}`);
  else lines.push('  - (no notes yet; post the first handoff when you finish a step)');
  const files = (team.files || []).slice(-10);
  lines.push('Shared file log:');
  if (files.length) for (const f of files) lines.push(`  - ${f.path} — session ${f.from} ${f.action || 'wrote'} ${f.at || ''}`.trim());
  else lines.push('  - (no files logged yet)');
  lines.push('Work as one team. Do only your step(s) above; do not explore the workspace or use tools unless your step needs a file or a command. ' +
    'Do not rewrite a file another session already wrote unless your step needs it. ' +
    'When you finish, end your answer with a line like: done: <file>, next is <next step>.');
  return lines.join('\n');
}

export async function waitForTeamHandoff(root, teamId, seat, { timeoutMs = 180_000, pollMs = 200 } = {}) {
  const started = Date.now();
  for (;;) {
    const team = await readTeam(root, teamId);
    if (!team) return { ready: false, reason: 'missing', team: null };
    const liveSeats = await teamLiveSeats(root, team, { caller: Number(seat) });
    const others = (team.members || []).filter((m) => Number(m.number) !== Number(seat) && liveSeats.has(Number(m.number)));
    const note = (team.notes || []).some((n) => Number(n.from) !== Number(seat) && liveSeats.has(Number(n.from)));
    const handoff = (team.handoffs || []).some((h) => Number(h.to) === Number(seat) && liveSeats.has(Number(h.from)));
    if (note || handoff || !others.length) return { ready: true, team };
    if (Date.now() - started >= timeoutMs) return { ready: false, timeout: true, team };
    await new Promise((r) => setTimeout(r, pollMs));
  }
}

export async function recordTeamFile(root, teamId, { from, path: rel, action = 'wrote' } = {}) {
  const seat = Number(from);
  const file = cleanRelPath(rel);
  if (!file || !Number.isInteger(seat)) return null;
  return mutateTeam(root, teamId, (team) => {
    const previous = [...(team.files || [])].reverse().find((f) => f.path === file && Number(f.from) !== seat);
    const entry = { path: file, from: seat, action: cleanLine(action, 20), at: nowIso(), overlap: Boolean(previous) };
    team.files.push(entry);
    if (team.files.length > 200) team.files = team.files.slice(-200);
    let note = null;
    if (previous) {
      // Put the overlap on the shared board so both sessions see it in plain words.
      note = {
        id: `note-${(team.notes?.length || 0) + 1}-${randomBytes(2).toString('hex')}`,
        from: seat,
        text: `file overlap: ${file} was already written by session ${previous.from}; session ${seat} ${entry.action} it now and the new content replaces it`,
        at: nowIso(),
        stepId: null,
        next: null,
        overlap: true,
      };
      team.notes.push(note);
      if (team.notes.length > 120) team.notes = team.notes.slice(-120);
    }
    return { team, entry, previous, note };
  }).catch(() => null);
}

export function cleanRelPath(value) {
  const raw = String(value ?? '').replace(/\\/g, '/').replace(/^\.\//, '').trim();
  if (!raw || raw.startsWith('/') || raw.includes('\0')) return null;
  const norm = path.posix.normalize(raw);
  if (!norm || norm === '.' || norm === '..' || norm.startsWith('../') || norm.includes('/../')) return null;
  if (norm.startsWith(SPLITS_DIR + '/') || norm === SPLITS_DIR) return null;
  return norm.slice(0, 300);
}

/* ---------- shared file log across split sessions ---------- */

export async function recordSharedFile(root, { from = {}, path: rel, action = 'wrote', teamId = null } = {}) {
  const file = cleanRelPath(rel);
  const number = Number(from?.number || 0);
  if (!file || !Number.isInteger(number) || number <= 0) return null;
  const sessionId = String(from.sessionId || `session-${number}`);
  const logFile = path.join(splitsRoot(root), 'filelog.json');
  const result = await withLock(path.join(splitsRoot(root), 'filelog.lock'), async () => {
    const data = await readJsonFile(logFile, 256 * 1024) || { version: 1, files: [] };
    const files = Array.isArray(data.files) ? data.files : [];
    const previous = [...files].reverse().find((f) => f.path === file && String(f.sessionId || '') !== sessionId);
    const entry = {
      path: file,
      number,
      sessionId,
      model: cleanLine(from.model || from.label || '', 100),
      action: cleanLine(action, 20),
      at: nowIso(),
    };
    files.push(entry);
    const bounded = files.slice(-300);
    await writeJsonFile(logFile, { version: 1, files: bounded });
    return { previous: previous || null, entry };
  });
  let teamResult = null;
  let overlapNote = null;
  if (teamId) {
    const recorded = await recordTeamFile(root, teamId, { from: number, path: file, action });
    if (recorded) teamResult = recorded.team;
    if (recorded?.note) overlapNote = recorded.note;
  }
  const previous = result.previous;
  const overlap = Boolean(previous) || Boolean(overlapNote);
  const otherNumber = previous?.number ?? null;
  const message = overlap
    ? (previous
      ? `file overlap: session ${number} wrote ${file}. Session ${otherNumber} already wrote it; the new content replaces it.`
      : `file overlap: ${file} was already written by another session; session ${number} replaced it.`)
    : null;
  return {
    path: file,
    from: { number, sessionId, model: result.entry.model },
    previous,
    overlap,
    message,
    team: teamResult,
    note: overlapNote,
  };
}

/* ---------- shared finish check ---------- */

function filesNamedInBrief(brief) {
  const found = new Set();
  const re = /\b(?:[\w.-]+\/)*[\w.-]+\.(?:mjs|cjs|js|ts|tsx|jsx|py|rs|go|java|rb|php|c|cpp|h|css|html|json|md|txt|sh|yaml|yml)\b/gi;
  for (const m of String(brief || '').matchAll(re)) {
    const p = cleanRelPath(m[0]);
    if (p) found.add(p);
  }
  return [...found].slice(0, 20);
}

function describeWho(team) {
  const who = [];
  for (const step of team.plan) {
    const session = Number(step.doneBy || step.owner);
    who.push({ session, step: step.title, status: step.status });
  }
  const filesBy = new Map();
  for (const f of team.files || []) {
    const key = Number(f.from);
    if (!filesBy.has(key)) filesBy.set(key, new Set());
    filesBy.get(key).add(f.path);
  }
  const lines = [];
  const seats = [...new Set([...team.members.map((m) => Number(m.number)), ...who.map((w) => w.session), ...filesBy.keys()].filter((n) => Number.isInteger(n) && n > 0))].sort((a, b) => a - b);
  for (const seat of seats) {
    const member = team.members.find((m) => Number(m.number) === seat);
    const steps = who.filter((w) => w.session === seat).map((w) => w.step);
    const files = [...(filesBy.get(seat) || [])];
    const bits = [];
    if (member?.model) bits.push(`model ${member.model}`);
    if (steps.length) bits.push(`steps: ${steps.join(' ; ')}`);
    if (files.length) bits.push(`files: ${files.join(', ')}`);
    lines.push(`session ${seat}${bits.length ? ` (${bits.join(' · ')})` : ''}`);
  }
  return { entries: who, lines };
}

export async function runTeamFinishCheck(root, teamId, { by = null } = {}) {
  return mutateTeam(root, teamId, async (team) => {
    if (team.finish?.ok === true) return { already: true, ok: true, finish: team.finish, team };
    team.plan = Array.isArray(team.plan) ? team.plan : [];
    team.files = Array.isArray(team.files) ? team.files : [];
    const bySeat = by === null || by === undefined ? null : Number(by);
    const liveSeats = await teamLiveSeats(root, team, { caller: Number.isInteger(bySeat) && bySeat > 0 ? bySeat : null });
    const reassignNotices = reassignDeadMemberSteps(team, liveSeats, Number.isInteger(bySeat) && bySeat > 0 ? bySeat : null);
    const notice = reassignNotices.join(' ');
    const open = team.plan.filter((s) => s.status !== 'done');
    if (open.length) {
      return {
        already: false, ok: false, pending: true, team,
        open: open.map((s) => s.title),
        message: `still open: ${open.map((s) => s.title).join('; ')}`,
        ...(notice ? { notice } : {}),
      };
    }
    const briefFiles = new Set(filesNamedInBrief(team.brief));
    const recorded = new Set((team.files || []).map((f) => f.path));
    const deliverables = new Set([...briefFiles, ...recorded]);
    const missing = [];
    const stale = [];
    const unrecorded = [];
    const rootAbs = path.resolve(root);
    const baselineKnown = team.baselineFiles && typeof team.baselineFiles === 'object' && !Array.isArray(team.baselineFiles);
    for (const rel of deliverables) {
      const abs = path.resolve(rootAbs, rel);
      const inside = abs === rootAbs || abs.startsWith(rootAbs + path.sep);
      if (!inside) { missing.push(rel); continue; }
      try {
        const stat = await fs.lstat(abs);
        if (!stat.isFile()) { missing.push(rel); continue; }
      } catch { missing.push(rel); continue; }
      if (!briefFiles.has(rel)) continue;
      const current = await fileFingerprint(root, rel);
      if (!baselineKnown) {
        // Legacy team record without a starting snapshot: only a file
        // recorded during the run can count as this run's work.
        if (!recorded.has(rel)) stale.push(rel);
        continue;
      }
      const hasBaseline = Object.hasOwn(team.baselineFiles, rel);
      const baseline = hasBaseline ? team.baselineFiles[rel] : null;
      if (!hasBaseline) {
        if (!recorded.has(rel)) stale.push(rel);
        continue;
      }
      if (baseline !== null && (current === null || current === baseline)) {
        stale.push(rel);
        continue;
      }
      // An old brief file that changed this run must also have been
      // recorded by this run's file log; a brand-new file created after
      // team start counts on its absence at baseline.
      if (baseline !== null && !recorded.has(rel)) unrecorded.push(rel);
    }
    const ok = missing.length === 0 && stale.length === 0 && unrecorded.length === 0;
    const who = describeWho(team);
    const attemptNo = (Array.isArray(team.finishAttempts) ? team.finishAttempts.length : 0) + 1;
    const problems = [];
    if (missing.length) problems.push(`missing file(s): ${missing.join(', ')}`);
    if (stale.length) problems.push(`file(s) unchanged since team start: ${stale.join(', ')}`);
    if (unrecorded.length) problems.push(`changed file(s) not recorded by this run: ${unrecorded.join(', ')}`);
    const report = ok
      ? `Shared finish check passed ${attemptNo === 1 ? 'once' : `on attempt ${attemptNo}`}: ${who.lines.join('; ')}.`
      : `Shared finish check failed on attempt ${attemptNo}: ${problems.join('; ')}. ${who.lines.join('; ')}.`;
    if (!Array.isArray(team.finishAttempts)) team.finishAttempts = [];
    const snapshot = {
      ok,
      runs: attemptNo,
      attempt: attemptNo,
      checkedAt: nowIso(),
      by: bySeat,
      report,
      who: who.entries,
      missing,
      stale,
      unrecorded,
      files: (team.files || []).slice(-30),
    };
    team.finishAttempts.push({
      attempt: attemptNo, at: snapshot.checkedAt, by: bySeat, ok,
      report, missing, stale, unrecorded,
    });
    if (team.finishAttempts.length > 20) team.finishAttempts = team.finishAttempts.slice(-20);
    snapshot.attempts = team.finishAttempts.slice(-10);
    if (ok) {
      // Only a passing check is pinned; failed attempts stay retryable and
      // are reported on the next run.
      team.finish = snapshot;
      team.finishedAt = snapshot.checkedAt;
    } else {
      team.finish = null;
      team.finishedAt = null;
    }
    return {
      already: false, ok, attempt: attemptNo, attempts: team.finishAttempts.length,
      finish: snapshot, team,
      ...(notice ? { notice } : {}),
    };
  });
}

export function formatTeamBoard(team) {
  if (!team) return ['  No shared team job yet. Use /split together [prompt] to start one.'];
  const lines = [
    `  Shared job ${team.id} · ${formatTeamBriefLine(team)}`,
    '  Shared plan:',
  ];
  for (let i = 0; i < team.plan.length; i += 1) {
    const s = team.plan[i];
    const mark = s.status === 'done' ? '✓' : '○';
    lines.push(`    ${mark} ${i + 1}. [session ${s.owner}] ${s.title}${s.handedFrom ? ` (handed off by session ${s.handedFrom})` : ''}`);
  }
  lines.push('  Notes:');
  const notes = (team.notes || []).slice(-12);
  if (notes.length) for (const n of notes) lines.push(`    - session ${n.from}: ${n.text}`);
  else lines.push('    - (none yet)');
  lines.push('  Shared file log:');
  const files = (team.files || []).slice(-12);
  if (files.length) for (const f of files) lines.push(`    - ${f.path} — session ${f.from} ${f.action || 'wrote'}`);
  else lines.push('    - (none yet)');
  if (team.finish) lines.push(`  ${team.finish.report}`);
  return lines;
}

/* ---------- launcher: tmux window or detached live log ---------- */

const owned = new Map();
let exitHookInstalled = false;

function shq(value) {
  return `'${String(value ?? '').replace(/'/g, `'\\''`)}'`;
}

function tmuxBinaryAvailable() {
  const probe = spawnSync('tmux', ['-V'], { encoding: 'utf8', timeout: 1500 });
  return probe.status === 0;
}

function tmuxTargetAlive(target) {
  if (!target) return false;
  const r = spawnSync('tmux', ['list-panes', '-t', String(target)], { encoding: 'utf8', timeout: 1500 });
  return r.status === 0;
}

function killTmuxOwned(entry) {
  if (!entry) return;
  try {
    if (entry.tmuxTarget) spawnSync('tmux', ['kill-window', '-t', String(entry.tmuxTarget)], { encoding: 'utf8', timeout: 2000 });
  } catch { /* window already gone */ }
  try {
    if (entry.tmuxSession && entry.createdTmuxSession) {
      spawnSync('tmux', ['kill-session', '-t', String(entry.tmuxSession)], { encoding: 'utf8', timeout: 2000 });
    }
  } catch { /* server/session already gone */ }
}

function killOwnedProcess(entry, signal = 'SIGTERM') {
  const pid = Number(entry?.pid);
  if (!Number.isInteger(pid) || pid <= 1 || pid === process.pid) return;
  try {
    if (process.platform !== 'win32') process.kill(-pid, signal);
    else process.kill(pid, signal);
  } catch (err) {
    if (err?.code !== 'ESRCH') {
      try { process.kill(pid, signal); } catch { /* gone */ }
    }
  }
}

function installSplitExitHook() {
  if (exitHookInstalled) return;
  exitHookInstalled = true;
  process.once('exit', () => {
    for (const entry of owned.values()) {
      if (entry.kind === 'tmux') killTmuxOwned(entry);
      else killOwnedProcess(entry, 'SIGTERM');
    }
  });
}

function splitChildEnv(record, { prompt = '', together = false, waitNote = false, extraEnv = {} } = {}) {
  const env = {
    ...extraEnv,
    TERMUX_CODE_SPLIT_ID: record.id,
    TERMUX_CODE_SPLIT_NUMBER: String(record.number),
    TERMUX_CODE_SPLIT_MODEL_LABEL: String(record.modelLabel || record.modelId || ''),
    TERMUX_CODE_SPLIT_MODE: together ? 'together' : 'separate',
    TERMUX_CODE_NO_UPDATE: '1',
    TERMUX_CODE_NO_HOT_UPDATE: '1',
  };
  if (record.teamId) env.TERMUX_CODE_SPLIT_TEAM = record.teamId;
  if (record.seat) env.TERMUX_CODE_SPLIT_SEAT = String(record.seat);
  if (prompt) env.TERMUX_CODE_SPLIT_PROMPT = prompt;
  if (waitNote) env.TERMUX_CODE_SPLIT_WAIT_NOTE = '1';
  return env;
}

function childArgv({ binPath, record, extraArgs = [] }) {
  const argv = [
    binPath,
    '--session', record.sessionId,
    '-m', String(record.modelId),
    '--no-update-check',
    '--no-worktree',
    ...extraArgs,
  ];
  return argv;
}

async function launchDetached({ root, record, binPath, argv, childEnv, logRel }) {
  const dir = splitLogsDir(root);
  await ensureDir(dir);
  const logAbs = path.join(root, logRel);
  const fd = await fs.open(logAbs, 'a', 0o600);
  let child;
  let spawnError = null;
  let settle = null;
  const ready = new Promise((resolve) => { settle = resolve; });
  try {
    child = spawn(process.execPath, argv, {
      cwd: root,
      env: { ...process.env, ...childEnv },
      detached: true,
      stdio: ['pipe', fd.fd, fd.fd],
    });
    child.on('error', (err) => { spawnError = err; settle?.(); });
    child.once('spawn', () => settle?.());
  } finally {
    await fd.close().catch(() => {});
  }
  await Promise.race([ready, new Promise((r) => setTimeout(r, 1200))]);
  if (spawnError || !child?.pid) {
    throw new Error(`split session could not start: ${spawnError?.message || 'spawn failed'}`);
  }
  try { child.stdin?.unref?.(); } catch { /* no unref needed */ }
  const entry = { kind: 'detached', splitId: record.id, root, pid: child.pid, log: logRel };
  owned.set(record.id, entry);
  registerSessionChild(`split-${record.id}`, child, {
    label: `split ${record.number}`,
    cleanup: () => { try { child.stdin?.destroy(); } catch { /* closed */ } },
  });
  installSplitExitHook();
  child.unref();
  return { backend: 'detached', pid: child.pid, log: logRel };
}

async function launchTmux({ root, record, binPath, argv, childEnv, logRel, extraEnv = {} }) {
  await ensureDir(splitLogsDir(root));
  const logAbs = path.join(root, logRel);
  await fs.writeFile(logAbs, '', { flag: 'a', mode: 0o600 }).catch(() => {});
  const envPairs = [];
  const passKeys = ['HOME', 'PATH', 'TERM', 'LANG', 'TMPDIR', 'PREFIX', 'VENICE_GUEST_ENDPOINT', 'TERMUX_CODE_SPLIT_BACKEND'];
  for (const key of passKeys) {
    if (extraEnv[key] !== undefined) envPairs.push(shq(key) + '=' + shq(extraEnv[key]));
    else if (process.env[key] !== undefined) envPairs.push(shq(key) + '=' + shq(process.env[key]));
  }
  for (const [key, value] of Object.entries(childEnv)) {
    if (value !== undefined) envPairs.push(shq(key) + '=' + shq(value));
  }
  const command = `cd ${shq(root)} && exec env ${envPairs.join(' ')} ${shq(process.execPath)} ${argv.map(shq).join(' ')}`;
  const inTmux = Boolean(process.env.TMUX);
  const sessionName = `termux-code-splits-${process.pid}`;
  let res;
  if (inTmux) {
    res = spawnSync('tmux', ['new-window', '-d', '-P', '-F', '#{window_id} #{pane_id}', '-n', `split-${record.number}`, '-c', root, command], { encoding: 'utf8', timeout: 4000 });
    if (res.status !== 0) return null;
    const [target, paneTarget] = String(res.stdout || '').trim().split(/\s+/);
    if (!target) return null;
    return { backend: 'tmux', target, paneTarget: paneTarget || target, tmuxSession: null, createdTmuxSession: false, log: logRel };
  }
  // Outside tmux: make a private detached tmux session so a real window exists
  // and is cleaned up with this CLI session.
  res = spawnSync('tmux', ['new-session', '-d', '-P', '-F', '#{window_id} #{pane_id}', '-s', sessionName, '-n', `split-${record.number}`, '-c', root, command], { encoding: 'utf8', timeout: 4000 });
  if (res.status !== 0) return null;
  const [target, paneTarget] = String(res.stdout || '').trim().split(/\s+/);
  if (!target) return null;
  return { backend: 'tmux', target, paneTarget: paneTarget || target, tmuxSession: sessionName, createdTmuxSession: true, log: logRel };
}

export async function launchSplitSession({
  root, record, binPath, prompt = '', together = false, waitNote = false,
  extraArgs = [], extraEnv = {},
} = {}) {
  if (!record?.id) throw new Error('split record is required');
  const argv = childArgv({ binPath, record, extraArgs });
  const logRel = splitLogRel(root, record.id);
  const childEnv = splitChildEnv(record, { prompt, together, waitNote, extraEnv });
  const forced = String(process.env.TERMUX_CODE_SPLIT_BACKEND || '').toLowerCase();
  const wantTmux = forced === 'tmux' || (forced !== 'detached' && tmuxBinaryAvailable());
  let launched = null;
  if (wantTmux) {
    const tmuxLaunch = await launchTmux({ root, record, binPath, argv, childEnv, logRel, extraEnv });
    if (tmuxLaunch) {
      launched = tmuxLaunch;
      // Mirror the window output into the live log for easy viewing/tests.
      const cmd = `cat >> ${shq(path.join(root, logRel))}`;
      spawnSync('tmux', ['pipe-pane', '-t', tmuxLaunch.paneTarget || tmuxLaunch.target, cmd], { encoding: 'utf8', timeout: 2000 });
      const entry = { kind: 'tmux', splitId: record.id, root, ...tmuxLaunch };
      owned.set(record.id, entry);
      installSplitExitHook();
    }
  }
  if (!launched) {
    launched = await launchDetached({ root, record, binPath, argv, childEnv, logRel });
  }
  const patch = {
    backend: launched.backend,
    pid: launched.pid ?? null,
    tmuxTarget: launched.target || null,
    tmuxSession: launched.tmuxSession || null,
    createdTmuxSession: launched.createdTmuxSession === true,
    log: launched.log || logRel,
    state: 'starting',
    activity: prompt ? `starting prompt: ${cleanLine(prompt, 80)}` : 'waiting for a prompt',
  };
  const saved = await updateSplitRecord(root, record.id, patch);
  return { ...launched, record: saved || { ...record, ...patch } };
}

function tmuxSessionAlive(name) {
  if (!name) return false;
  const r = spawnSync('tmux', ['has-session', '-t', String(name)], { encoding: 'utf8', timeout: 1500 });
  return r.status === 0;
}

export async function stopSplitSession(root, record) {
  if (!record?.id) return { ok: false, error: 'missing record' };
  const entry = owned.get(record.id);
  const isTmux = entry?.kind === 'tmux' || record.backend === 'tmux' || Boolean(record.tmuxTarget || record.tmuxSession);
  if (isTmux) {
    const targetRecord = entry && entry.kind === 'tmux' ? entry : record;
    killTmuxOwned({
      tmuxTarget: targetRecord.tmuxTarget || record.tmuxTarget || null,
      tmuxSession: targetRecord.tmuxSession || record.tmuxSession || null,
      createdTmuxSession: targetRecord.createdTmuxSession === true || record.createdTmuxSession === true,
    });
    if (entry) owned.delete(record.id);
    const target = targetRecord.tmuxTarget || record.tmuxTarget || null;
    const sessionName = targetRecord.tmuxSession || record.tmuxSession || null;
    const created = targetRecord.createdTmuxSession === true || record.createdTmuxSession === true;
    // Verify the real tmux state before reporting a close: another
    // process may have opened this window, so the in-memory `owned` map
    // is not proof that it stopped.
    const stillTarget = target ? tmuxTargetAlive(target) : false;
    const stillSession = created && sessionName ? tmuxSessionAlive(sessionName) : false;
    if (stillTarget || stillSession) {
      const saved = await updateSplitRecord(root, record.id, {
        state: 'failed', closed: false, activity: 'close failed: tmux window still running',
      }).catch(() => null);
      return { ok: false, error: 'tmux window is still running', record: saved || record };
    }
    const saved = await updateSplitRecord(root, record.id, {
      state: 'closed', closed: true, activity: 'closed',
    });
    return { ok: true, record: saved };
  }
  let alive = isSplitRecordAlive(record);
  if (entry) {
    await stopSessionChild(`split-${record.id}`).catch(() => {});
    killOwnedProcess(entry, 'SIGTERM');
    for (let i = 0; i < 30 && pidAlive(entry.pid); i += 1) await new Promise((r) => setTimeout(r, 50));
    if (pidAlive(entry.pid)) killOwnedProcess(entry, 'SIGKILL');
    owned.delete(record.id);
  }
  const pid = Number(record.pid);
  if (Number.isInteger(pid) && pid > 1 && pidAlive(pid)) {
    try { process.kill(process.platform === 'win32' ? pid : -pid, 'SIGTERM'); } catch { try { process.kill(pid, 'SIGTERM'); } catch { /* gone */ } }
    for (let i = 0; i < 30 && pidAlive(pid); i += 1) await new Promise((r) => setTimeout(r, 50));
    if (pidAlive(pid)) {
      try { process.kill(process.platform === 'win32' ? pid : -pid, 'SIGKILL'); } catch { try { process.kill(pid, 'SIGKILL'); } catch { /* gone */ } }
    }
  }
  alive = pidAlive(pid);
  const saved = await updateSplitRecord(root, record.id, {
    state: alive ? 'failed' : 'closed', closed: !alive, activity: 'closed',
  });
  return { ok: !alive, record: saved };
}

export async function closeAllOwnedSplits(root = null) {
  const ids = [...owned.keys()];
  for (const id of ids) {
    const entry = owned.get(id);
    if (entry?.kind === 'tmux') {
      killTmuxOwned(entry);
      owned.delete(id);
      if (root) await updateSplitRecord(root, id, { state: 'closed', closed: true, activity: 'closed' }).catch(() => {});
      continue;
    }
    await stopSessionChild(`split-${id}`).catch(() => {});
    killOwnedProcess(entry, 'SIGTERM');
    owned.delete(id);
    if (root) await updateSplitRecord(root, id, { state: 'closed', closed: true, activity: 'closed' }).catch(() => {});
  }
}

export function splitBackendName() {
  const forced = String(process.env.TERMUX_CODE_SPLIT_BACKEND || '').toLowerCase();
  if (forced === 'detached') return 'detached';
  if (forced === 'tmux') return 'tmux';
  return tmuxBinaryAvailable() ? 'tmux' : 'detached';
}

export function splitLogTail(root, record, maxChars = 4000) {
  try {
    if (!record?.log) return '';
    const abs = path.resolve(root, record.log);
    if (!abs.startsWith(path.resolve(root) + path.sep)) return '';
    const text = spawnSync('tail', ['-c', String(maxChars), abs], { encoding: 'utf8', timeout: 1500 });
    return text.status === 0 ? String(text.stdout || '') : '';
  } catch { return ''; }
}
