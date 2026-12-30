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
 *
 * Audit 470: apply_patch / multi_edit / download_file used to record
 * expectedHash null (apply_patch target even empty), so a landed
 * effect always assessed unknown. They now record a bounded
 * per-file fingerprint list (`files`, hashes only, never content):
 * patch +++ / --- paths are parsed and the hunks simulated in
 * memory against the pre-state (sequentially, so create/modify/
 * delete/rename and repeat entries compose), multi_edit edits are
 * simulated sequentially exactly as the tool applies them, and
 * download records expectedExists with the pre size/mtime/hash so a
 * size/mtime/hash delta (or a new file) proves it landed. Anything
 * not derivable (unparseable patch, hunk that does not fit, binary
 * or oversized pre-state, file set past the cap, target outside the
 * workspace) degrades to expectedComplete/fileSetComplete false,
 * which can only assess unchanged (every fingerprint identical) or
 * unknown, never landed.
 *
 * Audit 471 (audit-470 rank1-3): (1) download delta alone falsely
 * proved landed for a truncated file or an mtime touch. Landed now
 * requires the expected size and/or sha256 (args or a bounded HEAD
 * when a fetch is supplied) to match; with no expected value a
 * changed file is unknown (verify by downloading to a temp file
 * and comparing), and an mtime-only change is never landed.
 * (2) Coverage: the bin gate hardcoded a subset and exempted
 * subagents, missing http/github/composio/phone/device/make_dir/
 * run_tests/task, gateway tools and qualified MCP names. The gate
 * is isPendingToolName() now and a subagent records into the
 * parent checkpoint. (3) External bash lexical missed script
 * sends (`node send.mjs`, `python notify.py`), `gh`, `termux-*`
 * and sms; those classify external, and bash with no provable
 * local file effect assesses unknown, never unchanged. Provably
 * local file bash (redirect/cp/mkdir/sed -i) keeps unchanged ->
 * redo allowed. Audit 473: a generic interpreter script
 * (`node app.mjs`) is NOT provably local by name — it can send —
 * so it assesses unknown unless its content scans local (no
 * network/process/send markers) or it is a test/build script.
 */
import { promises as fs } from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import path from 'node:path';
import { redactAllSecrets, isSensitiveKeyName } from './secret-guard.mjs';
import { parsePatch, applyPatchText } from './patch.mjs';
import { guardWholeText } from './chunk-guard.mjs';

const FILE_TOOLS = new Set(['write_file', 'append_file', 'edit_file', 'multi_edit',
  'apply_patch', 'delete_file', 'move_file', 'rename_file', 'download_file', 'make_dir']);
const EXTERNAL_TOOLS = new Set(['browser', 'money', 'phone_control', 'phone', 'device',
  'http_request', 'composio_execute', 'composio_search', 'github_api', 'task']);
const SHELL_TOOLS = new Set(['bash', 'process', 'run_terminal', 'run_tests']);
export const PENDING_TOOL_NAMES = new Set([...FILE_TOOLS, ...EXTERNAL_TOOLS, ...SHELL_TOOLS]);
/** Qualified MCP tool name, mirroring lib/mcp.mjs parseQualified. */
const QUALIFIED_MCP = /^mcp__[^_]+(?:_[^_]+)*__.+$/;
/**
 * The one pending gate (audit 471): every mutating/external tool,
 * gateway tools (composio_*) and qualified MCP names. The bin loop
 * must use this, never a hardcoded subset.
 */
export function isPendingToolName(name) {
  const n = String(name ?? '');
  return PENDING_TOOL_NAMES.has(n) || QUALIFIED_MCP.test(n);
}
const EXTERNAL_COMMAND = /\b(curl|wget|ssh|scp|rsync|ftp|telnet|nc|netcat)\b|\bgit\s+(push|fetch|pull|clone)\b|\bnpm\s+(publish|install|i|add)\b|\b(pip|pip3|apt|apt-get|brew|pkg)\s+install\b|\bdeploy\b|\bvercel\b|\bwrangler\b|https?:\/\//i;
// Audit 471 lexical: an interpreter running a send/notify-shaped
// script, gh, termux-* device commands and sms are external even
// though git status cannot see them land.
const EXTERNAL_SCRIPT = /\b(?:node|nodejs|deno|bun|python3?|ruby|perl|php|bash|sh|zsh)\b[^\n;|&]*\b[\w./-]*?(?:send|notify|notification|email|mail|sms|text[-_]?message|message|post|publish|upload|webhook|alert|call|dial|share|tweet|broadcast)[\w.-]*\.(?:mjs|cjs|js|ts|py|rb|pl|php|sh)\b/i;
const EXTERNAL_LEXICAL = /\bgh\s+(?:api|pr|issue|release|repo|gist|workflow|run|auth|secret|variable|label|milestone|project)\b|\btermux-[\w-]+\b|\b(?:sms|send[-_]?sms|send[-_]?email|send[-_]?message)\b|\bfetch\s*\(|\baxios\.|\brequests\.(?:post|put|patch|delete)\b|\b(?:urllib|http\.client|smtplib|nodemailer|twilio)\b|\b(?:npm|yarn|pnpm)\s+run\s+[\w:-]*(?:send|notify|deploy|publish|upload|email|sms)[\w:-]*\b/i;
// Provably local file effect: a mutation verb/redirect or a project
// test/build command. Audit 473: a generic interpreter script is
// NOT in this list — `node app.mjs` can send mail/post a webhook
// while git status stays unchanged, so name alone proves nothing.
// It becomes provable only via content scan or test/build naming
// (below). Anything else (echo/ls/cat, a bare binary, make with no
// target, inline -e/-c) leaves no git-visible proof.
const LOCAL_FILE_EFFECT = /(?:^|[\s;|&])(?:cp|mv|mkdir|rmdir|touch|rm|ln|chmod|chown|truncate|tee|install|dd|tar|zip|unzip|gzip|gunzip)\b|(?:^|[\s;|&])(?:echo|printf|cat|cp|mv|tee|touch|mkdir)\b[^;|&]*>>?\s*\S|\bsed\s+(?:-\w*i|--in-place)|\bperl\s+-\w*i|\bgit\s+(?:add|restore|stash|reset|rm|mv|init|apply)\b|\bnpm\s+(?:test|run\s+(?:test|build|check|lint))\b|\bmake\s+\S/i;
const INTERPRETER_SCRIPT = /\b(?:node|nodejs|deno|bun|python3?|ruby|perl|php|bash|sh|zsh)\s+(?:--?[\w-]+(?:=\S+)?\s+)*([\w./-]+\.(?:mjs|cjs|js|ts|py|rb|pl|php|sh))\b/gi;
/** Script paths an interpreter command runs, in order. */
export function interpreterScripts(command) {
  // Audit 479: node \/tmp/check.mjs / node check\.mjs are the
  // same script paths to the shell; match on the unescaped text
  // so containment/content scan sees the real path.
  const plain = String(command || '').replace(/\\(.)/gs, '$1');
  return [...plain.matchAll(INTERPRETER_SCRIPT)].map((m) => m[1]);
}
/** Test/build/check/lint/verify script naming: allowlisted local. */
export function isTestBuildScript(scriptPath) {
  const base = String(scriptPath || '').split('/').pop().toLowerCase();
  return /(?:^|[-_.])(?:test|tests|spec|build|check|lint|verify)(?:[-_.]|$)/.test(base)
    || /^(?:run-)?(?:tests?|build|check|lint|verify)[-_.]/.test(base);
}
/** Generic (non-test/build) interpreter scripts in a command. */
export function genericInterpreterScripts(command) {
  return interpreterScripts(command).filter((sp) => !isTestBuildScript(sp));
}
// Content markers that make a script not provably local: network,
// subprocess, send/mail/webhook shapes, dynamic code loading.
// Audit 477: eval in ANY spelling (alias, indirect (0,eval),
 // globalThis.eval), Function constructor, vm and Python
 // eval/exec/compile are unscannable code execution.
const SCRIPT_EXTERNAL_CONTENT = /\bfetch\s*\(|\baxios\b|node:(?:http|https|net|dgram|tls|child_process|vm|inspector)|require\(\s*['"](?:https?|net|child_process|vm)['"]|\bchild_process\b|\bexec(?:File|Sync)?\s*\(|\bspawn(?:Sync)?\s*\(|https?:\/\/|\bXMLHttpRequest\b|\bWebSocket\b|\bnodemailer\b|\btwilio\b|sendMail|\brequests\.(?:get|post|put|patch|delete)\b|\burllib\b|\bsmtplib\b|\bsocket\b|\bsubprocess\b|os\.system|\bcurl\b|\bwget\b|\beval\b|\bFunction\s*\(|\bexec\s*\(|\bcompile\s*\(|\bimport\s*\(\s*[^'")]/i;
/** True when script content carries no external-effect marker. */
export function scriptContentLooksLocal(content) {
  return typeof content === 'string' && content.length > 0
    && !SCRIPT_EXTERNAL_CONTENT.test(content) && !EXTERNAL_LEXICAL.test(content);
}

export function isExternalCommand(command) {
  const c = String(command || '');
  return EXTERNAL_COMMAND.test(c) || EXTERNAL_SCRIPT.test(c) || EXTERNAL_LEXICAL.test(c);
}
export function hasLocalFileEffect(command) {
  const c = String(command || '');
  // Audit 474: ANY interpreter script poisons name-only
  // provability, test/build/verify/check names included — a
  // verify.mjs that posts externally assessed unchanged-redo on
  // its name alone. Scripts become provable only by content scan
  // (interpreterScriptsScan below); name is never proof.
  if (interpreterScripts(c).length) return false;
  return LOCAL_FILE_EFFECT.test(c);
}
const HASH_FILE_LIMIT = 1024 * 1024;
const GIT_STATUS_LIMIT = 64 * 1024;
// Bounded simulation (audit 470): past any cap the expected
// post-state is simply not derivable, never guessed.
const MAX_PENDING_FILES = 32;
const MAX_PATCH_CHARS = 1024 * 1024;
const MAX_HUNK_LINES = 5000;
const MAX_EDITS = 64;
const MAX_EDIT_CHARS = 512 * 1024;
const MAX_SIM_CHARS = 2 * 1024 * 1024;
// Audit 477: camel-split sensitive lexicon shared with secret-guard.
const SECRET_KEY = { test: (k) => isSensitiveKeyName(k) };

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
  if (SHELL_TOOLS.has(name)) {
    // run_tests with no override is the project check: local.
    const command = String(args?.command || args?.cmd || (name === 'run_tests' ? 'npm test' : ''));
    return isExternalCommand(command) ? 'external' : 'bash';
  }
  return 'external';
}

function targetOf(name, args) {
  // Never store a subagent prompt or a message body as the target.
  if (name === 'task') return oneLine(redactAllSecrets(String(args?.agent || 'subagent')), 200);
  if (QUALIFIED_MCP.test(name)) return oneLine(name, 200);
  const raw = args?.path || args?.tool_slug || args?.command || args?.cmd
    || (name === 'github_api' ? args?.path : '') || args?.action || args?.to || '';
  if (args?.url && !args?.path) {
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
  // Audit 478/481: a symlinked component escaping the workspace
  // makes the fingerprint meaningless for this target. Resolve
  // the RAW target segment-wise: spot.rel already lexically
  // cancelled link/.., and the fingerprint must read the file
  // the kernel would open, not the lexical namesake.
  const resolvedAbs = await resolveWorkspacePath(target, '', root);
  if (!resolvedAbs) return { state: null, content: null };
  try {
    const st = await fs.stat(resolvedAbs);
    if (!st.isFile()) {
      return { state: { path: spot.rel, exists: true, kind: st.isDirectory() ? 'dir' : 'other', hash: null, size: st.size, mtimeMs: Math.round(st.mtimeMs) }, content: null };
    }
    let hash; let content = null; let partial = false;
    if (st.size <= HASH_FILE_LIMIT) {
      const buf = await fs.readFile(resolvedAbs);
      hash = sha256(buf); content = buf.toString('utf8');
    } else {
      const fh = await fs.open(resolvedAbs, 'r');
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

/** Canonical workspace-relative key for a target, or the raw path. */
function canonical(root, target) {
  return contained(root, target)?.rel ?? oneLine(redactAllSecrets(String(target ?? '')), 200);
}

/** Pre-state content usable for exact simulation, else null. */
function usableContent(entry) {
  if (!entry || entry.content === null || entry.state?.kind !== 'file' || entry.state.partial) return null;
  if (entry.content.includes('\0')) return null; // binary: utf8 round-trip is not proof
  return sha256(entry.content) === entry.state.hash ? entry.content : null;
}

/**
 * Sequential multi_edit simulation mirroring lib/tools.mjs applyEdits
 * for the exact-match cases (identical no-op, CRLF spelling,
 * replace_all, uniqueness). A whitespace-anchor repair or a missing
 * anchor is not derivable here: return null, never a guess.
 */
function simulateEdits(before, edits) {
  let cur = before;
  for (const e of edits) {
    if (!e || typeof e.old_string !== 'string' || typeof e.new_string !== 'string') return null;
    if (e.old_string === '') return null;
    if (e.old_string === e.new_string && cur.includes(e.old_string)) continue;
    let oldString = e.old_string;
    let newString = e.new_string;
    if (!cur.includes(oldString) && cur.includes('\r\n') && oldString.includes('\n') && !oldString.includes('\r\n')) {
      const crlfOld = oldString.replace(/\n/g, '\r\n');
      if (cur.includes(crlfOld)) {
        oldString = crlfOld;
        newString = newString.replace(/\r\n/g, '\n').replace(/\n/g, '\r\n');
      }
    }
    const hits = cur.split(oldString).length - 1;
    if (hits === 0) return null;
    if (hits > 1 && !e.replace_all) return null;
    cur = e.replace_all
      ? cur.split(oldString).join(newString)
      : cur.replace(oldString, () => newString);
    if (cur.length > MAX_SIM_CHARS) return null;
  }
  return cur;
}

/** Paths named by an unparseable/alt-format patch (target + pre only). */
function patchPathsFallback(text) {
  const paths = [];
  for (const line of String(text).split(/\r?\n/)) {
    const m = /^\+\+\+\s+(?:b\/)?(\S+)/.exec(line)
      || /^\*\*\*\s+(?:Update|Add|Delete) File:\s*(\S.*)$/.exec(line);
    if (m) {
      const p = m[1].trim().replace(/\t.*$/, '');
      if (p && p !== '/dev/null') paths.push(p);
    }
    if (paths.length > MAX_PENDING_FILES) break;
  }
  return paths;
}

/**
 * Per-file pre/post fingerprints for apply_patch. Simulates hunks
 * sequentially over the pre-state so multi-file, create, delete,
 * rename and repeat entries compose; only hashes are recorded.
 */
async function patchFiles(root, args) {
  const patchText = typeof args.patch === 'string' ? args.patch : null;
  const altText = patchText ?? (typeof args.input === 'string' ? args.input
    : typeof args.diff === 'string' ? args.diff : null);
  if (!altText) return { files: [], fileSetComplete: false, expectedComplete: false };
  let parsed = null;
  if (patchText && patchText.length <= MAX_PATCH_CHARS) {
    try { parsed = parsePatch(patchText); } catch { parsed = null; }
  }
  if (!parsed?.length) {
    // The tool itself rejects this, so no expected post-state exists;
    // fingerprint the named paths for the target/unchanged check but
    // never claim the enumeration is complete.
    const paths = [...new Set(patchPathsFallback(altText).map((p) => canonical(root, p)))];
    const files = [];
    for (const p of paths.slice(0, MAX_PENDING_FILES)) {
      files.push({ path: p, preState: (await fileState(root, p)).state, expectedHash: null, expectedExists: null });
    }
    return { files, fileSetComplete: false, expectedComplete: false };
  }
  const order = [];
  for (const f of parsed) {
    for (const p of [f.oldPath, f.newPath]) {
      if (!p) continue;
      const c = canonical(root, p);
      if (!order.includes(c)) order.push(c);
    }
  }
  const fileSetComplete = order.length <= MAX_PENDING_FILES
    && order.every((p) => contained(root, p));
  const hunkLines = parsed.reduce((n, f) => n + f.hunks.reduce((m, h) => m + h.lines.length, 0), 0);
  let expectedComplete = fileSetComplete && hunkLines <= MAX_HUNK_LINES;
  const pre = new Map();
  const sim = new Map(); // path -> { known, content } content null = missing
  const expected = new Map(); // path -> { expectedHash, expectedExists }
  for (const p of order.slice(0, MAX_PENDING_FILES)) {
    const entry = await fileState(root, p);
    pre.set(p, entry.state);
    if (entry.state?.exists === false) sim.set(p, { known: true, content: null });
    else {
      const content = usableContent(entry);
      sim.set(p, content === null ? { known: false, content: null } : { known: true, content });
    }
    expected.set(p, { expectedHash: null, expectedExists: null });
  }
  if (expectedComplete) {
    for (const f of parsed) {
      const oldC = f.oldPath ? canonical(root, f.oldPath) : null;
      const newC = f.newPath ? canonical(root, f.newPath) : null;
      let before;
      if (oldC === null) before = ''; // create overwrites whatever was there
      else if (sim.get(oldC)?.known && sim.get(oldC).content !== null) before = sim.get(oldC).content;
      else { expectedComplete = false; break; } // missing/binary/oversized: tool writes nothing
      const applied = applyPatchText(before, f.hunks);
      if (applied.error || applied.text.length > MAX_SIM_CHARS) { expectedComplete = false; break; }
      if (newC === null) {
        expected.set(oldC, { expectedHash: null, expectedExists: false });
        sim.set(oldC, { known: true, content: null });
      } else {
        expected.set(newC, { expectedHash: sha256(applied.text), expectedExists: true });
        sim.set(newC, { known: true, content: applied.text });
        if (oldC && oldC !== newC) {
          expected.set(oldC, { expectedHash: null, expectedExists: false });
          sim.set(oldC, { known: true, content: null });
        }
      }
    }
  }
  if (!expectedComplete) {
    for (const p of expected.keys()) expected.set(p, { expectedHash: null, expectedExists: null });
  }
  const files = order.slice(0, MAX_PENDING_FILES).map((p) => ({
    path: p, preState: pre.get(p) ?? null, ...expected.get(p),
  }));
  return { files, fileSetComplete, expectedComplete };
}

/** Per-file fingerprint for multi_edit (sequential simulation). */
async function multiEditFiles(root, args) {
  const edits = Array.isArray(args.edits) ? args.edits : [];
  const editPaths = [...new Set(edits.map((e) => e?.path).filter((p) => typeof p === 'string' && p))];
  // Mirror the tool: args.path is the file edited, per-edit paths are
  // ignored when it is present. Without it, only a single distinct
  // edit path is derivable.
  const primary = typeof args.path === 'string' && args.path ? args.path
    : editPaths.length === 1 ? editPaths[0] : null;
  const paths = primary ? [primary] : editPaths;
  if (!paths.length) return { files: [], fileSetComplete: false, expectedComplete: false };
  const canon = [...new Set(paths.map((p) => canonical(root, p)))];
  const fileSetComplete = canon.length <= MAX_PENDING_FILES && canon.every((p) => contained(root, p));
  const editChars = edits.reduce((n, e) => n
    + (typeof e?.old_string === 'string' ? e.old_string.length : 0)
    + (typeof e?.new_string === 'string' ? e.new_string.length : 0), 0);
  let expectedComplete = Boolean(primary) && fileSetComplete
    && edits.length > 0 && edits.length <= MAX_EDITS && editChars <= MAX_EDIT_CHARS;
  const files = [];
  for (const p of canon.slice(0, MAX_PENDING_FILES)) {
    const entry = await fileState(root, p);
    let expectedHash = null; let expectedExists = null;
    if (expectedComplete && p === canon[0]) {
      const before = usableContent(entry);
      const after = before === null ? null : simulateEdits(before, edits);
      if (after === null) expectedComplete = false;
      else {
        try {
          // The tool writes the seam-guarded text, so hash that.
          expectedHash = sha256(guardWholeText({ path: p, text: after }).text);
          expectedExists = true;
        } catch { expectedComplete = false; }
      }
    }
    files.push({ path: p, preState: entry.state, expectedHash, expectedExists });
  }
  if (!expectedComplete) for (const f of files) { f.expectedHash = null; f.expectedExists = null; }
  return { files, fileSetComplete, expectedComplete };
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

const validSize = (v) => (v !== null && v !== undefined && typeof v !== 'boolean'
  && Number.isFinite(Number(v)) && Number(v) >= 0 && String(v).trim() !== ''
  ? Math.floor(Number(v)) : null);

function headerOf(headers, key) {
  try {
    if (headers && typeof headers.get === 'function') return headers.get(key);
    if (headers && typeof headers === 'object') {
      for (const k of Object.keys(headers)) if (k.toLowerCase() === key) return headers[k];
    }
  } catch { /* untrusted shape */ }
  return null;
}

/** sha256 from HEAD headers (Digest / x-amz-meta-sha256 / 64-hex etag). */
function headHash(headers) {
  const digest = String(headerOf(headers, 'digest') || '');
  const m = /sha-?256\s*=\s*"?([A-Za-z0-9+/=]+)"?/i.exec(digest);
  if (m) {
    if (validHash(m[1])) return validHash(m[1]);
    try {
      const hex = Buffer.from(m[1], 'base64').toString('hex');
      if (validHash(hex)) return hex;
    } catch { /* not base64 */ }
  }
  const meta = validHash(String(headerOf(headers, 'x-amz-meta-sha256') || '').trim());
  if (meta) return meta;
  const etag = String(headerOf(headers, 'etag') || '').trim().replace(/^W\//, '').replace(/^"|"$/g, '');
  return validHash(etag);
}

/**
 * Expected download size/hash (audit 471): explicit args first,
 * else a bounded HEAD when the caller supplies a fetch. Any
 * failure leaves both null, which assesses a changed file as
 * unknown (temp-compare), never landed on delta alone.
 */
async function downloadExpected(args, fetchFn, headTimeoutMs) {
  let expectedSize = validSize(args.expected_size ?? args.expectedSize ?? args.size);
  let expectedHash = validHash(args.expected_sha256 ?? args.expectedHash ?? args.sha256);
  if ((expectedSize !== null && expectedHash) || typeof fetchFn !== 'function' || !args.url) {
    return { expectedSize, expectedHash };
  }
  let url;
  try {
    url = new URL(String(args.url));
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return { expectedSize, expectedHash };
  } catch { return { expectedSize, expectedHash }; }
  try {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), Math.max(100, Math.min(headTimeoutMs || 5000, 15000)));
    try {
      const res = await fetchFn(url, { method: 'HEAD', redirect: 'follow', signal: ctl.signal });
      if (res && res.ok !== false && Number(res.status || 200) < 400) {
        if (expectedSize === null) expectedSize = validSize(headerOf(res.headers, 'content-length'));
        if (!expectedHash) expectedHash = headHash(res.headers);
      }
    } finally { clearTimeout(timer); }
  } catch { /* HEAD unavailable: expected stays unknown */ }
  return { expectedSize, expectedHash };
}

/**
 * Build the pending record BEFORE the call runs. Async because the
 * fingerprint reads disk; every failure degrades to a null
 * fingerprint, which assesses as unknown (never as unchanged).
 * `fetchFn` (bin passes proxyFetch) enables the download HEAD.
 */
/**
 * Audit 473/474/475 content scan: EVERY interpreter script in the
 * command (generic and test/build/verify/check-named alike) must
 * exist inside the workspace, be bounded-readable, and scan
 * local — transitively. Audit 475: entry-only scanning let
 * `check.mjs` import a sender (static, quoted dynamic import, or
 * createRequire) and assess unchanged-redo, double-sending on
 * resume. Local static/dynamic-quoted/require/createRequire and
 * Python imports are followed bounded (32 files, depth 8,
 * 256KB each); an unresolved import (missing relative file,
 * bare package, non-literal specifier) is unknown, never
 * unchanged. Returns { ok, reason }.
 */
const SCAN_MAX_FILES = 32;
const SCAN_MAX_DEPTH = 8;
const SCAN_MAX_BYTES = 256 * 1024;
const JS_BUILTINS = new Set(['fs', 'fs/promises', 'path', 'os', 'util', 'crypto', 'url',
  'stream', 'stream/promises', 'events', 'buffer', 'assert', 'assert/strict', 'timers',
  'timers/promises', 'querystring', 'string_decoder', 'zlib', 'perf_hooks', 'async_hooks',
  'module', 'test', 'readline', 'tty', 'diagnostics_channel', 'constants', 'punycode']);
const PY_STDLIB = new Set(['sys', 'json', 'pathlib', 're', 'math', 'collections', 'itertools',
  'typing', 'dataclasses', 'hashlib', 'time', 'datetime', 'csv', 'io', 'textwrap', 'argparse',
  'unittest', 'tempfile', 'shutil', 'glob', 'fnmatch', 'string', 'random', 'statistics',
  'decimal', 'fractions', 'enum', 'abc', 'contextlib', 'functools', 'operator', 'heapq',
  'bisect', 'array', 'struct', 'codecs', 'unicodedata', 'os', 'os.path', '__future__',
  'warnings', 'traceback', 'inspect', 'copy', 'pprint', 'difflib', 'calendar', 'locale',
  'platform', 'signal', 'threading', 'queue', 'atexit', 'weakref', 'types', 'numbers']);

/** Import specifiers in one file: { spec, kind } plus unresolved flag. */
function importSpecifiers(content, ext) {
  const specs = [];
  let unresolved = null;
  if (ext === '.py') {
    for (const m of content.matchAll(/^\s*from\s+(\.+[\w.]*|[\w.]+)\s+import\s+/gm)) {
      specs.push({ spec: m[1], kind: 'python-from' });
    }
    for (const m of content.matchAll(/^\s*import\s+([\w.]+(?:\s*,\s*[\w.]+)*)/gm)) {
      for (const part of m[1].split(',')) specs.push({ spec: part.trim(), kind: 'python' });
    }
    for (const m of content.matchAll(/\b(?:import_module|__import__)\s*\(\s*(['"])([^'"]+)\1\s*\)/g)) {
      specs.push({ spec: m[2], kind: 'python' });
    }
    if (/\b(?:import_module|__import__)\s*\(\s*[^'")\s]/.test(content)
      || /\b(?:import_module|__import__)\s*\(\s*(['"])[^'"]+\1\s*\+/.test(content)) {
      unresolved = 'non-literal/concatenated Python import';
    }
    return { specs, unresolved };
  }
  if (ext === '.sh' || ext === '.bash' || ext === '.zsh') {
    for (const m of content.matchAll(/^\s*(?:source|\.)\s+(['"]?)([\w./-]+)\1/gm)) {
      specs.push({ spec: m[2], kind: 'shell' });
    }
    if (/^\s*(?:source|\.)\s+[^\s]*\$/m.test(content)) unresolved = 'variable shell source';
    return { specs, unresolved };
  }
  if (ext === '.rb') {
    for (const m of content.matchAll(/\brequire_relative\s*\(?\s*(['"])([^'"]+)\1/g)) {
      specs.push({ spec: m[2].startsWith('.') ? m[2] : `./${m[2]}`, kind: 'js' });
    }
    for (const m of content.matchAll(/\brequire\s*\(?\s*(['"])([^'"]+)\1/g)) {
      specs.push({ spec: m[2], kind: 'js' });
    }
    return { specs, unresolved };
  }
  if (ext === '.php') {
    for (const m of content.matchAll(/\b(?:include|require)(?:_once)?\s*\(?\s*(['"])([^'"]+)\1/g)) {
      specs.push({ spec: m[2], kind: 'js' });
    }
    return { specs, unresolved };
  }
  // JS/TS family. Audit 476: import'./sender' (no space) is a
  // static import too — \s+ after import missed it entirely.
  for (const m of content.matchAll(/\b(?:import|export)(?:\s*[^'";]*?\bfrom\s*|\s*)(['"])([^'"]+)\1/g)) {
    specs.push({ spec: m[2], kind: 'js' });
  }
  for (const m of content.matchAll(/\bimport\s*\(\s*(['"])([^'"]+)\1\s*\)/g)) {
    specs.push({ spec: m[2], kind: 'js' });
  }
  for (const m of content.matchAll(/\brequire\s*\(\s*(['"])([^'"]+)\1\s*\)/g)) {
    specs.push({ spec: m[2], kind: 'js' });
  }
  // createRequire: the returned function loads like require. Track
  // its variable name(s); a literal call resolves, a non-literal
  // call is unresolved. An untracked createRequire result (passed
  // away, destructured) cannot be followed: unresolved.
  // Audit 476 aliases: import { createRequire as cr }, const s = r
  // (loader alias), const req = require — every alias loads too.
  const crNames = new Set(['createRequire']);
  for (const m of content.matchAll(/\bcreateRequire\s+as\s+([A-Za-z_$][\w$]*)/g)) crNames.add(m[1]);
  for (const m of content.matchAll(/\bcreateRequire\s*:\s*([A-Za-z_$][\w$]*)/g)) crNames.add(m[1]);
  const loaderVars = new Set();
  for (const name of crNames) {
    for (const m of content.matchAll(new RegExp(
      `\\b(?:const|let|var)\\s+([A-Za-z_$][\\w$]*)\\s*=\\s*(?:[\\w$.]+\\.)?${name}\\s*\\(`, 'g'))) {
      loaderVars.add(m[1]);
    }
    if (new RegExp(`\\b${name}\\s*\\(`).test(content)
      && ![...loaderVars].length) {
      unresolved = 'untracked createRequire';
    }
  }
  // Loader/require aliases, iterated: const s = r; const t = s;
  for (let round = 0; round < 4; round += 1) {
    let grew = false;
    for (const m of content.matchAll(/\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*([A-Za-z_$][\w$]*)\s*(?=[;,\n)]|$)/gm)) {
      if ((loaderVars.has(m[2]) || m[2] === 'require') && !loaderVars.has(m[1])) {
        loaderVars.add(m[1]); grew = true;
      }
    }
    for (const m of content.matchAll(/^\s*([A-Za-z_$][\w$]*)\s*=\s*([A-Za-z_$][\w$]*)\s*;?\s*$/gm)) {
      if ((loaderVars.has(m[2]) || m[2] === 'require') && !loaderVars.has(m[1])) {
        loaderVars.add(m[1]); grew = true;
      }
    }
    if (!grew) break;
  }
  for (const v of loaderVars) {
    const lit = new RegExp(`\\b${v}\\s*\\(\\s*(['"])([^'"]+)\\1\\s*\\)`, 'g');
    for (const m of content.matchAll(lit)) specs.push({ spec: m[2], kind: 'js' });
    const anyCall = new RegExp(`\\b${v}\\s*\\(\\s*([^'")\\s])`);
    if (anyCall.test(content)) unresolved = `non-literal ${v}() load via createRequire`;
  }
  // Audit 477 concatenated/template specifiers:
  // import('./sen' + 'der.mjs'), require(`./sender.cjs`) and
  // loader('./a' + b) are not single literals — the literal
  // regexes above never captured them and no unresolved flag
  // fired, so a sender import assessed local.
  const callArgLiteral = (name) => {
    for (const m of content.matchAll(new RegExp(`\\b${name.replace(/[$]/g, '\\$')}\\s*\\(`, 'g'))) {
      const rest = content.slice(m.index + m[0].length);
      if (!/^\s*(['"])[^'"]+\1\s*\)/.test(rest)) return false;
    }
    return true;
  };
  if (!callArgLiteral('require')) unresolved = 'non-literal/concatenated require()';
  if (!callArgLiteral('import')) unresolved = 'non-literal/concatenated dynamic import()';
  for (const v of loaderVars) {
    if (!callArgLiteral(v)) unresolved = `non-literal/concatenated ${v}() load via createRequire`;
  }
  return { specs, unresolved };
}

async function scanFileTree(entryAbs, entryRel, root, state) {
  const queue = [{ abs: entryAbs, rel: entryRel, depth: 0 }];
  while (queue.length) {
    const { abs, rel, depth } = queue.shift();
    if (state.visited.has(abs)) continue;
    state.visited.add(abs);
    if (state.visited.size > SCAN_MAX_FILES) {
      return { ok: false, reason: `script import tree past ${SCAN_MAX_FILES} files cannot be content-scanned local (bounded scan)` };
    }
    let content;
    try {
      const st = await fs.stat(abs);
      if (!st.isFile()) return { ok: false, reason: `script ${rel} is not a readable file` };
      if (st.size > SCAN_MAX_BYTES) return { ok: false, reason: `script ${rel} is too large to content-scan (${st.size} bytes)` };
      content = await fs.readFile(abs, 'utf8');
    } catch {
      return { ok: false, reason: `script ${rel} is unreadable/missing, so its content cannot prove it local` };
    }
    const ext = path.extname(abs).toLowerCase();
    if (ext === '.json') continue; // data, no code to follow
    if (!scriptContentLooksLocal(content)) {
      return { ok: false, reason: `script ${rel} content carries external-effect markers (network/process/send), test/build naming does not make it local` };
    }
    const { specs, unresolved } = importSpecifiers(content, ext);
    if (unresolved) {
      return { ok: false, reason: `script ${rel} has an unresolved import (${unresolved}), so its content cannot prove it local` };
    }
    for (const { spec, kind } of specs) {
      const resolved = await resolveImport(spec, kind, abs, root);
      if (resolved.builtin) continue;
      if (!resolved.abs) {
        return { ok: false, reason: `script ${rel} imports ${spec}, which is unresolved (missing local file or bare package), so its content cannot prove it local` };
      }
      if (depth + 1 > SCAN_MAX_DEPTH) {
        return { ok: false, reason: `script ${rel} import tree past depth ${SCAN_MAX_DEPTH} cannot be content-scanned local (bounded scan)` };
      }
      queue.push({ abs: resolved.abs, rel: resolved.rel, depth: depth + 1 });
    }
  }
  return { ok: true, reason: null };
}

async function resolveImport(spec, kind, fromAbs, root) {
  const rootAbs = path.resolve(root);
  const inside = (abs) => {
    const rel = path.relative(rootAbs, abs);
    return rel && rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel)
      ? rel.split(path.sep).join('/') : null;
  };
  const tryFile = async (abs) => {
    const rel = inside(abs);
    if (!rel) return null;
    // Audit 478/481: a symlinked import escaping the workspace
    // is not content-scanned local, however clean it reads.
    // Segment-resolve: './link/../x.mjs' reads the parent of
    // link's target, not the lexical namesake beside the link.
    const resolvedAbs = await resolveWorkspacePath(abs, '', root);
    if (!resolvedAbs) return null;
    try {
      const st = await fs.stat(resolvedAbs);
      if (st.isFile()) return { abs: resolvedAbs, rel };
      if (st.isDirectory()) {
        for (const idx of ['index.mjs', 'index.js', 'index.cjs', '__init__.py']) {
          const hit = await tryFile(`${abs}/${idx}`); // keep link/.. segments for segment-wise resolve
          if (hit) return hit;
        }
      }
    } catch { /* missing candidate */ }
    return null;
  };
  if (kind === 'python' || kind === 'python-from') {
    const top = spec.replace(/^\.+/, '').split('.')[0];
    if (!spec.startsWith('.') && PY_STDLIB.has(spec)) return { builtin: true };
    if (!spec.startsWith('.') && PY_STDLIB.has(top) && spec.split('.').length <= 2) return { builtin: true };
    const dots = /^\.+/.exec(spec)?.[0].length || 0;
    let base = path.dirname(fromAbs);
    for (let i = 1; i < dots; i += 1) base = path.dirname(base);
    const parts = spec.replace(/^\.+/, '').split('.').filter(Boolean);
    const candidates = [
      path.join(base, ...parts) + '.py',
      path.join(base, ...parts, '__init__.py'),
      path.join(rootAbs, ...parts) + '.py',
      path.join(rootAbs, ...parts, '__init__.py'),
    ];
    for (const c of candidates) {
      const hit = await tryFile(c);
      if (hit) return hit;
    }
    return {};
  }
  // JS/shell/ruby/php specifiers.
  if (spec.startsWith('node:')) {
    return JS_BUILTINS.has(spec.slice(5)) ? { builtin: true } : {};
  }
  if (JS_BUILTINS.has(spec)) return { builtin: true };
  if (/^(?:https?|data|file):/.test(spec)) return {};
  const isLocal = spec.startsWith('./') || spec.startsWith('../') || spec.startsWith('/')
    || kind === 'shell';
  if (!isLocal) return {}; // bare package: unresolved, never unchanged
  // Audit 481: string-join, never path.resolve — resolve lexically
  // cancels link/.. in the specifier before segment resolution.
  const baseAbs = path.isAbsolute(spec) ? spec
    : `${path.dirname(fromAbs)}/${spec}`;
  const exts = ['', '.mjs', '.js', '.cjs', '.ts', '.mts', '.cts', '.json', '.py', '.sh', '.rb', '.php'];
  for (const e of exts) {
    const hit = await tryFile(baseAbs + e);
    if (hit) return hit;
  }
  return {};
}

export async function interpreterScriptsScan(command, root, cwdRel = '') {
  const scripts = interpreterScripts(command);
  if (!scripts.length) return { ok: true, reason: null };
  if (!root) return { ok: false, reason: `script ${scripts[0]} cannot be content-scanned (no workspace root)` };
  const state = { visited: new Set() };
  for (const scriptPath of scripts) {
    // Audit 476: script paths resolve in the segment's tracked
    // cwd (cd sub && node check.mjs scans sub/check.mjs).
    const spot = contained(root, path.isAbsolute(scriptPath)
      ? scriptPath : path.posix.join(cwdRel, scriptPath));
    // Audit 481: resolve the raw script path segment-wise in its
    // tracked cwd — link/../check.mjs is the parent of link's
    // target, and scanning the lexical namesake proves nothing
    // about the file that actually runs.
    const resolvedAbs = await resolveWorkspacePath(scriptPath, cwdRel, root);
    if (!spot || !resolvedAbs) return { ok: false, reason: `script ${scriptPath} is outside the workspace (or symlinks out of it) and cannot be content-scanned local` };
    const verdict = await scanFileTree(resolvedAbs, spot.rel, root, state);
    if (!verdict.ok) return verdict;
  }
  return { ok: true, reason: null };
}
export async function genericScriptsScanLocal(command, root) {
  return (await interpreterScriptsScan(command, root)).ok;
}

/** Split a shell command on top-level && || ; | & (quote-aware).
 *  Audit 479: backslash-escaped separators (\; \| \&) are literal
 *  word chars to the shell, not segment boundaries. */
function splitShellSegments(command) {
  const segments = [];
  let cur = ''; let quote = null;
  const c = String(command || '');
  for (let i = 0; i < c.length; i += 1) {
    const ch = c[i];
    if (quote === "'") {
      cur += ch;
      if (ch === "'") quote = null;
      continue;
    }
    if (ch === '\\' && i + 1 < c.length) {
      // Outside single quotes a backslash escapes the next char
      // (in double quotes only $ ` " \\ newline, but keeping the
      // pair together is safe for splitting either way).
      cur += ch + c[i + 1]; i += 1; continue;
    }
    if (quote) {
      cur += ch;
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === "'" || ch === '"') { quote = ch; cur += ch; continue; }
    if ((ch === '&' && c[i + 1] === '&') || (ch === '|' && c[i + 1] === '|')) {
      segments.push(cur); cur = ''; i += 1; continue;
    }
    // Audit 478: &>file / >&2 are redirects, not segment splits.
    if (ch === '&' && (c[i + 1] === '>' || cur.endsWith('>'))) { cur += ch; continue; }
    if (ch === ';' || ch === '|' || ch === '&' || ch === '\n') {
      segments.push(cur); cur = ''; continue;
    }
    cur += ch;
  }
  segments.push(cur);
  return segments.map((seg) => seg.trim()).filter(Boolean);
}

/**
 * Audit 479 shell unescape: \/tmp is /tmp, \../out escapes,
 * link\/out writes through the symlink, -t\/tmp and
 * --output=\/tmp carry the outside path in a flag, and
 * find \/tmp -delete / sed -i ... \/tmp/f mutate outside —
 * every one assessed provably local because tokens kept the
 * backslash and containment saw a relative name. Unescape the
 * way the shell does: outside single quotes \\x is literal x;
 * inside double quotes only before $ ` " \\; single-quoted
 * text is literal. Quote chars are kept (segment-plain form)
 * or removed (token form) by the caller.
 */
function unescapeShellText(text) {
  const src = String(text ?? '');
  let out = ''; let quote = null;
  for (let i = 0; i < src.length; i += 1) {
    const ch = src[i];
    if (quote === "'") {
      out += ch;
      if (ch === "'") quote = null;
      continue;
    }
    if (ch === '\\' && i + 1 < src.length) {
      const next = src[i + 1];
      if (quote === '"' && !'$`"\\\n'.includes(next)) { out += ch; continue; }
      out += next; i += 1; continue;
    }
    if (ch === "'" || ch === '"') quote = quote === ch ? null : (quote ?? ch);
    out += ch;
  }
  return out;
}
const unescapeShellWord = (word) => unescapeShellText(word).replace(/^['"]|['"]$/g, '');

// Audit 476 whole-segment proof: a redirect proves nothing by
// itself (`./sender > out` assessed unchanged) — only a local
// HEAD verb (echo/cp/mkdir/sed -i/...) with a redirect is local.
// Exec wrappers (env/exec/timeout/xargs/find -exec/tar
// --to-command) run an unscanned command: unknown. cd tracks
// cwd for later segments (cd sub && npm test resolves sub's
// package.json, not the root's). npm pre/post lifecycle and
// make include/-C bodies are scanned; unresolved npm/make is
// unknown, never lexical-local. cargo/pytest/go/npm ci run
// build.rs/conftest/TestMain/lifecycle code that cannot be
// content-scanned here: unknown.
const READ_ONLY_SEGMENT = /^(?:echo|printf|ls|cat|pwd|true|false|test|\[|head|tail|wc|grep|rg|stat|file|which|type|date|whoami|hostname|printenv|sort|uniq|cut|tr|diff|md5sum|sha256sum|basename|dirname|realpath|readlink|du|df|ps|sleep)\b/;
const LOCAL_VERB_SEGMENT = /^(?:cp|mv|mkdir|rmdir|touch|rm|ln|chmod|chown|truncate|tee|install|dd|zip|unzip|gzip|gunzip)\b|^(?:sed\s+(?:-\w*i|--in-place)|perl\s+-\w*i)\b|^git\s+(?:add|restore|stash|reset|rm|mv|init|apply|status|diff|log|show)\b/;
const EXEC_WRAPPER = /^(?:env|exec|command|builtin|nohup|timeout|nice|stdbuf|xargs|sudo|doas|time|watch|parallel|setsid|ionice|chrt|taskset|flock)\b/;
// Audit 483: leading VAR=value assignments can load code or redirect
// interpreters (BASH_ENV, NODE_OPTIONS, LD_PRELOAD, PATH...). Never strip
// those silently; benign assignments stay scannable.
const EXEC_ENV_ASSIGN = /^(?:PATH|BASH_ENV|ENV|NODE_OPTIONS|NODE_PATH|NODE_REPL_EXTERNAL_MODULE|LD_.*|PYTHONPATH|PYTHONSTARTUP|PYTHONHOME|PYTHONUSERBASE|PERL5(?:OPT|LIB)|RUBYOPT|RUBYLIB|SHELLOPTS|BASHOPTS|BASH_FUNC_.*|CDPATH|IFS|GLOBIGNORE|POSIXLY_CORRECT|PROMPT_COMMAND|GIT_DIR|GIT_WORK_TREE|GIT_CONFIG(?:_GLOBAL|_SYSTEM)?|GIT_EXEC_PATH|GIT_SSH(?:_COMMAND)?|GIT_ASKPASS|GIT_PAGER|PAGER|LESSOPEN|LESSCLOSE|EDITOR|VISUAL|BROWSER|SSH_ASKPASS|TMPDIR|HOME|SHELL)$/;

/** Shell tokens: quotes removed, backslash escapes resolved
 *  (audit 479), quoted+unquoted fragments join one word. */
function shellTokens(segment) {
  const src = String(segment ?? '');
  const out = [];
  let cur = null; let quote = null;
  for (let i = 0; i < src.length; i += 1) {
    const ch = src[i];
    if (quote === "'") {
      if (ch === "'") quote = null;
      else cur += ch;
      continue;
    }
    if (ch === '\\' && i + 1 < src.length) {
      const next = src[i + 1];
      if (quote === '"' && !'$`"\\'.includes(next)) { cur = (cur ?? '') + ch; continue; }
      cur = (cur ?? '') + next; i += 1; continue;
    }
    if (quote) {
      if (ch === quote) quote = null;
      else cur += ch;
      continue;
    }
    if (ch === "'" || ch === '"') { quote = ch; cur = cur ?? ''; continue; }
    if (/\s/.test(ch)) {
      if (cur !== null) { out.push(cur); cur = null; }
      continue;
    }
    cur = (cur ?? '') + ch;
  }
  if (cur !== null) out.push(cur);
  return out;
}

/**
 * Quote-aware redirect scan (audit 478): no-space redirects
 * (echo hi>/tmp/out, cp a b>out, sort x 2>/tmp/err, echo hi
 * &>out) were invisible to the whitespace-anchored regex, so an
 * outside redirect beside a provable segment assessed unchanged.
 * Returns { stripped, targets: [{op, target, output}] }.
 */
function scanRedirects(segment) {
  const src = String(segment);
  const targets = [];
  let stripped = '';
  let quote = null;
  for (let i = 0; i < src.length; i += 1) {
    const ch = src[i];
    if (quote === "'") {
      stripped += ch;
      if (ch === "'") quote = null;
      continue;
    }
    // Audit 479: an escaped \> \< \& is a literal word char, and
    // a redirect target may itself be escaped (> \/tmp/out,
    // >\/tmp/out, &> \../out) — the target the shell opens is
    // the unescaped path.
    if (ch === '\\' && i + 1 < src.length) {
      stripped += ch + src[i + 1]; i += 1; continue;
    }
    if (quote) {
      stripped += ch;
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === "'" || ch === '"') { quote = ch; stripped += ch; continue; }
    const rest = src.slice(i);
    const m = /^(&>>?|\d*>>?|\d*<<<|\d*<<|\d*<)/.exec(rest);
    if (m && (m[1].includes('>') || m[1].includes('<'))) {
      const op = m[1];
      let j = i + op.length;
      while (j < src.length && /\s/.test(src[j])) j += 1;
      let target = '';
      if (src[j] === '&' && /[\d-]/.test(src[j + 1] || '')) {
        target = src.slice(j, j + 2); j += 2;
      } else if (src[j] === '"' || src[j] === "'") {
        const q = src[j];
        let k = j + 1; let raw = '';
        while (k < src.length && src[k] !== q) {
          if (q === '"' && src[k] === '\\' && k + 1 < src.length
            && '$`"\\'.includes(src[k + 1])) { raw += src[k + 1]; k += 2; continue; }
          raw += src[k]; k += 1;
        }
        // Quoted target may carry an unquoted escaped tail:
        // > "/tmp"/out, > 'out'\/more — consume joined fragments.
        let tail = '';
        let t = k + 1;
        while (t < src.length && !/[\s;|&]/.test(src[t])) {
          if (src[t] === '\\' && t + 1 < src.length) { tail += src[t + 1]; t += 2; continue; }
          tail += src[t]; t += 1;
        }
        target = raw + tail;
        j = t;
      } else {
        let raw = '';
        while (j < src.length && !/[\s;|&]/.test(src[j])) {
          if (src[j] === '\\' && j + 1 < src.length) { raw += src[j + 1]; j += 2; continue; }
          if (src[j] === "'" || src[j] === '"') {
            const q = src[j]; j += 1;
            while (j < src.length && src[j] !== q) { raw += src[j]; j += 1; }
            j += 1; continue;
          }
          raw += src[j]; j += 1;
        }
        target = raw;
      }
      const output = op.includes('>') && !/^&\d+$/.test(target) && target !== '&-';
      targets.push({ op, target, output });
      stripped += ' ';
      i = j - 1;
      continue;
    }
    stripped += ch;
  }
  return { stripped: stripped.replace(/\s+/g, ' ').trim(), targets };
}

/** Segment with redirects stripped: the head decides locality. */
function stripRedirects(segment) {
  return scanRedirects(segment).stripped;
}

/**
 * Resolved npm/yarn/pnpm/bun script bodies including pre/post
 * lifecycle (audit 476: pretest sender beside a clean test body
 * assessed unchanged), or null when unresolvable. cwdRel is the
 * segment's tracked cwd inside the workspace.
 */
async function resolvePackageScript(segment, root, cwdRel = '') {
  const tokens = shellTokens(segment);
  const tool = tokens[0];
  if (!['npm', 'yarn', 'pnpm', 'bun'].includes(tool)) return undefined;
  let name = null;
  if (tokens[1] === 'run' && tokens[2]) name = tokens[2];
  else if (tokens[1] === 'test') name = 'test';
  else if (tool !== 'npm' && tokens[1] && !tokens[1].startsWith('-')
    && !['install', 'ci', 'add', 'remove', 'exec', 'dlx', 'create'].includes(tokens[1])) name = tokens[1];
  if (!name) return undefined;
  if (!root) return null;
  try {
    const pkg = JSON.parse(await fs.readFile(path.join(root, cwdRel, 'package.json'), 'utf8'));
    const bodies = [];
    for (const key of [`pre${name}`, name, `post${name}`]) {
      const body = pkg?.scripts?.[key];
      if (typeof body === 'string' && body.trim()) bodies.push(body);
      else if (key === name) return null; // named script missing: unresolved
    }
    return bodies;
  } catch { return null; }
}

/** Parse one Makefile (+ includes) into target -> {recipes, prereqs}. */
async function parseMakefile(dirAbs, fileAbs, root, seen, depth = 0) {
  const targets = new Map();
  let missingInclude = false;
  let defaultGoal = null;
  let firstTarget = null;
  if (depth > 4 || seen.has(fileAbs)) return { targets, missingInclude, defaultGoal, firstTarget };
  seen.add(fileAbs);
  let text;
  try { text = await fs.readFile(fileAbs, 'utf8'); } catch {
    return { targets, missingInclude: true, defaultGoal, firstTarget };
  }
  const lines = text.split(/\r?\n/);
  let current = null;
  for (const line of lines) {
    const inc = /^(-?include|sinclude)\s+(.+)$/.exec(line.trim());
    if (inc && !line.startsWith('\t')) {
      for (const rel of inc[2].split(/\s+/).filter(Boolean)) {
        if (/\$/.test(rel)) { missingInclude = true; continue; }
        const incAbs = path.resolve(dirAbs, rel);
        const spot = contained(root, path.relative(path.resolve(root), incAbs));
        if (!spot) { missingInclude = true; continue; }
        const sub = await parseMakefile(path.dirname(incAbs), incAbs, root, seen, depth + 1);
        if (sub.missingInclude && inc[1] === 'include') missingInclude = true;
        for (const [name, entry] of sub.targets) {
          const hit = targets.get(name) || { recipes: [], prereqs: [] };
          hit.recipes.push(...entry.recipes);
          hit.prereqs.push(...entry.prereqs);
          targets.set(name, hit);
        }
        if (!defaultGoal && sub.defaultGoal) defaultGoal = sub.defaultGoal;
        if (!firstTarget && sub.firstTarget) firstTarget = sub.firstTarget;
      }
      current = null;
      continue;
    }
    const goal = /^\.DEFAULT_GOAL\s*[:?+]?=\s*(\S+)/.exec(line.trim());
    if (goal) { defaultGoal = goal[1]; continue; }
    const head = /^([^\s:=#][^:=#]*?)\s*:(?!=)\s*(.*)$/.exec(line);
    if (head && !line.startsWith('\t') && !/^\w+\s*[:?+]?=/.test(line)) {
      const names = head[1].trim().split(/\s+/).filter(Boolean);
      const prereqs = head[2].split(/\s+/).filter(Boolean)
        .filter((p) => !p.startsWith('|'));
      current = [];
      for (const name of names) {
        if (!firstTarget && !name.startsWith('.')) firstTarget = name;
        const entry = targets.get(name) || { recipes: [], prereqs: [] };
        entry.prereqs.push(...prereqs);
        targets.set(name, entry);
        current.push(entry);
      }
      continue;
    }
    if (current && line.startsWith('\t')) {
      const recipe = line.trim().replace(/^[@+-]+/, '');
      if (recipe) for (const entry of current) entry.recipes.push(recipe);
      continue;
    }
    if (line.trim() && !line.startsWith('#')) current = null;
  }
  return { targets, missingInclude, defaultGoal, firstTarget };
}

/**
 * Resolved make recipe lines (audit 476: -C dir, -f file and
 * include directives followed; a sender in an included file or
 * a subdir Makefile assessed unchanged before), or null when
 * unresolvable. Returns { recipes, dirRel }.
 */
async function resolveMakeRecipe(segment, root, cwdRel = '') {
  const tokens = shellTokens(segment);
  if (tokens[0] !== 'make' && tokens[0] !== 'gmake') return undefined;
  if (!root) return null;
  let dirRel = cwdRel;
  let makefile = null;
  const wanted = [];
  for (let i = 1; i < tokens.length; i += 1) {
    const t = tokens[i];
    if (t === '-C' && tokens[i + 1]) { dirRel = path.posix.join(dirRel, tokens[i + 1]); i += 1; continue; }
    if (t.startsWith('-C') && t.length > 2) { dirRel = path.posix.join(dirRel, t.slice(2)); continue; }
    if (t === '-f' && tokens[i + 1]) { makefile = tokens[i + 1]; i += 1; continue; }
    if (t.startsWith('-f') && t.length > 2) { makefile = t.slice(2); continue; }
    if (/^[A-Za-z_][\w]*=/.test(t)) return null; // variable override can rewrite recipes
    if (t.startsWith('-')) {
      if (/^-[a-zA-Z]*[eE]$/.test(t) || t === '--eval') return null;
      continue; // -j4, -s, -k, --jobs=4: no recipe change
    }
    wanted.push(t);
  }
  const dirAbs = path.resolve(root, dirRel);
  if (!contained(root, dirRel || '.') && dirRel) return null;
  let fileAbs = null;
  const candidates = makefile ? [path.resolve(dirAbs, makefile)]
    : ['GNUmakefile', 'makefile', 'Makefile'].map((f) => path.join(dirAbs, f));
  for (const c of candidates) {
    try { await fs.stat(c); fileAbs = c; break; } catch { /* next */ }
  }
  if (!fileAbs) return null;
  const parsed = await parseMakefile(dirAbs, fileAbs, root, new Set());
  if (parsed.missingInclude) return null;
  const names = wanted.length ? wanted
    : [parsed.defaultGoal || parsed.firstTarget].filter(Boolean);
  if (!names.length) return null;
  const recipes = [];
  const seenTargets = new Set();
  const walk = (name, depth) => {
    if (depth > 8) return false;
    if (seenTargets.has(name)) return true;
    seenTargets.add(name);
    const entry = parsed.targets.get(name);
    if (!entry) {
      // A prerequisite that is a plain file needs no recipe; a
      // wanted target with no rule is unresolved. Pattern rules
      // (%) can build it with unscanned recipes: unresolved.
      if ([...parsed.targets.keys()].some((k) => k.includes('%'))) return false;
      return !wanted.includes(name);
    }
    for (const pre of entry.prereqs) {
      if (/^[\w./-]+$/.test(pre) && parsed.targets.has(pre)) {
        if (!walk(pre, depth + 1)) return false;
      }
    }
    recipes.push(...entry.recipes);
    return true;
  };
  for (const name of names) if (!walk(name, 0)) return null;
  return { recipes, dirRel };
}

const EXEC_FLAG = /--(?:compress-program|to-command|use-compress-program|checkpoint-action\s*=\s*exec|exec|program|pager|open-files-in-pager|use-program)\b|\s-(?:exec|execdir|ok|okdir)\b/;
const GIT_HOOK_SUBCOMMAND = /^(?:commit|merge|rebase|cherry-pick|revert|am|checkout|switch)\b/;
const MUTATING_VERB = new Set(['cp', 'mv', 'mkdir', 'rmdir', 'touch', 'rm', 'ln', 'chmod',
  'chown', 'truncate', 'tee', 'install', 'dd', 'zip', 'unzip', 'gzip', 'gunzip', 'tar', 'bsdtar', 'sed', 'perl']);

/** True when a mutating path argument escapes the workspace. */
function pathOutsideWorkspace(token, cwdRel, root) {
  const t = unescapeShellWord(String(token ?? '').replace(/^['"]|['"]$/g, ''));
  if (!t || t === '/dev/null' || t === '-') return false;
  if (/^(?:of|if|file|directory)=/.test(t)) return pathOutsideWorkspace(t.split('=').slice(1).join('='), cwdRel, root);
  if (t.startsWith('~') || t.includes('$')) return true;
  if (path.isAbsolute(t)) return !root || !contained(root, t);
  const joined = path.posix.normalize(path.posix.join(cwdRel || '', t));
  return joined === '..' || joined.startsWith('../');
}

/**
 * Audit 478/481 symlink containment: lexical containment is not
 * containment when a path component is a symlink out of the
 * workspace (echo > link/out, cp x link/out, find link -delete
 * with link -> /tmp). Audit 481: path.resolve() also lexically
 * CANCELS link/.. back to the workspace, but the kernel resolves
 * link first, so link/../evil lands in the PARENT of link's
 * target — echo/cp/mv/cd through link/.. all assessed provably
 * local while landing outside. Resolution is segment-wise:
 * walk one component at a time, expand each symlink in place
 * (broken links via readlink, so a dangling link to outside is
 * still outside), and let '..' pop the RESOLVED path, never the
 * lexical one. followFinal=false (rm/mv SOURCE, ln name) keeps
 * the final symlink itself local; every earlier component and
 * a trailing slash/dot still resolve through it.
 */
async function realRootOf(root) {
  if (!root) return null;
  try { return await fs.realpath(root); } catch { return path.resolve(root); }
}
async function resolveSegmentWise(start, segments, followFinal) {
  let current = start;
  let queue = [...segments];
  let expansions = 0;
  while (queue.length) {
    const seg = queue.shift();
    if (seg === '' || seg === '.') continue;
    if (seg === '..') { current = path.dirname(current); continue; }
    const candidate = path.join(current, seg);
    let st = null;
    try { st = await fs.lstat(candidate); } catch (err) {
      if (err?.code !== 'ENOENT' && err?.code !== 'ENOTDIR') return null;
    }
    const isFinal = queue.every((s) => s === '');
    if (st?.isSymbolicLink() && (followFinal || !isFinal)) {
      expansions += 1;
      if (expansions > 40) return null; // symlink loop: unprovable
      let target;
      try { target = await fs.readlink(candidate); } catch { return null; }
      if (path.isAbsolute(target)) current = path.parse(target).root;
      queue = [...target.split('/'), ...queue];
      continue;
    }
    current = candidate;
  }
  return current;
}
/** Segment-resolved absolute path for a token, or null when it
 *  escapes the workspace / cannot be proven contained. */
async function resolveWorkspacePath(token, cwdRel, root, { followFinal = true } = {}) {
  const t = unescapeShellWord(String(token ?? '').replace(/^['"]|['"]$/g, ''));
  if (!t || t === '/dev/null' || t === '-') return null;
  if (/^(?:of|if|file|directory)=/.test(t)) {
    return resolveWorkspacePath(t.split('=').slice(1).join('='), cwdRel, root, { followFinal });
  }
  if (!root || t.startsWith('~') || t.includes('$')) return null;
  const realRoot = await realRootOf(root);
  const resolved = path.isAbsolute(t)
    ? await resolveSegmentWise(path.parse(t).root, t.split('/'), followFinal)
    : await resolveSegmentWise(realRoot,
      [...String(cwdRel || '').split('/'), ...t.split('/')], followFinal);
  if (!resolved) return null;
  const rel = path.relative(realRoot, resolved);
  if (rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) return null;
  return resolved;
}
async function pathEscapesWorkspace(token, cwdRel, root, { followFinal = true } = {}) {
  const t = unescapeShellWord(String(token ?? '').replace(/^['"]|['"]$/g, ''));
  if (!t || t === '/dev/null' || t === '-') return false;
  if (/^(?:of|if|file|directory)=/.test(t)) {
    return pathEscapesWorkspace(t.split('=').slice(1).join('='), cwdRel, root, { followFinal });
  }
  if (pathOutsideWorkspace(t, cwdRel, root)) return true;
  if (!root) return false;
  return (await resolveWorkspacePath(t, cwdRel, root, { followFinal })) === null;
}

/**
 * Audit 478 flag-carried paths: cp -t/tmp, cp
 * --target-directory=/tmp, sort -o /tmp/out, sort --output=/tmp,
 * tar -C /tmp, unzip -d/tmp all hid the mutating path inside a
 * flag the old arg filter dropped or treated as a local name.
 * Extract every known output/target flag value, attached,
 * separate or =joined, plus any --flag=<outside-looking path>.
 */
const FLAG_PATHS = {
  cp: { short: 't', long: ['target-directory'] },
  mv: { short: 't', long: ['target-directory'] },
  install: { short: 't', long: ['target-directory'] },
  ln: { short: 't', long: ['target-directory'] },
  sort: { short: 'o', long: ['output'] },
  tar: { short: 'fC', long: ['file', 'directory'] },
  bsdtar: { short: 'fC', long: ['file', 'directory'] },
  unzip: { short: 'd', long: [] },
  zip: { short: '', long: ['out'] },
  split: { short: '', long: [] },
  csplit: { short: 'f', long: ['prefix'] },
  tee: { short: '', long: [] },
  dd: { short: '', long: [] },
  truncate: { short: 'r', long: ['reference'] },
  find: { short: '', long: [] },
  sed: { short: '', long: [] },
  perl: { short: '', long: [] },
};
function flagPathValues(head, tokens) {
  const spec = FLAG_PATHS[head] || { short: '', long: [] };
  const values = [];
  for (let i = 1; i < tokens.length; i += 1) {
    const t = tokens[i];
    if (t === '--') break;
    const longEq = /^--([a-z][a-z-]*)=(.+)$/.exec(t);
    if (longEq) {
      const [, name, value] = longEq;
      if (spec.long.includes(name)
        || /^(?:output|target|dest|destination|directory|dir|file|path|prefix)/.test(name)
        || value.startsWith('/') || value.startsWith('~/') || value.startsWith('../')) {
        values.push(value);
      }
      continue;
    }
    if (t.startsWith('--')) {
      const name = t.slice(2);
      if (spec.long.includes(name) && tokens[i + 1]) { values.push(tokens[i + 1]); i += 1; }
      continue;
    }
    const short = /^-([a-zA-Z]+)(.*)$/.exec(t);
    if (short && spec.short) {
      const [, cluster, rest] = short;
      for (let k = 0; k < cluster.length; k += 1) {
        if (!spec.short.includes(cluster[k])) continue;
        const attached = cluster.slice(k + 1) + rest;
        if (attached) values.push(attached.replace(/^=/, ''));
        else if (tokens[i + 1]) { values.push(tokens[i + 1]); i += 1; }
        break;
      }
    }
    if (/^(?:of|if)=/.test(t)) values.push(t.split('=').slice(1).join('='));
  }
  return values;
}

/** Positional args with known flag values consumed. */
function positionalArgs(head, tokens) {
  const spec = FLAG_PATHS[head] || { short: '', long: [] };
  const out = [];
  let noMoreFlags = false;
  for (let i = 1; i < tokens.length; i += 1) {
    const t = tokens[i];
    if (!noMoreFlags && t === '--') { noMoreFlags = true; continue; }
    if (!noMoreFlags && t.startsWith('--')) {
      const name = t.slice(2).split('=')[0];
      if (!t.includes('=') && spec.long.includes(name)) i += 1;
      continue;
    }
    if (!noMoreFlags && /^-[a-zA-Z]/.test(t)) {
      const cluster = /^-([a-zA-Z]+)/.exec(t)[1];
      const flagAt = [...cluster].findIndex((c) => spec.short.includes(c));
      if (flagAt !== -1 && flagAt === cluster.length - 1 && t === `-${cluster}`) i += 1;
      continue;
    }
    out.push(t);
  }
  return out;
}

/**
 * Audit 475/476 whole-command local proof: every compound
 * segment must be provably local — a content-scanned
 * interpreter script (transitive), a resolved npm lifecycle /
 * make body scanned the same way in its tracked cwd, a local
 * file verb head, or a read-only segment beside at least one
 * provable segment. Exec wrappers, unknown binaries, unresolved
 * npm/make, and cargo/pytest/go/npm-ci (unscannable lifecycle
 * code) are never unchanged-redo.
 */
export async function commandLocalScan(command, root, depth = 0, cwdRel = '') {
  const c = String(command || '').trim();
  if (!c) return { ok: false, reason: 'this bash call has no provable local file effect' };
  if (depth > 3) return { ok: false, reason: 'npm/make script nesting past the bounded scan depth cannot prove it local' };
  if (/\$\(|`/.test(c)) {
    return { ok: false, reason: 'command substitution in this bash call cannot be content-scanned local' };
  }
  if (/<\(|>\(/.test(c)) {
    return { ok: false, reason: 'process substitution in this bash call cannot be content-scanned local' };
  }
  // find -exec/-ok runs an unscanned command per match.
  if (/\bfind\b[^;|&]*\s-(?:exec|execdir|ok|okdir)\b/.test(unescapeShellText(c))) {
    return { ok: false, reason: 'find -exec runs a command that cannot be content-scanned local' };
  }
  const segments = splitShellSegments(c);
  let provable = false;
  let cwd = cwdRel;
  let cwdUnknown = false;
  for (const rawSegment of segments) {
    let segment = rawSegment.trim().replace(/^\(+/, '').replace(/\)+$/, '').trim();
    const assignments = /^(?:[A-Za-z_][\w]*=\S+\s+)+/.exec(segment);
    if (assignments) {
      const names = [...assignments[0].trim().matchAll(/(?:^|\s)([A-Za-z_][\w]*)=/g)].map((m) => m[1]);
      const dangerous = names.find((n) => EXEC_ENV_ASSIGN.test(n));
      if (dangerous) {
        return { ok: false, reason: `segment "${oneLine(segment, 60)}" sets ${dangerous}, which can alter code execution and cannot be content-scanned local` };
      }
      segment = segment.slice(assignments[0].length).trim();
    }
    if (!segment) continue;
    if (isExternalCommand(segment)) {
      return { ok: false, reason: `segment "${oneLine(segment, 60)}" is an external effect (send/notify/gh/termux/sms/network lexical)` };
    }
    const head = shellTokens(stripRedirects(segment))[0] || '';
    const plain = unescapeShellText(segment); // audit 479: \cp, \/dev\/tcp, --compress\-program spell the same
    // Audit 477 network device files: echo > /dev/tcp/host/port
    // and cat < /dev/udp/... are network sends wearing a redirect.
    if (/\/dev\/(?:tcp|udp)\//.test(plain)) {
      return { ok: false, reason: `segment "${oneLine(segment, 60)}" uses a /dev/tcp or /dev/udp network device, not a local file effect` };
    }
    if (/\/dev\/(?!null\b)/.test(plain)) {
      return { ok: false, reason: `segment "${oneLine(segment, 60)}" touches a /dev device that cannot be content-scanned local` };
    }
    // Audit 477 exec flags: sort --compress-program=./sender,
    // grep --open-files-in-pager, tar --to-command run a command.
    if (EXEC_FLAG.test(plain) || (head === 'sort' && /--compress-program/.test(plain))) {
      return { ok: false, reason: `segment "${oneLine(segment, 60)}" carries an exec flag that runs an unscanned command` };
    }
    // Audit 477 git hooks: commit/merge/rebase/cherry-pick/
    // revert/am/checkout/switch run .git/hooks/* (pre-commit,
    // post-checkout...) which are never content-scanned here.
    // -c core.hooksPath / GIT_DIR rewrites where hooks live.
    if (head === 'git') {
      const gitTokens = shellTokens(stripRedirects(segment));
      const sub = gitTokens.find((t, i) => i > 0 && !t.startsWith('-'));
      if (GIT_HOOK_SUBCOMMAND.test(sub || '')
        || gitTokens.some((t) => t === '-c' || t.startsWith('--config') || /hooksPath/i.test(t))
        || /\bGIT_(?:DIR|WORK_TREE|HOOKS)/.test(rawSegment)) {
        return { ok: false, reason: `segment "${oneLine(segment, 60)}" runs git ${sub || ''} which executes unscanned git hooks` };
      }
    }
    // Audit 477/478 sed e/w: EVERY script is scanned — repeated
    // -e, --expression, attached -eSCRIPT and the positional
    // script. sed -i -e 's/x/y/' -e 'e./sender' hid the exec in
    // the second script while the first looked plain. Only plain
    // substitutions (g/p/digit flags) are provably local; -f
    // script files are unscanned.
    if (head === 'sed') {
      const sedTokens = shellTokens(stripRedirects(segment));
      const scripts = [];
      let scriptFile = false;
      let noMoreFlags = false;
      for (let i = 1; i < sedTokens.length; i += 1) {
        const t = sedTokens[i];
        if (!noMoreFlags && t === '--') { noMoreFlags = true; continue; }
        if (!noMoreFlags && (t === '-e' || t === '--expression')) {
          if (sedTokens[i + 1] !== undefined) { scripts.push(sedTokens[i + 1]); i += 1; }
          continue;
        }
        if (!noMoreFlags && t.startsWith('--expression=')) { scripts.push(t.slice('--expression='.length)); continue; }
        if (!noMoreFlags && (t === '-f' || t === '--file' || t.startsWith('--file='))) { scriptFile = true; continue; }
        if (!noMoreFlags && /^-[a-zA-Z]+/.test(t)) {
          const cluster = /^-([a-zA-Z]+)/.exec(t)[1];
          const rest = t.slice(1 + cluster.length);
          if (cluster.includes('f')) { scriptFile = true; continue; }
          const eAt = cluster.indexOf('e');
          if (eAt !== -1) {
            const attached = cluster.slice(eAt + 1) + rest;
            if (attached) scripts.push(attached);
            else if (sedTokens[i + 1] !== undefined) { scripts.push(sedTokens[i + 1]); i += 1; }
          }
          continue;
        }
        if (!scripts.length) scripts.push(t);
      }
      const plainSub = (script) => /^s([^a-zA-Z0-9\s\\])(?:\\.|[^\\])*?\1(?:\\.|[^\\])*?\1[gp0-9]*$/.test(script);
      if (scriptFile || !scripts.length || !scripts.every(plainSub)) {
        return { ok: false, reason: `segment "${oneLine(segment, 60)}" runs a sed script that is not a plain in-place substitution (e/w commands execute or write unscanned)` };
      }
    }
    if (head === 'awk' || head === 'gawk' || head === 'mawk') {
      return { ok: false, reason: `segment "${oneLine(segment, 60)}" runs awk, whose system()/getline commands cannot be content-scanned local` };
    }
    // Audit 477/478 outside-workspace mutation: mutating verbs,
    // redirect targets (spaced or not), flag-carried paths
    // (cp -t, sort -o, tar -C, unzip -d) and find roots/outputs
    // must realpath-contain inside the workspace — a symlinked
    // component escaping out is invisible to the fingerprint.
    {
      const tokens = shellTokens(stripRedirects(segment));
      const { targets } = scanRedirects(segment);
      for (const { target, output } of targets) {
        if (!output) continue;
        if (cwdUnknown && !path.isAbsolute(target)) {
          return { ok: false, reason: `segment "${oneLine(segment, 60)}" redirects in an unknown cwd, invisible to the git fingerprint` };
        }
        if (await pathEscapesWorkspace(target, cwd, root)) {
          return { ok: false, reason: `segment "${oneLine(segment, 60)}" redirects outside the workspace (${target}), invisible to the git fingerprint` };
        }
      }
      // Archive extraction: member names/symlinks are unknown, so
      // tar -x / unzip can write anywhere the archive says.
      if (head === 'tar' || head === 'bsdtar' || head === 'unzip') {
        const args = tokens.slice(1);
        const tarMode = head === 'unzip' ? null
          : (args.find((t) => /^-[a-zA-Z]+$/.test(t) || /^[a-zA-Z]+$/.test(t)) || '');
        const extracting = head === 'unzip'
          ? !args.some((t) => /^-[a-zA-Z]*[ltpv][a-zA-Z]*$/.test(t))
          : /--extract|--get/.test(plain) || (tarMode && tarMode.replace(/^-/, '').includes('x'));
        if (extracting) {
          return { ok: false, reason: `segment "${oneLine(segment, 60)}" extracts an archive whose member paths/symlinks cannot be proven contained` };
        }
      }
      if (head === 'find') {
        const args = tokens.slice(1);
        const mutating = args.some((t) => ['-delete', '-fprint', '-fprint0', '-fprintf', '-fls'].includes(t));
        if (mutating) {
          if (args.includes('-L') || args.includes('-follow')) {
            return { ok: false, reason: `segment "${oneLine(segment, 60)}" follows symlinks while mutating, so find roots cannot be proven contained` };
          }
          const roots = [];
          for (let i = 0; i < args.length; i += 1) {
            const t = args[i];
            if (['-H', '-L', '-P'].includes(t)) continue;
            if (t === '-D' || t === '-O') { i += 1; continue; }
            if (t.startsWith('-') || t === '!' || t === '(') break;
            roots.push(t);
          }
          for (const rootPath of (roots.length ? roots : ['.'])) {
            if ((cwdUnknown && !path.isAbsolute(rootPath))
              || await pathEscapesWorkspace(rootPath, cwd, root)) {
              return { ok: false, reason: `segment "${oneLine(segment, 60)}" mutates a find root outside the workspace (${rootPath}), invisible to the git fingerprint` };
            }
          }
          for (let i = 0; i < args.length; i += 1) {
            if (['-fprint', '-fprint0', '-fprintf', '-fls'].includes(args[i]) && args[i + 1]) {
              if (await pathEscapesWorkspace(args[i + 1], cwd, root)) {
                return { ok: false, reason: `segment "${oneLine(segment, 60)}" writes find output outside the workspace (${args[i + 1]})` };
              }
            }
          }
        }
      }
      const flagValues = flagPathValues(head, tokens);
      for (const value of flagValues) {
        if ((cwdUnknown && !path.isAbsolute(value))
          || await pathEscapesWorkspace(value, cwd, root)) {
          return { ok: false, reason: `segment "${oneLine(segment, 60)}" mutates a flag path outside the workspace (${value}), invisible to the git fingerprint` };
        }
      }
      if (MUTATING_VERB.has(head) || head === 'sort' || head === 'uniq') {
        let args = head === 'sort' ? []
          : head === 'uniq' ? positionalArgs(head, tokens).slice(1, 2)
            : positionalArgs(head, tokens);
        if (head === 'tar' || head === 'bsdtar') {
          // Old-style mode word (tar cf out.tar in) is not a path;
          // -f archive and -C dir already rode flagPathValues.
          args = args.filter((t, i) => !(i === 0 && /^[a-zA-Z]+$/.test(t)));
        }
        // Audit 481: mv/ln DESTINATION follows its final symlink
        // (mv x destlink-to-outside-dir moves INTO it); only the
        // sources keep followFinal=false. A -t/--target-directory
        // flag value is the destination and already follows.
        const hasTargetFlag = tokens.some((t) => t === '--target-directory'
          || t.startsWith('--target-directory=') || /^-[a-zA-Z]*t/.test(t));
        const destIndex = (head === 'mv' || head === 'ln') && !hasTargetFlag
          ? args.length - 1 : -1;
        for (let argIndex = 0; argIndex < args.length; argIndex += 1) {
          const arg = args[argIndex];
          // sed scripts / chmod modes / sizes are not paths.
          if (head === 'sed' && /^s[^a-zA-Z0-9\s]/.test(arg)) continue;
          if ((head === 'chmod' || head === 'chown') && /^[0-9a-zA-Z+:,=-]+$/.test(arg) && !arg.includes('/')) continue;
          if (head === 'truncate' && /^[0-9]+[KMG]?$/.test(arg)) continue;
          if (head === 'dd' && /^(?:bs|count|seek|skip|status|conv)=/.test(arg)) continue;
          if (head === 'install' && /^[0-9]+$/.test(arg)) continue;
          // rm/mv-source of a symlink itself is local even when it
          // points out; writing THROUGH it (mv/ln dest) is not.
          const followFinal = argIndex === destIndex
            || !(head === 'rm' || head === 'mv' || head === 'ln');
          if ((cwdUnknown && !path.isAbsolute(arg))
            || await pathEscapesWorkspace(arg, cwd, root, { followFinal })) {
            return { ok: false, reason: `segment "${oneLine(segment, 60)}" mutates a path outside the workspace (${arg}), invisible to the git fingerprint` };
          }
        }
      }
    }
    // cd/pushd track cwd for later segments; popd/unknown cwd
    // makes later relative resolution unprovable.
    if (head === 'cd' || head === 'pushd') {
      const target = shellTokens(stripRedirects(segment))[1] || '';
      if (!target || target === '-' || target.startsWith('~') || /\$/.test(target)) {
        cwdUnknown = true;
      } else {
        const joined = path.posix.normalize(path.posix.join(cwd, target));
        if (joined.startsWith('..') || path.isAbsolute(target)) cwdUnknown = true;
        // cd through a symlinked dir out of the workspace: later
        // relative writes land outside the fingerprint.
        else if (await pathEscapesWorkspace(target, cwd, root)) cwdUnknown = true;
        else cwd = joined === '.' ? '' : joined;
      }
      continue;
    }
    if (head === 'popd') { cwdUnknown = true; continue; }
    if (EXEC_WRAPPER.test(plain)) {
      // env with only assignments prints the environment: read-only.
      const rest = shellTokens(stripRedirects(segment)).slice(1);
      if (head === 'env' && rest.every((t) => /^[A-Za-z_][\w]*=/.test(t) || t.startsWith('-'))) continue;
      return { ok: false, reason: `segment "${oneLine(segment, 60)}" runs a command through an exec wrapper (${head}) that cannot be content-scanned local` };
    }
    // Unscannable lifecycle runners: build.rs / conftest.py /
    // TestMain+init / install scripts may send externally.
    if (/^(?:cargo|pytest|py\.test|go|rustc|mvn|gradle|dotnet)\b/.test(plain)) {
      return { ok: false, reason: `segment "${oneLine(segment, 60)}" runs ${head}, whose build/test lifecycle code (build.rs/conftest/TestMain) cannot be content-scanned local` };
    }
    if (/^(?:npm|yarn|pnpm|bun)\s+(?:ci|install|i|add|exec|dlx|create)\b/.test(plain)) {
      return { ok: false, reason: `segment "${oneLine(segment, 60)}" installs/executes packages with lifecycle scripts that cannot be content-scanned local` };
    }
    if (head === 'tar' && /--to-command|--use-compress-program|(?:^|\s)-I\b|--checkpoint-action\s*=\s*exec/.test(plain)) {
      return { ok: false, reason: `segment "${oneLine(segment, 60)}" pipes tar through a command that cannot be content-scanned local` };
    }
    const scripts = interpreterScripts(segment);
    if (scripts.length) {
      if (cwdUnknown) {
        return { ok: false, reason: `script ${scripts[0]} runs in an unknown cwd and cannot be content-scanned local` };
      }
      const scan = await interpreterScriptsScan(segment, root, cwd);
      if (!scan.ok) return scan;
      provable = true;
      continue;
    }
    // Interpreter with no script file (node -e, python -m, bash -c):
    // inline/module code is unscanned.
    if (/^(?:node|nodejs|deno|bun|python3?|ruby|perl|php|bash|sh|zsh)\b/.test(plain)) {
      return { ok: false, reason: `segment "${oneLine(segment, 60)}" runs inline/module interpreter code that cannot be content-scanned local` };
    }
    const pkgBodies = await resolvePackageScript(segment, root, cwd);
    if (pkgBodies !== undefined) {
      if (pkgBodies === null || cwdUnknown) {
        return { ok: false, reason: `package script in segment "${oneLine(segment, 60)}" is unresolved (no package.json/script in its cwd), so it cannot be content-scanned local` };
      }
      for (const body of pkgBodies) {
        const sub = await commandLocalScan(body, root, depth + 1, cwd);
        if (!sub.ok) {
          return { ok: false, reason: `resolved package script "${oneLine(body, 60)}" is not content-scanned local: ${sub.reason}` };
        }
      }
      provable = true;
      continue;
    }
    const make = await resolveMakeRecipe(segment, root, cwd);
    if (make !== undefined) {
      if (make === null || cwdUnknown) {
        return { ok: false, reason: `make target in segment "${oneLine(segment, 60)}" is unresolved (no Makefile/target/include in its cwd), so it cannot be content-scanned local` };
      }
      for (const line of make.recipes) {
        if (/\$\(/.test(line)) {
          return { ok: false, reason: `make recipe line "${oneLine(line, 60)}" uses make variables and cannot be content-scanned local` };
        }
        const sub = await commandLocalScan(line, root, depth + 1, make.dirRel);
        if (!sub.ok) {
          return { ok: false, reason: `resolved make recipe "${oneLine(line, 60)}" is not content-scanned local: ${sub.reason}` };
        }
      }
      provable = true;
      continue;
    }
    if (head === 'tar' || head === 'bsdtar' || head === 'find') {
      // Tar create/list and find delete/output were containment-
      // checked above; extraction returned unknown there.
      if (head === 'find' && !/\s-(?:delete|fprint|fprint0|fprintf|fls)\b/.test(plain)) continue;
      provable = true;
      continue;
    }
    if (head === 'sort' || head === 'uniq') {
      // sort -o out / uniq in out are the local file effect;
      // plain sort/uniq beside a provable segment is read-only.
      const tokens = shellTokens(stripRedirects(segment));
      if (flagPathValues(head, tokens).length
        || (head === 'uniq' && positionalArgs(head, tokens).length > 1)
        || scanRedirects(segment).targets.some((t) => t.output)) provable = true;
      continue;
    }
    if (LOCAL_VERB_SEGMENT.test(plain)) { provable = true; continue; }
    if (READ_ONLY_SEGMENT.test(plain)) {
      // A redirect on a read-only head (echo/cat > out) is the
      // local file effect itself.
      if (scanRedirects(segment).targets.some((t) => t.output)) provable = true;
      continue;
    }
    if (/^(?:export|readonly|local|declare|set|unset|shift|umask|alias)\b/.test(plain)
      && !/\$\(|`/.test(segment)) continue;
    return { ok: false, reason: `segment "${oneLine(segment, 60)}" runs a non-interpreter executable or unknown command that cannot be content-scanned local` };
  }
  if (!provable) return { ok: false, reason: 'this bash call has no provable local file effect' };
  return { ok: true, reason: null };
}

export async function buildPendingTool(call, { root = null, fetchFn = null, headTimeoutMs = 5000 } = {}) {
  const name = oneLine(call?.name, 160);
  if (!name) return null;
  const args = (call?.args && typeof call.args === 'object') ? call.args : {};
  const effectClass = effectClassOf(name, args);
  let target = targetOf(name, args) || (name === 'run_tests' ? 'project check (npm test)' : '');
  const idemRaw = args.idempotencyKey ?? args.idempotency_key ?? args.idempotencyId ?? null;
  const idempotencyKey = typeof idemRaw === 'string' && idemRaw.trim()
    && redactAllSecrets(idemRaw) === idemRaw ? oneLine(idemRaw, 120) : null;

  let preState = null; let expectedHash = null; let expectedExists = null; let expectedSize = null;
  let files = []; let fileSetComplete = null; let expectedComplete = null;
  if (effectClass === 'file' && (name === 'apply_patch' || name === 'multi_edit')) {
    // Audit 470: per-file pre/post fingerprints (hashes only).
    ({ files, fileSetComplete, expectedComplete } = name === 'apply_patch'
      ? await patchFiles(root, args) : await multiEditFiles(root, args));
    if (files.length) {
      // apply_patch carried no args.path, so its target was empty.
      target = oneLine(redactAllSecrets(files.map((f) => f.path).join(', ')), 200);
      preState = files[0].preState;
      if (files.length === 1) {
        expectedHash = files[0].expectedHash;
        expectedExists = files[0].expectedExists;
      }
    }
  } else if (effectClass === 'file') {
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
    } else if (name === 'make_dir' && dest) {
      // Audit 471 coverage: landed = the directory exists after.
      expectedExists = true;
      files = [{
        path: canonical(root, dest), preState,
        expectedHash: null, expectedExists: true, expectedSize: null,
      }];
      fileSetComplete = Boolean(preState);
      expectedComplete = true;
    } else if (name === 'download_file' && dest) {
      // Audit 471: delta alone is not landed (truncated file,
      // mtime touch). Record expected size/hash from args or a
      // bounded HEAD; without either, a changed file is unknown.
      ({ expectedSize, expectedHash } = await downloadExpected(args, fetchFn, headTimeoutMs));
      expectedExists = true;
      files = [{
        path: canonical(root, dest), preState,
        expectedHash, expectedExists: true, expectedSize,
      }];
      fileSetComplete = Boolean(preState);
      expectedComplete = expectedSize !== null || Boolean(expectedHash);
    }
  }
  // External effects assess unknown regardless; only local bash
  // needs the git fingerprint, so only it pays for it.
  const gitHash = effectClass === 'bash' ? await gitStatusHash(root) : null;
  const shellCommand = String(args.command || args.cmd || (name === 'run_tests' ? 'npm test' : ''));
  // Audit 473: generic script provable only when content-scanned
  // local (test/build naming is already inside hasLocalFileEffect,
  // which returns false whenever a generic script is present).
  // Audit 475: whole-command proof (transitive imports, resolved
  // npm/make bodies, compound segments), not entry-script only.
  // Audit 477 truncated target: target is capped at 200 chars,
  // and assess re-scans the recorded target — a long clean head
  // with a sender past char 200 assessed unchanged on the
  // truncated rescan. Record the FULL command hash and a
  // truncated flag; truncated records assess unknown, never
  // unchanged, however clean the recorded head scans.
  const rawTarget = String(args.path || args.command || args.cmd || args.to || '');
  const targetTruncated = rawTarget.replace(/\s+/g, ' ').trim().length > 200
    || shellCommand.replace(/\s+/g, ' ').trim().length > 200;
  const commandHash = shellCommand ? sha256(redactAllSecrets(shellCommand)) : null;
  const localProvable = effectClass === 'bash'
    ? (!targetTruncated && (await commandLocalScan(shellCommand, root)).ok)
    : null;
  return normalizePendingTool({
    name, target, startedAt: new Date().toISOString(),
    argsHash: pendingArgsHash(args),
    effectId: `eff-${randomUUID()}`,
    idempotencyKey,
    effectClass,
    preState,
    expectedHash, expectedExists, expectedSize,
    files, fileSetComplete, expectedComplete,
    gitStatusHash: gitHash,
    localEffectProvable: localProvable,
    commandHash,
    targetTruncated,
  });
}

function normalizeState(pre) {
  if (!pre || typeof pre !== 'object' || typeof pre.path !== 'string' || !pre.path) return null;
  return {
    path: oneLine(redactAllSecrets(pre.path), 200),
    exists: pre.exists === true,
    kind: ['file', 'dir', 'other', 'missing'].includes(pre.kind) ? pre.kind : 'other',
    hash: validHash(pre.hash),
    size: Number.isFinite(Number(pre.size)) ? Math.max(0, Math.floor(Number(pre.size))) : 0,
    mtimeMs: Number.isFinite(Number(pre.mtimeMs)) && pre.mtimeMs !== null ? Math.round(Number(pre.mtimeMs)) : null,
    ...(pre.partial === true ? { partial: true } : {}),
  };
}

/** Bounded, untrusted-input-safe shape (checkpoint read path). */
export function normalizePendingTool(value) {
  if (!value || typeof value !== 'object' || typeof value.name !== 'string' || !value.name.trim()) return null;
  // Per-file fingerprints (audit 470): bounded, deduped; a duplicate
  // path with conflicting expectations or a list past the cap can
  // never claim a complete file set.
  const rawFiles = Array.isArray(value.files) ? value.files : [];
  let fileSetComplete = typeof value.fileSetComplete === 'boolean' ? value.fileSetComplete : null;
  if (rawFiles.length > MAX_PENDING_FILES) fileSetComplete = false;
  const byPath = new Map();
  for (const f of rawFiles.slice(0, MAX_PENDING_FILES)) {
    if (!f || typeof f !== 'object' || typeof f.path !== 'string' || !f.path) { fileSetComplete = false; continue; }
    const filePath = oneLine(redactAllSecrets(f.path), 200);
    const preState = normalizeState(f.preState);
    const entry = {
      path: filePath,
      // A pre-state for some other path is not this file's proof.
      preState: preState && preState.path === filePath ? preState : null,
      expectedHash: validHash(f.expectedHash),
      expectedExists: typeof f.expectedExists === 'boolean' ? f.expectedExists : null,
      expectedSize: validSize(f.expectedSize),
    };
    const prior = byPath.get(filePath);
    if (prior && JSON.stringify(prior) !== JSON.stringify(entry)) fileSetComplete = false;
    byPath.set(filePath, entry);
  }
  return {
    name: oneLine(value.name, 160),
    target: oneLine(redactAllSecrets(String(value.target ?? '')), 200),
    startedAt: oneLine(value.startedAt, 40),
    argsHash: validHash(value.argsHash),
    effectId: oneLine(value.effectId, 80) || null,
    idempotencyKey: oneLine(value.idempotencyKey, 120) || null,
    effectClass: ['file', 'bash', 'external'].includes(value.effectClass) ? value.effectClass : null,
    preState: normalizeState(value.preState),
    expectedHash: validHash(value.expectedHash),
    expectedExists: typeof value.expectedExists === 'boolean' ? value.expectedExists : null,
    expectedSize: validSize(value.expectedSize),
    files: [...byPath.values()],
    fileSetComplete,
    expectedComplete: typeof value.expectedComplete === 'boolean' ? value.expectedComplete : null,
    gitStatusHash: validHash(value.gitStatusHash),
    localEffectProvable: typeof value.localEffectProvable === 'boolean' ? value.localEffectProvable : null,
    commandHash: validHash(value.commandHash),
    targetTruncated: value.targetTruncated === true,
  };
}

const sameFingerprint = (a, b) => a.exists === b.exists && a.hash === b.hash
  && a.size === b.size && a.mtimeMs === b.mtimeMs;

/** Does the current state match this file's expected post-state? */
function matchesExpected(name, file, now) {
  if (file.expectedExists === false) return now.exists === false;
  if (name === 'make_dir' && file.expectedExists === true) {
    return now.exists && now.kind === 'dir';
  }
  if (name === 'download_file' && file.expectedExists === true) {
    // Audit 471: landed requires expected size/hash match. A
    // delta alone (truncated file) and an mtime-only touch
    // (same hash/size as pre-state) are never landed; with no
    // expected value the verdict is unknown, temp-compare first.
    if (!now.exists || now.kind !== 'file') return false;
    if (file.expectedSize === null && !file.expectedHash) return false;
    if (file.expectedSize !== null && now.size !== file.expectedSize) return false;
    // A partial (head/tail) hash cannot prove a full-file hash.
    if (file.expectedHash && (now.partial || now.hash !== file.expectedHash)) return false;
    // Identical to pre-state, or mtime-only delta: not proof.
    if (file.preState?.exists && now.hash === file.preState.hash && now.size === file.preState.size) return false;
    return true;
  }
  if (file.expectedHash) return now.hash === file.expectedHash;
  return false;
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
  if (p.targetTruncated
    || (p.effectClass === 'bash' && !p.commandHash && p.target.length >= 200)) {
    return unknown('the recorded target was truncated at 200 chars, so the full command/target cannot be re-scanned or re-fingerprinted from the checkpoint (full command hash recorded, truncated target is never provable)');
  }
  if (p.effectClass === 'external') {
    return unknown(`${p.name} is a browser/money/external effect and local fingerprints cannot prove it did not land`);
  }
  if (p.effectClass === 'bash') {
    // Audit 471: re-derive external lexical from the recorded
    // command too, so a pre-471 record for `node send.mjs`/`gh`/
    // `termux-sms-send` cannot assess unchanged on git alone.
    if (isExternalCommand(p.target)) {
      return unknown(`${p.name} command is an external effect (send/notify/gh/termux/sms/network lexical) and local fingerprints cannot prove it did not land`);
    }
    // Audit 473/475: re-derive whole-command provability from
    // content now (transitive imports, resolved npm/make bodies,
    // compound segments), so a pre-475 record claiming
    // `node check.mjs` local (or a forged true) cannot assess
    // unchanged when check imports a sender. Git fingerprint
    // equality below binds the scanned content to the pre-state;
    // a changed script changes git status too. The run_tests
    // default target label maps back to its command.
    const recordedCommand = p.target === 'project check (npm test)' ? 'npm test' : p.target;
    const scan = await commandLocalScan(recordedCommand, root);
    if (!scan.ok) {
      return unknown(scan.reason === 'this bash call has no provable local file effect'
        ? 'this bash call has no provable local file effect, so an unchanged git fingerprint cannot prove it did not land'
        : `this bash call is not content-scanned local (no provable local file effect): ${scan.reason}; it may send/post externally, so an unchanged git fingerprint cannot prove it did not land`);
    }
    if (!p.gitStatusHash) return unknown('no bounded git-status fingerprint was recorded for this bash call');
    const now = await gitStatusHash(root);
    if (!now) return unknown('git status cannot be re-fingerprinted now, so the bash effect cannot be checked');
    if (now === p.gitStatusHash) {
      return { state: 'unchanged', redo: 'allowed', pending: p,
        note: `${head} Pre-state fingerprint unchanged (git status sha256:${short(now)}): the effect did not land locally, redo is allowed once with the same args.` };
    }
    return unknown(`workspace changed since the pre-state fingerprint (git status sha256:${short(p.gitStatusHash)} -> ${short(now)}), so the bash effect may already have landed`);
  }
  // file, per-file fingerprints (audit 470: patch/multi/download)
  if (p.files.length) {
    if (!p.fileSetComplete) {
      return unknown(`the ${p.name} file-set fingerprint is incomplete (bounded cap, unparseable patch, or a target outside the workspace), so landed/unchanged cannot be proven for every file it may touch`);
    }
    const rows = [];
    for (const file of p.files) {
      if (!file.preState) return unknown(`no pre-state fingerprint was recorded for ${file.path} (outside the workspace or unreadable)`);
      const now = (await fileState(root, file.path)).state;
      if (!now) return unknown(`target ${file.path} cannot be re-fingerprinted now`);
      rows.push({ file, now, landed: matchesExpected(p.name, file, now), unchanged: sameFingerprint(file.preState, now) });
    }
    if (p.expectedComplete && rows.every((r) => r.landed)) {
      const detail = rows.map((r) => (r.file.expectedExists === false
        ? `${r.file.path} is gone as intended`
        : p.name === 'download_file'
          ? `${r.file.path} matches the expected download ${r.file.expectedSize !== null ? `size ${r.file.expectedSize}` : ''}${r.file.expectedSize !== null && r.file.expectedHash ? ' and ' : ''}${r.file.expectedHash ? `sha256:${short(r.file.expectedHash)}` : ''} (size ${r.now.size}, sha256:${short(r.now.hash)})`
          : p.name === 'make_dir'
            ? `${r.file.path} exists as a directory as intended`
            : `${r.file.path} matches the expected post-state hash sha256:${short(r.now.hash)}`)).join('; ');
      return { state: 'landed', redo: 'skip', pending: p,
        note: `${head} Effect already landed: ${detail}. Skip redoing it; read it back and verify instead.` };
    }
    if (rows.every((r) => r.unchanged)) {
      const detail = rows.map((r) => `${r.file.path} sha256:${short(r.now.hash)}, size ${r.now.size}`).join('; ');
      return { state: 'unchanged', redo: 'allowed', pending: p,
        note: `${head} Pre-state fingerprint unchanged (${detail}): the effect did not land, redo is allowed once with the same args.` };
    }
    const detail = rows.slice(0, 8).map((r) => `${r.file.path} [${r.landed ? 'landed' : r.unchanged ? 'unchanged' : 'changed'}]`
      + ` sha256:${short(r.file.preState.hash)} size ${r.file.preState.size} -> sha256:${short(r.now.hash)} size ${r.now.size}`
      + ` (expected ${r.file.expectedExists === false ? 'gone'
        : p.name === 'download_file'
          ? (r.file.expectedSize !== null || r.file.expectedHash
            ? `${r.file.expectedSize !== null ? `size ${r.file.expectedSize}` : ''}${r.file.expectedSize !== null && r.file.expectedHash ? ' ' : ''}${r.file.expectedHash ? `sha256:${short(r.file.expectedHash)}` : ''}`
            : 'size/hash unknown, no HEAD expected value')
          : r.file.expectedHash ? `sha256:${short(r.file.expectedHash)}`
            : r.file.expectedExists === true ? 'exists' : 'not derivable'})`).join('; ')
      + (rows.length > 8 ? `; +${rows.length - 8} more files` : '');
    return unknown(`${detail}, so it may be a partial or foreign change and does not match the expected post-state for every file`
      + `${p.name === 'download_file' ? '; verify by downloading to a temp file and comparing size/hash before deciding redo or skip, an mtime-only or truncated file is not landed' : ''}`);
  }
  // file
  if (!p.preState) return unknown('no target-file fingerprint was recorded (target outside the workspace or unreadable)');
  const now = (await fileState(root, p.preState.path)).state;
  if (!now) return unknown(`target ${p.preState.path} cannot be re-fingerprinted now`);
  if (p.expectedExists === false && now.exists === false && p.preState.exists) {
    return { state: 'landed', redo: 'skip', pending: p,
      note: `${head} Effect already landed: ${p.preState.path} is gone as intended. Skip redoing it; verify the surrounding state instead.` };
  }
  if (p.name === 'make_dir' && now.exists && now.kind === 'dir') {
    return { state: 'landed', redo: 'skip', pending: p,
      note: `${head} Effect already landed: ${p.preState.path} exists as a directory as intended. Skip redoing it; verify the surrounding state instead.` };
  }
  if (p.expectedHash && now.hash === p.expectedHash
    && !(p.name === 'download_file' && ((p.expectedSize !== null && now.size !== p.expectedSize)
      || now.partial
      || (p.preState.exists && now.hash === p.preState.hash && now.size === p.preState.size)))) {
    return { state: 'landed', redo: 'skip', pending: p,
      note: `${head} Effect already landed: ${p.preState.path} matches the expected post-state hash sha256:${short(now.hash)}. Skip redoing it; read it back and verify instead.` };
  }
  if (p.name === 'download_file' && p.expectedSize !== null && !p.expectedHash
    && now.exists && now.kind === 'file' && now.size === p.expectedSize
    && !(p.preState.exists && now.hash === p.preState.hash && now.size === p.preState.size)) {
    return { state: 'landed', redo: 'skip', pending: p,
      note: `${head} Effect already landed: ${p.preState.path} matches the expected download size ${p.expectedSize}. Skip redoing it; read it back and verify instead.` };
  }
  const unchanged = now.exists === p.preState.exists && now.hash === p.preState.hash
    && now.size === p.preState.size && now.mtimeMs === p.preState.mtimeMs;
  if (unchanged) {
    return { state: 'unchanged', redo: 'allowed', pending: p,
      note: `${head} Pre-state fingerprint unchanged (${p.preState.path} sha256:${short(now.hash)}, size ${now.size}): the effect did not land, redo is allowed once with the same args.` };
  }
  return unknown(`${p.preState.path} changed since the pre-state fingerprint (sha256:${short(p.preState.hash)} size ${p.preState.size} -> sha256:${short(now.hash)} size ${now.size}) and does not match the expected post-state, so it may be a partial or foreign change`
    + `${p.name === 'download_file' ? '; verify by downloading to a temp file and comparing size/hash before deciding redo or skip, an mtime-only or truncated file is not landed' : ''}`);
}
