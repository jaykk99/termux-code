/**
 * Built-in recon plugins that run on this device with Node's standard library
 * only — no git, no pip, no npm, no ReconAnything checkout. A security request
 * that names a host runs these in the CLI before the model answers, and the
 * recon_anything tool falls back to them when no backend is answering.
 *
 * Everything here is passive observation of public endpoints: DNS answers, the
 * TLS certificate, response headers, a few well-known URLs, and whether common
 * service ports accept a TCP connection. Nothing exploits, brute-forces or
 * authenticates, and every plugin is bounded by a timeout.
 */
import dns from 'node:dns/promises';
import net from 'node:net';
import tls from 'node:tls';
import { spawnSync } from 'node:child_process';
import { proxyFetch } from './proxy.mjs';
import { isUntrackable } from './untrackable.mjs';

export const LOCAL_PLUGINS = [
  {
    id: 'dns', name: 'DNS records', category: 'dns', mode: 'passive',
    description: 'A, AAAA, MX, NS and TXT answers, or a hostname that does not resolve.',
  },
  {
    id: 'email', name: 'SPF and DMARC', category: 'dns', mode: 'passive',
    description: 'Email authentication records and the DMARC policy they publish.',
  },
  {
    id: 'tls', name: 'TLS certificate', category: 'tls', mode: 'passive',
    description: 'Certificate issuer, subject, SANs, and days until expiry.',
  },
  {
    id: 'headers', name: 'HTTP security headers', category: 'web', mode: 'passive',
    description: 'Status, server banner, HSTS/CSP/frame/type/referrer policy, HTTPS redirect.',
  },
  {
    id: 'exposure', name: 'Exposed files', category: 'web', mode: 'passive',
    description: 'security.txt and robots.txt, plus publicly readable .git/HEAD, .env and server-status.',
  },
  {
    id: 'ports', name: 'Common TCP ports', category: 'network', mode: 'passive',
    description: 'Connect check for a wider common port list: FTP, SSH, Telnet, SMTP, DNS, HTTP/S, SMB, databases, caches, mail, admin and app ports.',
  },
  {
    id: 'subdomains', name: 'Subdomain enumeration', category: 'dns', mode: 'passive',
    description: 'Common subdomain names resolved through DNS; uses subfinder when installed and a pure-Node wordlist fallback otherwise.',
  },
  {
    id: 'paths', name: 'Path discovery', category: 'web', mode: 'passive',
    description: 'Bounded common paths and admin/config/debug endpoints; uses ffuf when installed and a pure-Node fallback otherwise.',
  },
  {
    id: 'methods', name: 'HTTP methods', category: 'web', mode: 'passive',
    description: 'Allowed HTTP methods from OPTIONS/Allow and safe GET/HEAD/TRACE probes; uses curl when installed and Node fetch otherwise.',
  },
  {
    id: 'tls-ciphers', name: 'TLS protocols and ciphers', category: 'tls', mode: 'passive',
    description: 'TLS protocol versions and negotiated ciphers, with weak protocol/cipher warnings; uses openssl when installed and Node TLS otherwise.',
  },
  {
    id: 'banners', name: 'Service banners', category: 'network', mode: 'passive',
    description: 'Read short greeting banners from common service ports; uses nc when installed and a Node socket fallback otherwise.',
  },
];

export const LOCAL_PLUGIN_IDS = LOCAL_PLUGINS.map((plugin) => plugin.id);

const MAX_TARGETS = 5;
const MAX_FINDINGS = 200;

/** Wider common TCP port list for the on-device connect check. */
const SERVICE_PORTS = [
  { port: 20, service: 'FTP data', severity: 'medium' },
  { port: 21, service: 'FTP', severity: 'medium' },
  { port: 22, service: 'SSH', severity: 'info' },
  { port: 23, service: 'Telnet', severity: 'high' },
  { port: 25, service: 'SMTP', severity: 'low' },
  { port: 53, service: 'DNS', severity: 'low' },
  { port: 80, service: 'HTTP', severity: 'info' },
  { port: 110, service: 'POP3', severity: 'low' },
  { port: 111, service: 'RPCbind', severity: 'medium' },
  { port: 135, service: 'MSRPC', severity: 'medium' },
  { port: 139, service: 'NetBIOS', severity: 'high' },
  { port: 143, service: 'IMAP', severity: 'low' },
  { port: 443, service: 'HTTPS', severity: 'info' },
  { port: 445, service: 'SMB', severity: 'high' },
  { port: 993, service: 'IMAPS', severity: 'low' },
  { port: 995, service: 'POP3S', severity: 'low' },
  { port: 1433, service: 'MSSQL', severity: 'medium' },
  { port: 1521, service: 'Oracle', severity: 'medium' },
  { port: 2049, service: 'NFS', severity: 'high' },
  { port: 3000, service: 'Node app', severity: 'low' },
  { port: 3306, service: 'MySQL', severity: 'medium' },
  { port: 3389, service: 'RDP', severity: 'high' },
  { port: 5432, service: 'PostgreSQL', severity: 'medium' },
  { port: 5900, service: 'VNC', severity: 'high' },
  { port: 6379, service: 'Redis', severity: 'high' },
  { port: 8000, service: 'HTTP alt', severity: 'low' },
  { port: 8080, service: 'HTTP proxy/app', severity: 'low' },
  { port: 8443, service: 'HTTPS alt', severity: 'low' },
  { port: 9200, service: 'Elasticsearch', severity: 'medium' },
  { port: 11211, service: 'Memcached', severity: 'high' },
  { port: 27017, service: 'MongoDB', severity: 'medium' },
];

const SUBDOMAIN_WORDS = [
  'www', 'mail', 'api', 'app', 'dev', 'test', 'staging', 'admin', 'portal', 'blog',
  'shop', 'cdn', 'static', 'docs', 'status', 'vpn', 'ftp', 'webmail', 'ns1', 'smtp',
  'imap', 'autodiscover', 'm', 'git',
];

const DISCOVERY_PATHS = [
  '/admin', '/login', '/api', '/api/health', '/api/docs', '/backup', '/config',
  '/config.json', '/debug', '/graphql', '/health', '/metrics', '/phpinfo.php', '/server-info',
  '/swagger', '/swagger.json', '/test', '/uploads', '/wp-admin', '/wp-login.php',
  '/actuator', '/actuator/env', '/console', '/adminer', '/phpmyadmin', '/old',
  '/backup.zip', '/.well-known/change-password',
];

const BANNER_PORTS = [21, 22, 25, 80, 110, 143, 443, 3306, 5432, 6379, 8080, 8443];

const SEVERITY_ORDER = { critical: 0, high: 1, medium: 2, low: 3, info: 4, unknown: 5 };

/**
 * Domains, URLs and IPs from free text or tool arguments, deduplicated, with
 * any path or query dropped. Anything that is not host-shaped is ignored, so a
 * model cannot make the plugins read a local path or run a command.
 */
export function normalizeTargets(input) {
  const raw = Array.isArray(input) ? input : String(input ?? '').split(/[\s,]+/);
  const hosts = [];
  for (const entry of raw) {
    let value = String(entry ?? '').trim();
    if (!value) continue;
    if (/^https?:\/\//i.test(value)) {
      try { value = new URL(value).hostname; } catch { continue; }
    }
    value = value.replace(/^\[|\]$/g, '').toLowerCase().replace(/\.$/, '');
    if (!net.isIP(value)) value = value.replace(/:\d{1,5}$/, '');
    if (!value || value.length > 253) continue;
    if (!net.isIP(value)) {
      // A bare single-label name (an intranet host) or a file name is not a target.
      const hostShaped = value.includes('.') && /^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/.test(value);
      const fileName = /\.(?:js|mjs|cjs|jsx|ts|tsx|json|md|py|sh|txt|log|db|lock|ya?ml|toml|html|css|map|zip|gz|png|jpe?g|svg|pdf)$/i.test(value);
      if (!hostShaped || fileName) continue;
    }
    if (hosts.includes(value)) continue;
    hosts.push(value);
    if (hosts.length >= MAX_TARGETS) break;
  }
  return hosts;
}

function finding(plugin, target, severity, title, evidence, remediation = '') {
  return {
    id: plugin + ':' + target + ':' + title.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 60),
    plugin,
    target,
    severity,
    title,
    evidence,
    remediation,
    source: 'local-plugin',
    verified: true,
  };
}

export function severityKey(value) {
  const key = String(value ?? '').trim().toLowerCase();
  return ['critical', 'high', 'medium', 'low', 'info'].includes(key) ? key : 'unknown';
}

export function severityCounts(findings = []) {
  const counts = {};
  for (const item of findings) {
    const key = severityKey(item?.severity);
    counts[key] = (counts[key] || 0) + 1;
  }
  return counts;
}

/** Worst first, so a long scan never leads with informational notes. */
export function worstFirst(findings = []) {
  return [...findings].sort((a, b) =>
    (SEVERITY_ORDER[severityKey(a?.severity)] ?? 5) - (SEVERITY_ORDER[severityKey(b?.severity)] ?? 5));
}

/** The top findings, small enough to put in a prompt on every platform. */
export function topFindings(findings, limit = 10, evidenceLimit = 400) {
  return worstFirst(findings).slice(0, limit).map((item) => ({
    severity: item.severity,
    plugin: item.plugin,
    target: item.target,
    title: item.title,
    evidence: typeof item.evidence === 'string'
      ? item.evidence.slice(0, evidenceLimit)
      : JSON.stringify(item.evidence ?? '').slice(0, evidenceLimit),
  }));
}

/* ------------------------------------------------------------------ */
/* Network primitives — the only two things that touch the network.    */
/* ------------------------------------------------------------------ */

function tcpOpen(host, port, timeoutMs) {
  return new Promise((resolve) => {
    let settled = false;
    const done = (open) => {
      if (settled) return;
      settled = true;
      try { socket.destroy(); } catch { /* already closed */ }
      resolve(open);
    };
    const socket = new net.Socket();
    socket.setTimeout(timeoutMs);
    socket.once('connect', () => done(true));
    socket.once('timeout', () => done(false));
    socket.once('error', () => done(false));
    try { socket.connect(port, host); }
    catch { done(false); }
  });
}

function readCertificate(host, timeoutMs) {
  return new Promise((resolve) => {
    let settled = false;
    let socket;
    const done = (value) => {
      if (settled) return;
      settled = true;
      try { socket?.destroy(); } catch { /* already closed */ }
      resolve(value);
    };
    const timer = setTimeout(() => done(null), timeoutMs);
    try {
      socket = tls.connect({
        host,
        port: 443,
        servername: net.isIP(host) ? undefined : host,
        rejectUnauthorized: false,
      }, () => {
        clearTimeout(timer);
        const cert = socket.getPeerCertificate();
        done(cert && cert.valid_to ? cert : null);
      });
    } catch {
      clearTimeout(timer);
      resolve(null);
      return;
    }
    socket.once('error', () => { clearTimeout(timer); done(null); });
  });
}

function defaultWhich(name) {
  try {
    const result = spawnSync('which', [name], { encoding: 'utf8', timeout: 1_000, env: process.env });
    return result.status === 0 && Boolean(String(result.stdout || '').trim());
  } catch { return false; }
}

function defaultRunTool(name, args = [], { input = '', timeoutMs = 8_000 } = {}) {
  try {
    const result = spawnSync(name, args, {
      encoding: 'utf8', input, timeout: Math.max(500, Math.min(20_000, timeoutMs)),
      maxBuffer: 256 * 1024, killSignal: 'SIGKILL', env: process.env,
    });
    return { ok: result.status === 0, stdout: String(result.stdout || ''), stderr: String(result.stderr || '') };
  } catch (error) {
    return { ok: false, stdout: '', stderr: String(error?.message || error) };
  }
}

function readBanner(host, port, timeoutMs) {
  return new Promise((resolve) => {
    let settled = false;
    let socket;
    const done = (value) => {
      if (settled) return;
      settled = true;
      try { socket?.destroy(); } catch { /* already closed */ }
      resolve(value);
    };
    try {
      socket = net.connect({ host, port });
      socket.setTimeout(Math.min(Math.max(400, timeoutMs), 2_500));
      socket.once('connect', () => {
        // Some services wait for a client greeting; send a harmless newline.
        try { socket.write('\r\n'); } catch { /* ignore */ }
      });
      let buffer = '';
      socket.on('data', (chunk) => {
        buffer += chunk.toString('utf8');
        if (buffer.length >= 40 || /[\r\n]/.test(buffer)) done(buffer.slice(0, 300));
      });
      socket.once('timeout', () => done(buffer.slice(0, 300) || ''));
      socket.once('end', () => done(buffer.slice(0, 300) || ''));
      socket.once('error', () => done(''));
    } catch { resolve(''); }
  });
}

function probeTlsProtocol(host, port, version, timeoutMs) {
  return new Promise((resolve) => {
    let settled = false;
    let socket;
    const done = (value) => {
      if (settled) return;
      settled = true;
      try { socket?.destroy(); } catch { /* already closed */ }
      resolve(value);
    };
    const timer = setTimeout(() => done(null), Math.min(Math.max(500, timeoutMs), 4_000));
    try {
      socket = tls.connect({
        host, port, servername: net.isIP(host) ? undefined : host,
        rejectUnauthorized: false, minVersion: version, maxVersion: version,
        ciphers: version === 'TLSv1.2' ? 'ALL:@SECLEVEL=0' : undefined,
      }, () => {
        clearTimeout(timer);
        const cipher = socket.getCipher?.();
        done({ version, cipher: cipher?.standardName || cipher?.name || '' });
      });
    } catch { clearTimeout(timer); resolve(null); return; }
    socket.once('error', () => { clearTimeout(timer); done(null); });
  });
}

async function probeTlsCiphers(host, timeoutMs, port = 443) {
  const versions = ['TLSv1', 'TLSv1.1', 'TLSv1.2', 'TLSv1.3'];
  const results = await Promise.all(versions.map(async (version) => ({ version, result: await probeTlsProtocol(host, port, version, timeoutMs) })));
  const protocols = [];
  const ciphers = {};
  for (const { version, result } of results) {
    if (!result) continue;
    protocols.push(version);
    if (result.cipher) ciphers[version] = result.cipher;
  }
  return { protocols, ciphers };
}

/**
 * The plugins' view of the world. Every seam is replaceable, so the tests run
 * the same code paths without touching DNS, sockets or the network.
 */
export function createScanContext(options = {}) {
  const timeoutMs = options.timeoutMs ?? 8_000;
  return {
    timeoutMs,
    fetch: options.fetch ?? proxyFetch,
    resolve: options.resolve ?? ((name, type) => dns.resolve(name, type)),
    connect: options.connect ?? ((host, port) => tcpOpen(host, port, timeoutMs)),
    certificate: options.certificate ?? ((host) => readCertificate(host, timeoutMs)),
    tlsCiphers: options.tlsCiphers ?? ((host) => probeTlsCiphers(host, timeoutMs, options.tlsPort || 443)),
    banner: options.banner ?? ((host, port) => readBanner(host, port, timeoutMs)),
    which: options.which ?? defaultWhich,
    runTool: options.runTool ?? ((name, args, opts) => defaultRunTool(name, args, { ...opts, timeoutMs: opts?.timeoutMs ?? timeoutMs })),
    now: options.now ?? Date.now,
    signal: () => (typeof AbortSignal?.timeout === 'function' ? AbortSignal.timeout(timeoutMs) : undefined),
  };
}

async function toolAvailable(ctx, name) {
  if (typeof ctx?.which !== 'function') return false;
  try { return Boolean(await ctx.which(name)); } catch { return false; }
}

async function runExternal(ctx, name, args, options = {}) {
  if (typeof ctx?.runTool !== 'function') return '';
  try {
    const result = await ctx.runTool(name, args, { timeoutMs: options.timeoutMs ?? ctx.timeoutMs, input: options.input ?? '' });
    if (typeof result === 'string') return result;
    if (result && typeof result.stdout === 'string' && result.ok !== false) return result.stdout;
    return '';
  } catch { return ''; }
}

async function resolveFlat(host, type, ctx) {
  try {
    const answer = await ctx.resolve(host, type);
    if (!Array.isArray(answer)) return [];
    return answer
      .map((entry) => (Array.isArray(entry) ? entry.join('') : typeof entry === 'string' ? entry : JSON.stringify(entry)))
      .filter(Boolean);
  } catch {
    return [];
  }
}

/* ------------------------------------------------------------------ */
/* Plugins                                                             */
/* ------------------------------------------------------------------ */

async function dnsPlugin(host, ctx) {
  if (net.isIP(host)) return [];
  const types = ['A', 'AAAA', 'MX', 'NS', 'TXT'];
  const answers = await Promise.all(types.map(async (type) => [type, await resolveFlat(host, type, ctx)]));
  const records = {};
  for (const [type, values] of answers) {
    if (values.length) records[type] = values.slice(0, 4);
  }
  if (!Object.keys(records).length) {
    return [finding('dns', host, 'high', 'Hostname does not resolve',
      'No A, AAAA, MX, NS or TXT answer for this name.',
      'Check the spelling and that the domain is registered and still delegated.')];
  }
  return [finding('dns', host, 'info', 'DNS records',
    Object.entries(records).map(([type, values]) => type + ': ' + values.join(', ')).join(' | '),
    '')];
}

async function emailPlugin(host, ctx) {
  if (net.isIP(host)) return [];
  const findings = [];
  const txt = await resolveFlat(host, 'TXT', ctx);
  const spf = txt.find((entry) => /^v=spf1\b/i.test(entry));
  if (!spf) {
    findings.push(finding('email', host, 'medium', 'No SPF record',
      'TXT records contain no "v=spf1" entry.',
      'Publish an SPF record listing the hosts allowed to send mail for this domain.'));
  } else if (/\s[+\-]?all\b/i.test(spf) && /\+all/i.test(spf)) {
    findings.push(finding('email', host, 'high', 'SPF allows any sender',
      spf.slice(0, 300),
      'Replace "+all" with "-all" (or "~all") so only listed senders pass SPF.'));
  }
  const dmarcRecords = await resolveFlat('_dmarc.' + host, 'TXT', ctx);
  const dmarc = dmarcRecords.find((entry) => /^v=DMARC1\b/i.test(entry));
  if (!dmarc) {
    findings.push(finding('email', host, 'medium', 'No DMARC record',
      '_dmarc.' + host + ' publishes no v=DMARC1 policy.',
      'Add a DMARC record starting at p=none, then tighten to quarantine/reject.'));
  } else if (/\bp\s*=\s*none\b/i.test(dmarc)) {
    findings.push(finding('email', host, 'low', 'DMARC policy is monitor-only',
      dmarc.slice(0, 300),
      'Move the policy to quarantine or reject once reports look clean.'));
  }
  return findings;
}

async function tlsPlugin(host, ctx) {
  const cert = await ctx.certificate(host);
  if (!cert) {
    return [finding('tls', host, 'medium', 'No TLS certificate on port 443',
      'The TLS handshake to port 443 did not return a certificate.',
      'Serve HTTPS with a valid certificate, or confirm this host is HTTP-only on purpose.')];
  }
  const notAfter = Date.parse(cert.valid_to);
  const days = Number.isFinite(notAfter) ? Math.floor((notAfter - ctx.now()) / 86_400_000) : null;
  const issuer = cert.issuer?.O || cert.issuer?.CN || 'unknown issuer';
  const subject = cert.subject?.CN || host;
  const sans = String(cert.subjectaltname || '').slice(0, 300);
  const findings = [];
  if (days !== null && days < 0) {
    findings.push(finding('tls', host, 'high', 'TLS certificate has expired',
      'Expired ' + cert.valid_to + ' (' + Math.abs(days) + ' days ago); issuer ' + issuer + '.',
      'Renew and deploy the certificate.'));
  } else if (days !== null && days <= 14) {
    findings.push(finding('tls', host, 'medium', 'TLS certificate expires soon',
      'Expires ' + cert.valid_to + ' (' + days + ' day(s)); issuer ' + issuer + '.',
      'Renew before it expires; check auto-renewal is working.'));
  }
  if (String(cert.issuer?.CN || '') === String(cert.subject?.CN || '') && cert.issuer?.CN) {
    findings.push(finding('tls', host, 'medium', 'Self-signed TLS certificate',
      'Issuer and subject are both "' + cert.issuer.CN + '".',
      'Use a publicly trusted certificate, or pin this one deliberately.'));
  }
  findings.push(finding('tls', host, 'info', 'TLS certificate',
    'issuer ' + issuer + '; subject ' + subject + '; valid to ' + cert.valid_to +
      (days !== null ? ' (' + days + ' days)' : '') + (sans ? '; SANs ' + sans : ''),
    ''));
  return findings;
}

function fetchWith(ctx, url, options = {}) {
  return ctx.fetch(url, { redirect: 'follow', signal: ctx.signal(), ...options });
}

async function headersPlugin(host, ctx) {
  let response;
  try { response = await fetchWith(ctx, 'https://' + host + '/'); }
  catch { return []; }
  if (!response) return [];
  const header = (name) => response.headers?.get?.(name) || '';
  const findings = [];
  const missing = [];
  const checks = [
    ['strict-transport-security', 'HSTS'],
    ['content-security-policy', 'Content-Security-Policy'],
    ['x-frame-options', 'X-Frame-Options'],
    ['x-content-type-options', 'X-Content-Type-Options'],
    ['referrer-policy', 'Referrer-Policy'],
    ['permissions-policy', 'Permissions-Policy'],
  ];
  for (const [name, label] of checks) if (!header(name)) missing.push(label);
  const serious = missing.filter((label) => ['HSTS', 'Content-Security-Policy'].includes(label));
  if (missing.length) {
    findings.push(finding('headers', host, serious.length ? 'medium' : 'low',
      'Missing HTTP security headers',
      'Missing: ' + missing.join(', ') + ' (status ' + response.status + ', ' + response.url + ')',
      'Add the missing headers at the edge or reverse proxy; start with HSTS and CSP.'));
  }
  const poweredBy = header('x-powered-by');
  if (poweredBy) {
    findings.push(finding('headers', host, 'low', 'Technology disclosure in headers',
      'X-Powered-By: ' + poweredBy + (header('server') ? '; Server: ' + header('server') : ''),
      'Remove version-revealing headers unless they are required.'));
  }
  // Plain HTTP that serves content instead of redirecting is a downgrade path.
  try {
    const plain = await fetchWith(ctx, 'http://' + host + '/');
    if (plain && plain.status < 400 && String(plain.url || '').startsWith('http:')) {
      findings.push(finding('headers', host, 'medium', 'HTTP is served without redirecting to HTTPS',
        'http://' + host + '/ answered ' + plain.status + ' without an HTTPS redirect.',
        'Redirect all HTTP requests to HTTPS.'));
    }
  } catch { /* no plain HTTP listener is fine */ }
  return findings;
}

async function readSmall(response, limit = 20_000) {
  const length = Number(response.headers?.get?.('content-length'));
  if (Number.isFinite(length) && length > limit) return null;
  const text = await response.text();
  return text.slice(0, limit);
}

async function exposurePlugin(host, ctx) {
  const findings = [];
  const probe = async (path) => {
    try {
      const response = await fetchWith(ctx, 'https://' + host + path);
      if (!response || response.status !== 200) return null;
      return { response, text: await readSmall(response) };
    } catch { return null; }
  };

  const git = await probe('/.git/HEAD');
  if (git?.text && /^ref:\s+\S+/m.test(git.text.trim())) {
    findings.push(finding('exposure', host, 'critical', 'Exposed .git directory',
      '/.git/HEAD is readable: ' + git.text.trim().slice(0, 120),
      'Stop serving the .git directory and rotate anything its history exposed.'));
  }

  const env = await probe('/.env');
  if (env?.text && /^[A-Z0-9_]{2,}=.+/m.test(env.text)) {
    findings.push(finding('exposure', host, 'critical', 'Exposed .env file',
      '/.env is readable and contains KEY=value pairs.',
      'Block dotfiles at the server, rotate every leaked secret, and redeploy.'));
  }

  const status = await probe('/server-status');
  if (status?.text && /Apache Server Status/i.test(status.text)) {
    findings.push(finding('exposure', host, 'medium', 'Apache server-status is public',
      '/server-status returns the Apache status page.',
      'Restrict server-status to localhost.'));
  }

  const securityTxt = await probe('/.well-known/security.txt');
  if (securityTxt?.text && /^Contact:/im.test(securityTxt.text)) {
    findings.push(finding('exposure', host, 'info', 'security.txt is published',
      securityTxt.text.split('\n').slice(0, 3).join(' ').slice(0, 200), ''));
  } else {
    findings.push(finding('exposure', host, 'info', 'No security.txt',
      '/.well-known/security.txt is absent or has no Contact: line.',
      'Publish security.txt so researchers know where to report issues.'));
  }

  const robots = await probe('/robots.txt');
  if (robots?.text) {
    const disallow = robots.text.split('\n').filter((line) => /^\s*disallow:/i.test(line))
      .map((line) => line.trim()).slice(0, 6);
    if (disallow.length) {
      findings.push(finding('exposure', host, 'info', 'robots.txt lists hidden paths',
        disallow.join(' ').slice(0, 300),
        'Treat these paths as known to attackers and make sure they are access-controlled.'));
    }
  }
  return findings;
}

async function portsPlugin(host, ctx) {
  const results = await Promise.all(SERVICE_PORTS.map(async (entry) => {
    const open = await ctx.connect(host, entry.port);
    return open ? entry : null;
  }));
  return results.filter(Boolean).map((entry) => finding('ports', host, entry.severity,
    'Port ' + entry.port + ' (' + entry.service + ') accepts connections',
    host + ':' + entry.port + ' completed a TCP handshake.',
    entry.severity === 'info'
      ? 'Expected for a server; confirm it is restricted to the networks that need it.'
      : 'Confirm this service must be reachable from the internet; otherwise firewall it or bind it to localhost.'));
}

async function subdomainsPlugin(host, ctx) {
  if (net.isIP(host)) return [];
  const found = new Map();
  const add = (name, ips = []) => {
    const clean = String(name || '').trim().toLowerCase().replace(/\.$/, '');
    if (!clean || clean === host || !(clean.endsWith('.' + host) || clean === host)) return;
    if (!/^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/.test(clean)) return;
    if (!found.has(clean)) found.set(clean, []);
    for (const ip of ips) if (ip && !found.get(clean).includes(ip)) found.get(clean).push(ip);
  };
  let usedTool = '';
  if (await toolAvailable(ctx, 'subfinder')) {
    const out = await runExternal(ctx, 'subfinder', ['-d', host, '-silent', '-timeout', '5', '-max-time', '8'], { timeoutMs: Math.min(ctx.timeoutMs, 8_000) });
    for (const line of String(out).split(/\r?\n/)) {
      const name = line.trim().split(/\s+/)[0];
      if (name) add(name, ['subfinder']);
    }
    if (found.size) usedTool = 'subfinder';
  }
  if (!found.size) {
    const names = SUBDOMAIN_WORDS.map((word) => word + '.' + host);
    const answers = await Promise.all(names.map(async (name) => [name, await resolveFlat(name, 'A', ctx)]));
    for (const [name, ips] of answers) if (ips.length) add(name, ips.slice(0, 4));
  }
  if (!found.size) return [];
  return [...found.entries()].slice(0, 20).map(([name, ips]) => finding('subdomains', host, 'info',
    'Subdomain found: ' + name,
    name + ' -> ' + (ips.length ? ips.join(', ') : 'resolved (no address recorded)') + (usedTool ? ' (source: ' + usedTool + ')' : ' (DNS wordlist)'),
    'Confirm this host should be public and has the same TLS and security headers as the main site.'));
}

async function pathsPlugin(host, ctx) {
  const hits = new Map();
  const addHit = (path, status, size = null, note = '') => {
    let clean = String(path || '').trim();
    if (/^https?:\/\//i.test(clean)) { try { clean = new URL(clean).pathname; } catch { return; } }
    if (!clean.startsWith('/') || clean === '/' || clean.length > 120) return;
    if (!hits.has(clean)) hits.set(clean, { path: clean, status, size, note });
  };
  let usedTool = '';
  if (await toolAvailable(ctx, 'ffuf')) {
    const out = await runExternal(ctx, 'ffuf', [
      '-u', 'https://' + host + '/FUZZ', '-w', '-', '-s', '-timeout', '3',
      '-mc', '200,204,301,302,307,308,401,403,500',
    ], { input: DISCOVERY_PATHS.join('\n') + '\n', timeoutMs: Math.min(ctx.timeoutMs, 8_000) });
    for (const line of String(out).split(/\r?\n/)) {
      const match = /https?:\/\/\S+|(?:^|\s)(\/[^\s]+)/.exec(line);
      if (match) addHit(match[1] || match[0], null, null, 'ffuf');
    }
    if (hits.size) usedTool = 'ffuf';
  }
  if (!hits.size) {
    const probes = await Promise.all(DISCOVERY_PATHS.map(async (path) => {
      try {
        const response = await fetchWith(ctx, 'https://' + host + path);
        if (!response) return null;
        const status = Number(response.status) || 0;
        if (!((status >= 200 && status < 400) || status === 401 || status === 403 || status === 500)) return null;
        let size = null;
        let note = '';
        try {
          const text = await readSmall(response, 20_000);
          if (typeof text === 'string') {
            size = text.length;
            if (/<title>\s*Index of \//i.test(text)) note = 'directory listing';
          }
        } catch { /* body read is optional */ }
        return { path, status, size, note };
      } catch { return null; }
    }));
    for (const probe of probes) if (probe) addHit(probe.path, probe.status, probe.size, probe.note);
  }
  const sensitive = /(?:admin|backup|config|debug|env|console|phpmyadmin|adminer|swagger|actuator|server-info|phpinfo|old|uploads|test)/i;
  return [...hits.values()].slice(0, 25).map((hit) => {
    const severity = hit.status === 500 || sensitive.test(hit.path) ? 'medium' : 'info';
    const bits = [];
    if (hit.status) bits.push('answered ' + hit.status);
    if (hit.size !== null && hit.size !== undefined) bits.push(hit.size + ' bytes');
    if (hit.note) bits.push(hit.note);
    return finding('paths', host, severity,
      'Path found: ' + hit.path,
      'https://' + host + hit.path + (bits.length ? ' -> ' + bits.join(', ') : '') + (usedTool ? ' (source: ' + usedTool + ')' : ''),
      severity === 'info'
        ? 'Confirm this endpoint is meant to be public.'
        : 'Restrict this path or remove debug/backup content from the public web root.');
  });
}

async function methodsPlugin(host, ctx) {
  const advertised = new Set();
  const observed = new Map();
  let sawAllow = false;
  const addAllow = (value) => {
    for (const part of String(value || '').split(/[,\s]+/)) {
      const method = part.trim().toUpperCase();
      if (/^[A-Z]{3,8}$/.test(method)) { advertised.add(method); sawAllow = true; }
    }
  };
  let usedTool = '';
  if (await toolAvailable(ctx, 'curl')) {
    const out = await runExternal(ctx, 'curl', ['-sS', '-i', '-X', 'OPTIONS', '--max-time', '4', 'https://' + host + '/'], { timeoutMs: Math.min(ctx.timeoutMs, 5_000) });
    const text = String(out || '');
    if (text) {
      const status = Number((/^HTTP\/\S+\s+(\d{3})/im.exec(text) || [])[1]) || null;
      const allow = (/^Allow:\s*(.+)$/im.exec(text) || [])[1] || '';
      if (status) observed.set('OPTIONS', status);
      addAllow(allow);
      if (status) usedTool = 'curl';
    }
  }
  if (!observed.size && !advertised.size) {
    const probe = async (method) => {
      try {
        const response = await fetchWith(ctx, 'https://' + host + '/', { method });
        if (!response) return;
        const status = Number(response.status) || 0;
        if (!status) return;
        observed.set(method, status);
        addAllow(response.headers?.get?.('allow') || '');
      } catch { /* method may be rejected by fetch or the server */ }
    };
    await Promise.all(['OPTIONS', 'HEAD', 'GET', 'TRACE'].map(probe));
  }
  if (!advertised.size && ![...observed.values()].some((status) => status !== 404 && status !== 405)) return [];
  // A fixture/server that ignores the method and answers every verb the same
  // way does not tell us which methods are allowed.
  if (!sawAllow && observed.size > 1 && new Set(observed.values()).size === 1) return [];
  const findings = [];
  const methodsText = [];
  for (const method of ['OPTIONS', 'HEAD', 'GET', 'TRACE']) if (observed.has(method)) methodsText.push(method + '(' + observed.get(method) + ')');
  const allowText = [...advertised].sort().join(', ');
  const evidence = 'observed: ' + (methodsText.join(', ') || 'none') + (allowText ? '; Allow: ' + allowText : '') + (usedTool ? ' (source: ' + usedTool + ')' : '');
  const traceObserved = advertised.has('TRACE') || (observed.get('TRACE') >= 200 && observed.get('TRACE') < 300);
  if (traceObserved) {
    findings.push(finding('methods', host, 'medium', 'TRACE method is enabled', evidence,
      'Disable TRACE at the web server unless a specific diagnostic need exists.'));
  }
  const writeMethods = ['PUT', 'DELETE', 'PATCH'].filter((method) => advertised.has(method));
  if (writeMethods.length) {
    findings.push(finding('methods', host, 'medium', 'Write HTTP methods are advertised', evidence,
      'Restrict ' + writeMethods.join(', ') + ' to authenticated routes and reject them on static content.'));
  }
  findings.push(finding('methods', host, 'info', 'HTTP methods', evidence,
    'Confirm only the methods the site needs are enabled and TRACE is disabled.'));
  return findings;
}

function normalizeTlsProbe(raw) {
  if (!raw) return { protocols: [], ciphers: {} };
  const protocols = Array.isArray(raw.protocols)
    ? raw.protocols.map((value) => String(value).trim()).filter(Boolean)
    : raw.protocols && typeof raw.protocols === 'object'
      ? Object.entries(raw.protocols).filter(([, value]) => Boolean(value)).map(([key]) => key)
      : [];
  const ciphers = {};
  if (raw.ciphers && typeof raw.ciphers === 'object' && !Array.isArray(raw.ciphers)) {
    for (const [key, value] of Object.entries(raw.ciphers)) if (value) ciphers[key] = value;
  } else if (Array.isArray(raw.ciphers)) {
    for (const value of raw.ciphers) if (value) ciphers['default'] = ciphers.default ? ciphers.default + ', ' + value : String(value);
  }
  return { protocols: [...new Set(protocols)], ciphers };
}

async function tlsCiphersPlugin(host, ctx) {
  let raw = null;
  let usedTool = '';
  if (await toolAvailable(ctx, 'openssl')) {
    const protocols = [];
    const ciphers = {};
    for (const [flag, label] of [['-tls1', 'TLSv1'], ['-tls1_1', 'TLSv1.1'], ['-tls1_2', 'TLSv1.2'], ['-tls1_3', 'TLSv1.3']]) {
      const out = await runExternal(ctx, 'openssl', ['s_client', '-connect', host + ':443', '-servername', host, flag, '-brief'], { timeoutMs: Math.min(ctx.timeoutMs, 4_000) });
      const text = String(out || '');
      if (!text || /handshake failure|alert|no protocols available|Connection refused|errno|connect:|unable to connect/i.test(text)) continue;
      const protocol = (/(?:Protocol version|Protocol):\s*(\S+)/i.exec(text) || [])[1] || label;
      const cipher = (/(?:Ciphersuite|Cipher):\s*(\S+)/i.exec(text) || [])[1] || '';
      protocols.push(protocol);
      if (cipher) ciphers[protocol] = cipher;
    }
    if (protocols.length) { raw = { protocols, ciphers }; usedTool = 'openssl'; }
  }
  if (!raw && typeof ctx.tlsCiphers === 'function') {
    try { raw = await ctx.tlsCiphers(host); } catch { raw = null; }
  }
  const probe = normalizeTlsProbe(raw);
  if (!probe.protocols.length && !Object.keys(probe.ciphers).length) return [];
  const findings = [];
  const cipherList = [...new Set(Object.values(probe.ciphers).flatMap((value) => String(value).split(/,\s*/)).filter(Boolean))];
  const evidence = 'protocols: ' + (probe.protocols.join(', ') || 'none')
    + (cipherList.length ? '; ciphers: ' + cipherList.join(', ') : '')
    + (usedTool ? ' (source: ' + usedTool + ')' : '');
  findings.push(finding('tls-ciphers', host, 'info', 'TLS protocols and ciphers', evidence, ''));
  const legacy = probe.protocols.filter((value) => /^TLSv1(?:\.0|\.1)?$/i.test(value) || /^TLSv1$/i.test(value));
  if (legacy.length) {
    findings.push(finding('tls-ciphers', host, 'medium', 'Legacy TLS protocol enabled', evidence,
      'Disable ' + legacy.join(', ') + ' and require TLS 1.2 or newer.'));
  }
  const weak = cipherList.filter((name) => /(?:^|_)(?:RC4|3DES|DES|EXP|EXPORT|NULL|ANON|MD5)(?:_|$)|RC4|3DES|EXPORT|NULL/i.test(name));
  if (weak.length) {
    findings.push(finding('tls-ciphers', host, 'medium', 'Weak TLS cipher offered', 'ciphers: ' + weak.join(', '),
      'Remove RC4, 3DES, EXPORT, NULL and anonymous cipher suites.'));
  }
  return findings;
}

async function bannersPlugin(host, ctx) {
  if (typeof ctx.banner !== 'function' && !(await toolAvailable(ctx, 'nc'))) return [];
  const ports = Array.isArray(ctx.bannerPorts) ? ctx.bannerPorts : BANNER_PORTS;
  const netcat = await toolAvailable(ctx, 'nc');
  const results = await Promise.all(ports.map(async (port) => {
    let raw = '';
    const portNumber = Number(port);
    if (!Number.isInteger(portNumber) || portNumber < 1 || portNumber > 65535) return null;
    if (netcat) {
      raw = await runExternal(ctx, 'nc', ['-w', '2', host, String(portNumber)], { timeoutMs: Math.min(ctx.timeoutMs, 2_500) });
    }
    if (!String(raw || '').trim() && typeof ctx.banner === 'function') {
      try { raw = String(await ctx.banner(host, portNumber) || ''); } catch { raw = ''; }
    }
    const banner = String(raw || '').replace(/[\x00-\x08\x0b-\x1f\x7f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 180);
    return banner ? { port: portNumber, banner, source: netcat && raw ? 'nc' : 'node' } : null;
  }));
  return results.filter(Boolean).slice(0, 15).map(({ port, banner, source }) => {
    const disclosure = /(?:\d+\.\d+|OpenSSH|nginx|Apache|vsftpd|ProFTPD|MySQL|MariaDB|Redis|Postfix|Exim|Microsoft|IIS|Dropbear)/i.test(banner);
    return finding('banners', host, disclosure ? 'low' : 'info',
      'Service banner on port ' + port,
      host + ':' + port + ' -> ' + banner + ' (source: ' + source + ')',
      disclosure
        ? 'Hide or genericise version banners where the service allows it; keep the service patched.'
        : 'Confirm this service should be reachable from the Internet.');
  });
}

const PLUGIN_RUNNERS = {
  dns: dnsPlugin,
  email: emailPlugin,
  tls: tlsPlugin,
  headers: headersPlugin,
  exposure: exposurePlugin,
  ports: portsPlugin,
  subdomains: subdomainsPlugin,
  paths: pathsPlugin,
  methods: methodsPlugin,
  'tls-ciphers': tlsCiphersPlugin,
  banners: bannersPlugin,
};

const PLUGIN_ALIASES = new Map([
  ['subdomain', 'subdomains'], ['subdomain-enum', 'subdomains'], ['subdomain_enumeration', 'subdomains'], ['subdomain-enumeration', 'subdomains'],
  ['path', 'paths'], ['path-discovery', 'paths'], ['path_discovery', 'paths'], ['content-discovery', 'paths'],
  ['http-methods', 'methods'], ['http_methods', 'methods'], ['method', 'methods'],
  ['tls-ciphers', 'tls-ciphers'], ['tls_ciphers', 'tls-ciphers'], ['ciphers', 'tls-ciphers'], ['tls-protocols', 'tls-ciphers'], ['ssl', 'tls-ciphers'],
  ['banner', 'banners'], ['banner-grabbing', 'banners'], ['banner_grabbing', 'banners'],
  ['port-scan', 'ports'], ['port_scan', 'ports'], ['ports-wide', 'ports'], ['ports_wide', 'ports'],
]);

function selectPlugins(requested) {
  const ids = Array.isArray(requested)
    ? requested.map((id) => { const key = String(id).trim().toLowerCase(); return PLUGIN_ALIASES.get(key) || key; }).filter(Boolean)
    : [];
  const chosen = ids.length ? LOCAL_PLUGIN_IDS.filter((id) => ids.includes(id)) : LOCAL_PLUGIN_IDS;
  return (chosen.length ? chosen : LOCAL_PLUGIN_IDS).map((id) => ({ id, run: PLUGIN_RUNNERS[id] }));
}

/**
 * Run the built-in plugins against every target. Returns the same shape the
 * ReconAnything API uses (run/progress/executive_summary/findings), so the
 * existing scan_status and findings code paths serve a local run unchanged.
 */
export async function runLocalScan(targets, options = {}) {
  const hosts = normalizeTargets(targets);
  if (!hosts.length) return null;
  const scanMode = options.mode === 'active' ? 'active' : 'passive';
  if (isUntrackable() && !options.ctx) {
    // Built-in plugins resolve DNS and open sockets from this device:
    // the target would see the real source IP. Fail closed in
    // untrackable mode instead of leaking it.
    const started = new Date();
    return {
      ok: true, source: 'local-plugins',
      run: { id: 'local-untrackable', status: 'finished', mode: scanMode, targets: hosts.join(' '), plugins: [], started_at: started.toISOString(), finished_at: started.toISOString() },
      progress: { percent: 100 },
      executive_summary: 'Untrackable mode: built-in recon plugins were not run, because they resolve DNS and connect from this device and the target would see the real source IP. Use a ReconAnything backend reachable through the proxy, or /untrackable off to scan locally.',
      findings: [],
      errors: [{ plugin: 'untrackable', target: hosts.join(' '), error: 'local plugins blocked in untrackable mode (direct DNS/socket leak)' }],
    };
  }
  const ctx = options.ctx ?? createScanContext(options);
  const plugins = selectPlugins(options.plugins);
  const findings = [];
  const errors = [];
  for (const host of hosts) {
    for (const plugin of plugins) {
      try {
        const result = await plugin.run(host, ctx);
        if (Array.isArray(result)) findings.push(...result.slice(0, MAX_FINDINGS));
      } catch (error) {
        errors.push({ plugin: plugin.id, target: host, error: String(error?.message || error).slice(0, 200) });
      }
    }
  }
  if (findings.length > MAX_FINDINGS) findings.length = MAX_FINDINGS;
  const started = new Date(ctx.now());
  const counts = severityCounts(findings);
  const id = 'local-' + started.getTime().toString(36) + Math.random().toString(36).slice(2, 7);
  return {
    ok: true,
    source: 'local-plugins',
    run: {
      id,
      status: 'finished',
      mode: scanMode,
      targets: hosts.join(' '),
      plugins: plugins.map((plugin) => plugin.id),
      started_at: started.toISOString(),
      finished_at: new Date(ctx.now()).toISOString(),
    },
    progress: { percent: 100 },
    executive_summary: findings.length
      ? findings.length + ' finding(s) from ' + plugins.length + ' built-in plugin(s) on ' + hosts.join(', ') +
        ' (' + Object.entries(counts).map(([key, count]) => key + ': ' + count).join(', ') + ').'
      : 'No findings from ' + plugins.length + ' built-in plugin(s) on ' + hosts.join(', ') + '.',
    findings,
    errors,
  };
}
