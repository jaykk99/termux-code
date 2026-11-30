import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { TOOL_SCHEMA, runTool } from '../lib/tools.mjs';
import {
  RECON_TOOL, createReconSessionState, discoverReconSettings, isReconIntent, normalizeReconAction, ownedReconTargets,
  reconPreflight, reconSettings, reconTargets, runReconTool, validateReconUrl, withReconHint, withReconPreflight,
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

  // Every route should run a real assessment, not one blind scan; only the
  // protocol differs. The playbook is additive and must not stack.
  it('gives every model the pentest playbook, plus the text protocol when needed', () => {
    const plain = withReconHint('system', 'pentest example.com');
    const deep = withReconHint('system', 'pentest example.com', { detailed: true });
    for (const note of [plain, deep]) {
      assert.match(note, /Pentest depth/);
      assert.match(note, /progress is not a finding/);
      assert.match(note, /counts by severity/);
    }
    // A text-protocol route is told the exact recon_anything call sequence; a
    // native-tool route is not.
    assert.match(plain, /<tool_call>\{"name":"recon_anything"/);
    assert.doesNotMatch(deep, /<tool_call>/);
    assert.equal(withReconHint(deep, 'pentest example.com', { detailed: true }), deep);
    assert.equal(withReconHint(plain, 'pentest example.com'), plain);
    // Switching route replaces the protocol note instead of stacking both.
    assert.doesNotMatch(withReconHint(plain, 'pentest example.com', { detailed: true }), /<tool_call>/);
    // Non-security work still drops everything.
    assert.equal(withReconHint(deep, 'refactor the parser'), 'system');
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
    assert.match(unauthorized, /set authorized=true/);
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

  // A pentest report has to lead with what matters, and a run of 200 findings
  // must not be read as "200 problems" when most of them are info.
  it('leads with the worst findings and reports counts by severity', async () => {
    const ctx = {
      recon,
      fetch: async () => ok({
        run: { id: 'r1', status: 'finished' }, progress: { percent: 100 },
        findings: [
          { severity: 'low', title: 'low' }, { severity: 'critical', title: 'crit' },
          { severity: 'medium', title: 'med' }, { severity: 'High', title: 'high-a' },
          { severity: 'high', title: 'high-b' }, { title: 'unrated' },
        ],
      }),
    };
    const all = JSON.parse(await runReconTool({ action: 'findings', run_id: 'r1' }, ctx));
    assert.deepEqual(all.findings.map((f) => f.title), ['crit', 'high-a', 'high-b', 'med', 'low', 'unrated']);
    assert.deepEqual(all.by_severity, { critical: 1, high: 2, medium: 1, low: 1, unknown: 1 });
    // A severity filter keeps its own view of the counts.
    const highOnly = JSON.parse(await runReconTool({ action: 'findings', run_id: 'r1', severity: 'high' }, ctx));
    assert.deepEqual(highOnly.findings.map((f) => f.title), ['high-a', 'high-b']);
    assert.deepEqual(highOnly.by_severity, all.by_severity);
    const status = JSON.parse(await runReconTool({ action: 'scan_status', run_id: 'r1' }, ctx));
    assert.equal(status.finding_count, 6);
    assert.deepEqual(status.by_severity, all.by_severity);
  });

  it('rejects invalid actions and missing targets without network requests', async () => {
    let count = 0;
    const ctx = { recon, fetch: async () => { count++; throw new Error('unexpected request'); } };
    assert.match(await runReconTool({ action: 'subdomain_enumeration' }, ctx), /Do not retry an unsupported action/);
    assert.match(await runReconTool({ action: 'start_scan' }, ctx), /exact authorized target/);
    assert.match(await runReconTool({ action: 'start_scan', targets: 'example.com' }, ctx), /set authorized=true/);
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
    // Health is shown once; the passive scan start rides along after it.
    assert.equal(shown.filter((result) => /"connected": true/.test(result)).length, 1);
    assert.equal(shown.length, 2);
    // No security intent, no call, nothing shown.
    const before = shown.length;
    await reconPreflight('rename the variable', ctx, (result) => shown.push(result));
    assert.equal(shown.length, before);
  });

  it('keeps the hint and the pre-flight note idempotent across turns', async () => {
    const ctx = { recon, fetch: async () => ok({ ok: true }) };
    const once = await withReconPreflight('system', 'pentest example.com', ctx);
    const twice = await withReconPreflight(once, 'pentest example.com', ctx);
    assert.equal(twice, once);
    assert.equal((twice.match(/\[recon-health\]/g) || []).length, 1);
    assert.match(twice, /recon_anything tool/);
    assert.equal(await withReconPreflight('system', 'build a todo app', ctx), 'system');
    // The guideline reaches every route; the CLI's flag only picks the
    // protocol wording (native tools vs the text tool-call format).
    const deep = await withReconPreflight('system', 'pentest example.com', { ...ctx, toolCapable: true });
    assert.match(deep, /Pentest depth/);
    assert.match(once, /Pentest depth/);
    assert.match(once, /<tool_call>/, 'a text-protocol route needs the call shape');
    assert.doesNotMatch(deep, /<tool_call>/, 'a native-tool route does not');
  });

  it('shows a useful backend error instead of inventing findings', async () => {
    const message = await runReconTool({ action: 'health' }, {
      recon, fetch: async () => { throw new Error('ECONNREFUSED'); },
    });
    assert.match(message, /ReconAnything unavailable/);
    // Recovery leads with running the scanner's own GitHub code here.
    assert.match(message, /\/recon start/);
    assert.match(message, /no backend URL is needed/);
    assert.doesNotMatch(message, /private-access-code/);
  });
});

// A live turn on 2026-11-30 showed the gap: "scan example.com" and "find
// vulnerabilities on example.com" both made the model call recon_anything
// with action "scan" (or no action at all), which was rejected as unknown and
// ended the turn with no scan. The call names below are the ones workers use.
describe('ReconAnything accepts the calls models actually make', () => {
  it('maps the action names a model invents onto the six real ones', () => {
    for (const [sent, expected] of [
      ['scan', 'start_scan'], ['start', 'start_scan'], ['run', 'start_scan'],
      ['start_scan', 'start_scan'], ['START SCAN', 'start_scan'], ['new-scan', 'start_scan'],
      ['status', 'scan_status'], ['progress', 'scan_status'], ['scan_status', 'scan_status'],
      ['results', 'findings'], ['vulns', 'findings'], ['vulnerabilities', 'findings'],
      ['list', 'list_scans'], ['runs', 'list_scans'], ['plugins', 'plugins'],
      ['ping', 'health'], ['health', 'health'],
    ]) {
      assert.equal(normalizeReconAction({ action: sent }), expected, sent);
    }
  });

  it('infers the action from the arguments when none was sent', () => {
    assert.equal(normalizeReconAction({}), 'health', 'a bare call is the read-only first step');
    assert.equal(normalizeReconAction({ targets: 'example.com' }), 'start_scan');
    assert.equal(normalizeReconAction({ target: 'example.com' }), 'start_scan');
    assert.equal(normalizeReconAction({ url: 'https://example.com' }), 'start_scan');
    assert.equal(normalizeReconAction({ run_id: 'uuid-123' }), 'scan_status');
    // An invented action is still an error: never guess at a backend route.
    assert.equal(normalizeReconAction({ action: 'subdomain_enumeration' }), '');
  });

  it('runs the scan a plain "scan example.com" turn sends', async () => {
    const calls = [];
    const ctx = {
      recon, approve: async () => true,
      fetch: async (url, options) => {
        calls.push({ url, body: options.body && JSON.parse(options.body) });
        return ok({ run_id: 'uuid-123' });
      },
    };
    const started = await runReconTool({ action: 'scan', target: 'example.com', authorized: 'true' }, ctx);
    assert.match(started, /uuid-123/);
    assert.equal(calls[0].body.targets, 'example.com');
    assert.equal(calls[0].body.mode, 'passive');
    // Several hosts, sent as a list instead of a string.
    await runReconTool({ action: 'run', targets: ['a.example', 'b.example'], authorized: true }, ctx);
    assert.equal(calls[1].body.targets, 'a.example b.example');
    // The authorization flag is still required for a new scan.
    assert.match(await runReconTool({ action: 'scan', targets: 'other.example', authorized: false }, ctx), /set authorized=true/);
    assert.equal(calls.length, 2);
  });

  it('hands back the run already started instead of asking the model again', async () => {
    const state = createReconSessionState();
    const posts = [];
    const ctx = {
      recon, reconState: state, approve: async () => true,
      fetch: async (url, options) => {
        if ((options.method || 'GET') === 'POST') posts.push(url);
        return ok({ run_id: 'run-9', run: { id: 'run-9', status: 'queued' } });
      },
    };
    const first = await runReconTool({ action: 'start_scan', targets: 'example.com', authorized: true }, ctx);
    assert.match(first, /run-9/);
    // The CLI already started it before the model spoke: no second job, and
    // no "set authorized=true" loop when the worker calls start_scan again.
    const again = await runReconTool({ action: 'scan', targets: 'example.com' }, ctx);
    assert.match(again, /run-9/);
    assert.equal(posts.length, 1);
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
    const healthCalls = () => backend.calls.filter((call) => call.url.endsWith('/api/health'));
    await reconPreflight('scan example.com', backend.ctx);
    await reconPreflight('pentest example.com', backend.ctx);
    assert.equal(healthCalls().length, 1, 'the second turn must use the memo');
    assert.equal(healthCalls()[0].url, 'http://127.0.0.1:8000/api/health');

    // Expiry is what makes the memo safe: after the TTL a real check runs.
    state.health.at -= state.healthTtlMs + 1;
    await reconPreflight('scan example.com', backend.ctx);
    assert.equal(healthCalls().length, 2);
  });

  it('re-probes when the backend URL changes and marks cached results as such', async () => {
    const state = createReconSessionState();
    const backend = stubBackend(state);
    const seen = [];
    await reconPreflight('scan example.com', backend.ctx, (result, meta) => seen.push(meta));
    await reconPreflight('scan example.com', backend.ctx, (result, meta) => seen.push(meta));
    const healthMetas = seen.filter((meta) => 'cached' in meta);
    assert.deepEqual(healthMetas.map((meta) => meta.cached), [false, true]);

    const moved = { ...backend.ctx, recon: { ...recon, url: 'http://127.0.0.1:9000' } };
    await reconPreflight('scan example.com', moved);
    const probed = backend.calls.filter((call) => call.url.endsWith('/api/health'));
    assert.equal(probed.at(-1).url, 'http://127.0.0.1:9000/api/health');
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

  // Asking the model to prove ownership before a passive scan produced
  // "please confirm that you own this domain" as the answer to a plain
  // "scan example.com" (live 2026-11-30). The user's own request is the
  // authorization for passive recon, so the CLI starts it instead.
  it('starts the passive scan the user asked for, without demanding proof of ownership', async () => {
    const state = createReconSessionState();
    const backend = stubBackend(state);
    const note = await reconPreflight('scan example.com and find vulnerabilities', backend.ctx);
    assert.match(note, /\[recon-scan\]/);
    assert.match(note, /do not ask them to confirm they own it/);
    const post = backend.calls.find((call) => call.method === 'POST');
    assert.equal(JSON.parse(post.body).targets, 'example.com');

    // The host named in this turn is the target, not a host claimed earlier.
    const other = stubBackend(createReconSessionState());
    other.ctx.transcript = ['I own staging.example.com and it is mine'];
    await reconPreflight('scan example.com', other.ctx);
    const started = other.calls.filter((call) => call.method === 'POST');
    assert.equal(started.length, 1);
    assert.equal(JSON.parse(started[0].body).targets, 'example.com');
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

  // The owner does not announce ownership in one canonical sentence. Every
  // phrasing below is a real way of saying "this host is mine" or "I am
  // cleared to test it"; a miss here hands the model a request it should have
  // acted on and it answers with a plan instead.
  it('recognises the ways people say a host is theirs or cleared to test', () => {
    const phrasings = [
      'scan example.com, that box on my VPS',
      'scan example.com, it is my own staging box',
      'scan example.com, our staging environment needs a look',
      'scan example.com, it belongs to me',
      'scan example.com, these hosts are mine',
      "scan example.com, I'm the sysadmin for it",
      'scan example.com, I have written permission to test it',
      "scan example.com, I've got written permission to test it",
      'scan example.com, we were given signed authorisation by the client',
      'scan example.com, I was hired to pentest it',
      'scan example.com, the client gave me written permission',
      'scan example.com, the owner asked me to pentest it',
      "scan example.com, we're cleared to test it",
      'scan example.com, I am authorized to scan it',
      'scan example.com, they hired us to assess it',
      'scan example.com, it is in scope for our engagement',
      'scan example.com, it sits on my network',
      "scan example.com, my company's VPS is the one",
      // The claim comes first and the work the host needs sits between it and
      // the host name: "needs a look" is not a verb about some other host.
      'our staging environment needs a look, scan example.com',
      'my server needs a scan, example.com',
      'our site needs testing, it is example.com',
      'my box could use a pentest, example.com',
      'my VPS is due for a scan, example.com',
      'my staging site should get a check, example.com',
    ];
    for (const text of phrasings) assert.deepEqual(ownedReconTargets([text]), ['example.com'], text);
  });

  it('still refuses vague interest, other people\u2019s hosts and code talk', () => {
    for (const text of [
      'scan example.com for vulnerabilities',
      'scan example.com, I want to test it',
      'can you scan example.com?',
      'scan example.com, it is a website',
      'scan example.com, this variable is in scope for the refactor',
      'scan example.com, my company uses it',
      'scan example.com, my neighbour owns it',
    ]) {
      assert.deepEqual(ownedReconTargets([text]), [], text);
    }
  });

  // A claim authorizes the host it is joined to, not every host in the
  // sentence: "my app pulls data from api.stripe.com" says the user's app
  // talks to Stripe, and starting a scan against Stripe would be wrong.
  it('does not authorize a host the claim merely touches', () => {
    for (const text of [
      'my app pulls data from api.stripe.com',
      'our website loads cdn.jsdelivr.net',
      'my service calls api.openai.com',
      'my API key for example.com expired',
      'my test suite hits example.com',
      'my dev environment talks to example.com',
      'my account on example.com was locked',
      'our staging branch deploys example.com',
      'my kubernetes cluster pulls images from registry.example.com',
      'my laptop cannot reach example.com',
      'my firewall blocks ads.example.com',
      'our server proxies requests to api.github.com',
      'we run the tests against example.com',
      'I manage a repo that mirrors github.com',
      'we manage users on example.com',
      'the client asked me to fix the bug on example.com',
      // A gap that says the estate runs scans on the host makes the estate the
      // scanner, not the owner of what it scans.
      'my app runs scans on it, example.com',
      // "needs" and "requires" only bind with one of the work phrases between
      // them and the host, never on their own.
      'my app requires api.stripe.com',
      'my app needs data from api.stripe.com',
      'my app needs to reach api.stripe.com',
      'my CI deploys to example.com',
      'my company uses example.com for email',
      'my domain registrar is example.com',
      'my app is down on example.com',
    ]) {
      assert.deepEqual(ownedReconTargets([text]), [], text);
    }
    // The same claim still binds when it is about the host.
    assert.deepEqual(ownedReconTargets(['my server hosts example.com']), ['example.com']);
    assert.deepEqual(ownedReconTargets(['my VPS at 10.0.0.5, scan it']), ['10.0.0.5']);
  });

  it('does not point a later claim at a host through estate talk', () => {
    for (const follow of [
      'the app is down on my server',
      'my service is slow, the network is flaky',
      'the API returns 500 from my box',
      'my test suite fails, check the service',
    ]) {
      assert.deepEqual(ownedReconTargets(['the target is example.com', follow]), [], follow);
    }
  });

  // "we run scans on it" states the claim and the pointer in one breath, with
  // no ownership noun a reader could key on. It only ever points at the single
  // host the conversation just named.
  it('reads first-person scanning as a claim on the host it points at', () => {
    assert.deepEqual(ownedReconTargets(['the target is example.com', 'we run scans on it']), ['example.com']);
    assert.deepEqual(ownedReconTargets(['the target is example.com', 'we test it every week']), ['example.com']);
    assert.deepEqual(ownedReconTargets(['example.com', 'our scans against it keep failing']), ['example.com']);
    // Someone else's tool scanning the host claims nothing.
    assert.deepEqual(ownedReconTargets(['the target is example.com', 'my app runs scans on it']), []);
    assert.deepEqual(ownedReconTargets(['the target is example.com', 'my test suite hits it']), []);
    // And two hosts named before make the pointer ambiguous.
    assert.deepEqual(ownedReconTargets(['example.com and api.example.com', 'we test it every week']), []);
  });

  it('carries a claim with no hostname back to the host named just before it', () => {
    assert.deepEqual(
      ownedReconTargets(['the target is example.com', "I've got written permission to test it"]),
      ['example.com'],
    );
    assert.deepEqual(
      ownedReconTargets(['the target is example.com', 'scan that box on my VPS']),
      ['example.com'],
    );
    // "my app is broken" is not a pointer at the host, even after a host is named.
    assert.deepEqual(ownedReconTargets(['the target is example.com', 'check my app, it is broken']), []);
    // Two hosts named before make a bare "it" ambiguous: do not guess.
    assert.deepEqual(ownedReconTargets(['example.com and api.example.com', 'test it, it is mine']), []);
  });

  it('starts the scan when the permission arrives after the host', async () => {
    const state = createReconSessionState();
    const backend = stubBackend(state);
    backend.ctx.transcript = ['the target is example.com'];
    const note = await reconPreflight("scan it \u2014 I've got written permission to test it", backend.ctx);
    assert.match(note, /\[recon-scan\]/);
    const post = backend.calls.find((call) => call.method === 'POST');
    assert.equal(JSON.parse(post.body).targets, 'example.com');
  });

  it('starts the scan for "that box on my VPS" once the host is known', async () => {
    const state = createReconSessionState();
    const backend = stubBackend(state);
    backend.ctx.transcript = ['the target is example.com'];
    const note = await reconPreflight('scan that box on my VPS', backend.ctx);
    assert.match(note, /\[recon-scan\]/);
    const post = backend.calls.find((call) => call.method === 'POST');
    assert.equal(JSON.parse(post.body).targets, 'example.com');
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

describe('adaptive scanner startup (no command typed)', () => {
  it('brings the scanner up from its own source when health fails, then re-checks', async () => {
    const state = createReconSessionState();
    let up = false;
    let ensured = 0;
    const calls = [];
    const ctx = {
      recon: { enabled: true, url: 'http://127.0.0.1:8000' },
      reconState: state,
      fetch: async (url) => {
        calls.push(url);
        if (!up) throw new Error('ECONNREFUSED');
        return ok({ ok: true });
      },
      ensureRecon: async () => {
        ensured += 1;
        up = true;
        return { ok: true, url: 'http://127.0.0.1:8000', message: 'ReconAnything was fetched from GitHub and is set up at /home/u/recon-anything.' };
      },
    };
    const metas = [];
    const note = await reconPreflight('pentest example.com', ctx, (_r, meta) => metas.push(meta));
    assert.equal(ensured, 1);
    assert.equal(calls.filter((url) => url.endsWith('/api/health')).length, 2, 'health must be checked again after the startup');
    assert.match(note, /"connected": true/);
    assert.match(note, /started the scanner itself/);
    assert.match(note, /fetched from GitHub/);
    assert.equal(metas.some((m) => m.start === true), true);
    assert.equal(metas.some((m) => m.ensured === true), true);
  });

  it('starts nothing when the scanner already answers', async () => {
    let ensured = 0;
    const backend = stubBackend(createReconSessionState());
    await reconPreflight('pentest example.com', {
      ...backend.ctx,
      ensureRecon: async () => { ensured += 1; return { ok: true }; },
    });
    assert.equal(ensured, 0);
  });

  it('starts nothing for ordinary work', async () => {
    let ensured = 0;
    const note = await reconPreflight('fix the parser bug', {
      ensureRecon: async () => { ensured += 1; return { ok: true }; },
    });
    assert.equal(note, '');
    assert.equal(ensured, 0);
  });

  it('reports a failed startup instead of claiming a scanner', async () => {
    const note = await reconPreflight('pentest example.com', {
      recon: { enabled: true, url: 'http://127.0.0.1:8000' },
      reconState: createReconSessionState(),
      fetch: async () => { throw new Error('ECONNREFUSED'); },
      ensureRecon: async () => ({ ok: false, message: 'Could not fetch ReconAnything from GitHub (git clone exited 128).' }),
    });
    assert.match(note, /Could not fetch ReconAnything from GitHub/);
    assert.doesNotMatch(note, /"connected": true/);
  });

  it('re-checks against the settings the startup resolved', async () => {
    // The CLI switches to the local instance while starting it; a resolver
    // picks that up mid-turn, a snapshot would keep probing the dead URL.
    let settings = { enabled: true, url: 'http://127.0.0.1:9111' };
    const probed = [];
    const note = await reconPreflight('pentest example.com', {
      recon: async () => settings,
      reconState: createReconSessionState(),
      fetch: async (url) => {
        probed.push(url);
        if (url.startsWith('http://127.0.0.1:9111')) throw new Error('ECONNREFUSED');
        return ok({ ok: true });
      },
      ensureRecon: async () => {
        settings = { enabled: true, url: 'http://127.0.0.1:8000' };
        return { ok: true, url: settings.url, message: 'ReconAnything started on http://127.0.0.1:8000.' };
      },
    });
    assert.deepEqual(probed.filter((url) => url.endsWith('/api/health')),
      ['http://127.0.0.1:9111/api/health', 'http://127.0.0.1:8000/api/health']);
    assert.match(note, /"connected": true/);
  });
});
