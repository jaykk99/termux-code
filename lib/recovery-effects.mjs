/**
 * Observed outside effects for checkpoints and rewind warnings.
 *
 * A checkpoint/rewind restores workspace files and task state. It cannot
 * stop a server the agent started, unsend a network request, or undo a file
 * written outside the launch folder. This module names those effects in
 * plain words so the resume line and /rewind never imply more than they do.
 */
import path from 'node:path';
import { redactAllSecrets } from './secret-guard.mjs';

function oneLine(value, max = 140) {
  return redactAllSecrets(String(value ?? ''))
    .replace(/[\u0000-\u001f\u007f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max);
}

function safeHost(value) {
  try {
    const u = new URL(String(value));
    return `${u.protocol}//${u.host}${u.pathname}`.slice(0, 120);
  } catch {
    return oneLine(String(value).replace(/[?#].*$/, ''), 100);
  }
}

function shellTargets(command) {
  const text = String(command ?? '');
  const out = [];
  for (const m of text.matchAll(/(?:^|[^>])>{1,2}\s*(?:"([^"]+)"|'([^']+)'|([^\s;&|()]+))/g)) {
    out.push(m[1] || m[2] || m[3]);
  }
  const words = text.split(/\s+/);
  for (let i = 0; i < words.length; i += 1) {
    const w = words[i].replace(/^["']|["']$/g, '');
    const base = path.basename(w);
    if (['tee', 'rm', 'mv', 'cp', 'install', 'touch', 'mkdir', 'truncate', 'sed'].includes(base)) {
      for (let j = i + 1; j < words.length && j < i + 8; j += 1) {
        const arg = words[j].replace(/^["']|["']$/g, '');
        if (!arg || arg.startsWith('-') || /[;&|]/.test(arg)) continue;
        if (base === 'sed' && /^s[/|]/.test(arg)) continue;
        out.push(arg);
      }
    }
  }
  return out.filter((p) => typeof p === 'string' && p && !/^[a-z]+:\/\//i.test(p) && !p.startsWith('-'));
}

function escapesRoot(target, root) {
  const raw = String(target ?? '');
  if (!raw) return false;
  if (/^~(?:\/|$)|^\$HOME(?:\/|$)|\$\{HOME\}/.test(raw)) return true;
  if (!path.isAbsolute(raw)) return false;
  const base = path.resolve(root || process.cwd());
  const resolved = path.resolve(raw);
  return resolved !== base && !resolved.startsWith(base + path.sep);
}


// Audit 500 outbound verb class: git push / npm publish /
// docker push / ./deploy.sh / make deploy / node send.mjs
// recorded NO external effect, so a checkpoint/rewind implied
// they could be undone. An outbound verb (push/publish/
// deploy/release/send/upload) in shell position — command,
// subcommand, make target, package script, or script-file
// stem — is an external effect. Local work stays clean:
// git status, npm test, echo/grep/cat mentioning the verb.
const OUTBOUND_VERBS500 = new Set(['push', 'publish', 'deploy',
  'release', 'send', 'upload', 'ship']); // audit501 ship verb
const stemVerb500 = (token) => {
  const base = path.basename(String(token || '').replace(/^['"]|['"]$/g, ''))
    .toLowerCase().replace(/\.[a-z0-9]+$/, '');
  const first = base.split(/[-_.:]/)[0]; // audit502 deploy:prod script/target
  return OUTBOUND_VERBS500.has(base) || OUTBOUND_VERBS500.has(first);
};
function shellSegments500(command) {
  const out = []; let cur = ''; let quote = null;
  const text = String(command ?? '');
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (quote) { cur += ch; if (ch === quote) quote = null; continue; }
    if (ch === '"' || ch === "'") { quote = ch; cur += ch; continue; }
    if (ch === ';' || ch === '\n' || ch === '|'
      || ch === '&') {
      if ((ch === '&' || ch === '|') && text[i + 1] === ch) i += 1;
      if (cur.trim()) out.push(cur.trim());
      cur = ''; continue;
    }
    cur += ch;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

/**
 * Audit 501 external-effect CLI table + recursive unwrap.
 * gh pr create / kubectl apply / terraform apply / aws s3 cp
 * s3:// / vercel|netlify|fly|wrangler deploy / cargo|poetry
 * publish / gem push / make ship / scripts/ship recorded NO
 * external effect, and timeout/nohup/subshell/sudo/eval/
 * docker exec/yarn workspace/npx wrappers hid the verb.
 * Structural: a known CLI + mutating subcommand (table), with
 * wrapper prefixes unwrapped recursively. Read-only forms
 * stay clean (terraform plan, kubectl get, aws s3 ls, gh pr
 * list, git status, echo deploy). Dry-run decision: an
 * explicit --dry-run (client/server/true) the CLI honours is
 * proven no-external for that segment; --dry-run=false/none
 * is a real run and stays external.
 */
const CLI_MUTATING501 = {
  gh: new Set(['create', 'merge', 'close', 'reopen', 'comment', 'edit',
    'upload', 'delete', 'fork', 'run', 'enable', 'disable', 'set',
    'review', 'ready', 'lock', 'unlock', 'pin', 'unpin']),
  kubectl: new Set(['apply', 'create', 'delete', 'patch', 'replace',
    'scale', 'expose', 'run', 'label', 'annotate', 'taint', 'cordon',
    'uncordon', 'drain', 'rollout', 'set', 'autoscale', 'cp']),
  terraform: new Set(['apply', 'destroy', 'import', 'taint', 'untaint']),
  tofu: new Set(['apply', 'destroy', 'import', 'taint', 'untaint']),
  vercel: new Set(['deploy', 'promote', 'rollback', 'alias', 'domains',
    'env', 'link', 'remove', 'rm']),
  netlify: new Set(['deploy', 'env', 'sites', 'addons', 'functions']),
  fly: new Set(['deploy', 'scale', 'secrets', 'volumes', 'apps',
    'destroy', 'restart', 'suspend', 'resume']),
  flyctl: new Set(['deploy', 'scale', 'secrets', 'volumes', 'apps',
    'destroy', 'restart', 'suspend', 'resume']),
  wrangler: new Set(['deploy', 'publish', 'delete', 'secret', 'kv',
    'r2', 'd1', 'queues', 'pages']),
  cargo: new Set(['publish', 'yank']),
  gem: new Set(['push', 'yank', 'owner']),
  poetry: new Set(['publish']),
  twine: new Set(['upload']),
  helm: new Set(['upgrade', 'install', 'uninstall', 'push', 'rollback']),
  pulumi: new Set(['up', 'destroy', 'refresh', 'import']),
  firebase: new Set(['deploy', 'hosting', 'functions', 'firestore']),
  serverless: new Set(['deploy', 'remove', 'invoke']),
  sls: new Set(['deploy', 'remove', 'invoke']),
  supabase: new Set(['deploy', 'push', 'link', 'migration']),
  gcloud: new Set(['deploy', 'create', 'delete', 'update', 'run',
    'functions', 'app', 'sql', 'compute', 'container']),
  railway: new Set(['up', 'deploy', 'redeploy', 'restart', 'down', 'remove', 'delete', 'variables', 'domain', 'link']), // audit502 railway up
  az: new Set(['create', 'delete', 'update', 'deploy', 'webapp',
    'functionapp', 'aks', 'group']),
};
const AWS_MUTATING501 = /^(?:create|delete|put|update|remove|add|attach|detach|start|stop|terminate|run|deploy|publish|send|upload|copy|move|sync|cp|mv|rm|mb|rb|register|deregister|enable|disable|modify|set|tag|untag|invoke|execute|restore|reboot|associate|disassociate|authorize|revoke)/;
function isDryRun501(words) {
  // Audit 502 spaced boolean: '--dry-run false' is a real run
  // (external), '--dry-run true/client/server' is proven
  // no-external, exactly like the = forms.
  for (let i = 0; i < words.length; i += 1) {
    const m = /^--?dry-?run(?:=(.*))?$/i.exec(words[i]);
    if (!m) continue;
    let v = m[1];
    if (v === undefined) {
      const next = (words[i + 1] || '').toLowerCase();
      v = ['true', 'false', 'none', 'no', 'yes', '0', '1', 'off', 'on',
        'client', 'server'].includes(next) ? next : 'true';
    }
    return !['false', 'none', 'no', '0', 'off'].includes(v.toLowerCase());
  }
  return false;
}
// Audit 502 --help/--list is proven no-external: the CLI
// prints help/a list and mutates nothing. A =false value or
// a flag after '--' (passed to the script) proves nothing.
function isHelpOrList502(words) {
  for (const w of words) {
    if (w === '--') return false;
    const m = /^--(help|list)(?:=(.*))?$/i.exec(w);
    if (m) {
      const v = (m[2] ?? 'true').toLowerCase();
      return !['false', 'none', 'no', '0', 'off'].includes(v);
    }
  }
  return false;
}
function tokenize501(segment) {
  const words = [];
  let cur = ''; let quote = null;
  for (let i = 0; i < segment.length; i += 1) {
    const ch = segment[i];
    if (quote) {
      if (ch === quote) quote = null;
      else cur += ch;
      continue;
    }
    if (ch === '"' || ch === "'") { quote = ch; continue; }
    if (/\s/.test(ch)) {
      if (cur) { words.push(cur); cur = ''; }
      continue;
    }
    cur += ch;
  }
  if (cur) words.push(cur);
  return words;
}
function unwrapSegment501(words, depth = 0) {
  // Returns a word list with wrapper prefixes removed, or a
  // nested command string to re-check, recursively.
  if (depth > 6 || !words.length) return words;
  let w = [...words];
  // Subshell / brace group dress.
  while (w.length && /^[({]+$/.test(w[0])) w = w.slice(1);
  if (w.length) w[0] = w[0].replace(/^[({]+/, '');
  while (w.length && /^[)}]+$/.test(w[w.length - 1])) w = w.slice(0, -1);
  if (w.length) w[w.length - 1] = w[w.length - 1].replace(/[)}]+$/, '');
  if (!w.length) return w;
  const cmd = path.basename(w[0]).toLowerCase();
  const skipFlags = (list, valueFlags = new Set()) => {
    let i = 0;
    while (i < list.length && list[i].startsWith('-') && list[i] !== '-') {
      i += valueFlags.has(list[i]) ? 2 : 1;
    }
    return list.slice(i);
  };
  if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(w[0])
    || ['env', 'command', 'time', 'nice', 'stdbuf', 'nohup'].includes(cmd)) {
    let rest = w.slice(1);
    if (cmd === 'env') rest = skipFlags(rest.filter((x) => !/^[A-Za-z_][A-Za-z0-9_]*=/.test(x)));
    else if (cmd === 'nice' || cmd === 'stdbuf') rest = skipFlags(rest, new Set(['-n', '-o', '-e', '-i']));
    else rest = rest.filter((x) => !/^[A-Za-z_][A-Za-z0-9_]*=/.test(x));
    return unwrapSegment501(rest, depth + 1);
  }
  if (cmd === 'sudo') {
    return unwrapSegment501(skipFlags(w.slice(1),
      new Set(['-u', '-g', '-h', '-p', '--user', '--group'])), depth + 1);
  }
  if (cmd === 'timeout') {
    const rest = skipFlags(w.slice(1), new Set(['-k', '-s', '--kill-after', '--signal']));
    return unwrapSegment501(rest.slice(1), depth + 1); // drop duration
  }
  if (cmd === 'eval') return unwrapSegment501(tokenize501(w.slice(1).join(' ')), depth + 1);
  if (['bash', 'sh', 'zsh'].includes(cmd) && w[1] === '-c') {
    return unwrapSegment501(tokenize501(w.slice(2).join(' ')), depth + 1);
  }
  if (['docker', 'podman'].includes(cmd) && w[1] === 'exec') {
    const rest = skipFlags(w.slice(2),
      new Set(['-e', '--env', '-u', '--user', '-w', '--workdir', '--env-file']));
    return unwrapSegment501(rest.slice(1), depth + 1); // drop container
  }
  if (['npx', 'bunx'].includes(cmd)) {
    return unwrapSegment501(skipFlags(w.slice(1),
      new Set(['-p', '--package', '-c', '--call'])), depth + 1);
  }
  if (['npm', 'yarn', 'pnpm', 'bun'].includes(cmd)
    && ['exec', 'x', 'dlx'].includes((w[1] || '').toLowerCase())) {
    return unwrapSegment501(skipFlags(w.slice(2),
      new Set(['-p', '--package'])), depth + 1);
  }
  if (cmd === 'yarn' && (w[1] || '').toLowerCase() === 'workspace') {
    // yarn workspace <name> <script|publish|run ...>
    const rest = w.slice(3);
    if ((rest[0] || '').toLowerCase() === 'run') return unwrapSegment501(['yarn', ...rest], depth + 1);
    return unwrapSegment501(['yarn', ...rest], depth + 1);
  }
  // Audit 502 find -exec / xargs unwrap: the executed
  // command rides after -exec/-execdir (find) or after
  // xargs flags; judge that command, not find/xargs itself.
  if (cmd === 'find') {
    const at = w.findIndex((x) => x === '-exec' || x === '-execdir');
    if (at >= 0) {
      const rest = w.slice(at + 1).filter((x) => x !== ';' && x !== '\\;' && x !== '+' && x !== '{}');
      if (rest.length) return unwrapSegment501(rest, depth + 1);
    }
    return w;
  }
  if (cmd === 'xargs') {
    const rest = skipFlags(w.slice(1),
      new Set(['-I', '-i', '-n', '-P', '-L', '-d', '-a', '-s', '-E',
        '--replace', '--max-args', '--max-procs', '--max-lines',
        '--delimiter', '--arg-file', '--max-chars', '--eof']));
    if (rest.length) return unwrapSegment501(rest, depth + 1);
    return w;
  }
  if (['pnpm', 'yarn', 'npm'].includes(cmd)) {
    // pnpm --filter app publish / npm -w app publish
    const rest = skipFlags(w.slice(1),
      new Set(['--filter', '-F', '-w', '--workspace', '-C', '--dir', '--prefix']));
    if (rest.length !== w.length - 1) return unwrapSegment501([cmd, ...rest], depth + 1);
  }
  return w;
}
function cliMutating501(words) {
  if (!words.length || isDryRun501(words) || isHelpOrList502(words)) return false;
  const cmd = path.basename(words[0]).toLowerCase();
  const rest = words.slice(1).filter((x) => !x.startsWith('-'));
  // Bare vercel deploys; vercel --prod deploys.
  if (cmd === 'vercel' && (!rest.length || words.includes('--prod'))) return true;
  if (cmd === 'aws') {
    if (rest[0] === 's3') {
      return ['cp', 'sync', 'mv', 'rm', 'mb', 'rb'].includes(rest[1] || '')
        && (rest[1] === 'mb' || rest[1] === 'rb' || rest[1] === 'rm'
          || words.some((x) => /^s3:\/\//i.test(x)));
    }
    return rest.length >= 2 && AWS_MUTATING501.test(rest[1] || '');
  }
  if (cmd === 'gh' && rest[0] === 'api') {
    return words.some((x, i) => /^(?:-X|--method)$/.test(x)
      && /^(?:POST|PUT|PATCH|DELETE)$/i.test(words[i + 1] || ''))
      || words.some((x) => /^--method=(?:POST|PUT|PATCH|DELETE)$/i.test(x));
  }
  if ((cmd === 'terraform' || cmd === 'tofu') && rest[0] === 'state') {
    return ['rm', 'mv', 'push'].includes(rest[1] || '');
  }
  if (cmd === 'kubectl' && rest[0] === 'rollout') {
    return ['restart', 'undo'].includes(rest[1] || '');
  }
  // Audit 502 docker compose push / buildx build --push /
  // docker build --push: verb in the second subcommand slot
  // or the --push flag is the external effect.
  if (cmd === 'docker' || cmd === 'podman') {
    const subs = rest.map((x) => x.toLowerCase());
    if (subs[0] === 'compose' && subs[1] === 'push') return true;
    if (words.some((x) => /^--push(?:=(.*))?$/i.test(x)
      && !['false', 'none', 'no', '0', 'off'].includes((/^--push=(.*)$/i.exec(x)?.[1] ?? 'true').toLowerCase()))) return true;
  }
  // Audit 503 mutating table, exec-unwrapped like the rest
  // (sudo/timeout/find -exec/xargs already unwrap to here).
  // Read-only forms stay clean: ansible --check, psql
  // SELECT, kubectl get, terraform plan. Decision (500,
  // kept): curl GET / ssh ls are outbound-read external
  // effects (request kind in detectExternalEffects); POST
  // is never weakened.
  const joined503 = words.join(' ');
  if (cmd === 'ansible-playbook' || cmd === 'ansible') {
    if (words.some((x) => /^--(?:check|diff|list-hosts|list-tasks|list-tags|syntax-check)(?:=.*)?$/i.test(x))) return false;
    if (cmd === 'ansible-playbook') return rest.length > 0;
    return /(?:^|\s)-m\s*(?:shell|command|raw|copy|file|service|systemd|apt|yum|dnf|user|group|template|lineinfile|replace|git|uri|get_url)\b/i.test(joined503)
      || rest.some((x) => ['all', 'localhost'].includes(x.toLowerCase()));
  }
  if (['psql', 'mysql', 'mariadb', 'sqlite3'].includes(cmd)) {
    return /\b(?:drop|delete|insert|update|alter|truncate|create|grant|revoke|replace|vacuum|reindex)\b/i.test(joined503);
  }
  if (cmd === 'redis-cli') {
    return rest.some((x) => /^(?:flushall|flushdb|del|set|setex|hset|lpush|rpush|sadd|zadd|expire|rename|move|swapdb|shutdown|bgsave|save|config|acl|eval|script)$/i.test(x));
  }
  if (cmd === 'mongosh' || cmd === 'mongo') {
    return /\b(?:dropDatabase|drop|deleteMany|deleteOne|updateMany|updateOne|insertMany|insertOne|createCollection|createIndex|renameCollection|bulkWrite)\b/.test(joined503);
  }
  if (cmd === 'rclone') {
    return ['sync', 'copy', 'move', 'delete', 'purge', 'mkdir', 'rmdir', 'copyto', 'moveto', 'bisync']
      .includes((rest[0] || '').toLowerCase());
  }
  if (cmd === 'heroku') {
    return rest.some((x) => /^(?:ps:scale|ps:restart|ps:stop|scale|restart|config:set|config:unset|addons:create|addons:destroy|apps:create|apps:destroy|deploy|releases:rollback|maintenance:on|maintenance:off)$/i.test(x));
  }
  if (cmd === 'doctl') {
    return rest.slice(0, 4).some((x) => ['create', 'delete', 'update', 'destroy', 'resize', 'rebuild', 'power-off', 'power-on', 'shutdown', 'tag', 'untag']
      .includes(x.toLowerCase()));
  }
  if (['npm', 'yarn', 'pnpm'].includes(cmd) && (rest[0] || '').toLowerCase() === 'token') {
    return ['create', 'revoke', 'delete'].includes((rest[1] || '').toLowerCase());
  }
  if (cmd === 'systemctl') {
    return rest.some((x) => ['restart', 'start', 'stop', 'enable', 'disable', 'mask', 'unmask', 'reload', 'kill', 'daemon-reload', 'poweroff', 'reboot']
      .includes(x.toLowerCase()));
  }
  if (cmd === 'service') {
    return rest.some((x) => ['restart', 'start', 'stop', 'reload'].includes(x.toLowerCase()));
  }
  const table = CLI_MUTATING501[cmd];
  if (table) {
    // Mutating subcommand in the first two subcommand slots
    // (gh pr create, wrangler pages deploy, fly apps destroy).
    // Read-only slots (gh pr list, kubectl get) never match.
    if (table.has((rest[0] || '').toLowerCase())
      || table.has((rest[1] || '').toLowerCase())) return true;
    // vercel/netlify/fly/wrangler deploy verb anywhere early.
    if (['vercel', 'netlify', 'fly', 'flyctl', 'wrangler'].includes(cmd)
      && rest.slice(0, 3).some((x) => ['deploy', 'publish'].includes(x.toLowerCase()))) return true;
  }
  return false;
}

function outboundShell500(command) {
  for (const segment of shellSegments500(command)) {
    const rawWords = tokenize501(segment);
    if (isDryRun501(rawWords) || isHelpOrList502(rawWords)) continue; // audit501/502 proven no-external
    const unwrapped = unwrapSegment501(rawWords);
    if (cliMutating501(unwrapped)) return segment;
    const words = unwrapped;
    let i = 0;
    while (i < words.length && (/^[A-Za-z_][A-Za-z0-9_]*=/.test(words[i])
      || ['sudo', 'env', 'command', 'time', 'nice'].includes(words[i]))) i += 1;
    if (i >= words.length) continue;
    const cmd = path.basename(words[i]).toLowerCase();
    const rest = [];
    const flagWithValue = new Set(['-C', '-c', '--git-dir', '--work-tree',
      '--context', '--prefix', '--registry', '--namespace', '-n', '--repo']);
    for (let j = i + 1; j < words.length; j += 1) {
      if (flagWithValue.has(words[j])) { j += 1; continue; }
      if (words[j].startsWith('-')) continue;
      rest.push(words[j]);
    }
    const sub = (rest[0] || '').toLowerCase();
    if (['git', 'docker', 'podman', 'npm', 'yarn', 'pnpm', 'bun',
      'helm', 'kubectl', 'gh'].includes(cmd)
      && OUTBOUND_VERBS500.has(sub)) return segment;
    // Audit 502 verb in second subcommand slot (docker
    // compose push) and colon script (npm/yarn deploy:prod,
    // npm run deploy:prod via stemVerb colon split).
    if (['docker', 'podman'].includes(cmd)
      && ['compose', 'buildx'].includes(sub)
      && OUTBOUND_VERBS500.has((rest[1] || '').toLowerCase())) return segment;
    if (['npm', 'yarn', 'pnpm', 'bun'].includes(cmd)
      && stemVerb500(sub)) return segment;
    if (['npm', 'yarn', 'pnpm', 'bun'].includes(cmd)
      && sub === 'run' && stemVerb500(rest[1])) return segment;
    if (['yarn', 'pnpm', 'bun'].includes(cmd) && stemVerb500(sub)) return segment;
    if (cmd === 'make' && rest.some((w) => stemVerb500(w))) return segment;
    if (['node', 'bun', 'deno', 'python', 'python3', 'bash', 'sh',
      'zsh', 'ruby', 'perl'].includes(cmd)
      && rest[0] && stemVerb500(rest[0])) return segment;
    // Direct script/command in shell position: ./deploy.sh,
    // deploy.sh, send-email, upload-to-s3.
    if (stemVerb500(words[i])) return segment;
  }
  return null;
}

/** Effects observed for one tool call. Returns [{kind, text}], deduped by text. */
export function detectExternalEffects(name, args = {}, { root = '' } = {}) {
  const effects = [];
  const add = (kind, text) => {
    const clean = oneLine(text, 180);
    if (clean && !effects.some((e) => e.text === clean)) effects.push({ kind, text: clean });
  };
  const tool = String(name || '');
  if (tool === 'process' && ['start', 'restart'].includes(String(args?.action || ''))) {
    add('server', `started server/background process: ${oneLine(args?.command || args?.name || 'process', 120)}`);
  }
  if (['http_request', 'fetch_url', 'download_file', 'web_search', 'browser'].includes(tool)) {
    const target = args?.url ? safeHost(args.url)
      : args?.query ? `search "${oneLine(args.query, 70)}"`
        : args?.action ? `${tool} ${oneLine(args.action, 40)}` : tool;
    add('request', `sent request: ${target}`);
  }
  if (tool === 'bash' || tool === 'run_tests') {
    const cmd = String(args?.command ?? '');
    // Audit 504 segment-tokenized request detection: quoted
    // mentions (echo/grep "curl https://x") and help/version
    // forms (curl --help, ssh -V, man curl, which curl) send
    // nothing. Judge each segment's unwrapped command word;
    // curl GET / ssh ls stay outbound-read external, POST /
    // upload / data forms are never weakened.
    let request504 = null;
    for (const segment of shellSegments500(cmd)) {
      const words = unwrapSegment501(tokenize501(segment));
      if (!words.length) continue;
      const head = path.basename(words[0]).toLowerCase();
      if (/^https?:\/\//i.test(words[0])) { request504 = segment; break; }
      if (!['curl', 'wget', 'nc', 'ncat', 'ssh', 'scp', 'rsync'].includes(head)) continue;
      if (isHelpOrList502(words)) continue;
      if (words.slice(1).some((w) => /^(?:--version|-V|-h)$/.test(w)
        || /^--help=(?:true|yes|1|on)$/i.test(w))) continue;
      if ((words[1] || '').toLowerCase() === 'help') continue;
      request504 = segment;
      break;
    }
    if (request504) {
      const url = /\bhttps?:\/\/[^\s'"|;]+/i.exec(request504)?.[0];
      add('request', `sent request via shell: ${url ? safeHost(url) : oneLine(request504, 90)}`);
    }
    const outbound = outboundShell500(cmd);
    if (outbound) add('external', `sent/published externally: ${oneLine(outbound, 120)}`);
    const outside = shellTargets(cmd).filter((p) => escapesRoot(p, root));
    for (const target of outside.slice(0, 4)) add('outside-write', `wrote outside the launch folder: ${oneLine(target, 120)}`);
  }
  return effects;
}

export function normalizeExternalEffects(value, limit = 12) {
  const list = Array.isArray(value) ? value : [];
  const seen = new Set();
  const out = [];
  for (const raw of list) {
    const text = typeof raw === 'string' ? oneLine(raw, 220)
      : oneLine(raw?.text || raw?.summary || '', 220);
    if (!text || seen.has(text)) continue;
    seen.add(text);
    out.push(text);
    if (out.length >= limit) break;
  }
  return out;
}

export function mergeExternalEffects(a = [], b = []) {
  return normalizeExternalEffects([...(Array.isArray(a) ? a : []), ...(Array.isArray(b) ? b : [])]);
}

/** Plain sentence for a resume line or rewind box. */
export function formatExternalEffectsNotice(effects = []) {
  const list = normalizeExternalEffects(effects);
  if (!list.length) {
    return 'Checkpoint does not undo outside effects (started servers, sent requests, or files written outside the launch folder); none were recorded before the stop.';
  }
  return `Checkpoint does not undo outside effects: ${list.join('; ')}.`;
}
