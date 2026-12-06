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
    `Destructive step not run: ${reason}. ` +
    'Do not retry it. Show the exact plan (what is renamed, moved or deleted) and what stays untouched, ' +
    'then ask the user to confirm in an interactive session. ' +
    `An unattended one-shot run must pass --yes to approve it. Command: ${String(command ?? '').slice(0, 300)}`
  );
}
