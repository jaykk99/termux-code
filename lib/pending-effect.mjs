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
import { redactAllSecrets } from './secret-guard.mjs';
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
const LOCAL_FILE_EFFECT = /(?:^|[\s;|&])(?:cp|mv|mkdir|rmdir|touch|rm|ln|chmod|chown|truncate|tee|install|dd|tar|zip|unzip|gzip|gunzip)\b|>>?\s*\S|\bsed\s+(?:-\w*i|--in-place)|\bperl\s+-\w*i|\bgit\s+(?:add|commit|checkout|switch|restore|stash|merge|rebase|reset|rm|mv|init|apply|am|cherry-pick)\b|\bnpm\s+(?:test|run\s+(?:test|build|check|lint)|ci)\b|\b(?:make|pytest|cargo\s+(?:test|build)|go\s+(?:test|build))\s+\S/i;
const INTERPRETER_SCRIPT = /\b(?:node|nodejs|deno|bun|python3?|ruby|perl|php|bash|sh|zsh)\s+(?:--?[\w-]+(?:=\S+)?\s+)*([\w./-]+\.(?:mjs|cjs|js|ts|py|rb|pl|php|sh))\b/gi;
/** Script paths an interpreter command runs, in order. */
export function interpreterScripts(command) {
  return [...String(command || '').matchAll(INTERPRETER_SCRIPT)].map((m) => m[1]);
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
const SCRIPT_EXTERNAL_CONTENT = /\bfetch\s*\(|\baxios\b|node:(?:http|https|net|dgram|tls|child_process)|require\(\s*['"](?:https?|net|child_process)['"]|\bchild_process\b|\bexec(?:File|Sync)?\s*\(|\bspawn(?:Sync)?\s*\(|https?:\/\/|\bXMLHttpRequest\b|\bWebSocket\b|\bnodemailer\b|\btwilio\b|sendMail|\brequests\.(?:get|post|put|patch|delete)\b|\burllib\b|\bsmtplib\b|\bsocket\b|\bsubprocess\b|os\.system|\bcurl\b|\bwget\b|\beval\s*\(|new\s+Function\s*\(|\bimport\s*\(\s*[^'")]/i;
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
 * Audit 473/474 content scan: EVERY interpreter script in the
 * command (generic and test/build/verify/check-named alike) must
 * exist inside the workspace, be bounded-readable, and scan
 * local. Returns { ok, reason } — unreadable/outside/oversized
 * carries the explicit reason, never a name-only pass.
 */
export async function interpreterScriptsScan(command, root) {
  const scripts = interpreterScripts(command);
  if (!scripts.length) return { ok: true, reason: null };
  if (!root) return { ok: false, reason: `script ${scripts[0]} cannot be content-scanned (no workspace root)` };
  for (const scriptPath of scripts) {
    const spot = contained(root, scriptPath);
    if (!spot) return { ok: false, reason: `script ${scriptPath} is outside the workspace and cannot be content-scanned local` };
    try {
      const st = await fs.stat(spot.abs);
      if (!st.isFile()) return { ok: false, reason: `script ${scriptPath} is not a readable file` };
      if (st.size > 256 * 1024) return { ok: false, reason: `script ${scriptPath} is too large to content-scan (${st.size} bytes)` };
      const content = await fs.readFile(spot.abs, 'utf8');
      if (!scriptContentLooksLocal(content)) {
        return { ok: false, reason: `script ${scriptPath} content carries external-effect markers (network/process/send), test/build naming does not make it local` };
      }
    } catch {
      return { ok: false, reason: `script ${scriptPath} is unreadable/missing, so its content cannot prove it local` };
    }
  }
  return { ok: true, reason: null };
}
export async function genericScriptsScanLocal(command, root) {
  return (await interpreterScriptsScan(command, root)).ok;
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
  const localProvable = effectClass === 'bash'
    ? (interpreterScripts(shellCommand).length
      ? (await interpreterScriptsScan(shellCommand, root)).ok
      : hasLocalFileEffect(shellCommand))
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
    // Audit 473: re-derive generic-script provability from content
    // now, so a pre-473 record claiming `node app.mjs` local (or a
    // forged true) cannot assess unchanged when the script sends.
    // Git fingerprint equality below binds the scanned content to
    // the pre-state; a changed script changes git status too.
    let localProvable;
    if (interpreterScripts(p.target).length) {
      const scan = await interpreterScriptsScan(p.target, root);
      localProvable = scan.ok;
      if (!localProvable) {
        return unknown(`this bash call runs an interpreter script that is not content-scanned local: ${scan.reason}; it may send/post externally, so an unchanged git fingerprint cannot prove it did not land`);
      }
    } else {
      localProvable = p.localEffectProvable === true
        || (p.localEffectProvable === null && hasLocalFileEffect(p.target));
    }
    if (!localProvable) {
      return unknown('this bash call has no provable local file effect, so an unchanged git fingerprint cannot prove it did not land');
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
