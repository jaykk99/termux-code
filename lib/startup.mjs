/**
 * Quiet startup (J 2026-12-21): a fresh launch starts with an empty queue.
 * A checkpoint or an old queue file on disk never queues "continue", never
 * adopts the old session and never sends old follow-ups by itself. The owner
 * sees one short notice that unfinished work is available and resumes it
 * explicitly (typing continue, /resume, or --resume).
 *
 * A hot-update re-exec is mid-task, not a new start: it keeps its resume
 * prompt and any live queued follow-ups.
 */
import { archiveQueue, loadQueue } from './message-queue.mjs';
import { checkpointProgressLine, listOpenCheckpoints } from './task-checkpoint.mjs';

export async function prepareQuietStartup({ root, queue, hotResume = false, supervisorResume = false } = {}) {
  const result = { notice: null, restoredItems: 0, archivedQueue: false };
  if (hotResume) {
    const saved = await loadQueue(root).catch(() => null);
    for (const item of saved?.items || []) {
      if (String(item).trim().toLowerCase() === 'continue') continue;
      if (queue.push(item) !== null) result.restoredItems += 1;
    }
  } else {
    const archived = await archiveQueue(root).catch(() => ({ archived: false }));
    result.archivedQueue = Boolean(archived.archived);
  }
  if (!hotResume && !supervisorResume) {
    const open = await listOpenCheckpoints(root).catch(() => []);
    const unfinished = open[0] || null;
    if (unfinished) {
      const progress = checkpointProgressLine(unfinished);
      result.notice = `Unfinished task available${progress ? ` (${progress})` : ''}; type continue or /resume to resume it, or /new to start fresh.`;
    }
  }
  return result;
}
