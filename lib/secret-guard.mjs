/**
 * One redaction gate for secret material: cards, seed phrases, private keys,
 * WIF, xprv, PEM blocks, passphrases, bearer tokens and credential-shaped
 * URL parameters. Text goes through every detector, and structured data also
 * loses sensitive field names. Use before any screen output, transcript,
 * checkpoint, report, receipt, session export, rewind snapshot, debug log or
 * stream-json event.
 */
import { detectSecrets as detectVaultSecrets, scrubSecrets } from './secrets-vault.mjs';
import { detectSecrets as detectMoneySecrets, redactSecrets } from './money.mjs';

/**
 * Audit 477 camel-split + audit 478 lowercase-concat sensitive
 * lexicon: tokenValue AND tokenvalue, secretvalue, passwordhash,
 * apikeyvalue, privatekeypem, sessionid, signingkey, walletseed,
 * authheader, cookiejar, credentialfile all leaked because the
 * sensitive word sat concatenated with no boundary at all. Match
 * a sensitive substring ANYWHERE in the joined name, with benign
 * exceptions (tokenCount/usage metadata, author*, publicKey,
 * cardigan/cardinal, seedling, sessionCount) staying readable.
 */
const SENSITIVE_WORDS = new Set(['token', 'secret', 'password', 'passwd', 'passphrase',
  'credential', 'credentials', 'authorization', 'cookie', 'session', 'mnemonic',
  'seed', 'cvv', 'cvc', 'private', 'auth', 'card']);
const KEY_QUALIFIERS = new Set(['api', 'signing', 'encryption', 'master', 'private',
  'secret', 'access', 'wallet', 'auth', 'session']);
const SENSITIVE_SUBSTRINGS = ['token', 'secret', 'password', 'passwd', 'passphrase',
  'credential', 'authorization', 'cookie', 'session', 'mnemonic', 'cvv', 'cvc',
  'apikey', 'privatekey', 'signingkey', 'encryptionkey', 'masterkey', 'accesskey',
  'walletseed', 'seedphrase', 'cardnumber', 'authheader', 'authtoken', 'authkey',
  'authvalue', 'cardvalue', 'seedvalue', 'privatevalue', 'pwdvalue'];
const BENIGN_JOINED = new Set(['tokencount', 'tokencounts', 'tokenusage', 'tokenused',
  'tokenlimit', 'tokenmax', 'tokentotal', 'inputtokens', 'outputtokens',
  'prompttokens', 'completiontokens', 'totaltokens', 'maxtokens', 'publickey',
  'author', 'authorid', 'authorname', 'authors', 'authority', 'cardigan',
  'cardinal', 'seedling', 'sessioncount', 'cookiecount', 'authentic',
  'authenticationmethod', 'authmethod', 'authprovider', 'authmode']);
export function sensitiveKeyWords(key) {
  return String(key ?? '')
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .replace(/([a-zA-Z])([0-9])/g, '$1 $2')
    .replace(/([0-9])([a-zA-Z])/g, '$1 $2')
    .split(/[^a-zA-Z0-9]+/)
    .map((w) => w.toLowerCase())
    .filter(Boolean);
}
export function isSensitiveKeyName(key) {
  const words = sensitiveKeyWords(key);
  if (!words.length) return false;
  const joined = words.join('');
  if (BENIGN_JOINED.has(joined)) return false;
  // Count/usage metadata about tokens is not a token value, in
  // camel, snake or lowercase-concat spelling.
  if (/^(?:input|output|prompt|completion|total|max)?tokens?(?:count|counts|usage|used|limit|max|total)?$/.test(joined)
    && /(?:count|usage|used|limit|max|total|input|output|prompt|completion)/.test(joined)) return false;
  if (['apikey', 'privatekey', 'seedphrase', 'cardnumber'].includes(joined)) return true;
  if (words.some((w) => SENSITIVE_WORDS.has(w))) return true;
  if (words.includes('key') && words.some((w) => KEY_QUALIFIERS.has(w))) return true;
  if (words.includes('wallet') && words.some((w) => ['seed', 'key', 'private', 'mnemonic'].includes(w))) return true;
  // Lowercase concat: sensitive substring anywhere, except the
  // benign author*/authentic* family (auth substring alone would
  // flag authorId) and card/seed lookalikes.
  if (SENSITIVE_SUBSTRINGS.some((sub) => joined.includes(sub))) return true;
  if (joined.includes('private') && !joined.startsWith('private')) return true;
  if (/^(?:my|user|access|refresh|client|session|auth|bearer|api|wallet|signing|encryption|master)/.test(joined)
    && joined.endsWith('key') && joined !== 'publickey') return true;
  return false;
}
function sensitiveKey(key) {
  return isSensitiveKeyName(key);
}

// Audit 468 shapes, shared by redactAllSecrets and secretKinds so the
// two can never drift (AKIA redacted by one path, kindless in the
// other; example-shaped AKIA/AIza skipped by the vault placeholder
// filter; truncated PEM, aws_secret label, URL credentials and a
// bare unlabelled seed leaked outright). Bounded false positives:
// exact AWS/GCP lengths, labelled aws_secret value >=16 chars, URL
// userinfo only with a password (or a >=20-char token userinfo), PEM
// body only contiguous base64/header lines, bare seed only a run of
// >=12 lowercase 3-8 letter words with no prose function words.
const AWS_KEY_RE = /\b(?:AKIA|ASIA|ABIA|ACCA)[0-9A-Z]{16}\b/g;
const GOOGLE_KEY_RE = /(?<![0-9A-Za-z_-])AIza[0-9A-Za-z_-]{30,}(?![0-9A-Za-z_-])/g;
const AWS_SECRET_RE = /\b(aws[-_ ]?secret[-_ ]?access[-_ ]?key|secret[-_ ]?access[-_ ]?key|aws[-_ ]?session[-_ ]?token)\b(\s*[:=]\s*)(?!\[redacted)("[^"\r\n]{16,}"|'[^'\r\n]{16,}'|[A-Za-z0-9/+=-]{16,})/gi;
const URL_CREDS_RE = /\b([a-z][a-z0-9+.-]*:\/\/)[^\s/@:]+:[^\s/@]+@(?=[^\s/]+(?:[./:]|\s|$))/gi;
const URL_TOKEN_USERINFO_RE = /\b([a-z][a-z0-9+.-]*:\/\/)[A-Za-z0-9._~-]{20,}@(?=[^\s/]+\.)/gi;
const PEM_COMPLETE_RE = /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g;
// Truncated PEM (no END line): header plus contiguous base64/header
// body lines, or a same-line base64 blob. Prose after the header is
// not consumed; a bare header alone still redacts.
const PEM_TRUNCATED_RE = /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----(?:[ \t]+[A-Za-z0-9+/=_-]{16,})?(?:[ \t]*\r?\n(?:[A-Za-z0-9+/=_-]{8,}[ \t]*|[A-Za-z][A-Za-z-]*:[^\r\n]*))*/g;
const PEM_HEADER_RE = /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-{0,4}(?=[\s]|$)/g;

const SEED_STOPWORDS = new Set(('the and with that this from into your you are was were has have had not but will then than them they their there here what when where which while because through between should would could these those being been does did done').split(' '));
/** Spans of a bare (unlabelled) seed phrase: >=12 lowercase words. */
function bareSeedSpans(text) {
  const words = [...String(text).matchAll(/\b[a-z]{3,8}\b/g)]
    .map((m) => ({ word: m[0], start: m.index, end: m.index + m[0].length }));
  const spans = [];
  let run = [];
  const flush = () => {
    if (run.length >= 12 && new Set(run.map((w) => w.word)).size >= 2) {
      spans.push([run[0].start, run[run.length - 1].end]);
    }
    run = [];
  };
  for (const w of words) {
    if (SEED_STOPWORDS.has(w.word)) { flush(); continue; }
    if (run.length) {
      const gap = String(text).slice(run[run.length - 1].end, w.start);
      // Space/newline/comma/hyphen separators, or numbered-list
      // markers ("1. legal 2. winner ..."). Anything else (a
      // capitalised word, punctuation, code) breaks the run.
      if (!/^[\s,]+$|^[\s,]*\d{1,2}[.)][\s,]*$|^\s*-\s+$/.test(gap)) flush();
    }
    run.push(w);
  }
  flush();
  return spans;
}
function redactBareSeeds(text) {
  const spans = bareSeedSpans(text);
  if (!spans.length) return text;
  let out = '';
  let pos = 0;
  for (const [s, e] of spans) { out += text.slice(pos, s) + '[redacted:seed-phrase]'; pos = e; }
  return out + text.slice(pos);
}


/**
 * Audit 479 labelled-secret shapes: space labels ("api key: v",
 * "token value is v", "token v"), bracket labels ("[token] v"),
 * pipe labels ("token|v", "token | v") and encoded separators
 * ("token%3Dv", "token&#61;v") all leaked past the colon/equals
 * passes. Shared by redactAllSecrets and secretKinds so the two
 * never drift. Value guard: >=6 chars, and a bare-space/is
 * separator needs a digit-bearing or long value so ordinary
 * prose ("token is expired") stays readable.
 */
const LABELLED_SECRET_RES = [
  // encoded equals/colon: token%3Dv, access_token%3av, token&#61;v
  /(^|[\s?&#;,({[])([A-Za-z][A-Za-z0-9_.-]*)(%3[dD]|%3[aA]|&#61;|&#58;|&equals;)([^\s&;#\]]+)/g,
  // bracket label: [token] v, (api-key): v
  /(^|[\s,;({])(\[|\()([A-Za-z][A-Za-z0-9 _.-]*?)(\]|\))(\s*(?:[:=|]\s*)|\s+)([A-Za-z0-9._~+\/-]{6,})/g,
  // pipe label: token|v, token | v, token||v
  /(^|[\s,;({[])([A-Za-z][A-Za-z0-9_.-]*)(\s*\|\|?\s*)([A-Za-z0-9._~+\/-]{6,})/g,
  // space/is label: api key: v, token value is v, token is v, token v
  /(^|[\s,;({[])([A-Za-z][A-Za-z0-9_-]*(?: (?:value|key|token|secret|password|passwd|id|header|phrase|seed|cookie|credential))?(?: (?:value|key|token|secret|password|passwd|id|header|phrase|seed|cookie|credential))?)(\s+(?:is|was)\s+|\s*[:=]\s*|\s+)([A-Za-z0-9._~+\/-]{6,})/gi,
];
function labelledSecretHit(label, sep, value) {
  if (!value || value.includes('\u0000TC') || /^\[redacted/.test(value)) return false;
  if (/^(?:null|undefined|true|false|expired|invalid|missing|required|unknown)$/i.test(value)) return false;
  if (/^(?:process\.env\.|\$\{)/.test(value)) return false; // env reference, not a value
  const joined = String(label).replace(/[\s._-]+/g, '');
  const sensitive = isSensitiveKeyName(joined)
    || String(label).split(/[\s._-]+/).some((seg) => isSensitiveKeyName(seg));
  if (!sensitive) return false;
  const bareSpace = /^\s+$/.test(sep) || /\b(?:is|was)\b/i.test(sep);
  if (bareSpace && !(/\d/.test(value) || value.length >= 16)) return false;
  return true;
}
function redactLabelledSecrets(text) {
  let out = text;
  const [encoded, bracket, pipe, spaceIs] = LABELLED_SECRET_RES;
  out = out.replace(encoded, (m, pre, label, sep, value) => (
    labelledSecretHit(label, '=', value) ? `${pre}${label}${sep}[redacted:secret]` : m));
  out = out.replace(bracket, (m, pre, open, label, close, sep, value) => (
    labelledSecretHit(label, sep, value) ? `${pre}${open}${label}${close}${sep}[redacted:secret]` : m));
  out = out.replace(pipe, (m, pre, label, sep, value) => (
    labelledSecretHit(label, sep, value) ? `${pre}${label}${sep}[redacted:secret]` : m));
  out = out.replace(spaceIs, (m, pre, label, sep, value) => (
    labelledSecretHit(label, sep, value) ? `${pre}${label}${sep}[redacted:secret]` : m));
  return out;
}
function hasLabelledSecret(text) {
  const [encoded, bracket, pipe, spaceIs] = LABELLED_SECRET_RES;
  for (const m of String(text).matchAll(encoded)) if (labelledSecretHit(m[2], '=', m[4])) return true;
  for (const m of String(text).matchAll(bracket)) if (labelledSecretHit(m[3], m[5], m[6])) return true;
  for (const m of String(text).matchAll(pipe)) if (labelledSecretHit(m[2], m[3], m[4])) return true;
  for (const m of String(text).matchAll(spaceIs)) if (labelledSecretHit(m[2], m[3], m[4])) return true;
  return false;
}

// Audit 480: format/bidi chars inside a label or value
// ("tok\u200ben|v", "token\u202e|v", "token|\u202ev") broke every
// detector and leaked verbatim (legacy session fork title proved
// it). Strip format chars touching ASCII label/value characters
// before detection; emoji ZWJ sequences (non-ASCII neighbours)
// stay untouched.
const FORMAT_NEAR_ASCII_RE = /(?<=[A-Za-z0-9_\-.:=|/\\])[\u00ad\u180e\u200b-\u200f\u202a-\u202e\u2060-\u2064\u2066-\u2069\ufeff]+|[\u00ad\u180e\u200b-\u200f\u202a-\u202e\u2060-\u2064\u2066-\u2069\ufeff]+(?=[A-Za-z0-9_\-.:=|/\\])/g;
export const stripFormatNearAscii = (text) => String(text ?? '').replace(FORMAT_NEAR_ASCII_RE, '');

/** Redact every secret-shaped span in text. Never returns raw secret values. */
export function redactAllSecrets(value) {
  const original = String(value ?? '');
  if (!original) return original;
  // Protect existing markers so the detectors never rewrite them again.
  const saved = [];
  let text = stripFormatNearAscii(original).replace(/\[(?:redacted|secret):(?:[^\[\]]|\[[^\]]*\])*\]/g, (marker) => {
    const token = `\u0000TCSECRET${saved.length}\u0000`;
    saved.push(marker);
    return token;
  });
  // PEM private key blocks (multi-line), then truncated PEM with no
  // END line (header + base64 body still leaks the key material).
  text = text.replace(PEM_COMPLETE_RE, '[redacted:private-key]');
  text = text.replace(PEM_TRUNCATED_RE, '[redacted:private-key]');
  text = text.replace(PEM_HEADER_RE, '[redacted:private-key]');
  // Credential-bearing URLs and labelled AWS secrets, before the
  // generic detectors can mangle the password/value piecemeal.
  text = text.replace(URL_CREDS_RE, '$1[redacted]@');
  text = text.replace(URL_TOKEN_USERINFO_RE, '$1[redacted]@');
  text = text.replace(AWS_SECRET_RE, (_m, label, sep) => `${label}${sep}[redacted:aws-secret]`);
  // Exact AWS/GCP key shapes, including example-shaped values the
  // vault placeholder filter deliberately leaves in docs.
  text = text.replace(AWS_KEY_RE, '[redacted:aws-key]');
  text = text.replace(GOOGLE_KEY_RE, '[redacted:google-key]');
  // Audit 477/478 params: any sensitive name in query (?&),
  // fragment (#access_token=... OAuth implicit flow) or
  // semicolon (;tokenvalue=... cookie/matrix params) position.
  text = text.replace(/([?&#;])([A-Za-z][A-Za-z0-9_.-]*)=([^&;\s#]+)/g,
    (m, sep, name) => (isSensitiveKeyName(name) ? `${sep}${name}=[redacted]` : m));
  // Audit 477 Bearer separators: colon/comma/whitespace (tab or
  // newline included) between Bearer and the token, and a comma
  // inside the token value does not end the redaction early.
  // Audit 478 Bearer charset: '!' and friends are token chars
  // (Bearer abc!def123 leaked the tail; Bearer!abc leaked all).
  // Separators may be whitespace/colon/comma/equals/bang, and the
  // value charset covers the punctuation real tokens carry.
  text = text.replace(/(\bBearer[\s:,=!]+)["']?[A-Za-z0-9._~+\/-]{2,}(?:[!@#$%^*][A-Za-z0-9._~+\/-]*)*(?:,[A-Za-z0-9._~+\/-]+)*=*["']?/gi, '$1[redacted]');
  text = text.replace(/(\bBearer[\s:,=]+)["']?[!@#$%^*][A-Za-z0-9._~+\/-]{3,}(?:[!@#$%^*][A-Za-z0-9._~+\/-]*)*=*["']?/gi, '$1[redacted]');
  // Protect the markers just created: the vault detector would
  // otherwise re-read '#access_token=[redacted]&ok=1' as a fresh
  // secret value and swallow the benign params behind it.
  text = text.replace(/\[(?:redacted|secret):(?:[^\[\]]|\[[^\]]*\])*\]|\[redacted\]/g, (marker) => {
    const token = `\u0000TCSECRET${saved.length}\u0000`;
    saved.push(marker);
    return token;
  });
  // Detectors from the vault (cards, labelled seeds, tokens) and money
  // (cards, seeds, xprv/WIF/private keys).
  text = scrubSecrets(text);
  text = redactSecrets(text);
  // Labelled passphrases/passwords and authorization headers/query params.
  text = text.replace(/\b(passphrase|passphrase\s+is|password|passwd|pwd)\b(\s*(?:is|:|=)\s*)([^\s,;'"`]+)/gi,
    (_m, label, sep) => `${label}${sep}[redacted:passphrase]`);
  // Authorization/proxy/cookie headers: redact the whole header value.
  text = text.replace(/\b((?:Proxy-)?Authorization\s*:\s*)([^\r\n]+)/gi,
    (_m, label) => `${label.replace(/\s+$/, '')} [redacted:authorization]`);
  text = text.replace(/\b((?:Set-)?Cookie\s*:\s*)([^\r\n]+)/gi,
    (_m, label) => `${label.replace(/\s+$/, '')} [redacted:cookie]`);
  // Detectors above can create fresh [secret: ...] markers; protect them
  // again so the labelled-token pass never rewrites inside a marker.
  const lateSaved = [];
  text = text.replace(/\[(?:redacted|secret):(?:[^\[\]]|\[[^\]]*\])*\]/g, (marker) => {
    const token = `\u0000TCMARK${lateSaved.length}\u0000`;
    lateSaved.push(marker);
    return token;
  });
  // Labelled tokens/keys/cookies and wallet/seed phrases in plain error text.
  text = text.replace(/\b(x-api-key|x-auth-token|api[-_ ]?key|api[-_ ]?secret|access[-_ ]?token|refresh[-_ ]?token|client[-_ ]?secret|auth[-_ ]?token|token|cookie|secret)\b(\s*[:=]\s*)(?!\[redacted|\u0000TC)("[^"\r\n]*"|'[^'\r\n]*'|[^\s,;&]+)/gi,
    (_m, label, sep) => `${label}${sep}[redacted:secret]`);
  // Audit 477/478 labelled variants in text and JSON:
  // tokenValue=..., tokenvalue=..., "secretValue": "...",
  // 'sessionid': '...', config.token=..., token.value=...,
  // ;secretvalue=... (semicolon prefix), #token=... fragment.
  // Dotted labels test every segment (config.token, token.value
  // and auth.header are all sensitive names).
  text = text.replace(/(^|[\s,{(\[;.#&?])(["']?)([A-Za-z][A-Za-z0-9_-]*(?:\.[A-Za-z][A-Za-z0-9_-]*)*)(["']?)(\s*[:=]\s*)(?!\[redacted)("[^"\r\n]*"|'[^'\r\n]*'|[^\s,;}&\]]+)/g,
    (m, pre, q1, label, q2, sep, value) => ((isSensitiveKeyName(label)
      || label.split('.').some((seg) => isSensitiveKeyName(seg)))
      && !value.includes('\u0000TC')
      && !/^(?:process\.env\.[A-Z0-9_]+|\$\{[^}]+\}|null|undefined|true|false)$/.test(value)
      ? `${pre}${q1}${label}${q2}${sep}[redacted:secret]` : m));
  text = redactLabelledSecrets(text); // audit 479 space/is/bracket/pipe/encoded labels
  text = text.replace(/\b(wallet\s+key|private\s+wallet\s+key|seed\s+phrase|mnemonic\s+phrase)\b(\s*(?:is|:|=)\s*)(?!\[redacted)([^\r\n;]+)/gi,
    (_m, label, sep) => `${label}${sep}[redacted:wallet]`);
  // Bare unlabelled seed phrase (markers are protected above, so a
  // marker's words never join a run).
  text = redactBareSeeds(text);
  // Well-known token shapes (OpenAI/GitHub/Slack/AWS/JWT).
  text = text.replace(/\b(?:sk|rk|pk|ghp|gho|ghu|ghs|github_pat|xox[baprs]|AKIA)[-_][A-Za-z0-9_-]{8,}\b/g, '[redacted:token]');
  text = text.replace(/\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g, '[redacted:token]');
  return text
    .replace(/\u0000TCMARK(\d+)\u0000/g, (_m, i) => lateSaved[Number(i)] ?? '[redacted]')
    .replace(/\u0000TCSECRET(\d+)\u0000/g, (_m, i) => saved[Number(i)] ?? '[redacted]');
}

/**
 * Audit 503 command redaction for compaction digest: a bash
 * command rides into the digest verbatim, so Authorization/
 * Bearer headers, API_KEY= assignments, --token flags,
 * -u user:pass, clone URL userinfo, api_key query and
 * sshpass -p all leaked into compacted history. Structural:
 * secret-guard pass plus assignment/header/userinfo/query/
 * flag shapes. Plain commands and paths (npm test,
 * src/report.mjs) stay readable.
 */
export function redactCommand(command) {
  let text = String(command ?? '');
  text = text
    // Headers: -H "Authorization: Bearer x" / 'X-Api-Key: x'
    .replace(/(\b(?:proxy-)?authorization\s*:\s*)(?:bearer|basic|token)?\s*[^\s"']+/gi, '$1<redacted>')
    .replace(/(\b(?:x-api-key|x-auth-token|api[-_ ]?key)\s*:\s*)[^\s"']+/gi, '$1<redacted>')
    .replace(/\bBearer\s+[^\s"']+/gi, 'Bearer <redacted>')
    // Assignments: API_KEY=x, token=x (sensitive names only)
    .replace(/(^|[\s;|&])([A-Za-z_][A-Za-z0-9_]*)=("[^"]*"|'[^']*'|[^\s;|&]+)/g,
      (m, pre, name) => (isSensitiveKeyName(name) ? `${pre}${name}=<redacted>` : m))
    // Flags: --token x / --api-key=x / --password x
    .replace(/(--(?:api[-_]?key|access[-_]?token|auth[-_]?token|token|secret|password|passwd|private[-_]?key))(?:=|\s+)("[^"]*"|'[^']*'|[^\s]+)/gi,
      '$1 <redacted>')
    // Audit 504 flag-suffix secrets, command-scoped where the
    // short flag is ambiguous: any --<...>-key/-secret/-token
    // flag (--client-secret, --secret-access-key,
    // --refresh-token), docker login -p, npm _authToken=
    // assignments, aws secret-access-key positional. Paths
    // (--prefix src/report.mjs, --key-file) stay readable.
    .replace(/(--(?:[a-z0-9]+-)*(?:key|secret|token))(?:=|\s+)("[^"]*"|'[^']*'|[^\s]+)/gi,
      '$1 <redacted>')
    .replace(/(\bdocker\s+login\b[^;|&]*?\s-p\s*)("[^"]*"|'[^']*'|[^\s]+)/gi,
      '$1<redacted>')
    .replace(/(_authToken\s*=\s*)("[^"]*"|'[^']*'|[^\s;|&]+)/gi, '$1<redacted>')
    .replace(/(\b(?:aws[_-])?secret[_-]access[_-]key\b\s*(?:=|\s)\s*)("[^"]*"|'[^']*'|[^\s;|&]+)/gi,
      '$1<redacted>')
    // -u user:pass (curl) and --user user:pass
    .replace(/(\s(?:-u|--user)\s+)[^\s:]+:[^\s]+/g, '$1<redacted>')
    .replace(/(\s--user=)[^\s:]+:[^\s]+/g, '$1<redacted>')
    // sshpass -p pass
    .replace(/(\bsshpass\s+-p\s*)("[^"]*"|'[^']*'|[^\s]+)/gi, '$1<redacted>')
    // URL userinfo: scheme://user:pass@host (clone URLs too)
    .replace(/([a-z][a-z0-9+.-]*:\/\/)[^\s/@:]+:[^\s/@]+@/gi, '$1<redacted>@')
    // Query secrets: ?api_key=x&token=y
    .replace(/([?&](?:api[-_]?key|access[-_]?token|auth|token|secret|password|key)=)[^&\s"']+/gi, '$1<redacted>');
  return redactAllSecrets(text);
}

/** Deep redaction for structured data; sensitive field names are dropped. */
export function redactDeep(value, seen = new WeakSet()) {
  if (typeof value === 'string') return redactAllSecrets(value);
  if (!value || typeof value !== 'object') return value;
  if (seen.has(value)) return '[redacted:cycle]';
  seen.add(value);
  if (Array.isArray(value)) { const out=value.map((item) => redactDeep(item, seen)); seen.delete(value); return out; }
  const out = {};
  for (const [key, item] of Object.entries(value)) {
    if (sensitiveKey(key)) {
      out[key] = '[redacted]';
      continue;
    }
    out[key] = redactDeep(item, seen);
  }
  seen.delete(value);
  return out;
}

/** Kinds of secret material present (values never returned). */
export function secretKinds(text) {
  const raw = stripFormatNearAscii(String(text ?? '')).replace(/\[(?:redacted|secret):(?:[^\[\]]|\[[^\]]*\])*\]/g, '[redacted]');
  const kinds = new Set();
  for (const k of detectVaultSecrets(raw).found || []) kinds.add(k.kind);
  for (const k of detectMoneySecrets(raw) || []) kinds.add(k);
  if (/-----BEGIN [A-Z0-9 ]*PRIVATE KEY/.test(raw)) kinds.add('private-key');
  if (/\b(?:passphrase|password|passwd)\b\s*(?:is|:|=)\s*(?!\[redacted)[^\s,;'"]+/i.test(raw)) kinds.add('passphrase');
  if (/\bBearer[\s:,=!]+(?!\[redacted)[A-Za-z0-9._~+\/!@#$%^*\-]{4,}/i.test(raw)) kinds.add('bearer-token');
  // Parity with redactAllSecrets: every shape it redacts is a kind
  // here, and a redacted text reports no kinds for those shapes.
  const shape = (re, kind) => { re.lastIndex = 0; if (re.test(raw)) kinds.add(kind); re.lastIndex = 0; };
  shape(AWS_KEY_RE, 'aws-key');
  shape(GOOGLE_KEY_RE, 'google-key');
  shape(AWS_SECRET_RE, 'aws-secret');
  shape(URL_CREDS_RE, 'url-credentials');
  shape(URL_TOKEN_USERINFO_RE, 'url-credentials');
  if (bareSeedSpans(raw).length) kinds.add('seed-phrase');
  if (/\b(?:Proxy-)?Authorization\s*:\s*(?!\[redacted)\S/i.test(raw)) kinds.add('authorization');
  if (/\b(?:Set-)?Cookie\s*:\s*(?!\[redacted)\S/i.test(raw)) kinds.add('cookie');
  if (/\b(?:x-api-key|x-auth-token|api[-_ ]?key|api[-_ ]?secret|access[-_ ]?token|refresh[-_ ]?token|client[-_ ]?secret|auth[-_ ]?token|token|cookie|secret)\b\s*[:=]\s*(?!\[redacted)\S/i.test(raw)) kinds.add('secret');
  for (const m of raw.matchAll(/[?&#;]([A-Za-z][A-Za-z0-9_.-]*)=(?!\[redacted\])[^&;\s#]+/g)) {
    if (isSensitiveKeyName(m[1])) { kinds.add('secret'); break; }
  }
  for (const m of raw.matchAll(/(?:^|[\s,{(\[;.#&?])["']?([A-Za-z][A-Za-z0-9_-]*(?:\.[A-Za-z][A-Za-z0-9_-]*)*)["']?\s*[:=]\s*(?!\[redacted)(\S+)/g)) {
    if ((isSensitiveKeyName(m[1]) || m[1].split('.').some((seg) => isSensitiveKeyName(seg)))
      && !/^(?:process\.env\.[A-Z0-9_]+|\$\{[^}]+\}|null|undefined|true|false)$/.test(m[2])) {
      kinds.add('secret'); break;
    }
  }
  if (/\b(?:wallet\s+key|private\s+wallet\s+key|seed\s+phrase|mnemonic\s+phrase)\b\s*(?:is|:|=)\s*(?!\[redacted)\S/i.test(raw)) kinds.add('seed-phrase');
  if (hasLabelledSecret(raw)) kinds.add('secret'); // audit 479 parity
  return [...kinds];
}

export function containsSecrets(text) {
  const raw = String(text ?? '');
  return redactAllSecrets(raw) !== raw;
}
