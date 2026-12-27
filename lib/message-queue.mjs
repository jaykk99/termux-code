/**
 * Messages typed while a task is running.
 *
 * J (2026-12-17): "if I already have something running like a prompt then I
 * could have another message that sends after the task is done. So like
 * let's say I started a task and I type continue when it's not done the task
 * when it's done it'll do on the continue prompt."
 *
 * The queue is deliberately dumb storage plus the /queue command language.
 * A queued message is kept exactly as typed and only interpreted when it
 * reaches the front and is sent as the next prompt — slash commands, shell
 * escapes, @file mentions and manifest/AGENTS.md blocks all apply at send
 * time, in order, through the same path as a message typed at an idle
 * prompt. The one exception is /queue itself, which is a control for the
 * queue and acts the moment it is typed, running task or not.
 *
 * Ctrl-C interrupts the running task and HOLDS the queue: nothing queued
 * is dropped, and nothing queued auto-sends after an interrupt either.
 * /queue send releases it; typing a normal message at the prompt appends
 * behind the held queue and releases the whole line in order.
 */
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';


export const QUEUE_LIMIT = 50;

/** One-line preview of a queued message for the queue display. */
export function queuePreview(text, max = 90) {
  const lines = String(text ?? '').split('\n');
  const first = lines[0].trim().replace(/\s+/g, ' ');
  const extra = lines.length > 1 ? ` (+${lines.length - 1} more line${lines.length > 2 ? 's' : ''})` : '';
  const room = Math.max(10, max - extra.length);
  const clipped = first.length > room ? first.slice(0, room - 1).trimEnd() + '…' : first;
  return (clipped || '(empty)') + extra;
}

export class MessageQueue {
  constructor({ limit = QUEUE_LIMIT } = {}) {
    this.limit = limit;
    this.items = [];
    // Held after Ctrl-C: kept, shown, but not auto-sent until released.
    this.held = false;
    // Saved session this queue belongs to (restored queues stay tied to it).
    this.sessionId = null;
  }

  get size() {
    return this.items.length;
  }

  /** Queue one message as typed. Returns the new size, or null if refused. */
  push(text) {
    const value = String(text ?? '');
    if (!value.trim()) return null;
    if (this.items.length >= this.limit) return null;
    this.items.push(value);
    return this.items.length;
  }

  /** Take the next message to send, or null when empty/held. */
  next() {
    if (this.held || !this.items.length) return null;
    return this.items.shift();
  }

  peek() {
    return this.items[0] ?? null;
  }

  list() {
    return [...this.items];
  }

  removeLast() {
    return this.items.pop() ?? null;
  }

  /** Remove by 1-based position, as shown by /queue. */
  removeAt(position) {
    const index = Number(position) - 1;
    if (!Number.isInteger(index) || index < 0 || index >= this.items.length) return null;
    return this.items.splice(index, 1)[0];
  }

  clear() {
    const dropped = this.items.length;
    this.items = [];
    return dropped;
  }
}

/**
 * Parse a /queue control. Returns null for anything that is not /queue,
 * so ordinary messages (including other slash commands) queue untouched.
 */
export function parseQueueCommand(input) {
  const text = String(input ?? '').trim();
  const match = /^\/queue(?:\s+([\s\S]*))?$/i.exec(text);
  if (!match) return null;
  const rest = (match[1] || '').trim().toLowerCase();
  if (!rest || rest === 'list' || rest === 'show' || rest === 'status') return { action: 'list' };
  if (rest === 'clear' || rest === 'clear all' || rest === 'remove all' || rest === 'empty') {
    return { action: 'clear' };
  }
  if (['remove-last', 'remove last', 'pop', 'drop-last', 'drop last', 'undo'].includes(rest)) {
    return { action: 'remove-last' };
  }
  const remove = /^remove\s+(\d+)$/.exec(rest);
  if (remove) return { action: 'remove', position: Number(remove[1]) };
  if (['send', 'resume', 'go', 'run', 'release'].includes(rest)) return { action: 'send' };
  return { action: 'usage' };
}

export const QUEUE_USAGE =
  'usage: /queue (see queued messages) · /queue remove-last · /queue remove <n> · /queue clear · /queue send (release a queue held by ctrl-c)';

/** Plain display lines for the queue; the caller colours them. */
export function formatQueueLines(queue, { running = false } = {}) {
  const items = queue.list();
  if (!items.length) {
    return [running
      ? 'queue is empty. Type a message and press Enter to queue it after this task.'
      : 'queue is empty. While a task runs, type a message and press Enter to queue it.'];
  }
  const state = queue.held
    ? 'held after ctrl-c, not auto-sending'
    : running
      ? 'sends in order when this task finishes'
      : 'sends next, in order';
  const lines = [`queued (${items.length}) · ${state}:`];
  items.forEach((item, i) => lines.push(`  ${i + 1}. ${queuePreview(item)}`));
  lines.push(queue.held
    ? '  /queue send runs them · /queue remove-last drops the last · /queue clear drops all'
    : '  /queue remove-last drops the last · /queue clear drops all');
  return lines;
}

/**
 * Apply one /queue control and return the lines to show. Works the same
 * while a task runs and at an idle prompt.
 */
export function applyQueueCommand(queue, command, { running = false } = {}) {
  switch (command?.action) {
    case 'list':
      return formatQueueLines(queue, { running });
    case 'clear': {
      const dropped = queue.clear();
      return [dropped
        ? `queue cleared: dropped ${dropped} queued message${dropped === 1 ? '' : 's'}.`
        : 'queue is already empty.'];
    }
    case 'remove-last': {
      const removed = queue.removeLast();
      return [removed === null
        ? 'queue is empty; nothing to remove.'
        : `removed last queued message: ${queuePreview(removed)} (${queue.size} left)`];
    }
    case 'remove': {
      const removed = queue.removeAt(command.position);
      return [removed === null
        ? `no queued message ${command.position}; ${queue.size} in the queue.`
        : `removed queued message ${command.position}: ${queuePreview(removed)} (${queue.size} left)`];
    }
    case 'send': {
      if (!queue.size) return ['queue is empty; nothing to send.'];
      const wasHeld = queue.held;
      queue.held = false;
      return [running
        ? `queue released: ${queue.size} queued message${queue.size === 1 ? '' : 's'} will send in order when this task finishes.`
        : wasHeld
          ? `queue released: sending ${queue.size} queued message${queue.size === 1 ? '' : 's'} in order now.`
          : `queue already sending: ${queue.size} queued message${queue.size === 1 ? '' : 's'} in order.`];
    }
    default:
      return [QUEUE_USAGE];
  }
}

/**
 * The line shown the moment a message is queued mid-task, so the screen
 * always says how many are waiting and what the last one was.
 */
export function queuedLine(queue, text, { running = true } = {}) {
  const when = queue.held
    ? 'held after ctrl-c; /queue send releases it'
    : running
      ? 'sends when this task finishes'
      : 'sends next';
  return `queued (${queue.size}): ${queuePreview(text)} · ${when} · /queue to see, /queue clear to drop`;
}

/**
 * Queue persistence (J 2026-12-19): the sidecar is bounded and workspace-
 * scoped. A normal startup never restores it (quiet start, 2026-12-21):
 * only a mid-task hot-update re-exec keeps the live follow-ups, and a
 * stale file is archived out of the way so old notes cannot come back.
 */

export const QUEUE_FILE = '.termux-code/queue.json';
const QUEUE_ITEM_LIMIT = 20000;

export async function saveQueue(root, queue, { sessionId = null } = {}) {
  try {
    const file = path.join(path.resolve(root), QUEUE_FILE);
    await fs.mkdir(path.dirname(file), { recursive: true });
    const payload = JSON.stringify({
      version: 1, sessionId, held: queue.held === true,
      items: queue.list().slice(0, QUEUE_LIMIT).map((t) => { const text = String(t); return text.length > QUEUE_ITEM_LIMIT ? `${text.slice(0, QUEUE_ITEM_LIMIT)}\n[TRUNCATED queued message: original ${text.length} chars, tail lost, ask J before acting on amounts]` : text; }),
      updated: new Date().toISOString(),
    });
    const tmp = `${file}.${randomUUID()}.tmp`;
    const handle = await fs.open(tmp, 'wx', 0o600);
    try { await handle.writeFile(payload, 'utf8'); await handle.sync().catch(() => {}); }
    finally { await handle.close(); }
    await fs.rename(tmp, file);
    return true;
  } catch { return false; }
}

/** Move a stale queue sidecar aside so a fresh start cannot restore it. */
export async function archiveQueue(root) {
  const dir = path.join(path.resolve(root), '.termux-code');
  const file = path.join(dir, 'queue.json');
  const archived = path.join(dir, 'queue.json.archived');
  try {
    const stat = await fs.lstat(file);
    if (!stat.isFile()) return { archived: false, archivedPath: null };
    await fs.rm(archived, { force: true }).catch(() => {});
    await fs.rename(file, archived);
    return { archived: true, archivedPath: archived };
  } catch { return { archived: false, archivedPath: null }; }
}

export async function loadQueue(root) {
  try {
    const file = path.join(path.resolve(root), QUEUE_FILE);
    const stat = await fs.lstat(file);
    if (!stat.isFile() || stat.size > 256 * 1024) return null;
    const record = JSON.parse(await fs.readFile(file, 'utf8'));
    if (!record || record.version !== 1 || !Array.isArray(record.items)) return null;
    return {
      sessionId: typeof record.sessionId === 'string' ? record.sessionId : null,
      held: record.held === true,
      items: record.items.filter((t) => typeof t === 'string' && t.trim()).slice(0, QUEUE_LIMIT),
    };
  } catch { return null; }
}
