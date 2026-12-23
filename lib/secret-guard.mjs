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

const SENSITIVE_KEY_RE = /(?:^|_|-)(?:card|cvv|cvc|seed|mnemonic|private|passphrase|password|secret|apikey|api_key|authorization|cookie|token)(?:$|_|-)/i;
const KEY_NAMES = new Set(['card', 'cardnumber', 'pan', 'cvv', 'cvc', 'seed', 'seedphrase', 'mnemonic',
  'privatekey', 'privkey', 'passphrase', 'password', 'secret', 'apikey', 'authorization', 'cookie']);

function sensitiveKey(key) {
  const k = String(key ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');
  if (KEY_NAMES.has(k)) return true;
  return SENSITIVE_KEY_RE.test(String(key ?? ''));
}

/** Redact every secret-shaped span in text. Never returns raw secret values. */
export function redactAllSecrets(value) {
  const original = String(value ?? '');
  if (!original) return original;
  // Protect existing markers so the detectors never rewrite them again.
  const saved = [];
  let text = original.replace(/\[(?:redacted|secret):(?:[^\[\]]|\[[^\]]*\])*\]/g, (marker) => {
    const token = `\u0000TCSECRET${saved.length}\u0000`;
    saved.push(marker);
    return token;
  });
  // PEM private key blocks (multi-line).
  text = text.replace(/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g, '[redacted:private-key]');
  // Detectors from the vault (cards, labelled seeds, tokens) and money
  // (cards, seeds, xprv/WIF/private keys).
  text = scrubSecrets(text);
  text = redactSecrets(text);
  // Labelled passphrases/passwords and authorization headers/query params.
  text = text.replace(/\b(passphrase|passphrase\s+is|password|passwd|pwd)\b(\s*(?:is|:|=)\s*)([^\s,;'"`]+)/gi,
    (_m, label, sep) => `${label}${sep}[redacted:passphrase]`);
  text = text.replace(/([?&](?:private[_-]?key|seed|mnemonic|passphrase|password|secret|api[_-]?key|token|access_token)=)[^&\s#]+/gi, '$1[redacted]');
  // Authorization/proxy/cookie headers: redact the whole header value.
  text = text.replace(/\b((?:Proxy-)?Authorization\s*:\s*)([^\r\n]+)/gi,
    (_m, label) => `${label.replace(/\s+$/, '')} [redacted:authorization]`);
  text = text.replace(/\b((?:Set-)?Cookie\s*:\s*)([^\r\n]+)/gi,
    (_m, label) => `${label.replace(/\s+$/, '')} [redacted:cookie]`);
  text = text.replace(/(\bBearer\s+)[A-Za-z0-9._~+/-]+=*/gi, '$1[redacted]');
  // Detectors above can create fresh [secret: ...] markers; protect them
  // again so the labelled-token pass never rewrites inside a marker.
  const lateSaved = [];
  text = text.replace(/\[(?:redacted|secret):(?:[^\[\]]|\[[^\]]*\])*\]/g, (marker) => {
    const token = `\u0000TCMARK${lateSaved.length}\u0000`;
    lateSaved.push(marker);
    return token;
  });
  // Labelled tokens/keys/cookies and wallet/seed phrases in plain error text.
  text = text.replace(/\b(x-api-key|x-auth-token|api[-_ ]?key|api[-_ ]?secret|access[-_ ]?token|refresh[-_ ]?token|client[-_ ]?secret|auth[-_ ]?token|token|cookie|secret)\b(\s*[:=]\s*)(?!\[redacted)("[^"\r\n]*"|'[^'\r\n]*'|[^\s,;]+)/gi,
    (_m, label, sep) => `${label}${sep}[redacted:secret]`);
  text = text.replace(/\b(wallet\s+key|private\s+wallet\s+key|seed\s+phrase|mnemonic\s+phrase)\b(\s*(?:is|:|=)\s*)(?!\[redacted)([^\r\n;]+)/gi,
    (_m, label, sep) => `${label}${sep}[redacted:wallet]`);
  // Well-known token shapes (OpenAI/GitHub/Slack/AWS/JWT).
  text = text.replace(/\b(?:sk|rk|pk|ghp|gho|ghu|ghs|github_pat|xox[baprs]|AKIA)[-_][A-Za-z0-9_-]{8,}\b/g, '[redacted:token]');
  text = text.replace(/\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g, '[redacted:token]');
  return text
    .replace(/\u0000TCMARK(\d+)\u0000/g, (_m, i) => lateSaved[Number(i)] ?? '[redacted]')
    .replace(/\u0000TCSECRET(\d+)\u0000/g, (_m, i) => saved[Number(i)] ?? '[redacted]');
}

/** Deep redaction for structured data; sensitive field names are dropped. */
export function redactDeep(value, seen = new WeakSet()) {
  if (typeof value === 'string') return redactAllSecrets(value);
  if (!value || typeof value !== 'object') return value;
  if (seen.has(value)) return '[redacted:cycle]';
  seen.add(value);
  if (Array.isArray(value)) return value.map((item) => redactDeep(item, seen));
  const out = {};
  for (const [key, item] of Object.entries(value)) {
    if (sensitiveKey(key)) {
      out[key] = '[redacted]';
      continue;
    }
    out[key] = redactDeep(item, seen);
  }
  return out;
}

/** Kinds of secret material present (values never returned). */
export function secretKinds(text) {
  const raw = String(text ?? '').replace(/\[(?:redacted|secret):(?:[^\[\]]|\[[^\]]*\])*\]/g, ' ');
  const kinds = new Set();
  for (const k of detectVaultSecrets(raw).found || []) kinds.add(k.kind);
  for (const k of detectMoneySecrets(raw) || []) kinds.add(k);
  if (/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/.test(raw)) kinds.add('private-key');
  if (/\b(?:passphrase|password|passwd)\b\s*(?:is|:|=)\s*(?!\[redacted)[^\s,;'"]+/i.test(raw)) kinds.add('passphrase');
  if (/\bBearer\s+(?!\[redacted)[A-Za-z0-9._~+/-]{8,}=*/i.test(raw)) kinds.add('bearer-token');
  return [...kinds];
}

export function containsSecrets(text) {
  const raw = String(text ?? '');
  return redactAllSecrets(raw) !== raw;
}
