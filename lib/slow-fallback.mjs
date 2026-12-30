/**
 * Slow text-protocol fallback budget (owner brief 2026-12-28, round 5).
 *
 * Slow tool-less routes are a last resort after sticky/healthy fast routes
 * fail fast. They may be called at most SLOW_FALLBACK_CAP times per prompt
 * per slice; a route that answers text with no tool call while a build task
 * still needs its first write loses health and is banned for that prompt
 * (persisted in the workspace so the next slice does not pick it again).
 */
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';

export const SLOW_FALLBACK_CAP = 3;

/** Stable prompt identity for per-prompt slow fallback state. A compacted
 * resumed continuation (whose visible prompt is only "continue") inherits
 * the original task prompt key instead of getting a new key and losing its
 * banned routes or resetting the per-slice cap. */
export function slowPromptKeyFor({ taskPrompt = '', messages = [], fallback = '', sessionId = '' } = {}) {
  const clean = (v) => String(v ?? '').replace(/\r\n?/g, '\n').trim();
  const isCont = (v) => /^(?:continue|go on|keep going|resume|carry on|proceed|finish it|try again)[\s.!?]*$/i.test(clean(v));
  const SUMMARY_MARK = '[Earlier conversation, compacted]';
  const CURRENT_MARK = '\n[Current]\n';
  // A compacted summary message may still carry the folded current request
  // after [Current]; return only that part, and treat the summary body as
  // non-task text so it never becomes the prompt key by itself.
  const fromMessage = (raw) => {
    let text = String(raw ?? '');
    if (text.startsWith(SUMMARY_MARK)) {
      const idx = text.indexOf(CURRENT_MARK);
      text = idx >= 0 ? text.slice(idx + CURRENT_MARK.length) : '';
    }
    text = clean(text);
    if (!text || isCont(text)) return '';
    if (/^(?:\[compacted|\[Earlier conversation, compacted\]|summary\b|compacted summary|## (?:What was asked|Goal))\b/i.test(text)) return '';
    return text;
  };
  let source = clean(taskPrompt);
  if (source && (isCont(source) || fromMessage(source) === '')) source = '';
  if (!source) {
    const list = Array.isArray(messages) ? messages : [];
    const candidates = list
      .filter((m) => m?.role === 'user' && typeof m.content === 'string')
      .map((m) => fromMessage(m.content));
    // Prefer a non-continuation original task also present in the compacted
    // transcript; otherwise use the stored task/checkpoint fallback.
    source = candidates.find(Boolean) || '';
  }
  if (!source && fromMessage(fallback)) source = fromMessage(fallback);
  if (!source) source = clean(sessionId) || 'session';
  return createHash('sha256').update(source).digest('hex').slice(0, 16);
}
export const SLOW_BAN_TTL_MS = 24 * 60 * 60_000;

export function slowRouteKey(model) {
  const provider = String(model?.provider ?? '').trim().toLowerCase();
  const id = String(model?.id ?? '').trim();
  return provider && id ? `${provider}/${id}` : '';
}

/** Cap and reason printed on every `[call]` line that has slow state. */
export function formatSlowCallLine(summary) {
  if (!summary || typeof summary !== 'object') return '';
  const used = Number.isFinite(Number(summary.used)) ? Number(summary.used) : 0;
  const limit = Number.isFinite(Number(summary.limit)) ? Number(summary.limit) : SLOW_FALLBACK_CAP;
  const reason = String(summary.reason || (summary.capReached
    ? 'slow cap reached: slow routes skipped; next call must write'
    : 'slow fallback not needed')).replace(/\s+/g, ' ').trim();
  return ` slow_cap=${used}/${limit} slow_reason=${reason}`;
}

export class SlowFallbackState {
  constructor({ file = null, promptKey = '', limit = SLOW_FALLBACK_CAP, now = Date.now, ttlMs = SLOW_BAN_TTL_MS } = {}) {
    this.file = file;
    this.promptKey = String(promptKey || 'prompt');
    this.limit = Math.max(0, Number.isFinite(Number(limit)) ? Number(limit) : SLOW_FALLBACK_CAP);
    this.now = now;
    this.ttlMs = ttlMs;
    this.calls = 0; // per slice (process), reset in a new CLI process
    this.banned = new Map(); // routeKey -> { at, reason } for this prompt
    this.lastReason = 'slow fallback not needed';
    this.skippedCap = false;
    this.touched = false;
    this.load();
  }

  load() {
    if (!this.file) return;
    try {
      const raw = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      const entry = raw?.prompts?.[this.promptKey];
      const bans = entry?.bans && typeof entry.bans === 'object' ? entry.bans : {};
      const now = this.now();
      for (const [key, ban] of Object.entries(bans)) {
        if (!key || !ban || !Number.isFinite(Number(ban.at))) continue;
        if (now - Number(ban.at) > this.ttlMs) continue;
        this.banned.set(key, { at: Number(ban.at), reason: String(ban.reason || 'no tool call in build task') });
      }
    } catch { /* missing/corrupt store = clean start */ }
  }

  save() {
    if (!this.file) return;
    try {
      let raw = {};
      try {
        const parsed = JSON.parse(fs.readFileSync(this.file, 'utf8'));
        if (parsed && typeof parsed === 'object') raw = parsed;
      } catch { /* start fresh */ }
      if (!raw.prompts || typeof raw.prompts !== 'object') raw.prompts = {};
      const now = this.now();
      // Prune expired prompt entries, then write only this prompt's bans.
      for (const [prompt, entry] of Object.entries(raw.prompts)) {
        const bans = entry?.bans && typeof entry.bans === 'object' ? entry.bans : {};
        const kept = {};
        for (const [key, ban] of Object.entries(bans)) {
          if (ban && Number.isFinite(Number(ban.at)) && now - Number(ban.at) <= this.ttlMs) kept[key] = ban;
        }
        if (Object.keys(kept).length) raw.prompts[prompt] = { ...entry, bans: kept };
        else delete raw.prompts[prompt];
      }
      raw.prompts[this.promptKey] = {
        ...(raw.prompts[this.promptKey] || {}),
        bans: Object.fromEntries([...this.banned.entries()].map(([key, ban]) => [key, { ...ban }])),
      };
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      const tmp = `${this.file}.tmp-${process.pid}`;
      fs.writeFileSync(tmp, JSON.stringify({ version: 1, prompts: raw.prompts }));
      fs.renameSync(tmp, this.file);
    } catch { /* persistence must never break routing */ }
  }

  remaining() {
    return Math.max(0, this.limit - this.calls);
  }

  isBanned(model) {
    const key = slowRouteKey(model);
    return Boolean(key && this.banned.has(key));
  }

  canCall(model) {
    const key = slowRouteKey(model);
    return Boolean(key) && !this.banned.has(key) && this.calls < this.limit;
  }

  noteCall(model) {
    this.calls += 1;
    this.touched = true;
    return this.calls;
  }

  ban(model, reason = 'text-only reply with no tool call in build task') {
    const key = slowRouteKey(model);
    if (!key) return false;
    this.banned.set(key, { at: this.now(), reason: String(reason) });
    this.touched = true;
    this.save();
    return true;
  }

  noteReason(reason) {
    if (reason) {
      this.lastReason = String(reason).replace(/\s+/g, ' ').trim().slice(0, 180);
      this.touched = true;
    }
  }

  markCapReached(reason = 'slow cap reached: slow routes skipped; next call must write') {
    this.skippedCap = true;
    this.noteReason(reason);
  }

  /** Round-17: scope the per-slice call cap to a new auto-continue slice.
   * Prompt-scoped no-tool bans stay (they are persisted and still valid). */
  resetSlice() {
    this.calls = 0;
    this.skippedCap = false;
    this.lastReason = 'slow fallback not needed';
  }

  summary() {
    return {
      limit: this.limit,
      used: Math.min(this.calls, this.limit),
      calls: this.calls,
      remaining: this.remaining(),
      capReached: this.calls >= this.limit || this.skippedCap,
      skippedCap: this.skippedCap,
      banned: [...this.banned.keys()],
      reason: this.lastReason,
      touched: this.touched,
    };
  }
}
