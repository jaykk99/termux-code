/**
 * Destructive shell detection.
 *
 * The agent runs shell commands without an approval prompt by default, which
 * is the point of the product. That default is fine for `npm test` and
 * `git status`; it is not fine for a command that deletes, moves, renames or
 * overwrites the user's files. A long benchmark run (receipts, media) showed
 * the model issuing `mv receipts/scan-a.pdf receipts/2026-01/...` and the CLI
 * running it immediately, before any plan or confirmation reached the user.
 *
 * This module only answers "would this command destroy or move files?". What
 * to do about it — ask, refuse, or allow because --yes was passed — is the
 * caller's decision, so the rule stays testable and has no I/O.
 */

// Each rule is deliberately narrow: a word boundary plus the option that
// makes the command destructive. `git checkout -b` is not `git checkout --`.
const RULES = [
  [/\brm\b(?![-\w])/, 'deletes files (rm)'],
  [/\brmdir\b/, 'removes directories (rmdir)'],
  [/\bmv\b(?![-\w])/, 'renames or moves files (mv)'],
  [/\bshred\b/, 'destroys files irrecoverably (shred)'],
  [/\btruncate\b/, 'truncates files (truncate)'],
  [/\bdd\b\s/, 'writes raw blocks (dd)'],
  [/\bmkfs(?:\.\w+)?\b/, 'formats a filesystem (mkfs)'],
  [/\bwipefs\b/, 'erases filesystem signatures (wipefs)'],
  [/\bsed\s+(?:-[a-z]*i|--in-place)\b/, 'edits files in place (sed -i)'],
  [/\bfind\b[^|;&]*\s-delete\b/, 'deletes matching files (find -delete)'],
  [/\brsync\b[^|;&]*--delete\b/, 'deletes destination files (rsync --delete)'],
  [/\bgit\s+reset\s+--hard\b/, 'discards working-tree changes (git reset --hard)'],
  [/\bgit\s+clean\b[^|;&]*\s-[a-z]*[fd]/, 'deletes untracked files (git clean)'],
  [/\bgit\s+checkout\s+--\s/, 'overwrites working-tree files (git checkout --)'],
  [/\bgit\s+restore\s+--source\b/, 'overwrites working-tree files (git restore)'],
  [/\bchmod\s+-R\b/, 'changes permissions recursively (chmod -R)'],
  [/\bchown\s+-R\b/, 'changes ownership recursively (chown -R)'],
  [/\b(?:npm|pnpm|yarn)\s+publish\b/, 'publishes a package outside this machine'],
  [/\bffmpeg\b[^|;&]*\s-y\b/, 'overwrites media outputs (ffmpeg -y)'],
];

/** Normalise a command for matching without changing what will run. */
export function destructiveShellReason(command) {
  const text = String(command ?? '');
  if (!text.trim()) return null;
  for (const [pattern, reason] of RULES) if (pattern.test(text)) return reason;
  return null;
}

/**
 * The two-line reason handed back to the model when the step did not run.
 * It says what was refused and how a person can approve it, so the model can
 * continue with a dry run instead of retrying the same command.
 */
export function destructiveRefusal(reason, command) {
  return (
    `That step did not run: ${reason}. Explicit confirmation is required even with auto-approve on ` +
    '(answer yes at the confirmation prompt, or pass --yes for an attended run). ' +
    'Do not end blocked: take the next step that does not need this command, or ask the owner to confirm it. ' +
    `Command: ${String(command ?? '').slice(0, 300)}`
  );
}

/**
 * Key/wallet/swap/cashout/seed/private scripts need explicit confirmation
 * before modification or execution, even under auto-approve.
 */
const SENSITIVE_TERM = /(?:^|[\\/_.-])(keys?|wallet|swap|cashout|seeds?|private)(?:[\\/_.-]|$)/i;
const SCRIPT_EXT = /\.(?:sh|bash|zsh|py|js|mjs|cjs|ts|json|env)$/i;
const READ_ONLY_CMD = /^\s*(?:cat|ls|head|tail|grep|rg|sed\s+-n|wc|less|more|file|stat)\b/i;

export function isSensitiveScriptPath(file) {
  const p = String(file ?? '').trim().replace(/\\/g, '/');
  if (!p) return null;
  const base = p.split('/').pop() || '';
  if (!SCRIPT_EXT.test(base) || !SENSITIVE_TERM.test(base)) return null;
  return `key/wallet/swap/cashout/seed/private script (${p})`;
}

/** Reason a tool call touches a sensitive script, or null. */
export function sensitiveActionReason(name, args = {}) {
  const pathTools = new Set(['write_file', 'append_file', 'edit_file', 'multi_edit', 'move_file', 'delete_file']);
  if (pathTools.has(name)) {
    for (const key of ['path', 'file', 'from', 'to']) {
      const hit = isSensitiveScriptPath(args?.[key]);
      if (hit) return hit;
    }
    return null;
  }
  if (name === 'apply_patch') {
    for (const line of String(args?.patch ?? '').split(/\r?\n/)) {
      const m = /^(?:---|\+\+\+)\s+(?:[ab]\/)?(\S+)/.exec(line);
      if (m && m[1] !== '/dev/null') {
        const hit = isSensitiveScriptPath(m[1]);
        if (hit) return hit;
      }
    }
    return null;
  }
  if (name === 'bash' || (name === 'process' && String(args?.action || '').toLowerCase() === 'start')) {
    const cmd = String(args?.command ?? '');
    if (!cmd.trim() || READ_ONLY_CMD.test(cmd)) return null;
    const matches = cmd.match(/[^\s'"`;&|()<>]+/g) || [];
    for (const token of matches) {
      const hit = isSensitiveScriptPath(token.replace(/^['"]|['"]$/g, ''));
      if (hit) return hit;
    }
  }
  return null;
}

export function sensitiveRefusal(reason, detail) {
  return (
    `That step did not run: ${reason}. Explicit confirmation is required even with auto-approve on ` +
    'before modifying or running key/wallet/swap/cashout/seed/private scripts. ' +
    'Do not end blocked: ask the owner to confirm it, or use a non-sensitive file. ' +
    `Step: ${String(detail ?? '').slice(0, 240)}`
  );
}
