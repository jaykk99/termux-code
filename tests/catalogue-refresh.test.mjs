/**
 * Tests for lib/catalogue-refresh.mjs — a long interactive session must
 * not walk a catalogue frozen at startup: Horde eta/worker snapshots go
 * stale in minutes, workers come and go, and the failover chain's
 * idle-vs-busy decisions read that eta. Refreshing must never shrink
 * the chain to nothing on a flaky fetch, never silently move a manual
 * /model pin, and never leave the seat empty.
 * Run: node --test tests/catalogue-refresh.test.mjs
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  CATALOGUE_TTL_MS,
  catalogueTtlMs,
  isCatalogueStale,
  mergeCatalogueRefresh,
} from '../lib/catalogue-refresh.mjs';
import { retryChainWalk, FailoverError } from '../lib/failover.mjs';

const horde = (id, eta) => ({ id, provider: 'horde', source: 'direct', label: id, eta });
const other = (id) => ({ id, provider: 'venice-guest', source: 'direct', label: id });

describe('catalogue staleness', () => {
  it('is fresh inside the TTL and stale past it', () => {
    const loadedAt = 1_000_000;
    assert.equal(isCatalogueStale(loadedAt, loadedAt + CATALOGUE_TTL_MS - 1), false);
    assert.equal(isCatalogueStale(loadedAt, loadedAt + CATALOGUE_TTL_MS), true);
  });

  it('treats a missing or bogus load time as stale, never as fresh forever', () => {
    assert.equal(isCatalogueStale(null, Date.now()), true);
    assert.equal(isCatalogueStale(undefined, Date.now()), true);
    assert.equal(isCatalogueStale(Number.NaN, Date.now()), true);
    assert.equal(isCatalogueStale(0, Date.now()), true);
  });

  it('honours a sane env TTL override and ignores a bogus one', () => {
    assert.equal(catalogueTtlMs({ TERMUX_CODE_CATALOGUE_TTL_MS: '60000' }), 60_000);
    assert.equal(catalogueTtlMs({ TERMUX_CODE_CATALOGUE_TTL_MS: '0' }), CATALOGUE_TTL_MS);
    assert.equal(catalogueTtlMs({ TERMUX_CODE_CATALOGUE_TTL_MS: 'soon' }), CATALOGUE_TTL_MS);
    assert.equal(catalogueTtlMs({}), CATALOGUE_TTL_MS);
    // A tiny override must not turn every turn into a catalogue fetch.
    assert.equal(catalogueTtlMs({ TERMUX_CODE_CATALOGUE_TTL_MS: '1' }), 30_000);
  });
});

describe('mergeCatalogueRefresh()', () => {
  it('re-seats on the fresh entry so eta and workers are current', () => {
    const seat = horde('koboldcpp/Qwen3.5-35B-A3B-heretic-v2', 900);
    const freshSeat = horde('koboldcpp/Qwen3.5-35B-A3B-heretic-v2', 0);
    const fresh = [horde('Qwen/Qwen4-35B-A3B', 0), freshSeat];
    const merged = mergeCatalogueRefresh({ current: [seat], fresh, seat, manual: false });
    assert.equal(merged.refreshed, true);
    assert.equal(merged.seat, freshSeat);
    assert.equal(merged.seat.eta, 0);
    assert.deepEqual(merged.models, fresh);
  });

  it('keeps the current catalogue when the refresh comes back empty', () => {
    const seat = horde('a-heretic', 10);
    const current = [seat, other('venice')];
    for (const fresh of [[], null, undefined, 'nope']) {
      const merged = mergeCatalogueRefresh({ current, fresh, seat, manual: false });
      assert.equal(merged.refreshed, false);
      assert.equal(merged.models, current);
      assert.equal(merged.seat, seat);
    }
  });

  it('never moves a manual pin that dropped out of the fresh list', () => {
    const seat = horde('pinned-heretic', 10);
    const fresh = [horde('new-heretic', 0), other('venice')];
    const merged = mergeCatalogueRefresh({ current: [seat], fresh, seat, manual: true });
    assert.equal(merged.refreshed, true);
    assert.equal(merged.seat, seat);
    assert.equal(merged.seatKept, true);
    // The pin stays reachable as the seat and the fresh chain follows it.
    assert.deepEqual(merged.models, [seat, ...fresh]);
  });

  it('re-seats a non-manual seat that dropped out via the default picker', () => {
    const seat = horde('gone-heretic', 10);
    const fresh = [horde('new-heretic', 0), other('venice')];
    const merged = mergeCatalogueRefresh({
      current: [seat], fresh, seat, manual: false,
      pickDefault: (list) => list[1],
    });
    assert.equal(merged.seat, fresh[1]);
    assert.deepEqual(merged.models, fresh);
  });

  it('never leaves the seat empty when the picker finds nothing', () => {
    const seat = horde('gone-heretic', 10);
    const fresh = [horde('new-heretic', 0)];
    const merged = mergeCatalogueRefresh({
      current: [seat], fresh, seat, manual: false, pickDefault: () => null,
    });
    assert.equal(merged.seat, seat);
    assert.deepEqual(merged.models, [seat, ...fresh]);
  });

  it('dedupes the fresh list by provider/id/source, worst eta merges (audit 475)', () => {
    const seat = horde('a-heretic', 10);
    const freshSeat = horde('a-heretic', 0);
    const fresh = [freshSeat, horde('a-heretic', 500), other('venice'), other('venice')];
    const merged = mergeCatalogueRefresh({ current: [seat], fresh, seat, manual: false });
    assert.equal(merged.models.length, 2);
    assert.equal(merged.models[0].eta, 500, 'duplicate eta0 does not launder eta500');
    assert.equal(merged.seat.id, 'a-heretic');
    assert.equal(merged.seat.eta, 500);
  });

  it('does not match a same-id model from a different provider as the seat', () => {
    const seat = horde('shared-id', 10);
    const impostor = { id: 'shared-id', provider: 'kilo', source: 'direct', label: 'x' };
    const fresh = [impostor, horde('new-heretic', 0)];
    const merged = mergeCatalogueRefresh({
      current: [seat], fresh, seat, manual: true,
    });
    assert.equal(merged.seat, seat);
    assert.deepEqual(merged.models, [seat, ...fresh]);
  });
});

describe('retryChainWalk beforeRetry hook', () => {
  it('awaits the hook between walks so a re-walk can use a fresh catalogue', async () => {
    let catalogue = ['stale-worker'];
    const seen = [];
    let calls = 0;
    const reply = await retryChainWalk(
      async () => {
        calls += 1;
        seen.push([...catalogue]);
        if (calls === 1) throw new FailoverError('All provider attempts failed.', [{ provider: 'horde', modelId: 'm', ok: false, error: 'AI Horde: worker status unavailable; no workers online' }]);
        return 'ok';
      },
      {
        sleep: async () => {},
        beforeRetry: async () => { catalogue = ['fresh-worker']; },
      },
    );
    assert.equal(reply, 'ok');
    assert.deepEqual(seen, [['stale-worker'], ['fresh-worker']]);
  });

  it('a failing refresh hook never blocks the re-walk', async () => {
    let calls = 0;
    const reply = await retryChainWalk(
      async () => {
        calls += 1;
        if (calls === 1) throw new FailoverError('All provider attempts failed.', [{ provider: 'horde', modelId: 'm', ok: false, error: 'AI Horde: worker status unavailable; no workers online' }]);
        return 'ok';
      },
      {
        sleep: async () => {},
        beforeRetry: async () => { throw new Error('catalogue fetch died'); },
      },
    );
    assert.equal(reply, 'ok');
    assert.equal(calls, 2);
  });
});
