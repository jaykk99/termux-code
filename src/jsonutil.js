// Lenient JSON parsing for imperfect model output (trailing commas, wrapper text).

/**
 * Try hard to parse JSON emitted by small models.
 * Accepts trailing commas and surrounding prose. Returns undefined on failure.
 */
export function parseLooseJson(text) {
  if (typeof text !== 'string') return undefined;
  const trimmed = text.trim();
  if (!trimmed) return undefined;

  const candidates = [trimmed];

  // Extract the outermost {...} or [...] block if the text has prose around it.
  const firstBrace = trimmed.search(/[{[]/);
  if (firstBrace > 0) candidates.push(trimmed.slice(firstBrace));

  const cleaned = trimmed
    .replace(/,\s*([}\]])/g, '$1') // trailing commas
    .replace(/^\uFEFF/, '');

  if (cleaned !== trimmed) candidates.push(cleaned);
  if (firstBrace > 0) candidates.push(cleaned.slice(cleaned.search(/[{[]/)));

  // Also try trimming anything after the last closing brace/bracket.
  const lastClose = Math.max(cleaned.lastIndexOf('}'), cleaned.lastIndexOf(']'));
  if (lastClose > 0 && lastClose < cleaned.length - 1) {
    candidates.push(cleaned.slice(0, lastClose + 1));
    const start = cleaned.search(/[{[]/);
    if (start > 0) candidates.push(cleaned.slice(start, lastClose + 1));
  }

  for (const c of candidates) {
    try {
      const parsed = JSON.parse(c);
      if (parsed !== null && typeof parsed === 'object') return parsed;
    } catch {
      // try next candidate
    }
  }
  return undefined;
}
