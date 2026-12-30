/**
 * Independent exact-decimal payout policy calculator.
 *
 * The money brief specifies integer-cent arithmetic with round-half-up at
 * fee, tax and holdback. This module uses BigInt so tools can validate a
 * payouts.json before it lands on disk without sharing any rounding code
 * with the model's script or the finish checker's float-based parser.
 */

const DECIMAL_RE = /^(\d+)\.(\d{2})$/;

export function parsePayoutPolicy(prompt) {
  const text = String(prompt ?? '');
  const plans = {};
  const taxes = {};
  const rows = [];
  const seenRows = new Set();
  const duplicateRows = [];
  const addRow = (id, gross, country, plan) => {
    const key = String(id).toUpperCase();
    if (seenRows.has(key)) {
      duplicateRows.push({ id: key, gross: String(gross) });
      return;
    }
    seenRows.add(key);
    rows.push({ id: key, gross, country: String(country).toUpperCase(), plan: String(plan).toLowerCase() });
  };
  // Plan rates: tolerate a comma/semicolon/word change between fee and
  // holdback, with or without "bps", bullets or "platform".
  for (const m of text.matchAll(/\b(basic|pro|enterprise)\b[^\n]{0,60}?\bfee\s*[:=]?\s*(\d+)\s*(?:bps?)?\b[^\n]{0,60}?\bholdback\s*[:=]?\s*(\d+)\s*(?:bps?)?\b/gi)) {
    const key = m[1].toLowerCase();
    if (!plans[key]) plans[key] = { fee: BigInt(m[2]), hb: BigInt(m[3]) };
  }
  // Tax rates: bullet form "- US: 825 bps.", compact "US tax 825" and
  // comma/word variants all parse to the same bps table.
  for (const m of text.matchAll(/\b(US|DE|FR|GB|CA)\b\s*[:=]?\s*(?:tax(?:\s+rate)?\s*[:=]?\s*)?(\d+)\s*bps\b/gi)) {
    const key = m[1].toUpperCase();
    if (taxes[key] === undefined) taxes[key] = BigInt(m[2]);
  }
  for (const m of text.matchAll(/\b(US|DE|FR|GB|CA)\s+tax(?:\s+rate)?\s*[:=]?\s*(\d+)\b/gi)) {
    const key = m[1].toUpperCase();
    if (taxes[key] === undefined) taxes[key] = BigInt(m[2]);
  }
  // Row form with pipe/comma/semicolon separators and key[:=]value.
  for (const m of text.matchAll(/^\s*[-*]?\s*(C\d{3})\s*(?:\||,|;)\s*gross\s*[:=]\s*([\d.]+)\s*(?:\||,|;)\s*country\s*[:=]\s*([A-Za-z]{2})\s*(?:\||,|;)\s*plan\s*[:=]\s*(basic|pro|enterprise)\b/gim)) {
    addRow(m[1], m[2], m[3], m[4]);
  }
  // Compact inline form: "C001 gross=10.00 basic US".
  for (const m of text.matchAll(/\b(C\d{3})\s+[|,;]?\s*gross\s*[:=]\s*([\d.]+)\s+[|,;]?\s*(basic|pro|enterprise)\s+[|,;]?\s*(US|DE|FR|GB|CA)\b/gi)) {
    addRow(m[1], m[2], m[4], m[3]);
  }
  return { plans, taxes, rows, duplicateRows };
}

export function parseCents(value) {
  const m = DECIMAL_RE.exec(String(value ?? ''));
  if (!m) return null;
  return BigInt(m[1]) * 100n + BigInt(m[2]);
}

export function formatCents(cents) {
  const n = BigInt(cents);
  const sign = n < 0n ? '-' : '';
  const abs = n < 0n ? -n : n;
  return `${sign}${abs / 100n}.${String(abs % 100n).padStart(2, '0')}`;
}

/** round-half-up(N / D), signed: ties away from zero on both sides. */
export function roundHalfUp(N, D) {
  const n = BigInt(N), d = BigInt(D);
  if (d <= 0n) throw new Error('roundHalfUp needs a positive denominator');
  const neg = n < 0n;
  const abs = neg ? -n : n;
  const out = (2n * abs + d) / (2n * d);
  return neg ? -out : out;
}

const bpsPct = (bps) => {
  const n = BigInt(bps);
  return `${n / 100n}.${String(n % 100n).padStart(2, '0')}%`;
};

export function calculatePayouts(policy) {
  const { plans, taxes, rows } = policy ?? {};
  if (!rows?.length || !plans || !taxes) return null;
  const payouts = {};
  const seen = new Set();
  let total = 0n;
  for (const row of rows) {
    if (!row?.id || seen.has(row.id)) return null;
    seen.add(row.id);
    const plan = plans[row.plan];
    const taxBps = taxes[row.country];
    if (!plan || taxBps === undefined) return null;
    const gross = parseCents(row.gross);
    if (gross === null) return null;
    const label = `${row.id} (${row.plan}, ${row.country}, gross ${row.gross})`;
    if (plan.fee > 10000n || plan.hb > 10000n || taxBps > 10000n) {
      throw new Error(`Payout policy refused for ${label}: fee ${plan.fee} bps (${bpsPct(plan.fee)}), tax ${taxBps} bps (${bpsPct(taxBps)}), holdback ${plan.hb} bps (${bpsPct(plan.hb)}); no rate may be over 10000 bps (100%) because no payout may be negative.`);
    }
    const combined = plan.fee + taxBps;
    if (combined >= 10000n) {
      const why = combined === 10000n ? 'exactly 100%, leaving no payout' : 'over 100%';
      throw new Error(`Payout policy refused for ${label}: fee ${bpsPct(plan.fee)} + tax ${bpsPct(taxBps)} = ${bpsPct(combined)} (${plan.fee} + ${taxBps} = ${combined} out of 10000), ${why}; no payout was computed.`);
    }
    const fee = roundHalfUp(gross * plan.fee, 10000n);
    const tax = roundHalfUp(fee * taxBps, 10000n);
    const net = gross - fee - tax;
    if (net <= 0n) {
      throw new Error(`Payout policy refused for ${label}: fee ${plan.fee} bps (${bpsPct(plan.fee)}) + tax ${taxBps} bps (${bpsPct(taxBps)}) leaves net ${formatCents(net)}; a payout must be positive, no negative payout was computed.`);
    }
    const holdback = roundHalfUp(net * plan.hb, 10000n);
    const payout = net - holdback;
    if (payout <= 0n) {
      throw new Error(`Payout policy refused for ${label}: fee ${plan.fee} bps, tax ${taxBps} bps, holdback ${plan.hb} bps leaves payout ${formatCents(payout)}; a payout must be positive, no zero or negative payout was computed.`);
    }
    payouts[row.id] = formatCents(payout);
    total += payout;
  }
  if (total <= 0n) {
    throw new Error(`Payout policy refused: total payout ${formatCents(total)} is zero or negative; every payout must be positive.`);
  }
  return { payouts, total_payout: formatCents(total) };
}

export function validatePayoutPolicy(policy) {
  if (policy?.duplicateRows?.length) {
    const dup = policy.duplicateRows[0];
    return {
      ok: false,
      error: `Payout policy refused: duplicate case id ${dup.id} appears more than once in the policy (${policy.duplicateRows.length} duplicate row${policy.duplicateRows.length === 1 ? '' : 's'}); every case id must appear once so a dropped row cannot change the threshold total.`,
    };
  }
  try {
    const result = calculatePayouts(policy);
    return result && Object.keys(result.payouts).length >= 2
      ? { ok: true, result }
      : { ok: false, error: 'Payout policy refused: the policy needs at least two valid payout rows.' };
  } catch (err) {
    return { ok: false, error: err.message };
  }
}

function policyShape(prompt) {
  const policy = parsePayoutPolicy(prompt);
  return policy.rows.length && Object.keys(policy.plans).length && Object.keys(policy.taxes).length
    ? policy : null;
}

export function payoutPolicyRefusal(prompt) {
  const policy = policyShape(prompt);
  if (!policy) return null;
  const check = validatePayoutPolicy(policy);
  return check.ok ? null : check.error;
}

export function expectedPayoutsFromPrompt(prompt) {
  const policy = policyShape(prompt);
  if (!policy || policy.duplicateRows?.length) return null;
  try {
    const result = calculatePayouts(policy);
    return result && Object.keys(result.payouts).length >= 2 ? result : null;
  } catch {
    return null;
  }
}

function shortList(items, limit = 5) {
  const head = items.slice(0, limit).join(', ');
  return items.length > limit ? `${head}, …` : head;
}

/**
 * Validate payouts.json content against the prompt's exact policy.
 * Returns { applicable: false } when the prompt has no parser-recognised policy.
 */
export function checkPayoutsContent(prompt, content) {
  const policy = parsePayoutPolicy(prompt);
  if (policy.duplicateRows?.length) {
    const ids = [...new Set(policy.duplicateRows.map((d) => d.id))].join(', ');
    return {
      applicable: true,
      ok: false,
      expected: null,
      issues: [{
        code: 'payouts-duplicate-case',
        file: 'payouts.json',
        message: `payouts.json cannot pass: the payout policy repeats case id ${ids} (${policy.duplicateRows.length} duplicate row${policy.duplicateRows.length === 1 ? '' : 's'}); each case id must appear once so a dropped row cannot change the threshold total`,
      }],
    };
  }
  const refusal = payoutPolicyRefusal(prompt);
  if (refusal) {
    return { applicable: true, ok: false, expected: null, issues: [{ code: 'payout-policy-refused', file: 'payouts.json', message: refusal }] };
  }
  const expected = expectedPayoutsFromPrompt(prompt);
  if (!expected) return { applicable: false, ok: true, expected: null, issues: [] };
  const issues = [];
  const wantIds = Object.keys(expected.payouts);
  const file = 'payouts.json';
  let parsed;
  try {
    parsed = typeof content === 'string' ? JSON.parse(content) : content;
  } catch (err) {
    issues.push({
      code: 'json-invalid', file,
      message: `${file} is not valid JSON (${String(err?.message ?? err).slice(0, 120)})`,
    });
    return { applicable: true, ok: false, expected, issues };
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    issues.push({ code: 'wrong-shape', file, message: `${file} must be a JSON object with payouts and total_payout` });
    return { applicable: true, ok: false, expected, issues };
  }
  const gotKeys = Object.keys(parsed);
  const wantKeys = ['payouts', 'total_payout'];
  if (gotKeys.length !== wantKeys.length || !wantKeys.every((k) => Object.hasOwn(parsed, k))) {
    issues.push({
      code: 'wrong-field-name', file,
      message: `${file} top-level keys are [${gotKeys.join(', ')}], but the policy requires exactly [payouts, total_payout]`,
    });
  }
  const payouts = parsed.payouts;
  if (!payouts || typeof payouts !== 'object' || Array.isArray(payouts)) {
    issues.push({ code: 'wrong-shape', file, message: `${file} payouts must be an object mapping each case id to a two-decimal string` });
  } else {
    const present = Object.keys(payouts);
    const missing = wantIds.filter((id) => !Object.hasOwn(payouts, id));
    const extra = present.filter((id) => !Object.hasOwn(expected.payouts, id));
    if (missing.length) {
      issues.push({
        code: 'missing-record-ids', file,
        message: `${file} is missing ${missing.length} of ${wantIds.length} case ids (${shortList(missing)})`,
      });
    }
    if (extra.length) {
      issues.push({
        code: 'extra-record-ids', file,
        message: `${file} has ${extra.length} extra case id(s) (${shortList(extra)})`,
      });
    }
    const negative = wantIds.filter((id) => Object.hasOwn(payouts, id) &&
      (typeof payouts[id] === 'number' ? payouts[id] < 0 : /^-\d/.test(String(payouts[id] ?? '').trim())));
    if (negative.length) {
      issues.push({
        code: 'negative-payout', file,
        message: `${file} has ${negative.length} negative payout(s) (first ${negative[0]}: ${JSON.stringify(payouts[negative[0]])}); a payout is never negative`,
      });
    }
    if (wantIds.length && wantIds.every((id) => Object.hasOwn(payouts, id)) &&
        wantIds.every((id) => Number(payouts[id]) === 0)) {
      issues.push({ code: 'zero-sum-payout', file, message: `${file} payouts sum to zero; every payout must be positive` });
    }
    const badFormat = wantIds.filter((id) => Object.hasOwn(payouts, id) &&
      !(typeof payouts[id] === 'string' && /^\d+\.\d{2}$/.test(payouts[id])));
    if (badFormat.length) {
      issues.push({
        code: 'bad-money-format', file,
        message: `${file} has ${badFormat.length} value(s) that are not two-decimal strings (first ${badFormat[0]}: ${JSON.stringify(payouts[badFormat[0]])})`,
      });
    }
    const mismatched = wantIds.filter((id) => payouts[id] !== expected.payouts[id]);
    if (mismatched.length) {
      const first = mismatched[0];
      const got = JSON.stringify(payouts[first]);
      const want = JSON.stringify(expected.payouts[first]);
      issues.push({
        code: 'payouts-mismatch', file,
        message: `${file} has ${mismatched.length} payout value(s) that differ from the exact policy (first ${first}: got ${got}, want ${want}); expected total_payout ${expected.total_payout}`,
        id: first, got: payouts[first], want: expected.payouts[first],
      });
    }
    if (parsed.total_payout !== expected.total_payout) {
      issues.push({
        code: 'total-mismatch', file,
        message: `${file} total_payout got ${JSON.stringify(parsed.total_payout)}, want ${JSON.stringify(expected.total_payout)}`,
        got: parsed.total_payout, want: expected.total_payout,
      });
    }
  }
  return { applicable: true, ok: issues.length === 0, expected, issues };
}

export function payoutGuardMessage(check, { action = 'rejected before write' } = {}) {
  const first = check?.issues?.find((i) => i.code === 'payouts-mismatch' || i.code === 'total-mismatch') || check?.issues?.[0];
  if (!first) return '';
  const rest = check.issues.length > 1 ? ` (+${check.issues.length - 1} more policy issue${check.issues.length > 2 ? 's' : ''})` : '';
  return `Error: payouts.json ${action}: ${first.message}${rest}. No wrong file was accepted or kept. Fix payout.mjs using integer cents and round-half-up at fee, tax and holdback, then write payouts.json again.`;
}
