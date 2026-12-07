import { test } from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  UsageLedger,
  normalizeUsage,
  chooseUsage,
  priceUsage,
  aggregateUsage,
  readUsageRecords,
  appendUsageRecord,
  summarizeRecords,
} from '../lib/usage-ledger.mjs';

const MODEL = { provider: 'test', id: 'priced', price: { in: 1, out: 2, cacheRead: 0.1, cacheWrite: 0.5 } };

test('normalizes the common provider usage shapes', () => {
  assert.deepEqual(
    (({ prompt, completion, cacheRead, cacheWrite, source }) => ({ prompt, completion, cacheRead, cacheWrite, source }))(
      normalizeUsage({ prompt_tokens: 100, completion_tokens: 20 })
    ),
    { prompt: 100, completion: 20, cacheRead: 0, cacheWrite: 0, source: 'provider' }
  );
  assert.equal(normalizeUsage({ input_tokens: 100, output_tokens: 25 }).completion, 25);
  const anthropic = normalizeUsage({ input_tokens: 100, output_tokens: 25, cache_read_input_tokens: 40, cache_creation_input_tokens: 10 });
  assert.equal(anthropic.prompt, 150, 'Anthropic input excludes cache and must add it back');
  assert.equal(anthropic.cacheRead, 40);
  assert.equal(normalizeUsage({ prompt: 10, completion: 2, cache_read_input_tokens: 4 }).prompt, 10, 'OpenAI prompt includes cache');
});

test('provider usage beats an estimate and is labelled', () => {
  const chosen = chooseUsage({ prompt_tokens: 100, completion_tokens: 20 }, { prompt: 999, completion: 999 });
  assert.equal(chosen.prompt, 100);
  assert.equal(chosen.source, 'provider');
  const estimated = chooseUsage(null, { prompt: 7, completion: 3 });
  assert.equal(estimated.source, 'estimate');
  assert.equal(estimated.total, 10);
});

test('price math charges cache buckets once and never invents a price', () => {
  const priced = priceUsage(MODEL, { prompt: 1_000_000, completion: 500_000, cache_read_input_tokens: 200_000, cache_creation_input_tokens: 100_000 });
  // 700k uncached * $1/M + 500k output * $2/M + 200k read * $0.1/M + 100k write * $0.5/M
  assert.ok(Math.abs(priced.usd - (0.7 + 1 + 0.02 + 0.05)) < 1e-12);
  assert.equal(priced.priced, true);
  const unknown = priceUsage({ provider: 'test', id: 'mystery' }, { prompt: 100, completion: 10 });
  assert.equal(unknown.usd, null);
  assert.equal(unknown.priced, false);
  assert.equal(unknown.tokens.total, 110);
  assert.equal(priceUsage({ free: true }, { prompt: 100, completion: 10 }).usd, 0);
});

test('ledger accumulates session, per-model and per-tool totals', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'tc-ledger-'));
  try {
    const file = path.join(dir, 'usage.jsonl');
    const ledger = new UsageLedger({ file, sessionId: 's1', now: () => Date.parse('2026-05-20T12:00:00Z'), append: false });
    await ledger.record({ model: MODEL, usage: { prompt_tokens: 1_000_000, completion_tokens: 500_000 }, tools: [{ name: 'read_file', durationMs: 12 }], wallMs: 100 });
    await ledger.record({ model: MODEL, estimate: { prompt: 200, completion: 100 }, usage: null, tools: ['bash'], wallMs: 50 });
    const snap = ledger.snapshot();
    assert.equal(snap.prompt_tokens, 1_000_200);
    assert.equal(snap.completion_tokens, 500_100);
    assert.equal(snap.total_tokens, 1_500_300);
    assert.equal(snap.turns, 2);
    assert.equal(snap.wall_ms, 150);
    assert.equal(snap.tools.read_file.calls, 1);
    assert.equal(snap.tools.bash.calls, 1);
    assert.equal(snap.source, 'estimate');
    assert.ok(Math.abs(snap.cost_usd - 2.0004) < 1e-9);
    assert.equal(snap.models['test/priced'].turns, 2);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('unknown-priced sessions expose tokens but no cost', async () => {
  const ledger = new UsageLedger({ append: false });
  await ledger.record({ model: { provider: 'test', id: 'mystery' }, usage: { prompt_tokens: 10, completion_tokens: 5 } });
  const snap = ledger.snapshot();
  assert.equal(snap.cost_usd, null);
  assert.equal(snap.total_tokens, 15);
  assert.equal(snap.priced, false);
});

test('appends JSONL and aggregates today/week/month/per model', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'tc-ledger-totals-'));
  try {
    const file = path.join(dir, 'usage.jsonl');
    const rows = [
      ['2026-05-20T10:00:00Z', 100],
      ['2026-05-18T10:00:00Z', 200],
      ['2026-05-11T10:00:00Z', 400],
      ['2026-05-02T10:00:00Z', 800],
      ['2026-04-30T10:00:00Z', 1600],
    ];
    for (const [ts, prompt] of rows) {
      await appendUsageRecord(file, {
        ts,
        session_id: 's',
        model: { provider: 'test', id: 'priced' },
        prompt_tokens: prompt,
        completion_tokens: 1,
        total_tokens: prompt + 1,
        cost_usd: prompt * 0.000001,
        priced: true,
        source: 'provider',
        wall_ms: 10,
        tools: [{ name: 'read_file', calls: 1, tokens: 0, durationMs: 2 }],
      });
    }
    // A corrupt line must not throw or hide the rows around it.
    await fs.appendFile(file, '{not json}\n');
    const records = await readUsageRecords(file);
    assert.equal(records.length, 5);
    const totals = aggregateUsage(records, { now: Date.parse('2026-05-20T12:00:00Z') });
    assert.equal(totals.today.prompt_tokens, 100);
    assert.equal(totals.week.prompt_tokens, 300);
    assert.equal(totals.month.prompt_tokens, 1500);
    assert.equal(totals.all.prompt_tokens, 3100);
    assert.equal(totals.all.tools.read_file.calls, 5);
    assert.equal(totals.month.models['test/priced'].turns, 4);
    assert.ok(Math.abs(totals.month.cost_usd - 0.0015) < 1e-12);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('summarizeRecords keeps an unknown price visible', () => {
  const totals = summarizeRecords([
    { ts: '2026-05-20T10:00:00Z', model: { provider: 'a', id: 'b' }, prompt_tokens: 10, completion_tokens: 1, cost_usd: null },
  ]);
  assert.equal(totals.cost_usd, null);
  assert.equal(totals.total_tokens, 11);
  assert.equal(totals.unknown_price_records, 1);
});
