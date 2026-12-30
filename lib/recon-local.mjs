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
    description: 'Connect check for FTP, SSH, Telnet, SMB, RDP, MySQL, PostgreSQL, Redis and MongoDB.',
  },
];

export const LOCAL_PLUGIN_IDS = LOCAL_PLUGINS.map((plugin) => plugin.id);

const MAX_TARGETS = 5;
const MAX_FINDINGS = 200;

/** Ports worth a TCP connect check; web ports are covered by the header plugin. */
const SERVICE_PORTS = [
  { port: 21, service: 'FTP', severity: 'medium' },
  { port: 22, service: 'SSH', severity: 'info' },
  { port: 23, service: 'Telnet', severity: 'high' },
  { port: 25, service: 'SMTP', severity: 'low' },
  { port: 445, service: 'SMB', severity: 'high' },
  { port: 3306, service: 'MySQL', severity: 'medium' },
  { port: 3389, service: 'RDP', severity: 'high' },
  { port: 5432, service: 'PostgreSQL', severity: 'medium' },
  { port: 6379, service: 'Redis', severity: 'high' },
  { port: 27017, service: 'MongoDB', severity: 'medium' },
];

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
    now: options.now ?? Date.now,
    signal: () => (typeof AbortSignal?.timeout === 'function' ? AbortSignal.timeout(timeoutMs) : undefined),
  };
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

const PLUGIN_RUNNERS = {
  dns: dnsPlugin,
  email: emailPlugin,
  tls: tlsPlugin,
  headers: headersPlugin,
  exposure: exposurePlugin,
  ports: portsPlugin,
};

function selectPlugins(requested) {
  const ids = Array.isArray(requested)
    ? requested.map((id) => String(id).trim().toLowerCase()).filter(Boolean)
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
  if (isUntrackable() && !options.ctx) {
    // Built-in plugins resolve DNS and open sockets from this device:
    // the target would see the real source IP. Fail closed in
    // untrackable mode instead of leaking it.
    const started = new Date();
    return {
      ok: true, source: 'local-plugins',
      run: { id: 'local-untrackable', status: 'finished', mode: 'passive', targets: hosts.join(' '), plugins: [], started_at: started.toISOString(), finished_at: started.toISOString() },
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
  const started = new Date(ctx.now());
  const counts = severityCounts(findings);
  const id = 'local-' + started.getTime().toString(36) + Math.random().toString(36).slice(2, 7);
  return {
    ok: true,
    source: 'local-plugins',
    run: {
      id,
      status: 'finished',
      mode: 'passive',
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
