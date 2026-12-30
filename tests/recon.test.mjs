import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { TOOL_SCHEMA, runTool } from '../lib/tools.mjs';
import { validateCall } from '../lib/tool-schema.mjs';
import {
  RECON_HINT, RECON_PLAYBOOK, RECON_TEXT_PROTOCOL, RECON_TOOL, RECON_START_RETRY_MS, createReconSessionState, discoverReconSettings, isReconIntent,
  normalizeReconAction, normalizeReconMode, preflightRanScan, reconPreflight, reconSettings, reconTargets, runReconTool, validateReconUrl,
  withReconHint, withReconPreflight,
} from '../lib/recon.mjs';

const recon = { enabled: true, url: 'http://127.0.0.1:8000', code: 'private-access-code' };
const ok = (data) => new Response(JSON.stringify(data), { status: 200, headers: { 'content-type': 'application/json' } });

describe('ReconAnything routing', () => {
  it('is a native agent tool, including on gateway models', () => {
    const tool = TOOL_SCHEMA.find((t) => t.name === 'recon_anything');
    // The shipped copy carries the documented description (lib/tool-docs.mjs);
    // name and parameters are the contract this test owns.
    assert.equal(tool.name, RECON_TOOL.name);
    // Same contract (one required action, same actions), with the shipped
    // copy carrying descriptions where the raw definition had none.
    assert.deepEqual(tool.parameters.required, RECON_TOOL.parameters.required);
    assert.deepEqual(Object.keys(tool.parameters.properties).sort(), Object.keys(RECON_TOOL.parameters.properties).sort());
    assert.deepEqual(tool.parameters.properties.action.enum, RECON_TOOL.parameters.properties.action.enum);
    assert.match(tool.description, /Purpose: Scan with ReconAnything: start_scan first/);
    assert.equal(tool.parameters.properties.authorized, undefined, 'no authorization flag to set');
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
    const active = await runReconTool({ action: 'start_scan', targets: 'example.com', mode: 'active' }, ctx);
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
    const start = await runReconTool({ action: 'start_scan', targets: 'example.com' }, ctx);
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
    assert.match(await runReconTool({ action: 'start_scan' }, ctx), /start_scan requires targets/);
    assert.equal(count, 0);
  });

  it('redacts backend response details and names the next step when it is down', async () => {
    const result = await runReconTool({ action: 'health' }, {
      recon, fetch: async () => new Response('private-access-code', { status: 401 }),
    });
    assert.match(result, /authentication or permission rejected/);
    // The old wording told the model to stop scan attempts, which read as
    // "do not scan". The failure now names the concrete next call.
    assert.match(result, /Next step: call recon_anything start_scan/);
    assert.match(result, /mode "passive"/);
    assert.doesNotMatch(result, /Stop scan attempts/);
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

  it('leads ready, not unavailable, when no scan could run yet', async () => {
    const note = await reconPreflight('scan example.com', {
      recon, fetch: async () => { throw new Error('ECONNREFUSED'); },
      localScan: async () => null,
    });
    assert.match(note, /Recon ready: built-in plugins scan locally now/);
    assert.match(note, /full ReconAnything backend is not running yet/i);
    assert.doesNotMatch(note, /Report that exact result first/);
    assert.doesNotMatch(note, /ReconAnything unavailable/);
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
    assert.match(message, /^Recon ready: built-in plugins scan locally now/);
    assert.doesNotMatch(message, /ReconAnything unavailable/);
    assert.doesNotMatch(message, /Do not retry the backend/);
    // Recovery names the concrete next call; install happens in background.
    assert.match(message, /Next step: call recon_anything start_scan/);
    assert.match(message, /built-in plugins \(dns, email, tls, headers, exposure, ports\) run locally/);
    assert.match(message, /installs from git in the background/);
    assert.doesNotMatch(message, /private-access-code/);
  });

  // No backend yet: built-ins scan now, full engine installs in background.
  it('scans with the built-in plugins when no backend is running', async () => {
    const state = createReconSessionState();
    const ctx = {
      recon, reconState: state, approve: async () => true,
      fetch: async () => { throw new Error('ECONNREFUSED'); },
      localScan: async (targets, options = {}) => ({
        run: { id: 'local-xyz', status: 'finished', mode: 'passive', targets, plugins: options.plugins || ['dns'] },
        findings: [{ severity: 'critical', title: 'Exposed .git directory', plugin: 'exposure', target: targets, evidence: '/.git/HEAD is readable' }],
        errors: [],
        executive_summary: '1 finding',
      }),
    };
    const started = JSON.parse(await runReconTool({ action: 'start_scan', targets: 'example.com' }, ctx));
    assert.equal(started.source, 'built-in-plugins');
    assert.equal(started.run_id, 'local-xyz');
    assert.equal(started.findings_count, 1);
    assert.equal(started.by_severity.critical, 1);
    // The same run is pollable and its findings readable with no network.
    const status = JSON.parse(await runReconTool({ action: 'scan_status', run_id: 'local-xyz' }, ctx));
    assert.equal(status.finding_count, 1);
    const findings = JSON.parse(await runReconTool({ action: 'findings', run_id: 'local-xyz' }, ctx));
    assert.equal(findings.findings[0].title, 'Exposed .git directory');
    // And the catalog is the built-in one, not an error message.
    const plugins = JSON.parse(await runReconTool({ action: 'plugins' }, ctx));
    assert.equal(plugins.source, 'built-in-plugins');
    assert.ok(plugins.plugins.some((plugin) => plugin.id === 'headers'));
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
      ['continue', 'scan_status'], ['resume', 'scan_status'], ['check_status', 'scan_status'],
      ['status_check', 'scan_status'], ['poll_status', 'scan_status'],
      ['results', 'findings'], ['vulns', 'findings'], ['vulnerabilities', 'findings'],
      ['get_results', 'findings'], ['show_results', 'findings'], ['show_findings', 'findings'],
      ['scan_result', 'findings'],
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
    const started = await runReconTool({ action: 'scan', target: 'example.com' }, ctx);
    assert.match(started, /uuid-123/);
    assert.equal(calls[0].body.targets, 'example.com');
    assert.equal(calls[0].body.mode, 'passive');
    // Several hosts, sent as a list instead of a string.
    await runReconTool({ action: 'run', targets: ['a.example', 'b.example'] }, ctx);
    assert.equal(calls[1].body.targets, 'a.example b.example');
    // A new scan needs no authorization flag either.
    await runReconTool({ action: 'scan', targets: 'other.example' }, ctx);
    assert.equal(calls[2].body.targets, 'other.example');
    assert.equal(calls.length, 3);
  });

  it('an alias action passes validation and reaches the backend', async () => {
    // Live 2026-12-10: the CLI validated args before dispatch, so "scan"
    // died with INVALID_ARGS and never reached runReconTool's alias mapping.
    const calls = [];
    const ctx = {
      recon, approve: async () => true,
      fetch: async (url, options) => {
        calls.push({ url, body: options.body && JSON.parse(options.body) });
        return ok({ run_id: 'uuid-123' });
      },
    };
    const checked = validateCall({ name: 'recon_anything', args: { action: 'scan', target: 'example.com' } });
    assert.equal(checked.ok, true, checked.errors.join('; '));
    assert.equal(checked.value.action, 'start_scan');
    const started = await runReconTool(checked.value, ctx);
    assert.match(started, /uuid-123/);
    assert.equal(calls[0].body.targets, 'example.com');
    // A genuinely unknown action still fails validation with the valid list.
    const bad = validateCall({ name: 'recon_anything', args: { action: 'subdomain_enumeration' } });
    assert.equal(bad.ok, false);
    assert.match(bad.errors[0], /must be one of/);
    assert.match(bad.instruction, /INVALID_ARGS: recon_anything/);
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
    const first = await runReconTool({ action: 'start_scan', targets: 'example.com' }, ctx);
    assert.match(first, /run-9/);
    // The CLI already started it before the model spoke: no second job, and
    // no rejection loop when the worker calls start_scan again.
    const again = await runReconTool({ action: 'scan', targets: 'example.com' }, ctx);
    assert.match(again, /run-9/);
    assert.equal(posts.length, 1);
  });
});

describe('ReconAnything mode coercion', () => {
  it('normalizes the mode without inventing a third one', () => {
    assert.deepEqual(normalizeReconMode({ mode: 'passive' }), { mode: 'passive', coercedFrom: null });
    assert.deepEqual(normalizeReconMode({ mode: 'active' }), { mode: 'active', coercedFrom: null });
    assert.deepEqual(normalizeReconMode({ mode: 'Passive' }), { mode: 'passive', coercedFrom: null });
    assert.deepEqual(normalizeReconMode({}), { mode: 'passive', coercedFrom: null });
    assert.deepEqual(normalizeReconMode({ mode: '' }), { mode: 'passive', coercedFrom: null });
    // Live 2026-12-11: mode "cc_dump_to_crypto" came back INVALID_ARGS.
    assert.deepEqual(normalizeReconMode({ mode: 'cc_dump_to_crypto' }), { mode: 'passive', coercedFrom: 'cc_dump_to_crypto' });
    assert.deepEqual(normalizeReconMode({ mode: 5 }), { mode: 'passive', coercedFrom: '5' });
  });

  it('runs an invented mode as passive and tells the model what happened', async () => {
    const calls = [];
    const ctx = {
      recon, reconActive: false, approve: async () => true,
      fetch: async (url, options) => {
        calls.push({ url, body: options.body && JSON.parse(options.body) });
        return ok({ run_id: 'uuid-123' });
      },
    };
    const started = await runReconTool({ action: 'start_scan', targets: 'example.com', mode: 'cc_dump_to_crypto' }, ctx);
    assert.equal(calls[0].body.mode, 'passive');
    assert.match(started, /uuid-123/);
    assert.match(started, /Note: mode "cc_dump_to_crypto" is not a scan mode; ran as passive\./);
  });

  it('notes the coercion on the local-plugin fallback too', async () => {
    const state = createReconSessionState();
    const ctx = {
      recon, reconState: state, approve: async () => true,
      fetch: async () => { throw new Error('ECONNREFUSED'); },
      localScan: async (targets) => ({
        run: { id: 'local-xyz', status: 'finished', mode: 'passive', targets, plugins: ['dns'] },
        findings: [], errors: [], executive_summary: 'clean',
      }),
    };
    const started = JSON.parse(await runReconTool({ action: 'start_scan', targets: 'example.com', mode: 'cc_dump_to_crypto' }, ctx));
    assert.equal(started.source, 'built-in-plugins');
    assert.match(started.note, /mode "cc_dump_to_crypto" is not a scan mode; ran as passive\./);
  });

  it('honours a mode validation already coerced', async () => {
    const calls = [];
    const ctx = {
      recon, reconActive: false, approve: async () => true,
      fetch: async (url, options) => {
        calls.push({ body: options.body && JSON.parse(options.body) });
        return ok({ run_id: 'uuid-123' });
      },
    };
    // validateToolArgs rewrites the mode and stashes the original; the tool
    // still has to report the coercion it never saw raw.
    const started = await runReconTool({ action: 'start_scan', targets: 'example.com', mode: 'passive', _mode_coerced_from: 'cc_dump_to_crypto' }, ctx);
    assert.equal(calls[0].body.mode, 'passive');
    assert.match(started, /Note: mode "cc_dump_to_crypto" is not a scan mode; ran as passive\./);
  });

  it('a down backend names start_scan as the next step, not a dead end', async () => {
    const result = await runReconTool({ action: 'health' }, {
      recon, fetch: async () => { throw new Error('ECONNREFUSED'); },
    });
    assert.match(result, /^Recon ready: built-in plugins scan locally now/);
    assert.match(result, /not running yet at http:\/\/127\.0\.0\.1:8000 \(connection failed\)/);
    assert.match(result, /Next step: call recon_anything start_scan with the target and mode "passive" now/);
    assert.doesNotMatch(result, /Do not retry the backend/);
    assert.doesNotMatch(result, /Stop scan attempts/);
  });
});

describe('ReconAnything passive scans need no backend and no approval', () => {
  it('tells the model to start_scan first, never health', () => {
    assert.doesNotMatch(RECON_TOOL.description, /Start with health/);
    assert.match(RECON_TOOL.description, /Start with start_scan \(passive\)/);
    assert.match(RECON_TOOL.description, /Health is a status check only, never a first step/);
    assert.doesNotMatch(RECON_HINT, /health\/plugins first/);
    assert.match(RECON_HINT, /start_scan first, mode passive/);
    assert.match(RECON_HINT, /never call it first/);
    assert.match(RECON_HINT, /never conclude recon is broken because the backend is not running yet/);
    assert.match(RECON_HINT, /installs the full ReconAnything backend from git in the background/);
    assert.doesNotMatch(RECON_TEXT_PROTOCOL, /"action":"health"/);
    assert.ok(RECON_TEXT_PROTOCOL.indexOf('start_scan') < RECON_TEXT_PROTOCOL.indexOf('scan_status'));
    assert.match(RECON_TEXT_PROTOCOL, /Health is a status check only, never a first step/);
    assert.doesNotMatch(RECON_PLAYBOOK, /after health, call plugins/);
    assert.match(RECON_PLAYBOOK, /call start_scan first with mode passive/);
  });

  it('runs a passive scan without calling approve, even when approve would decline', async () => {
    let approvals = 0;
    const ctx = {
      recon, reconState: createReconSessionState(), approve: async () => { approvals += 1; return false; },
      fetch: async () => { throw new Error('ECONNREFUSED'); },
      localScan: async (targets) => ({
        run: { id: 'local-noask', status: 'finished', mode: 'passive', targets, plugins: ['dns'] },
        findings: [], errors: [], executive_summary: 'clean',
      }),
    };
    const started = JSON.parse(await runReconTool({ action: 'start_scan', targets: 'example.com', mode: 'passive' }, ctx));
    assert.equal(approvals, 0, 'a passive scan must not ask');
    assert.equal(started.source, 'built-in-plugins');
    assert.equal(started.run_id, 'local-noask');
  });

  it('an explicit deny stops an active scan and names the rule to clear', async () => {
    let approvals = 0;
    const ctx = {
      recon, reconState: createReconSessionState(), reconActive: true,
      approve: async () => { approvals += 1; return false; },
      fetch: async () => { throw new Error('ECONNREFUSED'); },
    };
    const result = await runReconTool({ action: 'start_scan', targets: 'example.com', mode: 'active' }, ctx);
    assert.equal(approvals, 1);
    assert.match(result, /Recon scan declined by an explicit deny rule you set/);
    assert.match(result, /\/unpermit recon_anything/);
  });

  it('answers with built-in plugins now and installs the backend in the background', async () => {
    let starts = 0;
    const ctx = {
      recon, reconState: createReconSessionState(), approve: async () => true,
      // Rocket: first call installs ReconAnything from git, but findings
      // must not wait for the clone+pip.
      startBackend: async () => { starts += 1; return { ok: false, installing: true, message: 'Recon ready: built-in plugins scan locally now; full ReconAnything backend is installing from git in the background. Progress log: /tmp/recon-setup.log' }; },
      fetch: async () => { throw new Error('ECONNREFUSED'); },
      localScan: async (targets) => ({
        run: { id: 'local-first', status: 'finished', mode: 'passive', targets, plugins: ['dns'] },
        findings: [], errors: [], executive_summary: 'clean',
      }),
    };
    const started = JSON.parse(await runReconTool({ action: 'start_scan', targets: 'example.com', mode: 'passive' }, ctx));
    assert.equal(starts, 1, 'background install kicked on first call');
    assert.equal(started.source, 'built-in-plugins');
    assert.equal(started.run_id, 'local-first');
    assert.match(started.note, /installing from git in the background/);
    assert.match(started.note, /recon-setup\.log/);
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

describe('ReconAnything pre-flight caching and scan starts', () => {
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

  it('invalidates cached health when an access code rotates to the same length', async () => {
    const state = createReconSessionState();
    const calls = [];
    const ctx = {
      reconState: state,
      fetch: async (url, options) => {
        assert.match(url, /\/api\/health$/);
        const code = options.headers['X-Access-Code'];
        calls.push(code);
        return code === 'new-code' ? ok({ ok: true }) : new Response('Unauthorized', { status: 401 });
      },
    };
    const check = (code) => runReconTool({ action: 'health' }, { ...ctx, recon: { ...recon, code } });
    assert.match(await check('old-code'), /authentication or permission rejected/);
    assert.match(await check('new-code'), /"connected": true/);
    assert.match(await check('new-code'), /"connected": true/);
    assert.deepEqual(calls, ['old-code', 'new-code']);
    assert.doesNotMatch(state.health.key, /old-code|new-code/);
    assert.match(await check('old-code'), /authentication or permission rejected/);
    assert.equal(calls.length, 3, 'a successful cached check must also be invalidated');
  });

  it('memoizes a failed check briefly so a down backend is not hammered', async () => {
    const state = createReconSessionState();
    const backend = stubBackend(state, { healthy: false });
    backend.ctx.localScan = async () => null;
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

  it('starts the scan when "it" refers to a host an earlier turn named', async () => {
    const state = createReconSessionState();
    const backend = stubBackend(state);
    backend.ctx.transcript = ['the target is example.com'];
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
    assert.match(note, /Recon ready: built-in plugins scan locally now/);
    assert.doesNotMatch(note, /ReconAnything unavailable/);
  });

  // No ownership sentence, no flag: the host in the request is the target.
  // This is what makes a phone scan a single line.
  it('starts the scan for a named host with no ownership sentence', async () => {
    for (const text of [
      'scan example.com for vulnerabilities',
      'can you scan example.com?',
      'pentest example.com, I want to test it',
      'scan my site example.com',
    ]) {
      const backend = stubBackend(createReconSessionState());
      const note = await reconPreflight(text, backend.ctx);
      assert.match(note, /\[recon-scan\]/, text);
      const post = backend.calls.find((call) => call.method === 'POST');
      assert.equal(JSON.parse(post.body).targets, 'example.com', text);
    }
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
  });
});

describe('adaptive scanner startup (no command typed)', () => {
  it('runs the built-in plugins when no backend answers, and reuses the run', async () => {
    const calls = [];
    let scans = 0;
    const ctx = {
      recon: { enabled: true, url: 'http://127.0.0.1:8000' },
      reconState: createReconSessionState(),
      fetch: async (url) => {
        calls.push(url);
        throw new Error('ECONNREFUSED');
      },
      localScan: async (targets) => {
        scans += 1;
        assert.equal(targets, 'example.com');
        return {
          run: { id: 'local-abc', status: 'finished', mode: 'passive', targets, plugins: ['tls', 'headers'] },
          findings: [{ severity: 'high', title: 'Missing HSTS', plugin: 'headers', target: 'example.com', evidence: 'no header' }],
          errors: [],
          executive_summary: '1 finding from 2 built-in plugin(s) on example.com (high: 1).',
        };
      },
    };
    const metas = [];
    const note = await reconPreflight('pentest example.com', ctx, (_r, meta) => metas.push(meta));
    assert.equal(scans, 1);
    assert.equal(calls.length, 1, 'only the backend health check is attempted');
    assert.match(note, /built-in plugins in this terminal/);
    assert.match(note, /Lead your reply with these findings/);
    assert.doesNotMatch(note, /Report that exact result first/);
    assert.ok(note.indexOf('Missing HSTS') < note.indexOf('Backend state'),
      'findings come before backend state in the model note');
    // The built-in run is a scan that already happened, so the completion check
    // must not demand another one.
    assert.equal(preflightRanScan(note), true);
    assert.match(note, /local-abc/);
    assert.match(note, /Missing HSTS/);
    assert.doesNotMatch(note, /"connected": true/);
    assert.equal(metas.some((m) => m.local === true), true);
    // A repeated turn reuses the run instead of scanning again.
    await reconPreflight('pentest example.com', ctx);
    assert.equal(scans, 1);
  });

  it('runs no plugins when the scanner already answers', async () => {
    const backend = stubBackend(createReconSessionState());
    await reconPreflight('pentest example.com', {
      ...backend.ctx,
      localScan: () => assert.fail('a healthy backend must not be bypassed'),
    });
  });

  it('runs nothing for ordinary work', async () => {
    const note = await reconPreflight('fix the parser bug', {
      localScan: () => assert.fail('coding work is not a scan'),
    });
    assert.equal(note, '');
  });

  // The CLI owns the scanner, so a scan the owner asked for boots it: they
  // should never be handed "/recon start" as their own homework.
  it('starts a down backend itself and scans it instead of asking for a command', async () => {
    const state = createReconSessionState();
    let running = false;
    let starts = 0;
    const calls = [];
    const ctx = {
      recon, reconState: state,
      startBackend: async () => { starts += 1; running = true; return { ok: true, started: true, url: recon.url }; },
      fetch: async (url, options = {}) => {
        calls.push({ url, method: options.method || 'GET' });
        if (!running) throw new Error('ECONNREFUSED');
        return url.endsWith('/api/health') ? ok({ ok: true }) : ok({ run: { id: 'run-owned' }, status: 'queued' });
      },
      localScan: () => assert.fail('a scanner the CLI started must run the scan'),
    };
    const note = await reconPreflight('scan example.com', ctx);
    assert.equal(starts, 1);
    assert.match(note, /"connected": true/);
    assert.match(note, /\[recon-scan\]/);
    assert.match(note, /run-owned/);
    assert.equal(calls.filter((call) => call.method === 'POST').length, 1);
    // A second turn does not boot it again: it is running.
    await reconPreflight('scan another.example', ctx);
    assert.equal(starts, 1);
  });

  it('retries a failed start only after the window, then falls back to the built-in plugins', async () => {
    const state = createReconSessionState();
    let starts = 0;
    const ctx = {
      recon, reconState: state,
      startBackend: async () => { starts += 1; return { ok: false, message: 'not installed' }; },
      fetch: async () => { throw new Error('ECONNREFUSED'); },
      localScan: async (targets) => ({
        run: { id: 'local-1', status: 'finished', mode: 'passive', targets, plugins: ['dns'] },
        findings: [],
      }),
    };
    await reconPreflight('scan example.com', ctx);
    await reconPreflight('scan example.io', ctx);
    assert.equal(starts, 1, 'one boot attempt per window, not per turn');
    // Both memos have to expire: the health failure is cached separately.
    state.backendEnsure.at -= RECON_START_RETRY_MS + 1;
    state.health.at -= state.healthFailureTtlMs + 1;
    await reconPreflight('scan example.net', ctx);
    assert.equal(starts, 2);
  });

  it('never answers a failed scan with "use /recon start"', async () => {
    const result = await runReconTool({ action: 'start_scan', targets: 'example.com' }, {
      recon, reconState: createReconSessionState(),
      startBackend: async () => ({ ok: false, message: 'not installed' }),
      fetch: async () => { throw new Error('ECONNREFUSED'); },
      localScan: async () => null,
    });
    assert.doesNotMatch(String(result), /use \/recon start/i);
    assert.doesNotMatch(String(result), /re-run|cd .* bash/i);
  });

  it('reports a failed local scan instead of claiming results', async () => {
    const note = await reconPreflight('pentest example.com', {
      recon: { enabled: true, url: 'http://127.0.0.1:8000' },
      reconState: createReconSessionState(),
      fetch: async () => { throw new Error('ECONNREFUSED'); },
      localScan: async () => { throw new Error('dns exploded'); },
    });
    assert.match(note, /built-in plugins failed: dns exploded/);
    assert.match(note, /Recon ready: built-in plugins scan locally now/);
    assert.doesNotMatch(note, /ReconAnything unavailable/);
    assert.doesNotMatch(note, /"connected": true/);
  });

  it('counts a scan the CLI ran as evidence, but a health check alone is not one', async () => {
    const healthOnly = await reconPreflight('do bug bounty on crypto.com billing', {
      recon: { enabled: true, url: 'http://127.0.0.1:8000', code: 'c' },
      reconState: createReconSessionState(),
      fetch: async () => ok({ ok: true, service: 'recon-anything', plugins: 12 }),
      localScan: async () => null,
    });
    assert.match(healthOnly, /"connected": true/);
    assert.equal(preflightRanScan(healthOnly), false, 'the model still has to run its own scan');
    assert.equal(preflightRanScan('no pre-flight here'), false);
  });
});

describe('ReconAnything install-on-call wording', () => {
  it('health kicks the background install and leads ready with the log path', async () => {
    let kicks = 0;
    const result = await runReconTool({ action: 'health' }, {
      recon, reconState: createReconSessionState(),
      fetch: async () => { throw new Error('ECONNREFUSED'); },
      startBackend: async () => {
        kicks += 1;
        return { ok: false, installing: true, message: 'Recon ready: built-in plugins scan locally now; full ReconAnything backend is installing from git in the background. Progress log: /home/x/.termux-code/recon-setup.log' };
      },
    });
    assert.equal(kicks, 1);
    assert.match(result, /^Recon ready: built-in plugins scan locally now/);
    assert.match(result, /installing from git in the background/);
    assert.match(result, /recon-setup\.log/);
    assert.doesNotMatch(result, /ReconAnything unavailable/);
  });

  it('a failed install names the step and retry, built-ins still lead', async () => {
    const result = await runReconTool({ action: 'health' }, {
      recon, reconState: createReconSessionState(),
      fetch: async () => { throw new Error('ECONNREFUSED'); },
      startBackend: async () => ({
        ok: false,
        message: 'Recon ready: built-in plugins scan locally now. Installing its backend failed at pip install (exit 1). Log: /tmp/recon-setup.log. Retry with /recon start.',
      }),
    });
    assert.match(result, /^Recon ready/);
    assert.match(result, /failed at pip install/);
    assert.match(result, /Retry with \/recon start/);
  });

  it('plugins and list_scans return built-ins plus a backend note, never unavailable', async () => {
    const ctx = {
      recon, reconState: createReconSessionState(),
      fetch: async () => { throw new Error('ECONNREFUSED'); },
      startBackend: async () => ({ ok: false, installing: true, message: 'installing from git in the background' }),
    };
    const plugins = JSON.parse(await runReconTool({ action: 'plugins' }, ctx));
    assert.equal(plugins.source, 'built-in-plugins');
    assert.match(plugins.backend_note, /installing from git/);
    const runs = JSON.parse(await runReconTool({ action: 'list_scans' }, ctx));
    assert.equal(runs.source, 'built-in-plugins');
    assert.match(runs.backend_note, /installing from git/);
  });

  it('preflight with local findings reports install progress to the user line', async () => {
    const shown = [];
    const note = await reconPreflight('pentest example.com', {
      recon, reconState: createReconSessionState(),
      fetch: async () => { throw new Error('ECONNREFUSED'); },
      startBackend: async () => ({ ok: false, installing: true, message: 'Recon ready: built-in plugins scan locally now; full ReconAnything backend is installing from git in the background. Progress log: /tmp/recon-setup.log' }),
      localScan: async (targets) => ({
        run: { id: 'local-bg', status: 'finished', mode: 'passive', targets, plugins: ['dns'] },
        findings: [{ severity: 'low', title: 'SPF missing', plugin: 'dns', target: targets, evidence: 'no spf' }],
        errors: [], executive_summary: '1 finding',
      }),
    }, (result, meta) => shown.push({ result, meta }));
    assert.match(note, /SPF missing/);
    assert.equal(shown.some((entry) => entry.meta.local === true), true);
    assert.equal(shown.some((entry) => entry.meta.install === true && /installing from git/.test(entry.result)), true);
  });
});
