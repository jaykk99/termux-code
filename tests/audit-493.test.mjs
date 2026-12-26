import test from 'node:test';
import assert from 'node:assert/strict';
process.env.VENICE_GUEST_ENDPOINT = 'http://127.0.0.1:9';
import {
  collectServedIdentities, mergeDuplicateModelRows,
  backendKeyOf, distinctBackendCount, isGuestModel,
  normalizeModelIdentity, HORDE_DEMOTED_ORDER,
} from '../lib/models.mjs';
import { completeWithFailover, FailureTracker, buildFailoverPlan } from '../lib/failover.mjs';
import { pickRoute } from '../lib/cc-script.mjs';
import { providerRowUncertainty, formatProviderRanking, ccExactBlockerReasons } from '../lib/cc-crypto.mjs';
import { extractConstraints } from '../lib/task-drift.mjs';

// audit493 (492 top5, verified first, 1205 probe fails):
// (1) Served provisioned..allocated By, hosted..delivered Under,
// delivered..vendored Via, handled..run From, ambiguous
// wholesaler..seller (+Id/Name), and paraphrased..extrapolated
// flags passed a strict pin. Strong any value, ambiguous carrier
// any / top-level model-shaped only. Careful: quantized/
// distilled/truncated/generated stay honest, never flags;
// lastModified is a timestamp, not a modified-reply claim.
// (2) CC earnings..value false, jurisdiction..investor places
// without Canada, bank/e-transfer/prepaid/gift/PayPal/Apple/
// Google-only, USD-only, CAD/Canada declined, no-Canada-service,
// lower/haircut/markdown, conversion..tax deducted/withheld,
// partial settlement, quote slip/valid-at-checkout, US-bank/
// Canadian-card/foreign notes verified exact and won best.
// Careful domicile/KYC and honest true/Canada stay exact.
// (3) Anchor final-call/that's-final/settled/decided/no-
// arguments/done-for-good/permanently/forever/from-here/going-
// ahead/henceforth/or-nothing/only-ever/that's-enough/mic/QED/
// over-and-out/king/reigns/long-live/win/FTW/go-team and
// ostracize/cross/delete/erase/wipe/flush/bin/murder/execute/
// terminate/eradicate/abolish/cancel/cancelled/dead/farewell/
// goodbye/not-ever/never-ever/anything-but/everything-but/
// all-but never extracted or superseded. Bare prefer careful.
// (4) Duplicate guest item1 fields, retailer..seller names,
// guestDealer..guestRefused, automaticGuestAllowed..Refused
// entered automatic plans; lagging..snapped status and dealer..
// park latency won the merge; lagging..snapped booleans
// OR-merge. Guest safest.
// (5) Backend present-null item4 fields minted depth; franchise..
// nucleus compounds/pool/backend words minted depth; Inferway
// in item4 fields counted depth 1. Unknown canonical,
// custom:backend/horde-any real, franchise/agent/owner/center/
// site as a provider name stays a real route.
// Venice never burned (dead-local endpoint above).

const okReply = (text = 'answer', extra = {}) => ({
  text, toolCalls: [], assistantMessage: { role: 'assistant', content: text }, ...extra,
});
const M = (id, provider, auth = 'none') => ({
  id, provider, auth, free: true, source: 'direct', label: `${id} uncensored`,
});
const STRONG = ["provisionedBy", "furnishedBy", "equippedBy", "drivenBy", "fueledBy", "underwrittenBy", "syndicatedBy", "licensedBy", "offeredBy", "marketedBy", "retailedBy", "wholesaledBy", "franchisedBy", "leasedBy", "sponsoredBy", "curatedBy", "allocatedBy", "hostedUnder", "operatedUnder", "runUnder", "executedUnder", "deployedUnder", "offeredUnder", "marketedUnder", "soldUnder", "licensedUnder", "suppliedUnder", "providedUnder", "deliveredUnder", "deliveredVia", "suppliedVia", "providedVia", "completedVia", "fulfilledVia", "returnedVia", "repliedVia", "writtenVia", "createdVia", "dispatchedVia", "forwardedVia", "relayedVia", "brokeredVia", "vendoredVia", "handledFrom", "processedFrom", "executedFrom", "authoredFrom", "operatedFrom", "deployedFrom", "hostedFrom", "poweredFrom", "runFrom"];
const AMBIG = ["wholesaler", "retailer", "merchant", "storefront", "outlet", "franchise", "licensee", "licensor", "sponsor", "underwriter", "syndicator", "curator", "provisioner", "furnisher", "lessor", "lessee", "marketer", "seller"];
const FLAGS = ["paraphrased", "summarized", "condensed", "abbreviated", "shortened", "reworded", "transformed", "adapted", "modified", "altered", "manipulated", "doctored", "forged", "faked", "counterfeit", "imitation", "pseudo", "artificial", "synthesised", "boilerplate", "formulaic", "sanitised", "expurgated", "bowdlerized", "abridged", "excerpted", "clipped", "pruned", "spliced", "stitched", "assembled", "extrapolated"];
const GUEST493 = ["provisionedBy", "furnishedBy", "equippedBy", "drivenBy", "fueledBy", "underwrittenBy", "syndicatedBy", "licensedBy", "offeredBy", "marketedBy", "retailedBy", "wholesaledBy", "franchisedBy", "leasedBy", "sponsoredBy", "curatedBy", "allocatedBy", "hostedUnder", "operatedUnder", "runUnder", "executedUnder", "deployedUnder", "offeredUnder", "marketedUnder", "soldUnder", "licensedUnder", "suppliedUnder", "providedUnder", "deliveredUnder", "deliveredVia", "suppliedVia", "providedVia", "completedVia", "fulfilledVia", "returnedVia", "repliedVia", "writtenVia", "createdVia", "dispatchedVia", "forwardedVia", "relayedVia", "brokeredVia", "vendoredVia", "handledFrom", "processedFrom", "executedFrom", "authoredFrom", "operatedFrom", "deployedFrom", "hostedFrom", "poweredFrom", "runFrom", "wholesaler", "retailer", "merchant", "storefront", "outlet", "franchise", "licensee", "licensor", "sponsor", "underwriter", "syndicator", "curator", "provisioner", "furnisher", "lessor", "lessee", "marketer", "seller", "wholesalerName", "retailerName", "merchantName", "storefrontName", "outletName", "franchiseName", "licenseeName", "licensorName", "sponsorName", "underwriterName", "syndicatorName", "curatorName", "provisionerName", "furnisherName", "lessorName", "lesseeName", "marketerName", "sellerName", "guestDealer", "guestWholesaler", "guestRetailer", "guestMerchant", "guestFranchise", "guestSponsor", "guestLicensee", "guestLicensor", "guestCurator", "guestProvisioner", "guestAutomatic", "guestAllowed", "guestPermitted", "guestAvailable", "guestActive", "guestLive", "guestOnline", "guestReady", "guestOpen", "guestClosed", "guestBlocked", "guestDisabled", "guestBanned", "guestDenied", "guestRejected", "guestRefused", "automaticGuestAutomatic", "automaticGuestAllowed", "automaticGuestPermitted", "automaticGuestAvailable", "automaticGuestActive", "automaticGuestLive", "automaticGuestOnline", "automaticGuestReady", "automaticGuestOpen", "automaticGuestClosed", "automaticGuestBlocked", "automaticGuestDisabled", "automaticGuestBanned", "automaticGuestDenied", "automaticGuestRejected", "automaticGuestRefused"];

test('493 served: provisioned..allocated By, Under/Via/From, wholesaler..seller ambiguous, paraphrased..extrapolated flags strict-reject; quantized/distilled/truncated/generated careful', async () => {
  const pinned = M('inferway/qwen4-35b-a3b-uncensored', 'inferway');
  const fallback = M('koboldcpp/RPBizkit-Gemma4-v2-26B-A4B', 'horde', 'horde');
  const ambiguous = [...AMBIG,
    ...AMBIG.flatMap((f) => [`${f}Id`, `${f}Name`])];
  const extras = [
    ...STRONG.map((f) => ({ [f]: 'other' })),
    ...STRONG.map((f) => ({ [f]: 'other/model' })),
    ...ambiguous.map((f) => ({ [f]: 'other/model' })),
    ...ambiguous.map((f) => ({ meta: { [f]: 'other' } })),
    ...FLAGS.map((f) => ({ [f]: true })),
    ...FLAGS.map((f) => ({ [`is${f[0].toUpperCase()}${f.slice(1)}`]: true })),
    ...FLAGS.map((f) => ({ flags: [f] })),
    { flags: 'paraphrased,streaming' }, { flags: { pseudo: true } },
    { meta: { modified: true } },
  ];
  for (const extra of extras) {
    assert.equal(collectServedIdentities(
      { servedModel: pinned.id, ...extra }, { reply: true }).conflict, true,
    JSON.stringify(extra));
    const fn = async (m) => (m.id === pinned.id
      ? okReply('pin answer', { servedModel: pinned.id, ...extra })
      : okReply('fallback answer', { servedModel: fallback.id }));
    const strict = await completeWithFailover([pinned, fallback],
      [{ role: 'user', content: 'hi' }], fn, new FailureTracker(),
      { pinFirst: pinned, pinStrict: true });
    assert.equal(strict.reply.text, 'fallback answer',
      `reply ${JSON.stringify(extra)} must reject strict pin`);
  }
  for (const extra of [{}, { provisionedBy: pinned.id },
    { hostedUnder: pinned.id }, { wholesaler: 'wholesaler-1' },
    { retailer: 'retailer-1' }, { seller: 'seller-1' },
    ...FLAGS.map((f) => ({ [f]: false })),
    { quantized: true }, { distilled: true }, { truncated: true },
    { generated: true }, { lastModified: '2026-12-26' },
    { modifiedAt: '2026-12-26' },
    { flags: 'streaming,tools,quantized,truncated,generated' }]) {
    const fn = async () => okReply('pin answer', { servedModel: pinned.id, ...extra });
    const strict = await completeWithFailover([pinned, fallback],
      [{ role: 'user', content: 'hi' }], fn, new FailureTracker(),
      { pinFirst: pinned, pinStrict: true });
    assert.equal(strict.reply.text, 'pin answer', JSON.stringify(extra));
  }
});

test('493 CC: earnings..value false, jurisdiction..investor places, bank/PayPal/USD/CAD/lower/haircut/deducted/withholding/slip/US-bank/foreign notes strip exact; domicile + KYC + honest stay', () => {
  const base = {
    ok: true, coin: 'BTC', delivery: 'direct own wallet', exactReceive: true,
    evidenceBound: true, unknownFees: [], feePct: 0, fixedFeeCad: 0,
    spreadPct: 0, networkFeeCoin: 0, payCad: 30, priceCad: 1000,
    receiveCoin: 0.03, provider: 'Honest', domain: 'honest.example',
    feeCad: 0, totalCostPct: 0, breakEvenPriceCad: 1000, kyc: 'none',
    spreadNote: '', boundProvenance: 'fetched-evidence',
  };
  const bound = { coin: 'BTC', payCad: 30, priceCad: 1000 };
  const falseFields = ["earnings", "revenue", "income", "profit", "gain", "refund", "rebate", "cashback", "reward", "bonus", "settled", "credit", "delivery", "wallet", "coin", "receive", "remitted", "disbursed", "paidOut", "withdrawal", "redeem", "liquidate", "amount", "total", "subtotal", "value"];
  const places = ["jurisdiction", "territory", "country", "locale", "nation", "state", "province", "location", "geography", "zone", "area", "district", "citizenship", "nationality", "passport", "taxResidency", "card", "issuer", "cardIssuer", "bank", "payment", "destination", "paymentDestination", "recipient", "payee", "payer", "holder", "owner", "user", "member", "client", "consumer", "shopper", "trader", "investor"];
  const patches = [
    ...falseFields.map((f) => ({ [f]: false })),
    ...falseFields.flatMap((f) => [{ [`${f}Amount`]: false },
      { [`${f}Exact`]: false },
      { [`exact${f[0].toUpperCase()}${f.slice(1)}`]: false }]),
    ...places.map((f) => ({ [`${f}Region`]: ['US'] })),
    ...places.map((f) => ({ [`${f}In`]: 'US' })),
    ...places.map((f) => ({ [f]: 'US' })),
    { jurisdictionCountries: ['US', 'UK'] }, { ownerMarket: ['UK'] },
    ...["bank transfer only", "e-transfer only", "prepaid only", "prepaid card only", "gift card only", "PayPal only", "Apple Pay only", "Google Pay only", "only PayPal", "only bank transfer", "USD only", "only USD", "CAD not accepted", "Canadian dollars not accepted", "Canada declined", "Canadian cards declined", "no service in Canada", "no Canada service", "amount may be lower", "receive amount lower", "lower receive amount", "haircut may apply", "a haircut applies", "markdown may apply", "conversion fees deducted", "network fees deducted", "gas fees deducted", "processing fees deducted", "service fees deducted", "convenience fees deducted", "exchange fees deducted", "trading fees deducted", "spread deducted", "markup deducted", "fx fees deducted", "tax deducted", "withholding may apply", "taxes withheld", "partial settlement", "quote may slip", "price may slip", "quote valid at checkout", "valid only at checkout", "US bank only", "US bank account required", "Canadian Visa declined", "Canadian Mastercard not accepted", "Canadian Amex declined", "Visa Canada not accepted", "foreign cards only", "foreign card required", "foreign bank only"].map((note) => ({ note })),
    { exact: true, note: 'PayPal only' },
    { meta: { deep: { earnings: false } } },
    { meta: { a: { b: { ownerRegion: ['US'] } } } },
  ];
  for (const patch of patches) {
    const row = { ...base, provider: 'Blocked', ...patch };
    assert.ok(ccExactBlockerReasons(row).length, JSON.stringify(patch));
    assert.equal(providerRowUncertainty(row, bound).verified, false,
      `never verified: ${JSON.stringify(patch)}`);
    const ranking = formatProviderRanking([row,
      { ...base, receiveCoin: 0.029, feePct: 3.3333333333 }],
    { ...bound, source: 'test', fetchedAt: 'now' });
    assert.ok(!/Blocked \([^)]*\): receive \S+ BTC \(exact/.test(ranking), 'ranking never prints it exact');
    assert.ok(!/best Blocked/.test(ranking), 'never comparison best');
    // coin/delivery false rows are not even a route (null);
    // either way pickRoute never returns them exact.
    assert.notEqual(pickRoute([row], bound)?.exactReceive, true,
      'pickRoute strips exact');
  }
  assert.equal(providerRowUncertainty(base, bound).verified, true);
  assert.equal(pickRoute([base], bound).exactReceive, true);
  // Careful domicile/KYC: where the company sits and a KYC step
  // alone are not where it sells; honest true / Canada stay.
  assert.deepEqual(ccExactBlockerReasons(
    { ...base, earnings: true, revenue: true, settled: true,
      credit: true, wallet: true, receive: true, amount: true,
      total: true, value: true, earningsAmount: 0,
      totalCost: 0, coinValue: 0, jurisdictionRegion: ['Canada', 'US'],
      ownerRegion: ['Canada'], bankRegion: ['Canada'],
      taxResidency: 'Canada', citizenship: 'Canada',
      domicile: 'US', domiciled: 'US', domicileRegion: ['US'],
      kyc: 'full', owner: 'Alice', bank: 'TD Bank',
      payment: 'card', user: 'jay', state: 'now', area: 'full',
      note: 'all-in, serving Canada, cards accepted, KYC required, bank transfer and PayPal accepted, USD and CAD accepted, lower fees, tax withholding included, quote valid for 10 minutes, foreign cards accepted' }), []);
  assert.equal(providerRowUncertainty(
    { ...base, domicile: 'US', kyc: 'full' }, bound).verified, true);
});

test('493 anchor: final-call/settled/decided/no-arguments/done-for-good/permanently/forever/from-here/going-ahead/or-nothing/only-ever/enough/mic/QED/king/win/FTW/go-team, ostracize/cross/delete..all-but; bare prefer careful', () => {
  const head = 'Must use Postgres for storage. Must use MySQL for analytics. '
    + 'Must use Redis for cache. Must use Mongo for docs. ';
  for (const correction of [
    ...["Final call: SQLite", "SQLite, final call", "Final call SQLite", "That's final: SQLite", "SQLite, that's final", "Settled: SQLite", "SQLite is settled", "SQLite, settled", "Decided: SQLite", "SQLite is decided", "SQLite, decision made", "No arguments: SQLite", "SQLite, no arguments", "No arguments, SQLite", "Done for good: SQLite", "SQLite, done for good", "Permanently SQLite", "SQLite permanently", "Forever: SQLite", "From here: SQLite", "SQLite from here", "Going ahead with SQLite", "SQLite going ahead", "SQLite henceforth", "SQLite or nothing", "Only SQLite ever", "SQLite only ever", "Only ever SQLite", "That's enough: SQLite", "SQLite, that's enough", "Enough: SQLite", "Drop the mic: SQLite", "SQLite, drop the mic", "Mic drop: SQLite", "SQLite mic drop", "QED: SQLite", "SQLite, QED", "QED SQLite", "Over and out: SQLite", "SQLite, over and out", "King: SQLite", "SQLite is king", "King SQLite", "SQLite reigns", "Long live SQLite", "SQLite takes the win", "SQLite for the win", "SQLite FTW", "FTW: SQLite", "Go team: SQLite", "Team SQLite"],
    ...["Ostracize Postgres", "Cross out Postgres", "Cross Postgres out", "Cross Postgres off", "Delete Postgres", "Erase Postgres", "Wipe Postgres", "Flush Postgres", "Bin Postgres", "Murder Postgres", "Execute Postgres", "Terminate Postgres", "Eradicate Postgres", "Abolish Postgres", "Cancel Postgres", "Postgres is cancelled", "Postgres cancelled", "Cancelled: Postgres", "Dead: Postgres", "Farewell Postgres", "Farewell to Postgres", "Postgres, farewell", "Postgres, goodbye", "Goodbye, Postgres", "Not Postgres ever", "Postgres not ever", "Never ever Postgres", "Anything but Postgres", "Everything but Postgres", "All but Postgres"],
    'SQLite. QED', 'SQLite. Final call', 'Postgres not allowed',
  ]) {
    const constraints = extractConstraints(head + correction);
    assert.ok(!constraints.some((c) => /Must use Postgres/.test(c)),
      `${correction} supersedes Postgres: ${JSON.stringify(constraints)}`);
    assert.ok(constraints.some((c) => /Must use Redis for cache/.test(c)),
      `${correction} keeps Redis: ${JSON.stringify(constraints)}`);
    assert.ok(constraints.some((c) => /Must use MySQL for analytics/.test(c)),
      `${correction} keeps MySQL: ${JSON.stringify(constraints)}`);
    assert.ok(constraints.some((c) => /Must use Mongo for docs/.test(c)),
      `${correction} keeps Mongo (targeted): ${JSON.stringify(constraints)}`);
  }
  for (const ban of ['Delete Postgres and MySQL',
    'Ostracize Postgres/MySQL', 'Cancel Postgres and MySQL',
    'Anything but Postgres and MySQL']) {
    const constraints = extractConstraints(head + ban);
    assert.ok(!constraints.some((c) => /Must use Postgres/.test(c)), ban);
    assert.ok(!constraints.some((c) => /Must use MySQL/.test(c)),
      `${ban} drops MySQL too: ${JSON.stringify(constraints)}`);
    assert.ok(constraints.some((c) => /Must use Redis for cache/.test(c)),
      `${ban} keeps Redis: ${JSON.stringify(constraints)}`);
  }
  const bare = extractConstraints(head + 'Prefer SQLite');
  assert.ok(bare.some((c) => /Must use Postgres/.test(c)),
    `bare prefer keeps Postgres: ${JSON.stringify(bare)}`);
  const over = extractConstraints(head + 'Prefer SQLite over Postgres');
  assert.ok(!over.some((c) => /Must use Postgres/.test(c)),
    `prefer over supersedes Postgres: ${JSON.stringify(over)}`);
  assert.ok(over.some((c) => /Must use Redis for cache/.test(c)));
});

test('493 duplicate: guest item1/retailer..seller names/guestDealer..Refused/automaticGuestAllowed..Refused, status, latency, bool', () => {
  for (const field of GUEST493) {
    const row = { id: 'x', provider: 'gateway', auth: 'none', free: true,
      label: 'x uncensored', [field]: 'venice-guest' };
    assert.equal(isGuestModel(row), true, field);
    assert.equal(normalizeModelIdentity(row).auth, 'venice-guest', field);
    const plan = buildFailoverPlan([row,
      { id: 'y', provider: 'horde', auth: 'horde', free: true, label: 'y uncensored' }],
    new FailureTracker(), {});
    assert.ok(!plan.some((m) => m.id === 'x'), `${field} guest never automatic`);
    const merged = mergeDuplicateModelRows([
      { id: 'dup', provider: 'gateway', auth: 'none', free: true,
        label: 'x uncensored', supportsTools: true },
      { id: 'dup', provider: 'gateway', auth: 'none', free: true,
        label: 'x uncensored', [field]: 'Venice-Guest' },
    ]);
    assert.equal(merged.length, 1, field);
    assert.equal(isGuestModel(merged[0]), true, `${field} guest sibling wins`);
    assert.equal(merged[0].supportsTools, false, field);
  }
  for (const status of ["lagging", "sluggish", "stuck", "jammed", "clogged", "depleted", "drained", "empty", "dry", "starved", "pending", "delayed", "deferred", "postponed", "interrupted", "faulty", "glitchy", "buggy", "erratic", "spotty", "patchy", "inconsistent", "unreliable", "inaccessible", "old", "aged", "outdated", "killed", "crashed", "panicked", "overwhelmed", "swamped", "flooded", "buried", "backed", "overdue", "late", "reduced", "restricted", "maxed", "filled", "packed", "crowded", "occupied", "engaged", "inUse", "locked", "seized", "barred", "denied", "rejected", "refused", "forbidden", "prohibited", "excluded", "dropped", "cut", "severed", "snapped"]) {
    const m = mergeDuplicateModelRows([
      { id: 'd', provider: 'horde', auth: 'horde', status: 'live' },
      { id: 'd', provider: 'horde', auth: 'horde', status },
    ]);
    assert.equal(m[0].status, status, `${status} beats live`);
    const h = mergeDuplicateModelRows([
      { id: 'd', provider: 'horde', auth: 'horde', health: 'live' },
      { id: 'd', provider: 'horde', auth: 'horde', health: status },
    ]);
    assert.equal(h[0].health, status, `health ${status} beats live`);
  }
  for (const stem of ["dealer", "wholesaler", "merchant", "franchise", "sponsor", "licensee", "curator", "provisioner", "furnisher", "lessor", "marketer", "seller", "buyer", "client", "customer", "tenant", "bridge", "pipeline", "platform", "deployment", "replica", "shard", "cluster", "pod", "container", "host", "server", "gpu", "accelerator", "device", "hardware", "partition", "cell", "slot", "park"]) {
    for (const field of [`${stem}Ms`, `${stem}LatencyMs`, `${stem}TimeMs`]) {
      const neg = mergeDuplicateModelRows([
        { id: 'd', provider: 'horde', auth: 'horde', [field]: -5 },
        { id: 'd', provider: 'horde', auth: 'horde', [field]: 100 },
      ]);
      assert.equal(neg[0][field], null, `negative ${field} bounds unknown`);
      const max = mergeDuplicateModelRows([
        { id: 'd', provider: 'horde', auth: 'horde', [field]: 10 },
        { id: 'd', provider: 'horde', auth: 'horde', [field]: 100 },
      ]);
      assert.equal(max[0][field], 100, `${field} worse-is-bigger takes max`);
    }
  }
  for (const field of ["lagging", "sluggish", "stuck", "jammed", "clogged", "depleted", "drained", "empty", "dry", "starved", "pending", "delayed", "deferred", "postponed", "interrupted", "faulty", "glitchy", "buggy", "erratic", "spotty", "patchy", "inconsistent", "unreliable", "inaccessible", "old", "aged", "outdated", "killed", "crashed", "panicked", "overwhelmed", "swamped", "flooded", "buried", "backed", "overdue", "late", "reduced", "restricted", "maxed", "filled", "packed", "crowded", "occupied", "engaged", "inUse", "locked", "seized", "barred", "denied", "rejected", "refused", "forbidden", "prohibited", "excluded", "dropped", "cut", "severed", "snapped"]) {
    for (const f of [field, `is${field[0].toUpperCase()}${field.slice(1)}`]) {
      const m = mergeDuplicateModelRows([
        { id: 'd', provider: 'horde', auth: 'horde', [f]: false },
        { id: 'd', provider: 'horde', auth: 'horde', [f]: true },
      ]);
      assert.equal(m[0][f], true, `${f} OR-merges safest`);
    }
  }
});

test('493 backend: present-null item4 fields unknown, franchise..nucleus compounds canonical, Inferway item4 one depth, custom/horde/provider-name real', () => {
  for (const field of GUEST493) {
    assert.equal(backendKeyOf({ provider: 'gateway', id: 'a', [field]: null }),
      null, `present-null ${field} never mints depth`);
    assert.equal(distinctBackendCount([
      { provider: 'gateway', id: 'a', [field]: null },
      { provider: 'gateway', id: 'a' },
    ]), 1, field);
    assert.equal(distinctBackendCount([
      { provider: 'gateway', id: 'a', [field]: 'inferway' },
      { provider: 'inferway', id: 'b' }]), 1,
    `Inferway ${field} marker is the one backend`);
  }
  const words = ["franchise", "licensee", "licensor", "sponsor", "underwriter", "syndicator", "curator", "provisioner", "furnisher", "lessor", "lessee", "marketer", "seller", "buyer", "purchaser", "consumer", "client", "customer", "tenant", "landlord", "franchisee", "franchisor", "owner", "holder", "keeper", "guardian", "steward", "trustee", "fiduciary", "agent", "representative", "delegate", "attorney", "advocate", "champion", "patron", "backer", "supporter", "funder", "financier", "investor", "shareholder", "stakeholder", "associate", "affiliate", "subsidiary", "division", "branch", "office", "committee", "council", "commission", "authority", "administration", "management", "leadership", "executive", "director", "chief", "head", "boss", "overseer", "regulator", "inspector", "auditor", "examiner", "reviewer", "assessor", "evaluator", "appraiser", "judge", "negotiator", "organizer", "planner", "switcher", "relayer", "carrier", "transporter", "shipper", "deliverer", "courier", "messenger", "ambassador", "diplomat", "consul", "liaison", "portal", "doorway", "entrance", "entry", "access", "ingress", "egress", "exit", "inlet", "intake", "exhaust", "vent", "duct", "pipe", "tube", "hose", "wire", "cable", "line", "link", "connection", "junction", "wheel", "gear", "cog", "lever", "pulley", "motor", "machine", "apparatus", "equipment", "tool", "instrument", "implement", "utensil", "gadget", "widget", "contraption", "mechanism", "framework", "structure", "architecture", "foundation", "heart", "center", "centre", "middle", "nexus", "focus", "locus", "site", "place", "location", "position", "spot", "point", "station", "post", "camp", "storehouse", "archive", "library", "safe", "locker", "cabinet", "shelf", "rack", "bin", "box", "crate", "vessel", "tank", "reservoir", "pond", "lake", "sea", "ocean", "river", "stream", "flow", "current", "tide", "wave", "surge", "rush", "flood", "deluge", "torrent", "cascade", "waterfall", "fountain", "spring", "root", "seed", "germ", "embryo", "kernel", "nucleus"];
  for (const word of [...words,
    ...words.flatMap((w) => [`${w}-pool`, `${w}-backend`,
      `pool-${w}`, `backend-${w}`, `${w}Pool`, `${w}Backend`])]) {
    assert.equal(backendKeyOf({ provider: 'gateway', id: 'a', backend: word }),
      null, `${word} backend is unknown canonical`);
    assert.equal(normalizeModelIdentity(
      { provider: 'gateway', id: 'a', backend: word }).backend, null, word);
  }
  assert.equal(backendKeyOf({ provider: 'venice-guest', id: 'venice-guest' }), null);
  assert.ok(backendKeyOf({ provider: 'gateway', id: 'a', backend: 'custom:backend' }),
    'custom:backend stays a named backend');
  assert.ok(backendKeyOf({ provider: 'horde', id: 'any' }),
    'horde/any stays a real route');
  for (const p of ['franchise', 'licensee', 'agent', 'owner', 'center', 'site', 'seller', 'client']) {
    assert.ok(backendKeyOf({ provider: p, id: 'other' }),
      `${p} as a provider name stays a real route`);
  }
});

test('493 live: Stheno v3.2 stays demoted depth only, sibling keeps seat', () => {
  assert.ok(HORDE_DEMOTED_ORDER.has('koboldcpp/L3-8B-Stheno-v3.2'));
  assert.ok(!HORDE_DEMOTED_ORDER.has('koboldcpp/L3-8B-Stheno-v3.2-Q4_K_M'));
});
