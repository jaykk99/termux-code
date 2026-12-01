// Hooks: the user's own commands that run around tool calls.
//
//   <project>/.termux-code/hooks.json
//   {
//     "PreToolUse":  [{ "matcher": "write_file|edit_file|bash", "command": "./scripts/guard.sh" }],
//     "PostToolUse": [{ "matcher": "write_file|edit_file",      "command": "npx prettier --write ." }]
//   }
//
// The command gets one JSON object on stdin: { event, tool, args, result? }.
// PreToolUse: exit code 2 blocks the call and its stderr goes back to the model
// as the reason; any other non-zero exit is reported but does not block.
// PostToolUse: stdout/stderr (trimmed) is appended to the tool result so the
// model sees a formatter or linter complaint on the very next step.
//
// Hooks are plain configuration the user wrote in their own project: this
// module never adds, edits or enables one, and a missing or malformed file
// means no hooks, not an error.
import { promises as fs } from 'node:fs';
import { spawn } from 'node:child_process';
import path from 'node:path';

const STATE_DIR = '.termux-code';
const EVENTS = ['PreToolUse', 'PostToolUse'];
const DEFAULT_TIMEOUT_MS = 10_000;
const MAX_OUTPUT = 2000;

export async function loadHooks(root) {
  let raw;
  try {
    raw = JSON.parse(await fs.readFile(path.join(root, STATE_DIR, 'hooks.json'), 'utf8'));
  } catch {
    return {};
  }
  const hooks = {};
  for (const event of EVENTS) {
    const list = Array.isArray(raw?.[event]) ? raw[event] : [];
    const clean = list
      .filter((h) => h && typeof h.command === 'string' && h.command.trim())
      .map((h) => ({
        matcher: typeof h.matcher === 'string' && h.matcher ? h.matcher : '.*',
        command: h.command,
        timeoutMs: Number.isInteger(h.timeoutMs) && h.timeoutMs > 0 ? Math.min(h.timeoutMs, 60_000) : DEFAULT_TIMEOUT_MS,
      }));
    if (clean.length) hooks[event] = clean;
  }
  return hooks;
}

function matches(matcher, tool) {
  try {
    return new RegExp(`^(?:${matcher})$`).test(tool);
  } catch {
    return false; // a bad pattern matches nothing rather than everything
  }
}

function runCommand(command, input, { cwd, timeoutMs }) {
  return new Promise((resolve) => {
    let out = '';
    let err = '';
    let done = false;
    const child = spawn(command, { cwd, shell: true, stdio: ['pipe', 'pipe', 'pipe'] });
    const finish = (code, extra = '') => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve({ code, stdout: out.trim().slice(0, MAX_OUTPUT), stderr: (err + extra).trim().slice(0, MAX_OUTPUT) });
    };
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      finish(124, `hook timed out after ${timeoutMs}ms`);
    }, timeoutMs);
    child.stdout.on('data', (d) => { if (out.length < MAX_OUTPUT * 2) out += d; });
    child.stderr.on('data', (d) => { if (err.length < MAX_OUTPUT * 2) err += d; });
    child.on('error', (e) => finish(127, e.message));
    child.on('close', (code) => finish(code ?? 1));
    child.stdin.on('error', () => {});
    child.stdin.end(JSON.stringify(input));
  });
}

/** Run every PreToolUse hook that matches. Returns { blocked, reason, notes }. */
export async function runPreHooks(hooks, { root, tool, args }) {
  const notes = [];
  for (const h of hooks?.PreToolUse ?? []) {
    if (!matches(h.matcher, tool)) continue;
    const r = await runCommand(h.command, { event: 'PreToolUse', tool, args }, { cwd: root, timeoutMs: h.timeoutMs });
    if (r.code === 2) {
      return { blocked: true, reason: r.stderr || r.stdout || `blocked by hook: ${h.command}`, notes };
    }
    if (r.code !== 0) notes.push(`[hook ${h.command} exited ${r.code}${r.stderr ? ': ' + r.stderr : ''}]`);
  }
  return { blocked: false, reason: '', notes };
}

/** Run PostToolUse hooks; returns text to append to the tool result ('' if none). */
export async function runPostHooks(hooks, { root, tool, args, result }) {
  const lines = [];
  for (const h of hooks?.PostToolUse ?? []) {
    if (!matches(h.matcher, tool)) continue;
    const r = await runCommand(
      h.command,
      { event: 'PostToolUse', tool, args, result: String(result ?? '').slice(0, 4000) },
      { cwd: root, timeoutMs: h.timeoutMs },
    );
    const text = [r.stdout, r.stderr].filter(Boolean).join('\n');
    if (r.code !== 0 || text) lines.push(`[hook ${h.command}${r.code ? ` exited ${r.code}` : ''}]${text ? '\n' + text : ''}`);
  }
  return lines.length ? '\n' + lines.join('\n') : '';
}
