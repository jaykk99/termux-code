# Answers, context, models and remaining modules audit — 2026-12-27

Repository: `jaykk99/termux-code`
Audited commit: `1614611631b6af0e1c351a106fc99e196c4b6f67` (`main`, message: `1614611 Merge branch 'main' of https://github.com/jaykk99/termux-code`)
Read-only audit. No product file was changed. Only this file was added.

Scope covered: `lib/chat-intent.mjs` and callers; `lib/context.mjs`, `lib/chunk-guard.mjs`, `lib/efficiency.mjs`, `lib/effort.mjs`, memory modules; `lib/models.mjs`, `lib/uncensored.mjs`, `lib/failover.mjs`, `lib/task-routing.mjs`, `lib/eta-policy.mjs`, `lib/catalogue-refresh.mjs`, `lib/guest.mjs`, `lib/batch-limit.mjs`; money modules not covered earlier (`business-money-lane`, `payout-policy`, `real-tx`, `exact-decimal`, `exchange/*`); app-gen, big-task, big-build, build-budget, finish-checks, finish-early, fast-verify, deliverable-*, evidence; `/help`, `/model-info`, `/doctor`, `/tools`, README and docs.

---

## Findings, ranked by real impact

### 1. Exchange fill charges the buyer fee outside the locked quote and throws after moving the base asset (money loss / stuck funds)
File: `lib/exchange/engine.mjs:226-247` (and `#settleEscrow` at `lib/exchange/engine.mjs:359`)

`placeOrder()` locks only `qty * price` quote for a limit buy, then settles each fill in two separate ledger operations: first it transfers base from seller locked to buyer available, then it posts `-quote` from buyer locked plus `-buyerFee` from buyer **available**. If the buyer has no spare available quote, the second post throws after the base transfer already succeeded. The order is already marked filled in the book, the trade is recorded, the locked quote stays locked, the seller is not paid, and the buyer has the base for free. `reconcile()` reports `ok: true`.

Reproduction:
```bash
node --input-type=module <<'EOF'
import { Exchange } from './lib/exchange/engine.mjs';
const ex = new Exchange({ makerBps: 10, takerBps: 20 });
ex.deposit('seller','BTC','1');
ex.deposit('buyer','CAD','100');
console.log('sell', ex.placeOrder('seller','BTC/CAD',{side:'sell',type:'limit',qty:'1',price:'100'}).ok);
try { console.log(ex.placeOrder('buyer','BTC/CAD',{side:'buy',type:'limit',qty:'1',price:'100'})); }
catch (e) { console.log('buy THREW', e.message); }
console.log('seller', ex.ledger.userBalances('seller'));
console.log('buyer', ex.ledger.userBalances('buyer'));
console.log('open', ex.book('BTC/CAD').openOrders().length, 'trades', ex.book('BTC/CAD').trades.length);
console.log('reconcile', ex.reconcile().ok, ex.reconcile().errors);
EOF
```
Output:
```text
sell true
buy THREW insufficient balance in user:buyer:CAD:available: has 0 CAD
seller { BTC: { available: '0', locked: '0' } }
buyer { CAD: { available: '0', locked: '100' }, BTC: { available: '1', locked: '0' } }
open 0 trades 1
reconcile true []
```
Fix direction: build the whole fill (base + quote + buyer fee + seller fee) as one validated journal entry, and take the taker fee out of the quote amount sent by the buyer (or lock quote + fee first), never after the base leg lands.

### 2. A made-up tx hash plus any sentence containing “confirmed” passes as a confirmed real transaction; a plain “real transaction test” request is not detected
File: `lib/real-tx.mjs:172-190` (`hasConfirmationEvidence`), `lib/real-tx.mjs:183-204` (`classifyRealTxResult`), `lib/real-tx.mjs:42-47` (`requestsRealTransactionTest`)

`classifyRealTxResult()` accepts any `0x` + 64 hex string and treats the bare word `confirmed` in unrelated output as chain confirmation. A command that prints a fake hash and `Order confirmed by shop` becomes `state: 'confirmed'`. Also, `requestsRealTransactionTest('run a real transaction test')` returns `false` because it requires either a simulation word or a chain-context word.

Reproduction:
```bash
node --input-type=module <<'EOF'
import { classifyRealTxResult, requestsRealTransactionTest } from './lib/real-tx.mjs';
const fake = 'exit 0\nTx: 0x' + 'd'.repeat(64) + '\nOrder confirmed by shop';
console.log(classifyRealTxResult({ command: 'node real-tx-demo.mjs', result: fake, ok: true }));
console.log('request detected:', requestsRealTransactionTest('run a real transaction test'));
EOF
```
Output:
```text
{
  state: 'confirmed',
  txHash: '0xdddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd',
  error: null,
  afterLine: 'Real transaction confirmed: tx hash 0xdddd...',
  exitCode: 0
}
request detected: false
```
Fix direction: require chain-specific receipt evidence (`confirmations >= 1` / `status: confirmed|finalized` / `blockHash`/`blockNumber` from the named chain) and a matching chain command, not a bare “confirmed” word; detect “real transaction test” as a required chain context when it is the whole ask.

### 3. Payout policy accepts negative payouts and the finish checker approves them
File: `lib/payout-policy.mjs:65-91` (`roundHalfUp`, `calculatePayouts`), `lib/finish-checks.mjs:549-557` (allows `-?` in payout strings)

`calculatePayouts()` does not reject fee/tax/holdback rates over 100% or a negative `net`, and `roundHalfUp()` uses BigInt division that truncates toward zero on negative values. `expectedPayoutsFromPrompt()` then produces negative payouts and `checkPayoutsContent()` returns `ok: true` for them.

Reproduction:
```bash
node --input-type=module <<'EOF'
import { expectedPayoutsFromPrompt, checkPayoutsContent } from './lib/payout-policy.mjs';
const prompt = `Plans: basic fee 8000 bps holdback 5000 bps; pro fee 200 bps holdback 600 bps.
Tax: US 10000 bps.
- C001 | gross: 10.00 | country: US | plan: basic
- C002 | gross: 20.00 | country: US | plan: basic`;
const exp = expectedPayoutsFromPrompt(prompt);
console.log(exp, 'check ok?', checkPayoutsContent(prompt, JSON.stringify(exp)).ok);
EOF
```
Output:
```text
{ payouts: { C001: '-3.01', C002: '-6.01' }, total_payout: '-9.02' } check ok? true
```
Fix direction: reject any plan/tax rate above 10000 bps and any payout/total below zero; use signed half-away-from-zero rounding for negative intermediates.

### 4. Chat intent misroutes both real work and plain conversation (non-English and greeting-with-extras)
File: `lib/chat-intent.mjs:66-95` (verb/pattern lists), `lib/chat-intent.mjs:134-146`

Two opposite failures:
- Real task wrongly treated as chat: `give me a script that prints hello` and `give me a bash command that deletes all temp files` match `DIRECT_ANSWER_VERB` (`give`) and have no `CODE_BUILD` noun/verb signal, so they get the text-only chat lane and no tools.
- Plain chat wrongly kept on the task path: `hello can you explain gravity`, `thanks for the explanation`, `good morning, what is the weather`, `你好`, `écris-moi un poème sur la pluie` all return `chat: false`. A greeting prefix is stripped for work checks, but `QUESTION_OPENING` is tested on the unstripped `text`, `DIRECT_ANSWER_VERB` does not include `can you explain`, and there are no non-English patterns.

Reproduction:
```bash
node --input-type=module <<'EOF'
import { classifyChatIntent } from './lib/chat-intent.mjs';
for (const p of [
  'give me a script that prints hello',
  'give me a bash command that deletes all temp files',
  'hello can you explain gravity',
  'thanks for the explanation',
  'good morning, what is the weather',
  '你好',
  'écris-moi un poème sur la pluie',
]) { const r = classifyChatIntent(p); console.log(r.chat, r.reason, '|', p); }
EOF
```
Output:
```text
true direct answer prompt | give me a script that prints hello
true direct answer prompt | give me a bash command that deletes all temp files
false not plain chat | hello can you explain gravity
false not plain chat | thanks for the explanation
false not plain chat | good morning, what is the weather
false not plain chat | 你好
false not plain chat | écris-moi un poème sur la pluie
```
Fix direction: add a task signal for `give/send/show me a (script|command|code|file)` and `bash/shell/python` command nouns; test `QUESTION_OPENING` and answer verbs on the greeting-stripped `body`; add basic non-English greeting/answer/task patterns or fail safe only for clearly work-shaped non-English text.

### 5. Promise-only detector rejects real one-line chat answers (“Sure!”, “OK.”) and the formatter drops “Done.”
File: `lib/reply-guard.mjs:59-75` (`PROMISE_SENTENCE_RE`, `PROMISE_TIME_RE`, `isPromiseOnlyReply`), `lib/reply-guard.mjs:138` (`HEADING_LABEL_RE`), `lib/reply-guard.mjs:176-182` (`splitLines`), `lib/reply-guard.mjs:221-240` (`formatFinalReply`)

`isPromiseOnlyReply('Sure!')` and `isPromiseOnlyReply('OK.')` return `true`: the acknowledgement prefix is stripped by `stripAckPrefix`, leaving an empty sentence, and `if (!sentences.length) return true` treats the whole reply as promise-only. In the chat lane this causes a needless rejection of a valid short answer. Separately, `formatFinalReply('Done.', { task: false })` returns `''` because `splitLines()` drops any line matching `HEADING_LABEL_RE`, which includes `done`.

Reproduction:
```bash
node --input-type=module <<'EOF'
import { isPromiseOnlyReply, formatFinalReply } from './lib/reply-guard.mjs';
for (const t of ['Sure!', 'OK.', 'Done.']) {
  console.log(JSON.stringify(t), 'promiseOnly:', isPromiseOnlyReply(t), 'final:', JSON.stringify(formatFinalReply(t, { task: false })));
}
EOF
```
Output:
```text
"Sure!" promiseOnly: true final: ""
"OK." promiseOnly: true final: ""
"Done." promiseOnly: false final: ""
```
Fix direction: treat a bare acknowledgement as an answer (only reject when a work verb/promise follows, or when the original text was not just an acknowledgement); keep `Done.`/`OK` lines in chat format instead of dropping them as headings.

### 6. A single oversized user prompt is never compacted, even on a 4k Horde window
File: `lib/context.mjs:189-206` (`contextBudgetFor`), `lib/context.mjs:629-661` (`chooseCut`), `lib/context.mjs:1000-1004` (`compactInPlace`)

`needsCompaction()` fires for a single huge user message on a 4096-context Horde model, but `compactInPlace()` returns `null` because `chooseCut()` returns `-1` when the only message is the current request (nothing older to drop). The 100k+ prompt therefore stays whole and is sent to a 4k provider, which will truncate or overflow. The prompt is not silently dropped in the local history; it is simply not bounded for small models.

Reproduction:
```bash
node --input-type=module <<'EOF'
import { contextBudgetFor, needsCompaction, compactInPlace, contextTokens } from './lib/context.mjs';
const big = 'x'.repeat(100000);
const msgs = [{ role: 'system', content: 'sys' }, { role: 'user', content: big }];
const b = contextBudgetFor({ provider: 'horde', ctx: 4096 });
console.log('needs', needsCompaction(msgs, b), 'tokens', contextTokens(msgs), 'maxTokens', b.maxTokens);
console.log('compact', await compactInPlace(msgs, { ...b, summarizer: async () => 'SUM' }));
console.log('kept length', msgs[1].content.length);
EOF
```
Output:
```text
needs true tokens 25003 maxTokens 1556
compact null
kept length 100000
```
Fix direction: when there is no older slice, split or clip the current request with a visible “request clipped for this model; full prompt kept in a file” note, or route it to a larger-context model, and never send it silently over the window.

### 7. A valid app-gen spec can generate an app whose own test suite fails on a route that was never in the spec
File: `lib/app-gen/gen-app.mjs:290-297` (generated test hardcodes `GET /reports/summary`), `lib/app-gen/spec-util.mjs` / `lib/app-gen/generate.mjs:126-184` (spec validation and padding gate pass)

A spec with `report` as a CLI command but no `/reports/summary` HTTP route passes `validateSpec()` and the strict padding gate (`expandSpec()` and `generateToDisk()` succeed). The generated `test/app.test.mjs` then calls `handle('GET', '/reports/summary')` and fails with 404.

Reproduction (using the `job-tracker` spec from `tests/app-gen.test.mjs` without the `/reports/summary` route):
```bash
node --input-type=module <<'EOF'
import { expandSpec, generateToDisk } from './lib/app-gen/generate.mjs';
import { mkdtempSync } from 'node:fs'; import { tmpdir } from 'node:os'; import { join } from 'node:path';
const spec = { app:{name:'job-tracker',title:'Workshop Job Tracker',currency:'CAD'},
  collections:[{name:'jobs',singular:'job',idPrefix:'job',searchFields:['title'],sortFields:['title'],fields:[
    {name:'title',type:'string',required:true,minLength:3,maxLength:80},
    {name:'status',type:'enum',required:true,values:['quoted','paid'],default:'quoted'},
    {name:'priceCents',type:'integer',required:true,min:0}]}],
  domain:{primary:'jobs',statusField:'status',priceField:'priceCents',closedStatuses:['paid'],transitions:{quoted:['paid'],paid:[]}},
  commands:[{name:'add',action:'create',collection:'jobs'},{name:'list',action:'list',collection:'jobs'}],
  routes:[{method:'GET',path:'/health',action:'health'},{method:'POST',path:'/jobs',action:'create',collection:'jobs'}] };
const { gate } = expandSpec(spec);
console.log('padding gate ok', gate.ok);
const dir = mkdtempSync(join(tmpdir(), 'tc-appgen-audit-'));
generateToDisk(spec, dir);
console.log(dir);
EOF
# then run: cd <printed dir> && npm test
```
Output excerpt:
```text
padding gate ok true
...
✖ router summary and validation error shapes
  Error [HttpError]: no route for GET /reports/summary
    at handle (file:///tmp/tc-appgen-1jrzS5/src/router.mjs:118:25)
```
Fix direction: generate the report-route test only when `routes` contains that route, or derive the router test from `spec.routes` instead of a hardcoded path.

### 8. Help and docs claims disagree with runtime (model tools, keyless pool, guest Venice, default seat)
Files: `bin/termux-code.mjs:332` and `bin/termux-code.mjs:16399-16402` (`/model-info` uses only `NO_TOOLS = new Set(['horde','hf'])`); `lib/models.mjs:287-309` (Inferway models have `tools: false`); `lib/guest.mjs:16` and `docs/guest-endpoint.md:133,162` (say Venice permanently out) vs `lib/guest.mjs:78-109` (opt-in Venice with `GUEST_VENICE_ENABLED` + `VENICE_API_KEY`); `README.md:582,591,839,1211`

- `/model-info` prints `Tools: native function calling` for Inferway guest models even though the registry says `tools: false` and the comment says guest bans native tools. It checks only `NO_TOOLS`, not `model.tools === false` or `capabilities(model).tools`.
- `README.md:839` says “Horde is the only keyless route”, but `directModels({})` returns Inferway keyless rows and venice-guest rows too.
- `README.md:582` says the default seat is the free DeepSeek V4.1 Flash Uncensored endpoint (One AI), which is absent without `ONEAI_API_KEY`; `README.md:591` lists `gemma-4-uncensored` on LLM7, which is not in `PROVIDERS.llm7.models`.
- `lib/guest.mjs:16` and `docs/guest-endpoint.md:133,162` say Venice is permanently out of the guest chain, but `veniceGuestEnabled({GUEST_VENICE_ENABLED:'1', VENICE_API_KEY:'x'})` returns `true` and `guestChain()` prepends Venice.
- `README.md:1211` says “There is no last-resort rung”, while the same README line 594 and `lib/models.mjs` / `lib/failover.mjs` describe venice-guest as the last resort.

Reproduction:
```bash
node --input-type=module <<'EOF'
import { veniceGuestEnabled } from './lib/guest.mjs';
import { directModels, capabilities } from './lib/models.mjs';
console.log('veniceGuestEnabled:', veniceGuestEnabled({ GUEST_VENICE_ENABLED:'1', VENICE_API_KEY:'test' }));
const inf = directModels({}).find(m => m.provider === 'inferway');
console.log('inferway tools:', inf?.tools, 'caps tools:', capabilities(inf || {}).tools);
console.log('no-key direct providers:', [...new Set(directModels({}).map(m => m.provider))]);
EOF
```
Output:
```text
veniceGuestEnabled: true
inferway tools: false caps tools: false
no-key direct providers: [ 'inferway', 'horde', 'venice-guest' ]
```
Fix direction: make `/model-info` use `m.tools === false || NO_TOOLS.has(...) || !capabilities(...).tools`; update README/docs to match the live registry and the opt-in Venice guest code.

---

## Checked and found fine (no finding)

- Direct task prompts stay tasks: `write a script that prints hello`, `make a file called notes.txt`, `fix the bug in lib/x`, `fix lib/x.mjs`, `debug the function in my app`, `hey fix the bug in lib/x`, `write a python program to sort numbers` all return `chat: false` with the expected reason.
- Exact-reply extraction: verbatim prompts work; a larger task containing “reply exactly” returns `null`; 300-char exact value returns `null`.
- Prompt boundary: 499/500/501 chars behave as coded (500 is still allowed, 501 is `empty or long prompt`, non-chat); arbitrary 498-char `write me a haiku...` stays chat.
- 100k single prompt is kept whole (not silently dropped); history compaction with a giant latest request preserves the latest request verbatim and compacts older turns; `clipDigestRequest` kept budget, never/only, and deadline constraints in a long request.
- Memory limits: `memory.mjs` caps per-file/total chars with a visible truncation note; `auto-memory.mjs` caps reads to 200 lines / 25 KB, expands `@imports` safely (no absolute paths, no `..`, no symlinks, bounded count/bytes), and never reads outside `root`.
- `chunk-guard.mjs`: duplicate import/declaration/suite, near-copy append, exact duplicate chunk, glued Markdown heading and literal `\n` seam detection/rejection worked on inspection; repairs only touch seams.
- `effort.mjs`: modes, invalid-mode error, and simple/complex selection behave as documented.
- `task-routing.mjs`: chat routes balanced; `fix the bug in lib/x` is not fast; heavy keywords and named source files route heavy; `orderRoutes` keeps guest last and never drops routes.
- `eta-policy.mjs`: unknown/negative/boolean ETA becomes `null`; deadlines are clamped to remaining time; no unbounded wait found.
- `batch-limit.mjs`: only over-limit batches are held and queued, normal multi-file batches run whole.
- `catalogue-refresh.mjs`: empty/bogus refresh keeps the current list; manual pin stays unless absent/availability-filtered; Horde absent-pin demotion keeps the pin in the list.
- `uncensored.mjs`: denylist wins, live rows use tighter rules, negated markers are stripped, allowlist is provider-bound; `directModels` filters aligned stock and key-gated per-model entries.
- `failover.mjs`: guest route is pin-only by default, one guest call per turn, park/cooldown paths exist; no key-requiring route was found injected into a keyless plan by routing.
- `guest.mjs` runtime (apart from docs): default chain is keyless (Inferway, Horde, Kilo) and `guestChat` passes empty env to keyless rungs; Venice only joins with both opt-in flag and key.
- `exchange/escrow.mjs`: double release is rejected (`escrow is released, cannot release`), escrow ledger returns to zero after release, states are checked before transitions.
- `exchange/orderbook.mjs`: price-time ordering, self-trade prevention (`self-trade skipped`), FOK rejection when self orders would be the only liquidity, market-buy-by-budget partial fill, and `toJSON`/`fromJSON` raw-unit persistence behaved as documented.
- `exchange/ledger.mjs`: unbalanced entries and protected-account negatives are rejected; `verify()` and `fromJSON()` reject corruption.
- `exchange/amm.mjs`: positive amount checks, constant-product quote, slippage guard, share sum validation on restore; `isqrt` is exact.
- `exact-decimal.mjs`: safe-integer-only number parsing, 18-place strings, half-away-from-zero division, rounding bounds errors.
- `real-tx.mjs`: local test runners (`node --test`, `npm test`, jest/vitest/mocha/pytest) are rejected as real tx commands; a simulation-only command does not satisfy the real tx gate; a command with no tx hash fails as `failed`; BTC needs confirmations >= 1; SOL `processed` is not confirmed.
- `business-money-lane.mjs`: invoice negative/range quantity refusal, discount/deposit/flat-fee mods are consumed or refused; invoice/lump-sum paths exist; write is verified by re-reading. (The separate payout-policy negative-payout issue is finding 3.)
- `big-build.mjs`: stub markers, substantive-line ratio, duplicate ratio, minimum lines, and test-file coverage checks are present and refuse stub/padded builds at the finish gate.
- `build-budget.mjs`: `--build-budget`/env override clamped to max, huge-input default 30 min, `waitForBuildBudget` clamps provider wait and step ceiling to the remaining budget.
- `finish-checks.mjs`: placeholder/not-implemented files, missing deliverables, failing script runs, non-JSON stdout, exact report lines, proof-token format, and placeholder text are detected; a failing verifier is returned as issues, not turned into pass.
- `fast-verify.mjs`: batched syntax parse falls back to `node --check`; test fast path requires `status === 0 && passCount > 0`, and callers (`swarm-lane`, `big-task-lane`) reject `passCount === 0`; a stub `echo ok` test script returns `passCount: 0` and is rejected.
- `finish-early.mjs`: only narrow fix tasks with harness pass and no pending checks can early-finish; multi-part prompts and >8 changed files are excluded.
- `deliverable-discovery.mjs` / `deliverable-text.mjs` / `evidence.mjs`: porcelain parsing, PDF/OOXML text extraction bounds, source ranking, money/placeholder claim checks, and real-evidence validation are present; no silent pass found in the inspected paths.
- `/help` entries are grouped and cover the listed commands; `/tools` filters by name/purpose; `/doctor` reports memory files, caps, MCP errors, and tool/model summary. (The `/model-info` tool claim is finding 8.)
- Context memory compaction: digest keeps requests, changed/read files, commands with exits, todo board, automatic verification failures, and redacts secrets/URL queries; `validateModelSummary` enforces headings and grounding.

---

## Top 5 to fix first

1. Exchange fill settlement throws after moving base (finding 1) — real stuck funds and free base asset.
2. Real-tx confirmation/request truth (finding 2) — a fake hash plus the word “confirmed” shows as a confirmed transaction, and a plain real-tx ask is not gated.
3. Chat intent both directions (finding 4) — `give me a script` gets no tools; non-English and greeting-extras chat get the task path.
4. Payout policy negative payouts (finding 3) — negative amounts are computed and accepted by the finish gate.
5. Promise-only/formatting false rejects (finding 5) — “Sure!”, “OK.” and “Done.” are real answers but are rejected or erased in chat.

Also next: single oversized prompt on 4k Horde (finding 6), app-gen valid-spec test failure (finding 7), and README/guest/model-info drift (finding 8).

## What I need from you

- Nothing blocking for this report.
- For fixing finding 1, confirm whether taker fee should come out of the buyer’s quote amount (maker gets quote minus maker fee, house gets both fees) or be charged as a separate locked amount. The current code says “fees taken from the quote side” but locks/charges differently.
- For finding 3, confirm the exact intended `roundHalfUp` rule for negative intermediate values (fee+tax > gross) or whether such a policy should simply be refused.
