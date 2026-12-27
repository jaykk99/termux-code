/**
 * Quiet startup (J 2026-12-21, updated 2026-12-27): a fresh launch never
 * queues "continue" and never adopts the old session, and the owner still
 * sees one short notice about unfinished work. A queued follow-up saved
 * with "kept for next launch" is restored once on the next normal launch
 * and then archived, so it runs and cannot repeat on later launches.
 *
 * A hot-update re-exec is mid-task, not a new start: it keeps its resume
 * prompt and any live queued follow-ups.
 */
import { archiveQueue, loadQueue } from './message-queue.mjs';
import { checkpointProgressLine, listOpenCheckpoints } from './task-checkpoint.mjs';

export async function prepareQuietStartup({ root, queue, hotResume = false, supervisorResume = false, showUnfinished = true } = {}) {
  const result = { notice: null, restoredItems: 0, archivedQueue: false };
  if (hotResume) {
    const saved = await loadQueue(root).catch(() => null);
    for (const item of saved?.items || []) {
      if (String(item).trim().toLowerCase() === 'continue') continue;
      if (queue.push(item) !== null) result.restoredItems += 1;
    }
  } else {
    const saved = await loadQueue(root).catch(() => null);
    for (const item of saved?.items || []) {
      if (String(item).trim().toLowerCase() === 'continue') continue;
      if (queue.push(item) !== null) result.restoredItems += 1;
    }
    const archived = await archiveQueue(root).catch(() => ({ archived: false }));
    result.archivedQueue = Boolean(archived.archived);
  }
  if (!hotResume && !supervisorResume && showUnfinished) {
    const open = await listOpenCheckpoints(root).catch(() => []);
    const unfinished = open[0] || null;
    if (unfinished) {
      const progress = checkpointProgressLine(unfinished);
      result.notice = `Unfinished task available${progress ? ` (${progress})` : ''}; /resume picks it up, or /new starts fresh.`;
    }
  }
  return result;
}
