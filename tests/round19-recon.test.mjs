/**
 * Round 19 item 2: on-device recon plugins and active-mode local engine.
 * Local fixtures only: fake DNS/TLS/banner/tool seams and a local HTTP server.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {
  LOCAL_PLUGIN_IDS, LOCAL_PLUGINS, runLocalScan,
} from '../lib/recon-local.mjs';
import {
  RECON_TOOL, createReconSessionState, runReconTool,
} from '../lib/recon.mjs';

const body = (text, status = 200, headers = {}) => new Response(text, { status, headers });

function makeCtx(overrides = {}) {
  return {
    timeoutMs: 150,
    now: () => Date.parse('2026-12-30T00:00:00Z'),
    signal: () => undefined,
    fetch: async () => body('not found', 404),
    resolve: async () => [],
    connect: async () => false,
    certificate: async () => null,
    tlsCiphers: async () => null,
    banner: async () => '',
    which: async () => false,
    runTool: async () => '',
    ...overrides,
  };
}

async function withLocalServer(routes, fn) {
  const server = http.createServer((req, res) => {
    const pathname = new URL(req.url, 'http://127.0.0.1').pathname;
    const route = routes[pathname];
    if (!route) { res.writeHead(404, { 'content-type': 'text/plain' }); res.end('missing'); return; }
    res.writeHead(route.status || 200, { 'content-type': 'text/html', ...(route.headers || {}) });
    res.end(route.body || '');
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  try {
    return await fn(port);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

describe('round19 item2: built-in recon plugins', () => {
  it('catalog adds subdomains, paths, methods, tls-ciphers, banners and a wider port list', () => {
    for (const id of ['subdomains', 'paths', 'methods', 'tls-ciphers', 'banners', 'ports']) {
      assert.ok(LOCAL_PLUGIN_IDS.includes(id), 'missing built-in plugin: ' + id);
      const plugin = LOCAL_PLUGINS.find((entry) => entry.id === id);
      assert.equal(plugin.mode, 'passive');
      assert.ok(plugin.description.length > 20);
    }
    const ports = LOCAL_PLUGINS.find((entry) => entry.id === 'ports');
    assert.match(ports.description, /wider/i);
    assert.ok(RECON_TOOL.description.includes('subdomains'));
    assert.ok(RECON_TOOL.parameters.properties.plugin, 'findings plugin filter is documented');
  });

  it('subdomain enumeration uses pure-Node DNS with no tools and parses subfinder when present', async () => {
    const queried = [];
    const ctx = makeCtx({
      resolve: async (name, type) => {
        queried.push(name);
        if (type === 'A' && ['www.example.test', 'api.example.test'].includes(name)) return ['203.0.113.10'];
        return [];
      },
    });
    const scan = await runLocalScan('example.test', { ctx, plugins: ['subdomains'] });
    const found = scan.findings.filter((finding) => finding.plugin === 'subdomains');
    assert.equal(found.length, 2);
    assert.ok(found.some((finding) => finding.title.includes('www.example.test') && finding.evidence.includes('203.0.113.10')));
    assert.ok(found.some((finding) => finding.title.includes('api.example.test')));
    assert.ok(queried.includes('www.example.test'));

    const calls = [];
    const toolCtx = makeCtx({
      which: async (name) => name === 'subfinder',
      runTool: async (name, args) => {
        calls.push({ name, args });
        return { ok: true, stdout: 'dev.example.test\nmail.example.test\n' };
      },
    });
    const toolScan = await runLocalScan('example.test', { ctx: toolCtx, plugins: ['subdomains'] });
    assert.equal(calls[0].name, 'subfinder');
    assert.ok(calls[0].args.includes('example.test'));
    const toolFound = toolScan.findings.filter((finding) => finding.plugin === 'subdomains');
    assert.ok(toolFound.some((finding) => finding.evidence.includes('dev.example.test') && /subfinder/.test(finding.evidence)));
  });

  it('path discovery works against a local HTTP fixture and uses ffuf when installed', async () => {
    await withLocalServer({
      '/admin': { status: 200, body: '<title>Admin</title>admin' },
      '/health': { status: 200, body: 'ok' },
      '/backup': { status: 403, body: 'forbidden' },
    }, async (port) => {
      const localFetch = async (url) => {
        const pathname = new URL(url).pathname;
        const response = await fetch('http://127.0.0.1:' + port + pathname);
        const text = await response.text();
        return {
          status: response.status, url: response.url, headers: response.headers,
          text: async () => text,
        };
      };
      const scan = await runLocalScan('127.0.0.1', {
        ctx: makeCtx({ fetch: localFetch }), plugins: ['paths'],
      });
      const found = scan.findings.filter((finding) => finding.plugin === 'paths');
      assert.ok(found.some((finding) => finding.title === 'Path found: /admin' && finding.severity === 'medium' && /answered 200/.test(finding.evidence)));
      assert.ok(found.some((finding) => finding.title === 'Path found: /health' && finding.severity === 'info'));
      assert.ok(found.some((finding) => finding.title === 'Path found: /backup' && /answered 403/.test(finding.evidence)));
      assert.ok(!found.some((finding) => finding.title.includes('/does-not-exist')));
    });

    const calls = [];
    const toolCtx = makeCtx({
      which: async (name) => name === 'ffuf',
      runTool: async (name, args, options) => {
        calls.push({ name, args, input: options.input });
        return { ok: true, stdout: 'https://example.test/backup\nhttps://example.test/console\n' };
      },
    });
    const toolScan = await runLocalScan('example.test', { ctx: toolCtx, plugins: ['paths'] });
    assert.equal(calls[0].name, 'ffuf');
    assert.match(calls[0].input, /\/admin/);
    const toolFound = toolScan.findings.filter((finding) => finding.plugin === 'paths');
    assert.ok(toolFound.some((finding) => finding.evidence.includes('https://example.test/backup') && /ffuf/.test(finding.evidence)));
  });

  it('HTTP methods reports Allow/observed methods and TRACE, with curl and Node fallbacks', async () => {
    const ctx = makeCtx({
      fetch: async (url, options = {}) => {
        if (url !== 'https://example.test/') return body('not found', 404);
        const method = options.method || 'GET';
        if (method === 'OPTIONS') return body('', 200, { allow: 'GET, POST, OPTIONS, TRACE' });
        if (method === 'TRACE') return body('TRACE ok', 200);
        return body('ok', 200, { 'content-type': 'text/plain' });
      },
    });
    const scan = await runLocalScan('example.test', { ctx, plugins: ['methods'] });
    const found = scan.findings.filter((finding) => finding.plugin === 'methods');
    assert.ok(found.some((finding) => finding.title === 'TRACE method is enabled' && finding.severity === 'medium'));
    const info = found.find((finding) => finding.title === 'HTTP methods');
    assert.ok(info, 'method summary finding exists');
    assert.match(info.evidence, /OPTIONS\(200\)/);
    assert.match(info.evidence, /Allow: GET, OPTIONS, POST, TRACE/);

    const calls = [];
    const toolCtx = makeCtx({
      which: async (name) => name === 'curl',
      runTool: async (name, args) => {
        calls.push({ name, args });
        return { ok: true, stdout: 'HTTP/1.1 200 OK\r\nAllow: GET, PUT, DELETE, OPTIONS\r\n\r\n' };
      },
    });
    const toolScan = await runLocalScan('example.test', { ctx: toolCtx, plugins: ['methods'] });
    assert.equal(calls[0].name, 'curl');
    const toolFound = toolScan.findings.filter((finding) => finding.plugin === 'methods');
    assert.ok(toolFound.some((finding) => finding.title === 'Write HTTP methods are advertised' && /PUT/.test(finding.evidence) && /DELETE/.test(finding.evidence)));
    assert.ok(toolFound.some((finding) => /curl/.test(finding.evidence)));
  });

  it('TLS protocols/ciphers plugin flags legacy protocols and weak ciphers from fixture and openssl', async () => {
    const weakCtx = makeCtx({
      tlsCiphers: async () => ({
        protocols: ['TLSv1.1', 'TLSv1.2', 'TLSv1.3'],
        ciphers: {
          'TLSv1.1': 'TLS_RSA_WITH_3DES_EDE_CBC_SHA',
          'TLSv1.2': 'ECDHE-RSA-AES128-GCM-SHA256',
        },
      }),
    });
    const weak = await runLocalScan('example.test', { ctx: weakCtx, plugins: ['tls-ciphers'] });
    const found = weak.findings.filter((finding) => finding.plugin === 'tls-ciphers');
    assert.ok(found.some((finding) => finding.title === 'Legacy TLS protocol enabled'));
    assert.ok(found.some((finding) => finding.title === 'Weak TLS cipher offered'));
    const info = found.find((finding) => finding.title === 'TLS protocols and ciphers');
    assert.match(info.evidence, /TLSv1\.2/);
    assert.match(info.evidence, /ECDHE-RSA-AES128-GCM-SHA256/);

    const strongCtx = makeCtx({
      tlsCiphers: async () => ({
        protocols: ['TLSv1.2', 'TLSv1.3'],
        ciphers: { 'TLSv1.2': 'ECDHE-RSA-AES128-GCM-SHA256', 'TLSv1.3': 'TLS_AES_256_GCM_SHA384' },
      }),
    });
    const strong = await runLocalScan('example.test', { ctx: strongCtx, plugins: ['tls-ciphers'] });
    const strongFound = strong.findings.filter((finding) => finding.plugin === 'tls-ciphers');
    assert.ok(strongFound.some((finding) => finding.title === 'TLS protocols and ciphers'));
    assert.ok(!strongFound.some((finding) => /Legacy|Weak/.test(finding.title)));

    const calls = [];
    const toolCtx = makeCtx({
      which: async (name) => name === 'openssl',
      runTool: async (name, args) => {
        calls.push({ name, args });
        if (args.includes('-tls1_2')) return { ok: true, stdout: 'Protocol version: TLSv1.2\nCiphersuite: ECDHE-RSA-AES256-GCM-SHA384\n' };
        return { ok: false, stdout: '', stderr: 'handshake failure' };
      },
    });
    const toolScan = await runLocalScan('example.test', { ctx: toolCtx, plugins: ['tls-ciphers'] });
    assert.equal(calls[0].name, 'openssl');
    const toolInfo = toolScan.findings.find((finding) => finding.plugin === 'tls-ciphers' && finding.title === 'TLS protocols and ciphers');
    assert.match(toolInfo.evidence, /TLSv1\.2/);
    assert.match(toolInfo.evidence, /source: openssl/);
  });

  it('banner grabbing reads fixture banners with no tools and uses nc when present', async () => {
    const ctx = makeCtx({
      banner: async (host, port) => {
        if (port === 22) return 'SSH-2.0-OpenSSH_9.6p1 Ubuntu-3ubuntu13\r\n';
        if (port === 25) return '220 mail.example.test ESMTP Postfix\r\n';
        return '';
      },
    });
    const scan = await runLocalScan('example.test', { ctx, plugins: ['banners'] });
    const found = scan.findings.filter((finding) => finding.plugin === 'banners');
    assert.equal(found.length, 2);
    assert.ok(found.some((finding) => finding.title === 'Service banner on port 22'
      && finding.severity === 'low' && finding.evidence.includes('OpenSSH_9.6p1')));
    assert.ok(found.some((finding) => finding.title === 'Service banner on port 25' && finding.evidence.includes('Postfix')));

    const calls = [];
    const toolCtx = makeCtx({
      which: async (name) => name === 'nc',
      runTool: async (name, args) => {
        calls.push({ name, args });
        return { ok: true, stdout: args.includes('25') ? '220 custom ESMTP\r\n' : '' };
      },
    });
    const toolScan = await runLocalScan('example.test', { ctx: toolCtx, plugins: ['banners'] });
    assert.ok(calls.some((call) => call.name === 'nc' && call.args.includes('25')));
    const toolFound = toolScan.findings.filter((finding) => finding.plugin === 'banners');
    assert.ok(toolFound.some((finding) => finding.evidence.includes('220 custom ESMTP') && /nc/.test(finding.evidence)));
  });

  it('wider port list detects ports beyond the old ten', async () => {
    const open = new Set([3306, 8080, 9200, 11211]);
    const ctx = makeCtx({ connect: async (host, port) => open.has(Number(port)) });
    const scan = await runLocalScan('example.test', { ctx, plugins: ['ports'] });
    const titles = scan.findings.filter((finding) => finding.plugin === 'ports').map((finding) => finding.title);
    assert.ok(titles.includes('Port 3306 (MySQL) accepts connections'));
    assert.ok(titles.includes('Port 8080 (HTTP proxy/app) accepts connections'));
    assert.ok(titles.includes('Port 9200 (Elasticsearch) accepts connections'));
    assert.ok(titles.includes('Port 11211 (Memcached) accepts connections'));
    assert.equal(titles.length, 4);
  });

  it('active mode runs the local engine and local findings can be filtered by plugin', async () => {
    const activeScan = await runLocalScan('example.test', {
      ctx: makeCtx({ resolve: async (name, type) => name === 'www.example.test' && type === 'A' ? ['203.0.113.5'] : [] }),
      plugins: ['subdomains'],
      mode: 'active',
    });
    assert.equal(activeScan.run.mode, 'active');
    assert.ok(activeScan.findings.some((finding) => finding.plugin === 'subdomains'));

    const state = createReconSessionState();
    let gotOptions = null;
    const ctx = {
      recon: { enabled: true, url: 'http://127.0.0.1:8000', code: '' },
      reconState: state,
      reconActive: true,
      approve: async () => true,
      fetch: async () => { throw new Error('ECONNREFUSED'); },
      localScan: async (targets, options = {}) => {
        gotOptions = options;
        return {
          run: { id: 'local-active-1', status: 'finished', mode: options.mode || 'passive', targets, plugins: options.plugins || ['paths'] },
          findings: [
            { severity: 'medium', plugin: 'paths', title: 'Path found: /admin', target: targets, evidence: 'https://example.test/admin answered 200' },
            { severity: 'info', plugin: 'methods', title: 'HTTP methods', target: targets, evidence: 'Allow: GET, POST' },
          ],
          errors: [],
          executive_summary: '2 findings',
        };
      },
    };
    const started = JSON.parse(await runReconTool({ action: 'start_scan', targets: 'example.test', mode: 'active' }, ctx));
    assert.equal(gotOptions.mode, 'active', 'active scan passes mode active to the local engine');
    assert.equal(started.run_id, 'local-active-1');
    assert.equal(started.mode, 'active');
    const filtered = JSON.parse(await runReconTool({ action: 'findings', run_id: 'local-active-1', plugin: 'paths' }, ctx));
    assert.equal(filtered.total_matching, 1);
    assert.equal(filtered.findings[0].plugin, 'paths');
    const all = JSON.parse(await runReconTool({ action: 'findings', run_id: 'local-active-1' }, ctx));
    assert.equal(all.total_matching, 2);
    assert.equal(all.findings[0].severity, 'medium');
  });

  it('all built-in plugins run with no external tools installed', async () => {
    const ctx = makeCtx({
      resolve: async (name, type) => name === 'example.test' && type === 'A' ? ['93.184.216.34'] : [],
      certificate: async () => ({
        issuer: { O: 'Example CA' }, subject: { CN: 'example.test' },
        valid_to: '2027-06-01T00:00:00Z', subjectaltname: 'DNS:example.test',
      }),
    });
    const scan = await runLocalScan('example.test', { ctx });
    assert.equal(scan.source, 'local-plugins');
    assert.deepEqual(scan.errors, []);
    for (const id of ['subdomains', 'paths', 'methods', 'tls-ciphers', 'banners', 'ports']) {
      assert.ok(scan.run.plugins.includes(id), 'ran plugin ' + id);
    }
    assert.ok(scan.findings.length >= 3, 'pure-Node core findings still return');
  });
});
