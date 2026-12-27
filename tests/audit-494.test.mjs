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

// audit494 STRUCTURAL generic patterns, not lexicon treadmill.
// Novel stems/shapes (zorp/wobble/custodian/annihilate...) plus
// audit493 listed bypasses as regression samples:
// (1) Served generic *By/*Under/*Via/*From/*Through/*To/*With
// strong suffixes, guest*/automaticGuest* prefixes, any unknown
// key ambiguous (carrier any / top model-shaped), any unknown
// true boolean/flag word conflict. Careful quantized/distilled/
// truncated/generated, lastModified/timestamps, bare worker/pod/
// host, endpoint URLs, descriptive text stay honest.
// (2) CC any false noun, any place-like value without Canada,
// generic note grammar (only/declined/deducted/may-apply/plus/
// extra/subject-to/Canada-negative/foreign/US/amount-may-move).
// Careful domicile/KYC/honest Canada/CAD/credit-card/accepted/
// included/net-after stay exact.
// (3) Anchor final/ban grammar generic by shape+class+context:
// leading/trailing/colon/is-phrase/verb+thing/thing+verb/
// phrasal/comparison/anything-but/no-never-ever/sentence-final.
// Bare prefer non-final, prefer-over targeted, task/descriptive/
// maybe/example non-final, affirm earlier thing no collateral.
// (4) Duplicate guest*/automaticGuest* prefixes, any-field guest
// marker, unknown status/health worst, unknown bool OR-merge
// (capability AND), any *Ms/*TimeMs/*Latency latency max/neg-null.
// (5) Backend present-null any identity-ish/unknown field,
// unknown-word compounds, Inferway any field one depth,
// custom:backend + horde/any + provider-name real.
// Venice never burned (dead-local endpoint above).

const okReply = (text = 'answer', extra = {}) => ({
  text, toolCalls: [], assistantMessage: { role: 'assistant', content: text }, ...extra,
});
const M = (id, provider, auth = 'none') => ({
  id, provider, auth, free: true, source: 'direct', label: `${id} uncensored`,
});

test('494 served: generic suffix/prefix/unknown-key/unknown-flag strict-reject; careful + proven honest', async () => {
  const pinned = M('inferway/qwen4-35b-a3b-uncensored', 'inferway');
  const fallback = M('koboldcpp/RPBizkit-Gemma4-v2-26B-A4B', 'horde', 'horde');
  const extras = [
    // novel strong suffix stems + 493 samples
    ...['zorpBy', 'wobbledBy', 'zorpUnder', 'zorpVia', 'zorpFrom',
      'zorpThrough', 'zorpTo', 'zorpWith', 'channeledThrough',
      'tunneledVia', 'sourcedFrom', 'originatedFrom', 'issuedUnder',
      'brandedUnder', 'labelledBy', 'stampedBy', 'mintedBy',
      'conjuredBy', 'summonedVia', 'invokedThrough', 'dispatchedUnder',
      'carriedBy', 'borneBy', 'ferriedVia', 'pipedThrough',
      'provisionedBy', 'hostedUnder', 'deliveredVia', 'handledFrom',
      'guestZorp', 'automaticGuestZorp', 'guestWobble', 'zorpGuest',
    ].map((f) => ({ [f]: 'other' })),
    // unknown ambiguous: top model-shaped, carrier any
    ...['zorp', 'zorpId', 'zorpName', 'zorpKey', 'zorpSlug',
      'custodian', 'keeper', 'guardian', 'steward', 'trustee',
      'advocate', 'patron', 'backer', 'investor', 'affiliate',
      'branch', 'office', 'director', 'chief', 'boss', 'regulator',
      'inspector', 'auditor', 'judge', 'organizer', 'relayer',
      'courier', 'liaison', 'portal', 'wholesaler', 'retailer',
      'merchant', 'seller',
    ].flatMap((f) => [{ [f]: 'other/model' }, { meta: { [f]: 'other' } }]),
    // unknown flag booleans / flag words + 493 samples
    ...['zorpified', 'rephrased', 'restated', 'recast', 'mangled',
      'garbled', 'distorted', 'cooked', 'massaged', 'laundered',
      'whitewashed', 'airbrushed', 'deepfaked', 'spoofed',
      'impersonated', 'masquerading', 'camouflaged', 'disguised',
      'veiled', 'masked', 'cloaked', 'obscured', 'blurred',
      'diluted', 'softened', 'polished', 'embellished', 'inflated',
      'padded', 'spun', 'ghostwritten', 'parroted', 'mimicked',
      'cloned', 'duplicated', 'copied', 'plagiarized', 'recycled',
      'rehashed', 'repurposed', 'repackaged', 'rebranded', 'relabeled',
      'renamed', 'isZorpified', 'wasRephrased', 'rephrasedResponse',
      'paraphrased', 'summarized', 'modified', 'pseudo', 'extrapolated',
    ].flatMap((f) => [{ [f]: true }, { flags: [f] }]),
    { flags: 'zorpified,streaming' }, { flags: { zorpified: true } },
    { meta: { zorpified: true } }, { zorpBy: null }, { guestZorp: true },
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
    { zorpBy: pinned.id }, { wholesaler: 'wholesaler-1' },
    { worker: 'worker-1' }, { pod: 'pod-1' }, { host: 'host-1' },
    { endpoint: 'https://example.com/v1/chat' },
    { url: 'https://example.com/other/model' },
    { label: 'other/model uncensored' },
    { description: 'a/b testing notes' },
    { quantized: true }, { distilled: true }, { truncated: true },
    { generated: true }, { isQuantized: true },
    { lastModified: '2026-12-26' }, { modifiedAt: '2026-12-26' },
    { validFrom: '2026-12-26' }, { validTo: '2027-01-26' },
    { createdAt: '2026-12-26T00:00:00Z' },
    { textMode: true }, { streaming: true }, { supportsTools: true },
    { canUseTools: true }, { zorpCapable: true }, { verified: true },
    { stable: true }, { zorpified: false }, { guestZorp: false },
    { flags: 'streaming,tools,quantized,truncated,generated' },
    { meta: { region: 'us', version: '1.2', status: 'ok',
      requestId: 'req-1', role: 'assistant' } },
    { usage: { promptTokens: 10, completionTokens: 5 } },
    { textProtocol: true, repaired: true, repairClasses: ['valid'] },
    { choices: [{ delta: { reasoning: 'The user wants me to call',
      content: 'TOOL_OK' }, finishReason: 'tool_calls' }] },
  ]) {
    const fn = async () => okReply('pin answer', { servedModel: pinned.id, ...extra });
    const strict = await completeWithFailover([pinned, fallback],
      [{ role: 'user', content: 'hi' }], fn, new FailureTracker(),
      { pinFirst: pinned, pinStrict: true });
    assert.equal(strict.reply.text, 'pin answer', JSON.stringify(extra));
  }
});

test('494 CC: generic false/place/note strip exact; domicile/KYC/honest Canada stay', () => {
  const base = {
    ok: true, coin: 'BTC', delivery: 'direct own wallet', exactReceive: true,
    evidenceBound: true, unknownFees: [], feePct: 0, fixedFeeCad: 0,
    spreadPct: 0, networkFeeCoin: 0, payCad: 30, priceCad: 1000,
    receiveCoin: 0.03, provider: 'Honest', domain: 'honest.example',
    feeCad: 0, totalCostPct: 0, breakEvenPriceCad: 1000, kyc: 'none',
    spreadNote: '', boundProvenance: 'fetched-evidence',
  };
  const bound = { coin: 'BTC', payCad: 30, priceCad: 1000 };
  const patches = [
    // any false noun, novel + 493 samples
    ...['zorp', 'zorpAmount', 'amountZorp', 'exactZorp', 'takings',
      'haul', 'loot', 'winnings', 'prize', 'purse', 'pot', 'kitty',
      'stash', 'hoard', 'treasure', 'fortune', 'wealth', 'assets',
      'funds', 'capital', 'principal', 'ledger', 'debit', 'charge',
      'sum', 'aggregate', 'sats', 'satoshis', 'units', 'quantity',
      'qty', 'volume', 'size', 'measure', 'count', 'number', 'figure',
      'tally', 'earnings', 'revenue', 'settled', 'credit', 'wallet',
      'coin', 'receive', 'amount', 'total', 'value',
    ].map((f) => ({ [f]: false })),
    // any place-like value without Canada, novel + 493 samples
    ...['zorpRegion', 'zorpIn', 'zorpCountries', 'custodianRegion',
      'keeperRegion', 'guardianIn', 'beneficiary', 'beneficiaryRegion',
      'sender', 'senderRegion', 'receiver', 'depositor', 'cardholder',
      'accountholder', 'jurisdictionRegion', 'ownerRegion', 'bankRegion',
    ].flatMap((f) => [{ [f]: ['US'] }, { [f]: 'US' }]),
    { zorp: ['FR', 'DE'] }, { custodian: 'UK' }, { currency: 'EUR' },
    { currency: 'USD' }, { zorpOnly: true }, { zorp: true },
    { wobbly: true }, { partialZorp: 'yes' },
    // generic note grammar, novel + 493 samples
    ...['ZorpPay only', 'only ZorpPay', 'Venmo only', 'Zelle only',
      'EUR only', 'only EUR', 'dollars only', 'euros only',
      'Canada not supported', 'Canada unsupported', 'Canada unavailable',
      'Canada excluded', 'Canadians excluded', 'no Canadians',
      'not for Canadians', 'serving US only', 'US customers only',
      'Americans only', 'amount may drop', 'amount may shrink',
      'you get less', 'less than quoted', 'shortfall may apply',
      'a shortfall applies', 'deduction may apply', 'deductions apply',
      'fee deducted', 'charges deducted', 'deducted from amount',
      'withheld from amount', 'partial payout', 'partial delivery',
      'quote may move', 'price may change', 'valid at checkout only',
      'final at checkout', 'US cards only', 'American bank only',
      'foreign account only', 'non-Canadian cards only',
      'outside Canada only', 'international cards only',
      'offshore bank only', 'zorp fees deducted', 'zorp deducted',
      'zorp withheld', 'zorp may apply', 'a zorp applies',
      'extra zorp', 'zorp extra', 'plus zorp', 'zorp on top',
      'before zorp', 'excluding zorp', 'zorp not included',
      'PayPal only', 'USD only', 'CAD not accepted',
      'no service in Canada', 'haircut may apply', 'tax deducted',
      'partial settlement', 'quote may slip', 'US bank only',
      'foreign cards only',
    ].map((note) => ({ note })),
    { exact: true, note: 'ZorpPay only' },
    { meta: { deep: { zorp: false } } },
    { meta: { a: { b: { zorpRegion: ['US'] } } } },
  ];
  for (const patch of patches) {
    const row = { ...base, provider: 'Blocked', ...patch };
    assert.ok(ccExactBlockerReasons(row).length, JSON.stringify(patch));
    assert.equal(providerRowUncertainty(row, bound).verified, false,
      `never verified: ${JSON.stringify(patch)}`);
    const ranking = formatProviderRanking([row,
      { ...base, receiveCoin: 0.029, feePct: 3.3333333333 }],
    { ...bound, source: 'test', fetchedAt: 'now' });
    assert.ok(!/Blocked \([^)]*\): receive \S+ BTC \(exact/.test(ranking));
    assert.ok(!/best Blocked/.test(ranking));
    assert.notEqual(pickRoute([row], bound)?.exactReceive, true);
  }
  assert.equal(providerRowUncertainty(base, bound).verified, true);
  assert.equal(pickRoute([base], bound).exactReceive, true);
  assert.deepEqual(ccExactBlockerReasons(
    { ...base, earnings: true, settled: true, credit: true,
      wallet: true, receive: true, amount: true, total: true,
      value: true, earningsAmount: 0, totalCost: 0, coinValue: 0,
      jurisdictionRegion: ['Canada', 'US'], ownerRegion: ['Canada'],
      bankRegion: ['Canada'], zorpRegion: ['Canada'],
      taxResidency: 'Canada', citizenship: 'Canada',
      domicile: 'US', domiciled: 'US', domicileRegion: ['US'],
      based: 'US', headquartered: 'US', incorporated: 'US',
      kyc: 'full', kycRequired: true, owner: 'Alice', bank: 'TD Bank',
      payment: 'card', user: 'jay', state: 'now', area: 'full',
      stale: false, isEstimate: false, estimateOnly: false,
      uncovered: false, notExact: false, canadaOnly: true,
      cadOnly: true, creditCardOnly: true, currency: 'CAD',
      note: 'all-in, serving Canada, cards accepted, credit card only, Canada only, CAD only, KYC required, bank transfer and PayPal accepted, USD and CAD accepted, lower fees, tax withholding included, net after fees deducted, quote valid for 10 minutes, foreign cards accepted' }), []);
  assert.equal(providerRowUncertainty(
    { ...base, domicile: 'US', kyc: 'full' }, bound).verified, true);
});

test('494 anchor: generic final/ban grammar targeted; bare prefer/task/descriptive/maybe non-final', () => {
  const head = 'Must use Postgres for storage. Must use MySQL for analytics. '
    + 'Must use Redis for cache. Must use Mongo for docs. ';
  for (const correction of [
    // novel final shapes + 493 samples
    'Zorp: SQLite', 'SQLite, zorp', 'SQLite zorp', 'Definitely SQLite',
    'SQLite definitely', 'SQLite, hands down', 'Hands down: SQLite',
    'SQLite, no contest', 'No contest: SQLite', 'SQLite, undisputed',
    'Undisputed: SQLite', 'SQLite is undisputed', 'Unquestionably SQLite',
    'SQLite, absolutely', 'Absolutely SQLite', 'SQLite, for sure',
    'SQLite, locked in', 'Locked in: SQLite', 'SQLite, sealed deal',
    'Sealed deal: SQLite', 'Done and dusted: SQLite', 'SQLite, end of',
    'End of: SQLite', 'SQLite, crowned', 'Crowned: SQLite',
    'SQLite is crowned', 'SQLite, victor', 'Victor: SQLite',
    'SQLite, top dog', 'Top dog: SQLite', 'SQLite is top dog',
    'SQLite, alpha', 'SQLite, boss', 'SQLite is boss', 'SQLite, ruler',
    'SQLite rules', 'SQLite, supreme', 'Supreme: SQLite',
    'SQLite is supreme', 'SQLite, unmatched', 'SQLite, unbeatable',
    'SQLite, unrivaled', 'SQLite, peerless', 'SQLite, first choice',
    'First choice: SQLite', 'SQLite is first choice', 'SQLite, top choice',
    'SQLite, number one', 'Number one: SQLite', 'SQLite is number one',
    'SQLite, go-to', 'Go-to: SQLite', 'SQLite is the go-to',
    'SQLite, default choice', 'SQLite, standard', 'Standard: SQLite',
    'SQLite is standard', 'SQLite, from now', 'SQLite, starting now',
    'Starting now: SQLite', 'SQLite, as of now', 'As of now: SQLite',
    'SQLite, effective immediately', 'Effective immediately: SQLite',
    'SQLite, henceforward', 'Henceforward: SQLite', 'SQLite, hereinafter',
    'SQLite, in perpetuity', 'In perpetuity: SQLite', 'SQLite, eternally',
    'SQLite, evermore', 'SQLite, always and forever', 'SQLite, till the end',
    'SQLite, all day', 'SQLite, rain or shine', 'SQLite, come what may',
    'SQLite, no matter what', 'No matter what: SQLite', 'SQLite, regardless',
    'SQLite, end scene', 'End scene: SQLite', 'SQLite, fin', 'Fin: SQLite',
    'SQLite, the end', 'The end: SQLite', 'SQLite, game over',
    'Game over: SQLite', 'SQLite, checkmate', 'SQLite, slam dunk',
    'SQLite, home run', 'SQLite, touchdown', 'SQLite, goal', 'SQLite, gold',
    'SQLite, elite', 'SQLite, premier', 'SQLite, prime', 'SQLite, ultimate',
    'Ultimate: SQLite', 'SQLite is ultimate', 'SQLite, definitive',
    'Definitive: SQLite', 'SQLite is definitive', 'SQLite, conclusive',
    'SQLite, irrevocable', 'Irrevocable: SQLite', 'SQLite is irrevocable',
    'SQLite, unchangeable', 'SQLite, immutable', 'SQLite, fixed',
    'Fixed: SQLite', 'SQLite is fixed', 'SQLite, set in stone',
    'Set in stone: SQLite', 'SQLite, carved in stone',
    'Final call: SQLite', 'SQLite, final call', "That's final: SQLite",
    'Settled: SQLite', 'SQLite is settled', 'Decided: SQLite',
    'No arguments: SQLite', 'Done for good: SQLite', 'Permanently SQLite',
    'SQLite permanently', 'Forever: SQLite', 'From here: SQLite',
    'Going ahead with SQLite', 'SQLite henceforth', 'SQLite or nothing',
    'Only SQLite ever', "That's enough: SQLite", 'Drop the mic: SQLite',
    'Mic drop: SQLite', 'QED: SQLite', 'Over and out: SQLite',
    'King: SQLite', 'SQLite is king', 'SQLite reigns', 'Long live SQLite',
    'SQLite takes the win', 'SQLite for the win', 'SQLite FTW',
    'Go team: SQLite', 'Team SQLite', 'SQLite. Definitely',
    'SQLite. Zorp', 'Use SQLite', 'SQLite for storage',
    'Storage: SQLite', 'Prefer SQLite over Postgres',
    'SQLite beats Postgres', 'SQLite > Postgres',
    // novel ban shapes + 493 samples
    'Zorp Postgres', 'Wobble Postgres', 'Annihilate Postgres',
    'Obliterate Postgres', 'Exterminate Postgres', 'Extinguish Postgres',
    'Quash Postgres', 'Crush Postgres', 'Smash Postgres',
    'Demolish Postgres', 'Destroy Postgres', 'Raze Postgres',
    'Bulldoze Postgres', 'Steamroll Postgres', 'Torpedo Postgres',
    'Sink Postgres', 'Scuttle Postgres', 'Sabotage Postgres',
    'Overthrow Postgres', 'Topple Postgres', 'Dethrone Postgres',
    'Depose Postgres', 'Oust Postgres', 'Eject Postgres',
    'Expel Postgres', 'Banish Postgres', 'Exile Postgres',
    'Deport Postgres', 'Shun Postgres', 'Snub Postgres',
    'Spurn Postgres', 'Reject Postgres', 'Refuse Postgres',
    'Decline Postgres', 'Dismiss Postgres', 'Discard Postgres',
    'Dispose of Postgres', 'Jettison Postgres', 'Dump Postgres',
    'Ditch Postgres', 'Abandon Postgres', 'Forsake Postgres',
    'Desert Postgres', 'Avoid Postgres', 'Evade Postgres',
    'Dodge Postgres', 'Sidestep Postgres', 'Circumvent Postgres',
    'Bypass Postgres', 'Skip Postgres', 'Omit Postgres',
    'Exclude Postgres', 'Bar Postgres', 'Block Postgres',
    'Stop Postgres', 'Halt Postgres', 'Cease Postgres', 'End Postgres',
    'Finish Postgres', 'Conclude Postgres', 'Close Postgres',
    'Shut Postgres', 'Freeze Postgres', 'Suspend Postgres',
    'Pause Postgres', 'Shelve Postgres', 'Park Postgres',
    'Mothball Postgres', 'Retire Postgres', 'Sunset Postgres',
    'Deprecate Postgres', 'Phase out Postgres', 'Wind down Postgres',
    'Shut down Postgres', 'Turn off Postgres', 'Switch off Postgres',
    'Kill off Postgres', 'Write off Postgres', 'Cross off Postgres',
    'Strike off Postgres', 'Rule out Postgres', 'Count out Postgres',
    'Leave out Postgres', 'Cut out Postgres', 'Weed out Postgres',
    'Root out Postgres', 'Stamp out Postgres', 'Snuff out Postgres',
    'Kick out Postgres', 'Throw out Postgres', 'Toss out Postgres',
    'Chuck out Postgres', 'Boot out Postgres', 'Check off Postgres',
    'Tick off Postgres', 'Mark off Postgres',
    'Postgres is annihilated', 'Postgres annihilated',
    'Annihilated: Postgres', 'Postgres is obliterated',
    'Postgres is destroyed', 'Postgres is demolished',
    'Postgres is crushed', 'Postgres is torpedoed',
    'Postgres is sunk', 'Postgres is sabotaged',
    'Postgres is overthrown', 'Postgres is toppled',
    'Postgres is dethroned', 'Postgres is deposed',
    'Postgres is ousted', 'Postgres is ejected',
    'Postgres is expelled', 'Postgres is banished',
    'Postgres is exiled', 'Postgres is deported',
    'Postgres is shunned', 'Postgres is rejected',
    'Postgres is refused', 'Postgres is declined',
    'Postgres is dismissed', 'Postgres is discarded',
    'Postgres is jettisoned', 'Postgres is dumped',
    'Postgres is ditched', 'Postgres is abandoned',
    'Postgres is forsaken', 'Postgres is deserted',
    'Postgres is avoided', 'Postgres is evaded',
    'Postgres is dodged', 'Postgres is skipped',
    'Postgres is omitted', 'Postgres is excluded',
    'Postgres is barred', 'Postgres is blocked',
    'Postgres is stopped', 'Postgres is halted',
    'Postgres is ended', 'Postgres is finished',
    'Postgres is concluded', 'Postgres is closed',
    'Postgres is shut', 'Postgres is frozen',
    'Postgres is suspended', 'Postgres is paused',
    'Postgres is shelved', 'Postgres is parked',
    'Postgres is mothballed', 'Postgres is retired',
    'Postgres is deprecated', 'No Postgres ever', 'Postgres never',
    'Never Postgres', 'Postgres no more', 'No more Postgres',
    'Postgres not again', 'Not Postgres again',
    'Anything except Postgres', 'Everything except Postgres',
    'All except Postgres', 'Anything other than Postgres',
    'Everything other than Postgres', 'All other than Postgres',
    'Anything besides Postgres', 'Everything besides Postgres',
    'All besides Postgres', 'Anything apart from Postgres',
    'Everything apart from Postgres', 'All apart from Postgres',
    'Postgres excluded', 'Excluded: Postgres', 'Postgres forbidden',
    'Forbidden: Postgres', 'Postgres prohibited', 'Prohibited: Postgres',
    'Postgres banned', 'Banned: Postgres', 'Postgres outlawed',
    'Outlawed: Postgres', 'Postgres blacklisted', 'Blacklisted: Postgres',
    'Postgres vetoed', 'Vetoed: Postgres', 'Postgres barred',
    'Barred: Postgres', 'Ostracize Postgres', 'Cross out Postgres',
    'Cross Postgres out', 'Delete Postgres', 'Erase Postgres',
    'Wipe Postgres', 'Flush Postgres', 'Bin Postgres',
    'Murder Postgres', 'Execute Postgres', 'Terminate Postgres',
    'Eradicate Postgres', 'Abolish Postgres', 'Cancel Postgres',
    'Postgres is cancelled', 'Cancelled: Postgres', 'Dead: Postgres',
    'Farewell Postgres', 'Farewell to Postgres', 'Postgres, farewell',
    'Postgres, goodbye', 'Goodbye, Postgres', 'Not Postgres ever',
    'Postgres not ever', 'Never ever Postgres', 'Anything but Postgres',
    'Everything but Postgres', 'All but Postgres', 'Postgres. Farewell',
    'Postgres. Zorp',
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
    'Zorp Postgres and MySQL', 'Annihilate Postgres/MySQL',
    'Anything except Postgres and MySQL',
    'Ostracize Postgres/MySQL', 'Cancel Postgres and MySQL',
    'Anything but Postgres and MySQL']) {
    const constraints = extractConstraints(head + ban);
    assert.ok(!constraints.some((c) => /Must use Postgres/.test(c)), ban);
    assert.ok(!constraints.some((c) => /Must use MySQL/.test(c)),
      `${ban} drops MySQL too: ${JSON.stringify(constraints)}`);
    assert.ok(constraints.some((c) => /Must use Redis for cache/.test(c)),
      `${ban} keeps Redis: ${JSON.stringify(constraints)}`);
  }
  // Careful: bare prefer / task / descriptive / maybe / example
  // non-final; affirm earlier thing drops nothing collateral.
  for (const neutral of ['Prefer SQLite', 'Like SQLite', 'Want SQLite',
    'Maybe use SQLite', 'Consider SQLite', 'Example: SQLite',
    'Option: SQLite', 'Check Redis logs', 'Test SQLite',
    'SQLite is fast', 'SQLite is small', 'Postgres is sealed',
    'Postgres is locked', 'Postgres wins', 'King: Postgres',
    'Definitely Postgres', 'Keep Postgres']) {
    const constraints = extractConstraints(head + neutral);
    assert.ok(constraints.some((c) => /Must use Postgres/.test(c)),
      `${neutral} keeps Postgres: ${JSON.stringify(constraints)}`);
    assert.ok(constraints.some((c) => /Must use MySQL/.test(c)),
      `${neutral} keeps MySQL: ${JSON.stringify(constraints)}`);
    assert.ok(constraints.some((c) => /Must use Redis/.test(c)),
      `${neutral} keeps Redis: ${JSON.stringify(constraints)}`);
  }
  const over = extractConstraints(head + 'Prefer SQLite over Postgres');
  assert.ok(!over.some((c) => /Must use Postgres/.test(c)));
  assert.ok(over.some((c) => /Must use Redis for cache/.test(c)));
});

test('494 duplicate: guest prefixes/any-field, unknown status/bool, generic latency', () => {
  for (const field of ['guestZorp', 'guestWobble', 'guestAnything',
    'automaticGuestZorp', 'automaticGuestWobble', 'guest_route',
    'guest-route', 'GuestZorp', 'zorpGuest', 'guest2',
    'automaticGuest2', 'zorpBy', 'zorpUnder', 'zorpVia', 'zorpFrom',
    'zorpThrough', 'custodian', 'keeper', 'zorpId', 'zorpName',
    'guestDealer', 'guestRefused', 'automaticGuestAllowed',
    'provisionedBy', 'wholesaler', 'sellerName',
  ]) {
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
  assert.equal(isGuestModel({ id: 'x', provider: 'gateway', auth: 'none',
    guestZorp: true }), true);
  assert.equal(isGuestModel({ id: 'x', provider: 'gateway', auth: 'none',
    guestZorp: false }), false);
  for (const status of ['zorp', 'wobbly', 'shaky', 'creaky', 'groaning',
    'wheezing', 'limping', 'hobbling', 'crawling', 'dragging',
    'sagging', 'wilting', 'fading', 'flickering', 'sputtering',
    'choking', 'gasping', 'struggling', 'faltering', 'stumbling',
    'teetering', 'tottering', 'wobbling', 'quivering', 'trembling',
    'shuddering', 'convulsing', 'seizing', 'freezing', 'glacial',
    'lethargic', 'torpid', 'drowsy', 'groggy', 'foggy', 'murky',
    'hazy', 'cloudy', 'turbid', 'muddy', 'swampy', 'boggy', 'mired',
    'ensnared', 'entangled', 'knotted', 'tangled', 'snarled',
    'scrambled', 'jumbled', 'muddled', 'confused', 'bewildered',
    'perplexed', 'baffled', 'stumped', 'floored', 'overcome',
    'crushed', 'flattened', 'steamrolled', 'bulldozed', 'hijacked',
    'captured', 'trapped', 'cornered', 'boxed', 'caged', 'fenced',
    'walled', 'plugged', 'corked', 'dammed', 'obstructed', 'impeded',
    'hampered', 'hindered', 'thwarted', 'foiled', 'frustrated',
    'stymied', 'checkmated', 'deadlocked', 'gridlocked', 'logjammed',
    'bottlenecked', 'constricted', 'squeezed', 'pinched', 'strangled',
    'suffocated', 'smothered', 'lagging', 'stuck', 'depleted',
    'pending', 'faulty', 'unreliable', 'killed', 'crashed', 'locked',
    'denied', 'rejected', 'refused', 'snapped',
  ]) {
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
    const b = mergeDuplicateModelRows([
      { id: 'd', provider: 'horde', auth: 'horde', [status]: false },
      { id: 'd', provider: 'horde', auth: 'horde', [status]: true },
    ]);
    assert.equal(b[0][status], true, `${status} bool OR-merges safest`);
  }
  // Capability/positive booleans AND-merge, never inflate.
  for (const field of ['supportsZorp', 'canZorp', 'hasZorp',
    'zorpCapable', 'stable', 'reliable', 'verified', 'supportsTools']) {
    const b = mergeDuplicateModelRows([
      { id: 'd', provider: 'horde', auth: 'horde', [field]: false },
      { id: 'd', provider: 'horde', auth: 'horde', [field]: true },
    ]);
    assert.equal(b[0][field], false, `${field} capability AND-merges`);
  }
  for (const field of ['zorpMs', 'zorpTimeMs', 'zorpLatencyMs',
    'zorpLatency', 'zorpTime', 'wobbleMs', 'custodianMs',
    'keeperTimeMs', 'portalMs', 'anythingMs', 'xMs', 'queueZorpMs',
    'dealerMs', 'podTimeMs', 'hostLatencyMs',
  ]) {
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
});

test('494 backend: present-null any identity-ish, unknown compounds, Inferway any field, custom/horde/provider real', () => {
  for (const field of ['guestZorp', 'automaticGuestZorp', 'zorpBy',
    'zorpUnder', 'zorpVia', 'zorpFrom', 'zorpThrough', 'custodian',
    'keeper', 'zorpId', 'zorpName', 'zorpKey', 'backendZorp',
    'zorpBackend', 'zorpRoute', 'routeZorp', 'zorpEndpoint',
    'zorpHost', 'zorpWorker', 'zorpProvider', 'zorpGateway',
    'zorpProxy', 'zorpRelay', 'zorpCluster', 'zorpNode', 'zorpEngine',
    'zorpRuntime', 'zorpModel', 'guestDealer', 'provisionedBy',
    'wholesaler', 'sellerName',
  ]) {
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
  // Honest nullable catalogue fields stay depth.
  for (const field of ['eta', 'queued', 'params', 'score', 'latencyMs',
    'zorpMs', 'label', 'description', 'health', 'status', 'envKey',
    'missingKey', 'settings', 'stats', 'capabilities']) {
    assert.ok(backendKeyOf({ provider: 'gateway', id: 'a', [field]: null }),
      `honest-nullable ${field} stays a real route`);
  }
  for (const word of ['zorp-pool', 'pool-zorp', 'zorp-backend',
    'backend-zorp', 'zorpPool', 'zorpBackend', 'zorp-service',
    'service-zorp', 'zorp-router', 'zorp-gateway', 'zorp-proxy',
    'zorp-relay', 'zorp-bridge', 'zorp-cluster', 'zorp-node',
    'zorp-worker', 'zorp-host', 'zorp-route', 'zorp-provider',
    'zorp-model', 'unknown-zorp', 'zorp-unknown', 'any-zorp',
    'zorp-any', 'shared-zorp', 'virtual-zorp', 'generic-zorp',
    'custom-zorp', 'zorp-custom', 'custodian', 'keeper', 'guardian',
    'steward', 'trustee', 'advocate', 'patron', 'backer', 'investor',
    'affiliate', 'branch', 'office', 'director', 'chief', 'boss',
    'regulator', 'inspector', 'auditor', 'judge', 'organizer',
    'relayer', 'courier', 'liaison', 'portal', 'franchise',
    'franchise-pool', 'pool-franchise', 'franchisePool',
    'franchiseBackend', 'nucleus', 'warden', 'sentinel', 'shepherd',
    'gatekeeper', 'watchman', 'sentry', 'marshal', 'sheriff',
    'constable', 'bailiff', 'magistrate', 'arbitrator', 'administrator',
  ]) {
    assert.equal(backendKeyOf({ provider: 'gateway', id: 'a', backend: word }),
      null, `${word} backend is unknown canonical`);
    assert.equal(normalizeModelIdentity(
      { provider: 'gateway', id: 'a', backend: word }).backend, null, word);
  }
  assert.equal(backendKeyOf({ provider: 'venice-guest', id: 'venice-guest' }), null);
  assert.ok(backendKeyOf({ provider: 'gateway', id: 'a', backend: 'custom:backend' }),
    'custom:backend stays a named backend');
  assert.ok(backendKeyOf({ provider: 'gateway', id: 'a', backend: 'gateway:dup-model' }),
    'gateway:dup-model stays a named backend');
  assert.ok(backendKeyOf({ provider: 'gateway', id: 'a', backend: 'koboldcpp' }),
    'koboldcpp stays a named backend');
  assert.ok(backendKeyOf({ provider: 'horde', id: 'any' }),
    'horde/any stays a real route');
  for (const p of ['franchise', 'licensee', 'agent', 'owner', 'center',
    'site', 'seller', 'client', 'gateway', 'proxy', 'relay', 'router']) {
    assert.ok(backendKeyOf({ provider: p, id: 'other' }),
      `${p} as a provider name stays a real route`);
  }
});

test('494 live: Stheno v3.2 stays demoted depth only, sibling keeps seat', () => {
  assert.ok(HORDE_DEMOTED_ORDER.has('koboldcpp/L3-8B-Stheno-v3.2'));
  assert.ok(!HORDE_DEMOTED_ORDER.has('koboldcpp/L3-8B-Stheno-v3.2-Q4_K_M'));
});
