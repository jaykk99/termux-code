/**
 * Quiet startup (J 2026-12-21, updated 2026-12-27): a fresh launch never
 * queues "continue" and never adopts the old session, and the owner still
 * sees one short notice about unfinished work. A queued follow-up saved
 * with "kept for next launch" is restored once on the next normal launch
 * HELD, tied to its saved session id, and then archived. Owner decision:
 * the app must never auto-send a saved queue.
 *
 * A hot-update re-exec is mid-task, not a new start: it keeps its resume
 * prompt and any live queued follow-ups.
 */
import { archiveQueue, loadQueue } from './message-queue.mjs';
import { checkpointProgressLine, listOpenCheckpoints } from './task-checkpoint.mjs';

export async function prepareQuietStartup({ root, queue, hotResume = false, supervisorResume = false, showUnfinished = true } = {}) {
  const result = { notice: null, restoredItems: 0, archivedQueue: false, held: false, sessionId: null };
  if (hotResume) {
    const saved = await loadQueue(root).catch(() => null);
    for (const item of saved?.items || []) {
      if (String(item).trim().toLowerCase() === 'continue') continue;
      if (queue.push(item) !== null) result.restoredItems += 1;
    }
    if (saved?.sessionId) {
      queue.sessionId = saved.sessionId;
      result.sessionId = saved.sessionId;
    }
    if (saved?.held === true) {
      queue.held = true;
      result.held = true;
    }
  } else {
    const saved = await loadQueue(root).catch(() => null);
    for (const item of saved?.items || []) {
      if (String(item).trim().toLowerCase() === 'continue') continue;
      if (queue.push(item) !== null) result.restoredItems += 1;
    }
    if (result.restoredItems > 0) {
      // Restored saved work is always held: the next normal launch must
      // never auto-send it into a fresh session.
      queue.held = true;
      queue.sessionId = saved?.sessionId || null;
      result.held = true;
      result.sessionId = queue.sessionId;
      const who = saved?.sessionId ? ` for session ${saved.sessionId}` : '';
      result.notice = `Restored ${result.restoredItems} held queued message${result.restoredItems === 1 ? '' : 's'}${who}; not sent automatically. /queue shows it.`;
    }
    const archived = await archiveQueue(root).catch(() => ({ archived: false }));
    result.archivedQueue = Boolean(archived.archived);
  }
  if (!hotResume && !supervisorResume && showUnfinished) {
    const open = await listOpenCheckpoints(root).catch(() => []);
    const unfinished = open[0] || null;
    if (unfinished) {
      const progress = checkpointProgressLine(unfinished);
      const unfinishedNotice = `Unfinished task available${progress ? ` (${progress})` : ''}; /resume picks it up, or /new starts fresh.`;
      result.notice = result.notice ? `${unfinishedNotice} ${result.notice}` : unfinishedNotice;
    }
  }
  return result;
}
