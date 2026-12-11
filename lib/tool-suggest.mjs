/**
 * Did-you-mean for tool names.
 *
 * Small text models routinely call a tool by a near-miss name — `readfile`
 * for `read_file`, `writ_file` for `write_file`, `fetchurl` for
 * `fetch_url` — and the bare "Unknown tool" reply used to send them round
 * in circles until the error-streak guard killed the run. Suggesting the
 * closest real names turns that dead end into a one-step repair.
 *
 * Pure, no imports: lib/tools.mjs and lib/tool-schema.mjs both use it,
 * and neither may import the other (tool-schema already imports
 * TOOL_SCHEMA from tools).
 */

/** Levenshtein distance over short strings; tool names are tiny. */
function editDistance(a, b) {
  const rows = Array.from({ length: a.length + 1 }, (_, i) => [i]);
  for (let j = 1; j <= b.length; j++) rows[0][j] = j;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      rows[i][j] = Math.min(
        rows[i - 1][j] + 1,
        rows[i][j - 1] + 1,
        rows[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1),
      );
    }
  }
  return rows[a.length][b.length];
}

/** Strip separators so `readfile`, `read-file` and `read_file` compare equal. */
function squashed(name) {
  return String(name ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');
}

// Generic requests describe an action, not a typo of a particular tool.
const GENERIC_TOOL_NAMES = new Set(['run', 'execute', 'exec', 'shell', 'command']);

export function isGenericToolName(name) {
  return GENERIC_TOOL_NAMES.has(squashed(name));
}

/**
 * Closest real tool names for a name the model tried, best first.
 *
 * @param {string} name — the attempted name.
 * @param {string[]} names — the real tool names to match against.
 * @param {number} [limit=3] — max suggestions.
 * @returns {string[]} up to `limit` names, [] when nothing is close.
 * Generic execution words are never guessed. Otherwise, a name matches when the squashed forms are equal or one contains the
 * other, or the edit distance is at most a third of the longer name
 * (at least 2, so a one-letter typo on a short name still matches).
 */
export function suggestToolNames(name, names, limit = 3) {
  const want = squashed(name);
  if (!want || isGenericToolName(name)) return [];
  const scored = [];
  for (const candidate of names ?? []) {
    if (candidate === name) continue;
    const have = squashed(candidate);
    if (!have) continue;
    if (have === want) {
      // Same letters modulo separators: `readfile` for `read_file`. This
      // is the strongest signal, not a reason to skip the candidate.
      scored.push({ candidate, distance: 0 });
      continue;
    }
    if (have.includes(want) || want.includes(have)) {
      scored.push({ candidate, distance: 0 });
      continue;
    }
    const distance = editDistance(want, have);
    const allowed = Math.max(2, Math.floor(Math.max(want.length, have.length) / 3));
    // A close edit on a shared tail is not a match on its own (`writ_file`
    // is 2 edits from `edit_file` via the shared `itfile` tail, but the
    // model meant `write_file`): the first letter must agree.
    if (distance <= allowed && want[0] === have[0]) scored.push({ candidate, distance });
  }
  scored.sort((a, b) => a.distance - b.distance || a.candidate.localeCompare(b.candidate));
  return scored.slice(0, Math.max(0, limit)).map((s) => s.candidate);
}
