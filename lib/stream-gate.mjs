/**
 * Streaming paint gate: the first safe chunk paints immediately (a
 * 220-char tail held even the first token, so a slow Venice stream
 * showed nothing for its first sentence); after that a short
 * rolling tail is held so risky claim sentences (money figures,
 * balance/holdings, test/CI pass claims, Done, card numbers, keys)
 * can be qualified by the grounding/money gates before they reach
 * the screen. A risky first chunk still holds from its risky
 * sentence start. Text is
 * never dropped or changed because of its wording; only terminal
 * control/ANSI sequences are stripped.
 * Pure and testable; bin wires onDelta through one gate per attempt.
 */
const TAIL = 220;
// Risky claim sentences (money figures, balance/holdings, test/CI
// pass claims) paint only after the grounding/money gates qualify
// the full reply: streamed invented figures were on screen before
// any gate ran. The gate holds from the risky sentence start;
// finish() suppresses the held risky tail and the caller's final
// qualified print supplies it (labelled unverified if unsupported).
const RISKY = /\$\s?\d|\b(?:balance|holdings|savings|net worth|revenue|profit|received|landed|collected|paid|earned?|made|got|sales|payout)\b[^.\n]{0,40}\d|\d[^.\n]{0,20}\b(?:BTC|ETH|SOL|USD|CAD|sats)\b|\b(?:tests? (?:passed|pass|green)|CI (?:is )?green|all tests passed)\b|\bDone[.!]|\b\d{4}[- ]\d{4}[- ]\d{4}[- ]\d{4}\b|\b(?:sk-[A-Za-z0-9_-]{8,}|ghp_[A-Za-z0-9]{8,})\b/i;
function riskyStart(text) {
  const m = RISKY.exec(text);
  if (!m) return -1;
  const before = text.slice(0, m.index);
  const cut = Math.max(before.lastIndexOf('. '), before.lastIndexOf('\n'));
  return cut >= 0 ? cut + (before[cut] === '\n' ? 1 : 2) : 0;
}

export function createStreamGate({ paint }) {
  let tail = ''; // unpainted overlap
  let painted = '';
  let firstPaintDone = false;

  const emit = (text) => { if (text) { painted += text; firstPaintDone = true; paint(text); } };

  return {
    get painted() { return painted; },
    get held() { return tail; },
    reset() { tail = ''; painted = ''; firstPaintDone = false; },
    push(chunk) {
      // ANSI/control never paints: screen-clear spoofs a fake Done.
      const text = String(chunk ?? '')
        .replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '')
        .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, '')
        .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, '');
      if (!text) return;
      tail += text;
      if (!firstPaintDone) {
        // First token paints now, unless it opens a risky claim
        // sentence: then only the safe prefix before it paints.
        const rs = riskyStart(tail);
        if (rs === -1) {
          const release = tail; tail = '';
          emit(release);
          return;
        }
        if (rs > 0) {
          const release = tail.slice(0, rs);
          tail = tail.slice(rs);
          emit(release);
          return;
        }
        // Risky from char 0: fall through to the tail hold.
      }
      if (tail.length > TAIL) {
        let cut = tail.length - TAIL;
        const rs = riskyStart(tail);
        if (rs >= 0) cut = Math.min(cut, rs);
        if (cut <= 0) return;
        const release = tail.slice(0, cut);
        tail = tail.slice(cut);
        emit(release);
      }
    },
    /** End of reply: flush held text unless a risky claim sentence holds it. */
    finish() {
      const held = tail;
      tail = '';
      if (!held) return painted;
      const rs = riskyStart(held);
      if (rs >= 0) {
        if (rs > 0) emit(held.slice(0, rs));
      } else {
        emit(held);
      }
      return painted;
    },
  };
}
