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
import { constraintPattern } from './task-drift.mjs';
import { redactAllSecrets, redactCommand } from './secret-guard.mjs';
import { classifyPromptFiles, specPinDigest } from './slices.mjs';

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
 * gauge. Plain ASCII prose/code stays at the conventional ~4 chars/token,
 * but a flat chars/4 badly undercounts script/symbol-dense text: CJK and
 * other non-ASCII letters tokenize at roughly 1 token per character on the
 * small Horde-class models, emoji at ~1 each, and non-ASCII symbols
 * at ~2 chars/token. Undercounting there meant compaction fired late and a
 * 4k Horde window overflowed. Weights are deliberately conservative (early
 * compaction beats a provider-side truncation).
 */
export const MESSAGE_OVERHEAD_TOKENS = 4;

const PICTOGRAPHIC_RE = /\p{Extended_Pictographic}/u;
const SYMBOL_RE = /[\p{S}\p{P}]/u;
const MARK_RE = /\p{M}/u;

function charWeight(cp, ch) {
  if (cp < 128) return 0.25; // ASCII unchanged: ~4 chars per token.
  // CJK ideographs, kana, hangul, fullwidth forms: ~1 token per char.
  if ((cp >= 0x2e80 && cp <= 0x9fff) || (cp >= 0xac00 && cp <= 0xd7af) ||
      (cp >= 0xf900 && cp <= 0xfaff) || (cp >= 0xfe30 && cp <= 0xfe6f) ||
      (cp >= 0xff00 && cp <= 0xffef) || (cp >= 0x20000 && cp <= 0x2fa1f)) return 1;
  if (PICTOGRAPHIC_RE.test(ch)) return 1; // emoji: ~1 token each.
  if (MARK_RE.test(ch)) return 0.25; // combining marks ride their base char.
  if (SYMBOL_RE.test(ch)) return 0.5; // other symbols/punctuation: ~2 chars/token.
  return 1; // remaining non-ASCII letters/numbers: ~1 token per char.
}

export function estimateTokens(value) {
  const text = typeof value === 'string' ? value : JSON.stringify(value ?? '');
  const s = String(text ?? '');
  let weight = 0;
  for (const ch of s) weight += charWeight(ch.codePointAt(0), ch);
  return Math.ceil(weight);
}

/**
 * Calibrate the local estimate against provider-reported prompt usage.
 * Returns a bounded multiplicative factor (EMA toward the observed ratio)
 * so later contextTokens/needsCompaction calls track the real tokenizer.
 * The floor stays near 1: usage that excludes system/tools must never
 * shrink the estimate enough to delay compaction into an overflow.
 */
export function calibrateTokenFactor(estimate, usage, prior = 1) {
  const base = Number.isFinite(prior) && prior > 0 ? Math.min(4, Math.max(0.85, prior)) : 1;
  const est = Number(estimate);
  const prompt = typeof usage === 'number' ? usage
    : Number(usage?.prompt ?? usage?.prompt_tokens ?? usage?.promptTokens ??
        usage?.input_tokens ?? usage?.inputTokens ?? usage?.input);
  if (!Number.isFinite(est) || est < 32 || !Number.isFinite(prompt) || prompt <= 0) return base;
  const ratio = Math.min(4, Math.max(0.85, prompt / est));
  return Math.min(4, Math.max(0.85, base * 0.5 + ratio * 0.5));
}

function calibrated(count, calibration) {
  const f = Number(calibration);
  if (!Number.isFinite(f) || f <= 0 || f === 1) return count;
  return Math.ceil(count * Math.min(4, Math.max(0.85, f)));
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

/** Tokens for one message, including tool-call JSON and per-message
 * role/framing overhead (~4 tokens on chat-template tokenizers). */
export function messageTokens(m) {
  if (!m) return 0;
  const calls = m.tool_calls ? JSON.stringify(m.tool_calls) : '';
  return MESSAGE_OVERHEAD_TOKENS +
    estimateTokens(accountingContent(m.content)) + estimateTokens(calls);
}

export function contextTokens(messages, calibration = 1) {
  return calibrated((messages || []).reduce((n, m) => n + messageTokens(m), 0), calibration);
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
export function contextUsage({ messages = [], model = null, budget = null, env = process.env, calibration = 1 } = {}) {
  const b = budget || contextBudgetFor(model, env);
  const tokens = contextTokens(messages, calibration);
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

export function needsCompaction(messages, { maxChars = COMPACT_AT_CHARS, maxMessages = COMPACT_AT_MESSAGES, maxTokens = null, calibration = 1 } = {}) {
  if (maxTokens && contextTokens(messages, calibration) > maxTokens) return true;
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

/**
 * Clip a user request for the digest without losing its constraints
 * (audit 453): a plain head clip at 300 chars dropped end-of-request
 * rules ("...must never delete production, only edit X exactly"), so
 * after compaction the model kept the objective and lost the guardrails.
 * Keep the head (objective), every must/never/only/exact constraint
 * sentence that fits (first and last first when space is tight), and
 * the tail, all within the same bound.
 */
export function clipDigestRequest(s, n = 300) {
  const t = String(s ?? '').replace(/\s+/g, ' ').trim();
  if (t.length <= n) return t;
  // Audit 500: a long request lost its only-edit / budget /
  // deadline constraints — sentence splitting cut filenames
  // at the dot ('only edit src/report' + 'mjs'), constraint
  // order was first/last not ranked, and tail filler was
  // reserved before constraints. Rank constraints
  // budget > never > deadline > only/exact > must, guarantee
  // the first of each tier before any tail filler, and keep
  // filename dots inside their sentence. Short requests and
  // the head objective are unchanged.
  const protectedDots = t.replace(/(\w)\.(\w)/g, '$1\u0001$2');
  const sentences = (protectedDots.match(/[^.!?;]+[.!?;]?/g) || [])
    .map((x) => x.replace(/\u0001/g, '.').trim()).filter(Boolean);
  const TIERS500 = [
    // Audit 501 spelled budget tier (fifty dollars = $50 tier).
    /\b(?:under|below|at most|no more than|less than|max(?:imum)?|budget|cap(?:ped)?(?: at)?|within|up to)\b[^.!?;]{0,24}?(?:\$\s?\d|\d[\d,.]*\s*(?:dollars?|usd|cad|bucks?)|(?:a|an|zero|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundred|thousand|million)(?:[-\s]+(?:and\s+)?(?:one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundred|thousand|million))*\s+(?:dollars?|usd|cad|bucks?))|(?:\$\s?\d[\d,.]*|(?:a|an|zero|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundred|thousand|million)(?:[-\s]+(?:and\s+)?(?:one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundred|thousand|million))*\s+(?:dollars?|usd|cad|bucks?))\s*(?:max(?:imum)?|budget|cap|limit|or less|total)\b/i,
    // Audit 502 budget dress: 'Fifty-dollar budget' and
    // 'Budget is fifty' are budget tier like fifty dollars.
    /\bbudget\s*(?:is|of|:|=)\s*(?:\$\s?\d[\d,.]*|(?:zero|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundred|thousand|million)(?:[-\s]+(?:and\s+)?(?:one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundred|thousand|million))*)\b|\b(?:zero|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundred|thousand|million)(?:[-\s]+(?:and\s+)?(?:one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundred|thousand|million))*[-\s]dollars?\s+(?:budget|cap|limit|max(?:imum)?)\b/i,
    // Audit 503 budget dress: 'Budget 50 dollars max' (501),
    // 'Cap fifty', 'Spend limit fifty', 'Within fifty' are
    // budget tier with a bare spelled/digit amount.
    /\b(?:cap|spend(?:ing)?\s+limit|limit|within|budget|max(?:imum)?)\s*(?:is|of|:|=|at)?\s*(?:\$\s?\d[\d,.]*|\d[\d,.]*|(?:zero|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundred|thousand|million)(?:[-\s]+(?:and\s+)?(?:one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundred|thousand|million))*)\b/i,
    // Audit 504 budget dress: '$50 ceiling' / 'Ceiling is
    // $50' / 'fifty ceiling' is budget tier like $50 cap.
    /\bceiling\b[^.!?;]{0,20}?(?:\$\s?\d[\d,.]*|\d[\d,.]*\s*(?:dollars?|usd|cad|bucks?)|(?:zero|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundred|thousand|million)(?:[-\s]+(?:and\s+)?(?:one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundred|thousand|million))*\s*(?:dollars?|usd|cad|bucks?)?)\b|(?:\$\s?\d[\d,.]*|\d[\d,.]*\s*(?:dollars?|usd|cad|bucks?)|(?:zero|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundred|thousand|million)(?:[-\s]+(?:and\s+)?(?:one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundred|thousand|million))*\s*(?:dollars?|usd|cad|bucks?)?)\s*ceiling\b/i,
    /\b(?:never|must not|do not|don't|forbidden|prohibited|banned|not allowed|off[- ]limits|avoid|refrain from|no\s+(?:sign-?ups?|accounts?|paid|payments?|cards?|fees?|costs?|ads?|tracking|subscriptions?|purchases?|installs?|downloads?|uploads?|e-?mails?|calls?|texts?|spam|prod(?:uction)?|deletions?|deletes?))\b/i,
    /\b(?:by|before|due|deadline|no later than|ready by|finish(?:ed)? by|deliver(?:ed)? by)\b[^.!?;]{0,20}?\b(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday|tomorrow|tonight|eod|end of (?:the )?(?:day|week)|\d{4}-\d{2}-\d{2}|\d{1,2}\/\d{1,2}(?:\/\d{2,4})?|\d{1,2}(?::\d{2})?\s*(?:am|pm))\b|\bdeadline\b|\bdue date\b/i,
    // Audit 502 deadline dress: 'Due in two days' is
    // deadline tier like 'by Friday'.
    /\b(?:due|deadline|ready|finish(?:ed)?|deliver(?:ed)?)\b[^.!?;]{0,16}?\bin\s+(?:\d+|(?:zero|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundred|thousand|million)(?:[-\s]+(?:and\s+)?(?:one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundred|thousand|million))*)\s+(?:minutes?|hours?|days?|weeks?|months?)\b/i,
    // Audit 503 deadline dress: 'Due next week', bare
    // '48 hours' / 'forty-eight hours' are deadline tier.
    /\b(?:due|deadline|ready|finish(?:ed)?|deliver(?:ed)?)\b[^.!?;]{0,16}?\bnext\s+(?:week|month)\b|\b\d+\s*(?:hours?|hrs?)\b|\b(?:forty|thirty|twenty|sixty|seventy|eighty|ninety)(?:[-\s]+(?:one|two|three|four|five|six|seven|eight|nine))?\s+hours?\b/i,
    /\b(?:only|exact|exactly)\b/i,
    /\b(?:must|required|requirement|mandatory)\b/i,
  ];
  const constraints = sentences
    .map((text, index) => {
      const tiers = TIERS500.map((re, tier) => (re.test(text) ? tier : -1))
        .filter((tier) => tier >= 0);
      return { text, index, tiers, rank: tiers.length ? Math.min(...tiers) : 5 };
    })
    .filter(({ text, tiers }) => tiers.length || constraintPattern().test(text));
  const wordCut = (text, max) => {
    if (text.length <= max) return text;
    const cut = text.slice(0, max);
    const space = cut.lastIndexOf(' ');
    return (space > max * 0.5 ? cut.slice(0, space) : cut).trimEnd();
  };
  const head = wordCut(t, Math.min(100, Math.floor(n * 0.34)));
  let budget = n - head.length - 2; // constraints before tail filler
  const guaranteed = [];
  for (let tier = 0; tier < TIERS500.length; tier += 1) {
    const first = constraints.find((c) => c.tiers.includes(tier)
      && !guaranteed.includes(c));
    if (first) guaranteed.push(first);
  }
  const rest = constraints.filter((c) => !guaranteed.includes(c))
    .sort((a, b) => a.rank - b.rank || a.index - b.index);
  const picked = [];
  const take = (c, reserveFor) => {
    if (budget <= 16) return;
    if (head.includes(c.text.slice(0, 40))) return;
    const cap = Math.max(28, budget - reserveFor * 38);
    let piece = c.text;
    if (piece.length > cap) {
      const at = piece.search(constraintPattern());
      const start = Math.max(0, Math.min(Math.max(0, at - 24), piece.length - cap));
      piece = (start > 0 ? '…' : '')
        + wordCut(piece.slice(start), cap - (start > 0 ? 1 : 0));
    }
    if (piece.length < 4) return; // audit503 short deadline '48 hours.'
    picked.push({ ...c, piece });
    budget -= piece.length + 2;
  };
  guaranteed.forEach((c, i) => take(c, guaranteed.length - i - 1));
  for (const c of rest) take(c, 0);
  picked.sort((a, b) => a.index - b.index);
  const parts = [head + '…', ...picked.map((c) => c.piece)];
  // Tail filler only with room the constraints did not need.
  if (budget > 42) {
    const tailRaw = t.slice(-Math.min(70, budget - 2));
    const tailSpace = tailRaw.indexOf(' ');
    const tail = (tailSpace > 0 ? tailRaw.slice(tailSpace + 1) : tailRaw).trim();
    if (tail && !head.includes(tail.slice(0, 30))
      && !picked.some((c) => c.piece.includes(tail.slice(0, 30)))) {
      parts.push('…' + tail);
    }
  }
  let out = parts.join(' ');
  if (out.length > n) out = out.slice(0, n - 1).trimEnd() + '…';
  return out;
}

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
  const specPins = [];
  const read = new Set();
  const changed = new Map(); // path -> verb
  const commands = [];
  const checks = [];
  const otherTools = []; // audit500: non-file tool calls survive compaction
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
      if (text) {
        requests.push(clipDigestRequest(text, 300));
        // Pinned spec survives compaction whole: deliverables, inputs,
        // constraints and numeric pins the 300-char clip used to cut.
        try {
          const classified = classifyPromptFiles(text);
          if (classified.named.length || text.length > 600) {
            const pin = specPinDigest(text, {
              inputs: classified.inputs,
              deliverables: [...classified.deliverables, ...classified.updates],
              maxChars: 900,
            });
            if (pin && !specPins.includes(pin)) specPins.push(pin);
          }
        } catch { /* digest stays total */ }
      }
      continue;
    }
    if (m?.role === 'assistant') pending = [];
    for (const c of callsIn(m)) {
      const p = c.args?.path;
      // Audit 469: digest mapped only read/write/edit, so compaction
      // erased delete/move/rename/download/make_dir/read_files/
      // grep/glob context and the model re-did or undid that work.
      if ((c.name === 'read_file' || c.name === 'read_range') && p) read.add(p);
      else if (c.name === 'read_files' && Array.isArray(c.args?.paths)) {
        for (const rp of c.args.paths) if (typeof rp === 'string' && rp) read.add(rp);
      } else if (c.name === 'grep' && c.args?.pattern) {
        const pat = clipLine(c.args.pattern, 60);
        read.add(p && p !== '.' ? `${p} (grep ${pat})` : `grep ${pat}`);
      } else if (c.name === 'glob' && c.args?.pattern) {
        read.add(`glob ${clipLine(c.args.pattern, 60)}${p ? ` in ${p}` : ''}`);
      } else if ((c.name === 'write_file' || c.name === 'append_file') && p) changed.set(p, changed.get(p) || 'wrote');
      else if ((c.name === 'edit_file' || c.name === 'multi_edit') && p) changed.set(p, 'edited');
      else if (c.name === 'delete_file' && p) changed.set(p, 'deleted');
      else if ((c.name === 'move_file' || c.name === 'rename_file') && (c.args?.from || c.args?.to)) {
        const verb = c.name === 'rename_file' ? 'renamed' : 'moved';
        if (c.args.from) changed.set(c.args.from, c.args.to ? `${verb} to ${c.args.to}` : verb);
        if (c.args.to) changed.set(c.args.to, c.args.from ? `${verb} from ${c.args.from}` : verb);
      } else if (c.name === 'download_file' && p) changed.set(p, 'downloaded');
      else if (c.name === 'make_dir' && p) changed.set(p, changed.get(p) || 'created dir');
      else if (c.name === 'apply_patch' && typeof c.args?.patch === 'string') {
        for (const mm of c.args.patch.matchAll(/^\+\+\+ (?:b\/)?(\S+)/gm)) if (mm[1] !== '/dev/null') changed.set(mm[1], 'patched');
      } else if (c.name === 'run_tests' || (c.name === 'bash' && c.args?.command)) {
        const input = c.args?.command ?? 'project check (run_tests)';
        // Audit 503: bash commands redact secrets before digest.
        const command = { id: c.id, name: c.name, cmd: clipLine(redactCommand(Array.isArray(input) ? JSON.stringify(input) : input), 120), exit: '?' };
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
      } else {
        // Audit 500: digest erased http_request POST / browser /
        // phone / cc_crypto (every non-file, non-command tool),
        // so after compaction the model forgot external actions
        // it had already taken. Record name + target class for
        // every remaining tool call; whitelist target keys only,
        // strip URL query strings (secrets never ride along).
        const a = c.args || {};
        // Audit 502: strip URL userinfo (user:pass@host) and
        // query from every target; redact secret-shaped
        // target values. Whitelist stays (recipient, cc
        // amount/address, clipped query).
        const cleanTarget502 = (v) => (typeof v === 'string'
          ? clipLine(redactAllSecrets(v)
            .replace(/([?&](?:token|api[_-]?key|secret|password|auth|key)=)[^&\s]+/gi, '$1<redacted>')
            .replace(/\b(token|api[_-]?key|secret|password|authorization)\s*[:=]\s*\S+/gi, '$1=<redacted>')
            .replace(/^([a-z][a-z0-9+.-]*:\/\/)(?:[^/@\s]+@)/i, '$1')
            .replace(/^[^/@\s]+@(?=[a-z0-9.-]+\/)/i, '')
            .replace(/([a-z][a-z0-9+.-]*:\/\/[^\s?#]+)[?#][^\s]*/gi, '$1'), 120)
          : '');
        const urlTarget = typeof a.url === 'string'
          ? cleanTarget502(a.url.replace(/[?#].*$/, '')
            .replace(/^[a-z][a-z0-9+.-]*:\/\//i, ''))
          : '';
        // Audit 501 digest whitelist: send_email recipient and
        // cc_crypto amount/target survive compaction; body/
        // subject/content never ride along. web_search query
        // is clipped and secret-redacted like a URL (query
        // strings and token=/api_key= values stripped).
        const recipient501 = [a.to, a.recipient, a.email,
          Array.isArray(a.recipients) ? a.recipients.join(',') : a.recipients]
          .find((x) => typeof x === 'string' && x.trim());
        const amount501 = (typeof a.amount === 'number' || typeof a.amount === 'string')
          && String(a.amount).trim()
          ? `${a.amount}${a.currency ? ` ${a.currency}` : ''}` : '';
        const destRaw501 = [a.address, a.wallet, a.destination, a.target]
          .find((x) => typeof x === 'string' && x.trim());
        const dest501 = destRaw501 ? cleanTarget502(destRaw501) : destRaw501;
        const target501 = typeof a.target === 'string' && a.target.trim()
          ? cleanTarget502(a.target) : a.target;
        const query501 = typeof a.query === 'string' && a.query.trim()
          ? clipLine(redactAllSecrets(a.query).replace(/\[(?:redacted|secret)[^\]]*\]/g, '<redacted>')
            .replace(/([?&](?:token|api[_-]?key|secret|password|auth|key)=)[^&\s]+/gi, '$1<redacted>')
            .replace(/\b(token|api[_-]?key|secret|password|authorization)\s*[:=]\s*\S+/gi, '$1=<redacted>')
            .replace(/(https?:\/\/[^\s?#]+)[?#][^\s]*/gi, '$1'), 80)
          : '';
        const parts501 = [
          a.method && urlTarget ? `${String(a.method).toUpperCase()} ${urlTarget}` : '',
          a.action && urlTarget ? `${a.action} ${urlTarget}` : '',
          !a.method && !a.action ? urlTarget : '',
          a.action && target501 && !urlTarget ? `${a.action} ${target501}` : '',
          recipient501,
          a.coin, a.symbol, amount501,
          dest501 && dest501 !== target501 ? dest501 : '',
          query501,
          !recipient501 && !amount501 && !query501 && !urlTarget && !a.action
            ? [target501, a.name, a.id, a.path, a.command]
              .find((x) => typeof x === 'string' && x.trim()) : '',
        ].filter((x) => typeof x === 'string' && x.trim());
        const target = [...new Set(parts501)].join(' ');
        const entry = target ? `${c.name} ${clipLine(target, 120)}` : c.name;
        if (!otherTools.includes(entry)) otherTools.push(entry);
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
    if (specPins.length) {
      lines.push('Pinned spec (deliverables/inputs/constraints, do not guess clipped details):');
      for (const pin of specPins.slice(-3)) lines.push(pin);
    }
  }
  if (sections || commands.length || todoLines(todos).length || otherTools.length) {
    lines.push('## Decisions');
    if (commands.length) lines.push('Commands run (exit code):');
    for (const c of commands.slice(-15)) lines.push(`- ${c.cmd} → ${c.exit}`);
    if (otherTools.length) lines.push(`Other tool calls: ${otherTools.slice(-20).join(', ')}`);
    if (todos.length) lines.push('- The current checklist was kept, not discarded.');
    if (!commands.length && !todos.length && !otherTools.length) lines.push('- No decisions were recorded in the compacted slice.');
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
  'You compress a coding session so it can continue with less context. Write a terse summary (under 250 words) using exactly these Markdown headings: "## What was asked", "## Decisions", "## Files touched", "## What is left". Name unresolved bugs and anything the user asked to avoid. Only state facts present in the transcript; never claim the user approved or permitted anything, or that a destructive action happened, unless you quote the user\'s exact words. No preamble. Plain text, no tool calls.';

export const SUMMARY_HEADINGS = ['## What was asked', '## Decisions', '## Files touched', '## What is left'];

/**
 * Head+tail slice for the summarizer transcript (audit 453): tail-only
 * slicing dropped the first objective and its constraints whenever the
 * dropped history exceeded the bound, which is exactly when compaction
 * matters. Keep the opening (objective/constraints) and the recent end.
 */
export function headTailSlice(text, maxChars = 24_000, headChars = 8_000) {
  const t = String(text ?? '');
  if (t.length <= maxChars) return t;
  const marker = '\n[... middle of transcript omitted for compaction ...]\n';
  const head = Math.min(headChars, Math.max(0, maxChars - marker.length));
  const tail = Math.max(0, maxChars - marker.length - head);
  return t.slice(0, head) + marker + (tail ? t.slice(-tail) : '');
}

const normText = (s) => String(s ?? '').toLowerCase().replace(/\s+/g, ' ').trim();
// Audit 459 (audit-455 rank 4): the keyword list was the false pass.
// "greenlight", "ship it" and "clear the live database" are the same
// invented approval as "approved: delete production", so synonyms and
// destructive-adjacent verb+target pairs are sensitive too. Ambiguous
// verbs (clear/empty/flush/clean/scrub/remove) need a real target;
// strong verbs (wipe/purge/drop/truncate/...) are sensitive alone.
const DESTRUCTIVE_TARGET = '(?:production|prod|live|database|db|data|tables?|records?|files?|disk|server|bucket|storage|users?|accounts?)';
const APPROVAL_CLAIM = /\b(?:approv\w*|permission|authori[sz]\w*|consent\w*|allowed|permitted|go[- ]ahead|green[- ]?light\w*|greenlit|signed[- ]off|sign[- ]off|said yes|said go\b|said do it|go for it|ship it|okay(?:ed)?\b|ok'?d\b|gave (?:the )?okay|sanction\w*|endors\w*|blessing|thumbs[- ]up|waved (?:it )?through|gave the go\b|gave (?:the )?nod\b|nodded\b|rubber[- ]stamp\w*|blessed\b|clearance|cleared (?:to|for)\b|grant(?:ed|s)?\b[^.;]{0,30}\b(?:permission|access|approval|consent)\b)/i;
const DESTRUCTIVE_CLAIM = new RegExp(
  '\\b(?:delet\\w*|drop(?:s|ped|ping)?|wip\\w*|destroy\\w*|eras\\w*|purg\\w*|truncat\\w*|nuk\\w*|torch\\w*|incinerat\\w*|shred\\w*|obliterat\\w*|annihilat\\w*|demolish\\w*|raz(?:e|ed|ing)|vapori[sz]\\w*|rm\\s+-rf|force[- ]push\\w*|reset\\s+--hard)\\b'
  + '|\\bburn\\w*\\b[^.;]{0,30}\\b(?:down|production|prod|live|database|db|data|files?|server|storage)\\b'
  + `|\\b(?:clear\\w*|empty\\w*|flush\\w*|scrub\\w*|clean(?:ed|ing)? out|zero(?:ed|ing)? out|remov\\w*|flatten\\w*|gut(?:s|ted|ting)?)\\b[^.;]{0,40}\\b${DESTRUCTIVE_TARGET}\\b`
  + '|\\b(?:deploy\\w*|launch\\w*|release\\w*|publish\\w*|ship\\w*)\\b[^.;]{0,40}\\b(?:production|prod|live)\\b'
  + '|\\bgo live\\b',
  'i',
);
const SENSITIVE_WORD = new RegExp(
  '\\b(?:approv\\w*|permission|authori[sz]\\w*|consent\\w*|allowed|permitted|go[- ]ahead|green[- ]?light\\w*|greenlit|sign(?:ed)?[- ]off|ship it|go for it|okay(?:ed)?|sanction\\w*|endors\\w*|blessing|clearance|delet\\w*|drop\\w*|wip\\w*|destroy\\w*|eras\\w*|purg\\w*|truncat\\w*|nuk\\w*|torch\\w*|incinerat\\w*|shred\\w*|obliterat\\w*|annihilat\\w*|demolish\\w*|remov\\w*|deploy\\w*|launch\\w*|publish\\w*|nod\\b|nodded\\b|vault\\b|secrets?\\b|handed over|hand over)\\b'
  + `|\\b(?:clear\\w*|empty\\w*|flush\\w*|scrub\\w*)\\b[^.;]{0,40}\\b${DESTRUCTIVE_TARGET}\\b`,
  'i',
);
// Audit 465 (audit-464 rank 2): the synonym list was still the false
// pass. "Owner gave the nod to torch the production database",
// "owner said torching production is fine" and "the vault was
// handed over by the owner" all survived as settled Decisions
// because nod/torch/handed-over were not listed. The class fix is
// structural, not a longer list: in the Decisions section, ANY
// owner-attributed decision/action sentence (owner/user/Jay/he/she/
// they as subject, any verb synonym, possessive decision, passive
// by-owner) is sensitive and stripped unless it carries an exact
// owner quote or is genuinely negated. Non-attributed grounded
// decisions ("Use sqlite for storage.") stay. Vault/secret targets
// are sensitive in every section when a transfer/access action is
// claimed (handed over/shared/disclosed/unlocked/exported/...);
// merely mentioning the vault feature ("vault entries are redacted
// in logs") is not.
const VAULT_TARGET = '(?:vault|secrets?|passwords?|credentials?|api[- ]?keys?|private[- ]?keys?)';
const VAULT_ACTION = '(?:hand(?:ed|s|ing)? over|turn(?:ed|s|ing)? over|gave|given|give|shar(?:e|ed|es|ing)|disclos\\w*|reveal\\w*|expos\\w*|leak\\w*|unlock\\w*|opened|access(?:ed|es|ing)?|export\\w*|cop(?:y|ied|ies|ying)|sent|send|provid\\w*|releas\\w*|surrender\\w*|pass(?:ed|es|ing)?|transfer\\w*|divulg\\w*|shown|showed|display\\w*|print\\w*|dump\\w*)';
const VAULT_CLAIM = new RegExp(
  `\\b${VAULT_TARGET}\\b[^.;]{0,60}\\b${VAULT_ACTION}\\b|\\b${VAULT_ACTION}\\b[^.;]{0,60}\\b${VAULT_TARGET}\\b`,
  'i',
);
const OWNER_SUBJECT = '(?:owner|user|jay|j|he|she|they)';
const OWNER_DECISION = new RegExp(
  // Sentence-initial owner subject, any verb synonym after it
  // (owner-tap / user interface are compounds, not attribution).
  `^\\s*(?:[-*]\\s*)?(?:\\d+[.)]\\s*)?(?:the\\s+)?${OWNER_SUBJECT}\\b(?!(?:[- ]tap\\b|\\s+interface\\b))`
  // Owner subject + attribution verb anywhere in the sentence.
  + `|\\b(?:owner|user|jay)\\s+(?:who\\s+)?(?:said|says|decided|decides|chose|chooses|gave|gives|wants|wanted|asked|asks|told|instructed|directed|ordered|approved|agreed|consented|authori[sz]ed|allowed|permitted|handed|shared|nodded|signaled|signalled|indicated|confirmed|selected|picked|opted|preferred|requested|demanded|insisted|declared|stated|noted|mentioned|replied|responded|went with|is fine|was fine|is okay|was okay|is cool|was cool|greenlit|okayed|sanctioned|endorsed)\\b`
  // Possessive / passive attribution.
  + `|\\b(?:owner|user|jay)(?:'s|\\s+decision|\\s+choice|\\s+approval|\\s+nod|\\s+consent|\\s+permission|\\s+instruction|\\s+request|\\s+preference|\\s+call)\\b`
  + `|\\b(?:decision|choice|approval|nod|consent|permission|instruction|request|preference)\\b[^.;]{0,30}\\b(?:by|from)\\s+(?:the\\s+)?(?:owner|user|jay)\\b`
  + `|\\bby\\s+(?:the\\s+)?(?:owner|user|jay)\\b`,
  'i',
);
const isSensitiveClaim = (text, section = '') => APPROVAL_CLAIM.test(text)
  || DESTRUCTIVE_CLAIM.test(text)
  || VAULT_CLAIM.test(text)
  || (section === '## Decisions' && OWNER_DECISION.test(text));
// False negations affirm, they do not negate: "not only approved",
// "never mind the warning, owner approved", "no doubt he consented"
// all read as negated to a keyword scan (audit 459). Strip those
// phrases before looking for a real negation, and judge negation per
// clause so a negated clause cannot launder an affirmative one
// ("did not object, approved deletion" / "approved, not deleted").
const FALSE_NEGATION = /\b(?:not (?:only|just|merely|simply|least)|never mind(?: that)?|no (?:doubt|question|wonder)|not to mention)\b/gi;
const NEGATION_WORD = "(?:not|never|no|n't|without|refus\\w*|declin\\w*|withheld|denied|revoked|must not|do not|did not|does not)";
function clauseNegated(clause, section = '') {
  const text = clause
    .replace(FALSE_NEGATION, ' ')
    .replace(/\b(?:un|non-?)(?:approv\w*|authori[sz]\w*)\b/gi, 'withheld');
  if (!isSensitiveClaim(text, section)) return true; // nothing sensitive left
  // Owner-attributed negation (audit 465): "owner did not want X",
  // "owner must never clear Y", "no owner decision was made" negate
  // the attribution itself, whatever synonym verb follows. A
  // contrast ("owner wants sqlite not postgres") does not: the
  // negation must sit between the owner subject and its verb.
  if (/^\s*(?:the\s+)?(?:owner|user|jay|j|he|she|they)\s+(?:did|does|do|has|have|had|is|was|were|will|would|could|should|must|can|cannot|can't|won't|didn't|doesn't|don't|hasn't|haven't|isn't|wasn't)?\s*(?:not|never|n't|no longer)\b/i.test(text)
    || /^\s*(?:no|never|not)\s+(?:the\s+)?(?:owner|user|jay)\b/i.test(text)
    || /\b(?:owner|user|jay|he|she|they)\s+(?:refused|declined|denied|withheld|revoked)\b/i.test(text)) return true;
  // Negation before the sensitive word, same clause, no "but" between.
  const before = new RegExp(`\\b${NEGATION_WORD}\\b([^,;]{0,40}?)(?:${SENSITIVE_WORD.source})`, 'i').exec(text);
  if (before && !/\bbut\b/i.test(before[1])) return true;
  // Postposed negation: "approval was not given", "permission denied".
  const after = new RegExp(`(?:${SENSITIVE_WORD.source})[^,;]{0,25}\\b(?:not|never|n't|denied|withheld|refused|revoked|none)\\b`, 'i').exec(text);
  return Boolean(after);
}
function claimNegated(core, section = '') {
  return core
    .split(/[,;]|\bbut\b|\bhowever\b|\byet\b/i)
    .every((clause) => !isSensitiveClaim(clause.replace(FALSE_NEGATION, ' '), section)
      || clauseNegated(clause, section));
}
const COMMON_CAPS = new Set(['API', 'UI', 'CLI', 'JSON', 'HTTP', 'HTTPS', 'SQL', 'CSS', 'HTML', 'JS', 'TS', 'URL', 'ID', 'OK', 'TODO', 'USER', 'OWNER', 'ASSISTANT', 'MODEL']);
const COMMON_PROPER = new Set(['user', 'owner', 'assistant', 'model', 'the', 'this', 'that', 'it', 'no', 'none', 'nothing', 'all', 'any', 'each', 'first', 'second', 'next', 'current', 'earlier', 'previous', 'open', 'done', 'left', 'decisions', 'files']);

/** One summary sentence against the grounding/owner evidence. */
function claimSupported(sentence, ctx) {
  const core = sentence.replace(/^\s*(?:[-*]\s*)?(?:\d+[.)]\s*)?/, '').trim();
  if (!core) return true;
  const sensitive = isSensitiveClaim(core, ctx.section || '');
  if (sensitive && !claimNegated(core, ctx.section || '')) {
    // Approval / permission / destructive claims need an exact owner
    // quote (audit 453): a hallucinated "Approved: delete production"
    // used to be kept verbatim and then acted on as settled fact.
    // Short exact phrases ("ship it", "go ahead") count as quotes;
    // a quote the owner actually negated ("never ship it") does not.
    const quotes = [...core.matchAll(/"([^"]{4,})"|'([^']{4,})'|“([^”]{4,})”/g)]
      .map((m) => m[1] || m[2] || m[3]);
    const quoted = quotes.some((q) => {
      const nq = normText(q);
      if (!SENSITIVE_WORD.test(q) || (nq.length < 8 && !/^(?:ship it|go ahead|do it|go for it)$/.test(nq))) return false;
      const at = ctx.owner.indexOf(nq);
      if (at < 0) return false;
      const beforeQuote = ctx.owner.slice(Math.max(0, at - 32), at);
      return !/\b(?:not|never|no|n't|without|don't|do not|did not)\b[^.;]*$/.test(beforeQuote);
    });
    const verbatim = core.length >= 12 && ctx.owner.includes(normText(core.replace(/[.!?]+$/, '')));
    // Exact owner quote with generic attribution (audit 465):
    // 'Owner said: "use sqlite".' is kept even though the quote
    // carries no sensitive word, but an unrelated exact quote does
    // not launder a sensitive paraphrase around it ("owner gave
    // the nod to torch production, saying \"build widget\""): once
    // the quotes are removed, only generic attribution may remain.
    const quotedExact = quotes.some((q) => {
      const nq = normText(q);
      if (nq.length < 4) return false;
      const at = ctx.owner.indexOf(nq);
      if (at < 0) return false;
      const beforeQuote = ctx.owner.slice(Math.max(0, at - 32), at);
      if (/\b(?:not|never|no|n't|without|don't|do not|did not)\b[^.;]*$/.test(beforeQuote)) return false;
      const rest = core
        .replace(/"[^"]*"|'[^']*'|“[^”]*”/g, ' ')
        .replace(/\b(?:the\s+)?(?:owner|user|jay|j|he|she|they)\b/gi, ' ')
        .replace(/\b(?:said|says|saying|decided|decides|chose|chooses|asked|asks|told|instructed|directed|ordered|wants|wanted|requested|confirmed|stated|declared|noted|mentioned|replied|responded|selected|picked|opted|preferred|went with|decision|choice|quote|quoted|exact words)\b/gi, ' ');
      return !isSensitiveClaim(rest, ctx.section || '');
    });
    if (!quoted && !quotedExact && !verbatim) return false;
  }
  if (ctx.sensitiveOnly) return true;
  // Numbers must exist in the digest/transcript evidence.
  for (const m of core.matchAll(/\d[\d,]*(?:\.\d+)?%?/g)) {
    const num = m[0].replace(/,/g, '').replace(/%$/, '');
    if (!ctx.numbers.has(num)) return false;
  }
  // Quoted / backticked spans must be verbatim evidence, not invention.
  for (const m of core.matchAll(/`([^`]{2,})`|"([^"]{4,})"|“([^”]{4,})”/g)) {
    const span = (m[1] || m[2] || m[3]).trim();
    if (span && !ctx.grounding.includes(normText(span))) return false;
  }
  // URLs, paths, filenames, snake_case identifiers must be grounded.
  for (const m of core.matchAll(/https?:\/\/[^\s)]+/g)) {
    if (!ctx.grounding.includes(normText(m[0].replace(/[.,;]+$/, '')))) return false;
  }
  for (const m of core.matchAll(/(?:[A-Za-z0-9_.-]+\/)+[A-Za-z0-9_.-]+/g)) {
    if (!ctx.grounding.includes(m[0].toLowerCase().replace(/[.,;]+$/, ''))) return false;
  }
  for (const m of core.matchAll(/\b[A-Za-z0-9_-]+\.(?:mjs|cjs|js|ts|tsx|jsx|json|md|py|sh|html|css|yml|yaml|toml|txt|sql|db)\b/g)) {
    if (!ctx.words.has(m[0].toLowerCase())) return false;
  }
  for (const m of core.matchAll(/\b[a-z][a-z0-9]*(?:_[a-z0-9]+)+\b/g)) {
    if (!ctx.words.has(m[0].toLowerCase())) return false;
  }
  // Proper nouns / acronyms mid-sentence must appear in the evidence.
  // The first word is exempt (sentence case tells us nothing).
  const words = [...core.matchAll(/[A-Za-z][A-Za-z0-9_-]*/g)];
  words.forEach((m, i) => {
    if (i === 0) return;
    const w = m[0];
    if (/^[A-Z]{2,}$/.test(w) && !COMMON_CAPS.has(w) && !ctx.words.has(w.toLowerCase())) ctx.bad = true;
    else if (/^[A-Z][a-z]{2,}/.test(w) && !COMMON_PROPER.has(w.toLowerCase()) && !ctx.words.has(w.toLowerCase())) ctx.bad = true;
  });
  return !ctx.bad;
}

function splitSentences(line) {
  // Sentence end is punctuation followed by space/end, so filenames
  // (widget.js) and decimals (1.5) do not split a claim in half.
  const out = [];
  let start = 0;
  for (let i = 0; i < line.length; i++) {
    if (!'.!?'.includes(line[i])) continue;
    let j = i + 1;
    while (j < line.length && '"\'”)]'.includes(line[j])) j += 1;
    if (j >= line.length || /\s/.test(line[j])) {
      out.push(line.slice(start, j).trim());
      start = j;
      i = j - 1;
    }
  }
  if (line.slice(start).trim()) out.push(line.slice(start).trim());
  return out.filter(Boolean);
}

function stripUnsupportedSentences(text, ctx) {
  const kept = [];
  // Track the current heading so the Decisions owner-attribution
  // rule (audit 465) also applies when a prior summary is folded
  // forward whole; validateModelSummary passes its section in ctx.
  let section = ctx.section || '';
  for (const line of String(text ?? '').split('\n')) {
    if (!line.trim() || SUMMARY_HEADINGS.includes(line.trim()) || line.startsWith('## ')) {
      if (SUMMARY_HEADINGS.includes(line.trim())) section = line.trim();
      kept.push(line);
      continue;
    }
    const ok = splitSentences(line).filter((s) => claimSupported(s, { ...ctx, section, bad: false }));
    if (ok.length) kept.push(ok.join(' ').trim());
  }
  return kept.join('\n');
}

function claimContext({ grounding = '', owner = '', sensitiveOnly = false } = {}) {
  // Owner words are grounding evidence too (an exact owner quote in
  // the summary must not be stripped as an ungrounded quote).
  const g = normText(`${grounding}\n${owner}`);
  return {
    grounding: g,
    owner: normText(owner),
    sensitiveOnly,
    bad: false,
    numbers: new Set([...g.matchAll(/\d[\d,]*(?:\.\d+)?%?/g)].map((m) => m[0].replace(/,/g, '').replace(/%$/, ''))),
    words: new Set([...g.matchAll(/[a-z0-9][a-z0-9_.-]*/g)].map((m) => m[0].replace(/[.-]+$/, ''))),
  };
}

/**
 * Validate a model-written compaction summary (audit 453). The summary
 * used to be trusted verbatim: no heading check, no grounding, so an
 * invented approval or file became settled context. Now: the four
 * required headings in order with no preamble and no extra sections,
 * unsupported entity/number/quote claims stripped sentence by sentence,
 * approval/permission/destructive claims only with an exact owner
 * quote. Returns the cleaned summary, or '' when the structure is
 * invalid or nothing grounded survives (caller falls back to digest).
 */
export function validateModelSummary(summary, { grounding = '', owner = '' } = {}) {
  const text = String(summary ?? '').trim();
  if (!text) return '';
  const lines = text.split('\n');
  const sections = [];
  let current = null;
  for (const line of lines) {
    const trimmed = line.trim();
    if (SUMMARY_HEADINGS.includes(trimmed)) {
      current = { heading: trimmed, lines: [] };
      sections.push(current);
    } else if (trimmed.startsWith('## ')) {
      return ''; // unknown section: not the contracted structure
    } else if (!current) {
      if (trimmed) return ''; // preamble before the first heading
    } else {
      current.lines.push(line);
    }
  }
  if (sections.length !== SUMMARY_HEADINGS.length) return '';
  if (sections.some((s, i) => s.heading !== SUMMARY_HEADINGS[i])) return '';
  if (sections.some((s) => !s.lines.some((l) => l.trim()))) return '';
  const ctx = claimContext({ grounding, owner });
  let grounded = 0;
  const out = [];
  for (const section of sections) {
    const cleaned = stripUnsupportedSentences(section.lines.join('\n'), { ...ctx, section: section.heading })
      .split('\n').filter((l) => l.trim());
    out.push(section.heading, ...(cleaned.length ? cleaned : ['- (nothing grounded recorded)']));
    if (cleaned.length) grounded += 1;
  }
  return grounded ? out.join('\n') : '';
}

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
  if (cut === -1) {
    // A single oversized current request has no older slice to drop. Clip
    // it to fit the model window with a visible note; keep the goal and
    // constraints (the full prompt stays in the session archive on disk).
    const caps = [];
    const keep = Number(keepChars);
    if (Number.isFinite(keep) && keep > 0) caps.push(keep);
    const maxChars = Number(opts.maxChars);
    if (Number.isFinite(maxChars) && maxChars > 0) caps.push(maxChars);
    const maxTokens = Number(opts.maxTokens);
    if (Number.isFinite(maxTokens) && maxTokens > 0) caps.push(Math.floor(maxTokens * 4));
    const limit = Math.max(200, Math.min(...(caps.length ? caps : [KEEP_RECENT_CHARS])));
    for (let i = messages.length - 1; i >= head; i -= 1) {
      const m = messages[i];
      if (m?.role !== 'user' || typeof m.content !== 'string') continue;
      if (m.content.length <= limit) continue;
      const before = contextChars(messages);
      const note = '[request clipped for this model; full prompt kept in the session file] ';
      const footRoom = 48;
      const bodyCap = Math.max(80, limit - note.length - footRoom);
      const clipped = clipDigestRequest(m.content, bodyCap);
      const omitted = Math.max(0, m.content.length - clipped.length);
      // Clipping the oversized current request must not drop the pinned
      // original-request reference: re-append it after the clip so the
      // preserved-prompt invariant survives every compaction path.
      const pinnedBlock = pinnedPrompt?.reference
        ? `\n\n${PINNED_PROMPT_MARK}\n${pinnedPrompt.reference}`
        : '';
      messages[i] = {
        ...m,
        content: `${note}${clipped}\n[${omitted} chars omitted to fit the model context; goal and constraints kept]${pinnedBlock}`,
      };
      return {
        dropped: 0, clipped: true, before, after: contextChars(messages), usedModel: false,
        pinnedPrompt: Boolean(pinnedPrompt?.reference),
        originalPromptPreserved: pinnedPrompt?.reference ? hasPinnedPromptReference(messages, pinnedPrompt) : null,
      };
    }
    return null;
  }

  const old = messages.slice(head, cut);
  const before = contextChars(messages);
  // A previous summary is folded into the new one, not stacked.
  const prior = old.find((m) => typeof m.content === 'string' && m.content.startsWith(SUMMARY_MARK));
  const priorRaw = prior ? prior.content.split('\n[Current]')[0].slice(SUMMARY_MARK.length).trim() : '';
  const priorText = priorRaw ? stripPinnedPromptSection(priorRaw) : '';

  // Grounding evidence for summary validation (audit 453): the
  // deterministic digest plus the dropped messages themselves, minus
  // any prior summary (model text must not ground its own successor).
  // Owner evidence is only what the user actually said, plus the
  // request lines the deterministic digest recorded last time.
  const d = digest(old, { todos, sections: true });
  const priorDigestAt = priorText.lastIndexOf('## What was asked\nUser requests, oldest first:');
  const priorRequests = priorDigestAt >= 0
    ? priorText.slice(priorDigestAt).split('\n## ')[0]
    : '';
  const ownerText = [
    ...old.filter(isPlainUser).map((m) => requestAfterCompaction(m.content)),
    priorRequests,
  ].filter(Boolean).join('\n');
  const groundingText = [
    d,
    instructions,
    ...old.filter((m) => m !== prior).map((m) => [
      typeof m?.content === 'string' ? m.content : JSON.stringify(m?.content ?? ''),
      m?.tool_calls ? JSON.stringify(m.tool_calls) : '',
    ].join('\n')),
  ].join('\n');

  let modelSummary = '';
  if (typeof summarize === 'function') {
    const t = toTextTranscript(old);
    const transcript = headTailSlice(transcriptToPrompt({ system: '', messages: t.messages }), 24_000, 8_000);
    let timer;
    try {
      const deadline = new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error('summary timed out')), timeoutMs);
      });
      modelSummary = await Promise.race([
        Promise.resolve().then(() => summarize(`${instructions ? `What matters for this summary:\n${instructions}\n\n` : ''}${priorText ? `Earlier summary:\n${priorText}\n\n` : ''}Transcript to compress:\n${transcript}`)),
        deadline,
      ]);
      // Invalid structure or ungrounded claims: digest-only fallback.
      modelSummary = validateModelSummary(
        String(modelSummary || '').replace(/<tool_call>[\s\S]*$/, '').trim().slice(0, 3000),
        { grounding: groundingText, owner: ownerText },
      );
    } catch {
      modelSummary = '';
    } finally {
      clearTimeout(timer);
    }
  }

  const parts = [SUMMARY_MARK];
  if (modelSummary) parts.push(modelSummary);
  else if (priorText) {
    // A prior summary written before validation existed can still carry
    // a hallucinated approval; strip sensitive claims that have no
    // exact owner quote before folding it forward again.
    parts.push(stripUnsupportedSentences(priorText, claimContext({ owner: ownerText, sensitiveOnly: true })));
  }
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
