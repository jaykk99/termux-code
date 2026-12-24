/**
 * /update run seam (J, 2026-12-23): one plain line on screen,
 * installer output captured to a log for /details update.
 * pipefail matters: without it a failed curl feeds empty stdin to
 * bash, which exits 0 and the failed download looks like success.
 */
export const UPDATE_COMMAND =
  'set -o pipefail; curl -fsSL https://termux-code.pages.dev/install.sh | bash';
export const UPDATE_TIMEOUT_MS = 300_000;

const short = (commit) => String(commit || '').slice(0, 7);

/** One plain result line, always: silent no-switch read as broken. */
export function updateResultLine({ status, before, after, switchWillHappen }) {
  if (status !== 0) {
    return 'Update failed, kept the current build. /details update shows why.';
  }
  if (before && after && (after.startsWith(before) || before.startsWith(after))) {
    return `Already on the latest build (${short(after)}).`;
  }
  if (after && switchWillHappen) return `Updated to ${short(after)}, switching this session to it.`; // never silent: hot-switch poll can miss
  if (after) return `Updated to ${short(after)}. Restart termux-code to use it.`;
  return 'Update finished, but the new build could not be confirmed. /details update shows the log.';
}
