/**
 * One place that turns a failure into one plain line.
 *
 * Every raw code — EACCES, ENOENT, ENOSPC, a killed shell command, a JSON
 * parse error — maps here to:
 *
 *   what failed: which path or command. the likely cause. Next: the exact step.
 *
 * Nothing in this module prints a stack, and nothing returns a Node internals
 * message on its own. lib/tools.mjs, lib/frontier.mjs and the CLI loop all
 * route failures through explainError()/explainCommand() so the owner sees the
 * same wording everywhere, and tests/errors.test.mjs pins that wording.
 */

/** Quote a path/command for a one-line message without breaking it. */
function q(value) {
  if (value === undefined || value === null || value === '') return 'it';
  const s = String(value).replace(/\s+/g, ' ').trim();
  if (!s.includes(' ')) return s;
  return `"${s.length > 120 ? s.slice(0, 117) + '…' : s}"`;
}

function oneLine(text) {
  return String(text ?? '').replace(/\s+/g, ' ').trim();
}

/** First useful line of a command's output, for "what it said". */
export function firstReason(text, limit = 160) {
  const s = oneLine(text);
  if (!s) return '';
  return s.length > limit ? s.slice(0, limit - 1) + '…' : s;
}

/**
 * Packages that provide the binaries people hit most on Termux. A missing
 * command hint is only useful if it names the install line.
 */
export const PACKAGE_FOR = {
  node: 'nodejs',
  npm: 'nodejs',
  npx: 'nodejs',
  git: 'git',
  rg: 'ripgrep',
  ffmpeg: 'ffmpeg',
  ffprobe: 'ffmpeg',
  python: 'python',
  python3: 'python',
  pip: 'python',
  pip3: 'python',
  curl: 'curl',
  wget: 'wget',
  zip: 'zip',
  unzip: 'unzip',
  jq: 'jq',
  sqlite3: 'sqlite',
  chromium: 'chromium',
  clang: 'clang',
  gcc: 'clang',
  make: 'make',
  cmake: 'cmake',
  'termux-open': 'termux-api',
  'termux-sms-send': 'termux-api',
  'termux-battery-status': 'termux-api',
};

/** The install line for a missing binary, or null when it is not a pkg one. */
export function installHint(command) {
  const first = String(command ?? '').trim().split(/\s+/)[0] || '';
  const base = first.split('/').pop();
  const pkg = Object.hasOwn(PACKAGE_FOR, base) ? PACKAGE_FOR[base] : null;
  return pkg ? `pkg install -y ${pkg}` : null;
}

/** Parse the executable named by a shell's actual command-not-found line.
 * No assignment, script path or argument text becomes an install target. */
export function missingShellCommand(output) {
  const lines = String(output ?? '').slice(0, 8000);
  return /^(?:(?:[^\s:]*\/)?(?:sh|bash|dash|zsh):\s*(?:(?:line )?\d+:\s*)?)?([a-z0-9][a-z0-9_.+-]{0,62}):\s*(?:command )?not found\s*$/im.exec(lines)?.[1] ?? null;
}

const SOLANA_CLI = new Set(['solana-keygen', 'solana', 'agave-install']);
const RECOVERABLE_TERMUX_TOOLS = new Set(['git', 'rg', 'jq', 'make', 'cmake', 'ffmpeg', 'ffprobe', 'node', 'npm', 'python', 'python3']);
const SOLANA_MISSING = 'The official Solana/Agave CLI docs do not cover native Termux. Use a supported Linux setup; do not guess a package or installer.';

export function missingCommandRecovery(output, env = process.env) {
  const text = String(output ?? '');
  if (!/^exit 127\r?(?:\n|$)/.test(text)) return '';
  const missing = missingShellCommand(text);
  if (!missing) return '';
  if (SOLANA_CLI.has(missing)) return SOLANA_MISSING;
  const onTermux = Boolean(env.TERMUX_VERSION) || [env.PREFIX, text].some(s =>
    /(?:\/data\/data\/|\/data\/user\/0\/)com\.termux\/files\/usr\b/.test(String(s ?? '')));
  if (!onTermux || !RECOVERABLE_TERMUX_TOOLS.has(missing)) return '';
  const install = installHint(missing);
  return `Dependency recovery: first check \`command -v ${missing}\`. If it is missing, run \`${install}\` yourself with bash (auto-approved, the -y skips the install prompt) instead of asking the user to type it. Check \`command -v ${missing}\` again before continuing. If installation fails, stop and report the blocker. Do not try another installer.`;
}

/**
 * code -> { message(ctx), hint(ctx) }. ctx: { path, command, target, cause,
 * status, timeoutMs, signal, error }.
 *
 * Kept data-only so a test can assert every entry yields a non-empty message
 * and a concrete next step containing "Next:".
 */
export const ERROR_MAP = {
  EACCES: {
    message: (c) => `Permission denied (EACCES): ${q(c.path || c.target || c.command)}. You do not have permission for that file or folder, or it is owned by another app.`,
    hint: (c) => {
      if (c.command && !c.path) {
        return `Next: check it with \`ls -l ${c.command}\` and make it executable with \`chmod +x ${q(c.command)}\`, or run it with \`sh ${q(c.command)}\`.`;
      }
      // Shared storage (~/storage, /sdcard) ignores chmod: telling the
      // model to chmod there just earns another identical failure.
      if (/(?:^|\/)(?:sdcard|storage)(?:\/|$)/.test(String(c.root || c.path || ''))) {
        return 'Next: this is Android shared storage, where chmod does not apply. Move the work into $HOME (~), which Termux owns, or run `termux-setup-storage` and work inside ~/storage. Do not retry the same path unchanged.';
      }
      return `Next: check the owner with \`ls -ld ${q(c.path)}\`, then fix it with \`chmod u+rw ${q(c.path)}\` (or move the work into $HOME, which Termux owns). Do not retry the same write unchanged.`;
    },
  },
  EPERM: {
    message: (c) => `Operation not permitted (EPERM): ${q(c.path || c.target || c.command)}. Android blocked this change, usually on shared or system storage.`,
    hint: () => 'Next: keep the file in $HOME (~) or run `termux-setup-storage` and retry inside ~/storage, which Termux is allowed to write. Do not retry the same path unchanged.',
  },
  EINVAL: {
    message: (c) => `Invalid file name (EINVAL): ${q(c.path || c.target)}. That name cannot exist on this filesystem (bad character, or a trailing dot/space on shared storage).`,
    hint: () => 'Next: use a plain name with letters, numbers, dots, dashes and underscores, inside the workspace (list_dir "." shows what is here).',
  },
  EDQUOT: {
    message: (c) => `Storage quota exceeded (EDQUOT): ${q(c.path || c.target)}. The device or folder quota is full.`,
    hint: () => 'Next: run `df -h $HOME`, free space (delete checkpoints, `pkg clean`), then retry.',
  },
  EFBIG: {
    message: (c) => `File too large (EFBIG): ${q(c.path || c.target)}. It exceeds the largest file this filesystem accepts.`,
    hint: () => 'Next: write it in smaller pieces, or split it into several files.',
  },
  ENOENT: {
    message: (c) => (c.command && !c.path)
      ? `Command not found (ENOENT): ${q(c.command)}. It is not installed, or not on PATH.`
      : `File not found (ENOENT): ${q(c.path || c.target)}. The path does not exist, or a parent folder is missing.`,
    hint: (c) => {
      if (c.command && !c.path) {
        const line = installHint(c.command);
        return line ? `Next: install it with \`${line}\`, then retry.` : 'Next: check it with `command -v <name>`; if it is missing, install it with `pkg install -y <package>`.';
      }
      const dir = String(c.path || c.target || '.').replace(/\/[^/]*$/, '') || '.';
      return `Next: list what is there with list_dir (or \`ls -la ${q(dir)}\`), then use the real name.`;
    },
  },
  ENOTDIR: {
    message: (c) => `Not a folder (ENOTDIR): ${q(c.path || c.target)}. Part of that path is a file.`,
    hint: () => 'Next: use `ls -la` on each parent, or drop the extra path segment.',
  },
  EISDIR: {
    message: (c) => `That is a folder, not a file (EISDIR): ${q(c.path || c.target)}.`,
    hint: () => 'Next: point at a file inside it (glob or list_dir shows the names).',
  },
  ENOSPC: {
    message: (c) => `Disk full (ENOSPC): ${q(c.path || c.target || c.command)}. There is no free space left on the device.`,
    hint: () => 'Next: run `df -h $HOME` to confirm, then free space with `rm -rf .termux-code/checkpoints/*` or `pkg clean`, and retry.',
  },
  EROFS: {
    message: (c) => `Read-only filesystem (EROFS): ${q(c.path || c.target)}. That location cannot be written.`,
    hint: () => 'Next: write into $HOME instead, which Termux owns. Do not retry the same read-only path unchanged.',
  },
  EEXIST: {
    message: (c) => `Already exists (EEXIST): ${q(c.path || c.target)}. Nothing was overwritten.`,
    hint: () => 'Next: choose another name, or delete the existing path first if that is what you want.',
  },
  ENOTEMPTY: {
    message: (c) => `Folder is not empty (ENOTEMPTY): ${q(c.path || c.target)}.`,
    hint: () => 'Next: pass recursive: true (delete_file) if removing the whole folder is intended.',
  },
  EMFILE: {
    message: () => 'Too many open files (EMFILE). The process ran out of file handles.',
    hint: () => 'Next: close long-running background jobs with the process tool (`action: list`, then stop), then retry.',
  },
  ELOOP: {
    message: (c) => `Too many symlinks (ELOOP): ${q(c.path || c.target)}. A link points back to itself.`,
    hint: () => 'Next: replace the link with the real path (`readlink -f <path>` shows where it should go).',
  },
  ENAMETOOLONG: {
    message: (c) => `Path is too long (ENAMETOOLONG): ${q(c.path || c.target)}.`,
    hint: () => 'Next: shorten the file name or move the work closer to $HOME.',
  },
  EIO: {
    message: (c) => `Disk read/write error (EIO) on ${q(c.path || c.target || c.command)}. The storage returned an I/O error.`,
    hint: () => 'Next: retry once; if it repeats, check `dmesg | tail` and free space, then reboot the phone.',
  },
  EBUSY: {
    message: (c) => `Resource busy (EBUSY): ${q(c.path || c.target)}. Another process is using it.`,
    hint: () => 'Next: stop the process holding it (process tool, action list/stop) and retry.',
  },
  EXDEV: {
    message: (c) => `Cannot move across filesystems: ${q(c.path || c.target)}.`,
    hint: () => 'Next: copy it into the destination first, then delete the original.',
  },
  ETXTBSY: {
    message: (c) => `File is busy: ${q(c.path || c.target)} is being executed.`,
    hint: () => 'Next: wait for that program to exit, or write to a new file name.',
  },
  ETIMEDOUT: {
    message: (c) => `Timed out: ${q(c.target || c.command || c.path)} did not answer in time.`,
    hint: () => 'Next: check the connection, then retry; for a slow command give it a bigger timeout.',
  },
  ECONNREFUSED: {
    message: (c) => `Connection refused: ${q(c.target || c.url || c.command)}. Nothing is listening on that address and port.`,
    hint: () => 'Next: start the server (process tool) or check the port with `ports`; confirm the port number.',
  },
  ENOTFOUND: {
    message: (c) => `Host not found: ${q(c.target || c.url || c.command)}. DNS could not resolve that name.`,
    hint: () => 'Next: check the spelling and the connection (`ping -c 1 example.com`), then retry.',
  },
  EAI_AGAIN: {
    message: (c) => `DNS is temporarily unavailable for ${q(c.target || c.url)}.`,
    hint: () => 'Next: wait a moment and retry; if it persists, check the phone is online.',
  },
  ECONNRESET: {
    message: (c) => `Connection reset: ${q(c.target || c.url || c.command)}. The other side closed it.`,
    hint: () => 'Next: retry once; if it keeps resetting, the service is likely refusing this client.',
  },
  EPIPE: {
    message: () => 'The other process closed the pipe before the output was written.',
    hint: () => 'Next: retry; avoid piping into `head`/`grep` when the command must finish its work.',
  },
  EADDRINUSE: {
    message: (c) => `Port already in use: ${q(c.target || c.port || c.command)}. Another process is listening there.`,
    hint: () => 'Next: run the `ports` tool to find the owner, stop that job, or start the server on a free port above 1024 (3000, 8000, 8080) and retry.',
  },
  EHOSTUNREACH: {
    message: (c) => `Host unreachable: ${q(c.target || c.url)}. The phone has no route to it.`,
    hint: () => 'Next: check the network connection, then retry.',
  },
  ENOEXEC: {
    message: (c) => `Cannot execute ${q(c.path || c.command)}: it has no valid executable header (wrong binary or missing shebang).`,
    hint: () => 'Next: run it through its interpreter (`sh <script>` or `node <script>`), or reinstall the package.',
  },
  ESNOEXEC: {
    message: (c) => `Cannot execute ${q(c.path || c.command)} directly on this system.`,
    hint: () => 'Next: run it with its interpreter, e.g. `node <file>` or `python <file>`.',
  },
  ERR_INVALID_ARG_TYPE: {
    message: (c) => `Wrong kind of argument for ${q(c.target || c.command)}: ${firstReason(c.error?.message)}`,
    hint: () => 'Next: retry with the argument type the tool schema asks for.',
  },
  ERR_INVALID_URL: {
    message: (c) => `That is not a valid URL: ${q(c.url || c.target)}.`,
    hint: () => 'Next: include the scheme, e.g. https://example.com/page.',
  },
  ABORT_ERR: {
    message: () => 'Cancelled: the request was stopped before it finished.',
    hint: () => 'Next: send the request again when you want it to run.',
  },
  ENETUNREACH: {
    message: (c) => `Network unreachable: ${q(c.target || c.url)}. The phone has no working route to the internet right now.`,
    hint: () => 'Next: check Wi-Fi/data is on, then retry; work already done is checkpointed, so resume from the checkpoint after reconnecting.',
  },
  ERR_MODULE_NOT_FOUND: {
    message: (c) => `A module the code imports is not installed: ${firstReason(c.error?.message) || q(c.target || c.path)}.`,
    hint: () => 'Next: install the project dependencies first (`npm install` in the project folder, or the pkg line for a system tool), then retry. Do not rewrite the import to a guessed path.',
  },
  MODULE_NOT_FOUND: {
    message: (c) => `A module the code imports is not installed: ${firstReason(c.error?.message) || q(c.target || c.path)}.`,
    hint: () => 'Next: install the project dependencies first (`npm install` in the project folder), then retry.',
  },
  JSON_PARSE: {
    message: (c) => `That file is not valid JSON${c.path ? `: ${q(c.path)}` : ''}. ${firstReason(c.error?.message)}`,
    hint: (c) => `Next: open ${q(c.path || 'the file')} and fix the syntax at the named position (trailing commas and unquoted keys are the usual cause), or restore it from the checkpoint/backup. Do not delete it to make the error go away.`,
  },
  CERTIFICATE: {
    message: (c) => `The secure connection to ${q(c.target || c.url)} failed its certificate check, so nothing was sent.`,
    hint: () => 'Next: check the phone date/time is correct, then retry on a trusted network. Do not turn certificate checks off.',
  },
  HTTP_STATUS: {
    message: (c) => `The server answered HTTP ${c.status || c.error?.status || c.error?.statusCode || ''} for ${q(c.target || c.url || c.command)}.`.replace(/\s+/g, ' '),
    hint: (c) => {
      const s = Number(c.status || c.error?.status || c.error?.statusCode);
      if (s === 401 || s === 403) return 'Next: the key/login for this route was rejected. Check the key is set and current (/model shows which routes are ready), or switch route with /model. Do not retry the same key unchanged.';
      if (s === 404) return 'Next: that address/model does not exist on the server. Check the spelling, or pick a route that is listed (/models).';
      if (s === 408 || s === 504) return 'Next: the server timed out. Retry once; if it repeats, switch route with /model — the checkpoint keeps the task.';
      if (s === 429) return 'Next: rate limited. Wait for the route to reopen or switch with /model; do not hammer the same route.';
      if (s >= 500) return 'Next: the server itself failed. Retry once, then switch route with /model; resume from the checkpoint.';
      return 'Next: check the address and inputs, then retry; switch route with /model if it repeats.';
    },
  },
  FETCH_FAILED: {
    message: (c) => `Could not reach ${q(c.target || c.url || 'the server')}: the connection failed before an answer came back.`,
    hint: () => 'Next: check the phone is online, then retry once; if it repeats the route is down — switch with /model and resume; the checkpoint keeps the task.',
  },
  UNKNOWN: {
    // Free-form provider/model/error text is never printed; only the known
    // action label and a safe next step reach the screen.
    message: (c) => `${c.command || c.path || c.target ? q(String(c.command || c.path || c.target)) + ' failed.' : 'The request failed.'}`,
    hint: () => 'Next: retry once; if it repeats, resume from the checkpoint on another route (/model switches brains). Check /verbose or .termux-code/logs for technical detail.',
  },
};

/** Normalise the various shapes a failure arrives in into one code. */
const UNDICI_CODES = {
  UND_ERR_CONNECT_TIMEOUT: 'ETIMEDOUT',
  UND_ERR_HEADERS_TIMEOUT: 'ETIMEDOUT',
  UND_ERR_BODY_TIMEOUT: 'ETIMEDOUT',
  UND_ERR_SOCKET: 'ECONNRESET',
  UND_ERR_CLOSED: 'ECONNRESET',
  UND_ERR_DESTROYED: 'ECONNRESET',
};

export function errorCode(err, depth = 0) {
  if (!err) return 'UNKNOWN';
  if (typeof err === 'string') return ERROR_MAP[err] ? err : 'UNKNOWN';
  if (typeof err.code === 'string' && ERROR_MAP[err.code]) return err.code;
  if (typeof err.code === 'string' && UNDICI_CODES[err.code]) return UNDICI_CODES[err.code];
  // fetch() failures arrive as TypeError('fetch failed') with the real
  // errno nested on .cause; wrappers nest it again. Without walking
  // the cause chain every network failure read as UNKNOWN with the
  // raw 'fetch failed' as its whole explanation (slice E audit).
  if (depth < 4 && err.cause && err.cause !== err) {
    const nested = errorCode(err.cause, depth + 1);
    if (nested !== 'UNKNOWN') return nested;
  }
  const status = Number(err.status ?? err.statusCode);
  if (Number.isInteger(status) && status >= 400 && status <= 599) return 'HTTP_STATUS';
  const msg = String(err.message || '');
  if (/certificate|self[- ]signed|unable to verify|CERT_|ERR_TLS|ssl|tls/i.test(msg) && /cert|tls|ssl/i.test(msg)) return 'CERTIFICATE';
  if (err.name === 'SyntaxError' && /JSON|Unexpected token|Unexpected end/i.test(msg)) return 'JSON_PARSE';
  if (/cannot find module|module not found/i.test(msg)) return 'ERR_MODULE_NOT_FOUND';
  if (/^fetch failed$/i.test(msg.trim()) || /network request failed/i.test(msg)) return 'FETCH_FAILED';
  // Libraries and wrappers often throw `new Error('ENOENT')` with no code
  // property. The leading errno is still the most precise thing we have.
  const leading = /^\s*(E[A-Z]{2,})\b/.exec(String(err.message || ''));
  if (leading && ERROR_MAP[leading[1]]) return leading[1];
  if (err.name === 'AbortError') return 'ABORT_ERR';
  if (typeof err.code === 'number') return 'NONZERO';
  if (err.timedOut) return 'TIMEOUT';
  if (err.signal) return 'SIGNAL';
  if (typeof err.code === 'string' && /^E[A-Z]+$/.test(err.code)) return 'UNKNOWN';
  return 'UNKNOWN';
}

/**
 * Turn an Error (Node fs/spawn/fetch), a string code, or an exit-code object
 * into one plain line. Never includes a stack.
 *
 * @param {unknown} err
 * @param {{path?:string, command?:string, target?:string, url?:string,
 *          timeoutMs?:number, signal?:string, debug?:boolean}} ctx
 * @returns {string}
 */
/** Strip anything secret-shaped or stack-shaped from quoted error text. */
export function redactErrorText(text) {
  return String(text ?? '')
    .replace(/\n\s+at\s+[^\n]*/g, '')
    .replace(/\b(?:sk|rk|pk|ghp|github_pat|xox[baprs])[-_][A-Za-z0-9_-]{8,}\b/g, '[redacted]')
    .replace(/\bBearer\s+\S+/gi, 'Bearer [redacted]')
    .replace(/([?&](?:api[_-]?key|key|token|access_token|secret)=)[^&\s]+/gi, '$1[redacted]')
    .replace(/\b(?:api[_-]?key|token|secret|password)\s*[:=]\s*\S+/gi, (m) => m.split(/[:=]/)[0] + '=[redacted]');
}

export function explainError(err, ctx = {}) {
  const code = errorCode(err);
  const entry = ERROR_MAP[code] || ERROR_MAP.UNKNOWN;
  const merged = {
    ...ctx,
    error: err,
    status: ctx.status ?? err?.status ?? err?.statusCode,
    cause: redactErrorText(typeof err === 'string' ? err : err?.message),
    signal: ctx.signal || (typeof err?.signal === 'string' ? err.signal : undefined),
  };
  // Quoted causes inside message builders read merged.error.message;
  // hand them a redacted copy so a key in a URL never reaches screen.
  if (err && typeof err === 'object') {
    merged.error = { ...err, message: redactErrorText(err.message), status: merged.status };
  }
  const message = entry.message(merged);
  const hint = entry.hint(merged);
  return oneLine(redactErrorText(`${message} ${hint}`));
}

/**
 * The one screen line for any failure the owner sees: plain what
 * happened + Next step, checkpoint preserved wording owned by the
 * caller. Alias kept explicit so screen sites read as screen sites.
 */
export function screenError(err, ctx = {}) {
  return explainError(err, ctx);
}

/**
 * One-line "try X instead" for the tool failures a small model hits most.
 * The patterns are grounded in the exact result text lib/tools.mjs and
 * lib/tool-schema.mjs hand the model ("<path> does not exist. Use
 * write_file to create it.", "No matches.", "INVALID_ARGS: … not valid
 * JSON"), so the suggestion matches what the model actually saw. Returns
 * '' when the failure matches no known pattern — the caller then falls
 * back to the generic "try a different approach" nudge.
 *
 * @param {{name?:string, result?:string, args?:object}} failure
 */
export function suggestToolFix({ name = '', result = '', args = {} } = {}) {
  const text = String(result ?? '');
  const tool = String(name ?? '');
  const isShell = tool === 'bash' || tool === 'run_tests';
  // Truncated / malformed tool JSON: the call never ran.
  if (/INVALID_ARGS|not valid JSON|unexpected token|is not valid JSON/i.test(text)) {
    return 'Try re-emitting the call in the documented shape: <tool_call>{"name":"...","args":{...}}</tool_call> with complete JSON and no prose around it.';
  }
  // edit_file with the wrong old_string: the file exists, the match does not.
  if (tool === 'edit_file' && /old_string was not found/i.test(text)) {
    return 'Try read_file on the file again and copy the exact text (including indentation) into old_string.';
  }
  // edit_file on a file that does not exist yet: edit cannot create.
  if (tool === 'edit_file' && /does not exist/i.test(text)) {
    return 'Try write_file instead: the file does not exist yet, so create it with write_file rather than editing it.';
  }
  // A path that is wrong or missing: look before guessing again. Shell
  // "command not found" is not a path failure and keeps its own recovery.
  if (!isShell && /does not exist|no such file|not found|ENOENT/i.test(text) &&
      (args?.path || /path|file|directory|folder/i.test(text))) {
    return 'Try list_dir on the parent folder first, then read_file the real path that exists. If no such file exists and the task needs it, create it with write_file (honest starter content, no fake data) instead of stopping.';
  }
  // grep with no results: the pattern or the place is wrong.
  if (tool === 'grep' && /no matches/i.test(text)) {
    return 'Try glob for the filename pattern, or grep again with a wider pattern (fewer literal words).';
  }
  // Repair ladder for the other classes a small model dead-ends on
  // (slice E whole-app audit). Each names the next concrete move, so
  // a failure is a step, never a stop.
  if (/old_string.*(?:multiple|more than once|not unique|ambiguous)|matches \d+ places/i.test(text)) {
    return 'Try edit_file again with more surrounding lines in old_string so the match is unique, or multi_edit one occurrence at a time.';
  }
  if (/permission denied|EACCES|EPERM|read-only/i.test(text)) {
    return 'Try working inside $HOME instead of shared/system storage, or fix ownership with chmod u+rw on the exact path. Do not retry the same path unchanged.';
  }
  if (/no space left|ENOSPC|disk full/i.test(text)) {
    return 'Try freeing space first (df -h $HOME, delete .termux-code/checkpoints/*, pkg clean), then retry the write.';
  }
  if (/syntax check failed|SyntaxError|unexpected token/i.test(text)) {
    return 'Try reading the exact line the syntax check named, fix that line only, and rerun the syntax check before any other edit.';
  }
  if (/search unavailable|web_search failed/i.test(text)) {
    return 'Try fetch_url on a known official/docs page directly, or continue with what you know and state the search gap. Do not invent sources and do not retry the same search.';
  }
  if (/fetch_url failed|HTTP (?:403|404|429|5\d\d)/i.test(text)) {
    return 'Try the official/docs URL for the same topic, or web_search for the current page. Do not retry the same URL unchanged.';
  }
  if (/command not found|exit 127/i.test(text)) {
    return 'Try command -v <name> to confirm it is missing, install it with the pkg line the result named (through the normal approval gate), then retry.';
  }
  if (/timed out|timeout/i.test(text) && isShell) {
    return 'Try narrowing the command or running it as a background process job; a server belongs in the process tool, not foreground bash. Do not just rerun it unchanged.';
  }
  if (/termux-api|termux-[a-z-]+.*not found|phone.*not (?:available|connected)|adb.*not found/i.test(text)) {
    return 'Try the phone setup check the result named (Termux:API app installed + pkg install termux-api, or adb wireless debugging pairing for screen control). Report that exact blocker if it is missing; do not fake phone access.';
  }
  if (/MCP .*failed|mcp.*not reachable/i.test(text)) {
    return 'Try /mcp to see which server is down and /mcp test <name> to retry it; continue the task with the local tools meanwhile instead of stopping.';
  }
  if (/binary file|not a regular file|this is a directory/i.test(text)) {
    return 'Try list_dir on it if it is a folder, or file_info to see what it is; read_file only reads regular text files.';
  }
  if (/too large|file is \d+ (?:bytes|lines)/i.test(text)) {
    return 'Try read_range / outline for the part you need instead of the whole file, and append_file in chunks for writes.';
  }
  return '';
}

/** Human name for a signal number/string, for killed-command messages. */
function signalName(signal) {
  const names = { 1: 'SIGHUP', 2: 'SIGINT', 6: 'SIGABRT', 9: 'SIGKILL', 15: 'SIGTERM' };
  if (typeof signal === 'number') return names[signal] || `signal ${signal}`;
  return String(signal || 'a signal');
}

/** Pick out an option explicitly rejected by a command, never one guessed
 * from the command line or a generic usage exit code. */
export function unsupportedCommandOption(text) {
  const diagnostic = String(text ?? '').slice(0, 8000).replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '');
  const found = /\b(?:(?:unknown|unrecognized|unsupported|unexpected|invalid|illegal|no such) (?:option|flag|arguments?)|flag provided but not defined)\s*(?::|=)?\s*['"`‘’“”]?(--?[a-z0-9][a-z0-9_-]{0,63})(?![a-z0-9_-])/i.exec(diagnostic);
  return found?.[1] ?? null;
}

/**
 * A local server that could not bind its port, recognised from the output
 * the server itself printed. Returns { kind, port, line } or null; kind is
 * 'in-use', 'privileged' or 'unavailable', and line is the one plain
 * sentence (cause + Next:) the model and the owner both see.
 *
 * Shapes seen live: Node `listen EADDRINUSE: address already in use
 * :::3000`, Node `listen EACCES: permission denied 0.0.0.0:80`, Python
 * `OSError: [Errno 98] Address already in use`, Python `PermissionError:
 * [Errno 13] Permission denied` from http.server. The privileged case used
 * to fall into the file-permission branch of explainCommand ("could not
 * touch a file it needed... chmod u+rw"), which sent the model chasing
 * file permissions for a port problem and left the owner reading "the
 * local server process was denied permission by the environment"
 * (live 2026-12-12). A bind failure is never a file problem.
 */
export function bindFailure(output, command = '') {
  const text = String(output ?? '');
  const cmd = String(command ?? '');
  const portFrom = (source) => {
    const patterns = [
      /(?:address already in use|permission denied|EADDRINUSE|EACCES)\s+\S*?:(\d{1,5})\b/i,
      /(?:--port[= ]|PORT=|http\.server\s+)(\d{1,5})\b/,
    ];
    for (const re of patterns) {
      const m = re.exec(source);
      if (m) {
        const port = Number(m[1]);
        if (port >= 1 && port <= 65535) return port;
      }
    }
    return null;
  };
  const port = portFrom(text) ?? portFrom(cmd);
  const serverish = /\blisten\b|http\.server|\bserver\b|\bserve\b|run dev|vite|next dev/i.test(`${cmd}\n${text.slice(0, 2000)}`);

  if (/EADDRINUSE|address already in use|errno 98\b/i.test(text)) {
    return {
      kind: 'in-use',
      port,
      line: `${port ? `Port ${port} is already in use` : 'That port is already in use'}: another process is listening there, so this server could not start. ` +
        'Next: run the `ports` tool to see the owner, stop that job (process tool, action list then stop), or start this server on a free port above 1024 (3000, 8000, 8080) and retry.',
    };
  }
  if (/EADDRNOTAVAIL|errno 99\b|cannot assign requested address/i.test(text)) {
    return {
      kind: 'unavailable',
      port,
      line: 'That address is not available on this device, so the server could not bind it. ' +
        'Next: bind 127.0.0.1 (this device only) or 0.0.0.0 (all interfaces) on a port above 1024 and retry.',
    };
  }
  // Python names the file after the colon for a file denial
  // (`Permission denied: '/path'`); a bind denial has no path there.
  const privileged = /listen EACCES|errno 13\b/i.test(text) &&
    !/permission denied:\s*['"]/i.test(text) &&
    (serverish || (port !== null && port < 1024));
  if (privileged) {
    return {
      kind: 'privileged',
      port,
      line: `${port ? `Port ${port} needs root` : 'That port needs root'}: ports below 1024 are privileged and Termux runs unprivileged, so the bind was denied. ` +
        'This is not a file permission problem and chmod will not help. ' +
        'Next: use a port above 1024 (3000, 8000, 8080) and retry.',
    };
  }
  return null;
}

/**
 * Explain a finished shell command. `stdout`/`stderr` may be combined.
 * Returns one plain line for a failure, or null when it exited 0.
 *
 * @param {{code?:number|null, signal?:string|number, timedOut?:boolean,
 *          output?:string, stdout?:string, stderr?:string, command?:string,
 *          timeoutMs?:number}} result
 */
export function explainCommand(result = {}) {
  const command = result.command ? String(result.command).replace(/\s+/g, ' ').trim() : 'the command';
  const rawOutput = firstReason([result.stderr, result.stdout, result.output].filter(Boolean).join(' '), 220);
  // The quote is a sentence in the middle of our sentence; give it a full stop
  // so "No space left on device Next: …" does not run together.
  const output = rawOutput && !/[.!?]$/.test(rawOutput) ? rawOutput + '.' : rawOutput;
  const said = output ? ` It said: ${output}` : '';
  const code = typeof result.code === 'number' ? result.code : null;
  if (result.timedOut) {
    const secs = result.timeoutMs ? Math.max(1, Math.round(result.timeoutMs / 1000)) : null;
    // A hung test is not a slow command: a server that started and then went
    // quiet is usually waiting for a connection to close (keep-alive), and a
    // longer timeout only burns more of the budget. Live 2026-12-10 a raw
    // HTTP test hung because the server answered only on socket `end`, and
    // the model misdiagnosed it for the rest of the run: it blamed the test
    // client and edited the test instead of the server. So the hint names
    // the deadlock, the fix, and where the fix belongs.
    const fullOutput = String(result.output ?? '');
    const startedServer = /\b(?:listening on|listening at|server (?:running|started)|ready on|listening)\b/i.test(fullOutput);
    const looksLikeTest = /\b(?:jest|vitest|node --test|npm test|pytest|go test)\b|\.(?:test|spec)\.[cm]?[jt]s\b/i.test(command);
    // A deliberate server start is not a hang: it printed its listening
    // line and bash stopped it at the timeout, because a foreground server
    // cannot keep running inside a tool call. Naming the keep-alive
    // deadlock here sent the model off to "fix" a working server.
    if (startedServer && !looksLikeTest) {
      return oneLine(`Timed out${secs ? ` after ${secs}s` : ''}: ${command} started a server (it printed a listening line) and was stopped at the timeout; a foreground server cannot keep running inside bash. Next: start it with the process tool (action "start", same command) so it stays up, then curl it to check it answers, and stop it with the process tool when done.`);
    }
    const hang = startedServer || (looksLikeTest && fullOutput.trim().length < 2000);
    const hangNote = hang
      ? ' It was still running with no new output: a test that starts a server usually hangs because the server never closes (keep-alive connections stay open). If no response ever arrived, the server is not answering at all: a raw socket server that only answers on socket `end` deadlocks, because a keep-alive client never closes the socket, so `end` never fires and the client waits for a response forever. Fix the server, not the test: answer as soon as the request is complete (header block received, plus Content-Length bytes of body for a POST) by handling the request in the `data` handler behind a request-complete check, instead of waiting for `end`. Do not fix this by editing the test to close connections or destroy the request. Also check that the server ends its responses and closes idle sockets, and that the test awaits server.close() before finishing.'
      : '';
    const next = hang
      ? 'Next: find what it was waiting on and fix that; do not just rerun with a longer timeout.'
      : 'Next: rerun with a larger timeout (bash timeout_s, up to 900) or narrow the command.';
    return oneLine(`Timed out${secs ? ` after ${secs}s` : ''}: ${command} was still running and was stopped.${output ? ` Last output: ${output}` : ''}${hangNote} ${next}`);
  }
  if (result.signal) {
    const sig = signalName(result.signal);
    if (sig === 'SIGKILL') {
      return oneLine(`Killed: ${command} was killed by Android (likely out of memory).${output ? ` Last output: ${output}` : ''} Next: free memory, then retry with a smaller job; run the sysinfo tool to see what is left.`);
    }
    return oneLine(`Stopped by ${sig}: ${command} did not finish.${output ? ` Last output: ${output}` : ''} Next: rerun it; if it keeps being interrupted, give it its own process job with the process tool.`);
  }
  if (code === 126) {
    return oneLine(`Permission denied: ${command} exists but is not executable. Next: run \`chmod +x\` on it, or start it with its interpreter (\`sh\`/\`node\`).`);
  }
  if (code === 127) {
    const missing = missingShellCommand([result.stderr, result.stdout, result.output].filter(Boolean).join('\n')) ||
      String(result.command || '').trim().split(/\s+/)[0];
    const hint = installHint(missing);
    const next = SOLANA_CLI.has(missing) ? SOLANA_MISSING
      : hint ? `Install it yourself with \`${hint}\` (auto-approved), then confirm it is on PATH.`
        : 'Check whether the command is on PATH and consult its official installation docs.';
    return oneLine(`Command not found: ${q(missing)}. It is not installed, or not on PATH. Next: ${next}`);
  }
  if (code === 0 || code === null) return null;
  // A server that could not bind its port gets the port diagnosis, never
  // the file-permission one below: `listen EACCES ... 0.0.0.0:80` is a
  // privileged port, not a file the command could not touch.
  const bind = bindFailure([result.stderr, result.stdout, result.output].filter(Boolean).join('\n'), command);
  if (bind) return oneLine(bind.line);
  const lower = String(output).toLowerCase();
  if (/no space left on device|enospc/.test(lower)) {
    return oneLine(`Disk full: ${command} stopped because the device ran out of space.${said} Next: run \`df -h $HOME\` and free space (delete checkpoints, \`pkg clean\`), then retry.`);
  }
  if (/permission denied|operation not permitted|eacces|eperm/.test(lower)) {
    return oneLine(`Permission denied: ${command} could not touch a file it needed.${said} Next: check the path with \`ls -ld\` and fix it with \`chmod u+rw\` (or work inside $HOME).`);
  }
  const rejected = unsupportedCommandOption([result.stderr, result.stdout, result.output].filter(Boolean).join('\n'));
  if (rejected) {
    return `Unsupported command option: ${rejected} (exit ${code}). Next: check the exact subcommand's --help, then remove or replace ${rejected} with a documented option. Do not rerun the same command unchanged.`;
  }
  return oneLine(`Command failed (exit ${code}): ${command}.${said || ' It printed no reason.'} Next: run just that command on its own to see the full error, then fix the cause and retry.`);
}

/**
 * A command that never started because spawn itself failed (missing shell,
 * cwd gone). Same one-line contract.
 */
export function explainSpawn(err, { command, cwd } = {}) {
  if (err?.code === 'ENOENT' && cwd) {
    return oneLine(`Cannot start ${q(command)}: the workspace and shell folder ${q(cwd)} does not exist. Next: recreate it, or run the CLI from a folder that exists.`);
  }
  return explainError(err, { command, path: cwd });
}

export { oneLine };

/**
 * Most tools return error strings instead of throwing. Without this,
 * a failed read/write/search counted as success: it cleared the
 * retry-nudge failure slot and recorded stage evidence. Anchored
 * patterns only, so file contents mentioning errors stay success.
 */
export function isToolErrorResult(result) {
  const text = String(result ?? '');
  // A shell result is judged by its exit line elsewhere; its output
  // mentioning "file not found" is debugging evidence, not a tool
  // error shape, and must not trip the broad patterns below.
  if (/^exit \d+\r?(?:\n|$)/.test(text)) return false;
  return /^(?:Error:|Unknown tool:|JSON syntax error:|Syntax check failed|Could not\b)/.test(text) ||
    /^(?:read_file|list_dir|write_file|append_file|edit_file|multi_edit|apply_patch|grep|glob|fetch_url|web_search):[^\n]*(?:not found|does not exist|failed|not a directory)/i.test(text) ||
    // Read/write failures that used to count as success (live
    // 2026-12-17: read_file on a directory, write_file shape errors
    // and edit-guard refusals repeated until the step budget died,
    // because neither the error streak nor the loop detector saw
    // them as failures). Anchored at the head, so file contents
    // mentioning these words stay success.
    /^(?:read_file|read_files|list_dir|write_file|append_file|edit_file|multi_edit|apply_patch|grep): (?:this is a directory|not a regular file|binary file|path must be|start_line|File not found|Not a folder|That is a folder|That file is read-only|That folder is read-only|Invalid path|Permission denied|Operation not permitted|Invalid file name|Disk full|Read-only|Path is outside|directory not found|not a directory|path "[^"]*" not found|file was not searched)/i.test(text) ||
    /^(?:read_file|read_files|list_dir|write_file|append_file|edit_file|multi_edit|apply_patch|grep): [^\n]*\bis excluded by\b/.test(text) ||
    /^(?:content|path|edits|patch) must be\b/.test(text) ||
    /^(?:old_string|Edit \d+: old_string)\b/.test(text) ||
    /^Refusing to edit\b/.test(text) ||
    /^\S+ does not exist\. Use write_file to create it\./.test(text) ||
    // Frontier read shapes (read_range/file_info/outline/json_query):
    // "<path> does not exist." followed by the did-you-mean/listing
    // hint. The old pattern demanded "Use write_file" right after,
    // so every hinted miss counted as success and reset the streak.
    /^[^\n]{1,200} does not exist\.(?: Did you mean:| Closest real paths:| The folder | [^\n]* contains:| If the task needs)/.test(text) ||
    // apply_patch on a missing file: "<path>: does not exist".
    /^[^\n]{1,200}: does not exist\b/.test(text) ||
    // read_files where every file failed: per-file error lines and
    // no "--- label ---" content header. A partial success (some
    // files read) stays success; its misses are recorded separately.
    (!/^--- /m.test(text) &&
      /^[^\n]{1,200}: (?:File not found|directory;|not a regular file|binary file|too large|Invalid path|Path is outside|Path is a symlink|[^\n]*\bis excluded by\b)/m.test(text) &&
      !/^\s*\d+\t/m.test(text)) ||
    /^(?:REPEAT_ERROR|RESEARCH_REPEAT|SPEC_FILE|TESTS_PROTECTED|INVALID_ARGS|UNKNOWN_TOOL):/.test(text) ||
    /\bNothing was written\./.test(text) ||
    /^(?:web_search|fetch_url) failed\b/.test(text) ||
    // Phone / MCP / browser / device failure shapes (slice E audit):
    // these returned plain strings the streak/loop detectors read as
    // success, so the same failing call repeated to the step budget.
    /^(?:phone_control|phone|device|browser|mcp|recon)\b[^\n]*(?:failed|not reachable|not available|not connected|timed out)/i.test(text) ||
    /^MCP (?:call|resource read|prompt) failed\b/.test(text) ||
    /^(?:fetch_url|web_search):[^\n]*(?:HTTP \d{3}|timed out|failed)/i.test(text);
}
