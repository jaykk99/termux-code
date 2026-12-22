import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { TorManager } from '../lib/tor.mjs';
import { ProxyRuntime } from '../lib/proxy.mjs';
import { setUntrackable } from '../lib/untrackable.mjs';
import { stopSessionChild } from '../lib/session-children.mjs';

function fakeTorChild(pid = 424242) {
  const child = new EventEmitter();
  child.pid = pid;
  child.stdout = new EventEmitter();
  child.stderr = new EventEmitter();
  child.kill = () => { setImmediate(() => child.emit('exit', 0, null)); };
  setImmediate(() => {
    child.stdout.emit('data', 'Bootstrapped 100%\n');
  });
  return child;
}

test('Tor readiness waits for the SOCKS5 listener probe before unblocking calls', async () => {
  setUntrackable(true);
  try {
    const runtime = new ProxyRuntime({ env: {}, directFetch: async () => { throw new Error('direct should not run'); } });
    let probes = 0;
    const tor = new TorManager({
      env: { TERMUX_CODE_TOR_PORT: '1', TERMUX_CODE_TOR_BIN: 'tor' },
      spawn: () => fakeTorChild(424243),
      probeSocks: async () => { probes += 1; return probes >= 2; },
      probeTimeoutMs: 900,
      pidChecker: () => false,
    });
    const res = await tor.ensure(runtime);
    assert.equal(res.ok, true, res.message);
    assert.ok(probes >= 2, 'probed until the listener answered');
    assert.equal(tor.state, 'running');
    assert.equal(runtime.sessionProxyReady, true);
    const stopped = await tor.stop();
    assert.equal(stopped.stopped, true);
    assert.equal(stopped.verifiedGone, true);
    await stopSessionChild('tor').catch(() => {});
  } finally { setUntrackable(false); }
});

test('Tor failing the SOCKS5 probe stays fail-closed and blocks outbound calls', async () => {
  setUntrackable(true);
  try {
    let directCalls = 0;
    const runtime = new ProxyRuntime({ env: {}, directFetch: async () => { directCalls += 1; return new Response('leak'); } });
    const tor = new TorManager({
      env: { TERMUX_CODE_TOR_PORT: '1', TERMUX_CODE_TOR_BIN: 'tor' },
      spawn: () => fakeTorChild(424244),
      probeSocks: async () => false,
      probeTimeoutMs: 60,
      pidChecker: () => false,
    });
    const res = await tor.ensure(runtime);
    assert.equal(res.ok, false);
    assert.match(String(res.message), /SOCKS5 listener.*did not answer a probe|did not answer a readiness probe/);
    assert.equal(runtime.sessionProxyReady, false);
    await assert.rejects(() => runtime.fetch('https://example.com/'), /not probed up yet|Untrackable mode/);
    assert.equal(directCalls, 0, 'nothing went direct while Tor was not ready');
    await stopSessionChild('tor').catch(() => {});
  } finally { setUntrackable(false); }
});
