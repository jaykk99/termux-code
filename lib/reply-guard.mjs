/**
 * Short, plain, honest replies.
 *
 * Owner complaints (2026-12-23):
 *  - "it says too much I want it to respond like u": one or two simple
 *    lines per update and for the final message, like texting a person.
 *    No long status essays, no repeated plan talk, no jargon.
 *  - "it says it'll work and say it's done ...": promise lines are
 *    removed everywhere, and a task can only show "Done" when the
 *    independent check actually passed. Otherwise the reply says plainly
 *    what is still missing.
 *
 * Pure functions. No provider, refusal or censorship logic lives here.
 */

const cleanText = (value) => String(value ?? '')
  .replace(/\r\n?/g, '\n')
  .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, ' ')
  .replace(/[ \t]+/g, ' ')
  .trim();

function stripMarkdownLine(line) {
  return String(line ?? '')
    .replace(/^\s{0,3}#{1,6}\s+/, '')
    .replace(/^\s{0,3}>\s?/, '')
    .replace(/^\s*(?:[-*+•]|\d+[.)])\s+/, '')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/__([^_]+)__/g, '$1')
    .replace(/(?<!\w)\*([^*\n]+)\*(?!\w)/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
}

// Promises about future success. Removed everywhere (updates and final).
const PROMISE_RE = new RegExp([
  String.raw`\b(?:this|it|that|everything|all of it|the (?:code|fix|change|changes|build|app|test|tests|server|script|file|files)) (?:will|should|is going to|ought to) (?:definitely |surely |certainly |now |soon )?(?:work|pass|run|be fine|be fixed|succeed|be ready|handle)\b`,
  String.raw`\bwill (?:definitely |surely |certainly )?work\b`,
  String.raw`\b(?:that|this|it) should do it\b`,
  String.raw`\b(?:i|we) promise\b`,
  String.raw`\bguaranteed (?:to work|to pass|success|works?|passes?)\b`,
  String.raw`\b(?:it'?s|it is|this is) guaranteed\b`,
  String.raw`\btrust me\b`,
  String.raw`\brest assured\b`,
  String.raw`\b100% (?:works?|passes?|working|passing|sure|done)\b`,
  String.raw`\bshould work (?:now|fine|perfectly|as expected)\b`,
  String.raw`\b(?:i|we)\s+(?:will|'ll|am going to|are going to)\s+(?:definitely |surely |now |soon )?(?:fix|try|check|continue|work on|make sure|keep|run|verify|update|finish)\b`,
].join('|'), 'i');

export function isPromiseLine(text) {
  return PROMISE_RE.test(String(text ?? ''));
}

// A reply that only says it will work on the answer: no content yet.
// "I'll work on it", "Let me look into that", "I'll get started",
// "Working on it" are not answers and must never be printed as one.
// A reply with a real answer sentence after the promise is not only a
// promise (isPromiseOnlyReply returns false).
const PROMISE_OPENING_RE = /^(?:sure|certainly|of course|okay|ok|alright|got it|no problem|absolutely|happy to help)[\s,!.]*/i;
const PROMISE_SENTENCE_RE = /^(?:i(?:'ll| will| am going to|'m going to| am gonna|'m gonna| need to| should| must|'d| would|'m| am)|let me|let's|gonna|going to|working on|on it|give me (?:a|one|just a)|one (?:moment|sec|second|minute)|hold on|just a (?:moment|sec|second|minute)|time to|first,? i(?:'ll| will)|next,? i(?:'ll| will)|i'll)\b/i;
const PROMISE_VERB_RE = /\b(?:work(?:ing)? on|get(?:ting)? started|get(?:ting)? to work|start(?:ing)?(?: now| on| with)?|begin(?:ning)?|look(?:ing)? into|look(?:ing)? at|check(?:ing)?|find(?:ing)?|search(?:ing)?|write|writ(?:ing)?|create|creat(?:ing)?|make|making|prepar(?:e|ing)|put(?:ting)? together|plan(?:ning)?|explain(?:ing)?|answer(?:ing)?|do(?:ing)?|take care of|handle|handling|finish(?:ing)?|complet(?:e|ing)|try(?:ing)?|help(?:ing)?|see|think|look(?:ing)? up|research(?:ing)?|review(?:ing)?|read(?:ing)?|open(?:ing)?|run(?:ning)?|fix(?:ing)?|build(?:ing)?|set(?:ting)? up|generat(?:e|ing)|draft(?:ing)?|com(?:e|ing) up with|give you|get back|let you know|have (?:it|that|this) ready|be right back)\b/i;
const PROMISE_TIME_RE = /^(?:working on it|on it|give me (?:a|one|just a)|one (?:moment|sec|second|minute)|hold on|just a (?:moment|sec|second|minute)|time to)\b/i;

function stripAckPrefix(text) {
  return String(text ?? '').replace(PROMISE_OPENING_RE, '').trim();
}

export function isPromiseOnlyReply(text) {
  const raw = cleanText(text);
  if (!raw) return false;
  // A bare acknowledgement ("Sure!", "OK.") is a real, if short,
  // answer. It only becomes a work promise when a promise sentence follows.
  if (PROMISE_OPENING_RE.test(raw) && !stripAckPrefix(raw)) return false;
  const sentences = raw.split(/(?<=[.!?])\s+|\n+/).map((s) => stripAckPrefix(s)).filter(Boolean);
  if (!sentences.length) return false;
  return sentences.every((s) => {
    // A refusal or negative answer is an answer, not a work promise
    // ("I can't answer that request.", "I cannot help with that.").
    if (/\b(?:can['’]?t|cannot|won['’]?t|will not|unable to|not able to)\b/i.test(s)) return false;
    if (!PROMISE_SENTENCE_RE.test(s) && !PROMISE_TIME_RE.test(s)) return false;
    // A lead-in with a real content block after a colon is an answer,
    // not only a promise ("Let me explain: the event loop ...").
    const colon = s.indexOf(':');
    if (colon >= 0) {
      const tail = s.slice(colon + 1).trim();
      if (tail && !/^(?:i(?:'ll| will|'m|am)|let me|working|starting|on it)/i.test(tail)) return false;
    }
    if (PROMISE_TIME_RE.test(s)) return true;
    if (s.length > 220) return false;
    return PROMISE_VERB_RE.test(s);
  });
}

// Claims that the task is already finished. Removed when the independent
// check has not passed.
const DONE_CLAIM_RE = new RegExp([
  String.raw`^\s*(?:all\s+)?(?:done|finished|complete|completed|all set)\b[\s.!]*$`,
  String.raw`\b(?:task|work|job|build|project|app|everything|all files|all modules|all changes)\s+(?:is|are|has|have)\s+(?:been\s+)?(?:done|complete|completed|finished|ready|working)\b`,
  String.raw`\b(?:i'?m|we'?re|it'?s|it is)\s+(?:all\s+)?(?:done|complete|completed|finished|ready)\b`,
  String.raw`\b(?:it|this|that) (?:works|worked|is working|runs|passes)\b`,
  String.raw`\b(?:tests?|checks?|suite|build) (?:pass(?:ed|es)?|succeeded|succeed)\b`,
  String.raw`\b(?:tests?|checks?|suite|build)\s+(?:is|are|has|have)\s+(?:all\s+)?(?:passing|passed|green|working|fixed)\b`,
  String.raw`\b(?:it|this|that|the (?:build|app|code|fix|bug|project|tests?))\s+(?:now\s+)?works(?:\s+now|\s+as expected|\s+fine|\s+correctly)?\b`,
  String.raw`\b(?:i|we)\s+(?:have\s+|just\s+)?fixed\s+(?:the\s+)?(?:bug|issue|problem|error|it)\b`,
  String.raw`\b(?:bug|issue|problem|error)\s+(?:is|was|has been)\s+fixed\b`,
  String.raw`\bsuccessfully (?:built|created|written|fixed|completed|finished|ran|passed)\b`,
  String.raw`\bno (?:errors?|problems?|issues?)\b`,
  String.raw`\bready to (?:use|run|ship|go)\b`,
].join('|'), 'i');

export function isDoneClaim(text) {
  return DONE_CLAIM_RE.test(String(text ?? ''));
}

function filterSentences(text, drop) {
  const raw = cleanText(text);
  if (!raw) return '';
  const keptLines = [];
  let inCode = false;
  for (const line of raw.split('\n')) {
    const trimmed = line.trim();
    const fence = /^```/.test(trimmed);
    // Never drop code fences or code-block lines while stripping claims.
    if (fence || inCode) {
      if (fence) inCode = !inCode;
      keptLines.push(line);
      continue;
    }
    if (!trimmed) { if (keptLines.length && keptLines.at(-1) !== '') keptLines.push(''); continue; }
    const parts = trimmed.split(/(?<=[.!?])\s+/).filter(Boolean);
    const kept = parts.filter((piece) => !drop(piece));
    if (kept.length) keptLines.push(kept.join(' '));
  }
  return keptLines.join('\n').replace(/\s+([.!?,;:])/g, '$1').replace(/[ \t]{2,}/g, ' ').trim();
}

/** Remove promise sentences from a reply; keep the rest. */
export function stripPromiseLines(text) {
  return filterSentences(text, isPromiseLine);
}

/** Remove sentences that claim a finished or passing result. */
export function stripDoneClaims(text) {
  return filterSentences(text, isDoneClaim);
}

// Preamble and plan-restatement lines the owner does not want repeated.
const FILLER_LINE_RE = /^(?:here(?:'s| is) (?:my|the) plan|plan\s*:|i'?ll\b|i will\b|i'?m going to\b|i am going to\b|first,? i\b|next,? i\b|let me\b|let'?s\b|step \d+\s*[:.\-]|on the next step\b|to (?:start|begin),? i\b)/i;
const CLOSING_FILLER_RE = /^(?:let me know if|hope (?:this|that) helps|feel free to|happy to help|i can help with)/i;
const HEADING_LABEL_RE = /^(?:answer|short answer|summary|result|final answer|final reply|final|response|status|plan|next steps?|changes|what i did|what i changed|what changed|what happened|overview|details?|the answer|my answer|haiku|poem)\s*[:.]?$/i;
const PREAMBLE_LINE_RE = /^(?:sure|certainly|of course|okay|ok|great|absolutely|happy to help|here(?:'s| is) what i (?:did|found|changed))[!,.:]*$/i;

function splitLines(value, { dedupe = true, keepCode = false, whole = false } = {}) {
  const lines = [];
  const seen = new Set();
  const add = (line) => {
    const text = String(line ?? '').trim();
    if (!text) return;
    if (dedupe) {
      const key = text.toLowerCase();
      if (seen.has(key)) return;
      seen.add(key);
    }
    lines.push(text);
  };
  const rawLines = cleanText(value).split('\n');
  let inCode = false;
  let code = [];
  for (const raw of rawLines) {
    const trimmedRaw = raw.trim();
    if (/^```/.test(trimmedRaw)) {
      if (!inCode) {
        inCode = true;
        code = keepCode ? [trimmedRaw] : [];
      } else {
        inCode = false;
        if (keepCode) {
          code.push(trimmedRaw);
          for (const line of code) lines.push(line);
        } else {
          for (const line of code) add(line);
        }
        code = [];
      }
      continue;
    }
    if (inCode) {
      if (keepCode) code.push(raw.replace(/\s+$/, ''));
      else if (raw.trim()) code.push(raw.trim());
      continue;
    }
    if (/^\|?\s*:?-{2,}/.test(trimmedRaw)) continue;
    const isHeading = /^\s{0,3}#{1,6}\s+/.test(raw);
    const line = stripMarkdownLine(raw);
    if (!line) continue;
    if (HEADING_LABEL_RE.test(line)) continue;
    if (isHeading && /^(?:what changed|what happened|what i changed|the answer|final|final reply|my answer|haiku|poem)\s*[:.]?$/i.test(line)) continue;
    if (PREAMBLE_LINE_RE.test(line)) continue;
    if (CLOSING_FILLER_RE.test(line)) continue;
    if (!whole && FILLER_LINE_RE.test(line)) continue;
    add(line);
  }
  if (inCode) {
    if (keepCode) for (const line of code) lines.push(line);
    else for (const line of code) add(line);
  }
  return lines;
}

function clipWords(text, maxChars) {
  const limit = Math.max(20, Number(maxChars) || 240);
  const s = String(text ?? '').trim();
  if (s.length <= limit) return s;
  const cut = s.slice(0, limit - 1);
  const space = cut.lastIndexOf(' ');
  return (space > limit * 0.6 ? cut.slice(0, space) : cut).replace(/[,;:.\s]+$/, '') + '…';
}

/** Keep the text to a small number of plain lines and a short length. */
function plainLines(text, { maxLines = 2, maxChars = 240, dedupe = true, keepCode = false, whole = false } = {}) {
  const lines = splitLines(text, { dedupe, keepCode, whole });
  if (!lines.length) return '';
  const limit = Math.max(1, Number(maxLines) || 2);
  const used = [];
  let budget = Math.max(20, Number(maxChars) || 240);
  for (const line of lines) {
    if (used.length >= limit) break;
    const remaining = budget - (used.length ? 1 : 0);
    if (remaining <= 12) break;
    const clipped = clipWords(line, remaining);
    if (!clipped) continue;
    used.push(clipped);
    budget -= clipped.length + 1;
  }
  return used.join('\n');
}

/**
 * One or two short plain lines for a normal progress update. Promises and
 * premature done claims are removed.
 */
export function plainUpdateText(text, { maxLines = 2, maxChars = 180 } = {}) {
  const noPromise = stripPromiseLines(text);
  const noClaim = stripDoneClaims(noPromise);
  return plainLines(noClaim, { maxLines, maxChars });
}

function shortItem(item) {
  return stripMarkdownLine(item).replace(/\s+/g, ' ').trim();
}

function missingSummary(missing = []) {
  const list = [...new Set((Array.isArray(missing) ? missing : []).map(shortItem).filter(Boolean))];
  if (!list.length) return 'the independent check did not pass yet';
  if (list.length <= 3) return list.join('; ');
  return `${list.slice(0, 3).join('; ')}; plus ${list.length - 3} more in the full report`;
}

/**
 * Final reply guard.
 *  - promise lines are removed;
 *  - when task=true and verified=false, every done/passed claim is removed
 *    and the reply plainly says what is still missing;
 *  - task final answers keep full plans, lists and fenced code (no 2-line cap);
 *    only progress updates or explicit limits trim to 1-2 lines.
 */
export function formatFinalReply(text, {
  verified = false, missing = [], task = true, maxLines, maxChars,
  codeRequested = false, userAskedCode = false, allowCode = false, keepCode = false,
  userPrompt = '', prompt = '',
} = {}) {
  // Task final answers and plain chat both keep plans, lists and code whole.
  // Only explicit maxLines/maxChars (or progress's plainUpdateText) trims.
  const lineLimit = maxLines ?? (task ? 500 : 40);
  const charLimit = maxChars ?? (task ? 200000 : 4000);
  const wantsCode = Boolean(codeRequested || userAskedCode || allowCode || keepCode ||
    /(?:```|\b(?:code|script|function|program|snippet|html|css|sql|regex)\b)/i.test(String(userPrompt || prompt || '')));
  let value = stripPromiseLines(text);
  const hadDoneClaim = task && !verified && cleanText(value)
    .split(/\n+|(?<=[.!?])\s+/)
    .some((part) => isDoneClaim(part));
  if (task && !verified) value = stripDoneClaims(value);
  let body = plainLines(value, {
    maxLines: lineLimit,
    maxChars: charLimit,
    dedupe: task ? true : false,
    // Code fences are never stripped from a final reply.
    keepCode: true,
    whole: !task,
  });
  // A single short word/ack ("OK.", "Sure!") is still the answer; plainLines
  // drops those as preamble, so keep the raw first line here for every reply.
  if (!body) {
    const rawFirst = cleanText(value).split('\n').map((line) => stripMarkdownLine(line)).find(Boolean) || '';
    const rawClip = clipWords(rawFirst, charLimit);
    if (rawClip) body = rawClip;
  }
  if (task && !verified && (hadDoneClaim || !body)) {
    const line = `Still missing: ${missingSummary(missing)}`;
    if (!body) return line;
    return `${body}\n${line}`;
  }
  if (body) return body;
  if (task && verified) return 'Done: the check passed.';
  return '';
}

/** True when a reply still contains a done claim (used by tests/audits). */
export function hasDoneClaim(text) {
  return isDoneClaim(text);
}

/** True when a reply itself says work is still missing (never a verified finish). */
export const STILL_MISSING_RE = /\bstill\s+missing\b/i;
export function replySaysStillMissing(text) {
  return STILL_MISSING_RE.test(String(text ?? ''));
}
