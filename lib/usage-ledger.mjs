/**
 * Cost accounting for a session and the persistent usage ledger.
 *
 * The provider's own usage is authoritative whenever it is present; estimates
 * are only a fallback and are labelled as such. A model without a usable price
 * table contributes tokens but never money, and a mixed session keeps the
 * known subtotal while reporting that it is incomplete.
 */

import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const USAGE_FILE_VERSION = 1;

const number = (value, fallback = 0) => {
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? n : fallback;
};

const hasAny = (obj, keys) => keys.some((key) => obj && Object.prototype.hasOwnProperty.call(obj, key));

const pick = (...values) => values.find((v) => v !== undefined && v !== null);

/** Where the default ledger lives. `TERMUX_CODE_USAGE_FILE` is useful in tests. */
export function defaultUsageFile(env = process.env, home = os.homedir()) {
  return env?.TERMUX_CODE_USAGE_FILE || path.join(home, '.termux-code', 'usage.jsonl');
}

/**
 * Normalise the many provider usage shapes into four token buckets.
 *
 * OpenAI reports prompt/completion; Anthropic reports input/output plus cache
 * buckets. When a total prompt count is present, cache tokens are treated as
 * a subset of it (the OpenAI convention). When only input_tokens is present,
 * Anthropic's exclusive convention applies and the cache buckets are added.
 */
export function normalizeUsage(usage = null, { source = null } = {}) {
  const u = usage && typeof usage === 'object' ? usage : {};
  const cacheRead = number(pick(
    u.cache_read_input_tokens,
    u.cache_read_tokens,
    u.cacheReadInputTokens,
    u.cache_read,
    u.cacheRead,
    u.prompt_cache_hit_tokens,
  ));
  const cacheWrite = number(pick(
    u.cache_creation_input_tokens,
    u.cache_write_input_tokens,
    u.cache_write_tokens,
    u.cacheCreationInputTokens,
    u.cache_write,
    u.cacheWrite,
    u.prompt_cache_miss_tokens,
  ));

  const hasPromptTotal = hasAny(u, ['prompt', 'prompt_tokens', 'promptTokens', 'input']);
  const rawPrompt = number(pick(u.prompt, u.prompt_tokens, u.promptTokens, u.input, u.input_tokens, u.inputTokens));
  const prompt = hasPromptTotal ? rawPrompt : rawPrompt + cacheRead + cacheWrite;
  const completion = number(pick(
    u.completion,
    u.completion_tokens,
    u.completionTokens,
    u.output,
    u.output_tokens,
    u.outputTokens,
  ));

  return {
    prompt,
    completion,
    cacheRead,
    cacheWrite,
    total: prompt + completion,
    // An explicit source wins; otherwise a usage object with any token field
    // is provider-reported, and a bare object is an estimate.
    source: source || (hasAny(u, ['prompt', 'prompt_tokens', 'promptTokens', 'input', 'input_tokens', 'inputTokens',
      'completion', 'completion_tokens', 'completionTokens', 'output', 'output_tokens', 'outputTokens',
      'cache_read_input_tokens', 'cache_creation_input_tokens']) ? 'provider' : 'estimate'),
  };
}

/** True when a usage object actually carries token counts. */
export function hasUsage(usage) {
  if (!usage || typeof usage !== 'object') return false;
  return hasAny(usage, [
    'prompt', 'prompt_tokens', 'promptTokens', 'input', 'input_tokens', 'inputTokens',
    'completion', 'completion_tokens', 'completionTokens', 'output', 'output_tokens', 'outputTokens',
    'cache_read_input_tokens', 'cache_creation_input_tokens', 'cache_read_tokens', 'cache_write_tokens',
  ]);
}

/** Prefer provider usage; fall back to an estimate only when it is absent. */
export function chooseUsage(providerUsage, estimateUsage = null) {
  if (hasUsage(providerUsage)) return normalizeUsage(providerUsage, { source: 'provider' });
  if (hasUsage(estimateUsage)) return normalizeUsage(estimateUsage, { source: 'estimate' });
  return normalizeUsage(null, { source: 'estimate' });
}

/**
 * Price a token bundle from a model's per-million-token table. Cache buckets
 * are charged at their own price when supplied, otherwise at the input price;
 * the uncached prompt is the reported prompt minus those buckets so they are
 * never charged twice.
 */
export function priceUsage(model, usage = null) {
  const t = normalizeUsage(usage);
  const price = model?.price;
  const input = Number(price?.in);
  const output = Number(price?.out);
  let priced = Number.isFinite(input) && Number.isFinite(output);
  if (!priced && model?.free === true) priced = true;
  if (!priced) {
    return {
      usd: null,
      priced: false,
      source: t.source,
      tokens: t,
      promptUsd: null,
      completionUsd: null,
      cacheReadUsd: null,
      cacheWriteUsd: null,
    };
  }
  const inPrice = Number.isFinite(input) ? input : 0;
  const outPrice = Number.isFinite(output) ? output : 0;
  const cacheReadPrice = Number.isFinite(Number(price?.cacheRead)) ? Number(price.cacheRead) : inPrice;
  const cacheWritePrice = Number.isFinite(Number(price?.cacheWrite)) ? Number(price.cacheWrite) : inPrice;
  const uncached = Math.max(0, t.prompt - t.cacheRead - t.cacheWrite);
  const dollars = (tokens, perMillion) => (tokens / 1_000_000) * perMillion;
  const promptUsd = dollars(uncached, inPrice);
  const completionUsd = dollars(t.completion, outPrice);
  const cacheReadUsd = dollars(t.cacheRead, cacheReadPrice);
  const cacheWriteUsd = dollars(t.cacheWrite, cacheWritePrice);
  return {
    usd: promptUsd + completionUsd + cacheReadUsd + cacheWriteUsd,
    priced: true,
    source: t.source,
    tokens: t,
    promptUsd,
    completionUsd,
    cacheReadUsd,
    cacheWriteUsd,
  };
}

export function costFor(model, usage) {
  return priceUsage(model, usage).usd;
}

const blankBucket = () => ({
  prompt: 0,
  completion: 0,
  cacheRead: 0,
  cacheWrite: 0,
  total: 0,
  costUsd: 0,
  priced: true,
  turns: 0,
  wallMs: 0,
});

function addInto(bucket, tokens, cost, wallMs = 0) {
  bucket.prompt += tokens.prompt;
  bucket.completion += tokens.completion;
  bucket.cacheRead += tokens.cacheRead;
  bucket.cacheWrite += tokens.cacheWrite;
  bucket.total += tokens.total;
  bucket.turns += 1;
  bucket.wallMs += number(wallMs);
  if (cost.priced) bucket.costUsd += cost.usd;
  else bucket.priced = false;
  return bucket;
}

function modelKey(model) {
  return model?.provider && model?.id ? `${model.provider}/${model.id}` : (model?.id || model?.label || 'unknown');
}

function toolList(tools) {
  if (!Array.isArray(tools)) return [];
  return tools.map((tool) => {
    if (typeof tool === 'string') return { name: tool, calls: 1, durationMs: 0, tokens: 0 };
    const t = tool && typeof tool === 'object' ? tool : {};
    return {
      name: String(t.name || t.tool || 'unknown'),
      calls: Math.max(1, number(t.calls, 1)),
      durationMs: number(t.durationMs ?? t.wallMs),
      tokens: number(t.tokens),
    };
  });
}

/**
 * A per-session accumulator. `record` is one completed turn; it appends a
 * JSONL row best-effort and always updates the in-memory view.
 */
export class UsageLedger {
  constructor({ file = defaultUsageFile(), now = Date.now, sessionId = null, append = true } = {}) {
    this.file = file;
    this.now = now;
    this.sessionId = sessionId;
    this.append = append;
    this.startedAt = new Date(now()).toISOString();
    this.prompt = 0;
    this.completion = 0;
    this.cacheRead = 0;
    this.cacheWrite = 0;
    this.total = 0;
    this.costUsd = 0;
    this.priced = true;
    this.turns = 0;
    this.wallMs = 0;
    this.models = {};
    this.tools = {};
    this.lastSource = null;
    this.persistError = null;
  }

  /**
   * Record a turn. `usage` is the provider object when present; `estimate` is
   * the local fallback. The provider's counts win even when they are zero.
   */
  async record({ model = null, usage = null, estimate = null, tools = [], wallMs = 0, at = null } = {}) {
    const tokens = chooseUsage(usage, estimate);
    const cost = priceUsage(model, tokens);
    const when = at ? new Date(at) : new Date(this.now());
    const key = modelKey(model);
    this.models[key] ||= { ...blankBucket(), provider: model?.provider || null, id: model?.id || null, label: model?.label || null };
    this.models[key].source = tokens.source;
    addInto(this.models[key], tokens, cost, wallMs);
    for (const tool of toolList(tools)) {
      this.tools[tool.name] ||= { calls: 0, durationMs: 0, tokens: 0 };
      this.tools[tool.name].calls += tool.calls;
      this.tools[tool.name].durationMs += tool.durationMs;
      this.tools[tool.name].tokens += tool.tokens;
    }
    addInto(this, tokens, cost, wallMs);
    this.lastSource = tokens.source;
    const entry = {
      version: USAGE_FILE_VERSION,
      ts: when.toISOString(),
      session_id: this.sessionId,
      model: { provider: model?.provider || null, id: model?.id || null, label: model?.label || null },
      // Explicit winning-route label: the route that actually answered, not
      // the configured pin when failover moved the reply.
      winning_route: model?.provider && model?.id ? `${model.provider}/${model.id}` : null,
      prompt_tokens: tokens.prompt,
      completion_tokens: tokens.completion,
      cache_read_tokens: tokens.cacheRead,
      cache_write_tokens: tokens.cacheWrite,
      total_tokens: tokens.total,
      cost_usd: cost.priced ? cost.usd : null,
      priced: cost.priced,
      source: tokens.source,
      wall_ms: number(wallMs),
      tools: toolList(tools),
    };
    if (this.append && this.file) {
      try {
        await appendUsageRecord(this.file, entry);
        this.persistError = null;
      } catch (err) {
        // Accounting must never break the turn. The in-memory totals and the
        // snapshot remain valid; the CLI can surface persistError separately.
        this.persistError = err?.message || String(err);
      }
    }
    return entry;
  }

  snapshot() {
    return {
      session_id: this.sessionId,
      started_at: this.startedAt,
      prompt_tokens: this.prompt,
      completion_tokens: this.completion,
      cache_read_tokens: this.cacheRead,
      cache_write_tokens: this.cacheWrite,
      total_tokens: this.total,
      cost_usd: this.priced ? this.costUsd : null,
      priced: this.priced,
      turns: this.turns,
      wall_ms: this.wallMs,
      source: this.lastSource,
      // Snake-case aliases are what stream-json and the existing metrics use.
      prompt: this.prompt,
      completion: this.completion,
      cacheRead: this.cacheRead,
      cacheWrite: this.cacheWrite,
      total: this.total,
      costUsd: this.priced ? this.costUsd : null,
      models: Object.fromEntries(Object.entries(this.models).map(([key, value]) => [key, { ...value }])),
      tools: Object.fromEntries(Object.entries(this.tools).map(([key, value]) => [key, { ...value }])),
      persist_error: this.persistError,
    };
  }
}

/** Append one complete JSON line. The directory is created on first use. */
export async function appendUsageRecord(file, record) {
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.appendFile(file, JSON.stringify(record) + '\n', { encoding: 'utf8', mode: 0o600 });
}

/** Read a ledger, skipping malformed lines rather than failing the command. */
export async function readUsageRecords(file) {
  let raw;
  try {
    raw = await fs.readFile(file, 'utf8');
  } catch (err) {
    if (err?.code === 'ENOENT') return [];
    throw err;
  }
  const out = [];
  for (const line of raw.split('\n')) {
    if (!line.trim()) continue;
    try {
      const record = JSON.parse(line);
      if (record && typeof record === 'object') out.push(record);
    } catch {
      // A truncated write or a hand-edited line must not hide the rest.
    }
  }
  return out;
}

const DAY_MS = 24 * 60 * 60 * 1000;

export function startOfUtcDay(date) {
  const d = new Date(date);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
}

/** Monday 00:00 UTC. */
export function startOfUtcWeek(date) {
  const d = new Date(startOfUtcDay(date));
  const day = d.getUTCDay(); // 0 Sunday
  const back = day === 0 ? 6 : day - 1;
  return d.getTime() - back * DAY_MS;
}

export function startOfUtcMonth(date) {
  const d = new Date(date);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1);
}

function recordTime(record) {
  const t = Date.parse(record?.ts ?? record?.timestamp ?? record?.at ?? '');
  return Number.isFinite(t) ? t : null;
}

function recordTokens(record) {
  return {
    prompt: number(pick(record.prompt_tokens, record.prompt)),
    completion: number(pick(record.completion_tokens, record.completion)),
    cacheRead: number(pick(record.cache_read_tokens, record.cacheRead)),
    cacheWrite: number(pick(record.cache_write_tokens, record.cacheWrite)),
    total: number(pick(record.total_tokens, record.total,
      number(record.prompt_tokens ?? record.prompt) + number(record.completion_tokens ?? record.completion))),
  };
}

/** Sum records, preserving "unknown price" rather than treating it as zero. */
export function summarizeRecords(records = []) {
  const total = blankBucket();
  const models = {};
  const tools = {};
  let unknownPrice = 0;
  for (const record of records) {
    const tokens = recordTokens(record);
    const model = record.model || {};
    const key = modelKey(model);
    models[key] ||= { ...blankBucket(), provider: model.provider || null, id: model.id || null, label: model.label || null };
    const priced = record.cost_usd !== null && record.cost_usd !== undefined && Number.isFinite(Number(record.cost_usd));
    const cost = { priced, usd: priced ? Number(record.cost_usd) : 0 };
    models[key].source = record.source || models[key].source || null;
    addInto(models[key], tokens, cost, record.wall_ms);
    addInto(total, tokens, cost, record.wall_ms);
    if (!priced) { total.priced = false; models[key].priced = false; unknownPrice += 1; }
    for (const tool of toolList(record.tools)) {
      tools[tool.name] ||= { calls: 0, durationMs: 0, tokens: 0 };
      tools[tool.name].calls += tool.calls;
      tools[tool.name].durationMs += tool.durationMs;
      tools[tool.name].tokens += tool.tokens;
    }
  }
  return {
    records: records.length,
    prompt_tokens: total.prompt,
    completion_tokens: total.completion,
    cache_read_tokens: total.cacheRead,
    cache_write_tokens: total.cacheWrite,
    total_tokens: total.total,
    cost_usd: total.priced ? total.costUsd : null,
    priced: total.priced,
    unknown_price_records: unknownPrice,
    turns: total.turns,
    wall_ms: total.wallMs,
    models,
    tools,
    // Camel-case aliases for callers that prefer them.
    prompt: total.prompt,
    completion: total.completion,
    costUsd: total.priced ? total.costUsd : null,
  };
}

/**
 * Calendar totals in UTC: today, Monday-start week, month, and all time.
 * `byPeriod` and `all` are aliases so both command and API callers are served.
 */
export function aggregateUsage(records = [], { now = Date.now } = {}) {
  const at = new Date(typeof now === 'function' ? now() : now);
  const dayStart = startOfUtcDay(at);
  const weekStart = startOfUtcWeek(at);
  const monthStart = startOfUtcMonth(at);
  const buckets = { today: [], week: [], month: [], all: [] };
  for (const record of records) {
    const t = recordTime(record);
    if (t === null) continue;
    buckets.all.push(record);
    if (t >= monthStart) buckets.month.push(record);
    if (t >= weekStart) buckets.week.push(record);
    if (t >= dayStart) buckets.today.push(record);
  }
  const today = summarizeRecords(buckets.today);
  const week = summarizeRecords(buckets.week);
  const month = summarizeRecords(buckets.month);
  const all = summarizeRecords(buckets.all);
  return {
    today,
    week,
    month,
    all,
    byPeriod: { today, week, month, all },
  };
}

/** Read + aggregate in one call; a missing ledger is an empty total. */
export async function usageTotals(file = defaultUsageFile(), { now = Date.now } = {}) {
  return aggregateUsage(await readUsageRecords(file), { now });
}
