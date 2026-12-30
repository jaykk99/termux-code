/**
 * Slash command matching: the longest registered command wins.
 * A shorter command never catches a longer one (`/bro` must not catch
 * `/browser` or `/bro-code`). Commands match on a word boundary only.
 */
export function matchSlashCommand(input, commands = []) {
  const line = String(input ?? '').trim();
  let best = null;
  for (const raw of commands) {
    const cmd = String(raw ?? '').trim();
    if (!cmd) continue;
    if (line === cmd || line.startsWith(`${cmd} `)) {
      if (!best || cmd.length > best.length) best = cmd;
    }
  }
  if (!best) return null;
  return { command: best, arg: line.slice(best.length).trim() };
}

/** True only for a plain http(s) URL with a hostname. */
export function validBroUrl(raw) {
  const text = String(raw ?? '').trim();
  if (!text) return false;
  if (/\s/.test(text)) return false;
  try {
    const url = new URL(text);
    return (url.protocol === 'http:' || url.protocol === 'https:') && Boolean(url.hostname);
  } catch {
    return false;
  }
}
