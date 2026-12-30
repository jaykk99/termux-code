import { test } from 'node:test';
import assert from 'node:assert/strict';
import { providerFailureKind, providerFailureSummary, safeProviderAttemptLines, safeProviderFailureLines } from '../lib/provider-diagnostics.mjs';

test('classifies queue timeouts, connection errors and quota failures separately', () => {
  assert.equal(providerFailureKind('Horde timed out waiting in the queue.'), 'queue timeout');
  assert.equal(providerFailureKind('Worker queue deadline exceeded'), 'queue timeout');
  assert.equal(providerFailureKind('Upstream timed out after 60s'), 'timeout');
  assert.equal(providerFailureKind('HTTP 429: queue limit reached'), 'quota/rate limit');
  assert.equal(providerFailureKind('fetch failed: ENOTFOUND'), 'network');
  assert.equal(providerFailureKind('HTTP 429 Too Many Requests'), 'quota/rate limit');
  assert.equal(providerFailureKind('HTTP 401 Unauthorized'), 'auth/access');
  assert.equal(providerFailureKind('HTTP 503'), 'service error');
  assert.equal(providerFailureKind('empty reply'), 'empty reply');
  assert.equal(providerFailureKind('unusable reply'), 'empty reply');
});

test('classifies the other real Horde failure strings instead of leaving them unclassified', () => {
  // Grounded in lib/agent.mjs: these are the exact errors the Horde
  // client throws. Live 2026-12-10 the T9 box showed "unclassified error"
  // for one of them.
  assert.equal(providerFailureKind('Horde: queue rejected the job.'), 'queue rejected');
  assert.equal(providerFailureKind('Horde: job finished with an empty generation.'), 'empty reply');
  assert.equal(providerFailureKind('Horde: job collapsed into repeating the same lines.'), 'degenerate reply');
  assert.equal(providerFailureKind('Horde: job faulted in the queue (error).'), 'worker job failed');
});

test('labels the venice-guest route by name instead of unlabelled route', () => {
  assert.deepEqual(safeProviderFailureLines([
    { provider: 'venice-guest', error: 'venice-guest is out of quota or rate-limited' },
  ]), ['venice-guest: quota/rate limit']);
});
test('does not give a provider decline its own class', () => {
  // No separate "declined" kind: a provider turning a request down is
  // classified like any other unclassified failure.
  assert.equal(providerFailureKind('refused the request; trying the next route'), 'other');
});
test('summarizes every failed attempt without exposing raw errors or keys', () => {
  const attempts = [
    {ok:false,error:'HTTP 401 invalid token SECRET'},
    {ok:false,error:'Horde timed out waiting in the queue.'},
    {ok:false,error:'HTTP 429'},
    {ok:false,error:'ETIMEDOUT'},
    {ok:true,error:'ignored'},
  ];
  assert.equal(providerFailureSummary(attempts), 'auth/access: 1; queue timeout: 1; quota/rate limit: 1; timeout: 1');
  assert.equal(providerFailureSummary([]), '');
  assert.equal(providerFailureSummary(undefined), '');
});


test('does not count skipped providers as failures', () => {
  const skipped = {ok:false,skipped:true,error:'Horde queue already congested'};
  const timedOut = {ok:false,error:'Horde timed out waiting in the queue.'};
  assert.equal(providerFailureSummary([
    timedOut,
    skipped,
    null,
    {ok:true,error:'ignored'},
  ]), providerFailureKind(timedOut.error) + ': 1');
  assert.equal(providerFailureSummary([skipped]), '');
});

test('shows safe route and status without copying arbitrary names, payloads, or URLs', () => {
  assert.deepEqual(safeProviderFailureLines([
    {provider:'horde', error:'HTTP 429 bearer should-never-print'},
    {provider:'kilo', error:'https://example.test/private/secret returned something unrecognised'},
    {provider:'privatekey', error:'400: details'},
    {provider:'horde', error:'HTTP 429 different secret'},
    {provider:'horde', skipped:true, error:'never tried'},
  ]), ['horde: quota/rate limit (HTTP 429) ×2', 'kilo: unclassified error', 'unlabelled route: request rejected (HTTP 400)']);
});

test('distinguishes an unreadable Horde feed from no eligible workers', () => {
  assert.deepEqual(safeProviderFailureLines([
    { provider: 'horde', error: 'AI Horde: worker status unavailable; availability could not be verified.' },
    { provider: 'horde', error: 'AI Horde: no uncensored workers online (refusing an any-worker job).' },
  ]), ['horde: worker status unavailable', 'horde: no eligible workers']);
});

test('names recognizable Horde failures without echoing the provider payload', () => {
  assert.deepEqual(safeProviderFailureLines([
    {provider:'horde', error:'Horde: job faulted in the queue (sample private field).'},
    {provider:'horde', error:'Horde: job finished by replaying the prompt instead of answering.'},
  ]), ['horde: worker job failed', 'horde: prompt replay']);
});


test('last-turn diagnostics preserve Horde HTTP status without printing raw response text', () => {
  const attempts = [
    { provider: 'horde', error: 'Horde 400 (BadRequest): private payload', latencyMs: 200 },
    { provider: 'horde', error: 'Horde 429: quota', latencyMs: 500 },
    { provider: 'unknown-host.example', error: 'opaque credentials abc', latencyMs: 800 },
    { provider: 'horde', error: 'ignored', skipped: true },
  ];
  assert.deepEqual(safeProviderAttemptLines(attempts), [
    '1. horde: request rejected (HTTP 400) · 0.2s',
    '2. horde: quota/rate limit (HTTP 429) · 0.5s',
    '3. unlabelled route: unclassified error · 0.8s',
  ]);
  assert.equal(providerFailureKind('Horde: no job id returned.'), 'invalid provider response');
  assert.deepEqual(safeProviderFailureLines(attempts), [
    'horde: request rejected (HTTP 400)', 'horde: quota/rate limit (HTTP 429)', 'unlabelled route: unclassified error',
  ]);
});

test('Horde 400 context errors and 429 limits give distinct safe diagnoses', () => {
  assert.deepEqual(safeProviderFailureLines([
    {provider:'horde', error:'Horde 400 (PromptExceedsContext): user prompt and secret'},
    {provider:'horde', error:'Horde 400 (MaintenanceMode): do not echo'},
    {provider:'horde', error:'Horde 400 (PrivateIdentifier): do not echo'},
    {provider:'horde', error:'Horde 429: do not echo'},
    {provider:'horde', error:'Horde 404 (RequestNotFound): private job ID'},
  ]), ['horde: conversation too long (HTTP 400)', 'horde: Horde is in maintenance (HTTP 400)',
       'horde: request rejected (HTTP 400)', 'More failures: see /verbose locally.']);
  assert.deepEqual(safeProviderFailureLines([
    {provider:'horde', error:'Horde 404 (RequestNotFound): private job ID'},
    {provider:'horde', error:'Horde 429: do not echo'},
  ]), ['horde: queued job no longer exists (HTTP 404)', 'horde: quota/rate limit (HTTP 429)']);
});

test('shows the upstream Horde access status instead of the gateway wrapper status', () => {
  const wrapped = { provider: 'horde', status: 502, error: '{"code":"UPSTREAM","message":"Horde 403 (TimeoutIP): private payload"}' };
  const outage = { provider: 'horde', status: 502, error: 'HTTP 502: service unavailable' };
  assert.deepEqual(safeProviderAttemptLines([wrapped, outage]), [
    '1. horde: IP access block (HTTP 403)',
    '2. horde: service error (HTTP 502)',
  ]);
});
