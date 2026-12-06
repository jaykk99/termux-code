/**
 * Helpers shared by the 25 task fixtures.
 *
 * A case is:
 *   {
 *     id, name, prompt,
 *     timeoutMs?,                       // optional per-case override
 *     fixture(dir, h),                  // create starting materials
 *     prepare?(dir, h),                 // optional: start a local service
 *     replies: [ {text, toolCalls} ],   // the scripted model transcript
 *     check(dir, result, ctx),          // independent verification
 *   }
 *
 * `replies` drive the real CLI's tools. A reply is one assistant step:
 *   done('answer')                 finish the turn
 *   call('bash', {command})        any CLI tool, with schema-valid args
 *   bash('...')                    shorthand for bash
 *   writeFile('a.js', '...')       shorthand for write_file
 *   readFile('a.js')               shorthand for read_file
 *   plan([...])                    todo list write
 *
 * The check NEVER trusts the model's final prose: it runs the artifact.
 */

export const done = (text) => ({ text, toolCalls: [] });
export const call = (name, args) => ({ text: '', toolCalls: [{ name, args }] });

/** bash with an optional explicit timeout (seconds, max 3600). */
export const bash = (command, timeout_s) =>
  call('bash', timeout_s ? { command, timeout_s } : { command });

/** write_file — content is written verbatim. */
export const writeFile = (path, content) => call('write_file', { path, content });

/** read_file — the CLI's read tool. */
export const readFile = (path) => call('read_file', { path });

/** The todo tool's write action (also gives the CLI a visible plan). */
export const plan = (items) => call('todo', { action: 'write', items });

/** A node script run through the CLI's bash tool. */
export const nodeCommand = (file, args = '') => bash(`${JSON.stringify(process.execPath)} ${file}${args ? ' ' + args : ''}`);

/** A heredoc that writes `content` to `file` (quoted delimiter: no expansion). */
export function heredoc(file, content, { mode = null } = {}) {
  const marker = 'TASK_EOF_' + Math.random().toString(36).slice(2, 10);
  const chmod = mode ? ` && chmod ${mode} ${file}` : '';
  return `cat > ${file} <<'${marker}'\n${content}\n${marker}${chmod}`;
}

/** True when every line of `text` is an integer (used by money checks). */
export function cents(text) {
  return Math.round(Number(String(text).replace(/[^0-9.-]/g, '')) * 100);
}
