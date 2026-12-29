/**
 * Structured todo list for a long turn.
 *
 * The older `todo` tool stores a flat checklist in the workspace. This module
 * is the session-shaped list the model updates with `todo_write`: every item
 * has a content string and one of pending / in_progress / completed, plus the
 * extension `blocked` for an item that genuinely cannot be finished (the
 * finish gate treats it as accounted for, not as done).
 *
 * Exactly one item may be in_progress at a time. Validation is shared by the
 * tool, the session restore path and the finish gate so all three agree.
 */

import { PLAN_STEPS_MAX } from './task-plan.mjs';

export const TODO_STATUSES = Object.freeze(['pending', 'in_progress', 'completed', 'blocked']);
export const TODO_LIMIT = PLAN_STEPS_MAX;
export const TODO_CHARS = 300;

function clean(value) {
  return String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, TODO_CHARS);
}

/**
 * A completion the model wrote into the text instead of the status field:
 * "✓ Run the tests" with status pending. Small models do this after they
 * finish a step (live 2026-12-10: a resumed run marked all four items
 * with ✓ in the text, left every status pending, and died `todos_open`
 * even though a local check had passed). The text is the model's own
 * claim that the step is done, so honour it: strip the marker and treat
 * the item as completed. Only a leading marker counts, and only when the
 * status does not already say otherwise (an explicit in_progress or
 * blocked is left alone — the marker there is noise, not a verdict).
 */
// Optional numbering before the marker: live 2026-12-16 a research run
// wrote "1. [x] Fetch ..." items, every one done-marked, and died
// todos_open because the marker was not at position zero.
const DONE_MARK = /^(?:\d+[.)]\s*)?(?:✓|✔|☑|✅|\[x\]|\[X\])\s*/;
function doneMarked(content) {
  return DONE_MARK.test(content);
}

function stripDoneMark(content) {
  return content.replace(DONE_MARK, '').trim();
}

/** Validate and normalise items; returns {ok, items} or {ok:false,error}. */
export function validateTodos(input) {
  if (!Array.isArray(input)) return { ok: false, error: 'items must be an array of {content, status} objects.' };
  if (input.length > TODO_LIMIT) return { ok: false, error: `At most ${TODO_LIMIT} todo items are allowed.` };
  const items = [];
  let inProgress = 0;
  for (const [index, raw] of input.entries()) {
    // A plain string is a step with no status yet. Small models keep
    // sending string items on the first attempt (live 2026-12-10: two
    // runs burned a full Horde round-trip on INVALID_ARGS before the
    // repair note taught them the object shape). Coerce instead of
    // rejecting: the older `todo` tool already accepts strings.
    if (typeof raw === 'string') {
      const content = clean(raw);
      if (!content) return { ok: false, error: `item ${index + 1} needs non-empty content.` };
      if (doneMarked(content) && stripDoneMark(content)) {
        items.push({ content: stripDoneMark(content), status: 'completed' });
        continue;
      }
      items.push({ content, status: 'pending' });
      continue;
    }
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      return { ok: false, error: `item ${index + 1} must be an object with content and status.` };
    }
    // The text under another name (text/title/task) is the same step.
    const content = clean(raw.content ?? raw.text ?? raw.title ?? raw.task ?? raw.name);
    if (!content) return { ok: false, error: `item ${index + 1} needs non-empty content.` };
    // Accept the boolean `done` field too: models often send {content, done:true}
    // and the old validator only read `status`, so the list never changed and
    // todo_write repeated "No change" until the finish gate killed the turn.
    const rawStatus = raw.status !== undefined && raw.status !== null ? raw.status : null;
    const statusInput = rawStatus !== null
      ? rawStatus
      : (typeof raw.done === 'boolean' ? (raw.done ? 'completed' : 'pending')
        : (raw.done !== undefined && raw.done !== null ? raw.done : 'pending'));
    let status = String(statusInput)
      .trim().toLowerCase().replace(/[\s-]+/g, '_');
    // Status words models use instead of the enum, mapped to it.
    status = {
      done: 'completed', complete: 'completed', finished: 'completed',
      doing: 'in_progress', active: 'in_progress', wip: 'in_progress', working: 'in_progress',
      todo: 'pending', not_started: 'pending', open: 'pending', queued: 'pending',
      stuck: 'blocked',
    }[status] || status;
    if (!TODO_STATUSES.includes(status)) {
      return { ok: false, error: `item ${index + 1} status must be pending, in_progress, completed or blocked, got ${JSON.stringify(rawStatus ?? raw.done)}.` };
    }
    // An explicit boolean done:true wins over a defaulted pending status; an
    // explicit status value (e.g. in_progress/blocked) is still respected.
    if (raw.done === true && status === 'pending') status = 'completed';
    if (status === 'pending' && doneMarked(content) && stripDoneMark(content)) {
      status = 'completed';
      items.push({ content: stripDoneMark(content), status });
      continue;
    }
    if (status === 'in_progress') inProgress += 1;
    items.push({ content, status });
  }
  if (inProgress > 1) return { ok: false, error: 'Only one item may be in_progress at a time; mark the others pending or completed and resend the full list.' };
  return { ok: true, items };
}

/**
 * The full error a failed todo_write returns to the model. The bare
 * validation reason used to be the whole message, and a model marking one
 * item done would send `[{status: "completed"}]` — no content — then loop
 * on the same failure until the finish gate killed the run (live
 * 2026-12-10: research.md was saved and cited, but the run died
 * `todos_open` because its todo_write updates kept failing). The repair
 * note states the contract: the FULL list, every item with content, on
 * every update — there is no partial update.
 */
export function todoWriteError(error) {
  return `todo_write needs a valid list: ${error} Send the full list again, every item as {"content": "...", "status": "pending"|"in_progress"|"completed"|"blocked"} — content is required on every item, even one you are only marking done. To mark an item done, resend the whole list with that item's status "completed".`;
}

/** Normalise whatever was saved in a session; invalid records become []. */
export function restoreTodos(value) {
  const parsed = validateTodos(value);
  return parsed.ok ? parsed.items : [];
}

export function todoCounts(items = []) {
  const counts = { pending: 0, in_progress: 0, completed: 0, blocked: 0 };
  for (const item of items) if (counts[item.status] !== undefined) counts[item.status] += 1;
  return counts;
}

export function renderTodos(items = []) {
  if (!items.length) return 'No todos recorded. Use todo_write with a short list of steps.';
  const mark = { pending: '[ ]', in_progress: '[~]', completed: '[x]', blocked: '[!]' };
  const lines = items.map((item, i) => `${mark[item.status] || '[ ]'} ${i + 1}. ${item.content}`);
  const c = todoCounts(items);
  lines.push('');
  lines.push(`${c.completed}/${items.length} completed` +
    (c.in_progress ? ` · ${c.in_progress} in progress` : '') +
    (c.blocked ? ` · ${c.blocked} blocked` : '') +
    (c.pending ? ` · ${c.pending} pending` : ''));
  return lines.join('\n');
}

/** Compact status-line text: `todos 1/3 · doing X`. */
export function todoStatus(items = []) {
  if (!items.length) return '';
  const c = todoCounts(items);
  const active = items.find((i) => i.status === 'in_progress');
  return `todos ${c.completed}/${items.length}` + (active ? ` · ${active.content}` : c.blocked ? ` · ${c.blocked} blocked` : '');
}

/** Convert to the plan board shape used by task reports/checkpoints. */
export function todosToPlan(items = []) {
  // Blocked is accounted for, not done: it keeps its own flag so reports
  // never count it in the done column.
  return items.map((i) => ({
    text: i.content,
    done: i.status === 'completed',
    ...(i.status === 'blocked' ? { blocked: true } : {}),
  }));
}

/**
 * Mark every open item completed, leaving blocked items blocked. Used
 * when a turn concludes verified despite unticked items: the passing
 * check outranked the bookkeeping at the finish gate, so the session
 * list must not keep the finished task's items open to trap the next
 * turn (live shape 2026-12-16: verified run left 0/2 pending, and the
 * next plain-chat turn then died todos_open with no answer).
 */
export function completeOpenTodos(items = []) {
  return items.map((i) => (i.status === 'pending' || i.status === 'in_progress'
    ? { ...i, status: 'completed' }
    : { ...i }));
}

/**
 * Finish gate. `open` is every item not completed or explicitly blocked.
 * An absent list is left to the start-of-turn plan gate, so legacy work and
 * one-step requests can finish without inventing a todo_write call.
 */
export function todoFinishGate(items = []) {
  // An absent new-style list is the start-of-turn gate's problem, not a
  // reason to trap the final answer: older work (and the legacy `todo`
  // tool) must still be able to finish without inventing todo_write calls.
  if (!items.length) return null;
  const open = items.filter((i) => i.status === 'pending' || i.status === 'in_progress');
  return open.length ? { needed: false, open } : null;
}

/** Heuristic for "this request clearly has several parts". */
export function requestNeedsTodos(text) {
  const value = String(text ?? '');
  if (!value.trim()) return false;
  if (/^\s*(?:\d+[.)]|[-*]\s+\S)/m.test(value)) return true;
  // Explicit sequencing, not every "and" in a sentence: effort/style notes
  // appended to a prompt often contain that word and must not invent a plan.
  if (/\b(first|then|next|after that|finally)\b[^.!?]{0,160}\b(then|next|after that|finally)\b/i.test(value)) return true;
  if (/\b(add|build|create|implement|fix|refactor|migrate|audit|test)\b[^.!?]{0,120}(?:,|\band\b|\bplus\b)[^.!?]{0,120}\b(add|build|create|implement|fix|refactor|migrate|audit|test|verify|check|document)\b/i.test(value)) return true;
  return false;
}

/** The message sent when work started without a list. */
export const TODO_FIRST_NUDGE =
  'This request has several steps. Before changing anything else, call todo_write with a short list ' +
  '(3-6 concrete items, each pending or in_progress). Keep it current as you work.';

/** True when an open item still asks for work not covered by a passing check. */
export function openTodosNeedFinishNudge(items = [], { prompt = '', checkPassed = false, files = [] } = {}) {
  const delivered = new Set((files || [])
    .map((p) => String(p ?? '').replace(/\\/g, '/').replace(/^\.\//, ''))
    .filter(Boolean));
  const askedResearch = /\b(?:research|investigate|explore|survey|compare|analy[sz]e|find out|look up|read (?:the )?(?:docs|documentation))\b/i.test(String(prompt || ''));
  const verifyOnly = /^(?:run|test|verify|check|confirm|validate|execute|lint|build|screenshot)\b/i;
  const mutating = /\b(?:write|create|add|implement|make|edit|fix|update|remove|delete|refactor|document|report|describe|explain|copy|move|rename|deploy|install|save)\b/i;
  const explore = /\b(?:research|investigate|explore|inspect|look up|search|review|understand|learn|study|read)\b/i;
  const writeVerb = /^(?:write|create|add|implement|make|edit|fix|update|remove|delete|refactor|copy|move|rename|save)\b/i;
  return (items || []).some((item) => {
    const text = clean(item?.content ?? item?.text ?? item);
    if (!text) return false;
    const paths = [...text.matchAll(/[\w./-]+\.(?:mjs|cjs|js|ts|tsx|jsx|json|md|txt|py|html|css|sh|yml|yaml)\b/gi)]
      .map((m) => m[0].replace(/^\.\//, '').replace(/\\/g, '/'));
    const missing = paths.filter((p) => !delivered.has(p));
    // A run/verify item is covered by a passing check when its named files
    // already exist. An item that also asks to write or document is not.
    if (verifyOnly.test(text) && !mutating.test(text)) return !checkPassed || missing.length > 0;
    // A model-invented research/read item is bookkeeping once the check
    // passed, unless the user actually asked for research.
    if (explore.test(text) && !mutating.test(text)) return !checkPassed || askedResearch;
    // Writing/creating named files is covered only when all named files landed.
    if (paths.length && !missing.length && writeVerb.test(text)) return false;
    if (paths.length && missing.length) return true;
    return true;
  });
}

/** The message sent when the model tries to finish with open items. */
export function todoFinishNudge(open) {
  const names = open.slice(0, 6).map((i) => `"${i.content}"`).join(', ');
  // Name the next action, not just the list. A small model that stalled
  // after planning (live 2026-12-10: checklist and LRU runs wrote the
  // list, then read/listed the empty directory twice and died todos_open
  // with zero edits) does not recover from a bare list of open items —
  // it needs the concrete next call spelled out.
  const next = open[0]?.content ? ` Next step: "${open[0].content}". Do it now with a tool call (write_file, edit_file, or bash), then update the list with todo_write. Do not call list_dir or read_file again before making a change.` : '';
  return `You cannot finish yet: todo_write still has open item(s): ${names}${open.length > 6 ? ` (+${open.length - 6} more)` : ''}. ` +
    'Complete each item, or mark it blocked with the concrete reason in its content and status "blocked". ' +
    `Then give the final answer again.${next}`;
}
