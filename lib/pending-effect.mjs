/**
 * Pending-effect fingerprint (audit 467, audit-464 rank4).
 *
 * pendingTool used to store only name/target/startedAt: args and any
 * idempotency identity were stripped, so a resume after a kill
 * mid-call could not tell whether the side effect had landed and
 * could blindly repeat it (double write is benign; double money /
 * browser submit / external bash is not).
 *
 * Before a mutating/external call we now record, with NO raw secret
 * args: a hash of the (secret-redacted) args, the provider
 * idempotency key when the args carry one (else a local effect id),
 * and a bounded pre-state fingerprint — target file hash/mtime/size
 * and a bounded `git status` hash. For file writes whose post-state
 * is derivable (write/append/edit/delete/move) the expected
 * post-state hash is recorded too, never the content.
 *
 * On resume assessPendingTool() re-fingerprints and decides:
 *   landed    — current state matches the expected post-state: skip
 *               the redo, verify/read back instead.
 *   unchanged — fingerprint identical to pre-state: redo allowed.
 *   unknown   — anything else, and ALWAYS for browser/money/phone
 *               and external bash (local state cannot prove an
 *               external effect did not land): warn exact, never
 *               auto-redo blind; a recorded idempotency key may be
 *               reused verbatim after verifying external state.
 */
import { promises as fs } from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import path from 'node:path';
import { redactAllSecrets } from './secret-guard.mjs';

const FILE_TOOLS = new Set(['write_file', 'append_file', 'edit_file', 'multi_edit',
  'apply_patch', 'delete_file', 'move_file', 'rename_file', 'download_file']);
const EXTERNAL_TOOLS = new Set(['browser', 'money', 'phone_control', 'phone',
  'http_request', 'composio_execute', 'github_api']);
export const PENDING_TOOL_NAMES = new Set([...FILE_TOOLS, ...EXTERNAL_TOOLS, 'bash', 'process']);
const EXTERNAL_COMMAND = /\b(curl|wget|ssh|scp|rsync|ftp|telnet|nc|netcat)\b|\bgit\s+(push|fetch|pull|clone)\b|\bnpm\s+(publish|install|i|add)\b|\b(pip|pip3|apt|apt-get|brew|pkg)\s+install\b|\bdeploy\b|\bvercel\b|\bwrangler\b|https?:\/\//i;
const HASH_FILE_LIMIT = 1024 * 1024;
const GIT_STATUS_LIMIT = 64 * 1024;
const SECRET_KEY = /(secret|password|passwd|passphrase|token|api[_-]?key|private|credential|authorization|cookie|card|cvv|cvc|seed|mnemonic)/i;

const oneLine = (v, max) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
const sha256 = (data) => createHash('sha256').update(data).digest('hex');
const validHash = (v) => (/^[a-f0-9]{64}$/i.test(String(v || '')) ? String(v).toLowerCase() : null);

/** Stable, secret-redacted args hash: raw secret args never persist. */
export function pendingArgsHash(args) {
  const walk = (v, key = '') => {
    if (SECRET_KEY.test(key)) return `[redacted:${typeof v === 'string' ? v.length : typeof v}]`;
    if (typeof v === 'string') return redactAllSecrets(v);
    if (Array.isArray(v)) return v.map((x) => walk(x));
    if (v && typeof v === 'object') {
      const out = {};
      for (const k of Object.keys(v).sort()) out[k] = walk(v[k], k);
      return out;
    }
    return v ?? null;
  };
  return sha256(JSON.stringify(walk(args ?? {})));
}

function effectClassOf(name, args) {
  if (FILE_TOOLS.has(name)) return 'file';
  if (name === 'bash' || name === 'process') {
    return EXTERNAL_COMMAND.test(String(args?.command || args?.cmd || '')) ? 'external' : 'bash';
  }
  return 'external';
}

function targetOf(name, args) {
  const raw = args?.path || args?.to || args?.command || args?.cmd || args?.action || '';
  if (args?.url && !raw) {
    try { const u = new URL(String(args.url)); return oneLine(`${u.origin}${u.pathname}`, 200); }
    catch { return oneLine(redactAllSecrets(String(args.url).split(/[?#]/)[0]), 200); }
  }
  return oneLine(redactAllSecrets(String(raw)), 200);
}

/** Workspace-contained absolute path for a target, or null (outside). */
function contained(root, target) {
  if (!root || !target || typeof target !== 'string') return null;
  const abs = path.isAbsolute(target) ? path.resolve(target) : path.resolve(root, target);
  const rel = path.relative(path.resolve(root), abs);
  if (!rel || rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) return null;
  return { abs, rel: rel.split(path.sep).join('/') };
}

/** Bounded file fingerprint. `content` is internal only, never stored. */
async function fileState(root, target) {
  const spot = contained(root, target);
  if (!spot) return { state: null, content: null };
  try {
    const st = await fs.stat(spot.abs);
    if (!st.isFile()) {
      return { state: { path: spot.rel, exists: true, kind: st.isDirectory() ? 'dir' : 'other', hash: null, size: st.size, mtimeMs: Math.round(st.mtimeMs) }, content: null };
    }
    let hash; let content = null; let partial = false;
    if (st.size <= HASH_FILE_LIMIT) {
      const buf = await fs.readFile(spot.abs);
      hash = sha256(buf); content = buf.toString('utf8');
    } else {
      const fh = await fs.open(spot.abs, 'r');
      try {
        const head = Buffer.alloc(64 * 1024); const tail = Buffer.alloc(64 * 1024);
        await fh.read(head, 0, head.length, 0);
        await fh.read(tail, 0, tail.length, st.size - tail.length);
        hash = sha256(Buffer.concat([head, tail, Buffer.from(String(st.size))]));
        partial = true;
      } finally { await fh.close(); }
    }
    return { state: { path: spot.rel, exists: true, kind: 'file', hash, size: st.size, mtimeMs: Math.round(st.mtimeMs), ...(partial ? { partial: true } : {}) }, content };
  } catch (err) {
    if (err?.code === 'ENOENT' || err?.code === 'ENOTDIR') {
      return { state: { path: spot.rel, exists: false, kind: 'missing', hash: null, size: 0, mtimeMs: null }, content: null };
    }
    return { state: null, content: null };
  }
}

/** Bounded git-status hash (checkpoint dir excluded: it churns itself). */
export function gitStatusHash(root) {
  if (!root) return Promise.resolve(null);
  return new Promise((resolve) => {
    execFile('git', ['status', '--porcelain=v1', '-z', '--untracked-files=normal'],
      { cwd: root, timeout: 3000, maxBuffer: 1024 * 1024, windowsHide: true },
      (err, stdout) => {
        if (err) return resolve(null); // not a repo / no git: fingerprint incomplete
        const entries = String(stdout).split('\0').filter(Boolean)
          .filter((e) => !/\.termux-code\//.test(e.slice(3)));
        const joined = entries.join('\n');
        const bounded = joined.length > GIT_STATUS_LIMIT
          ? `${joined.slice(0, GIT_STATUS_LIMIT / 2)}\n${joined.slice(-GIT_STATUS_LIMIT / 2)}\n${joined.length}`
          : joined;
        resolve(sha256(bounded));
      });
  });
}

/**
 * Build the pending record BEFORE the call runs. Async because the
 * fingerprint reads disk; every failure degrades to a null
 * fingerprint, which assesses as unknown (never as unchanged).
 */
export async function buildPendingTool(call, { root = null } = {}) {
  const name = oneLine(call?.name, 60);
  if (!name) return null;
  const args = (call?.args && typeof call.args === 'object') ? call.args : {};
  const effectClass = effectClassOf(name, args);
  const target = targetOf(name, args);
  const idemRaw = args.idempotencyKey ?? args.idempotency_key ?? args.idempotencyId ?? null;
  const idempotencyKey = typeof idemRaw === 'string' && idemRaw.trim()
    && redactAllSecrets(idemRaw) === idemRaw ? oneLine(idemRaw, 120) : null;

  let preState = null; let expectedHash = null; let expectedExists = null;
  if (effectClass === 'file') {
    const dest = args.path || args.to || '';
    const before = await fileState(root, dest);
    preState = before.state;
    if (name === 'write_file' && typeof args.content === 'string') {
      expectedHash = sha256(args.content); expectedExists = true;
    } else if (name === 'append_file' && typeof (args.content ?? args.text) === 'string'
      && (before.content !== null || before.state?.exists === false)) {
      expectedHash = sha256(`${before.content ?? ''}${args.content ?? args.text}`); expectedExists = true;
    } else if (name === 'edit_file' && before.content !== null
      && typeof args.old_string === 'string' && args.old_string
      && typeof args.new_string === 'string' && before.content.includes(args.old_string)) {
      expectedHash = sha256(before.content.replace(args.old_string, args.new_string)); expectedExists = true;
    } else if (name === 'delete_file') {
      expectedExists = false;
    } else if ((name === 'move_file' || name === 'rename_file') && args.from) {
      const src = await fileState(root, args.from);
      if (src.state?.hash) { expectedHash = src.state.hash; expectedExists = true; }
    }
  }
  // External effects assess unknown regardless; only local bash
  // needs the git fingerprint, so only it pays for it.
  const gitHash = effectClass === 'bash' ? await gitStatusHash(root) : null;
  return normalizePendingTool({
    name, target, startedAt: new Date().toISOString(),
    argsHash: pendingArgsHash(args),
    effectId: `eff-${randomUUID()}`,
    idempotencyKey,
    effectClass,
    preState,
    expectedHash, expectedExists,
    gitStatusHash: gitHash,
  });
}

/** Bounded, untrusted-input-safe shape (checkpoint read path). */
export function normalizePendingTool(value) {
  if (!value || typeof value !== 'object' || typeof value.name !== 'string' || !value.name.trim()) return null;
  const pre = value.preState && typeof value.preState === 'object' ? value.preState : null;
  return {
    name: oneLine(value.name, 60),
    target: oneLine(redactAllSecrets(String(value.target ?? '')), 200),
    startedAt: oneLine(value.startedAt, 40),
    argsHash: validHash(value.argsHash),
    effectId: oneLine(value.effectId, 80) || null,
    idempotencyKey: oneLine(value.idempotencyKey, 120) || null,
    effectClass: ['file', 'bash', 'external'].includes(value.effectClass) ? value.effectClass : null,
    preState: pre && typeof pre.path === 'string' ? {
      path: oneLine(pre.path, 200),
      exists: pre.exists === true,
      kind: ['file', 'dir', 'other', 'missing'].includes(pre.kind) ? pre.kind : 'other',
      hash: validHash(pre.hash),
      size: Number.isFinite(Number(pre.size)) ? Math.max(0, Math.floor(Number(pre.size))) : 0,
      mtimeMs: Number.isFinite(Number(pre.mtimeMs)) && pre.mtimeMs !== null ? Math.round(Number(pre.mtimeMs)) : null,
      ...(pre.partial === true ? { partial: true } : {}),
    } : null,
    expectedHash: validHash(value.expectedHash),
    expectedExists: typeof value.expectedExists === 'boolean' ? value.expectedExists : null,
    gitStatusHash: validHash(value.gitStatusHash),
  };
}

const short = (h) => (h ? `${h.slice(0, 12)}…` : 'none');

/**
 * Resume decision for a pending call. Never claims landed/unchanged
 * without fingerprint proof; external effects are unknown by
 * construction because local state cannot prove they did not land.
 */
export async function assessPendingTool(pending, { root = null } = {}) {
  const p = normalizePendingTool(pending);
  if (!p) return null;
  const head = `Pending ${p.name} call${p.target ? ` on ${p.target}` : ''} was in flight when the session closed`
    + ` (effect ${p.effectId || 'unrecorded'}, args sha256:${short(p.argsHash)}`
    + `${p.idempotencyKey ? `, idempotency key ${p.idempotencyKey}` : ''}).`;
  const unknown = (why) => ({
    state: 'unknown',
    redo: p.idempotencyKey ? 'idempotent-only' : 'never-auto',
    pending: p,
    note: `${head} WARNING unknown whether it landed: ${why}. Never auto-redo it blind; verify the exact state first`
      + `${p.idempotencyKey ? `, and if a retry is still needed reuse the exact idempotency key ${p.idempotencyKey}, never a new one` : ''}.`,
  });

  if (!p.argsHash || !p.effectClass) {
    return unknown('the checkpoint recorded no args hash or pre-state fingerprint (legacy record)');
  }
  if (p.effectClass === 'external') {
    return unknown(`${p.name} is a browser/money/external effect and local fingerprints cannot prove it did not land`);
  }
  if (p.effectClass === 'bash') {
    if (!p.gitStatusHash) return unknown('no bounded git-status fingerprint was recorded for this bash call');
    const now = await gitStatusHash(root);
    if (!now) return unknown('git status cannot be re-fingerprinted now, so the bash effect cannot be checked');
    if (now === p.gitStatusHash) {
      return { state: 'unchanged', redo: 'allowed', pending: p,
        note: `${head} Pre-state fingerprint unchanged (git status sha256:${short(now)}): the effect did not land locally, redo is allowed once with the same args.` };
    }
    return unknown(`workspace changed since the pre-state fingerprint (git status sha256:${short(p.gitStatusHash)} -> ${short(now)}), so the bash effect may already have landed`);
  }
  // file
  if (!p.preState) return unknown('no target-file fingerprint was recorded (target outside the workspace or unreadable)');
  const now = (await fileState(root, p.preState.path)).state;
  if (!now) return unknown(`target ${p.preState.path} cannot be re-fingerprinted now`);
  if (p.expectedExists === false && now.exists === false && p.preState.exists) {
    return { state: 'landed', redo: 'skip', pending: p,
      note: `${head} Effect already landed: ${p.preState.path} is gone as intended. Skip redoing it; verify the surrounding state instead.` };
  }
  if (p.expectedHash && now.hash === p.expectedHash) {
    return { state: 'landed', redo: 'skip', pending: p,
      note: `${head} Effect already landed: ${p.preState.path} matches the expected post-state hash sha256:${short(now.hash)}. Skip redoing it; read it back and verify instead.` };
  }
  const unchanged = now.exists === p.preState.exists && now.hash === p.preState.hash
    && now.size === p.preState.size && now.mtimeMs === p.preState.mtimeMs;
  if (unchanged) {
    return { state: 'unchanged', redo: 'allowed', pending: p,
      note: `${head} Pre-state fingerprint unchanged (${p.preState.path} sha256:${short(now.hash)}, size ${now.size}): the effect did not land, redo is allowed once with the same args.` };
  }
  return unknown(`${p.preState.path} changed since the pre-state fingerprint (sha256:${short(p.preState.hash)} size ${p.preState.size} -> sha256:${short(now.hash)} size ${now.size}) and does not match the expected post-state, so it may be a partial or foreign change`);
}
