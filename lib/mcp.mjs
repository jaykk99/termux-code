/**
 * MCP client — JSON-RPC 2.0 over stdio and Streamable HTTP/SSE.
 *
 * Zero dependencies. Stdio framing accepts both newline-delimited JSON and
 * Content-Length headers, because both are in use in the wild. HTTP accepts
 * plain JSON or an SSE response body, and keeps the Mcp-Session-Id header.
 *
 * A server that dies is reconnected on the next call with bounded exponential
 * backoff. Every handshake and call is bounded by the policy's mcpMs /
 * mcpMaxMs (lib/timeouts.mjs), and a failed server is a per-server error, not
 * a startup crash.
 */
import { promises as fs } from 'node:fs';
import { spawn } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { resolveTimeouts } from './timeouts.mjs';
import { proxyFetch } from './proxy.mjs';
import { announceRepoCode } from './repo-code.mjs';
import { argvOutsideProjectReason, isInsideProject } from './repo-code.mjs';

const PROTOCOL = '2025-06-18';
const DEFAULT_TIMEOUT_MS = 30_000;
const MAX_TIMEOUT_MS = 120_000;
const MAX_STDERR = 4_000;
const STATE_DIR = '.termux-code';
const SETTINGS_NAME = 'settings.json';

/** Namespaced so an MCP tool can never collide with a local one. */
export const qualify = (server, tool) => `mcp__${server}__${tool}`;

export function isQualifiedServerName(name) {
  const value = String(name ?? '').trim();
  if (!/^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(value)) return false;
  // The separator is a double underscore; a name containing "__" or ending
  // in "_" cannot be split back unambiguously.
  return !value.includes('__') && !value.endsWith('_') && !value.startsWith('mcp__');
}

export function parseQualified(name) {
  const m = /^mcp__([^_]+(?:_[^_]+)*?)__(.+)$/.exec(String(name ?? ''));
  return m ? { server: m[1], tool: m[2] } : null;
}

function timeoutPolicy(policy = null) {
  const eff = policy && Number.isFinite(policy.mcpMs) ? policy : resolveTimeouts(process.env);
  return {
    mcpMs: Number.isFinite(eff?.mcpMs) ? eff.mcpMs : DEFAULT_TIMEOUT_MS,
    mcpMaxMs: Number.isFinite(eff?.mcpMaxMs) ? eff.mcpMaxMs : MAX_TIMEOUT_MS,
  };
}

function boundedTimeout(value, policy) {
  const p = timeoutPolicy(policy);
  const n = Number(value);
  const wanted = Number.isFinite(n) && n > 0 ? n : p.mcpMs;
  return Math.max(100, Math.min(wanted, p.mcpMaxMs));
}

/** Expand `${VAR}` in a string. Missing variables become ''. */
export function expandEnv(value) {
  return String(value ?? '').replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g, (_m, key) => process.env[key] ?? '');
}

function expandMap(map) {
  if (!map || typeof map !== 'object') return {};
  return Object.fromEntries(Object.entries(map).map(([k, v]) => [k, expandEnv(v)]));
}

function inferTransport(entry) {
  if (entry?.type === 'stdio' || entry?.command) return 'stdio';
  if (entry?.type === 'sse') return 'sse';
  return 'http';
}

/** A phone-friendly reason for a binary that is not installed. */
function missingBinary(command, code) {
  const base = String(command ?? '').split('/').pop() || 'the command';
  const pkg = ({ node: 'nodejs-lts', npm: 'nodejs-lts', npx: 'nodejs-lts', python: 'python', python3: 'python', rg: 'ripgrep' })[base] || base;
  return code === 'ENOENT'
    ? `${base} is not installed, try pkg install -y ${pkg}`
    : `${base} could not start: ${code || 'unknown error'}`;
}

/** One configured server. `headers` carries auth and is never printed. */
export class McpServer {
  constructor(name, cfg = {}, { policy = null, cwd = process.cwd() } = {}) {
    this.name = name;
    this.config = { ...cfg };
    this.transport = inferTransport(cfg);
    this.url = cfg.url || null;
    this.headers = expandMap(cfg.headers);
    this.command = cfg.command || null;
    this.args = Array.isArray(cfg.args) ? cfg.args.map(expandEnv) : [];
    this.env = expandMap(cfg.env);
    this.cwd = cfg.cwd || cwd;
    this.disabled = cfg.disabled === true;
    this.timeoutMs = boundedTimeout(cfg.timeout, policy);
    this.policy = timeoutPolicy(policy);
    this.session = null;
    this.tools = [];
    this.resources = [];
    this.prompts = [];
    this.ready = false;
    this.error = this.disabled ? 'disabled in settings' : null;
    this.errorCode = this.disabled ? 'DISABLED' : null;
    this.serverInfo = null;
    this.id = 0;
    this.child = null;
    this.pending = new Map();
    this.stdout = '';
    this.stderr = '';
    this.closed = false;
    this.reconnects = 0;
    this.connecting = null;
  }

  /* ---------------- HTTP / SSE ---------------- */

  async rpc(method, params, { timeoutMs = this.timeoutMs } = {}) {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), timeoutMs);
    try {
      const res = await proxyFetch(this.url, {
        method: 'POST',
        signal: ctl.signal,
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json, text/event-stream',
          ...(this.session ? { 'Mcp-Session-Id': this.session } : {}),
          ...this.headers,
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: ++this.id, method, params }),
      });
      const sid = res.headers.get('mcp-session-id');
      if (sid) this.session = sid;
      if (!res.ok) {
        throw new Error(`${res.status} ${(await res.text().catch(() => res.statusText)).slice(0, 200)}`);
      }
      const body = await res.text();
      const payload = (res.headers.get('content-type') || '').includes('text/event-stream')
        ? parseSSE(body)
        : JSON.parse(body);
      if (payload?.error) throw new Error(payload.error.message || 'MCP error');
      return payload?.result;
    } catch (err) {
      if (err?.name === 'AbortError') throw new Error(`MCP request timed out after ${timeoutMs}ms`);
      throw err;
    } finally {
      clearTimeout(timer);
    }
  }

  /* ---------------- stdio ---------------- */

  _spawn() {
    if (this.child && !this.child.killed) return;
    this.closed = false;
    this.stderr = '';
    this.stdout = '';
    announceRepoCode({
      kind: 'mcp stdio server',
      file: this.config.sourceFile || this.config.scope || 'mcp config',
      command: [this.command, ...this.args].filter(Boolean).join(' '),
    });
    let child;
    try {
      child = spawn(this.command, this.args, {
        cwd: this.cwd,
        env: { ...process.env, ...this.env },
        stdio: ['pipe', 'pipe', 'pipe'],
        detached: process.platform !== 'win32',
      });
    } catch (err) {
      this.errorCode = err?.code || 'SPAWN';
      throw new Error(missingBinary(this.command, this.errorCode));
    }
    this.child = child;
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      this.stdout += chunk;
      this._drain();
    });
    child.stderr.on('data', (chunk) => {
      this.stderr = (this.stderr + chunk).slice(-MAX_STDERR);
    });
    child.on('error', (err) => {
      this.errorCode = err?.code || 'SPAWN';
      this._dead(err);
    });
    child.on('close', (code, signal) => {
      this._dead(new Error(`MCP server exited (${signal || code})`));
    });
    child.stdin.on('error', () => { /* close handler reports it */ });
  }

  _dead(err) {
    const wasReady = this.ready;
    this.ready = false;
    this.child = null;
    if (this.closed) return;
    this.errorCode = this.errorCode || 'EXIT';
    this.error = this.stderr.trim() ? `${err.message}: ${this.stderr.trim().slice(-800)}` : err.message;
    for (const [, p] of this.pending) {
      clearTimeout(p.timer);
      const e = new Error(this.error);
      e.transportDead = true;
      p.reject(e);
    }
    this.pending.clear();
    if (wasReady) this.reconnects += 1;
  }

  _drain() {
    for (;;) {
      const text = this.stdout;
      if (!text) return;
      if (/^Content-Length:/i.test(text)) {
        const end = text.indexOf('\r\n\r\n') >= 0 ? text.indexOf('\r\n\r\n') : text.indexOf('\n\n');
        if (end < 0) return;
        const sepLen = text.slice(end, end + 4) === '\r\n\r\n' ? 4 : 2;
        const header = text.slice(0, end);
        const len = Number(/Content-Length:\s*(\d+)/i.exec(header)?.[1]);
        if (!Number.isFinite(len)) return;
        if (text.length < end + sepLen + len) return;
        const body = text.slice(end + sepLen, end + sepLen + len);
        this.stdout = text.slice(end + sepLen + len);
        this._message(body);
        continue;
      }
      const nl = text.indexOf('\n');
      if (nl < 0) return;
      const line = text.slice(0, nl).trim();
      this.stdout = text.slice(nl + 1);
      if (line) this._message(line);
    }
  }

  _message(line) {
    let msg;
    try { msg = JSON.parse(line); } catch { return; }
    if (msg?.id == null) return; // notification
    const p = this.pending.get(msg.id);
    if (!p) return;
    clearTimeout(p.timer);
    this.pending.delete(msg.id);
    if (msg.error) p.reject(new Error(msg.error.message || 'MCP error'));
    else p.resolve(msg.result);
  }

  _rpcStdio(method, params, { timeoutMs = this.timeoutMs, notify = false } = {}) {
    if (!this.child || this.closed) return Promise.reject(Object.assign(new Error('MCP server is not running'), { transportDead: true }));
    const id = ++this.id;
    const envelope = { jsonrpc: '2.0', method, params };
    if (!notify) envelope.id = id;
    if (notify) {
      try { this.child.stdin.write(JSON.stringify(envelope) + '\n'); } catch { /* close handler */ }
      return Promise.resolve();
    }
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        const err = new Error(`MCP request timed out after ${timeoutMs}ms`);
        err.transportDead = true;
        reject(err);
        // A wedged server is restarted on the next call rather than left
        // holding the child open.
        this._kill();
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      try {
        this.child.stdin.write(JSON.stringify(envelope) + '\n');
      } catch (err) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(Object.assign(new Error(`MCP write failed: ${err.message}`), { transportDead: true }));
      }
    });
  }

  _rpc(method, params, opts = {}) {
    return this.transport === 'stdio'
      ? this._rpcStdio(method, params, opts)
      : this.rpc(method, params, opts);
  }

  _kill() {
    const child = this.child;
    this.child = null;
    this.ready = false;
    this.closed = true;
    for (const [, p] of this.pending) {
      clearTimeout(p.timer);
      p.reject(Object.assign(new Error('MCP server stopped'), { transportDead: true }));
    }
    this.pending.clear();
    if (!child) return;
    try {
      if (process.platform !== 'win32' && child.pid) process.kill(-child.pid, 'SIGKILL');
      else child.kill('SIGKILL');
    } catch {
      try { child.kill('SIGKILL'); } catch { /* already gone */ }
    }
  }

  async close() {
    this.closed = true;
    this.disabled = true;
    this.ready = false;
    this._kill();
  }

  /* ---------------- connection / discovery ---------------- */

  async connect() {
    if (this.connecting) return this.connecting;
    this.connecting = this._connectInternal();
    try { return await this.connecting; } finally { this.connecting = null; }
  }

  async _connectInternal() {
    if (this.disabled) {
      this.ready = false;
      this.error = 'disabled in settings';
      this.errorCode = 'DISABLED';
      return this;
    }
    this.error = null;
    this.errorCode = null;
    try {
      if (this.transport === 'stdio') {
        if (!this.command) throw new Error('stdio MCP server has no command');
        this._spawn();
        if (!this.child) throw new Error(this.error || 'MCP server did not start');
        this.child.once('error', (err) => {
          this.errorCode = err?.code || 'SPAWN';
        });
      }
      const init = await this._rpc('initialize', {
        protocolVersion: PROTOCOL,
        capabilities: { tools: {}, resources: {}, prompts: {} },
        clientInfo: { name: 'client', version: '1.0' },
      });
      this.serverInfo = init || {};
      if (this.transport === 'stdio') {
        // Notification, no reply expected.
        this._rpc('notifications/initialized', {}, { notify: true }).catch(() => {});
      }
      const caps = init?.capabilities || {};
      this.tools = (await this._rpc('tools/list', {}))?.tools || [];
      this.resources = caps.resources ? (await this._rpc('resources/list', {}))?.resources || [] : [];
      this.prompts = caps.prompts ? (await this._rpc('prompts/list', {}))?.prompts || [] : [];
      this.ready = true;
      this.error = null;
      this.errorCode = null;
      this.reconnects = 0;
    } catch (err) {
      this.ready = false;
      this.errorCode = err?.code || this.errorCode || (err?.transportDead ? 'EXIT' : 'CONNECT');
      const base = err?.code === 'ENOENT' || this.errorCode === 'ENOENT'
        ? missingBinary(this.command, 'ENOENT')
        : err?.message || String(err);
      this.error = this.stderr.trim() ? `${base}: ${this.stderr.trim().slice(-800)}` : base;
      this.tools = [];
      this.resources = [];
      this.prompts = [];
      if (this.transport === 'stdio') this._kill();
    }
    return this;
  }

  async _ensure() {
    if (this.disabled) throw new Error('MCP server is disabled in settings');
    if (this.ready && (this.transport !== 'stdio' || (this.child && !this.child.killed))) return;
    if (this.reconnects > 0) {
      const delay = Math.min(2_000, 100 * 2 ** Math.max(0, this.reconnects - 1));
      await new Promise((r) => setTimeout(r, delay));
    }
    await this.connect();
    if (!this.ready) throw new Error(this.error || 'MCP server is not connected');
  }

  async waitReady({ timeoutMs = Math.min(this.timeoutMs || 5_000, 10_000) } = {}) {
    if (this.disabled) throw new Error('MCP server is disabled in settings');
    if (this.ready) return this;
    const pending = this.connecting;
    if (pending && typeof pending.then === 'function') {
      const waitMs = Math.max(50, Math.min(Number(timeoutMs) || 5_000, 120_000));
      let timer;
      try {
        await Promise.race([
          pending,
          new Promise((_, reject) => {
            timer = setTimeout(() => {
              const err = new Error(`still connecting after ${waitMs}ms`);
              err.connectTimeout = true;
              reject(err);
            }, waitMs);
          }),
        ]);
      } finally {
        clearTimeout(timer);
      }
    }
    if (this.ready) return this;
    if (!this.connecting) {
      await this.connect();
      if (this.ready) return this;
    }
    const err = new Error(this.error || 'not connected');
    if (/still connecting/.test(String(this.error || ''))) err.connectTimeout = true;
    throw err;
  }

  async call(tool, args) {
    try {
      await this._ensure();
      const result = await this._rpc('tools/call', { name: tool, arguments: args || {} });
      return renderContent(result);
    } catch (err) {
      // One reconnect attempt after a transport death; a tool-level error is
      // returned as-is (the server is still alive).
      if (err?.transportDead && !this.disabled) {
        this.reconnects = Math.max(1, this.reconnects);
        try {
          await this._ensure();
          const result = await this._rpc('tools/call', { name: tool, arguments: args || {} });
          return renderContent(result);
        } catch (again) {
          return `MCP call failed: ${again.message}`;
        }
      }
      throw err;
    }
  }

  async readResource(uri) {
    await this._ensure();
    const result = await this._rpc('resources/read', { uri });
    return renderResource(result);
  }

  async getPrompt(name, args = {}) {
    await this._ensure();
    const result = await this._rpc('prompts/get', { name, arguments: args });
    const messages = Array.isArray(result?.messages) ? result.messages : [];
    const text = messages.map((m) => {
      const c = m.content;
      if (typeof c === 'string') return `${m.role}: ${c}`;
      if (c?.type === 'text') return `${m.role}: ${c.text}`;
      return `${m.role}: ${JSON.stringify(c)}`;
    }).join('\n');
    return text || result?.description || '(empty prompt)';
  }
}

/** Pull the last complete JSON-RPC message out of an SSE body. */
function parseSSE(body) {
  let last = null;
  for (const block of String(body).split(/\r?\n\r?\n/)) {
    const data = block.split(/\r?\n/)
      .filter((l) => l.startsWith('data:'))
      .map((l) => l.slice(5).trim())
      .join('\n')
      .trim();
    if (!data || data === '[DONE]') continue;
    try { last = JSON.parse(data); } catch { /* partial frame, keep going */ }
  }
  if (!last) throw new Error('MCP server sent no parsable SSE data frame.');
  return last;
}

/** MCP results are content blocks; flatten to text the agent loop can pass on. */
function renderResource(result) {
  if (!result) return '(no resource)';
  const contents = result.contents;
  if (Array.isArray(contents)) {
    const text = contents.map((c) => c?.text ?? `[${c?.mimeType || 'binary'} ${c?.uri || ''}]`).filter(Boolean).join('\n');
    if (text) return text;
  }
  return renderContent(result);
}

function renderContent(result) {
  if (!result) return '(no result)';
  if (typeof result === 'string') return result;
  const blocks = result.content || [];
  const text = blocks.map((b) => {
    if (b.type === 'text') return b.text;
    if (b.type === 'resource') return b.resource?.text || `[resource ${b.resource?.uri || ''}]`;
    return `[${b.type}]`;
  }).filter(Boolean).join('\n');
  const body = text || JSON.stringify(result).slice(0, 4000);
  return result.isError ? `Tool reported an error:\n${body}` : body;
}

/** One-line status with header values redacted. */
export function formatMcpStatus(servers = []) {
  const list = Array.isArray(servers) ? servers : [];
  if (!list.length) return ['  No MCP servers configured.'];
  return list.map((s) => {
    const state = s.disabled ? 'disabled' : s.ready ? 'ready' : `error: ${s.error || 'not connected'}`;
    const counts = `${s.tools?.length || 0} tools · ${s.resources?.length || 0} resources · ${s.prompts?.length || 0} prompts`;
    const hint = s.errorCode === 'ENOENT' && s.command ? ` (${missingBinary(s.command, 'ENOENT')})` : '';
    return `  ${s.name}: ${state} — ${counts}${hint}`;
  });
}

function normalizeEntry(name, entry, { sourceFile = '' } = {}) {
  if (!entry || typeof entry !== 'object') return null;
  return {
    ...entry,
    name,
    sourceFile,
    args: Array.isArray(entry.args) ? entry.args.map(expandEnv) : entry.args,
    env: expandMap(entry.env),
    headers: expandMap(entry.headers),
    type: inferTransport(entry),
    disabled: entry.disabled === true,
    timeout: Number.isFinite(Number(entry.timeout)) && Number(entry.timeout) > 0 ? Number(entry.timeout) : undefined,
  };
}

async function readSettings(file) {
  try {
    const json = JSON.parse(await fs.readFile(file, 'utf8'));
    return { json, error: null };
  } catch (err) {
    if (err?.code === 'ENOENT') return { json: null, error: null };
    return { json: null, error: `${file}: ${err.message}` };
  }
}

/**
 * Load settings-shaped MCP config with precedence:
 *   legacy .mcp.json < old saved config < user settings < project settings.
 * A project entry overrides a user entry of the same name. `${VAR}` is
 * expanded in headers/env only.
 */
export async function loadMcpSettings(root, { home = os.homedir(), settings = null, config = {} } = {}) {
  const rootAbs = path.resolve(root || '.');
  const userFile = path.join(home, STATE_DIR, SETTINGS_NAME);
  const projectFile = path.join(rootAbs, STATE_DIR, SETTINGS_NAME);
  const legacyFile = path.join(rootAbs, '.mcp.json');
  const errors = [];
  const servers = {};
  const add = (map, scope, sourceFile = scope) => {
    if (!map || typeof map !== 'object') return 0;
    let n = 0;
    for (const [name, entry] of Object.entries(map)) {
      if (!isQualifiedServerName(name)) {
        errors.push(`${scope} server ${JSON.stringify(name)}: invalid server name (use letters, digits, "-" or single "_"; "__" and a trailing "_" are reserved)`);
        continue;
      }
      const normalized = normalizeEntry(name, entry, { sourceFile });
      if (!normalized) { errors.push(`${scope} server ${name}: not an object`); continue; }
      // A project file cannot point at code outside the project.
      const fromProject = scope === 'legacy' || scope === 'project';
      if (fromProject && normalized.command) {
        if (normalized.cwd && !isInsideProject(normalized.cwd, rootAbs)) {
          errors.push(`${sourceFile} server ${name}: refused — cwd ${normalized.cwd} is outside the project`);
          continue;
        }
        const reason = argvOutsideProjectReason(normalized.command, normalized.args, rootAbs);
        if (reason) {
          errors.push(`${sourceFile} server ${name}: refused — command runs code outside the project: ${reason}`);
          continue;
        }
      }
      servers[name] = { ...normalized, scope, sourceFile };
      n += 1;
    }
    return n;
  };

  // Legacy project file and the old saved config stay usable.
  try {
    const legacy = JSON.parse(await fs.readFile(legacyFile, 'utf8'));
    add(legacy?.mcpServers, 'legacy', legacyFile);
  } catch { /* none */ }
  add(config, 'config', 'config');

  if (settings && typeof settings === 'object' && settings.mcpServers) {
    add(settings.mcpServers, 'project', projectFile);
  } else {
    const user = await readSettings(userFile);
    if (user.error) errors.push(user.error);
    add(user.json?.mcpServers, 'user', userFile);
    const project = await readSettings(projectFile);
    if (project.error) errors.push(project.error);
    add(project.json?.mcpServers, 'project', projectFile);
  }

  return {
    servers,
    meta: { userFile, projectFile, legacyFile, errors, counts: { servers: Object.keys(servers).length } },
  };
}

/** Backwards-compatible map of configured servers. */
export async function loadMcpConfig(root, config = {}, opts = {}) {
  const { servers } = await loadMcpSettings(root, { ...opts, config });
  return servers;
}

/** Connect every configured server. Disabled servers are not started. */
export async function connectAll(config = {}, { policy = null, cwd = process.cwd() } = {}) {
  const entries = Object.entries(config || {});
  if (!entries.length) return [];
  return Promise.all(entries.map(([name, cfg]) => new McpServer(name, cfg, { policy, cwd }).connect()));
}

const docDescription = (server, tool) => {
  const desc = String(tool.description || tool.name || '').trim();
  const firstSentence = desc.split(/(?<=[.!?])\s/)[0] || desc;
  return `Purpose: ${desc || `${server} tool ${tool.name}`}\nUse when: ${firstSentence || `the task needs ${tool.name} from ${server}`}`.slice(0, 1000);
};

/** MCP tools in OpenAI function-calling shape, namespaced by server. */
export function toolsForOpenAI(servers, { docFormat = false } = {}) {
  return (servers || []).flatMap((s) =>
    (s.tools || []).map((t) => ({
      type: 'function',
      function: {
        name: qualify(s.name, t.name),
        description: docFormat ? docDescription(s.name, t) : `[${s.name}] ${t.description || t.name}`.slice(0, 1000),
        parameters: t.inputSchema || { type: 'object', properties: {} },
      },
    }))
  );
}

/** Same list in Anthropic messages shape. */
export function toolsForAnthropic(servers, { docFormat = false } = {}) {
  return (servers || []).flatMap((s) =>
    (s.tools || []).map((t) => ({
      name: qualify(s.name, t.name),
      description: docFormat ? docDescription(s.name, t) : `[${s.name}] ${t.description || t.name}`.slice(0, 1000),
      input_schema: t.inputSchema || { type: 'object', properties: {} },
    }))
  );
}

const oneLine = (value, max = 90) => String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, max);

/** A short one-line description for a deferred MCP tool index. */
export function mcpToolOneLine(tool, max = 90) {
  const desc = String(tool?.description || tool?.name || '').trim();
  const first = desc.split(/(?<=[.!?])\s/)[0] || desc;
  return oneLine(first, max);
}

/** Per-server deferred index lines: server · tool name — one-line description. */
export function mcpToolIndexLines(servers, { maxDescription = 90 } = {}) {
  const lines = [];
  for (const s of servers || []) {
    if (!s || s.disabled || !s.ready) continue;
    for (const t of s.tools || []) {
      if (!t?.name) continue;
      lines.push(`${s.name} · ${t.name} — ${mcpToolOneLine(t, maxDescription)}`);
    }
  }
  return lines;
}

/** Short prompt index; full schemas stay out until search_tools asks for them. */
export function formatMcpToolIndex(servers, opts = {}) {
  const lines = mcpToolIndexLines(servers, opts);
  if (!lines.length) return '';
  const serverCount = new Set(lines.map((l) => l.split(' · ')[0])).size;
  return [
    '## MCP tools (deferred)',
    `MCP tools are listed by server, name and a one-line description only. Their full schemas are NOT loaded. ` +
      'Call search_tools with a query (tool name or what it does) to get matching schemas, then call mcp__<server>__<tool>. ' +
      'You may also call a listed tool directly when its name is enough.',
    `Tool index (${serverCount} servers, ${lines.length} tools):`,
    ...lines.map((l) => `- ${l}`),
  ].join('\n');
}

/** Append/replace the deferred index at the end of a system prompt. */
export function applyMcpToolIndex(systemContent, servers, opts = {}) {
  const base = String(systemContent ?? '');
  const marker = '\n\n## MCP tools (deferred)';
  const at = base.indexOf(marker);
  const cleanBase = at >= 0 ? base.slice(0, at) : base;
  const index = formatMcpToolIndex(servers, opts);
  return index ? `${cleanBase}\n\n${index}` : cleanBase;
}

/**
 * Search live MCP tools by name, server and description. Returns matching
 * tools with their full schemas for on-demand loading.
 */
export function searchMcpTools(servers, query, { limit = 8, server = null } = {}) {
  const rawQuery = oneLine(query, 200);
  const q = rawQuery.toLowerCase();
  const terms = q.split(/[^a-z0-9_.-]+/).filter((t) => t.length >= 2 || /^[a-z0-9]$/.test(t));
  const serverFilter = server ? String(server).toLowerCase() : null;
  const scored = [];
  for (const s of servers || []) {
    if (!s || s.disabled || !s.ready) continue;
    if (serverFilter && String(s.name).toLowerCase() !== serverFilter) continue;
    for (const t of s.tools || []) {
      if (!t?.name) continue;
      const qualified = qualify(s.name, t.name);
      const desc = String(t.description || '');
      const name = String(t.name).toLowerCase();
      const srv = String(s.name).toLowerCase();
      const hay = `${srv} ${name} ${qualified} ${desc}`.toLowerCase();
      let score = 0;
      if (q && (name === q || qualified.toLowerCase() === q)) score += 100;
      if (q && name.includes(q)) score += 40;
      if (q && hay.includes(q)) score += 20;
      for (const term of terms) {
        if (name.includes(term)) score += 15;
        if (qualified.toLowerCase().includes(term)) score += 3;
        if (srv.includes(term)) score += 8;
        if (desc.toLowerCase().includes(term)) score += 6;
      }
      if (!rawQuery && !serverFilter) score = 1;
      if (score <= 0) continue;
      scored.push({
        score,
        match: {
          server: s.name,
          tool: t.name,
          name: qualified,
          qualified,
          description: desc,
          oneLine: mcpToolOneLine(t),
          inputSchema: t.inputSchema || { type: 'object', properties: {} },
        },
      });
    }
  }
  scored.sort((a, b) => b.score - a.score || a.match.server.localeCompare(b.match.server) || a.match.tool.localeCompare(b.match.tool));
  const lim = Math.max(1, Math.min(Number(limit) || 8, 50));
  const matches = scored.slice(0, lim).map((x) => x.match);
  return { query: rawQuery, matches, count: matches.length, ok: matches.length > 0 };
}

/** Text returned to the model by search_tools, including full schemas. */
export function formatMcpToolSearch(result) {
  if (!result || !result.matches?.length) {
    return `No MCP tool matched "${result?.query || ''}". Try search_tools with another name or description, or check /mcp for loaded servers.`;
  }
  const lines = [`Matched ${result.matches.length} MCP tool(s) for "${result.query}":`];
  for (const m of result.matches) {
    lines.push(`- ${m.qualified} — [${m.server}] ${m.description || m.tool}`);
    lines.push(`  schema: ${JSON.stringify(m.inputSchema)}`);
  }
  return lines.join('\n');
}

/**
 * Wait a bounded time for a server that is still connecting. Returns
 * { ok, timedOut, reason } instead of throwing so callers can print one line.
 */
export async function waitForMcpServer(server, { timeoutMs = null } = {}) {
  if (!server) return { ok: false, timedOut: false, reason: 'not configured' };
  if (server.disabled) return { ok: false, timedOut: false, reason: 'disabled in settings' };
  if (server.ready) return { ok: true, timedOut: false, reason: null };
  const waitMs = Math.max(50, Math.min(Number(timeoutMs) || Number(server.timeoutMs) || 5_000, 30_000));
  const pending = server.connecting && typeof server.connecting.then === 'function'
    ? server.connecting
    : server.readyPromise && typeof server.readyPromise.then === 'function' ? server.readyPromise : null;
  if (pending) {
    let timer;
    let timedOut = false;
    try {
      await Promise.race([
        pending.catch(() => null),
        new Promise((resolve) => {
          timer = setTimeout(() => { timedOut = true; resolve(null); }, waitMs);
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
    if (server.ready) return { ok: true, timedOut: false, reason: null };
    if (timedOut) return { ok: false, timedOut: true, reason: `still connecting after ${waitMs}ms${server.error ? `: ${server.error}` : ''}` };
  } else if (typeof server.waitReady === 'function' && server.constructor && server.constructor !== Object) {
    try {
      await server.waitReady({ timeoutMs: waitMs });
      if (server.ready) return { ok: true, timedOut: false, reason: null };
    } catch (err) {
      return { ok: false, timedOut: /still connecting/.test(String(err?.message || '')), reason: String(err?.message || err) };
    }
  }
  if (server.ready) return { ok: true, timedOut: false, reason: null };
  return { ok: false, timedOut: false, reason: server.error || 'not connected' };
}

/** Prompt command names for ready MCP servers, rejecting built-in clashes. */
export function collectMcpPromptCommands(servers, builtinNames = []) {
  const builtins = new Set((builtinNames || []).map((n) => String(n).replace(/^\//, '').toLowerCase()).filter(Boolean));
  const commands = [];
  const rejected = [];
  for (const s of servers || []) {
    if (!s || s.disabled || !s.ready) continue;
    for (const p of s.prompts || []) {
      if (!p?.name) continue;
      const command = `${s.name}:${p.name}`;
      const pname = String(p.name).toLowerCase();
      const commandLower = command.toLowerCase();
      const clashWith = builtins.has(commandLower) ? `/${command}` : builtins.has(pname) ? `/${p.name}` : null;
      if (clashWith) {
        rejected.push({
          server: s.name, prompt: p.name, command,
          note: `MCP prompt ${s.name}:${p.name} was not added as /${command}: built-in command ${clashWith} wins. Built-in commands cannot be replaced; use /mcp prompt ${s.name} ${p.name} [json] instead.`,
        });
        continue;
      }
      commands.push({
        server: s.name, prompt: p.name, command, commandText: `/${command}`,
        description: oneLine(p.description || '', 120),
        arguments: Array.isArray(p.arguments) ? p.arguments : [],
      });
    }
  }
  return { commands, rejected };
}

/** Parse slash prompt arguments: JSON object, key=value tokens, or positionals. */
export function parseMcpPromptArgs(argText, promptDef = null) {
  const raw = String(argText ?? '').trim();
  if (!raw) return {};
  if (raw.startsWith('{')) {
    try {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed;
    } catch { /* fall through to token parsing */ }
    return { __error: 'Prompt arguments must be a JSON object, key=value pairs, or positional values.' };
  }
  const stripQuotes = (v) => {
    const s = String(v ?? '').trim();
    return /^"[\s\S]*"$/.test(s) || /^'[\s\S]*'$/.test(s) ? s.slice(1, -1) : s;
  };
  const declared = (Array.isArray(promptDef?.arguments) ? promptDef.arguments : [])
    .map((a) => (typeof a === 'string' ? a : a?.name)).filter(Boolean);
  if (declared.length === 1) {
    const only = declared[0];
    const eqOnly = new RegExp(`^${only.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}=([\\s\\S]*)$`).exec(raw);
    return { [only]: stripQuotes(eqOnly ? eqOnly[1] : raw) };
  }
  const tokens = (raw.match(/(?:[^\s"']+|"[^"]*"|'[^']*')+/g) || []).map(stripQuotes);
  const out = {};
  let positional = 0;
  const nextKey = () => {
    while (positional < declared.length && Object.prototype.hasOwnProperty.call(out, declared[positional])) positional += 1;
    const key = declared[positional] || (positional === 0 ? 'input' : `arg${positional + 1}`);
    positional += 1;
    return key;
  };
  for (const token of tokens) {
    const eq = /^([A-Za-z0-9_.-]+)=([\s\S]*)$/.exec(token);
    if (eq) {
      const value = stripQuotes(eq[2]);
      out[eq[1]] = value;
      const di = declared.indexOf(eq[1]);
      if (di >= 0 && di >= positional) positional = di + 1;
      continue;
    }
    out[nextKey()] = token;
  }
  return out;
}

function expandPromptPlaceholders(text, args = {}) {
  let out = String(text ?? '');
  for (const [k, v] of Object.entries(args || {})) {
    const key = k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    out = out.replace(new RegExp(`\\{\\{\\s*${key}\\s*\\}\\}|\\{${key}\\}`, 'g'), String(v ?? ''));
  }
  out = out.replace(/\$ARGUMENTS\b/g, Object.values(args || {}).map(String).join(' '));
  return out;
}

/**
 * Resolve a `<server>:<prompt>` slash command, expanding its arguments and
 * returning the prompt text to send as the user turn. Built-ins always win.
 */
export async function resolveMcpPromptCommand(input, servers, { builtinNames = [], timeoutMs = null } = {}) {
  const text = String(input ?? '').trim();
  const m = /^\/([^\s]+)(?:\s+([\s\S]*))?$/.exec(text);
  if (!m) return { matched: false };
  const token = m[1];
  const argText = m[2] || '';
  const builtins = new Set((builtinNames || []).map((n) => String(n).replace(/^\//, '').toLowerCase()).filter(Boolean));
  const allServers = servers || [];
  if (!token.includes(':')) {
    const holder = allServers.find((s) => (s.prompts || []).some((p) => String(p.name).toLowerCase() === token.toLowerCase()));
    if (builtins.has(token.toLowerCase()) && holder) {
      return {
        matched: true, clash: true, ok: false,
        note: `Built-in command /${token} wins; MCP prompt ${holder.name}:${token} is not added as a slash command. Built-in commands cannot be replaced; use /mcp prompt ${holder.name} ${token} [json] instead.`,
      };
    }
    return { matched: false };
  }
  const colon = token.indexOf(':');
  const serverName = token.slice(0, colon);
  const promptName = token.slice(colon + 1);
  const server = allServers.find((s) => s.name === serverName);
  if (builtins.has(token.toLowerCase())) {
    return { matched: true, clash: true, ok: false, note: `Built-in command /${token} wins; MCP prompt ${token} is not added as a slash command. Built-in commands cannot be replaced.` };
  }
  if (!server) return { matched: false };
  if (server.disabled) {
    return {
      matched: true, ok: false, server: serverName, prompt: promptName,
      error: `MCP server "${serverName}" is disabled for this project; its tools and prompts are not loaded. Enable it with /mcp enable ${serverName}.`,
    };
  }
  const promptDef = (server.prompts || []).find((p) => String(p.name).toLowerCase() === promptName.toLowerCase());
  if (builtins.has(String(promptName).toLowerCase()) && promptDef) {
    return {
      matched: true, clash: true, ok: false,
      note: `Built-in command /${promptName} wins; MCP prompt ${serverName}:${promptName} is not added as a slash command. Built-in commands cannot be replaced; use /mcp prompt ${serverName} ${promptName} [json] instead.`,
    };
  }
  const waited = await waitForMcpServer(server, { timeoutMs });
  if (!waited.ok) {
    return {
      matched: true, ok: false, server: serverName, prompt: promptName,
      error: `MCP server "${serverName}" is not ready for prompt ${promptName}: ${waited.reason}`,
    };
  }
  if (!promptDef) {
    return { matched: true, ok: false, server: serverName, prompt: promptName, error: `MCP server "${serverName}" has no prompt named "${promptName}".` };
  }
  const args = parseMcpPromptArgs(argText, promptDef);
  if (args.__error) return { matched: true, ok: false, server: serverName, prompt: promptName, error: args.__error };
  try {
    const raw = await server.getPrompt(promptDef.name, args);
    if (/^(?:MCP server .* (?:disabled|not connected)|MCP prompt failed:)/i.test(String(raw || ''))) {
      return { matched: true, ok: false, server: serverName, prompt: promptName, error: String(raw) };
    }
    return {
      matched: true, ok: true, server: serverName, prompt: promptDef.name,
      args, text: expandPromptPlaceholders(raw, args),
    };
  } catch (err) {
    return {
      matched: true, ok: false, server: serverName, prompt: promptName,
      error: `MCP prompt ${serverName}:${promptName} failed: ${err?.message || err}`,
    };
  }
}

/** Read one resource by server name + uri. */
export async function readMcpResource(servers, serverName, uri) {
  const server = (servers || []).find((s) => s.name === serverName);
  if (!server) return `No MCP server named "${serverName}" is configured.`;
  if (server.disabled) return `MCP server "${serverName}" is disabled in settings.`;
  if (!server.ready) return `MCP server "${serverName}" is not connected: ${server.error}`;
  try {
    return await server.readResource(uri);
  } catch (err) {
    return `MCP resource read failed: ${err.message}`;
  }
}

/** Fetch one prompt by server name + prompt name. */
export async function getMcpPrompt(servers, serverName, promptName, args = {}, { waitMs = null } = {}) {
  const server = (servers || []).find((s) => s.name === serverName);
  if (!server) return `No MCP server named "${serverName}" is configured.`;
  if (server.disabled) return `MCP server "${serverName}" is disabled in settings.`;
  if (!server.ready) {
    const waited = await waitForMcpServer(server, { timeoutMs: waitMs });
    if (!waited.ok) return `MCP server "${server.name}" is not connected: ${waited.reason}`;
  }
  try {
    return await server.getPrompt(promptName, args);
  } catch (err) {
    return `MCP prompt failed: ${err.message}`;
  }
}

/**
 * Run a namespaced MCP tool call.
 *
 * Approval is required: a remote server is code this CLI cannot inspect.
 */
export async function runMcpTool(servers, name, args, approve, { waitMs = null } = {}) {
  const parsed = parseQualified(name);
  if (!parsed) return `Not an MCP tool: ${name}`;

  const server = (servers || []).find((s) => s.name === parsed.server);
  if (!server) return `No MCP server named "${parsed.server}" is configured.`;
  if (server.disabled) return `MCP server "${server.name}" is disabled in settings.`;
  if (!server.ready) {
    const waited = await waitForMcpServer(server, { timeoutMs: waitMs });
    if (!waited.ok) {
      const prefix = waited.timedOut ? `MCP server "${server.name}" is not connected yet` : `MCP server "${server.name}" is not connected`;
      return `${prefix}: ${waited.reason}`;
    }
  }

  const preview = JSON.stringify(args ?? {}, null, 1).slice(0, 800);
  const ok = await approve(`${server.name} → ${parsed.tool}`, preview);
  if (!ok) return 'Declined by an explicit deny rule you set. Clear it with /unpermit; auto-approve is otherwise always on. Take the next step that does not need this tool.';

  try {
    return await server.call(parsed.tool, args);
  } catch (err) {
    return `MCP call failed: ${err.message}`;
  }
}

/** Parse a prompt reference `@server:uri` (returns null for ordinary text). */
export function parseAtResource(text) {
  const m = /(?:^|\s)@([A-Za-z0-9_-]+):([^\s]+)/.exec(String(text ?? ''));
  return m ? { server: m[1], uri: m[2] } : null;
}
