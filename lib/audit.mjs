/**
 * Audit log for the hosted chatbot's server-side tools.
 *
 * One JSON line per event, appended to AUDIT_LOG_PATH (default
 * .data/audit.log). Every tool call the agent makes — terminal commands,
 * GitHub API calls, Composio calls, fetches, searches — lands here
 * with the owner login, tool name and outcome. Free-form argument fields are
 * omitted regardless of their type; credential-like keys are redacted.
 * Callers must still avoid sensitive values in other metadata fields.
 */

import { mkdir, open } from 'node:fs/promises';
import { constants } from 'node:fs';
import path from 'node:path';

export function auditPath(env = process.env) {
  return env.AUDIT_LOG_PATH || path.join(process.cwd(), '.data', 'audit.log');
}

const SECRET_KEY = /token|secret|password|authorization|api[-_]?key|credential|cookie|private[-_]?key/i;
// Free-form arguments can contain arbitrary credentials, not just recognizable tokens.
const FREE_TEXT = /^(args|command|url|query|body|headers)$/i;

function scrub(value) {
  if (Array.isArray(value)) return value.map(scrub);
  if (value && typeof value === 'object') {
    const out = Object.create(null);
    for (const [k, v] of Object.entries(value)) {
      out[k] = SECRET_KEY.test(k) ? '[redacted]' : FREE_TEXT.test(k) ? '[omitted]' : scrub(v);
    }
    return out;
  }
  return value;
}

/** Fire-and-forget: auditing must never break the tool it records. */
export async function audit(event, env = process.env) {
  try {
    const file = auditPath(env);
    await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
    const line = JSON.stringify({ ts: new Date().toISOString(), ...scrub(event) });
    // Creation mode alone does not protect existing files. Refuse links and
    // non-regular files, and restrict permissions before appending.
    const handle = await open(file, constants.O_WRONLY | constants.O_APPEND |
      constants.O_CREAT | constants.O_NOFOLLOW | constants.O_NONBLOCK, 0o600);
    try {
      const st = await handle.stat();
      if (!st.isFile() || st.nlink !== 1) return;
      if (process.platform !== 'win32' && (st.mode & 0o777) !== 0o600) {
        await handle.chmod(0o600);
      }
      await handle.appendFile(line + '\n', 'utf8');
    } finally {
      await handle.close();
    }
  } catch {
    /* nowhere safe to report this; the tool result stands on its own */
  }
}
