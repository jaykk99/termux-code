/**
 * Hot-update pre-switch smoke (audit460). --version alone proved
 * the new build booted, not that it could run a turn: a build with
 * broken tool-call parsing or dispatch switched in and broke the
 * resumed task. This smoke is offline and deterministic: a stub
 * provider emits one exact tool call, the real text-protocol
 * parser must parse it exactly, the real dispatcher must read a
 * sentinel file from a temp dir, and the local big-task lane must
 * still recognize its archetype. No network, no Venice, no model:
 * the stub is a local function and every step is bounded by one
 * deadline. Failure = the caller parks/rolls back the build,
 * exactly like a version-smoke failure.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseTextToolCalls } from './text-tools.mjs';
import { runTool } from './tools.mjs';
import { detectBigTaskArchetype, bigTaskSpecMismatch } from './big-task-lane.mjs';

export const UPDATE_SMOKE_FLAG = '--hot-update-smoke';
export const UPDATE_SMOKE_OK = 'hot-update smoke ok';
export const UPDATE_SMOKE_TIMEOUT_MS = 10_000;
const SENTINEL = 'termux-code-update-smoke-sentinel';

/** Deterministic stub provider: one exact read_file call. */
export async function stubSmokeProvider() {
  return '<tool_call>{"name":"read_file","args":{"path":"smoke.txt"}}</tool_call>';
}

export async function runUpdateSmoke({ timeoutMs = UPDATE_SMOKE_TIMEOUT_MS, stubProvider = stubSmokeProvider } = {}) {
  const work = (async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tc-update-smoke-'));
    try {
      fs.writeFileSync(path.join(root, 'smoke.txt'), `${SENTINEL}\n`);
      // Stub-provider turn: exact parse, no repair, no extra calls.
      const reply = await stubProvider();
      const parsed = parseTextToolCalls(reply);
      if (parsed.errors.length || parsed.calls.length !== 1) {
        return { ok: false, reason: `tool parse: ${parsed.calls.length} call(s), ${parsed.errors.length} error(s)` };
      }
      const [call] = parsed.calls;
      if (call.name !== 'read_file' || call.args?.path !== 'smoke.txt') {
        return { ok: false, reason: `tool parse: unexpected ${call.name} ${JSON.stringify(call.args)}` };
      }
      // Real dispatch against the temp workspace.
      const result = await runTool(call.name, call.args, { root, approve: async () => true });
      if (!String(result).includes(SENTINEL)) {
        return { ok: false, reason: 'tool dispatch: sentinel not read back' };
      }
      // Local lane still recognizes its shape, no spec mismatch.
      if (detectBigTaskArchetype('Build a CLI expense tracker with tests') !== 'expense-tracker'
        || bigTaskSpecMismatch('Build a CLI expense tracker with tests').length) {
        return { ok: false, reason: 'local lane: archetype detection broken' };
      }
      return { ok: true, tool: call.name };
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  })();
  let timer;
  const deadline = new Promise((resolve) => {
    timer = setTimeout(() => resolve({ ok: false, reason: `smoke timeout ${timeoutMs}ms` }), timeoutMs);
    timer.unref?.();
  });
  try {
    return await Promise.race([work, deadline]);
  } catch (err) {
    return { ok: false, reason: `smoke error: ${err?.message || err}` };
  } finally {
    clearTimeout(timer);
  }
}
