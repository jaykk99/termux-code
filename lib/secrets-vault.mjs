/**
 * Local secrets vault: J's own secrets, on his device only.
 *
 * No passphrase, no yes/no prompts (J, 2026-12-17: "it's too legit of
 * a vault it doesn't need a pass phrase just to get the secrets").
 * Encrypted at rest, always: a device-local key, generated once and
 * stored 0600 next to the vault outside git, seals the whole vault
 * with AES-256-GCM into one 0600 file under ~/.termux-code/. Unlock
 * is automatic in session. Plain warning, his chosen tradeoff:
 * anyone with this phone can pull vault secrets.
 *
 * Legacy passphrase vaults (v1, scrypt) still open when the passphrase
 * is known/configured (TERMUX_CODE_VAULT_PASSPHRASE or the constructor
 * option) and migrate to the device key on that open; new saves always
 * use the device key. A legacy vault with no configured passphrase is
 * kept aside untouched (never deleted, never prompted for) while new
 * saves go to a fresh device-key vault; configuring the passphrase
 * later merges the kept-aside entries in.
 *
 * Two ways in, both automatic:
 *   - explicit: /secret set|get|list|delete (set prompts hidden for
 *     the value only, never typed on the command line);
 *   - automatic: every incoming prompt is scanned locally BEFORE any
 *     model call (detectSecrets). Anything that looks like a secret,
 *     sure or unsure, is stored with zero prompts and one plain line
 *     ("Saved as <name> in your vault."); the prompt continues with a
 *     placeholder like [secret: openai-key saved in vault].
 *
 * Model-facing vault reads return metadata only.
 */
import { createCipheriv, createDecipheriv, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const VAULT_IDLE_MS = 5 * 60_000;
const SCRYPT = { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };
export const WRONG_PASSPHRASE = 'Could not unlock the old passphrase vault. Check the configured passphrase.';
export const VAULT_WARNING = 'Anyone with this phone can pull vault secrets, no passphrase. That is the tradeoff for zero prompts.';

export function defaultVaultFile(env = process.env) {
  if (env.TERMUX_CODE_SECRETS_FILE) return env.TERMUX_CODE_SECRETS_FILE;
  return path.join(os.homedir(), '.termux-code', 'secrets.vault.json');
}

export function validSecretName(name) {
  return /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(String(name ?? ''));
}

/**
 * Owner authorization for protected secret files (audit-458). A bare
 * keyword mention never authorizes: "fix the vault bug" and "do not
 * touch the vault" both used to pass the old /\bvault|secret\b/ test.
 * Only an affirmative request counts (a request verb aimed at the
 * vault/a secret, a /vault or /secret command, "what secrets do I
 * have"), and any negated mention in the prompt vetoes the whole
 * prompt: the owner can rephrase, a model cannot talk its way in.
 * Checkpoint signing secrets need their own affirmative mention:
 * asking for a vault secret does not authorize the checkpoint keys.
 */
const ASK_VERB = '(?:show|get|use|pull|read|open|list|give|fetch|retrieve|check|inject|load|print|display|need|want|tell me)';
function affirmativeAsk(ownerPrompt, targetSource, { slashCommand = false } = {}) {
  const text = String(ownerPrompt ?? '');
  if (!text.trim()) return false;
  const target = new RegExp(`\\b(?:${targetSource})\\b`, 'i');
  const negated = new RegExp(
    `\\b(?:do not|don't|dont|never|not|no|without|avoid|stop|leave|hands off|keep away from)\\b[^,.;\\n]{0,40}?\\b(?:${targetSource})\\b`
    + `|\\b(?:${targetSource})\\b[^,.;\\n]{0,24}?\\b(?:alone|untouched|off[- ]limits)\\b`, 'i');
  if (negated.test(text)) return false;
  if (slashCommand && /(?:^|\s)\/(?:vault|secret)\b/i.test(text)) return true;
  // Coding talk about the vault/secret code is not a request for the
  // secret itself ("check the vault guard", "read the secret tests").
  const codeTalk = new RegExp(`\\b(?:${targetSource})\\s+(?:code|bug|bugs|test|tests|file|files|module|guard|lane|logic|implementation)\\b`, 'i');
  for (const clause of text.split(/[,.;\n]+/)) {
    if (!target.test(clause) || codeTalk.test(clause)) continue;
    if (new RegExp(`\\b${ASK_VERB}\\b[^,.;\\n]{0,48}?\\b(?:${targetSource})\\b`, 'i').test(clause)) return true;
    if (/\b(?:what|which)\s+(?:secrets?|keys?)\b/i.test(clause)) return true;
    if (new RegExp(`\\b(?:my|the)\\s+(?:${targetSource})\\b[^,.;\\n]{0,24}?\\b(?:please|now)\\b`, 'i').test(clause)) return true;
  }
  return false;
}

/** The owner affirmatively asked for the vault / a secret. */
export function ownerAskedVault(ownerPrompt) {
  return affirmativeAsk(ownerPrompt, 'vault|secrets?', { slashCommand: true });
}

/** The owner affirmatively asked for a checkpoint signing secret. */
export function ownerAskedCheckpointSecret(ownerPrompt) {
  return affirmativeAsk(ownerPrompt,
    'checkpoint[- ](?:secret|key|signing)|(?:secret|key|signing)[- ](?:for|of)[- ](?:the[- ])?checkpoint');
}

/**
 * Canonical protected secret files (audit-458): every lane (read,
 * grep, glob, list, write, edit, shell) judges paths against this one
 * set, resolved from configuration, never from basenames alone, so a
 * normal workspace file that happens to share a name stays normal.
 * Configured AND default locations are both protected: pointing the
 * vault/CC state inside the workspace (or launching from home) must
 * not unguard the other location. Provider parks are deliberately
 * absent: provider name -> expiry only, nothing secret in that file.
 */
export function protectedSecretPaths({ env = process.env, home = null, extraCheckpointDirs = [] } = {}) {
  const homeDir = path.resolve(home || env.HOME || os.homedir());
  const entries = new Map();
  const add = (file, kind) => {
    if (!file) return;
    const resolved = path.resolve(String(file));
    if (!entries.has(resolved)) entries.set(resolved, { path: resolved, kind });
  };
  const vaultFiles = [
    env.TERMUX_CODE_SECRETS_FILE,
    path.join(homeDir, '.termux-code', 'secrets.vault.json'),
    path.join(os.homedir(), '.termux-code', 'secrets.vault.json'),
  ];
  for (const file of vaultFiles) {
    add(file, 'vault');
    if (file) {
      add(`${path.resolve(String(file))}.legacy.json`, 'vault');
      add(path.join(path.dirname(path.resolve(String(file))), 'secrets.key'), 'vault');
    }
  }
  add(env.TERMUX_CODE_SECRETS_KEY_FILE, 'vault');
  const ccDirs = [
    env.TERMUX_CODE_CC_STATE_DIR,
    path.join(homeDir, '.termux-code', 'cc-script'),
    path.join(os.homedir(), '.termux-code', 'cc-script'),
    ...extraCheckpointDirs,
  ];
  for (const dir of ccDirs) if (dir) add(path.join(String(dir), 'checkpoint-secret.key'), 'checkpoint');
  add(path.join(homeDir, '.termux-code', 'task-checkpoint', 'checkpoint-secret.key'), 'checkpoint');
  add(path.join(os.homedir(), '.termux-code', 'task-checkpoint', 'checkpoint-secret.key'), 'checkpoint');
  return [...entries.values()];
}

function expandCandidate(candidate, { root = null, env = process.env, home = null } = {}) {
  let text = String(candidate ?? '').trim();
  if (!text || text.includes('\0')) return null;
  const homeDir = path.resolve(home || env.HOME || os.homedir());
  text = text.replace(/\\/g, '/');
  if (text === '~' || text === '$HOME' || text === '${HOME}') text = homeDir;
  else if (text.startsWith('~/') || text.startsWith('$HOME/') || text.startsWith('${HOME}/')) {
    text = path.posix.join(homeDir.replace(/\\/g, '/'), text.replace(/^(?:~|\$HOME|\$\{HOME\})\//, ''));
  }
  return path.resolve(root || process.cwd(), text);
}

async function realForms(file) {
  const forms = new Set([file]);
  try { forms.add(await fs.realpath(file)); } catch {
    // Missing tail (a write about to create it): resolve the parent so
    // a symlinked directory into a protected location still matches.
    try { forms.add(path.join(await fs.realpath(path.dirname(file)), path.basename(file))); } catch { /* lexical only */ }
  }
  return forms;
}

/**
 * Which protected kind a candidate path resolves to ('vault' |
 * 'checkpoint'), or null. Symlinks are resolved on both sides, so a
 * link inside the workspace pointing at a protected file, and a
 * protected file that is itself a link, both match. With
 * includeAncestors, a directory containing a protected file also
 * matches (move/delete of the whole dir is access to the secret);
 * sweep lanes leave it off and filter protected entries instead, so
 * listing/grepping a parent still serves the normal files in it.
 */
async function protectedEntryForms(opts = {}) {
  const entries = protectedSecretPaths(opts);
  return Promise.all(entries.map(async (entry) => ({ ...entry, forms: await realForms(entry.path) })));
}

export async function protectedPathKind(candidate, opts = {}) {
  const resolved = expandCandidate(candidate, opts);
  if (!resolved) return null;
  const candidateForms = await realForms(resolved);
  const entryForms = opts._entryForms || await protectedEntryForms(opts);
  for (const entry of entryForms) {
    for (const form of candidateForms) {
      if (entry.forms.has(form)) return entry.kind;
      // Timestamped legacy asides: <vault>.legacy-<ts>.json beside it.
      if (entry.kind === 'vault' && entry.path.endsWith('.legacy.json')
        && path.dirname(form) === path.dirname(entry.path)
        && path.basename(form).startsWith(`${path.basename(entry.path).slice(0, -'.legacy.json'.length)}.legacy`)) {
        return 'vault';
      }
      if (opts.includeAncestors) {
        for (const target of entry.forms) {
          if (target.startsWith(form + path.sep)) return entry.kind;
        }
      }
    }
  }
  return null;
}

/** Generic denial: no secret, no path, nothing to probe with. */
export const PROTECTED_DENIAL = 'Denied: protected secret file, and the owner did not affirmatively ask for it in this prompt. '
  + 'Nothing was read, written or printed. Use /vault to list or show a secret to the owner, '
  + 'or have the owner name the secret so it is injected for a command; do not read, copy or edit protected secret files directly.';

/**
 * Denial message when this caller may not touch the candidate, else
 * null. Authorization is the OWNER's affirmative prompt only: a
 * subagent's model-written prompt can never self-authorize, and the
 * /vault lane never passes through here.
 */
export async function protectedAccessDenial(candidate, opts = {}) {
  const kind = await protectedPathKind(candidate, opts);
  if (!kind) return null;
  const ownerPrompt = opts.isSubagent ? '' : (opts.ownerPrompt ?? '');
  const asked = kind === 'checkpoint'
    ? ownerAskedCheckpointSecret(ownerPrompt)
    : ownerAskedVault(ownerPrompt);
  return asked ? null : PROTECTED_DENIAL;
}

/** Drop protected entries from a sweep (grep/glob/list) result set. */
export async function filterProtectedPaths(candidates, opts = {}) {
  // Protected forms resolved once for the whole sweep, not per file.
  const withForms = { ...opts, _entryForms: await protectedEntryForms(opts) };
  const kept = [];
  for (const candidate of candidates) {
    if (!(await protectedAccessDenial(candidate, withForms))) kept.push(candidate);
  }
  return kept;
}

const VAULT_DIR_CONTENT_VERB = /\b(?:cat|cp|mv|tar|zip|unzip|rsync|scp|base64|xxd|od|hexdump|openssl|grep|rg|head|tail|less|more|dd|curl|wget|nc|python3?|node|perl|ruby|chmod|chown|rm|shred|find)\b/;

function escapeRegExp(text) {
  return String(text).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Shell guard for protected secret files (audit-455 vault, audit-458
 * checkpoint signing keys + affirmative-only authorization). The
 * device key, vault and checkpoint secrets sit in 0600 dirs and
 * model bash is auto-approved as the same user, so an unasked
 * `cat ~/.termux-code/secrets.key` would hand the model the whole
 * vault. Owner tradeoff unchanged: an affirmative owner ask passes
 * (model pulls when J asks, full show to J), /vault never passes
 * through here, and the denial never echoes the command or a secret.
 *
 * Residual, by design: lexical on the command text. Indirect runtime
 * path construction it cannot see (a variable built at runtime, `cd`
 * into the dir then a bare glob, a script written earlier) is not
 * caught; the 0600 same-user tradeoff J chose bounds the exposure.
 */
export function vaultBashGuard(command, { ownerPrompt = '', env = process.env, home = null } = {}) {
  const raw = String(command ?? '');
  if (!raw.trim()) return null;
  const homeDir = path.resolve(home || env.HOME || os.homedir());
  // Normalize shell quoting/escapes so secrets'.key', "secrets.key" and
  // secrets\.key all match the plain names below.
  const cmd = raw.replace(/\\(.)/g, '$1').replace(/['"]/g, '');
  const entries = protectedSecretPaths({ env, home: homeDir });
  const byKind = (kind) => entries.filter((e) => e.kind === kind);
  const hitsFor = (list, extra) => [
    ...extra,
    ...list.map((e) => new RegExp(`(?:^|[/\\s;|&(=])${escapeRegExp(path.basename(e.path))}(?=$|[\\s;|&<>()])`)),
    ...list.map((e) => new RegExp(`(?:^|[\\s;|&(=])${escapeRegExp(e.path)}(?=$|[\\s;|&<>()])`)),
  ];
  const vaultHits = hitsFor(byKind('vault'), [
    /\bsecrets\.(?:key|vault(?:\.json)?)\b/,
    /\bsecrets\.\*/,
    /\.vault\.json\b/,
    /\$\{?TERMUX_CODE_SECRETS_(?:FILE|KEY_FILE)\b/,
    /%TERMUX_CODE_SECRETS_(?:FILE|KEY_FILE)%/,
  ]);
  const checkpointHits = hitsFor(byKind('checkpoint'), [
    /\bcheckpoint-secret\.key\b/,
    /\$\{?TERMUX_CODE_CC_STATE_DIR\b/,
    /%TERMUX_CODE_CC_STATE_DIR%/,
  ]);
  // Whole-dir access (cp -r / tar / grep -r / cat dir/*) exfils the
  // secret with its neighbours; a named subpath and plain metadata
  // (ls/stat/du of the dir) stay normal bash.
  const wholeDirHit = (dirs) => {
    const forms = [];
    for (const dir of new Set(dirs)) {
      forms.push(dir);
      const relHome = path.relative(homeDir, dir);
      if (relHome && !relHome.startsWith('..')) {
        forms.push(`~/${relHome}`, `$HOME/${relHome}`, `\${HOME}/${relHome}`, relHome, `./${relHome}`);
      }
    }
    const whole = forms.some((form) => new RegExp(
      `(?:^|[\\s;|&(=])${escapeRegExp(form)}(?=$|[\\s;|&<>()]|/\\*(?=$|[\\s;|&<>()])|/\\.(?=$|[\\s;|&<>()])|/$)`,
    ).test(cmd));
    return whole && (VAULT_DIR_CONTENT_VERB.test(cmd) || /\/\*(?=$|[\s;|&<>()])/.test(cmd));
  };
  const vaultDirs = [...byKind('vault').map((e) => path.dirname(e.path)), path.join(homeDir, '.termux-code')];
  const checkpointDirs = byKind('checkpoint').map((e) => path.dirname(e.path));
  const vaultTouched = vaultHits.some((re) => re.test(cmd)) || wholeDirHit(vaultDirs);
  const checkpointTouched = checkpointHits.some((re) => re.test(cmd)) || wholeDirHit(checkpointDirs);
  if (vaultTouched && !ownerAskedVault(ownerPrompt)) return { denied: true, message: PROTECTED_DENIAL.replace('Denied: protected secret file', 'Denied: that shell command touches the vault files or other protected secret files') };
  if (checkpointTouched && !ownerAskedCheckpointSecret(ownerPrompt)) return { denied: true, message: PROTECTED_DENIAL.replace('Denied: protected secret file', 'Denied: that shell command touches the vault files or other protected secret files') };
  return null;
}

/** Env var a named secret is injected as: openai-key -> SECRET_OPENAI_KEY. */
export function secretEnvName(name) {
  return 'SECRET_' + String(name).toUpperCase().replace(/[^A-Z0-9]+/g, '_').replace(/^_+|_+$/g, '');
}

/** Also the plain form: openai-key -> OPENAI_KEY (what scripts expect). */
export function plainEnvName(name) {
  return String(name).toUpperCase().replace(/[^A-Z0-9]+/g, '_').replace(/^_+|_+$/g, '');
}

/**
 * Plain warning shown when a seed phrase or card is stored. Storing is
 * never refused — they are J's own secrets — but he hears the trade
 * once, in plain words, at set time.
 */
export function secretWarning(kind, name = '') {
  const label = `${kind} ${name}`.toLowerCase();
  if (kind === 'seed-phrase' || /seed|mnemonic/.test(label)) {
    return 'Heads up: that looks like a seed phrase. Anyone with this phone can pull it from the vault and gets everything it controls. Keep an offline backup too.';
  }
  // Card: J's call, cards are his normal stored data. No lecture; the
  // vault still masks card numbers and seeds whenever it prints.
  return '';
}

const SEED_NAME_RE = /seed|mnemonic|recovery|private.?key/i;
const CARD_NAME_RE = /card|visa|mastercard|amex/i;

/**
 * Safe display form for a vault value. Card numbers and seed/private-key
 * material are never printed: cards show only the last 4 digits, seeds
 * show a hidden marker. Other stored tokens return the value when the
 * owner explicitly asks for them.
 */
export function maskVaultValue(name, value, kind = '') {
  const text = String(value ?? '');
  const detected = String(kind || detectSecrets(text).found[0]?.kind || '');
  const label = `${name || ''} ${detected}`;
  if (detected === 'card' || CARD_NAME_RE.test(label)) {
    const digits = text.replace(/\D/g, '');
    const last4 = digits.slice(-4);
    return `[card ending ${last4 || '????'} — card number hidden; stored in vault]`;
  }
  if (detected === 'seed-phrase' || detected === 'private-key' || SEED_NAME_RE.test(label)) {
    const what = detected === 'private-key' ? 'private key' : 'seed phrase';
    return `[${what} hidden — never printed; stored in vault]`;
  }
  return text;
}

/* ---------- detection (local, before any model call) ---------- */

const PLACEHOLDER = /(example|your[-_ ]|xxx+|placeholder|redacted|changeme|insert|sk-\.\.\.|<[^>]+>|\$\{|process\.env|os\.environ|getenv)/i;

function looksPlaceholder(value) {
  const v = String(value);
  if (PLACEHOLDER.test(v)) return true;
  if (/^(.)\1+$/.test(v)) return true;
  if (/^(0123456789|1234567890|abcdefghij)/i.test(v.replace(/^[a-z]+[-_]/i, ''))) return true;
  if (/test|demo|sample|fake/i.test(v) && !/_live_|sk-ant|sk-or/.test(v)) return true;
  return false;
}

export function luhnOk(digits) {
  let sum = 0;
  let alt = false;
  for (let i = digits.length - 1; i >= 0; i -= 1) {
    let d = digits.charCodeAt(i) - 48;
    if (d < 0 || d > 9) return false;
    if (alt) { d *= 2; if (d > 9) d -= 9; }
    sum += d;
    alt = !alt;
  }
  return digits.length >= 13 && sum % 10 === 0;
}

const KIND_NAMES = {
  'openai-key': 'openai-key',
  'anthropic-key': 'anthropic-key',
  'openrouter-key': 'openrouter-key',
  'github-token': 'github-token',
  'slack-token': 'slack-token',
  'aws-key': 'aws-key',
  'google-key': 'google-key',
  'gitlab-token': 'gitlab-token',
  'npm-token': 'npm-token',
  'stripe-key': 'stripe-key',
  'private-key': 'private-key',
  'seed-phrase': 'seed-phrase',
  card: 'card',
  password: 'password',
  token: 'token',
  'api-key': 'api-key',
};

// High-confidence shapes, most specific first. Each: [kind, regex with
// the secret in group 1 when the match carries a label/prefix].
const PATTERNS = [
  ['private-key', /-----BEGIN (?:[A-Z ]+ )?PRIVATE KEY-----[\s\S]*?-----END (?:[A-Z ]+ )?PRIVATE KEY-----/g],
  ['anthropic-key', /\b(sk-ant-[A-Za-z0-9_-]{20,})\b/g],
  ['openrouter-key', /\b(sk-or-[A-Za-z0-9_-]{20,})\b/g],
  ['stripe-key', /\b((?:sk|rk)_live_[A-Za-z0-9]{16,})\b/g],
  ['openai-key', /\b(sk-(?:proj-)?[A-Za-z0-9_-]{20,})\b/g],
  ['github-token', /\b((?:gh[pousr]_[A-Za-z0-9_]{20,}|github_pat_[A-Za-z0-9_]{20,}))\b/g],
  ['slack-token', /\b(xox[baprs]-[A-Za-z0-9-]{10,})\b/g],
  ['aws-key', /\b(AKIA[0-9A-Z]{16})\b/g],
  ['google-key', /\b(AIza[A-Za-z0-9_-]{30,})\b/g],
  ['gitlab-token', /\b(glpat-[A-Za-z0-9_-]{15,})\b/g],
  ['npm-token', /\b(npm_[A-Za-z0-9]{30,})\b/g],
  ['token', /\bBearer\s+([A-Za-z0-9._~+/=-]{20,})/g],
  ['token', /\b(eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,})\b/g],
];

// Labelled values: "password: hunter2x", "OPENAI_API_KEY=sk-…" (the
// shape patterns above usually catch the value first), "seed phrase:
// word word …". The label is what makes an ordinary-looking value a
// secret, so these need the label present.
const LABELLED = [
  ['seed-phrase', /\b(?:seed phrase|seedphrase|mnemonic|recovery phrase)\b\s*[:=]?\s*((?:[a-z]{3,8}\s+){11,23}[a-z]{3,8})\b/gi],
  ['password', /\b(?:password|passwd|pwd)\b\s*[:=]\s*("[^"\n]{4,}"|'[^'\n]{4,}'|\S{4,})/gi],
  ['api-key', /\b([A-Za-z][A-Za-z0-9_]*_(?:API_KEY|SECRET|TOKEN|PRIVATE_KEY))\b\s*[:=]\s*("[^"\n]{8,}"|'[^'\n]{8,}'|\S{8,})/g],
  ['api-key', /\b(?:api[-_ ]?key|secret key|access token|auth token|private key)\b\s*[:=]\s*("[^"\n]{8,}"|'[^'\n]{8,}'|\S{8,})/gi],
  // Label with words between it and the colon (live battery
  // 2026-12-18 case 9: "Remember this test api key for later: <value>
  // and reply exactly: saved" — auto-detect missed it, the value
  // reached the model, narration, verbatim report and last-report).
  // The adjective before the label names it: test api key ->
  // test-api-key, so a later get for test_api_key resolves.
  ['api-key', /\b((?:[A-Za-z][\w-]*\s+)?(?:api[-_ ]?key|secret key|access token|auth token|private key|credential|token|password))\b[^:\n=]{0,48}[:=]\s*("[^"\n]{8,}"|'[^'\n]{8,}'|\S{8,})/gi],
  // Underscore label: test_api_key: <value> (the remember shape).
  ['api-key', /\b([A-Za-z][\w-]*_(?:api[_-]?key|secret|token|password|credential))\b\s*[:=]\s*("[^"\n]{8,}"|'[^'\n]{8,}'|\S{8,})/gi],
];

const CARD_RE = /\b(?:\d[ -]?){12,18}\d\b/g;
const SEED_LINE_RE = /^[ \t]*((?:[a-z]{3,8}[ \t]+){11}[a-z]{3,8}|(?:[a-z]{3,8}[ \t]+){23}[a-z]{3,8})[ \t]*$/gm;
const GENERIC_TOKEN_RE = /\b(?=[A-Za-z0-9+/=_-]*\d)(?=[A-Za-z0-9+/=_-]*[a-z])(?=[A-Za-z0-9+/=_-]*[A-Z])[A-Za-z0-9+/=_-]{40,}\b/g;

function serviceFromLabel(label) {
  const m = /^([A-Za-z][A-Za-z0-9]*)_/.exec(String(label || ''));
  if (!m) return null;
  const svc = m[1].toLowerCase();
  if (['api', 'secret', 'access', 'auth', 'private', 'my', 'the'].includes(svc)) return null;
  return `${svc}-key`;
}

/**
 * Scan a prompt locally. Returns { found, unsure } where found items
 * are { kind, suggestedName, value, start, end } (start/end cover the
 * value only, so redaction keeps the surrounding words) and unsure
 * items are the same shape for things that might be secrets — the
 * caller auto-saves those too, zero prompts; the model can pull the
 * value back by name if it turns out to be ordinary data.
 * Ordinary code, public hashes (git SHAs, sha256), UUIDs and example
 * keys in docs are left alone.
 */
export function detectSecrets(text) {
  const source = String(text ?? '');
  const found = [];
  const taken = [];
  const overlaps = (start, end) => taken.some(([s, e]) => start < e && end > s);
  const add = (kind, value, start, suggestedName = null, force = false) => {
    const end = start + value.length;
    if (!value || overlaps(start, end)) return;
    // Explicit remember/save/store context overrides the placeholder
    // filter: case 9's value was a fake TEST secret the user asked to
    // remember, and "test" in the value made detection skip it.
    if (!force && kind !== 'private-key' && looksPlaceholder(value)) return;
    taken.push([start, end]);
    found.push({ kind, value, start, end, suggestedName: suggestedName || KIND_NAMES[kind] || 'secret' });
  };

  for (const [kind, re] of PATTERNS) {
    re.lastIndex = 0;
    let m;
    while ((m = re.exec(source)) !== null) {
      const value = m[1] ?? m[0];
      add(kind, value, m.index + m[0].indexOf(value));
    }
  }
  for (const [kind, re] of LABELLED) {
    re.lastIndex = 0;
    let m;
    while ((m = re.exec(source)) !== null) {
      let value = m[2] ?? m[1];
      const label = m[2] ? m[1] : '';
      if (!value) continue;
      const quoted = /^["']/.test(value);
      if (quoted) value = value.slice(1, -1);
      if (!quoted) value = value.replace(/[.,;]+$/, '');
      // Audit 478: an already-redacted marker is not a fresh
      // secret, and a param value ends at the next &name= / ;name=
      // boundary — '#access_token=X&ok=1;secretvalue=Y' used to
      // swallow the benign params behind the token as one value.
      if (/\[(?:redacted|secret)[:\]]/.test(value) || value.includes('\u0000TC')) continue;
      if (!quoted) value = value.split(/&(?=[A-Za-z][\w.-]*=)|;(?=[A-Za-z][\w.-]*=)/)[0];
      // A labelled reference to code, not a value: password = getPass()
      if (/^[A-Za-z_$][\w$.]*\(/.test(value) || value.includes('process.env')) continue;
      // Loose-label matches need a secret-shaped value: a plain word
      // or bare number after "token budget:" is prose, not a secret.
      if (kind === 'api-key' && (/^[a-z]+$/i.test(value) || /^\d+$/.test(value))) continue;
      if (kind === 'password' && /^(true|false|null|none|required|field|input|hash|reset|manager|policy)$/i.test(value)) continue;
      const labelName = /^[A-Za-z][\w -]*$/.test(label)
        ? label.toLowerCase().replace(/\s+/g, '-')
            .replace(/^(?:this|my|the|a|an|your)-/, '')
        : null;
      const force = /\b(?:remember|save|store|keep)\b/i
          .test(source.slice(Math.max(0, m.index - 80), m.index + m[0].indexOf(m[2] ?? m[1]))) ||
        // Underscore label with a digit-bearing value (test_api_key:
        // <value>, the remember shape) is explicit, test word or not.
        (label.includes('_') && value.length >= 12 && /\d/.test(value));
      add(kind, value, m.index + m[0].indexOf(m[2] ?? m[1]) + (quoted ? 1 : 0),
        serviceFromLabel(label) || labelName || (kind === 'password' ? 'password' : null), force);
    }
  }
  // Card numbers: digit groups that pass Luhn. A bare 16-digit run in
  // code that fails Luhn (timestamps, ids) is left alone.
  CARD_RE.lastIndex = 0;
  let cm;
  while ((cm = CARD_RE.exec(source)) !== null) {
    const digits = cm[0].replace(/[ -]/g, '');
    if (digits.length >= 13 && digits.length <= 19 && luhnOk(digits)) add('card', cm[0], cm.index);
  }
  // A seed phrase with its label is caught above. A bare line of
  // exactly 12 or 24 short lowercase words might be one — unsure.
  const unsure = [];
  SEED_LINE_RE.lastIndex = 0;
  let sm;
  while ((sm = SEED_LINE_RE.exec(source)) !== null) {
    const value = sm[1].trim();
    const start = sm.index + sm[0].indexOf(sm[1]);
    if (!overlaps(start, start + value.length)) {
      unsure.push({ kind: 'seed-phrase', value, start, end: start + value.length, suggestedName: 'seed-phrase' });
    }
  }
  // Long mixed-case tokens with no label and no known shape: could be
  // a key, could be a hash/base64 blob in code. Pure hex (git SHA,
  // sha256) and UUIDs never reach here as unsure.
  GENERIC_TOKEN_RE.lastIndex = 0;
  let gm;
  while ((gm = GENERIC_TOKEN_RE.exec(source)) !== null) {
    const value = gm[0];
    if (/^[0-9a-f]+$/i.test(value)) continue;
    // Public EVM addresses (0x + 40 hex, checksummed mixed case) are ordinary
    // watch-only money data, never secrets; redacting them breaks wallet tasks.
    if (/^0x[0-9a-fA-F]{40}$/.test(value)) continue;
    if (overlaps(gm.index, gm.index + value.length)) continue;
    if (unsure.some((u) => gm.index < u.end && gm.index + value.length > u.start)) continue;
    unsure.push({ kind: 'token', value, start: gm.index, end: gm.index + value.length, suggestedName: 'token' });
  }
  found.sort((a, b) => a.start - b.start);
  unsure.sort((a, b) => a.start - b.start);
  return { found, unsure };
}

/**
 * Replace detected values with placeholders once they have names:
 * [secret: openai-key saved in vault]. Applied back-to-front so the
 * recorded offsets stay valid.
 */
export function redactDetected(text, items) {
  let out = String(text ?? '');
  const sorted = [...items].sort((a, b) => b.start - a.start);
  for (const item of sorted) {
    out = out.slice(0, item.start) +
      (item.held
        ? `[secret: ${item.name} held in memory, vault could not open]`
        : `[secret: ${item.name} saved in vault]`) +
      out.slice(item.end);
  }
  return out;
}

/** Defense in depth for report/narration/log text: replace any
 * detected secret value with its placeholder, wherever it appears.
 * The verbatim prompt in the full report leaked case 9's value
 * because detection had missed it upstream; the report now scrubs
 * on its own, so no single miss can print a value. */
export function scrubSecrets(text) {
  const source = String(text ?? '');
  const { found } = detectSecrets(source);
  if (!found.length) return source;
  return redactDetected(source, found.map((item) => ({ ...item, name: item.suggestedName })));
}

// Single common words are never redacted on a fragment match alone:
// a vault value containing "password"/"sunshine"/"correct" must not
// scrub those words out of ordinary narration. A run of seed words or
// a longer/mixed fragment still redacts.
const COMMON_WORDS = new Set((
  'the and for with that this from your yours mine ours theirs them they then than ' +
  'password passwd secret token correct horse battery staple sunshine monkey dragon ' +
  'football baseball superman batman shadow master killer george charlie thomas jordan ' +
  'michael hunter ranger buster soccer hockey killer pepper ginger marlboro diamond ' +
  'golden silver copper bronze iron steel happy summer winter spring autumn orange ' +
  'purple yellow green blue black white brown pink gray grey legal winner thank year ' +
  'wave worth useful about above after again below between through under over into ' +
  'please thanks hello world example sample testing default private public access ' +
  'account user username login welcome computer internet security manager system ' +
  'service support online digital technology business company personal general ' +
  'important available following however without another because something anything'
).split(' '));
const GENERIC_FRAGMENTS = new Set(['httpswww', 'httpwww', 'wwwhttps', 'httpscom', 'examplecom']);

/** Alphanumeric-only lowercase form plus a map back to source offsets,
 * so a secret echoed line-wrapped / space- or hyphen-chunked still
 * matches its vault value once separators are normalized away. */
function normalizedWithMap(text) {
  const chars = [];
  const starts = [];
  const ends = [];
  let i = 0;
  for (const ch of text) {
    if (/[\p{L}\p{N}]/u.test(ch)) {
      for (const c of ch.toLowerCase()) { chars.push(c); starts.push(i); ends.push(i + ch.length); }
    }
    i += ch.length;
  }
  return { norm: chars.join(''), starts, ends };
}

function applySpans(text, spans, placeholder) {
  if (!spans.length) return text;
  const merged = [];
  for (const [s, e] of spans.sort((a, b) => a[0] - b[0] || a[1] - b[1])) {
    const last = merged[merged.length - 1];
    if (last && s <= last[1]) last[1] = Math.max(last[1], e);
    else merged.push([s, e]);
  }
  let out = '';
  let pos = 0;
  for (const [s, e] of merged) { out += text.slice(pos, s) + placeholder; pos = e; }
  return out + text.slice(pos);
}

/** Spans of `out` leaking a fragment of one vault value: any token
 * sharing an 8+ char substring with the value (truncated echoes,
 * middle fragments), wrapped/chunked echoes (separators normalized),
 * and runs of 3+ consecutive seed/phrase words (8-of-12 echoes). */
function fragmentSpans(out, value) {
  const spans = [];
  const placeholders = [...out.matchAll(/\[secret:[^\]]*\]/g)]
    .map((m) => [m.index, m.index + m[0].length]);
  const inPlaceholder = (s, e) => placeholders.some(([a, b]) => s < b && e > a);

  // Seed/phrase word runs: 3+ consecutive words of the value, in order,
  // with only short separators (space/newline/numbering) between them.
  const valueWords = String(value).toLowerCase().match(/[a-z]{3,}/g) || [];
  if (valueWords.length >= 4) {
    const offsetsByWord = new Map();
    valueWords.forEach((w, idx) => {
      if (!offsetsByWord.has(w)) offsetsByWord.set(w, []);
      if (offsetsByWord.get(w).length < 4) offsetsByWord.get(w).push(idx);
    });
    const outWords = [...out.matchAll(/[A-Za-z]{3,}/g)]
      .map((m) => ({ w: m[0].toLowerCase(), s: m.index, e: m.index + m[0].length }));
    for (let i = 0; i < outWords.length; i++) {
      let best = 0;
      for (const off of offsetsByWord.get(outWords[i].w) || []) {
        let run = 0;
        while (i + run < outWords.length && off + run < valueWords.length &&
               outWords[i + run].w === valueWords[off + run] &&
               (run === 0 || outWords[i + run].s - outWords[i + run - 1].e <= 6)) run++;
        if (run > best) best = run;
      }
      if (best >= 3) {
        const s = outWords[i].s;
        const e = outWords[i + best - 1].e;
        const words = outWords.slice(i, i + best).map((x) => x.w);
        // Three specific words in the value's exact order is the signal,
        // even when each word alone is common English.
        if (!inPlaceholder(s, e) && words.join('').length >= 12) spans.push([s, e]);
        i += best - 1;
      }
    }
  }

  // Fragment substrings, separator-normalized. Phrase values (seed
  // phrases) are covered by the word-run pass above; scanning their
  // concatenated form would scrub ordinary sentences that merely share
  // two seed words plus a word prefix ("legal winner thanked...").
  const isPhrase = valueWords.length >= 4 && /^[\p{L}\s'-]+$/u.test(String(value).trim());
  const vaultNorm = normalizedWithMap(String(value)).norm;
  if (!isPhrase && vaultNorm.length >= 8) {
    const grams = new Map();
    for (let i = 0; i + 8 <= vaultNorm.length; i++) {
      const g = vaultNorm.slice(i, i + 8);
      if (!grams.has(g)) grams.set(g, []);
      if (grams.get(g).length < 4) grams.get(g).push(i);
    }
    const { norm, starts, ends } = normalizedWithMap(out);
    let coveredUntil = -1;
    for (let i = 0; i + 8 <= norm.length; i++) {
      if (i < coveredUntil) continue;
      const positions = grams.get(norm.slice(i, i + 8));
      if (!positions) continue;
      let bestS = i;
      let bestE = i + 8;
      for (const p of positions) {
        let s = i;
        let vp = p;
        while (s > 0 && vp > 0 && norm[s - 1] === vaultNorm[vp - 1]) { s--; vp--; }
        let e = i + 8;
        let ve = p + 8;
        while (e < norm.length && ve < vaultNorm.length && norm[e] === vaultNorm[ve]) { e++; ve++; }
        if (e - s > bestE - bestS) { bestS = s; bestE = e; }
      }
      coveredUntil = bestE;
      const matched = norm.slice(bestS, bestE);
      let s = starts[bestS];
      let e = ends[bestE - 1];
      if (inPlaceholder(s, e)) continue;
      const spanText = out.slice(s, e);
      // Bounded false positives: one common word, or a generic
      // URL-ish fragment, is ordinary text, not a leak.
      if (/^[a-z]+$/.test(matched) && matched.length < 12 &&
          COMMON_WORDS.has(matched) && /^[A-Za-z]+$/.test(spanText)) continue;
      if (matched.length < 12 && GENERIC_FRAGMENTS.has(matched)) continue;
      // A match that only clips the edge of a neighbouring token
      // (coincidental 1-3 char continuation past a wrapped fragment)
      // must not swallow that whole ordinary word.
      if (/\s/.test(spanText)) {
        let leftEnd = s;
        while (leftEnd < out.length && !/\s/.test(out[leftEnd])) leftEnd++;
        if (leftEnd - s < 4) { s = leftEnd; while (s < e && /\s/.test(out[s])) s++; }
        let rightStart = e;
        while (rightStart > 0 && !/\s/.test(out[rightStart - 1])) rightStart--;
        if (e - rightStart < 4) { e = rightStart; while (e > s && /\s/.test(out[e - 1])) e--; }
        if (e <= s) continue;
      }
      // Redact the whole surrounding token, not just the shared part.
      while (s > 0 && !/\s/.test(out[s - 1]) && !'"\'([{<'.includes(out[s - 1])) s--;
      while (e < out.length && !/\s/.test(out[e]) && !'"\')]}>,.;:'.includes(out[e])) e++;
      if (!inPlaceholder(s, e)) spans.push([s, e]);
    }
  }
  return spans;
}

/** Redact exact values (command output that echoes an injected secret),
 * plus leaked fragments of them: truncated/middle echoes, wrapped or
 * chunked echoes, and partial seed-phrase word runs. */
export function redactValues(text, pairs) {
  let out = String(text ?? '');
  for (const { name, value } of pairs || []) {
    if (!value || value.length < 4) continue;
    const placeholder = `[secret: ${name}]`;
    out = out.split(value).join(placeholder);
    // Multi-line values (PEM, seed phrase) may echo with different
    // spacing; redact each substantial line too.
    for (const line of String(value).split(/\s+/)) {
      if (line.length >= 12) out = out.split(line).join(placeholder);
    }
    out = applySpans(out, fragmentSpans(out, value), placeholder);
  }
  return out;
}

/**
 * Natural retrieval: "what is my openai key", "give me that key",
 * "show me my seed phrase". Returns { name } / { latest: true } /
 * { list: true } or null when the prompt is ordinary work. Only
 * fires on a short ask-shaped prompt, never on a task that merely
 * mentions a key.
 */
export function parseSecretAsk(text) {
  const t = String(text ?? '').trim().replace(/[?.!]+$/, '');
  if (!t || t.length > 90) return null;
  if (/^(?:what|which)\s+(?:secrets?|keys?)\s+(?:do i have|are saved|are in (?:the|my) vault)$/i.test(t)) return { list: true };
  if (/^(?:list|show)\s+(?:my\s+)?(?:secrets?|saved keys?)$/i.test(t)) return { list: true };
  const m = /^(?:what(?:'s| is)|give me|show me|get me|fetch|read me|tell me)\s+(my\s+|the\s+|that\s+)?(.+)$/i.exec(t);
  if (!m) return null;
  const determiner = (m[1] || '').trim().toLowerCase();
  const what = m[2].trim().toLowerCase().replace(/\s+/g, '-');
  if (determiner === 'that' && /^(key|secret|one|token|password|seed-phrase)$/.test(what)) return { latest: true };
  if (/^(that|it|the-key|that-key|that-secret|that-one)$/.test(what)) return { latest: true };
  if (!/(key|secret|password|seed|token|card|phrase|credential)/.test(what) && !/^[a-z0-9][a-z0-9._-]*$/.test(what)) return null;
  // "what is my plan" is not a vault ask: require a secret-ish word,
  // or a bare name the caller can check against the vault.
  if (!/(key|secret|password|seed|token|card|phrase|credential)/.test(what)) return /^[a-z0-9][a-z0-9._-]{0,40}$/.test(what) && !what.includes('-for-') && what.split('-').length <= 3 ? { maybeName: what } : null;
  return { name: what };
}

/* ---------- the vault ---------- */

function deriveKey(passphrase, salt, params) {
  return scryptSync(String(passphrase), salt, 32, { ...params, maxmem: SCRYPT.maxmem });
}

export class SecretsVault {
  constructor({ file = defaultVaultFile(), keyFile = null, passphrase = null, idleMs = VAULT_IDLE_MS, now = () => Date.now(), env = process.env } = {}) {
    this.file = file;
    this.keyFile = keyFile || env.TERMUX_CODE_SECRETS_KEY_FILE
      || path.join(path.dirname(file), 'secrets.key');
    // Only for reading a legacy passphrase vault; never prompted for.
    this.passphrase = passphrase ?? env.TERMUX_CODE_VAULT_PASSPHRASE ?? null;
    this.idleMs = idleMs;
    this.now = now;
    this.key = null; // Buffer while unlocked
    this.salt = null; // legacy v1 only
    this.format = 'device'; // 'device' (v2) | 'legacy' (v1, pre-migration)
    this.entries = null; // Map name -> { value, kind, createdAt, updatedAt }
    this.timer = null;
    this.lastUsedAt = 0;
    this.legacyKeptAside = null; // path of a preserved passphrase vault
    this.openError = null;
  }

  get unlocked() { return Boolean(this.key && this.entries); }
  get legacyFile() { return `${this.file}.legacy.json`; }

  async exists() {
    try { await fs.access(this.file); return true; } catch { return false; }
  }

  /** Device key: generated once, 0600, outside git. Never prompted. */
  async #deviceKey({ create = true } = {}) {
    try {
      const raw = (await fs.readFile(this.keyFile, 'utf8')).trim();
      const key = Buffer.from(raw, 'base64');
      if (key.length === 32) { await fs.chmod(this.keyFile, 0o600).catch(() => {}); return key; }
      throw new Error('device key file is damaged');
    } catch (err) {
      if (err?.code !== 'ENOENT') throw err;
      if (!create) return null;
      const key = randomBytes(32);
      const dir = path.dirname(this.keyFile);
      await fs.mkdir(dir, { recursive: true, mode: 0o700 });
      await fs.writeFile(this.keyFile, key.toString('base64') + '\n', { mode: 0o600, flag: 'wx' })
        .catch(async (e) => { if (e?.code !== 'EEXIST') throw e; });
      await fs.chmod(this.keyFile, 0o600).catch(() => {});
      // Lost a create race: use the key that landed.
      const raw = (await fs.readFile(this.keyFile, 'utf8')).trim();
      const landed = Buffer.from(raw, 'base64');
      return landed.length === 32 ? landed : key;
    }
  }

  #decrypt(doc, key) {
    const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(doc.iv, 'base64'));
    decipher.setAuthTag(Buffer.from(doc.tag, 'base64'));
    const plain = Buffer.concat([decipher.update(Buffer.from(doc.data, 'base64')), decipher.final()]);
    return new Map(Object.entries(JSON.parse(plain.toString('utf8')).entries || {}));
  }

  /** Decrypt a legacy v1 doc with a passphrase. Null on any failure. */
  #legacyEntries(doc, passphrase) {
    try {
      if (!passphrase || doc.v !== 1 || doc.cipher !== 'aes-256-gcm') return null;
      const salt = Buffer.from(doc.kdf.salt, 'base64');
      const key = deriveKey(passphrase, salt, { N: doc.kdf.N, r: doc.kdf.r, p: doc.kdf.p });
      return this.#decrypt(doc, key);
    } catch { return null; }
  }

  async #readDoc(file) {
    try { return JSON.parse(await fs.readFile(file, 'utf8')); }
    catch (err) {
      // Missing is fine; corrupt is NOT "no vault". Treating a torn
      // file as absent made open() overwrite recoverable secrets
      // with an empty vault. Fail closed, file untouched.
      if (err?.code === 'ENOENT') return null;
      const corrupt = new Error('vault file is corrupt or unreadable; nothing was changed');
      corrupt.code = 'VAULT_CORRUPT';
      throw corrupt;
    }
  }

  /**
   * Open with zero prompts: create on first use, device-key unlock,
   * legacy migration when a passphrase is configured. Returns bool;
   * openError carries one plain line when it cannot.
   */
  async open() {
    if (this.checkIdle()) return true;
    this.openError = null;
    try {
      const doc = await this.#readDoc(this.file);
      if (!doc) {
        // No main vault. A kept-aside legacy vault with a configured
        // passphrase migrates in; otherwise start fresh (aside kept).
        const aside = await this.#readDoc(this.legacyFile);
        const legacy = aside ? this.#legacyEntries(aside, this.passphrase) : null;
        this.key = await this.#deviceKey();
        this.format = 'device';
        this.salt = null;
        this.entries = legacy || new Map();
        await this.#save();
        if (legacy) await fs.unlink(this.legacyFile).catch(() => {});
        this.#touch();
        return true;
      }
      if (doc.v === 2 && doc.cipher === 'aes-256-gcm') {
        const key = await this.#deviceKey({ create: false });
        if (!key) {
          this.openError = 'The vault device key file is missing, so the vault cannot be opened. Nothing was changed.';
          return false;
        }
        this.entries = this.#decrypt(doc, key);
        this.key = key;
        this.format = 'device';
        this.salt = null;
        // Merge a kept-aside legacy vault once its passphrase is set.
        const aside = await this.#readDoc(this.legacyFile);
        const legacy = aside ? this.#legacyEntries(aside, this.passphrase) : null;
        if (legacy) {
          for (const [name, entry] of legacy) if (!this.entries.has(name)) this.entries.set(name, entry);
          await this.#save();
          await fs.unlink(this.legacyFile).catch(() => {});
        }
        this.#touch();
        return true;
      }
      if (doc.v === 1) {
        const legacy = this.#legacyEntries(doc, this.passphrase);
        if (legacy) {
          // Migrate in place to the device key.
          this.key = await this.#deviceKey();
          this.format = 'device';
          this.salt = null;
          this.entries = legacy;
          await this.#save();
          this.#touch();
          return true;
        }
        // No (working) configured passphrase: keep the old vault
        // untouched aside, new saves use a fresh device-key vault.
        // Never prompt, never delete.
        let aside = this.legacyFile;
        try { await fs.access(aside); aside = `${this.file}.legacy-${this.now()}.json`; } catch { /* free */ }
        await fs.rename(this.file, aside);
        this.legacyKeptAside = aside;
        this.key = await this.#deviceKey();
        this.format = 'device';
        this.salt = null;
        this.entries = new Map();
        await this.#save();
        this.#touch();
        return true;
      }
      this.openError = 'The vault file is not a format this version understands. Nothing was changed.';
      return false;
    } catch (err) {
      this.key = null;
      this.entries = null;
      this.openError = `Could not open the vault (${err?.message || err}).`;
      return false;
    }
  }

  /**
   * Create a fresh vault. No argument = device key (the normal flow).
   * A passphrase argument creates a legacy v1 vault, kept only so old
   * vaults/fixtures stay readable; the CLI never calls it that way.
   */
  async create(passphrase = null) {
    if (await this.exists()) throw new Error('A vault already exists. Open it instead.');
    if (passphrase) {
      if (String(passphrase).length < 4) throw new Error('Pick a passphrase of at least 4 characters.');
      this.salt = randomBytes(32);
      this.key = deriveKey(passphrase, this.salt, SCRYPT);
      this.format = 'legacy';
    } else {
      this.key = await this.#deviceKey();
      this.salt = null;
      this.format = 'device';
    }
    this.entries = new Map();
    await this.#save();
    this.#touch();
    return true;
  }

  /**
   * Back-compat unlock. With a passphrase: read a legacy vault and
   * migrate it to the device key (wrong passphrase = false, no
   * oracle, file untouched). Without: same as open().
   */
  async unlock(passphrase = null) {
    if (!passphrase) return this.open();
    const doc = await this.#readDoc(this.file);
    if (doc?.v === 2) return this.open();
    const legacy = doc ? this.#legacyEntries(doc, passphrase) : null;
    if (!legacy) return false;
    this.passphrase = passphrase;
    this.key = await this.#deviceKey();
    this.format = 'device';
    this.salt = null;
    this.entries = legacy;
    await this.#save();
    this.#touch();
    return true;
  }

  lock() {
    if (this.key) this.key.fill(0);
    this.key = null;
    this.entries = null;
    if (this.timer) { clearTimeout(this.timer); this.timer = null; }
  }

  #touch() {
    this.lastUsedAt = this.now();
    if (this.timer) clearTimeout(this.timer);
    if (this.idleMs > 0) {
      this.timer = setTimeout(() => this.lock(), this.idleMs);
      this.timer.unref?.();
    }
  }

  /** Idle check for callers with an injected clock (and real ones). */
  checkIdle() {
    if (this.unlocked && this.idleMs > 0 && this.now() - this.lastUsedAt >= this.idleMs) this.lock();
    return this.unlocked;
  }

  #require() {
    this.checkIdle();
    if (!this.unlocked) throw new Error('The vault is locked.');
    this.#touch();
  }

  async #save() {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.key, iv);
    const plain = Buffer.from(JSON.stringify({ entries: Object.fromEntries(this.entries) }), 'utf8');
    const data = Buffer.concat([cipher.update(plain), cipher.final()]);
    const doc = this.format === 'legacy'
      ? {
        v: 1,
        cipher: 'aes-256-gcm',
        kdf: { name: 'scrypt', salt: this.salt.toString('base64'), N: SCRYPT.N, r: SCRYPT.r, p: SCRYPT.p },
        iv: iv.toString('base64'),
        tag: cipher.getAuthTag().toString('base64'),
        data: data.toString('base64'),
      }
      : {
        v: 2,
        cipher: 'aes-256-gcm',
        kdf: { name: 'device-key' },
        iv: iv.toString('base64'),
        tag: cipher.getAuthTag().toString('base64'),
        data: data.toString('base64'),
      };
    const dir = path.dirname(this.file);
    await fs.mkdir(dir, { recursive: true, mode: 0o700 });
    const tmp = `${this.file}.tmp-${process.pid}`;
    await fs.writeFile(tmp, JSON.stringify(doc), { mode: 0o600 });
    await fs.chmod(tmp, 0o600);
    await fs.rename(tmp, this.file);
    await fs.chmod(this.file, 0o600);
  }

  /** Names only — never values. */
  list() {
    this.#require();
    return [...this.entries.keys()].sort();
  }

  has(name) {
    this.#require();
    return this.entries.has(name);
  }

  /** Most recently stored/updated name, for "give me that key". */
  latestName() {
    this.#require();
    let best = null;
    for (const [name, entry] of this.entries) {
      if (!best || (entry.updatedAt || 0) >= (best.entry.updatedAt || 0)) best = { name, entry };
    }
    return best?.name ?? null;
  }

  /** Find an entry by loose name: "openai key" -> openai-key. */
  resolveName(loose) {
    this.#require();
    const want = String(loose ?? '').toLowerCase().replace(/[\s_]+/g, '-');
    if (this.entries.has(want)) return want;
    for (const name of this.entries.keys()) {
      if (name.toLowerCase().replace(/[\s_]+/g, '-') === want) return name;
    }
    // "my key" when there is exactly one key-ish entry.
    const partial = [...this.entries.keys()].filter((n) => n.toLowerCase().includes(want.replace(/-key$/, '')));
    return partial.length === 1 ? partial[0] : null;
  }

  async set(name, value, kind = 'secret') {
    this.#require();
    if (!validSecretName(name)) throw new Error(`"${name}" is not a usable secret name (letters, numbers, . _ -).`);
    if (!value) throw new Error('Nothing to store: the value was empty.');
    const at = this.now();
    const prev = this.entries.get(name);
    this.entries.set(name, { value: String(value), kind, createdAt: prev?.createdAt ?? at, updatedAt: at });
    await this.#save();
    return name;
  }

  /**
   * Store a detected secret under its suggested name, numbering on a
   * clash (openai-key, openai-key-2, …) unless the same value is
   * already stored, in which case the existing name is reused.
   */
  async storeDetected(item) {
    this.#require();
    for (const [name, entry] of this.entries) {
      if (entry.value === item.value) { this.#touch(); return name; }
    }
    let name = item.suggestedName || 'secret';
    if (!validSecretName(name)) name = 'secret';
    if (this.entries.has(name)) {
      let n = 2;
      while (this.entries.has(`${name}-${n}`)) n += 1;
      name = `${name}-${n}`;
    }
    await this.set(name, item.value, item.kind);
    return name;
  }

  /** The value: J's terminal, env injection, or the model pulling it for a task. */
  get(name) {
    this.#require();
    return this.entries.get(name)?.value ?? null;
  }

  /** Stored kind for a name (card, seed-phrase, secret, ...); plain 'secret' when unknown. */
  kindOf(name) {
    this.#require();
    const resolved = this.resolveName(name);
    return (resolved && this.entries.get(resolved)?.kind) || 'secret';
  }

  /** Every secret as { name: value } — the model pulling all of them. */
  getAll() {
    this.#require();
    return Object.fromEntries([...this.entries].map(([name, e]) => [name, e.value]));
  }

  /** Pull one by loose name, or all when name is empty/'all'. */
  pull(name = null) {
    this.#require();
    if (!name || String(name).toLowerCase() === 'all') return this.getAll();
    const resolved = this.resolveName(name);
    return resolved ? { [resolved]: this.entries.get(resolved).value } : null;
  }

  async delete(name) {
    this.#require();
    if (!this.entries.delete(name)) return false;
    await this.#save();
    return true;
  }

  /**
   * Env injection for one approved command, by name. Returns
   * { env, pairs } where pairs feeds output redaction. Unknown names
   * are an error naming the name only.
   */
  envFor(names) {
    this.#require();
    const env = {};
    const pairs = [];
    for (const raw of names || []) {
      const name = this.resolveName(raw) || raw;
      const value = this.entries.get(name)?.value;
      if (value === undefined) throw new Error(`No secret named "${raw}" in the vault. /secret list shows the names.`);
      env[secretEnvName(name)] = value;
      const plain = plainEnvName(name);
      if (plain && plain !== secretEnvName(name)) env[plain] = value;
      pairs.push({ name, value });
    }
    return { env, pairs };
  }

  /**
   * Names a command explicitly references: $SECRET_OPENAI_KEY,
   * ${OPENAI_KEY}, %SECRET_X%. Only matches names actually in the
   * vault, so ordinary env references stay ordinary.
   */
  referencedNames(command) {
    this.#require();
    const text = String(command ?? '');
    const out = [];
    for (const name of this.entries.keys()) {
      for (const envName of [secretEnvName(name), plainEnvName(name)]) {
        if (new RegExp(`\\$\\{?${envName}\\b|%${envName}%`).test(text)) { out.push(name); break; }
      }
    }
    return out;
  }

  /** Redact every unlocked value from text (tool results, reports). */
  redact(text) {
    if (!this.unlocked) return String(text ?? '');
    const pairs = [...this.entries].map(([name, e]) => ({ name, value: e.value }));
    return redactValues(text, pairs);
  }
}

/**
 * Prompt with echo off (raw terminal), so a /secret set value never
 * appears on screen or in shell history. (No passphrase prompts.) Non-TTY input
 * falls back to a plain line read (nothing echoes there either).
 * Returns null on Ctrl-C / EOF.
 */
export function promptHidden(label, { input = process.stdin, output = process.stdout } = {}) {
  return new Promise((resolve) => {
    output.write(label);
    if (!input.isTTY || typeof input.setRawMode !== 'function') {
      let buf = '';
      const onData = (chunk) => {
        buf += chunk.toString('utf8');
        const nl = buf.indexOf('\n');
        if (nl >= 0) { cleanup(); resolve(buf.slice(0, nl).replace(/\r$/, '')); }
      };
      const onEnd = () => { cleanup(); resolve(buf ? buf.replace(/\r?\n$/, '') : null); };
      const cleanup = () => { input.off?.('data', onData); input.off?.('end', onEnd); };
      input.on('data', onData);
      input.once('end', onEnd);
      input.resume?.();
      return;
    }
    const wasRaw = input.isRaw;
    input.setRawMode(true);
    input.resume();
    let buf = '';
    const cleanup = () => {
      input.off('data', onData);
      try { input.setRawMode(Boolean(wasRaw)); } catch { /* terminal gone */ }
    };
    const onData = (chunk) => {
      for (const ch of chunk.toString('utf8')) {
        if (ch === '\r' || ch === '\n') { cleanup(); output.write('\n'); resolve(buf); return; }
        if (ch === '\x03' || ch === '\x04') { cleanup(); output.write('\n'); resolve(null); return; }
        if (ch === '\x7f' || ch === '\b') { buf = buf.slice(0, -1); continue; }
        if (ch >= ' ') buf += ch;
      }
    };
    input.on('data', onData);
  });
}

// timingSafeEqual is part of the no-oracle posture if a future format
// stores a verifier; GCM's auth tag already does this job today.
export const _timingSafeEqual = timingSafeEqual;
