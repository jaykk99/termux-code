/**
 * Context management: automatic compaction for long conversations.
 *
 * Before this, a long session only ever lost context by sliding-window
 * trimming (lib/history.mjs trimForGateway): the oldest turns fell off
 * the front with nothing left behind, so the model forgot which files it
 * had already changed and what the user originally asked for. And in
 * direct mode nothing trimmed at all — the full history went to models
 * with small context windows until they errored.
 *
 * Now, when the live history passes a size budget, the older part is
 * replaced by ONE summary message:
 *
 *   1. a deterministic digest built from the messages themselves — every
 *      user request, attempted file operations, and command results.
 *      Always available and does not assume a file tool succeeded.
 *   2. a model-written summary of decisions and open threads, when a
 *      summarizer is supplied and answers in time. Optional: if it fails
 *      or times out, the digest alone is used.
 *
 * The recent tail is kept verbatim and always starts on an exchange
 * boundary, so no tool result is left without the call that issued it.
 */

import { parseTextToolCalls, toTextTranscript, transcriptToPrompt } from './text-tools.mjs';
import { resolveTimeouts } from './timeouts.mjs';
import { isOrphanedStart } from './history.mjs';

export const COMPACT_AT_CHARS = 60_000;
export const COMPACT_AT_MESSAGES = 80;
export const KEEP_RECENT_CHARS = 18_000;
export const KEEP_RECENT_TURNS = 4;
export const DEFAULT_CONTEXT_WINDOW = 128_000;
// Owner fix list 2026-12-19: compact early, at ~35-40% of the window, so
// long big-build turns shrink and refocus before the context is nearly full.
export const COMPACT_AT_RATIO = 0.38;
export const WARN_AT_RATIO = 0.30;
export const MICRO_TOOL_CHARS = 12_000;
export const SUMMARY_MARK = '[Earlier conversation, compacted]';
const MICRO_RESULT_MARK = '[micro-compacted tool result:';
const CURRENT_REQUEST_MARK = '\n[Current]\n';
export const PINNED_PROMPT_MARK = '## Pinned original request (kept intact on disk)';

/** Remove an old pinned-request block before folding a summary into a new one. */
export function stripPinnedPromptSection(text) {
  const s = String(text ?? '');
  const start = s.indexOf(PINNED_PROMPT_MARK);
  if (start < 0) return s;
  const rest = s.slice(start + PINNED_PROMPT_MARK.length);
  const next = rest.search(/\n## |\n\(\d+ older messages/);
  return next < 0 ? s.slice(0, start).trimEnd() : s.slice(0, start) + rest.slice(next);
}

/** True when the compacted history still carries the pinned prompt reference. */
export function hasPinnedPromptReference(messages, promptContext) {
  if (!promptContext || !promptContext.path) return false;
  const needles = [promptContext.path, promptContext.sha256].filter(Boolean);
  return (messages || []).some((m) => typeof m?.content === 'string' &&
    m.content.includes(PINNED_PROMPT_MARK) && needles.some((n) => m.content.includes(n)));
}

/** Recover the actual user request from a message with a folded summary. */
export function requestAfterCompaction(text) {
  if (typeof text !== 'string') return '';
  if (!text.startsWith(SUMMARY_MARK)) return text;
  const boundary = text.indexOf(CURRENT_REQUEST_MARK);
  return boundary < 0 ? '' : text.slice(boundary + CURRENT_REQUEST_MARK.length);
}

/**
 * Deterministic token estimate. Providers do not expose a tokenizer on the
 * phone, and downloading a model-specific one would add a dependency for a
 * gauge. Four characters per token is the conventional conservative estimate
 * for mixed prose and code; it is deliberately stable so tests and the live
 * gauge agree.
 */
export function estimateTokens(value) {
  const text = typeof value === 'string' ? value : JSON.stringify(value ?? '');
  return Math.ceil(String(text).length / 4);
}

/** Content used for accounting: image bytes are not billed as text. */
export function accountingContent(content) {
  if (!Array.isArray(content)) return content ?? '';
  // Preserve the old character count for ordinary block arrays (tool-result
  // histories are measured by their JSON), but never charge base64 image bytes
  // as prompt text.
  if (!content.some((block) => block?.type === 'image_url' || block?.type === 'image')) return JSON.stringify(content);
  return content.map((block) => {
    if (typeof block === 'string') return block;
    if (block?.type === 'text') return String(block.text ?? '');
    if (block?.type === 'image_url' || block?.type === 'image') return '[image attachment]';
    return JSON.stringify(block ?? '');
  }).join('\n');
}

/** Tokens for one message, including tool-call JSON. */
export function messageTokens(m) {
  if (!m) return 0;
  const calls = m.tool_calls ? JSON.stringify(m.tool_calls) : '';
  return estimateTokens(accountingContent(m.content)) + estimateTokens(calls);
}

export function contextTokens(messages) {
  return (messages || []).reduce((n, m) => n + messageTokens(m), 0);
}

/** The model's declared context window, with a conservative fallback. */
export function contextWindowFor(model, env = process.env) {
  const candidates = [
    model?.ctx,
    model?.settings?.contextTokens,
    model?.contextTokens,
    model?.provider === 'horde' || model?.auth === 'horde' ? 4096 : null,
    model?.contextWindow,
    model?.context_length,
    model?.context_window,
    model?.capabilities?.contextWindow,
    model?.limits?.context,
    model?.limit?.context,
    env?.TERMUX_CODE_CONTEXT_WINDOW,
  ];
  for (const value of candidates) {
    const n = Number(value);
    if (Number.isFinite(n) && n >= 1_000) return Math.floor(n);
  }
  return DEFAULT_CONTEXT_WINDOW;
}

/**
 * Token-aware budget for a specific model. Existing compactionBudget() stays
 * char-based for callers that have no model; this one drives the live CLI.
 * The char/message limits are disabled unless explicitly set, so a 1M-token
 * model is not compacted at 60k characters.
 */
export function contextBudgetFor(model, env = process.env) {
  const num = (value, fallback) => {
    const n = Number.parseInt(String(value ?? ''), 10);
    return Number.isFinite(n) && n > 0 ? n : fallback;
  };
  const ratio = Number(env?.TERMUX_CODE_COMPACT_AT_RATIO);
  const compactRatio = Number.isFinite(ratio) && ratio > 0.1 && ratio < 1 ? ratio : COMPACT_AT_RATIO;
  const warnRatio = Number(env?.TERMUX_CODE_WARN_AT_RATIO);
  const window = contextWindowFor(model, env);
  return {
    contextWindow: window,
    // Phone-absolute ceiling: a 1M-window model must not keep ~3.2M
    // chars resident on a phone until Android kills the session.
    maxTokens: num(env?.TERMUX_CODE_COMPACT_AT_TOKENS, Math.min(Math.floor(window * compactRatio), 96000)),
    warnTokens: Math.floor(window * (Number.isFinite(warnRatio) && warnRatio > 0.1 && warnRatio < 1 ? warnRatio : WARN_AT_RATIO)),
    maxChars: num(env?.TERMUX_CODE_COMPACT_AT_CHARS, 524288),
    maxMessages: num(env?.TERMUX_CODE_COMPACT_AT_MESSAGES, 400),
    // Scale with the window: a fixed 18k-char tail alone busts a
    // 4k-token Horde window, so compaction never actually shrank it.
    keepChars: num(env?.TERMUX_CODE_KEEP_RECENT_CHARS,
      Math.round(Math.min(KEEP_RECENT_CHARS, Math.max(3000, window * 4 * 0.35)))),
    keepTurns: num(env?.TERMUX_CODE_KEEP_RECENT_TURNS, KEEP_RECENT_TURNS),
    microChars: num(env?.TERMUX_CODE_MICRO_TOOL_CHARS,
      Math.round(Math.min(MICRO_TOOL_CHARS, Math.max(2000, window * 2)))),
  };
}

/** Live gauge data for the status line and /context. */
export function contextUsage({ messages = [], model = null, budget = null, env = process.env } = {}) {
  const b = budget || contextBudgetFor(model, env);
  const tokens = contextTokens(messages);
  const ratio = b.contextWindow ? Math.min(1, tokens / b.contextWindow) : 0;
  const compactRatio = b.maxTokens ? Math.min(1, tokens / b.maxTokens) : 0;
  return {
    tokens,
    window: b.contextWindow,
    ratio,
    percent: Math.round(ratio * 1000) / 10,
    compactAt: b.maxTokens,
    compactPercent: Math.round(compactRatio * 1000) / 10,
    remaining: Math.max(0, b.contextWindow - tokens),
    warn: tokens >= b.warnTokens,
    over: tokens >= b.maxTokens,
  };
}

/**
 * Compaction budget, tunable without code changes: a model with a big
 * context window can keep more (TERMUX_CODE_COMPACT_AT_CHARS=200000),
 * a small one can compact sooner. Invalid, missing or non-positive
 * values fall back to the defaults.
 */
export function compactionBudget() {
  const num = (value, fallback) => {
    const n = Number.parseInt(String(value ?? ''), 10);
    return Number.isFinite(n) && n > 0 ? n : fallback;
  };
  return {
    maxChars: num(process.env.TERMUX_CODE_COMPACT_AT_CHARS, COMPACT_AT_CHARS),
    maxMessages: num(process.env.TERMUX_CODE_COMPACT_AT_MESSAGES, COMPACT_AT_MESSAGES),
    keepChars: num(process.env.TERMUX_CODE_KEEP_RECENT_CHARS, KEEP_RECENT_CHARS),
  };
}

export function messageChars(m) {
  if (!m) return 0;
  if (typeof m.content === 'string' || Array.isArray(m.content)) return accountingContent(m.content).length + (m.tool_calls ? JSON.stringify(m.tool_calls).length : 0);
  return JSON.stringify(m.content ?? '').length + (m.tool_calls ? JSON.stringify(m.tool_calls).length : 0);
}

export function contextChars(messages) {
  return (messages || []).reduce((n, m) => n + messageChars(m), 0);
}

export function needsCompaction(messages, { maxChars = COMPACT_AT_CHARS, maxMessages = COMPACT_AT_MESSAGES, maxTokens = null } = {}) {
  if (maxTokens && contextTokens(messages) > maxTokens) return true;
  return contextChars(messages) > maxChars || (messages?.length || 0) > maxMessages;
}

function safeJSON(s) {
  try {
    return JSON.parse(s || '{}');
  } catch {
    return {};
  }
}

/** Every tool call in a message, whatever format it was recorded in. */
function callsIn(m) {
  const out = [];
  if (m?.role !== 'assistant') return out;
  for (const c of m.tool_calls || []) {
    if (c?.function?.name) out.push({ id: c.id, name: c.function.name, args: safeJSON(c.function.arguments) });
  }
  if (Array.isArray(m.content)) {
    for (const b of m.content) if (b?.type === 'tool_use') out.push({ id: b.id, name: b.name, args: b.input || {} });
  } else if (typeof m.content === 'string' && m.content.includes('<tool_call>')) {
    for (const c of parseTextToolCalls(m.content).calls) out.push({ name: c.name, args: c.args });
  }
  return out;
}

function isPlainUser(m) {
  return m?.role === 'user' && typeof m.content === 'string' &&
    !m.content.startsWith('<tool_result') && !m.content.startsWith(MICRO_RESULT_MARK) && !m.content.startsWith('[verify]');
}

const clipLine = (s, n) => {
  const t = String(s ?? '').replace(/\s+/g, ' ').trim();
  return t.length > n ? t.slice(0, n - 1) + '…' : t;
};

function commandResultsIn(m) {
  if (m?.role === 'tool') return [{ id: m.tool_call_id, name: m.name, text: m.content }];
  if (m?.role !== 'user') return [];
  if (Array.isArray(m.content)) {
    return m.content.filter(b => b?.type === 'tool_result').map(b => ({ id: b.tool_use_id, text: b.content }));
  }
  // Clipping can omit earlier results entirely from a merged text-tool message.
  // Without wire IDs, only a complete sequence can be paired by call order.
  if (typeof m.content !== 'string' || !m.content.startsWith('<tool_result')) return [];
  return [...m.content.matchAll(/(?:^|\n\n)<tool_result name="([^"\n]+)">\n([\s\S]*?)\n<\/tool_result>(?=\n\n<tool_result|$)/g)]
    .map(([, name, text]) => ({ name, text }));
}

function recordedCommandExit(text) {
  if (typeof text !== 'string') return '?';
  if (text.startsWith(MICRO_RESULT_MARK)) {
    const newline = text.indexOf('\n');
    if (newline < 0) return '?';
    text = text.slice(newline + 1);
  }
  return /^exit (\d+)\r?(?:\n|$)/.exec(text)?.[1] ?? '?';
}

function verificationFailure(m) {
  if (m?.role !== 'user' || typeof m.content !== 'string') return '';
  const match = /^\[verify\] (`[^\n]+` failed \(exit \d+\)[^\n]*)\n\n([\s\S]*)\n\nRead the failure,/.exec(m.content);
  if (!match) return '';
  const [, status, output] = match;
  const detail = clipLine(output.slice(-300), 300);
  return clipLine(status, 300) + (detail ? ` — ${detail}` : '');
}

/** Deterministic digest of what happened in a slice of history. */
export function digest(messages, { todos = [], sections = false } = {}) {
  const requests = [];
  const read = new Set();
  const changed = new Map(); // path -> verb
  const commands = [];
  const checks = [];
  let pending = [];
  // The task plan must survive compaction: it is the one piece of state that
  // tells the model what is already done after the turns that did it are
  // replaced by this digest.
  let plan = [];
  for (const m of messages) {
    const verification = verificationFailure(m);
    if (verification) checks.push(verification);
    if (isPlainUser(m)) {
      pending = [];
      const text = requestAfterCompaction(m.content);
      if (text) requests.push(clipLine(text, 300));
      continue;
    }
    if (m?.role === 'assistant') pending = [];
    for (const c of callsIn(m)) {
      const p = c.args?.path;
      if (c.name === 'read_file' && p) read.add(p);
      else if ((c.name === 'write_file' || c.name === 'append_file') && p) changed.set(p, changed.get(p) || 'wrote');
      else if ((c.name === 'edit_file' || c.name === 'multi_edit') && p) changed.set(p, 'edited');
      else if (c.name === 'apply_patch' && typeof c.args?.patch === 'string') {
        for (const mm of c.args.patch.matchAll(/^\+\+\+ (?:b\/)?(\S+)/gm)) if (mm[1] !== '/dev/null') changed.set(mm[1], 'patched');
      } else if (c.name === 'run_tests' || (c.name === 'bash' && c.args?.command)) {
        const input = c.args?.command ?? 'project check (run_tests)';
        const command = { id: c.id, name: c.name, cmd: clipLine(Array.isArray(input) ? JSON.stringify(input) : input, 120), exit: '?' };
        pending.push(command);
        commands.push(command);
      } else if ((c.name === 'todo' || c.name === 'todo_write') && Array.isArray(c.args?.items)) {
        // todo_write is the core tool; digest used to parse only the
        // legacy `todo`, so compaction dropped the plan it exists to
        // save (audit 2026-12-23). Keep status: done vs left matters.
        plan = c.args.items
          .map((s) => {
            if (typeof s === 'string') return s;
            const text = s?.content || s?.text;
            if (typeof text !== 'string' || !text.trim()) return null;
            return s?.status ? `[${s.status}] ${text}` : text;
          })
          .filter((s) => typeof s === 'string' && s.trim())
          .slice(0, 20);
      }
    }
    if (!pending.length) continue;
    for (const result of commandResultsIn(m)) {
      const index = pending.findIndex(c => result.id ? c.id === result.id : !c.id && c.name === result.name);
      if (index < 0) continue;
      const [command] = pending.splice(index, 1);
      command.exit = recordedCommandExit(result.text);
    }
  }
  const lines = [];
  if (sections || requests.length) {
    lines.push('## What was asked', 'User requests, oldest first:');
    if (!requests.length) lines.push('- (no user requests in the compacted slice)');
    // The first request usually defines the whole task, so it survives
    // even when the middle is elided.
    const shown = requests.length > 12 ? [...requests.slice(0, 2), `(${requests.length - 12} more)`, ...requests.slice(-10)] : requests;
    for (const r of shown) lines.push(`- ${r}`);
  }
  if (sections || commands.length || todoLines(todos).length) {
    lines.push('## Decisions');
    if (commands.length) lines.push('Commands run (exit code):');
    for (const c of commands.slice(-15)) lines.push(`- ${c.cmd} → ${c.exit}`);
    if (todos.length) lines.push('- The current checklist was kept, not discarded.');
    if (!commands.length && !todos.length) lines.push('- No decisions were recorded in the compacted slice.');
  }
  if (sections || changed.size || read.size) {
    lines.push('## Files touched');
    if (changed.size) lines.push(`File write attempts: ${[...changed].map(([p, v]) => `${p} (${v})`).slice(-40).join(', ')}`);
    if (read.size) lines.push(`File read attempts: ${[...read].slice(-40).join(', ')}`);
    if (!changed.size && !read.size) lines.push('- No files were read or changed.');
  }
  const todo = todoLines(todos);
  if (sections || plan.length || todo.length || checks.length) {
    lines.push('## What is left');
    if (checks.length) {
      lines.push('Automatic verification failures:');
      for (const check of checks.slice(-3)) lines.push(`- ${check}`);
    }
    lines.push('Task plan (latest todo board):');
    for (const [i, step] of (plan.length ? plan : todo).entries()) lines.push(`${i + 1}. ${clipLine(step, 140)}`);
    if (!plan.length && !todo.length) lines.push('No open todo list was recorded; infer what remains from the conversation and continue without asking.');
  }
  return lines.join('\n');
}

function todoLines(todos = []) {
  return (Array.isArray(todos) ? todos : [])
    .map((t) => {
      if (typeof t === 'string') return t;
      const text = t?.content || t?.text || '';
      return text && t?.status ? `[${t.status}] ${text}` : text;
    })
    .filter((t) => typeof t === 'string' && t.trim())
    .slice(0, 30);
}

/**
 * Choose where the verbatim tail starts: the newest point that keeps at
 * most keepChars and begins on a clean boundary — a plain user message
 * if one is in range, otherwise an assistant message (never a tool
 * result, which would be orphaned). Returns an index into messages, or
 * -1 when there is nothing worth compacting.
 */
export function chooseCut(messages, start, keepChars = KEEP_RECENT_CHARS, keepTurns = 0) {
  if (keepTurns > 0) {
    // Keep the newest N user turns verbatim even when the char window would
    // allow more. Return the start of the Nth-newest request; if there are
    // not enough turns to drop anything, there is no cut.
    let seen = 0;
    for (let i = messages.length - 1; i >= start; i--) {
      if (!isPlainUser(messages[i])) continue;
      seen += 1;
      if (seen === keepTurns) return i > start ? i : -1;
    }
    // Fewer turns than the keep target: fall through to the char window, so
    // a single enormous first turn can still be compacted.
  }
  let used = 0;
  let firstFit = messages.length;
  for (let i = messages.length - 1; i >= start; i--) {
    used += messageChars(messages[i]);
    if (used > keepChars && i < messages.length - 1) break;
    firstFit = i;
  }
  // Prefer a plain user message at or after firstFit.
  for (let i = firstFit; i < messages.length; i++) if (isPlainUser(messages[i])) return i > start ? i : -1;
  for (let i = firstFit; i < messages.length; i++) {
    if (messages[i].role === 'assistant' && !isOrphanedStart(messages[i])) return i > start ? i : -1;
  }
  return -1;
}

/**
 * Replace a single oversized tool result with a reference and an excerpt.
 * This is lossy in the live history only: the original transcript is archived
 * before compaction, and the model is told to re-read a file rather than trust
 * remembered bytes. Returns null when nothing was large enough.
 */
export function microCompact(messages, { maxChars = MICRO_TOOL_CHARS, excerptChars = 1800, tailChars = 500 } = {}) {
  let changed = 0;
  let saved = 0;
  const entries = [];
  for (const m of messages || []) {
    const content = m?.content;
    if (typeof content !== 'string' || content.length <= maxChars) continue;
    if (content.includes(MICRO_RESULT_MARK)) continue;
    const isToolResult = m.role === 'tool' || content.startsWith('<tool_result');
    if (!isToolResult) continue;
    const name = m.name || (content.match(/^<tool_result name="([^"]+)"/) || [])[1] || 'tool';
    const head = content.slice(0, excerptChars);
    const tail = tailChars > 0 ? content.slice(-tailChars) : '';
    const omitted = Math.max(0, content.length - head.length - tail.length);
    m.content = [
      `[micro-compacted tool result: ${name}, ${content.length} chars, ${omitted} omitted]`,
      head,
      tail ? `… [middle omitted; re-read the file or rerun the command if the exact text matters]\n${tail}` : '… [rest omitted]',
    ].join('\n');
    changed += 1;
    saved += omitted;
    entries.push({ name, before: content.length, after: m.content.length, omitted });
  }
  return changed ? { changed, saved, entries } : null;
}

export const SUMMARY_SYSTEM =
  'You compress a coding session so it can continue with less context. Write a terse summary (under 250 words) using exactly these Markdown headings: "## What was asked", "## Decisions", "## Files touched", "## What is left". Name unresolved bugs and anything the user asked to avoid. No preamble. Plain text, no tool calls.';

/** The current summary message, for /context show. */
export function summaryFromMessages(messages) {
  const m = (messages || []).find((x) => typeof x?.content === 'string' && x.content.startsWith(SUMMARY_MARK));
  return m ? String(m.content) : null;
}

/**
 * Compact messages in place when they exceed the budget.
 *
 * opts.summarize(prompt) → Promise<string> is optional; it gets a text
 * transcript of the part being dropped. Returns null when nothing was
 * done, else { dropped, before, after, usedModel }.
 */
export async function compactInPlace(messages, opts = {}) {
  const {
    summarize, keepChars = KEEP_RECENT_CHARS, keepTurns = 0,
    timeoutMs = resolveTimeouts(process.env).summaryMs, force = false,
    instructions = '', todos = [], pinnedPrompt = null,
  } = opts;
  if (!force && !needsCompaction(messages, opts)) return null;
  const head = messages[0]?.role === 'system' ? 1 : 0;
  const cut = chooseCut(messages, head, keepChars, keepTurns);
  if (cut === -1) return null;

  const old = messages.slice(head, cut);
  const before = contextChars(messages);
  // A previous summary is folded into the new one, not stacked.
  const prior = old.find((m) => typeof m.content === 'string' && m.content.startsWith(SUMMARY_MARK));
  const priorRaw = prior ? prior.content.split('\n[Current]')[0].slice(SUMMARY_MARK.length).trim() : '';
  const priorText = priorRaw ? stripPinnedPromptSection(priorRaw) : '';

  let modelSummary = '';
  if (typeof summarize === 'function') {
    const t = toTextTranscript(old);
    const transcript = transcriptToPrompt({ system: '', messages: t.messages }).slice(-24_000);
    let timer;
    try {
      const deadline = new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error('summary timed out')), timeoutMs);
      });
      modelSummary = await Promise.race([
        Promise.resolve().then(() => summarize(`${instructions ? `What matters for this summary:\n${instructions}\n\n` : ''}${priorText ? `Earlier summary:\n${priorText}\n\n` : ''}Transcript to compress:\n${transcript}`)),
        deadline,
      ]);
      modelSummary = String(modelSummary || '').replace(/<tool_call>[\s\S]*$/, '').trim().slice(0, 3000);
    } catch {
      modelSummary = '';
    } finally {
      clearTimeout(timer);
    }
  }

  const parts = [SUMMARY_MARK];
  if (modelSummary) parts.push(modelSummary);
  else if (priorText) parts.push(priorText);
  const d = digest(old, { todos, sections: true });
  if (d) parts.push(d);
  if (pinnedPrompt?.reference) {
    // Pin the original huge request by exact disk path, sha256, outline and
    // deliverable tail. The old digest clipped requests to 300 chars, which
    // silently dropped a 102,550-char prompt on the first compaction.
    parts.push(`${PINNED_PROMPT_MARK}\n${pinnedPrompt.reference}`);
  }
  parts.push(`(${old.length} older messages were compacted. Re-read any file before editing it; do not rely on remembered contents.)`);
  const summaryText = parts.join('\n\n');

  const tail = messages.slice(cut);
  let rebuilt;
  if (isPlainUser(tail[0])) {
    // Fold into the first kept request so roles still alternate.
    rebuilt = [{ ...tail[0], content: `${summaryText}${CURRENT_REQUEST_MARK}${tail[0].content}` }, ...tail.slice(1)];
  } else {
    rebuilt = [{ role: 'user', content: summaryText }, ...tail];
  }
  const sys = messages.slice(0, head);
  messages.length = 0;
  messages.push(...sys, ...rebuilt);
  return {
    dropped: old.length,
    before,
    after: contextChars(messages),
    usedModel: Boolean(modelSummary),
    pinnedPrompt: Boolean(pinnedPrompt?.reference),
    originalPromptPreserved: pinnedPrompt?.reference ? hasPinnedPromptReference(messages, pinnedPrompt) : null,
  };
}
