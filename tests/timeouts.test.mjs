/**
 * Deadlines, streaming and cancellation — proven without a provider key.
 *
 * Everything here runs against a local HTTP server or a stub fetch, so the
 * suite stays hermetic and quick. The slow real-network paths are simulated
 * precisely: headers that never arrive, a stream that goes quiet mid-answer,
 * a 429 with Retry-After, a reset socket, and Ctrl-C during a stream.
 *
 * Run: node --test tests/timeouts.test.mjs
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { readSse, requestWithRetry, retryAfterMs, backoffMs, sleepAbortable } from '../lib/http-client.mjs';
import { resolveTimeouts, retryLine, timeoutSummary, TIMEOUT_DEFAULTS, routeWaitMs, withProviderWaitLimit, ProviderWaitLimitError } from '../lib/timeouts.mjs';
import { startHeartbeat } from '../lib/heartbeat.mjs';
import { complete } from '../lib/agent.mjs';
import { FailureTracker, callWithTransientRetry, rememberQuotaBackoff } from '../lib/failover.mjs';
import { run } from '../lib/tools.mjs';

const POLICY = { ...TIMEOUT_DEFAULTS, retryBaseMs: 10, retryMaxMs: 40, maxAttempts: 4 };

async function withServer(handler, fn) {
  const server = http.createServer(handler);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${server.address().port}`;
  try {
    return await fn(url, server);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    server.closeAllConnections?.();
  }
}

describe('resolveTimeouts()', () => {
  it('uses generous phone defaults', () => {
    const p = resolveTimeouts({});
    assert.equal(p.connectMs, 90_000);
    assert.equal(p.firstTokenMs, 180_000);
    assert.equal(p.streamIdleMs, 60_000);
    assert.equal(p.responseIdleMs, 600_000);
    assert.equal(p.toolMs, 300_000);
    assert.equal(p.toolMaxMs, 3_600_000);
    assert.equal(p.heartbeatMs, 10_000);
    assert.equal(p.summaryMs, 300_000);
  });

  it('reads env overrides and clamps nonsense', () => {
    const p = resolveTimeouts({
      TERMUX_CODE_FIRST_TOKEN_TIMEOUT_MS: '240000',
      TERMUX_CODE_STREAM_IDLE_TIMEOUT_MS: '45000',
      TERMUX_CODE_TOOL_TIMEOUT_MS: '600000',
      TERMUX_CODE_MAX_ATTEMPTS: '99',
    });
    assert.equal(p.firstTokenMs, 240_000);
    assert.equal(p.streamIdleMs, 45_000);
    assert.equal(p.toolMs, 600_000);
    assert.equal(p.maxAttempts, 10);
  });

  it('maps --timeout seconds onto the waits a person feels', () => {
    const p = resolveTimeouts({}, {}, 600);
    assert.equal(p.firstTokenMs, 600_000);
    assert.equal(p.streamIdleMs, 600_000);
    assert.equal(p.connectMs, 90_000);
  });

  it('formats a retry line other code can print', () => {
    assert.equal(
      retryLine({ attempt: 2, maxAttempts: 4, delayMs: 2000, reason: 'rate limited' }),
      'retrying in 2s · attempt 2/4 · rate limited'
    );
    assert.match(timeoutSummary(resolveTimeouts({})), /first token 3m/);
  });
});

describe('backoff and Retry-After', () => {
  it('grows exponentially and stays jittered inside ±25%', () => {
    const first = backoffMs(1, POLICY, () => 0.5);
    const third = backoffMs(3, POLICY, () => 0.5);
    assert.equal(first, 10);
    assert.equal(third, 40); // capped at retryMaxMs
    const low = backoffMs(2, POLICY, () => 0);
    const high = backoffMs(2, POLICY, () => 0.999);
    assert.equal(low, 15); // 20 * 0.75
    assert.equal(high, 25); // 20 * 1.25 -> rounded
  });

  it('parses seconds and HTTP dates', () => {
    const headers = (v) => ({ get: () => v });
    assert.equal(retryAfterMs(headers('2')), 2000);
    const at = new Date(Date.now() + 5000).toUTCString();
    const ms = retryAfterMs(headers(at));
    assert.ok(ms > 3000 && ms <= 5000, `got ${ms}`);
    assert.equal(retryAfterMs(headers(null)), 0);
  });
});

describe('slow headers', () => {
  it('gives up at the header deadline instead of hanging forever', async () => {
    await withServer(() => { /* never responds */ }, async (url) => {
      const started = Date.now();
      await assert.rejects(
        requestWithRetry(url, {}, {
          policy: POLICY, headerTimeoutMs: 150, timeoutAttempts: 1, label: 'stub',
        }),
        (err) => err.kind === 'timeout' && /No response headers from stub within 1s/.test(err.message)
      );
      assert.ok(Date.now() - started < 2000);
    });
  });

  it('retries a hung route once before giving up, printing each retry', async () => {
    const seen = [];
    await withServer(() => {}, async (url) => {
      await assert.rejects(
        requestWithRetry(url, {}, {
          policy: POLICY, headerTimeoutMs: 100, timeoutAttempts: 2,
          onRetry: (info) => seen.push(info), label: 'stub',
        }),
        (err) => err.kind === 'timeout'
      );
    });
    assert.equal(seen.length, 1);
    assert.equal(seen[0].attempt, 2);
    assert.equal(seen[0].reason, 'timed out');
  });
});

describe('streaming deadlines', () => {
  it('treats keep-alive comments as life but not as the first token', async () => {
    await withServer((req, res) => {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write(': keep-alive\n\n');
      // Never send a data event.
    }, async (url) => {
      const res = await fetch(url);
      const started = Date.now();
      await assert.rejects(
        readSse(res, { firstTokenMs: 180, idleMs: 50, label: 'quiet' }),
        (err) => err.kind === 'timeout' && /No first token from quiet/.test(err.message)
      );
      assert.ok(Date.now() - started < 1500);
    });
  });

  it('fails a mid-stream stall after idleMs, not on a total cap', async () => {
    await withServer((req, res) => {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write('data: {"choices":[{"delta":{"content":"hi"}}]}\n\n');
      // Then silence: a dead connection looks exactly like this.
    }, async (url) => {
      const res = await fetch(url);
      const started = Date.now();
      await assert.rejects(
        readSse(res, { firstTokenMs: 500, idleMs: 120, label: 'stall' }),
        (err) => err.kind === 'timeout' && /went quiet for/.test(err.message)
      );
      const elapsed = Date.now() - started;
      assert.ok(elapsed >= 100 && elapsed < 1500, `elapsed ${elapsed}`);
    });
  });

  it('lets a slow answer run past any fixed total, as long as chunks keep arriving', async () => {
    await withServer((req, res) => {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      let n = 0;
      const timer = setInterval(() => {
        n += 1;
        res.write(`data: {"choices":[{"delta":{"content":"${n}"}}]}\n\n`);
        if (n === 5) {
          clearInterval(timer);
          res.write('data: [DONE]\n\n');
          res.end();
        }
      }, 80);
      res.on('close', () => clearInterval(timer));
    }, async (url) => {
      const res = await fetch(url);
      // Total wall time (~400ms) is far beyond both budgets; only silence matters.
      const out = await readSse(res, { firstTokenMs: 200, idleMs: 160, label: 'slow' });
      assert.equal(out.events, 5); // [DONE] ends the stream; it is not an event
    });
  });

  it('aborts mid-stream immediately on the caller signal', async () => {
    await withServer((req, res) => {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write('data: {"choices":[{"delta":{"content":"a"}}]}\n\n');
    }, async (url) => {
      const res = await fetch(url);
      const ctl = new AbortController();
      const p = readSse(res, { firstTokenMs: 5000, idleMs: 5000, signal: ctl.signal, label: 'cancel' });
      setTimeout(() => ctl.abort(), 60);
      const started = Date.now();
      await assert.rejects(p, (err) => err.kind === 'aborted' && err.terminal === true);
      assert.ok(Date.now() - started < 1000);
    });
  });
});

describe('retryable transport errors', () => {
  it('does not report or wait for a retry after the last transport attempt', async () => {
    const originalFetch = globalThis.fetch;
    let calls = 0;
    const retries = [];
    const waits = [];
    globalThis.fetch = async (_url, { signal }) => {
      if (++calls === 1) throw new TypeError('fetch failed');
      return new Promise((_, reject) => {
        signal.addEventListener('abort', () => reject(signal.reason), { once: true });
      });
    };
    try {
      await assert.rejects(requestWithRetry('https://stub.invalid', {}, {
        policy: POLICY, maxAttempts: 2, timeoutAttempts: 2, headerTimeoutMs: 30,
        onRetry: info => retries.push(info),
        sleep: async ms => { waits.push(ms); },
      }), err => err.kind === 'timeout');
      assert.equal(calls, 2);
      assert.equal(waits.length, 1);
      assert.deepEqual(retries.map(retry => retry.attempt), [2]);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it('retries a 429, honours Retry-After and reports the attempt', async () => {
    const seen = [];
    let hits = 0;
    await withServer((req, res) => {
      hits += 1;
      if (hits === 1) {
        res.writeHead(429, { 'retry-after': '0', 'content-type': 'application/json' });
        res.end('{"error":"slow down"}');
        return;
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end('{"ok":true}');
    }, async (url) => {
      const res = await requestWithRetry(url, {}, {
        policy: POLICY, headerTimeoutMs: 1000, onRetry: (info) => seen.push(info), label: 'stub',
      });
      assert.equal(res.status, 200);
    });
    assert.equal(hits, 2);
    assert.equal(seen.length, 1);
    assert.equal(seen[0].attempt, 2);
    assert.equal(seen[0].reason, 'rate limited');
  });

  it('remembers a transport quota cooldown when the wait is interrupted', async () => {
    let hits = 0;
    const stop = new AbortController();
    const tracker = new FailureTracker({ now: () => 1000 });
    await withServer((_req, res) => {
      hits++;
      res.writeHead(429, { 'retry-after': '15' });
      res.end('slow down');
    }, async url => {
      await assert.rejects(requestWithRetry(url, {}, {
        policy: { ...POLICY, retryMaxMs: 20_000 }, signal: stop.signal,
        onRetry: info => { rememberQuotaBackoff(tracker, 'demo', info); stop.abort(); },
      }), err => err.kind === 'aborted');
    });
    assert.equal(hits, 1);
    assert.equal(tracker.quotaRemainingMs('demo'), 15_000);
  });

  it('does not cut a long Retry-After short to fit the HTTP retry budget', async () => {
    let hits = 0;
    const waits = [];
    await withServer((_req, res) => {
      hits++;
      if (hits === 1) {
        res.writeHead(429, { 'retry-after': '120' });
        res.end('slow down');
      } else {
        res.end('should not be requested this early');
      }
    }, async (url) => {
      await assert.rejects(requestWithRetry(url, {}, {
        policy: POLICY, headerTimeoutMs: 1000, sleep: async ms => waits.push(ms),
      }), err => err.status === 429 && err.retryAfterMs === 120_000);
    });
    assert.equal(hits, 1);
    assert.deepEqual(waits, []);
  });

  it('retries a reset connection', async () => {
    const seen = [];
    let hits = 0;
    await withServer((req, res) => {
      hits += 1;
      if (hits === 1) {
        req.socket.destroy();
        return;
      }
      res.writeHead(200, { 'content-type': 'text/plain' });
      res.end('ok');
    }, async (url) => {
      const res = await requestWithRetry(url, {}, {
        policy: POLICY, headerTimeoutMs: 1000, onRetry: (info) => seen.push(info), label: 'stub',
      });
      assert.equal(await res.text(), 'ok');
    });
    assert.equal(hits, 2);
    assert.equal(seen[0].reason, 'connection dropped');
  });
});

describe('agent streaming', () => {
  for (const { firstChunk, retries } of [
    { firstChunk: '', retries: true },
    { firstChunk: 'data: {"choices":[{"delta":{"content":"Partial"}}]}\n\n', retries: false },
  ]) {
    it(retries ? 'retries a stream that times out before any output' : 'does not replay a partially delivered stream', async () => {
      const originalFetch = globalThis.fetch;
      let calls = 0;
      globalThis.fetch = async () => {
        calls++;
        if (calls > 1) return Response.json({ choices: [{ message: { content: 'Recovered' } }] });
        const body = new ReadableStream({
          start(controller) {
            if (firstChunk) controller.enqueue(new TextEncoder().encode(firstChunk));
          },
        });
        return new Response(body, { headers: { 'content-type': 'text/event-stream' } });
      };
      const model = { auth: 'none', id: 'm', provider: 'x', url: 'https://stub.invalid/v1/chat' };
      const messages = [{ role: 'user', content: 'Summarize the document.' }];
      const timeouts = { ...POLICY, firstTokenMs: 35, streamIdleMs: 35 };
      try {
        const request = callWithTransientRetry(model, messages,
          (candidate, context) => complete(candidate, context, {}, [], { timeouts }),
          { transientRetries: 1, maxRetryDelayMs: 0 });
        if (retries) assert.equal((await request).text, 'Recovered');
        else await assert.rejects(request, err => err.kind === 'timeout' && err.partialText === 'Partial');
        assert.equal(calls, retries ? 2 : 1);
      } finally {
        globalThis.fetch = originalFetch;
      }
    });
  }

  it('accumulates text and split tool-call deltas from SSE', async () => {
    const realFetch = globalThis.fetch;
    globalThis.fetch = async () => {
      const encoder = new TextEncoder();
      const ev = (obj) => `data: ${JSON.stringify(obj)}\n\n`;
      const chunks = [
        ev({ choices: [{ delta: { role: 'assistant', content: 'Hel' } }] }),
        ev({ choices: [{ delta: { content: 'lo' } }] }),
        ev({ choices: [{ delta: { tool_calls: [{ index: 0, id: 'c1', function: { name: 'read_file', arguments: '{"path":' } }] } }] }),
        ev({ choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: '"x.js"}' } }] }, finish_reason: 'tool_calls' }] }),
        'data: [DONE]\n\n',
      ];
      const body = new ReadableStream({
        start(controller) {
          for (const c of chunks) controller.enqueue(encoder.encode(c));
          controller.close();
        },
      });
      return new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } });
    };
    try {
      const model = { auth: 'none', id: 'm', provider: 'x', providerLabel: 'X', url: 'https://stub.invalid/v1/chat' };
      const reply = await complete(model, [{ role: 'user', content: 'go' }], {});
      assert.equal(reply.text, 'Hello');
      assert.deepEqual(reply.toolCalls, [{ id: 'c1', name: 'read_file', args: { path: 'x.js' } }]);
      assert.equal(reply.assistantMessage.tool_calls[0].function.name, 'read_file');
    } finally {
      globalThis.fetch = realFetch;
    }
  });
});

describe('tool timeouts and cancellation', () => {
  const root = process.cwd();

  it('does not kill a legitimately long run when the budget is generous', async () => {
    const out = await run('node -e "setTimeout(() => console.log(\\"done\\"), 900)"', root, 5000, {
      policy: { ...resolveTimeouts({}), heartbeatMs: 0 },
    });
    assert.match(out, /exit 0/);
    assert.match(out, /done/);
  });

  it('kills a genuinely stuck command at its deadline', async () => {
    const started = Date.now();
    const out = await run('sleep 30', root, 300, { policy: { ...resolveTimeouts({}), heartbeatMs: 0 } });
    assert.match(out, /^Command timed out after 1s\./);
    assert.ok(Date.now() - started < 5000, `took ${Date.now() - started}ms`);
  });

  it('Ctrl-C kills the whole child group and returns at once', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'tc-abort-'));
    const ctl = new AbortController();
    const p = run(
      `node -e "require('fs').writeFileSync('pid.txt', String(process.pid)); setTimeout(() => {}, 30000)"`,
      dir,
      60_000,
      { signal: ctl.signal, policy: { ...resolveTimeouts({}), heartbeatMs: 0 } }
    );
    // Wait for the grandchild to exist.
    let pid = null;
    for (let i = 0; i < 100 && !pid; i++) {
      await new Promise((r) => setTimeout(r, 20));
      pid = Number(await readFile(path.join(dir, 'pid.txt'), 'utf8').catch(() => '')) || null;
    }
    assert.ok(pid, 'child never started');
    const started = Date.now();
    ctl.abort();
    const out = await p;
    assert.match(out, /Command interrupted/);
    assert.ok(Date.now() - started < 1000, 'prompt must come back in under a second');
    // Give the group kill a moment, then the pid must be gone (no orphan).
    let alive = true;
    for (let i = 0; i < 50 && alive; i++) {
      await new Promise((r) => setTimeout(r, 20));
      try { process.kill(pid, 0); } catch { alive = false; }
    }
    assert.equal(alive, false, 'child process was left running');
  });

  it('reports elapsed time while a tool is still running', async () => {
    const notes = [];
    await run('sleep 0.4', root, 5000, {
      policy: { ...resolveTimeouts({}), heartbeatMs: 50 },
      onSlow: (info) => notes.push(info),
    });
    assert.ok(notes.length >= 2, `expected heartbeat notes, got ${notes.length}`);
    assert.ok(notes.every((n) => n.elapsedMs >= 0 && n.backgroundAfterMs > 0));
  });
});

describe('heartbeat', () => {
  it('ticks with elapsed time and stops cleanly', async () => {
    const ticks = [];
    const hb = startHeartbeat((info) => ticks.push(info), { everyMs: 20 });
    await new Promise((r) => setTimeout(r, 75));
    hb.stop();
    const after = ticks.length;
    assert.ok(after >= 2, `ticks ${after}`);
    await new Promise((r) => setTimeout(r, 40));
    assert.equal(ticks.length, after);
    assert.ok(ticks.at(-1).elapsedMs >= 40);
  });
});


it('separates the chain budget from request and local tool timeout configuration', () => {
  const p = resolveTimeouts({ TERMUX_CODE_PROVIDER_WAIT_MS: '90000' }, { providerWaitMs: 80000 }, 20, 45);
  assert.equal(p.providerWaitMs, 45_000);
  assert.equal(p.firstTokenMs, 20_000);
  assert.equal(p.toolMs, TIMEOUT_DEFAULTS.toolMs);
  assert.equal(resolveTimeouts({}, {}, 5).providerWaitMs, 300_000);
});

it('one provider limit aborts a retry without granting a new clock', async () => {
  const events = [];
  await assert.rejects(withProviderWaitLimit(async signal => {
    events.push('first attempt');
    await sleepAbortable(2, signal);
    events.push('retry');
    await sleepAbortable(5_000, signal);
    events.push('should not reach next route');
  }, { ms: 40 }), ProviderWaitLimitError);
  assert.deepEqual(events, ['first attempt', 'retry']);
});

it('lets a stream that is delivering output use its separate idle budget', async () => {
  const result = await withProviderWaitLimit(async (signal, outputStarted) => {
    outputStarted();
    await sleepAbortable(35, signal);
    return 'finished';
  }, { ms: 5 });
  assert.equal(result, 'finished');
});

it('distinguishes caller interruption from provider wait expiration', async () => {
  const ctl = new AbortController();
  const stopped = new Error('interrupted');
  const work = withProviderWaitLimit(signal => sleepAbortable(10_000, signal), { ms: 1000, parentSignal: ctl.signal });
  ctl.abort(stopped);
  await assert.rejects(work, err => err === stopped);
});

describe('routeWaitMs() — per-route budget (Claude-parity audit gap 2)', () => {
  it('defaults to the 55s keyless step wait, not the chain cap', () => {
    assert.equal(routeWaitMs(), 55_000);
    assert.ok(routeWaitMs() < TIMEOUT_DEFAULTS.firstTokenMs);
    assert.ok(routeWaitMs() < TIMEOUT_DEFAULTS.providerWaitMs, 'one route must leave room for a fallback inside the chain cap');
  });

  it('follows a resolved policy up to the 55s keyless cap, including --timeout overrides', () => {
    assert.equal(routeWaitMs(resolveTimeouts({ TERMUX_CODE_FIRST_TOKEN_TIMEOUT_MS: '240000' })), 55_000);
    assert.equal(routeWaitMs(resolveTimeouts({}, {}, 45)), 45_000);
  });

  it('falls back to the 55s default on a missing or unusable policy', () => {
    assert.equal(routeWaitMs(undefined), 55_000);
    assert.equal(routeWaitMs(null), 55_000);
    assert.equal(routeWaitMs({}), 55_000);
    assert.equal(routeWaitMs({ firstTokenMs: 0 }), 55_000);
    assert.equal(routeWaitMs({ firstTokenMs: -5 }), 55_000);
  });

  it('is the same for every route index today', () => {
    const policy = resolveTimeouts({});
    assert.equal(routeWaitMs(policy, 0), routeWaitMs(policy, 4));
  });
});

it('chain cap leaves room for one Horde queue wait plus a fallback route', () => {
  // One Horde queue wait alone is 60-120s; the old 120s chain cap
  // starved failover after a single slow route. 300s covers a queue
  // wait plus a fallback route's own first-token wait.
  assert.equal(TIMEOUT_DEFAULTS.providerWaitMs, 300_000);
  assert.ok(TIMEOUT_DEFAULTS.providerWaitMs >= 120_000 + TIMEOUT_DEFAULTS.firstTokenMs);
});
