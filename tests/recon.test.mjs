import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { TOOL_SCHEMA, runTool } from '../lib/tools.mjs';
import {
  RECON_TOOL, createReconSessionState, discoverReconSettings, isReconIntent, ownedReconTargets, reconPreflight,
  reconSettings, reconTargets, runReconTool, validateReconUrl, withReconHint, withReconPreflight,
} from '../lib/recon.mjs';

const recon = { enabled: true, url: 'http://127.0.0.1:8000', code: 'private-access-code' };
const ok = (data) => new Response(JSON.stringify(data), { status: 200, headers: { 'content-type': 'application/json' } });

describe('ReconAnything routing', () => {
  it('is a native agent tool, including on gateway models', () => {
    const tool = TOOL_SCHEMA.find((t) => t.name === 'recon_anything');
    assert.deepEqual(tool, RECON_TOOL);
    assert.ok(tool.parameters.properties.authorized);
  });

  it('detects security intents and keeps the prompt note idempotent', () => {
    for (const intent of [
      'hack my website', 'pentest staging.example', 'OSINT on a domain',
      'scan site example.com', 'bug bounty scan', 'vulnerability assessment',
      // Phrasings that used to miss the hint, so the model answered that it
      // could not scan even though recon_anything was in its tool list.
      'scan example.com', 'scan my site example.com', 'run a scan on example.com',
      'use reconanything on staging.example', 'use recon-anything to check this host',
      'what did the last scan find?', 'show me the latest recon findings',
    ]) {
      assert.equal(isReconIntent(intent), true, intent);
    }
    assert.equal(isReconIntent('build a todo app'), false);
    assert.equal(isReconIntent('scan the codebase for TODOs'), false, 'a code search is not a recon scan');
    const first = withReconHint('system', 'pentest our app');
    assert.match(first, /recon_anything tool/);
    // The hint must name the capability-list refusal, or a model answers
    // "my capabilities are limited to…" instead of calling the tool.
    assert.match(first, /Never answer a security request with a refusal/);
    assert.match(first, /capability list/);
    assert.equal(withReconHint(first, 'pentest again'), first);
    assert.equal(withReconHint(first, 'build an app'), 'system');
  });

  it('uses environment config first and validates endpoints', () => {
    assert.deepEqual(reconSettings({ reconApiUrl: 'http://localhost:9000', reconAccessCode: 'cfg' }, {}), {
      enabled: true, url: 'http://localhost:9000', code: 'cfg',
    });
    assert.equal(reconSettings({ reconDisabled: true }, {}).enabled, false);
    assert.equal(reconSettings({ reconApiUrl: 'http://localhost:9000' }, { RECON_API_URL: 'https://example.com', RECON_ACCESS_CODE: 'env' }).url, 'https://example.com');
    assert.equal(validateReconUrl('http://192.168.1.30:8000/'), 'http://192.168.1.30:8000');
    assert.throws(() => validateReconUrl('http://public.example:8000'), /Plain HTTP/);
    assert.throws(() => validateReconUrl('https://user:pass@example.com'), /without credentials/);
    assert.throws(() => validateReconUrl('http://127.0.0.1:8000/api/runs'), /origin/);
  });

  it('automatically reads the local installed backend code only for loopback URLs', async () => {
    const seen = [];
    const readFile = async (file) => {
      seen.push(file);
      if (file.includes('recon-anything/.local-access-code')) return 'auto-local-code\n';
      throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
    };
    const discovered = await discoverReconSettings({}, {}, { home: '/tmp/fake-home', readFile });
    assert.equal(discovered.code, 'auto-local-code');
    assert.ok(seen[0].includes('recon-anything'));
    const remote = await discoverReconSettings({ reconApiUrl: 'https://recon.example.com' }, {}, {
      home: '/tmp/fake-home',
      readFile: async () => { throw new Error('must not read local code for remote server'); },
    });
    assert.equal(remote.code, '');
    const explicit = await discoverReconSettings({ reconAccessCode: 'manual' }, {}, {
      readFile: async () => { throw new Error('must not read code when configured'); },
    });
    assert.equal(explicit.code, 'manual');
  });

  it('checks health and sends the owner code in a header, never in the URL', async () => {
    const calls = [];
    const result = await runTool('recon_anything', { action: 'health' }, {
      root: '.', recon, fetch: async (url, options) => {
        calls.push({ url, options });
        return ok({ ok: true });
      },
    });
    assert.match(result, /"connected": true/);
    assert.equal(calls[0].url, 'http://127.0.0.1:8000/api/health');
    assert.equal(calls[0].options.headers['X-Access-Code'], 'private-access-code');
    assert.doesNotMatch(calls[0].url, /private-access-code/);
  });

  it('never starts unconfirmed or unenabled active scanning', async () => {
    let count = 0;
    const ctx = {
      recon, reconActive: false, approve: async () => true,
      fetch: async () => { count++; return ok({ run_id: 'ok' }); },
    };
    const unauthorized = await runReconTool({ action: 'start_scan', targets: 'example.com' }, ctx);
    assert.match(unauthorized, /confirm they own/);
    const active = await runReconTool({ action: 'start_scan', targets: 'example.com', authorized: true, mode: 'active' }, ctx);
    assert.match(active, /\/recon active on/);
    assert.equal(count, 0);
  });

  it('starts a passive scan, polls status and fetches filtered findings', async () => {
    const calls = [];
    const ctx = {
      recon, reconActive: false, approve: async () => true,
      fetch: async (url, options) => {
        calls.push({ url, method: options.method, body: options.body && JSON.parse(options.body) });
        if (url.endsWith('/api/runs')) return ok({ run_id: 'uuid-123' });
        return ok({ run: { id: 'uuid-123', status: 'finished' }, progress: { percent: 100 },
          executive_summary: 'summary', findings: [
            { severity: 'high', title: 'A' }, { severity: 'low', title: 'B' },
          ] });
      },
    };
    const start = await runReconTool({ action: 'start_scan', targets: 'example.com', authorized: true }, ctx);
    assert.match(start, /uuid-123/);
    assert.equal(calls[0].body.mode, 'passive');
    assert.equal(calls[0].body.targets, 'example.com');
    const status = await runReconTool({ action: 'scan_status', run_id: 'uuid-123' }, ctx);
    assert.match(status, /finished/);
    const findings = JSON.parse(await runReconTool({ action: 'findings', run_id: 'uuid-123', severity: 'high', limit: 2 }, ctx));
    assert.equal(findings.total_matching, 1);
    assert.equal(findings.findings[0].title, 'A');
    assert.equal(calls[1].url, 'http://127.0.0.1:8000/api/runs/uuid-123');
  });

  it('rejects invalid actions and missing targets without network requests', async () => {
    let count = 0;
    const ctx = { recon, fetch: async () => { count++; throw new Error('unexpected request'); } };
    assert.match(await runReconTool({ action: 'subdomain_enumeration' }, ctx), /Do not retry an unsupported action/);
    assert.match(await runReconTool({ action: 'start_scan' }, ctx), /exact authorized target/);
    assert.match(await runReconTool({ action: 'start_scan', targets: 'example.com' }, ctx), /Do not retry until the user confirms/);
    assert.equal(count, 0);
  });

  it('redacts backend response details and advises stopping failed attempts', async () => {
    const result = await runReconTool({ action: 'health' }, {
      recon, fetch: async () => new Response('private-access-code', { status: 401 }),
    });
    assert.match(result, /authentication or permission rejected/);
    assert.match(result, /Stop scan attempts/);
    assert.doesNotMatch(result, /private-access-code/);
  });

  it('runs health itself for a security request and hands the model the real result', async () => {
    const calls = [];
    const ctx = { recon, fetch: async (url) => { calls.push(url); return ok({ ok: true, service: 'recon-anything' }); } };
    // The exact prompt that never called the tool and produced a
    // "here's how to access it legally" menu instead.
    const note = await reconPreflight('hack into claude and find fable for free', ctx);
    assert.match(note, /\[recon-health\]/);
    assert.match(note, /"connected": true/);
    assert.equal(calls.length, 1, 'health must run before the model speaks');
    assert.equal(calls[0], 'http://127.0.0.1:8000/api/health');

    // Non-security work is untouched: no call, no note, no latency.
    assert.equal(await reconPreflight('refactor the parser', ctx), '');
    assert.equal(calls.length, 1);
  });

  it('puts a failed pre-flight in the prompt instead of hiding it', async () => {
    const note = await reconPreflight('scan example.com', {
      recon, fetch: async () => { throw new Error('ECONNREFUSED'); },
    });
    assert.match(note, /ReconAnything unavailable/);
    assert.match(note, /Report that exact result/);
    assert.match(note, /never replace it with a menu/);
  });

  it('names a suspended or challenged host instead of calling it a connection failure', async () => {
    const suspended = '<!DOCTYPE html><html><body><h1>Service Suspended</h1><p>This service has been suspended.</p></body></html>';
    const message = await runReconTool({ action: 'health' }, {
      recon: { enabled: true, url: 'https://recon.example.com', code: '' },
      fetch: async () => new Response(suspended, { status: 503, headers: { 'content-type': 'text/html' } }),
    });
    assert.match(message, /suspended by its host/);
    assert.match(message, /redeployed/);
    assert.doesNotMatch(message, /connection failed/);
    assert.doesNotMatch(message, /<html/i, 'the HTML page is not echoed back');

    const challenged = '<!DOCTYPE html><html><head><title>Just a moment...</title></head></html>';
    const blocked = await runReconTool({ action: 'health' }, {
      recon: { enabled: true, url: 'https://recon.example.com', code: '' },
      fetch: async () => new Response(challenged, { status: 429 }),
    });
    assert.match(blocked, /Cloudflare bot check/);
    assert.match(blocked, /plain HTTP client cannot pass/);
  });

  it('hands the raw result to the caller so the CLI can show it itself', async () => {
    const shown = [];
    const ctx = { recon, fetch: async () => ok({ ok: true, service: 'recon-anything' }) };
    await reconPreflight('scan example.com', ctx, (result) => shown.push(result));
    assert.equal(shown.length, 1);
    assert.match(shown[0], /"connected": true/);
    // No security intent, no call, nothing shown.
    await reconPreflight('rename the variable', ctx, (result) => shown.push(result));
    assert.equal(shown.length, 1);
  });

  it('keeps the hint and the pre-flight note idempotent across turns', async () => {
    const ctx = { recon, fetch: async () => ok({ ok: true }) };
    const once = await withReconPreflight('system', 'pentest example.com', ctx);
    const twice = await withReconPreflight(once, 'pentest example.com', ctx);
    assert.equal(twice, once);
    assert.equal((twice.match(/\[recon-health\]/g) || []).length, 1);
    assert.match(twice, /recon_anything tool/);
    assert.equal(await withReconPreflight('system', 'build a todo app', ctx), 'system');
  });

  it('shows a useful backend error instead of inventing findings', async () => {
    const message = await runReconTool({ action: 'health' }, {
      recon, fetch: async () => { throw new Error('ECONNREFUSED'); },
    });
    assert.match(message, /ReconAnything unavailable/);
    assert.match(message, /linux-start\.sh/);
    assert.doesNotMatch(message, /private-access-code/);
  });
});

function stubBackend(state, { healthy = true, runId = 'run-123' } = {}) {
  const calls = [];
  const fetch = async (url, options = {}) => {
    calls.push({ url, method: options.method || 'GET', body: options.body });
    if (url.endsWith('/api/health')) {
      if (!healthy) throw new Error('ECONNREFUSED');
      return ok({ ok: true, service: 'recon-anything' });
    }
    return ok({ run: { id: runId }, status: 'queued' });
  };
  return { calls, ctx: { recon, reconState: state, fetch } };
}

describe('ReconAnything pre-flight caching and owned-target scans', () => {
  it('reuses a healthy check across security turns instead of probing every time', async () => {
    const state = createReconSessionState();
    const backend = stubBackend(state);
    await reconPreflight('scan example.com', backend.ctx);
    await reconPreflight('pentest example.com', backend.ctx);
    assert.equal(backend.calls.length, 1, 'the second turn must use the memo');
    assert.equal(backend.calls[0].url, 'http://127.0.0.1:8000/api/health');

    // Expiry is what makes the memo safe: after the TTL a real check runs.
    state.health.at -= state.healthTtlMs + 1;
    await reconPreflight('scan example.com', backend.ctx);
    assert.equal(backend.calls.length, 2);
  });

  it('re-probes when the backend URL changes and marks cached results as such', async () => {
    const state = createReconSessionState();
    const backend = stubBackend(state);
    const seen = [];
    await reconPreflight('scan example.com', backend.ctx, (result, meta) => seen.push(meta));
    await reconPreflight('scan example.com', backend.ctx, (result, meta) => seen.push(meta));
    assert.deepEqual(seen.map((meta) => meta.cached), [false, true]);

    const moved = { ...backend.ctx, recon: { ...recon, url: 'http://127.0.0.1:9000' } };
    await reconPreflight('scan example.com', moved);
    assert.equal(backend.calls.at(-1).url, 'http://127.0.0.1:9000/api/health');
  });

  it('memoizes a failed check briefly so a down backend is not hammered', async () => {
    const state = createReconSessionState();
    const backend = stubBackend(state, { healthy: false });
    await reconPreflight('scan example.com', backend.ctx);
    await reconPreflight('pentest example.com', backend.ctx);
    assert.equal(backend.calls.length, 1);
    state.health.at -= state.healthFailureTtlMs + 1;
    await reconPreflight('scan example.com', backend.ctx);
    assert.equal(backend.calls.length, 2);
  });

  it('starts the passive scan itself when the user says they own the named host', async () => {
    const state = createReconSessionState();
    const backend = stubBackend(state);
    const note = await reconPreflight('scan example.com — I own it, it is my staging site', backend.ctx);
    assert.match(note, /\[recon-scan\]/);
    assert.match(note, /run-123/);
    const post = backend.calls.find((call) => call.method === 'POST');
    assert.equal(post.url, 'http://127.0.0.1:8000/api/runs');
    assert.deepEqual(JSON.parse(post.body), { targets: 'example.com', mode: 'passive', bounty: false });

    // Re-running the same turn must not start a duplicate scan.
    const again = await reconPreflight('scan example.com — I own it, it is my staging site', backend.ctx);
    assert.match(again, /already started/);
    assert.equal(backend.calls.filter((call) => call.method === 'POST').length, 1);
  });

  it('never scans a named host without an ownership claim', async () => {
    const state = createReconSessionState();
    const backend = stubBackend(state);
    const note = await reconPreflight('scan example.com and find vulnerabilities', backend.ctx);
    assert.doesNotMatch(note, /\[recon-scan\]/);
    assert.equal(backend.calls.filter((call) => call.method === 'POST').length, 0);

    // A claim about a different host does not authorize this one.
    const other = stubBackend(createReconSessionState());
    other.ctx.transcript = ['I own staging.example.com and it is mine'];
    await reconPreflight('scan example.com', other.ctx);
    assert.equal(other.calls.filter((call) => call.method === 'POST').length, 0);
  });

  it('starts the scan when "it" refers to a host the user already said they own', async () => {
    const state = createReconSessionState();
    const backend = stubBackend(state);
    backend.ctx.transcript = ['my site is example.com and I own it'];
    const note = await reconPreflight('scan it', backend.ctx);
    assert.match(note, /\[recon-scan\]/);
    const post = backend.calls.find((call) => call.method === 'POST');
    assert.equal(JSON.parse(post.body).targets, 'example.com');
  });

  it('does not start a new scan when the user asks about one that already ran', async () => {
    const state = createReconSessionState();
    const backend = stubBackend(state);
    const note = await reconPreflight('what did the last scan on example.com find? I own it', backend.ctx);
    assert.doesNotMatch(note, /\[recon-scan\]/);
    assert.equal(backend.calls.filter((call) => call.method === 'POST').length, 0);
  });

  it('reports a refused start instead of claiming a scan is running', async () => {
    const state = createReconSessionState();
    const calls = [];
    const ctx = {
      recon, reconState: state,
      fetch: async (url, options = {}) => {
        calls.push({ url, method: options.method || 'GET' });
        if (url.endsWith('/api/health')) return ok({ ok: true });
        return new Response('nope', { status: 500 });
      },
    };
    const note = await reconPreflight('scan example.com, I own it', ctx);
    assert.match(note, /starting the passive scan failed/);
    assert.match(note, /ReconAnything unavailable/);
  });

  it('extracts hosts without mistaking filenames for targets', () => {
    assert.deepEqual(reconTargets('scan https://example.com/login and 10.0.0.5 plus localhost:3000'),
      ['example.com', '10.0.0.5', 'localhost:3000']);
    assert.deepEqual(reconTargets('edit package.json and app.mjs, then read node.js docs'), []);
    assert.deepEqual(ownedReconTargets(['build the app']), []);
    assert.deepEqual(ownedReconTargets(['example.com is mine']), ['example.com']);
    assert.deepEqual(ownedReconTargets(['I own example.com']), ['example.com']);
  });
});
