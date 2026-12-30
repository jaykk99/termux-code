import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  LOCAL_PLUGIN_IDS, LOCAL_PLUGINS, normalizeTargets, runLocalScan, severityCounts, topFindings,
} from '../lib/recon-local.mjs';

const body = (text, status = 200, headers = {}) => new Response(text, { status, headers });

/** A phone-shaped world: fixed DNS, headers, certificate and open ports. */
function scanContext(overrides = {}) {
  const pages = new Map([
    ['https://example.com/', body('<html><body>ok</body></html>', 200, { server: 'nginx' })],
    ['http://example.com/', body('', 301)],
    ['https://example.com/robots.txt', body('User-agent: *\nDisallow: /admin\nDisallow: /internal\n')],
    ['https://example.com/.git/HEAD', body('ref: refs/heads/main\n')],
    ['https://example.com/.env', body('NOT_A_SECRET=1\n')],
    ['https://example.com/.well-known/security.txt', body('Contact: mailto:security@example.com\n')],
  ]);
  return {
    timeoutMs: 50,
    now: () => Date.parse('2026-11-30T00:00:00Z'),
    signal: () => undefined,
    fetch: async (url) => pages.get(url) ?? body('not found', 404),
    resolve: async (name, type) => {
      if (name === 'example.com') {
        if (type === 'A') return ['93.184.216.34'];
        if (type === 'MX') return [{ exchange: 'mx.example.com', priority: 10 }];
        if (type === 'TXT') return [['v=spf1 include:_spf.example.com -all']];
        return [];
      }
      if (name === '_dmarc.example.com' && type === 'TXT') {
        return [['v=DMARC1; p=none; rua=mailto:dmarc@example.com']];
      }
      return [];
    },
    connect: async (host, port) => port === 23 || port === 6379,
    certificate: async () => ({
      issuer: { O: 'Example CA' },
      subject: { CN: 'example.com' },
      valid_to: '2027-01-01T00:00:00Z',
      subjectaltname: 'DNS:example.com, DNS:www.example.com',
    }),
    ...overrides,
  };
}

describe('built-in recon plugins', () => {
  it('offers the plugins the scan advertises, all in-process and passive', () => {
    assert.deepEqual(LOCAL_PLUGIN_IDS, ['dns', 'email', 'tls', 'headers', 'exposure', 'ports', 'subdomains', 'paths', 'methods', 'tls-ciphers', 'banners']);
    for (const plugin of LOCAL_PLUGINS) {
      assert.equal(plugin.mode, 'passive');
      assert.ok(plugin.description.length > 10);
    }
  });

  it('turns free text into host-shaped targets and refuses anything else', () => {
    assert.deepEqual(
      normalizeTargets('https://Example.com/login?x=1, example.com 1.2.3.4:8080 http://[2001:db8::1]/'),
      ['example.com', '1.2.3.4', '2001:db8::1']);
    assert.deepEqual(normalizeTargets('localhost ../etc/passwd foo bar.js'), []);
  });

  it('reports real observations without any install', async () => {
    const scan = await runLocalScan('example.com', { ctx: scanContext() });
    assert.ok(scan);
    assert.equal(scan.run.status, 'finished');
    assert.equal(scan.run.mode, 'passive');
    assert.deepEqual(scan.run.plugins, LOCAL_PLUGIN_IDS);
    const titles = scan.findings.map((finding) => finding.title);
    assert.ok(titles.includes('Exposed .git directory'));
    assert.ok(titles.includes('Exposed .env file'));
    assert.ok(titles.includes('Missing HTTP security headers'));
    assert.ok(titles.includes('Port 23 (Telnet) accepts connections'));
    assert.ok(titles.includes('Port 6379 (Redis) accepts connections'));
    assert.ok(titles.includes('DMARC policy is monitor-only'));
    assert.ok(titles.includes('TLS certificate'));
    assert.ok(titles.includes('DNS records'));
    const severity = Object.fromEntries(scan.findings.map((finding) => [finding.title, finding.severity]));
    assert.equal(severity['Exposed .git directory'], 'critical');
    assert.equal(severity['Port 23 (Telnet) accepts connections'], 'high');
    assert.equal(severity['Missing HTTP security headers'], 'medium');
    assert.deepEqual(severityCounts(scan.findings), { high: 2, medium: 1, low: 1, info: 4, critical: 2 });
  });

  it('says so when a hostname does not resolve instead of reporting nothing', async () => {
    const ctx = scanContext({ resolve: async () => [] });
    const scan = await runLocalScan('nxdomain.example', { ctx });
    assert.equal(scan.findings[0].title, 'Hostname does not resolve');
    assert.equal(scan.findings[0].severity, 'high');
  });

  it('honours a plugin selection and never invents findings for an IP', async () => {
    const only = await runLocalScan('example.com', { ctx: scanContext(), plugins: ['tls'] });
    assert.deepEqual(only.run.plugins, ['tls']);
    assert.deepEqual(only.findings.map((finding) => finding.plugin), ['tls']);

    const ip = await runLocalScan('93.184.216.34', { ctx: scanContext() });
    assert.ok(ip.findings.every((finding) => finding.plugin !== 'dns' && finding.plugin !== 'email'));
  });

  it('leads with the worst findings and clearly labels them', async () => {
    const scan = await runLocalScan('example.com', { ctx: scanContext() });
    const top = topFindings(scan.findings, 6);
    assert.equal(top[0].severity, 'critical');
    assert.ok(top.every((finding) => finding.severity !== 'info'));
    assert.equal(top[0].plugin, 'exposure');
  });

  it('keeps going when one plugin fails', async () => {
    const ctx = scanContext({ connect: async () => { throw new Error('socket exploded'); } });
    const scan = await runLocalScan('example.com', { ctx });
    assert.ok(scan.errors.some((error) => /socket exploded/.test(error.error)));
    assert.ok(scan.findings.some((finding) => finding.plugin === 'exposure'), 'the other plugins still report');
  });

  it('does nothing without a target', async () => {
    assert.equal(await runLocalScan('', { ctx: scanContext() }), null);
    assert.equal(await runLocalScan('localhost', { ctx: scanContext() }), null);
  });
});
