/**
 * Plan file: `/plan <task>` writes `.termux-code/plans/<id>.md` and pins its
 * checklist as ordinary work context. There is no permission gate and no
 * yes/no prompt: work carries on in auto-approve mode.
 */
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { writeFileAtomic } from './atomic-write.mjs';

export const PLAN_DIR = '.termux-code/plans';
export const PLAN_STEP_MAX = 100;

function slug(text) {
  return String(text || 'plan').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'plan';
}

export function planId(task, now = new Date()) {
  const stamp = now.getTime().toString(36);
  const rand = randomUUID().replace(/-/g, '').slice(0, 4);
  return `${slug(task)}-${stamp}-${rand}`;
}

/**
 * Derive a short checklist from the task. Explicit bullets or numbered lines
 * win; otherwise split sentences; always at least one step.
 */
export function checklistFromTask(task, { maxSteps = 12 } = {}) {
  const src = String(task ?? '').trim();
  const allLines = src.split(/\r?\n/);
  const bulletLines = allLines.filter((line) => /^\s*(?:[-*+]|\d+[.)])\s+/.test(line));
  let raw;
  if (bulletLines.length) {
    raw = allLines.map((line) => line.replace(/^\s*(?:[-*+]|\d+[.)])\s+/, '').trim()).filter(Boolean);
  } else {
    raw = src.split(/(?<=[.!?;])\s+|\r?\n+/).map((s) => s.trim()).filter(Boolean);
  }
  const steps = [];
  for (const item of raw.length ? raw : ['Complete the task']) {
    const text = item.replace(/\s+/g, ' ').trim().slice(0, 200);
    if (text && !steps.includes(text)) steps.push(text);
    if (steps.length >= maxSteps) break;
  }
  return steps.length ? steps : ['Complete the task: ' + src.slice(0, 180)];
}

export function renderPlanFile({ id, task, steps, createdAt = new Date().toISOString() }) {
  const lines = [
    `# Plan ${id}`,
    '',
    `Created: ${createdAt}`,
    '',
    '## Task',
    '',
    String(task ?? '').trim(),
    '',
    '## Checklist',
    '',
    ...steps.map((s) => `- [ ] ${s}`),
    '',
  ];
  return lines.join('\n');
}

export function parsePlanChecklist(markdown) {
  const steps = [];
  for (const line of String(markdown ?? '').split(/\r?\n/)) {
    const m = /^\s*[-*]\s*\[( |x|X)\]\s+(.+?)\s*$/.exec(line);
    if (m) steps.push({ text: m[2].slice(0, 200), done: m[1].toLowerCase() === 'x' });
  }
  return steps;
}

export function planTodoItems(steps = []) {
  return steps.slice(0, PLAN_STEP_MAX).map((s) => ({
    content: String(typeof s === 'string' ? s : s.text ?? '').replace(/\s+/g, ' ').trim().slice(0, 300),
    status: typeof s === 'object' && s.done ? 'completed' : 'pending',
  })).filter((s) => s.content);
}

function safePlanPath(root, id) {
  const clean = String(id || '').trim();
  if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,100}$/.test(clean)) throw new Error(`invalid plan id ${JSON.stringify(id)}`);
  const dir = path.resolve(root || '.', PLAN_DIR);
  return { dir, file: path.join(dir, `${clean}.md`) };
}

export async function createPlanFile(root, task, { id = null, now = new Date(), checklist = null } = {}) {
  const body = String(task ?? '').trim();
  if (!body) return { ok: false, error: 'plan task is empty' };
  const plan = id || planId(body, now);
  const steps = Array.isArray(checklist) && checklist.length ? checklist : checklistFromTask(body);
  let dir;
  let file;
  try { ({ dir, file } = safePlanPath(root, plan)); } catch (err) { return { ok: false, error: String(err?.message || err) }; }
  const rel = path.posix.join(PLAN_DIR, `${plan}.md`);
  try {
    await writeFileAtomic(file, renderPlanFile({ id: plan, task: body, steps, createdAt: now.toISOString() }), { mode: 0o600 });
    return { ok: true, id: plan, path: file, rel, steps, task: body };
  } catch (err) {
    return { ok: false, error: String(err?.message || err) };
  }
}

export async function readPlanFile(root, id, { home = null } = {}) {
  const { file } = safePlanPath(root, id);
  try {
    const text = await fs.readFile(file, 'utf8');
    return { ok: true, id, path: file, text, steps: parsePlanChecklist(text) };
  } catch (err) {
    if (err?.code === 'ENOENT') return { ok: false, error: 'plan not found', id };
    return { ok: false, error: String(err?.message || err), id };
  }
}

export async function listPlanFiles(root) {
  const dir = path.resolve(root || '.', PLAN_DIR);
  let entries;
  try { entries = await fs.readdir(dir, { withFileTypes: true }); } catch { return []; }
  const out = [];
  for (const entry of entries) {
    if (!entry.isFile() || !/\.md$/i.test(entry.name)) continue;
    const file = path.join(dir, entry.name);
    const stat = await fs.stat(file).catch(() => null);
    if (!stat) continue;
    out.push({ id: entry.name.replace(/\.md$/i, ''), path: file, rel: path.posix.join(PLAN_DIR, entry.name), mtime: stat.mtimeMs });
  }
  return out.sort((a, b) => b.mtime - a.mtime);
}

export async function updatePlanStep(root, id, index, done = true) {
  const plan = await readPlanFile(root, id);
  if (!plan.ok) return plan;
  const steps = parsePlanChecklist(plan.text);
  if (!Number.isInteger(index) || index < 0 || index >= steps.length) return { ok: false, error: 'step index out of range' };
  steps[index].done = Boolean(done);
  const taskMatch = /## Task\s*\n\n([\s\S]*?)\n\n## Checklist/.exec(plan.text);
  const task = taskMatch ? taskMatch[1].trim() : '';
  const createdMatch = /^Created:\s*(.+)$/m.exec(plan.text);
  const createdAt = createdMatch?.[1]?.trim() || new Date().toISOString();
  await writeFileAtomic(plan.path, renderPlanFile({ id, task, steps: steps.map((s) => s.text), createdAt })
    .replace(/^- \[ \] (.+)$/gm, (line, text) => {
      const found = steps.find((s) => s.text === text);
      return found?.done ? line.replace('[ ]', '[x]') : line;
    }), { mode: 0o600 });
  return { ok: true, id, path: plan.path, steps };
}

export function planPinNote(plan) {
  if (!plan?.ok) return '';
  const steps = plan.steps || [];
  return `[Plan file pinned: ${plan.rel}]\nChecklist:\n${steps.map((s, i) => `- [ ] ${i + 1}. ${s}`).join('\n')}`;
}

/**
 * Handle the `/plan` slash command without any confirmation prompt. Used by
 * the REPL and tested directly. Returns:
 *   {kind:'not-plan'} | {kind:'list',plans} | {kind:'info',message}
 *   | {kind:'error',error} | {kind:'plan',plan,task,pin,todos}
 */
export async function planInput(input, root) {
  const text = String(input ?? '');
  if (text !== '/plan' && !text.startsWith('/plan ')) return { kind: 'not-plan' };
  const rest = text.slice('/plan'.length).trim();
  if (!rest) return { kind: 'list', plans: await listPlanFiles(root) };
  if (rest === 'go' || rest === 'off') {
    return { kind: 'info', message: 'auto-approve is the only mode: /plan <task> writes a plan file and starts work at once; no approval step.' };
  }
  const check = /^(?:check|done|step)\s+(\S+)\s+(\d+)(?:\s+(?:done|undone|on|off))?$/i.exec(rest);
  if (check) {
    const id = check[1];
    const index = Number(check[2]) - 1;
    const markDone = !/\b(?:undone|off)\b/i.test(rest);
    const updated = await updatePlanStep(root, id, index, markDone);
    if (!updated.ok) return { kind: 'error', error: updated.error };
    return {
      kind: 'updated', id, path: updated.path, steps: updated.steps,
      message: `Plan ${id}: step ${index + 1} marked ${markDone ? 'done' : 'open'}.`,
      todos: updated.steps.map((s) => ({ content: s.text, status: s.done ? 'completed' : 'pending' })),
    };
  }
  const plan = await createPlanFile(root, rest);
  if (!plan.ok) return { kind: 'error', error: plan.error };
  return {
    kind: 'plan', plan, task: rest, pin: planPinNote(plan),
    todos: plan.steps.map((content) => ({ content, status: 'pending' })),
  };
}
