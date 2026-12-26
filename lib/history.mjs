/**
 * Conversation-history hygiene for the Termux CLI.
 *
 * A poisoned history entry (an undefined assistant message saved as null,
 * from the pre-PR-14 gateway shape) used to fail gateway validation on
 * EVERY failover attempt, so one good first message was followed by all
 * later messages failing. Cleaning here means a poisoned session self-heals
 * instead of failing forever: bad entries are dropped before send and on
 * session load, never passed to a provider.
 *
 * Cleaning must NOT strip an assistant message's tool_calls: without them,
 * the tool results that follow are orphaned, and OpenAI-shaped and
 * Anthropic providers reject orphaned tool messages outright. A session
 * that survived a restart used to come back poisoned exactly this way —
 * the calls were saved on disk, but every load and every gateway send
 * dropped them.
 */

const ROLES = new Set(['system', 'user', 'assistant', 'tool']);

/**
 * Keep only well-formed OpenAI-shaped tool_calls entries. A malformed
 * entry is dropped, never passed through half-shaped.
 */
export function cleanToolCalls(value) {
  if (!Array.isArray(value)) return undefined;
  const kept = [];
  const seen = new Set();
  for (const c of value) {
    if (!c || typeof c !== 'object') continue;
    if (typeof c.id !== 'string' || !c.id) continue;
    // Two calls sharing one id can never both be answered distinctly;
    // providers reject the batch outright.
    if (seen.has(c.id)) continue;
    if (!c.function || typeof c.function !== 'object') continue;
    if (typeof c.function.name !== 'string' || !c.function.name) continue;
    if (typeof c.function.arguments !== 'string') continue;
    seen.add(c.id);
    kept.push({
      id: c.id,
      type: 'function',
      function: { name: c.function.name, arguments: c.function.arguments },
    });
  }
  return kept.length ? kept : undefined;
}

export function cleanMessages(messages) {
  if (!Array.isArray(messages)) return [];
  const clean = [];
  for (const m of messages) {
    if (!m || typeof m !== 'object') continue;
    if (!ROLES.has(m.role)) continue;
    if (typeof m.content !== 'string' && m.content !== null && !Array.isArray(m.content)) continue;
    const out = { role: m.role };
    if (m.content !== undefined) out.content = m.content;
    if (m.role === 'assistant') {
      const toolCalls = cleanToolCalls(m.tool_calls);
      if (toolCalls) out.tool_calls = toolCalls;
    }
    if (m.role === 'tool') {
      out.tool_call_id = String(m.tool_call_id ?? '');
      if (m.name !== undefined) out.name = String(m.name).slice(0, 100);
    }
    clean.push(out);
  }
  return repairToolPairing(clean);
}

/**
 * Make tool call/result pairing provider-valid without touching anything
 * else. A turn interrupted mid-batch (budget stop, Ctrl-C, crash, session
 * saved between calls) leaves an assistant tool_calls message whose later
 * calls were never answered; every OpenAI-shaped and Anthropic route then
 * 400s the whole history on every attempt, which reads to the user as
 * every model being unavailable. The mirror image (a tool result whose
 * call was trimmed, malformed, or never recorded) is rejected the same
 * way. Repair keeps the answered calls and their results, prunes the
 * unanswered calls, and drops orphan or duplicate results. An assistant
 * message left with no calls and no text is dropped; one with text keeps
 * the text. Both shapes are handled: OpenAI tool_calls + role:"tool",
 * and Anthropic tool_use / tool_result content blocks.
 */
export function repairToolPairing(messages) {
  if (!Array.isArray(messages)) return [];
  const out = [];
  // Ids from the most recent assistant batch still awaiting a result.
  // Results only count in the run immediately after that batch.
  let pending = new Set();
  let batchOwner = null; // index into out of the assistant message
  const pruneBatch = () => {
    if (batchOwner === null || !pending.size) return;
    const owner = out[batchOwner];
    if (owner) {
      if (Array.isArray(owner.tool_calls)) {
        owner.tool_calls = owner.tool_calls.filter((c) => !pending.has(c.id));
        if (!owner.tool_calls.length) delete owner.tool_calls;
      }
      if (Array.isArray(owner.content)) {
        owner.content = owner.content.filter(
          (b) => !(b && typeof b === 'object' && b.type === 'tool_use' && pending.has(b.id)),
        );
      }
      const emptyText = owner.content === null || owner.content === undefined ||
        (typeof owner.content === 'string' && !owner.content.trim()) ||
        (Array.isArray(owner.content) && !owner.content.length);
      if (emptyText && !owner.tool_calls?.length) out[batchOwner] = null;
    }
    pending = new Set();
    batchOwner = null;
  };
  for (const m of messages) {
    if (!m || typeof m !== 'object') continue;
    if (m.role === 'tool') {
      const id = String(m.tool_call_id ?? '');
      if (!pending.has(id)) continue; // orphan or duplicate result
      pending.delete(id);
      out.push(m);
      continue;
    }
    if (m.role === 'user' && Array.isArray(m.content) &&
        m.content.some((b) => b && typeof b === 'object' && b.type === 'tool_result')) {
      const blocks = m.content.filter((b) => {
        if (!b || typeof b !== 'object' || b.type !== 'tool_result') return true;
        const id = String(b.tool_use_id ?? '');
        if (!pending.has(id)) return false;
        pending.delete(id);
        return true;
      });
      if (blocks.length) out.push(blocks.length === m.content.length ? m : { ...m, content: blocks });
      continue;
    }
    // Any other message closes the previous batch: whatever is still
    // unanswered at this point will never be answered.
    pruneBatch();
    if (m.role === 'assistant') {
      const copy = { ...m };
      const ids = [];
      if (Array.isArray(copy.tool_calls)) {
        copy.tool_calls = cleanToolCalls(copy.tool_calls);
        if (!copy.tool_calls) delete copy.tool_calls;
        else ids.push(...copy.tool_calls.map((c) => c.id));
      }
      if (Array.isArray(copy.content)) {
        const seenBlocks = new Set();
        copy.content = copy.content.filter((b) => {
          if (!b || typeof b !== 'object' || b.type !== 'tool_use') return true;
          if (typeof b.id !== 'string' || !b.id || seenBlocks.has(b.id)) return false;
          seenBlocks.add(b.id);
          ids.push(b.id);
          return true;
        });
      }
      out.push(copy);
      if (ids.length) {
        pending = new Set(ids);
        batchOwner = out.length - 1;
      }
      continue;
    }
    out.push(m);
  }
  pruneBatch();
  return out.filter(Boolean);
}

/**
 * True when a message only makes sense after an assistant tool call:
 * a tool result, or an Anthropic tool_result block. A trimmed or
 * compacted window must never START with one — the call it answers is
 * gone, and providers reject the orphan.
 */
export function isOrphanedStart(m) {
  if (!m || typeof m !== 'object') return false;
  if (m.role === 'tool') return true;
  if (m.role === 'user' && Array.isArray(m.content)) {
    return m.content.some((b) => b && typeof b === 'object' && b.type === 'tool_result');
  }
  return false;
}

function messageChars(m) {
  if (typeof m.content === 'string') return m.content.length;
  return JSON.stringify(m.content ?? '').length;
}

// /api/chat caps at 100 messages / 100k chars and rejects over-budget
// histories outright. The phone trims below that cap before sending, so
// a long session degrades to a sliding window on the gateway instead of
// failing every gateway turn and silently losing gateway tools.
const GATEWAY_MAX_MESSAGES = 90;
const GATEWAY_MAX_CHARS = 90_000;

/**
 * Trim a cleaned history to what /api/chat accepts: the system prompt
 * plus the most recent turns inside the message/char budget, starting
 * on an exchange boundary (see isOrphanedStart). The newest message is
 * always kept, even if it alone busts the char budget — the server then
 * rejects it honestly instead of the phone silently dropping the user's
 * latest message and sending only the system prompt. The saved session
 * on disk is untouched; this only shapes what one gateway send carries.
 */
export function trimForGateway(messages, { maxMessages = GATEWAY_MAX_MESSAGES, maxChars = GATEWAY_MAX_CHARS } = {}) {
  const cleaned = cleanMessages(messages);
  if (!cleaned.length) return cleaned;
  const head = cleaned[0]?.role === 'system' ? [cleaned[0]] : [];
  const rest = cleaned.slice(head.length);
  const kept = [];
  let chars = head.reduce((n, m) => n + messageChars(m), 0);
  for (let i = rest.length - 1; i >= 0; i--) {
    const m = rest[i];
    if (kept.length && (kept.length >= maxMessages || chars + messageChars(m) > maxChars)) break;
    kept.unshift(m);
    chars += messageChars(m);
  }
  while (kept.length && isOrphanedStart(kept[0])) kept.shift();
  // The suffix window can still cut a batch in half at its start (some
  // results kept, their call gone, or the reverse at a char boundary).
  return repairToolPairing([...head, ...kept]);
}
