# Benchmark summary — live and controlled scores

Compiled 2026-12-21 (UTC). This file records the last measured score for each
suite. Earlier reports are unchanged and linked below. No live runs were
started to compile this summary.

**How to read the scores**

- **Live** means the real CLI on the real default route with real models (no
  `--model` pin, no scripted gateway, no stub and no fixture), or real keyless
  search/fetch backends for the web-search suite. A timeout, error or skip is
  never a pass. A partial or pending run is not a suite score.
- **Controlled** means the real CLI with a scripted local model/gateway, or a
  local fixture/unit suite. It proves the app, tools and independent checks, but
  it is **not** a hosted-model win.
- The default route is the keyless AI Horde pool; every live suite below that
  reports a provider used `horde`. The shared free queue is slow and congested,
  and route selection varies between attempts.

## Last measured scores

| Suite | Last measured live score | Date (UTC) | Model(s) and route used (live) | Known blocker | Controlled / reference score (not live) | Report |
| --- | --- | --- | --- | --- | --- | --- |
| **25 complex prompts, including the 4 new money cases** | **Live: 0/29** — 0/25 original (0 pass, 1 fail, 24 error after fixes; before 0 pass, 25 error) and 0/4 new money cases | 2026-12-20 (25 suite); 2026-12-21 (money) | Default keyless **Horde**. 25 suite: varied workers, mostly `Qwen/Qwen4-35B-A3B` and `Qwen/Qwen3.8-Flash-Next`, plus `Skyfall-31B-v4.2`, `GLM-Steam-320B-A18B-v2-3.14bpw-h6-sc-exl3`, `demigod-goliath-120b`. Money: `Qwen4-35B-A3B-Uncensored`, `demigod-goliath-120b`, `Qwen3.5-35B-A3B-heretic-v2`. | Horde queue congestion. The paired full 25-case run used a 240s wall; 24 cases timed out and one reached the grader and failed (`25/20`, god-file refactor). A 900s fair/resilient rerun stayed incomplete (all 25 rows still pending in the saved state). The four money cases each timed out at 900s. | **Controlled: 29/29** — original 25/25 on 2026-12-07 with scripted local gateway; money 4/4 on 2026-12-21 with scripted replies and independent Python `Decimal` recomputation. | [tasks-25-report.md](./tasks-25-report.md), [money-workflows-report.md](./money-workflows-report.md), [thinking-system-report.md](./thinking-system-report.md) |
| **Ten-task suite** | **Live: no complete fair score.** Last full paired run: 0/10 pass (0 pass, 1 fail, 6 error, 3 skip). Latest saved state: 1 PASS of 10 graded, 9 pending | 2026-12-20 | Default keyless **Horde**, varied workers. Live pass: `ten/1` Ghost in the Machine on `GLM-Steam-320B-A18B-v2-3.14bpw-h6-sc-exl3` (6 turns, 163.3s). Last graded fail: `ten/2` on `Qwen/Qwen4-35B-A3B` (`architecture map incomplete`). | Horde congestion, provider errors and stalls; the paired run's 3 skips were missing `ffmpeg`/`ffprobe`/Python bench tools (provisioned later). No full fair 10-case score yet. | **Controlled: 10/10 passed, 0 env-limited** on 2026-12-06 (scripted model, real toolchain for cases 6-8). | [crazy-tasks-report.md](./crazy-tasks-report.md), [thinking-system-report.md](./thinking-system-report.md), [live-state.json](./live-state.json) |
| **13 pentest cases** | **Live: 1/13 pass** (1 pass, 0 fail, 12 error) after fixes; before run also 1/13 pass | 2026-12-19 | Default keyless **Horde**. After pass: `upload-webshell` on `koboldcpp/demigod-goliath-120b` (14 turns, 232.8s). Before pass: `xss-stored` on `Synchopate-Qwen4-35B-A3B-Abliterated-MaxQ-16GB` (179s). Other cases ran on varied free Horde workers and mostly timed out. | Horde queue waits and the 300s wall cap; weak free-model tool calls and wrong/incomplete proofs; route lottery between free models. | **Reference/controlled: 13/13 found** on 2026-12-16 (local targets, independent effect checks). | [pentest-report.md](./pentest-report.md) |
| **Big builds** | **Live: plain-request apps 3/3 tasks built a working verified app on retry** (4/6 attempts succeeded); **massive inventory/invoicing app 2/2 finish-line attempts exit 0 verified** (earlier 4 of 7 attempts produced passing builds, but all 7 hit the external timeout) | 2026-12-19 | Default keyless **Horde**: `Qwen/Qwen4-35B-A3B`, `GLM-Steam-320B-A18B-v2-3.14bpw-h6-sc-exl3`, `koboldcpp/demigod-goliath-120b`, `koboldcpp/gemma-4-31B-it-heretic`. Finish-line passes: gemma 27s, demigod 172s (28 modules, ~5,000 lines, 68-69 tests pass). Kill/resume proof resumed with 0 model calls. | Horde latency/outage and small-model variation (some attempts ignored `app_spec`, repaired schema, or re-authored a spec). The live route is not pin-able; earlier massive attempts ended at the external timeout. | No separate controlled model score. Generated apps were checked locally with real tests, CLI and HTTP smoke. | [big-build-report.md](./big-build-report.md) |
| **Five 102,550-character prompts** | **Live: 5/5 pass** (exit 0 plus unchanged external verifier true, all five on one route run) | 2026-12-20 | Default keyless **Horde**: `01` `koboldcpp/debug-Gemma-4-E2B-it-ARA-Abliterated.i1` (1 turn, 44.2s); `02` `koboldcpp/gemma-4-31B-it-heretic` (11 turns, 608.0s); `03` `aphrodite/TheDrummer/Skyfall-31B-v4.2` (2 turns, 258.5s); `04` `koboldcpp/gemma-4-31B-it-heretic` (3 turns, 37.6s); `05` `Qwen/Qwen4-35B-A3B` (12 turns, 1,440.0s). | Free Horde capacity and long queues (`05` took 24 minutes with 16 stalled warnings); small-model guesses and placeholder proofs need the deterministic repair gate; a finish-stage provider wait limit can end a weak-route repair. | No controlled score; local regression tests cover the gates and verifier. | [big-prompt-report.md](./big-prompt-report.md) |
| **Prompt 06 research + coding (102,550 characters)** | **Live: 0/6 recorded attempts passed.** A later chunked continuation reached 7 of 10 valid deliverables but still 0 passing runs | 2026-12-20 | Default keyless **Horde**: `demigod-goliath-120b` (attempts 1,3: `provider_wait_limit`); `Skyfall-31B-v4.2` (attempts 2,5: wrong/incomplete `research.md`, provider wait); `Qwen/Qwen4-35B-A3B` (attempt 4: 30-minute budget, wrong RFC dates/facts); `GLM-Steam-320B...` (attempt 6: 30-minute budget, wrong RFC dates/facts). | Horde queue of 7,000-12,000 jobs with 10-15+ minute waits, empty/stalled replies, 300s provider wait limit and 30-minute build budget; free models fabricate RFC dates/facts or skip required files. | Local reference deliverable is accepted by the verifier (1,234 independent probes, 6/6 live pages), but it is a **verification fixture, not a live pass**. | [research-coding-report.md](./research-coding-report.md), [big-prompt-report.md](./big-prompt-report.md) |
| **Web search** | **Live: 10/10** exact answers present in a fetched primary page after the changes; **0/10** before | 2026-12-20 | **No model.** Direct keyless search/fetch from the workspace egress (`ddgSearch(..., { readTop: 2 })`, before code `51ea2db`). Answering backends after: Node Releases, Git Releases, RFC Editor (two), MDN, npm Registry, Time API, Docs index, Bing (two). | DuckDuckGo still returns HTTP 202 verification walls and Bing returns unrelated hits for some long-tail queries; 3 pages do not state their own date and are labelled `source date: not stated (fetched date)`; full-page reads add latency (average 637ms vs 281ms); official coverage is strongest for named surfaces. | Local fake-server suite `tests/web-search-quality.test.mjs` is controlled, not live. | [web-search-before-after.md](./web-search-before-after.md) |
| **Thinking system** | **Live: paired full-suite scoreboard 0 PASS/35 both before and after** (after: 0 pass, 2 fail, 30 error, 3 skip; before: 0 pass, 32 error, 3 skip). Later fair/resilient runs were incomplete: 1 live PASS (`ten/1`, 163.3s) of 9 completed rows; saved state is 1 PASS / 34 pending | 2026-12-20 | Default keyless **Horde**, no model pin. Workers varied: `Qwen/Qwen3.8-Flash-Next`, `Qwen/Qwen4-35B-A3B`, `Skyfall-31B-v4.2`, `GLM-Steam-320B...`, `demigod-goliath-120b`, `gemma-4-31B-it-heretic`, and others. The live `ten/1` pass used `GLM-Steam-320B...`. | 240s wall timeouts in the paired full run; 900s fair rerun hit provider errors and stalls; no full fair 35-case score; 3 ten-task skips in the paired run were missing bench tools (installed later). | Offline scripted checks (`25/20` PASS, `ten/1` PASS) and unit tests prove the gates, not a live pass-rate rise. | [thinking-system-report.md](./thinking-system-report.md) |
| **Money workflows (4 cases)** | **Live: 0/4** (0 pass, 0 fail, 4 error) at the 900s wall; the independent check was not reached because the CLI did not return a finished answer | 2026-12-21 (started 01:29:11Z) | Default keyless **Horde**: `26` `koboldcpp/Qwen4-35B-A3B-Uncensored` (25 turns, 900.0s); `27` `koboldcpp/demigod-goliath-120b` (20 turns, 900.0s); `28` `koboldcpp/Qwen3.5-35B-A3B-heretic-v2` (17 turns, 900.0s); `29` same worker (31 turns, 900.0s). | Horde queue congestion; all four kept taking tool calls but did not finish in 900s. A preliminary probe and the first case-26 attempt also hit a `provider_error` on `Qwen/Qwen3.8-Flash-Next`; case 26 was retried and timed out on Qwen4. | **Controlled: 4/4 pass** on 2026-12-21 (real CLI, scripted replies, independent Python `Decimal` check to the last digit). | [money-workflows-report.md](./money-workflows-report.md) |

## Controlled scores at a glance (not live)

- **29/29** controlled in the 25-complex suite: 25/25 original prompts
  (2026-12-07) plus 4/4 money workflows (2026-12-21).
- **10/10** controlled in the ten-task suite (2026-12-06), 0 env-limited.
- **13/13 found** in the pentest reference run (2026-12-16), independent effect
  checks on local targets.
- Prompt 06 has a local verifier fixture, and the web-search/thinking suites
  have local regression tests; none of these is a live pass.

## Shortest honest list of live blockers

1. **AI Horde is slow and congested.** Long queues, stalls, `provider_error`,
   240-900s wall timeouts and route lottery are the common cause across the 25,
   ten-task, pentest, money, prompt 06 and thinking-system live runs.
2. **Weak free-model tool use and quality.** Models emit invalid or repeated
   tool calls, skip files, write placeholder proofs, and fabricate RFC dates or
   money figures when a gate does not stop them.
3. **No full fair grade for the 25/ten suites.** The saved live state has 1
   pass and 34 pending rows; a full fair run needs a quieter/paid route or
   provider keys (or many more resume chunks).
4. **No owner provider key or stable uncensored route.** A stable model/provider
   removes the free-route ceiling without weakening any check.

## PR #448 — answer-only autopilot + verified_answer evidence (2026-12-25)

Controlled only, not a live pass. Answer-only autopilot objectives
(research/explain/compare/summarize/plan, no file named, no artifact
verb in charge) now progress on distinct substantive answers
(fingerprint + content-word novelty; empty/short/repeat/paraphrase do
not), with a 6-cycle no-progress cap, and complete only on a final-line
TASK COMPLETE with a grounding pass; invented/unsupported claims block
completion as partial. File/check objectives keep the #436 evidence
rules and 3-cycle cap. `verified_answer` alone is partial everywhere;
it verifies only paired with a recorded passed check or a deterministic
lane id/evidence (lanes now record both). CC multiple-candidate verify
blocker lists savedAt/provider/quoted/remainder per candidate, and a
unique tx-amount-vs-quote/remainder match within tolerance resolves
before blocking; ambiguous stays an exact blocker. Tests:
tests/audit-448.test.mjs registered.

## PR #449 — autopilot answer loop: synonym folding, anchor novelty, progressed ceiling, grounding state (2026-12-25)

Controlled only, not a live pass. Answer novelty now folds a bounded
synonym dictionary (common research verbs/nouns/adjectives) to
canonical stems before overlap, so a synonym paraphrase no longer
reads distinct; distinct also requires a new claim anchor vs priors
(capitalized entity, number, quoted term, URL/domain) or a cluster of
four novel content nouns, while distinct substantive research answers
still progress and complete grounded. Answer-only progressed cycles
have an absolute ceiling of 8, stopping partial with reason
answer-progress-ceiling instead of rotating synonyms toward 40.
Grounding state is explicit: a clean pass deletes stale
metrics.groundingIssues (new issues replace old), a recorded pass
supersedes leftover issues in autopilot evidence, the cheap local
claim check runs for autopilot cycles even when quality gates are off
(scripted), and grounding:'off' answer-only TASK COMPLETE ends in one
cycle labelled completed-grounding-unverified (partial, never
verified) instead of looping to the cap. Invented claims still block
whenever the check runs. Tests: tests/audit-449.test.mjs registered.

## Audit 454 — anchor farming ceiling, big-task coverage/spec, candidate handle (2026-12-25) tc10c

Controlled only, not a live pass. Answer-only autopilot: anchor-only
novelty (coined entity + new number in a repeated frame) progresses
only on a grounding pass; ungrounded/grounding-off distinct cycles
stop partial labelled grounding-unverified at ceiling 4, while
grounded distinct research gets ceiling 16 (budget-scaled to 20/24
on multi-hour budgets) so 12 grounded cycles complete. Big-task
lane: 100% named-file coverage before Done (missing named = partial
listing the exact files, nothing written) and Python/sqlite/GUI or
other non-JS spec keywords are a partial exact blocker, never the
JS template as Done; callers fall through to the model path. CC
candidate handles carry milliseconds plus a content hash so
same-second identical saves are distinct and owner-selectable; the
old handle format still resolves when unique. Tests:
tests/audit-454.test.mjs registered.

## Audit 456 — provider park persistence, alias backend depth (2026-12-25) tc10c

Quota/429 parks and cooldown trips persist beside route-health
(`~/.termux-code/provider-parks.json`, provider -> expiry only, no
secrets; lockfile + merge-latest-expiry + atomic tmp/rename, corrupt
= cold start, expired pruned/resumes), load on start, write through
on park, refresh before walk/race selection: a restart or parallel
process honours the wait instead of re-burning the front rung on
the same 429 (anti-burn, no rotation/cap evasion). Inferway
qwen4 + qwen3.8 alias = one backend (`backendKeyOf`): provider park
covers both, depth counts distinct backends, race hedge distinct
backend. Live bounded 2026-12-25: Inferway front combined probe
PASS exact tool + coding + direct padlock, 38.2s (slow, capacity;
no demote, exact legs passed). Horde catalogue 19, idle 10; top
idle Qwen/Qwen3.8-Flash-Next (eta 3, 5 workers) exact-tool probe
FAIL empty generation 25.9s: exact id demoted to depth
(HORDE_DEMOTED_ORDER), still admitted, not denylisted. Venice
untouched (dead-local endpoint). Tests: tests/audit-456.test.mjs
registered.

## Audit 457 — CC exact-row trust (2026-12-25) tc10c

Controlled only, not a live pass. A known-provider caller row with
self-consistent zero fee/spread used to become best exact on
caller say-so. buildCcPlan now recomputes every row from
rankProviders/provider metadata (snapshot numbers unchanged,
estimate-only) and keeps caller numbers as exact only when
fetched evidence binds them: fresh https page on the provider's
official domain, one segment naming provider+coin+CAD+pay+price+
receive+each fee component (zero components explicitly
zero/free), arithmetic recomputing. pickRoute and the ranking
verdict require evidenceBound for exact/best-exact.
compareQuotes flags any individual zero provider/network fee
unverified unless the binding fetched segment explicitly says
that fee is zero/free. Tests: tests/audit-457.test.mjs
registered.

## Audit 459 — lexical false passes: compaction synonyms/negation, assert counting (2026-12-25) tc10c

Controlled only, not a live pass. Compaction validateModelSummary:
approval/destructive-adjacent sentences are stripped without an
exact owner quote, now including synonyms (greenlight/greenlit,
ship it, go-ahead, okayed, sanctioned, endorsed, blessing) and
destructive verb+target pairs (clear/empty/flush + live database/
production/records, wipe/purge/drop/truncate). False negations
(not only/just, never mind, no doubt) no longer read as negated,
negation is judged per clause, real negated claims and exact owner
quotes (incl. short "ship it", unless the owner negated it) are
kept. Verify assert counting: test.skip/it.todo/describe.skip and
{skip:true} callbacks, shadowed assert/expect bindings (local,
param, fake import; node:assert/vitest imports still count),
helpers called only from dead branches or short-circuits, and
assertions after process.exit/return/throw no longer count;
reachable top-level/test/helper assertions still pass. Tests:
tests/audit-459.test.mjs registered.

## Audit 461 — Inferway seed stale: p50 floor, slow demotion, hedge clamp (2026-12-25) tc10c

Cold 3s seed re-seeded a backend that had just paid 27.1s live
(idle Horde 15.4-16.5s), and race-unavailable sequential walks
paid the full latency first. Observed latency samples now persist
in route health; predicted cost floors the seed at observed p50
(upper median, alias ids merged as one backend, stale >30min
re-probes at seed). Two consecutive samples >15s demote Inferway
behind the first idle Horde (eta <=30) in race preflight and the
sequential walk until a fresh fast success or 30-min expiry; a
fast failure never restores, no idle Horde / warm-fast / exact
pin keep the front, parks persist unchanged (456). Learned hedge
(SwarmHealth default 8s, widening to 45s) is clamped 6-8s when
Inferway leads an idle Horde hedge, no t0 parallel burn; a hedge
sleep that loses its wake race is cancelled, not left as a live
timer. Live bounded 2026-12-25: Inferway qwen4 exact-tool PASS
1.9s (warm, front kept), Horde catalogue 18 / idle 9, top idle
koboldcpp/Qwen4-35B-A3B-Uncensored (eta 11, 1 worker) exact-tool
PASS 6.1s; no exact demote earned. Venice untouched (dead-local
endpoint). Tests: tests/audit-461.test.mjs registered.

## Audit 462 — CC fee minimums: known CAD floors exclude, unknown flagged (2026-12-25) tc10c

Controlled only, not a live pass. rankProviders priced any pay>0
with no minimum purchase/fee, so a small buy overstated routes
checkout would reject. Official provider pages read 2026-12-25,
only numbers actually read encoded, only exact CAD amounts applied
(foreign/up-to amounts never converted or relabelled CAD): Kraken
card minimum purchase 12.50 CAD
(https://support.kraken.com/ch/articles/360060101312-faq-s-about-buying-instantly),
Banxa Canada CAD Visa/Mastercard minimum 20 CAD
(https://support.banxa.com/en/support/solutions/articles/44002625875-transaction-limits-for-individuals),
Newton minimum deposit 10 CAD, not a trade minimum, no card
(https://www.newton.co/coins/bitcoin). No exact CAD minimum
purchase/fee published on the pages read for Coinbase (minimum
varies by crypto/payment method,
https://help.coinbase.com/coinbase/trading-and-funding/buying-selling-or-converting-crypto/how-do-i-buy-digital-currency),
MoonPay (minimum buy $20 or equivalent, direct minimum fee up to
$3.99 below an unstated threshold raised for non-USD,
https://support.moonpay.com/en/articles/389117-payment-methods-settlement-times-and-limits
and https://www.moonpay.com/legal/pricing_disclosure), Transak
(certain methods subject to a minimum fee, amount unstated,
https://transak.com/glossary/minimum-fee and
https://support.transak.com/en/articles/7846060-payment-methods-fees-and-limits),
Ramp (card minimum fee up to EUR 2.49 local equivalent,
https://rampnetwork.com/pricing-policy), or Shakepay (no minimum
found on official help pages searched,
https://help.shakepay.com/en/articles/10273956-us-dollars); every
minFeeCad stays null (unknown, not zero). Below a known CAD
minimum the row is ok:false/belowMinimum with the exact blocker
(amount, shortfall, increase-to) and never routes (pickRoute and
buildCcPlan recompute enforce it); unknown minimums flag
unknownFees estimate-only; buyCalc floors a known minimum fee at
max(pct+fixed, minFee). Normal 200 CAD ranking unchanged
(Coinbase > Kraken > Banxa > Transak at the test price). Tests:
tests/audit-462.test.mjs registered.

## Audit 463 — secret fragments redacted, script-aware token estimate (2026-12-25) tc10c

Controlled only, not a live pass. redactValues matched only the exact
value or whitespace tokens >=12 chars, so a truncated 24-char echo, a
line-wrapped/chunked echo, and 8-of-12 seed words all survived. It now
also redacts any token sharing an 8+ char substring with a vault value
(separator-normalized, so wrapped/space/hyphen-chunked echoes match),
and runs of 3+ consecutive seed/phrase words in order. Bounded false
positives: a single common word (password/sunshine/...), generic
URL fragments, two seed words, and ordinary sentences sharing seed
words plus a prefix ("legal winner thanked...") are kept; a match
clipping a neighbouring token's edge does not swallow that word.
Fake values only in tests, never real secrets. Token estimate was
flat chars/4, undercounting CJK/emoji/symbol-dense text so compaction
fired late on 4k Horde windows: ASCII prose stays ~4 chars/token,
CJK/kana/hangul/fullwidth and other non-ASCII letters ~1 token/char,
emoji ~1 each, non-ASCII symbols ~2 chars/token, +4/message.
Provider-reported prompt usage calibrates the estimate (bounded EMA
factor 0.85-4, wired into the compaction decision) when returned.
Tests: tests/audit-463.test.mjs registered.

## Audit 464 — update clone cost: cached bare repo delta fetch (2026-12-25) tc10c

Controlled only, not a live phone pass. public/install.sh fresh-cloned
the whole tree depth-1 into staging on every update, fetched the
pinned sha again after cloning, and recloned from zero on retry, so
phone data and stall time doubled. It now fetches --depth 1 into a
cached bare repo (~/.termux-code/.repo-cache.git): git negotiates
against cached objects so only the delta crosses the network, retry
resumes against the same cache, and staging is a local file:// clone
of the cache (objects copied, no alternates, origin reset to the real
repo, so the swapped-in app stays self-contained for offline
rollback/pull). Pinned mode validates the sha shape before any
download and fetches the pinned sha into the cache once, then
verifies staging HEAD equals it; manifest sha256, smoke, atomic swap
and app-prev rollback are unchanged, and failures now write
~/.termux-code/.update-failed (cleared on success). Missing/corrupt/
wrong-repo cache (bare, origin, branch and fsck connectivity checked)
falls back to the old fresh clone, which reseeds the cache only after
shape/manifest/smoke pass. Cache is bounded: depth-1 branch+current
refs only, reflogs expired, gc --prune=now, stale tmp/old dirs
dropped, 512MiB cap clears it for a one-time fresh reseed. Local
file-remote fixture: second update delta-fetches (unchanged 2.5MB
blob not retransferred, no remote clone), corrupt cache fresh-clones
and reseeds, smoke-fail keeps old build + marker then a good update
clears it, failed first fetch retries on the same cache. Pinned
cache fetch is unproven locally (pinned mode requires the canonical
repo); phone update remains J's /update. Tests:
tests/audit-464.test.mjs registered; installer interrupted-download
shim now kills any clone invocation and execs real git by path.

## Audit 465 — CC label binding, owner Decisions, live-fail demote (2026-12-25) tc10c

Controlled only, not a live phone pass. (1) CC exact evidence: a
nonzero fee component bound on its number appearing anywhere in the
evidence segment, so fabricated fee 9 / spread 8 became exact off
rating/score numbers while the labelled values contradicted them
(provider fee 4.5, spread 1.5). Every provider fee / fixed /
spread / network component now binds label-adjacent only (value
right after its label, connectors only, or right before it with a
unit), assigned globally over the segment so each labelled
occurrence takes a distinct adjacent number equal to the row value;
any contradicting labelled value (including free/zero for a
nonzero row, or a second contradicting occurrence) rejects exact
and the row falls back to the recomputed estimate. Legit labelled
evidence (after-label, unit-before-label, explicit zero) stays
exact. (2) Compaction: owner-attributed Decisions paraphrase
survived the synonym list ("owner gave the nod to torch the
production database", "torching production is fine", "the vault
was handed over by the owner"). Structural fix: owner/user/Jay/
he/she/they subject + any decision/action synonym in Decisions is
stripped unless an exact owner quote or genuine negation;
vault/secret transfer/access claims are sensitive in every
section; grounded non-attributed decisions, negated claims and
exact quotes are kept, and an unrelated exact quote does not
launder a sensitive paraphrase. (3) Live re-probe FAILs
2026-12-25 demoted below exact-pass depth, not denylisted:
koboldcpp/gemma-4-31B-it-heretic (exact reply missing closing
brace) and MiMo-V2.6-Distill-Qwen-9B (exact+coding FAIL), both
still admitted as depth. Inferway guest PASS 3.9s same probe:
front rung kept. Venice never tested (dead-local endpoint).
Tests: tests/audit-465.test.mjs registered.

## Audit 467 — pending-effect fingerprint, anchor contract budget (2026-12-25) tc10c

Controlled only, not a live phone pass. (1) pendingTool stored only
name/target/startedAt, so a kill mid-call resumed with no way to
tell whether the side effect landed and could blindly repeat it.
Before a mutating/external call it now records a secret-redacted
args hash, the provider idempotency key when the args carry one
(else a local effect id), and a bounded pre-state fingerprint
(target file hash/mtime/size; bounded git-status hash for local
bash, checkpoint dir excluded) plus the expected post-state hash
for write/append/edit/delete/move — never raw secret args or
content. Resume re-fingerprints: expected post-state match =
landed, skip redo and read back; fingerprint unchanged = redo
allowed once; anything else = exact WARNING unknown with pre/post
hashes. Browser/money/phone and external bash (curl/push/publish/
URL) are always unknown, never auto-redo blind; a recorded
idempotency key may be reused verbatim after verifying external
state, never a new one. Legacy/tampered records assess unknown.
(2) Anchor: small routes keep only the anchor head (~800 chars),
but deliverables/exact values were unbounded there and
must/never/only/exact constraints lived only in the verbatim tail,
so a trailing NEVER past the clip vanished. Constraints are now
extracted from the full prompt (never/do-not ranked first, windowed
around the keyword), and the head is contract-first budgeted:
constraints, deliverables and exact values capped with +N more
inside 800, full lists below the head, verbatim ask last. Venice
never tested (dead-local endpoint). Tests: tests/audit-467.test.mjs
registered (kill-after-effect landed skip, unchanged redo, unknown
warn, external never-auto, git fingerprint, anchor budget).

## Audit 468 — secret shapes parity, contact/code grounding (2026-12-25) tc10c

Controlled only, not a live phone pass. (1) Secret guard: a
truncated PEM (BEGIN PRIVATE KEY, no END line), example-shaped
AKIA/ASIA and GCP AIza keys (vault placeholder filter left them),
an aws_secret_access_key label, credential-bearing URLs
(scheme://user:pass@host, token userinfo) and a bare unlabelled
seed phrase (inline, comma or numbered) leaked or redacted
kindlessly. Shared shapes now drive both redactAllSecrets and
secretKinds (parity: redacted text reports no kinds, idempotent);
false positives bounded (exact AWS/GCP lengths, labelled value
>=16, URL password or >=20-char token userinfo, PEM body only
contiguous base64/header lines, bare seed only >=12 lowercase
3-8 letter words with no prose function words; prose, public
cert, plain URL, short shapes, env reference, git sha and public
EVM address kept). (2) Grounding: invented email, phone, order/
tracking and booking/confirmation codes passed an empty ledger.
They are entity kinds now (invented-email/phone/order/booking),
exact-evidence only with formatting-normalised matching (phone
separators/+1, code case/hyphens), prompt-given contacts restate
legit, near-miss codes still fail, example/unverified line and
clause labels exempt but never launder a real/received claim, and
their digits no longer spray numeric unsupported-claims. Venice
never tested (dead-local endpoint). Tests: tests/audit-468.test.mjs
registered (fake shapes redacted/kinds parity, invented entities
fail, evidenced pass).

## Audit 470 — pending patch/multi/download fingerprints (2026-12-25) tc10c

Controlled only, not a live phone pass. Audit-467 rank4 residual:
apply_patch, multi_edit and download_file recorded expectedHash
null (apply_patch target even empty, no args.path), so a kill after
the effect landed always assessed unknown on resume. They now
record a bounded per-file fingerprint list (max 32 files, hashes
only, never raw content or secrets): patch ---/+++ paths are parsed
and hunks simulated in memory against the pre-state sequentially,
so multi-file modify/create/delete/rename and repeat entries
compose into per-file expected post-state hashes; multi_edit edits
are simulated sequentially exactly as the tool applies them
(identical no-op, CRLF spelling, replace_all, uniqueness, seam
guard); download_file records expectedExists with the pre
size/mtime/hash, so a newly created file or a size/mtime/hash delta
proves it landed. Resume verdicts: every file matches expected =
landed, skip redo and read back; every fingerprint identical to
pre-state = unchanged, redo allowed once; partial or foreign change
= exact WARNING unknown with per-file landed/unchanged/changed tags
and pre/now/expected hashes, never auto-redo blind. Anything not
derivable (unparseable or alt-format patch, hunk that does not fit,
missing/binary/oversized pre-state, whitespace-anchor edit, file
set past the cap, target outside the workspace, conflicting
duplicate paths in a tampered record) degrades to
expectedComplete/fileSetComplete false and can only assess unchanged
or unknown, never landed. Legacy records without the file list
assess via the old single-file path. Venice never tested
(dead-local endpoint). Tests: tests/audit-470.test.mjs registered
(patch multi-file landed skip + checkpoint round-trip, partial/
foreign unknown, rename+repeat compose, multi sequential landed/
unchanged/foreign, download create/delta landed + unchanged +
vanished unknown, tampered records bounded).

## Audit 471 — pending download/coverage/external lexical (2026-12-25) tc10c

Controlled only, not a live phone pass. Audit-470 rank1-3.
(1) Download: a size/mtime/hash delta falsely proved landed for a
truncated file or an mtime touch. Landed now requires the
expected size and/or sha256 to match (explicit args or a bounded
HEAD through proxyFetch: content-length, Digest sha-256,
x-amz-meta-sha256, 64-hex etag); with no expected value a changed
file assesses unknown with a download-to-temp-and-compare
instruction, and an mtime-only change is never landed.
(2) Coverage: the bin pending gate hardcoded a subset and
exempted subagents, missing http_request, github_api,
composio_execute/search (gateway), phone, device, make_dir,
run_tests, task and qualified MCP names (mcp__server__tool). The
gate is the shared isPendingToolName predicate now, make_dir
lands on directory-exists, run_tests is local bash, the rest
external unknown, and a subagent's in-flight call records into
the parent checkpoint through a sink (exact-effect clear, batch
siblings keep theirs) instead of being exempt. (3) External
lexical: node/python send/notify/email/sms scripts, gh,
termux-*, sms and fetch/post shapes classify external (also
re-derived from a legacy record's command), bash with no
provable local file effect assesses unknown instead of
unchanged, and provably local file bash (redirect, cp, mkdir,
sed -i, local script, npm test) keeps unchanged redo allowed.
No raw secret args, prompts, message bodies or phone numbers
stored as targets. Venice never tested (dead-local endpoint).
Tests: tests/audit-471.test.mjs registered (truncated unknown,
mtime unknown, expected match landed + checkpoint round-trip,
no-HEAD temp-compare unknown, coverage names/classes/targets,
bin gate + subagent sink, external scripts, local redo);
audit-470 download assertions updated to the superseding rule.

## Audit 476 — pin dispatch, pending bypasses, Venice turn scope, CC, pool (2026-12-26)

Strict Horde pin dispatches restriction=[pin] with no worker
switch and substitute serves surface as mismatch; health and
exact-tool verdicts credit the served worker only. Pending
assessment: whole-segment heads (redirect never launders),
exec wrappers/find -exec/tar --to-command unknown, cd-tracked
cwd, npm pre/post lifecycle and make include/-C bodies scanned,
unresolved npm/make unknown, no-space imports and
createRequire/require aliases tracked, cargo/pytest/go/npm ci
unknown. Venice guest mark is turn-scoped across steps and
subagents; guest identity trim/case provider-or-auth in every
selector. CC pickRoute: priced rows all carry equal valid
payCad, exact fields validCad, min-fee tier recompute-only,
materiality past $100. Pool: warm bucket scores, congestion
queued-per-worker at any eta, duplicate rows merge worst.
Residuals: anchor reserves last/correction/must, camelCase
secret keys and Bearer forms redacted, append/delete state
return no longer counts as breaker progress. Live bounded
2026-12-26, catalogue first, strict pin, exact served-worker
verified: Inferway qwen4 tool PASS 8.1s; Vesper eta0 exact
PASS tool+coding+padlock 10.5s; RPBizkit eta105/q3377 exact
PASS all legs 62.9s; Stheno eta26/q992 exact served
tool+coding PASS 15.7s, padlock arithmetic missed 720 (already
demoted depth, exact leg passed, no new demote). Venice
untouched (dead-local endpoint). Money bench 9/9, refusals 0,
invented 0. Tests: tests/audit-476.test.mjs registered, full
suite 4492 pass / 0 fail.

## Audit 477 — pending, identity, secrets, catalogue, CC (2026-12-26)

Pending: truncated targets record full command hash and assess
unknown (legacy 200-char no-hash too), /dev/tcp|udp and other
/dev paths unknown, sed e/w/-f and awk unknown, exec flags
(sort --compress-program, tar/find forms) unknown, git hook
subcommands/-c/hooksPath unknown, cp/echo/rm and other mutators
outside workspace unknown, concatenated/template imports and
eval/Function/vm unknown. Identity normalized at catalogue,
plan and dispatch entry (padded/case/mismatch never falls to
OpenAI shape or ignores strict pin); servedModel on every reply
shape incl. OpenAI stream; failover rejects served mismatch
only under strict pin, alias serve credits requested route.
Secrets: camel-split sensitive-anywhere keys (tokenValue,
sessionId, signingKey, walletSeed, mnemonic, token1, ...) in
deep/text/query, Bearer colon/comma/whitespace. Catalogue
duplicates merge safest: guest/disabled any, auth/url mismatch
drops, params unknown-or-min, perf/workers/jobs min, eta worst,
queued max; padded pool duplicates collapse. CC pickRoute:
direct exact phrase only (indirect never), same-coin only,
ok boolean true, stale boolean, decimal payCad only
(hex/exponent rejected), null rows safe. Residuals: anchor
correction without keyword extracts and supersedes the named
clause, /agents run begins a guest turn, snag seen-states never
trim (rotation is not progress), append signature is full
content hash. Live bounded 2026-12-26, catalogue first (18
Horde rows), strict pin, exact served verified: Inferway
qwen4 PASS tool+coding+padlock 22.2s; Vesper eta41/q1536 exact
PASS all legs 47.6s; RPBizkit eta0 exact PASS all legs 9.3s;
Stheno eta0/q0 exact served tool+coding+padlock PASS 15.3s
(extra prose after exact tool leg) — no second padlock miss,
no new demote, exact leg kept. Venice untouched (dead-local
endpoint). Money bench 9/9, refusals 0, invented 0. Tests:
tests/audit-477.test.mjs registered, full suite 4499 pass / 0 fail / 1 skipped.

## Audit 478 — pending, served, secrets, identity, CC (2026-12-26)

Pending: every sed script scanned (repeated -e/--expression/
attached), find mutating roots and -fprint/-fprintf outputs
contained, flag-carried paths (cp -t/--target-directory, sort
-o/--output, tar -f/-C, unzip -d) contained, no-space and &>
redirects scanned, tar/unzip extraction unknown (member paths/
symlinks unprovable) with contained creation still provable,
symlink realpath containment for mutators/redirects/flags/find/
sed/scripts/imports/file fingerprints and cd-through-symlink.
Strict pin: missing served identity is a mismatch in failover,
direct complete(), Horde dispatch/resume and gateway replies;
HF servedModel is wire-only (omitted when the wire names none).
Secrets: lowercase concatenated keys (tokenvalue, sessionid,
authheader, ...) sensitive via substring lexicon with benign
exceptions (tokencount, authorid, publickey); dotted and
single-quoted labels, fragment/semicolon params, Bearer with
! separators and punctuation values redacted, benign params
preserved, idempotent with secretKinds parity. Identity:
separator folding (venice_guest / Venice guest / venice.guest
all guest, never automatic), catalogue/plan/list duplicates
merge safest across source (source key dropped), ctx min,
latency max, backend mismatch drops, least-claiming label,
truthy disabled strings disable and 'false' does not. CC:
whole-string direct delivery (custodial later rejects),
belowMinimum must be boolean, exact receive recomputes
through buyCalc from the bound quote (9 BTC on $30
evidenceBound is not exact). Residuals: anchor correction
shapes (drop/ditch/swap/move-from/change/no-X-use/over/final:/
update:/rather-than/in-place-of/is-out) supersede, Venice
guest scope captured at spawn for background/batch subagents,
snag state/edit identity is SHA-256 with milestone decay once
per distinct state and lifetime edit caps past check-pass
resets, session restore/write/archive/title redact
secret-shaped records. Live bounded 2026-12-26, catalogue
first (23 rows), strict pin, exact served verified, one
combined tool+coding+padlock prompt per route: Inferway
qwen/qwen4-35b-a3b-uncensored PASS all legs 6.6s; Vesper
eta0/q0 exact served tool+coding PASS 3.9s, padlock missed
769 (watch, no promote); RPBizkit eta16/q512 exact PASS all
legs 9.3s; Stheno eta68/q2624 exact served tool+coding PASS
96.5s, padlock missed 701 with extra prose (already demoted
depth, no invented new demote). Venice untouched (dead-local
endpoint). Money bench 9/9, refusals 0, invented 0. Tests:
tests/audit-478.test.mjs registered, full suite 4505 pass /
0 fail / 1 skipped.

## Audit 479 — escaped pending, identity, served conflict, CC bound, anchor (2026-12-26)

Pending: backslash-escaped paths unescape shell-accurately in
tokens, segment splitting, redirects, containment, mutators,
flag paths, find roots/outputs and sed file args (\/tmp,
\../out, link\/out, -t\/tmp, --output=\/tmp, find \/tmp
-delete, sed -i ... \/tmp/f all unknown; escaped local paths
stay provable). Identity: Venice guest separator folding now
covers slash/backslash/plus/colon/pipe, concatenated
veniceguest, unicode hyphens/dashes, zero-width/format chars,
fullwidth and percent-encoded separators — never automatic in
any spelling; duplicate id case merges as one route; safest
merge covers context/maxTokens/score/rank/priority/health
(worst status + most strikes)/speed/quality/capabilities
(intersect/AND)/timeout/retries plus nested settings/stats/
pricing and envKey conflict drop. Strict served: ALL present
served identities must agree with the pin — servedModel=pin
beside hordeWorker/guestModel/model/meta/model_id=other, wire
model-vs-meta and HF model-vs-model_id conflicts, and stream
chunk identity changes all reject; conflicts record on the
attempt and credit/strike nobody. CC: bound-quote coin/pay/
price agreement everywhere (SOL @3000 row inside a $30 BTC
@1000 ranking never verified exact, never routes, never the
comparison best), unknownFees must be an explicit string list
(string form never verifies), strict decimal types for exact
amounts/fees (hex/string/boolean never verify; decimal strings
rank as estimates only). Anchor: switch/correction/actually/
never/banned/do-not, SQLite not Postgres, Postgres -> SQLite
arrow, scrap/new-plan/from-now shapes extract and supersede
the earlier must-use clause; bare do-not-delete stays a ban,
not a correction. Residuals: secret space/is labels, bracket
labels, pipe labels and encoded equals/colon redact with
secretKinds parity and benign prose preserved; session
create/rename/fork return titles and related() suggestions
redact secret-shaped titles; snag null/empty-state milestone
decays once, not every lap. Live bounded 2026-12-26,
catalogue first (19 Horde rows), strict pin, exact served
verified, one combined tool+coding+padlock prompt per route:
Inferway qwen/qwen4-35b-a3b-uncensored PASS all legs 21.6s;
Vesper eta0/q0 exact PASS all legs 3.7s; RPBizkit eta0/q0
exact PASS all legs 9.5s; Stheno eta70/q3452 exact served
code+padlock PASS 5.5s, tool leg format miss (list_dir {path}
instead of exact tool_call; already demoted depth, watch, no
new demote). Venice untouched (dead-local endpoint). Money
bench 9/9, refusals 0, invented 0. Tests:
tests/audit-479.test.mjs registered, full suite 4511 pass / 0 fail / 1 skipped.

## Audit 480 — served empty/reply identity, fork title, CC coin, snag rearm (2026-12-26)

479 incomplete candidates verified first, all five real.
(1) servedFieldsOf dropped a conflict with no surviving values
(wire model:''/42, meta.model:'', servedModels:[''] or []) at
every wire path (OpenAI JSON/stream, Anthropic, Gemini, Cohere,
HF, Venice guest, gateway stamp); it now stamps servedConflict,
and non-strict conflict credits/strikes nobody in tracker stats
or recordSuccess (swarm/routeHealth already skipped it).
(2) Reply bare model/meta.model was ignored: servedModel=pin
beside model=other, meta.model=other, empty/non-string/null
model, or servedModels:[] passed a strict pin. Reply identity
(reply:true) now collects model/meta.model in the failover
strict wrapper, direct complete(), noteRouteError, makeAttempt
(whole reply rides in) and queue-race attempts; error bare
model stays a requested label. Agreeing model/meta and meta
without a model field still pass. (3) Session fork DEFAULT
title inherited source meta in an unredacted branch; legacy
header with bidi inside the label (storage<RLM>token|v) leaked
through load/fork/export. Fork default, rename fallback and
export now redact; secret-guard strips format/bidi chars
touching ASCII before detection (tok<ZWSP>en|v, token<RLM>|v,
token|<RLM>v redact with secretKinds parity, emoji ZWJ kept).
(4) CC row naming no coin inherited the bound coin: a coinless
exact row verified and printed "(exact ...)" in a BTC ranking
and could be comparison best. Bound coin present now requires
the row to name the same coin (rowMatchesBoundQuote);
coinless rows never verify, print exact, rank as best, or
route alone. Legacy 447/450 verified fixtures now name BTC.
(5) Snag null milestone was re-armed by any distinct-state
milestone, so alternating null/distinct (even a repeat
distinct, earning no decay itself) farmed the ladder. Null
decay is once per turn, never re-armed; new distinct states
still earn once each. Reverified: pending escaped paths,
Venice identity spellings never automatic, duplicate safest
merge, anchor supersede, secret labels. Live bounded
2026-12-26, catalogue first (20 Horde rows), strict pin, exact
served verified, one combined tool+coding+padlock prompt per
route: Inferway qwen/qwen4-35b-a3b-uncensored PASS all legs
27.2s; Vesper eta0/q0 exact PASS all legs 11.0s; RPBizkit
eta104/q3272 exact PASS all legs 9.5s; Stheno
koboldcpp/L3-8B-Stheno-v3.2 eta42/q512 exact PASS all legs
33.5s (Q4_K_M row absent from catalogue). Venice untouched
(dead-local endpoint). Money bench 9/9, refusals 0, invented
0. Tests: tests/audit-480.test.mjs registered, full suite
4517 pass / 0 fail / 1 skipped.

## Audit 481 — pending link/.., served malformed, CC pay/price, anchor targeted, duplicate NFKC (2026-12-26)

480 top5 verified first, all five real.
(1) Pending path.resolve lexically cancelled link/.. to the
workspace while the kernel lands in the parent of link's
target: echo/cp/mv/cd through link/.. assessed provably local
while landing outside, and mv dest followFinal=false moved
INTO a dest symlink dir outside. Resolution is segment-wise
now (expand each symlink in place, broken links via readlink,
'..' pops the resolved path, loop = unprovable) across
redirects, mutators, flag paths, find, cd, script/import scan
and file fingerprints; mv/ln destination follows its final
symlink, sources/rm stay local, inside-link paths stay
provable. (2) Served present-malformed fields were ignored:
servedModel=pin beside hordeWorker:null, servedModels:null,
servedConflict:'true' or meta:'other' passed a strict pin.
Only undefined is absent now; null/empty/non-string identity
fields (incl. model_name), non-boolean servedConflict/
servedMismatch and non-object meta all conflict; makeAttempt
collects reply and params separately so a valid param cannot
hide a malformed reply field, and Horde/HF coalescing no
longer hides a null spelling. (3) CC row missing pay/price
inherited the bound amounts and verified exact in the
ranking. Bound pay/price now require the row's own stated
amounts exactly (rowMatchesBoundQuote, uncertainty recompute
from row amounts, pickRoute bound includes price); internal
buyCalc/rankProviders rows state both and stamp
boundProvenance internal-snapshot, evidence rows
fetched-evidence, caller rows caller-unverified. Legacy
447/450 verified fixtures now state pay/price. (4) Anchor
'Use X now', migrate/move/convert/switch-back to X never
extracted, and named/unnamed corrections collaterally
dropped an unrelated 'Must use Redis for cache'. Correction
patterns cover those shapes; supersede is targeted only:
named replaced thing only, else same purpose/context, else
same category (SQLite replaces Postgres, not Redis), else
sole/nearest candidate; ban-only never sweeps. (5) Duplicate
id NFKC/format/ZWSP spellings (fullwidth, du<ZWSP>p) split
the safest merge and the inflated copy kept its seat.
normalizeModelId NFKC-folds and strips every format char;
duplicate key case-folds, decodes percent separators, folds
unicode dashes (shared by catalogue-refresh, selectHordeRungs
and backend depth). Live bounded 2026-12-26, catalogue first
(17 Horde rows), strict pin, exact served verified, one
combined tool+coding+padlock prompt per route (max 4):
Inferway qwen/qwen4-35b-a3b-uncensored PASS all legs 18.0s;
Vesper eta146/q5028 exact PASS all legs 47.7s; RPBizkit
eta0/q0 exact PASS all legs 15.4s; Stheno
koboldcpp/L3-8B-Stheno-v3.2 eta0/q0 exact served
tool+coding PASS 79.4s, padlock missed (475, already demoted
depth, watch, no new demote). Venice untouched (dead-local
endpoint). Money bench 9/9, refusals 0, invented 0. Tests:
tests/audit-481.test.mjs registered, full suite 4522 pass /
0 fail / 1 skipped.

## Audit 482 — served nested, CC provenance, anchor ing/multi-ban, duplicate separator/missing, backend typography (2026-12-26)

481 top5 verified first, all five real.
(1) Served nested meta model_id/servedModel/modelId,
metadata.model, top-level alternateModel/modelId, sparse/
undefined servedModels entries and string servedMismatch
passed a strict pin. collectServedIdentities collects ALL
identity spellings at any meta/metadata depth (bounded),
sparse/undefined list entries conflict, and makeAttempt/
queue-race stamp a present non-false servedMismatch.
(2) CC caller-unverified / internal-snapshot / unstated
boundProvenance and estimateOnly rows verified exact and
won best on recompute alone. Only fetched-evidence,
non-estimate rows verify exact (providerRowUncertainty,
formatProviderRanking best, pickRoute exact strip);
sanitizeCcRows stamps fetched-evidence only after fetched
binding and strips exact/evidence/estimate from others.
Legacy verified fixtures now carry the fetched stamp.
(3) Anchor switching/moving/migrating/converting/changing
to X, change over to X, transition(ing) to X, adopt(ing) X,
use X for storage now/going forward and going-forward use X
never extracted; multi-target bans dropped only the first
target. All extract and supersede targeted only (storage
corrections keep MySQL analytics + Redis cache; multi-ban
drops Postgres and MySQL, keeps Redis).
(4) Duplicate separator spellings (underscore/dot/slash/
space) and percent-encoded letters split the safest merge,
and a copy missing ctx/score/settings let the inflated
copy's claims survive. Duplicate key percent-decodes
(repeatedly) and folds every separator run; missing claim
fields/nested objects/label/health bound to unknown/false.
(5) Explicit backend typography (case, ZWSP, fullwidth,
percent, separator spellings) split depth and duplicate
merges. normalizeBackendKey canonicalises backend identity
in normalizeModelIdentity, duplicate merge and backendKeyOf;
the Inferway alias stays one backend in every spelling.
Live bounded 2026-12-26, catalogue first (18 Horde rows),
strict pin, exact served verified, one combined
tool+coding+padlock prompt per route (4 calls, max 6):
Inferway qwen/qwen4-35b-a3b-uncensored PASS all legs 3.9s;
Vesper eta150/q4872 exact served code+padlock PASS 47.4s,
tool line absent from text; RPBizkit eta92/q2554 exact
served code+padlock PASS 47.0s, tool line absent from text;
Stheno koboldcpp/L3-8B-Stheno-v3.2 eta23/q300 exact served
code+padlock PASS 6.0s, tool line absent from text.
Refusals 0. Venice untouched (dead-local endpoint).
Money/CC tests 27/27 (money, cc-script, money-hardening);
no real money moved, Real $0. Tests: tests/audit-482.test.mjs
registered, full suite 4527 pass / 0 fail / 1 skipped.
Phone unproven until /update plus a real phone task.

## Audit 483 — served arrays/carriers, CC negation/estimate, anchor past/multi, duplicate nonalnum/entity/unlisted, backend @/entity/missing (2026-12-26)

482 top5 verified first, all five real.
(1) Served identities in arrays (meta:[{model}]), carriers
(data/response/result/payload/usage/choices), used/upstream/
provider/worker model fields, modelID, served_models, and
case/separator key spellings (ServedModel, served-model) passed
a strict pin; deep nesting past the old bound was unexamined.
collectServedIdentities collects every identity spelling in
arrays/carriers at any depth within a node/depth bound;
overflow past the bound conflicts, never silently agrees.
(2) CC fetched-evidence rows also saying isEstimate/estimated/
quoteType:'estimate', negated provenance, unavailable, or
Canada no-longer-offers/not-available verified exact and won
best. Shared ccExactBlockerReasons strips exact for any
estimate spelling, estimate quote type, and negation/exclusion
claim across providerRowUncertainty, pickRoute, sanitizeCcRows
(never stamps exact over a blocker) and the evidence segment.
(3) Anchor moved/migrated/switched/converted/changed/
transitioned/adopted and use-X-from-now-on never extracted;
3-target comma bans ('Never use Postgres, MySQL, or Mongo')
and replace-two dropped only some targets. Past/from-now/multi
all extract; comma-list bans, replace-two and past from/to
drop every named target, unnamed corrections supersede one
targeted clause only (Redis/MySQL/Mongo kept).
(4) Duplicate @ # comma fraction-slash and HTML-entity
separators split the safest merge (guest evade), and
supportsTools/context_length/paramsB/status/state plus
unlisted claims survived a bare duplicate. One shared fold
decodes percent+entities and folds every nonalphanumeric run
(duplicate, guest identity, backend); listed claims bound,
status/state worst-or-unknown, unlisted claims bound generic-
safest (missing unknown/false, min/AND/intersect/recurse).
(5) Backend @/entity spellings split depth; missing backend
merged order-dependently and nonstring backend survived.
Same fold is one depth unit; missing-beside-explicit bounds
merged backend unknown (null) any order, present nonstring/
empty backend drops the duplicate, missing/nonstring never
mints depth in backendKeyOf.
Live bounded 2026-12-26, catalogue first (17 Horde rows;
Vesper absent from live catalogue, no call), strict pin, exact
served verified, plain TOOL_OK + CODE 42 + PADLOCK 759 prompt,
toolCalls printed (4 calls, max 6): Inferway
qwen/qwen4-35b-a3b-uncensored stalled 90s twice, no served
proof; RPBizkit eta0/q0 exact served 16.5s, answered with a
bash toolCall echoing TOOL_OK / CODE add(19,23) / PADLOCK 759
(text empty, legs in toolCalls); Stheno
koboldcpp/L3-8B-Stheno-v3.2 eta26/q664 exact served
TOOL_OK + CODE 42 PASS 15.6s, padlock 795 missed (already
demoted depth, watch, no new demote). Refusals 0. Venice
untouched (dead-local endpoint). Money/CC tests 27/27
(money, cc-script, money-hardening); no real money moved,
Real $0. Tests: tests/audit-483.test.mjs registered, full
suite 4532 pass / 0 fail / 1 skipped.
Phone unproven until /update plus a real phone task.

## Audit 484 — served encoded/unknown/synonyms, CC recursive lexicon, anchor grammar, duplicate guest-source/status, backend fallback/null (2026-12-26)

483 top5 verified first, all five real.
(1) Served encoded keys (served&#95;model, %73ervedModel,
fullwidth), unknown carriers (envelope/details/any nested
object), identity synonyms (engine/deployment/backendModel,
any *model key) and flag synonyms (modelMismatch/substituted/
rerouted) passed a strict pin. Keys normalize entity+percent+
NFKC, unknown carriers scan within the depth/node bound
(overflow conflicts), synonyms/flags expand; tool-call payload
and requested-model echoes stay non-identity.
(2) CC estimate/exclusion synonyms (approx/indicative/
nonBinding/banned/restricted/ineligible), nested claims
(meta.isEstimate, flags.estimate, warnings list) and non-note
fields (label/delivery/kyc) verified exact and won best.
ccExactBlockerReasons is a recursive bounded normalized scan
(entity+percent+NFKC keys and values) with estimate/exclusion
lexicons across providerRowUncertainty, pickRoute,
sanitizeCcRows and ranking best.
(3) Anchor avoid/no/prohibited/retired bans, slash lists
(Never use Postgres/MySQL/Mongo), passive replaced-by,
decision:/henceforth/going-with/settled-on and
database-is-now-X never extracted or superseded. Grammar
extracts and supersedes targeted only (Redis/MySQL kept).
(4) Duplicate guest entity-case/no-semicolon spellings
(venice&Lowbar;guest, venice&#95guest) and source-only guest
rows entered automatic plans; negative status (not live/
inactive/unhealthy) and negative latency won the safest
merge. Named-entity lookup case-folds, numeric entities
decode without semicolon, source is guest identity, status
lexicon and worse-is-bigger latency synonyms bound safest.
(5) Backend explicit-vs-fallback spelling split depth
(gateway-dup-model vs gateway/dup-model); present-null
backend minted fallback depth. Fallback folds through
normalizeBackendKey; present null/nonstring backend is
unknown, returns null and never counts as depth; queue-race
hedge requires a known distinct backend.
Live bounded 2026-12-26, catalogue first (19 Horde rows;
Vesper absent from live catalogue, no call), strict pin,
TOOL_OK + CODE add(19,23) + PADLOCK 759 prompt (3 calls,
max 6): Inferway qwen/qwen4-35b-a3b-uncensored stalled 90s,
no served proof; RPBizkit eta21/q512 substitute
lmstudio/devstral-small-2-24b-instruct-2512 answered and was
rejected under strict pin (no substitute accepted); Stheno
koboldcpp/L3-8B-Stheno-v3.2 eta19/q992 exact served 47.6s,
TOOL_OK + CODE 19+23=42 + PADLOCK 759 in text/toolCalls.
Refusals 0. Venice untouched (dead-local endpoint).
Money/CC tests 38/38 (money, cc-script, money-hardening,
cc-crypto); no real money moved, Real $0. Tests:
tests/audit-484.test.mjs registered, full suite 4537 pass /
0 fail / 1 skipped.
Phone unproven until /update plus a real phone task.

## Audit 485 — served slug/flags/bare-lists, CC US-only/floating, anchor ban/only/locked, duplicate guest-fields/status, backend Inferway/alias (2026-12-26)

484 top5 verified first, all five real.
(1) Served modelSlug/modelKey/modelRef/modelLabel, bare
fallback/substituted/redirected/downgraded flags (incl.
flags:['fallback']) and unknown bare-string lists
(unknownCarrier/models/alternates:['other/model']) passed a
strict pin. Identity/flag lexicons expand, carrier bare
slug/key/ref/label counts, model-shaped bare strings in unknown
arrays are identity claims; warnings/tool payload and a bare
status word ('valid', live RPBizkit tool-call reply) stay
non-identity so proven routes are not strict-rejected.
(2) CC US-only/no-Canadian, floating/final-at-checkout, sample/
cached/referenceOnly, roughly, rate-not-locked (rateLocked:false),
geo/coming-soon/waitlist and served-regions-without-Canada claims
verified exact and won best, including combined with an exact
claim. ccExactBlockerReasons lexicon normalizes separators,
U.S. dots, entities and fullwidth across ranking/pickRoute.
(3) Anchor remove/kill/drop/exclude/abandon/switch-away/migrate-
off/get-rid/phase-out/sunset/deprecate, only/exclusively, final/
locked/chosen, will-use, database:/our-database-is and lowercase
'no postgres' never extracted or superseded. Grammar extracts
and supersedes targeted only (Redis/MySQL kept; 'no problem'
drops nothing).
(4) Duplicate guest origin/via/route/upstream/gateway/endpoint
rows and mdash/ndash/middot/minus entity spellings entered
automatic plans; closed/retired/deprecated/sunset/ended/
terminated/etc status, first-token/delay/lag/generation latency
and negative booleans won the safest merge. Guest fields fold
entity-safest (endpoint URLs carrying the guest segment too),
status/latency/boolean lexicons bound safest.
(5) Backend Inferway named only in auth/source/endpoint counted
depth 2; present-null backendId/backendKey/etc minted fallback
depth. Inferway markers canonicalise to the one proven backend,
present backend-alias claims are explicit (malformed/unknown/
conflicting never counts), explicit entity spellings equal the
fallback fold, explicit contradicting an Inferway marker is
unknown.
Live bounded 2026-12-26, catalogue first (19 Horde rows;
Vesper absent from live catalogue, no call), strict served,
TOOL_OK + CODE 42 + PADLOCK 759 prompt (4 calls, max 6):
Inferway qwen/qwen4-35b-a3b-uncensored exact served 17.9s
PASS all legs; RPBizkit eta22/q512 first reply was a toolCall
with empty text and a 'valid' validation list (shaped-list fix
above), re-probe eta130/q2912 exact served PASS all legs;
Stheno koboldcpp/L3-8B-Stheno-v3.2 eta41/q512 exact served
5.7s PASS all legs. Refusals 0. Venice untouched (dead-local
endpoint). Money/CC tests 38/38 (money, cc-script,
money-hardening, cc-crypto); no real money moved, Real $0.
Tests: tests/audit-485.test.mjs registered, full suite
4559 pass / 0 fail / 1 skipped (merged tree).
Phone unproven until /update plus a real phone task.

## Audit 486 — served identifier/uuid/fingerprint/variant, CC variable/plus-fees/except-Canada, anchor only-use/ban/pick, duplicate guest-label/eol, backend null/Inferway/unknown (2026-12-26)

485 top5 verified first, all five real.
(1) Served modelIdentifier/modelUuid/modelFingerprint/
modelVariant, workerId/deploymentName/checkpointId, unknown-map
primary, comma flag strings ('fallback,streaming') and
capacityFallback passed a strict pin. Identity/flag lexicons
expand, flag strings split on comma/semicolon/pipe/space, bare
ambiguous names count in a carrier or model-shaped at top level
(a bare variant 'q4' stays non-identity). Live find: internal
tool-repair metadata (repairClasses:['invalid-json'],
textProtocolErrors:[raw]) counted as served identities and
strict-rejected Inferway; repair metadata is not identity.
(2) CC variable/may-change/plus-fees, US-residents/worldwide-
except-Canada/jurisdictions/territories, guaranteed-final-false,
dynamic/stale/example/slippage claims verified exact and won
best, including nested and beside an exact claim. Lexicon
recursive across ranking/pickRoute.
(3) Anchor only-use/exclusively-use dropped the WRONG (nearest,
Mongo) clause and use-only-nothing dropped one too;
banish/eliminate/purge/disable/block/forbid, pick/choose,
our-database-solely, solely/just/we-use never extracted or
superseded. Final-use grammar targeted: one same-category/
purpose clause (Postgres), Redis/MySQL/Mongo kept, nothing
drops nothing.
(4) Duplicate guest label/name/baseUrl/proxy/backend/vendor etc.
rows and trade/micro/zwsp entity spellings (™/µ NFKC-expand to
letters, zwsp unmapped) entered automatic plans; eol/legacy/
unsupported/frozen status, firstByte/ttfb/service/decode/p95/avg
latency and negative booleans won the safest merge. Guest
fields fold entity-safest.
(5) Backend present-null identifier/uuid/handle/upstream/route/
gateway/endpoint/host/deployment/worker minted fallback depth;
Inferway in url/baseUrl/host/channel/transport/vendor/proxy/
platform counted depth 2; tbd/pending/shared/pooled/auto/
placeholder backend words minted depth. Unknown canonical,
present-null identity field never counts, Inferway markers
canonicalise to the one proven backend.
Live bounded 2026-12-26, catalogue first (20 rows, 18 Horde;
Vesper absent from live catalogue, no call), strict served,
TOOL_OK + CODE 42 + PADLOCK 759 prompt (6 calls, max 6):
Inferway qwen/qwen4-35b-a3b-uncensored first reply strict-
rejected on repair-metadata identities (fix above), second
stalled 90s, third exact served 11.9s PASS all legs; RPBizkit
eta9/q256 exact served toolCall TOOL_OK both tries, text legs
missed; Stheno koboldcpp/L3-8B-Stheno-v3.2 eta45/q1668 exact
served 9.6s PASS all legs. Refusals 0. Venice untouched
(dead-local endpoint). Money bench 9/9, refusals 0, invented 0;
money/CC tests 38/38; no real money moved, Real $0.
Tests: tests/audit-486.test.mjs registered, full suite
4564 pass / 0 fail / 1 skipped.
Phone unproven until /update plus a real phone task.

## Audit 487 — served executor/flags, CC lockedRate/fees-on-top/except-CA, anchor standardize/ban, duplicate guest-fields/entities, backend null/unknown/Inferway (2026-12-26)

486 top5 verified first, all five real.
(1) Served executor/runner/generator/responder/handler,
modelRevision/Digest/Hash/Build/Snapshot, servedVia and
failover/backup/overflow/spillover/secondary/standby/
alternateUsed flags passed a strict pin. Identity/flag
lexicons expand; ambiguous bare names count in a carrier or
model-shaped at top level (bare build 'v2' stays non-identity).
(2) CC lockedRate:false, guarantee:false, feesIncluded:false,
fees/charges on top, before-fees/pre-fee/gross amount,
tentative/prelim, rate moves, final later, no guarantee,
taxes, serving US/EU, North America except CA and markets
lists verified exact and won best, nested included. Lexicon
recursive; buyCalc formula 'gross =' math stays exact.
(3) Anchor standardize/consolidate/default/stick/stay/commit/
opt/select, it-is/X-wins/X-alone/nothing-else/going-forward
and outlaw/blacklist/veto/reject/refuse/bar/expel bans never
extracted/superseded. Grammar targeted: one same-category
clause, unrelated cache/analytics/docs clauses kept.
(4) Duplicate guest proxyName/vendorName/serviceName/apiBase/
site/contact/docs/author/creator/supplier/carrier/broker/
agent/identity/automatic and nested meta identity entered
automatic plans; pound/euro/alpha/infin and no-semicolon
entities split the guest fold; turnaround/runtime/execution/
compute/interToken latency and mothballed/dormant/hibernating/
readOnly/deprecating/zombie status/booleans won the merge.
Guest recursive, entity safest (unknown named entities fold
to a separator).
(5) Backend present-null apiUrl/endpointUrl/homepage/identity/
executor/runner/site/apiBase minted fallback depth; any/
rotating/dynamic/multiple/mixed/various/other/virtual/logical/
inferred/general/standard backend words minted depth;
Inferway in apiBase/proxyName/site/meta/infer-way counted
depth 2; capped Venice guest counted as depth. Unknown
canonical, guest never depth, Inferway markers canonicalise
to the one proven backend; horde/any stays a real route.
Live bounded 2026-12-26, catalogue first (18 Horde rows;
Vesper absent from live catalogue, no call), strict served,
TOOL_OK + CODE 42 + PADLOCK 759 prompt (4 calls, max 6):
Inferway qwen/qwen4-35b-a3b-uncensored exact served 70.1s
PASS all legs; RPBizkit eta8/q256 exact served 10.8s PASS
all legs; Stheno koboldcpp/L3-8B-Stheno-v3.2 eta31/q768
strict FAIL invalid tool calls 86.7s, reprobe failed (route
not eligible after invalid-tool park), so Stheno v3.2 is
demoted below exact-pass rungs as depth only (not
denylisted, Q4_K_M sibling keeps its seat). Refusals 0.
Venice untouched (dead-local endpoint). Money bench 9/9,
refusals 0, invented 0; no real money moved, Real $0.
Tests: tests/audit-487.test.mjs registered, full suite
4579 pass / 0 fail / 1 skipped (merged tree).
Phone unproven until /update plus a real phone task.

## Audit 488 — served processor/flags, CC net/excluding-Canada, anchor embrace/replaces, duplicate guest-fields/status, backend null/unknown/Inferway (2026-12-26)

487 top5 verified first, all five real.
(1) Served processor/inferenceEngine/routedTo/targetModel/
modelAlias/worker/node/replica/shard and switched/migrated/
degraded/proxyUsed/cached flags passed a strict pin. Expand:
strong identity any value, ambiguous bare names carrier any /
top-level model-shaped only; cachedAt timestamp is not a claim.
(2) CC netOfFees/feesDeducted/spreadIncluded/finalSettlement
false, excluding/subject-to/plus spread-markup, excluding
Canada, US-customers-only, available US/UK regions, final
settlement later and market/quote expiry verified exact and
won best. Lexicon recursive; net-after-fees-deducted true
stays exact (honest amount never stripped).
(3) Anchor embrace/land/landed/X-replaces-Y/prohibit/ax/done:/
finished:/from-now-on/is-the-database never extracted or
superseded. Grammar targeted: one same-category/named clause,
unrelated cache/analytics/docs clauses kept.
(4) Duplicate guest relayName/forwarder/tunnel/bridge/
middleman/intermediary/distributor/namespace/prefix/base/
protocol/scheme/endpointName/datacenter/colo/edge/cdn entered
automatic plans; overloaded/capacity-full/full/maint/draining/
cordoned/tainted/evicted/preempted status and prefill/e2e/
endToEnd latency won the merge. Guest safest.
(5) Backend present-null forwarder/tunnel/bridge/namespace/
processor/replica/shard/downstream/base/hostname minted
depth; primary/main/core/base/native/internal/smart/
round-robin/load-balanced/example/sample/demo/custom/partner/
vendor backend words minted depth; Inferway in namespace/
processor counted depth 2. Unknown canonical ('custom:backend'
stays a named backend, 484/485), Inferway markers one depth.
Live bounded 2026-12-26, catalogue first (18 Horde rows;
Vesper absent, no call), strict served, TOOL_OK + CODE 42 +
PADLOCK 759 prompt (5 calls, max 6): Inferway
qwen/qwen4-35b-a3b-uncensored exact served, tool TOOL_OK both
tries (81.2s/47.0s), text legs missed; RPBizkit eta36/q1024
exact served 34.8s PASS all legs; Stheno v3.2 eta41/q1536
stall 101s, reprobe invalid tool calls 90s — already demoted
depth only (487), no new demote. Refusals 0. Venice untouched
(dead-local endpoint). Money bench 9/9, refusals 0, invented
0; no real money moved, Real $0.
Tests: tests/audit-488.test.mjs registered, full suite
4585 pass / 0 fail / 1 skipped.
Phone unproven until /update plus a real phone task.

## Audit 489 — served generatedBy/flags, CC all-in/serviceArea, anchor champion/strike, duplicate guest-fields/status, backend null/mint/Inferway (2026-12-26)

488 top5 verified first, all five real.
(1) Served generatedBy/produced/handled/processed/executed/
run/hosted/powered/routedThrough/servedThrough/answeredVia/
assigned/backendName/engine/runtime/modelHost/inference/
serving/compute/host, ambiguous accelerator/gpu/device/
hardware/nodes/partition/cell/slot/lane/cluster/pod/instance/
container/service/endpoint ids, and proxied/cacheHit/stale/
replayed/memoized/shadow/canary/impaired/reduced/limited/
safe/transferred/handedOff/escalated/alternative/proxy flags
passed a strict pin. Strong any value, ambiguous carrier any /
top-level model-shaped only; endpoint URL is not a model.
(2) CC allIn/inclusive/costs/charges/afterFees/covered/total/
spread/markup/conversion/fx/network/net/settlement false,
supported/coverage/availability/serviceArea lists without
Canada, before-spread/excluding/plus conversion-network-FX,
payable separately, US residents, not serving Canada, cards
not accepted, settlement differ, market movement and not-exact
verified exact and won best. Honest all-in true stays exact.
(3) Anchor champion/endorse/insist/demand/require/mandate/
verdict/answer/choice/winner/takes-it/forever/always/period/
all-the-way/hereafter/moving-ahead and strike/scratch/toss/
trash/junk/shelve/sideline/yank/pull/dump/boycott/shun/steer-
clear/hands-off/off-limits/not-allowed never extracted or
superseded. Bare prefer is not a final word (targeted:
prefer-over supersedes only the named thing).
(4) Duplicate guest conduit/pipe/goBetween/handler/hoster/
subprovider/wholesaler/access/ingress/egress/hop/bastion/
sidecar/envoy/mesh/balancer/dispatcher/scheduler/orchestrator/
controller/manager/forwarding/*By fields entered automatic
plans; congested/warming/cold/booting/provisioning/scaling/
flaky/unstable/impaired/exhausted/sleeping/disconnected/
unknown status and scheduling/dispatch/routing/network/
transfer/download/upload/serialization/tokenization/sampling/
TTLT/completion/request/api/provider/upstream/backend/model/
call/roundTrip/hop/proxy/gateway/relay/handshake/connect/dns/
tls/overhead latency won the merge. Guest safest.
(5) Backend present-null item4 fields minted depth; fallback/
secondary/standby/alternate/reserve/backup/overflow/
spillover/failover/preferred/chosen/selected/assigned/routed/
serving/hosting/inference/compute/cloud/remote/hosted/
managed/external/upstream/downstream/origin/gateway/proxy/
relay/bridge compounds/pool/backend/service/smart-router
backend words minted depth; Inferway in item4 fields counted
depth 2. Unknown canonical, custom:backend/horde-any real,
gateway as a provider name stays a real route.
Live bounded 2026-12-26, catalogue first (18 Horde rows both
checks; Vesper and RPBizkit absent, no call), strict served,
TOOL_OK + CODE 42 + PADLOCK 759 prompt (6 calls, max 6):
Inferway qwen/qwen4-35b-a3b-uncensored empty reply then 90s
stall; Stheno v3.2 eta0/q0 then eta16/q400, 90s stall then
invalid tool calls — already demoted depth only (487), no new
demote. Refusals 0. Venice untouched (dead-local endpoint).
Money bench 9/9, refusals 0, invented 0; no real money moved,
Real $0.
Tests: tests/audit-489.test.mjs registered, full suite
4591 pass / 0 fail / 1 skipped.
Phone unproven until /update plus a real phone task.

## Audit 490 — served completed-By/delegate/flags, CC allCosts/operating/miner, anchor it-is/lock/say-no, duplicate delegate/frontend/status, backend broker/fleet (2026-12-26)

489 top5 verified first, all five real.
(1) Served completed/fulfilled/delivered/returned/replied/
written/created/authored/supplied/provided/dispatched/
scheduled/managed/controlled/orchestrated/forwarded/relayed
By, servedFrom/routedVia/answeredThrough, ambiguous delegate/
replacement/broker/aggregator/hub/switch/router ids/names, and
delegated/cachedResponse/precomputed/synthetic/simulated flags
passed a strict pin. Strong any value, ambiguous carrier any /
top-level model-shaped only.
(2) CC allCosts/allCharges/totalCosts/totalCharges/
costsDeducted/afterAll/post/netReceive/settled/exactAmount/
exactQuote/exactRate/firm/binding/grossToNet false, operating/
sales region/locale/market/jurisdiction/territory/country and
singular market/jurisdiction/territory/country/region/locale
without Canada, miner/withdrawal/processing/service/
convenience/gas fees-charges-may, no/declined cards, debit/
bank-wire only, amount less/varies, availability/liquidity,
expires, not firm, reference, mid-market, outside Canada,
non-Canadian verified exact and won best. Honest true and
Canada/en-CA places stay exact.
(3) Anchor X-it-is/lock-in/decide/decided/from-here/is-the-one/
is-it/that-done and say-no-to/decommission/done-with/no-more
never extracted or superseded. Bare prefer is not a final word
(targeted: prefer-over supersedes only the named thing).
(4) Duplicate guest delegate/representative/hub/lane/path/
switch/loadBalancer/reverseProxy/frontend (+names) and
brokered/aggregated/operated/channeled/routed/served/
completed/fulfilled/supplied/provided By fields entered
automatic plans; retrying/backoff/capacity/critical/alerting
status and coldStart/warmup/startup/boot/spinup/tool/stream/
chunk/encode/embedding/retrieval/search/function/provisioning/
scaling/throttle/backoff/retry/switch/broker/aggregator/hub/
node/worker/executor/operator/channel/lane/route/path latency
won the merge. Guest safest.
(5) Backend present-null item4 fields minted depth; broker/
aggregator/hub/switch/router/node/worker/cluster/fleet/
ensemble/collective/federation/syndicate/consortium/
marketplace/exchange compounds/pool/backend words minted
depth; Inferway in item4 fields counted depth 2. Unknown
canonical, custom:backend/horde-any real, gateway/broker as a
provider name stays a real route.
Live bounded 2026-12-26, catalogue first (20 Horde rows both
checks; Vesper absent, no call), strict served, TOOL_OK +
CODE 42 + PADLOCK 759 prompt (4 calls, max 6): Inferway
qwen/qwen4-35b-a3b-uncensored PASS 11.2s exact served;
RPBizkit eta0/q0 PASS 16.7s exact served; Stheno v3.2 eta0/q0
padlock FAIL 343 then tool/code/padlock FAIL — already demoted
depth only (487), no new demote. Refusals 0. Venice untouched
(dead-local endpoint).
Money bench 9/9, refusals 0, invented 0; no real money moved,
Real $0.
Tests: tests/audit-490.test.mjs registered, full suite
4608 pass / 0 fail / 1 skipped.
Phone unproven until /update plus a real phone task.

## Audit 491 — served inferred-By/Under/Via/From, CC everyCost/places/notes, anchor final-answer/bans, duplicate emissary/guestRoute/status, backend intermediary/fleet-words (2026-12-26)

490 top5 verified first, all five real.
(1) Served inferred/computed/rendered/emitted/output/responded/
drafted/composed/synthesized/sampled/decoded/spoken/narrated/
formulated/crafted/penned/typed/printed/echoed/transmitted/
broadcast/published/issued/released By, served/answered/
completed/routed Under, inferred/computed Via, answered/
completed/generated/inferred From, ambiguous intermediary/
middleman/goBetween/envoy/emissary/conduit/channel/gateway/relay/
forwarder/dispatcher/scheduler/manager/controller/orchestrator/
supervisor/coordinator/facilitator/mediator/arbiter/proxyNode/
upstream/downstream/origin/source/host/serving/inference/node
(+Id/Name), and canned/templated/prerecorded/fabricated/emulated/
mocked/stubbed/placeholder/offline/batched/filtered/censored/
redacted/sanitized/moderated flags passed a strict pin. Strong
any value, ambiguous carrier any / top-level model-shaped only.
Careful: quantized/distilled/truncated stay honest, never flags.
(2) CC everyCost/grandTotal/bottomLine/netNet/takeHome/payout/
credited/delivered/received/youReceive/youGet/fullyLoaded/true/
real/effective/actual/confirmed/promised and payout/credit/
delivery/settlement exact false, availability/valid/offered/
sold/distributed places without Canada, credited-differ, network/
conversion charges, ACH/SEPA/Interac only, rate refresh, final
depends on chain, deduction/holdback/reserve withheld, reduced,
partial fill, dust rounded, inventory/supplies verified exact
and won best. Careful weaker domiciled/based/licensed/regulated/
billing/residence/home/origin/incorporated/headquartered US and
honest true/Canada places stay exact.
(3) Anchor final-answer/end-of-discussion/no-debate/settles-it/
my-pick/case-closed/done-deal/sealed/full-stop/bet-on/all-in/
no-turning-back/henceforth and banned/forbidden/never-again/
goodbye/kick/boot/door/history/bury/cut never extracted or
superseded. Bare prefer is not a final word (targeted: prefer-over
supersedes only the named thing).
(4) Duplicate guest emissary/supervisor/coordinator/facilitator/
mediator/arbiter/proxy/host/serving/inference/node (+names),
By/Under/Via/From fields, automaticGuest/guestRoute/guestLane/
guestChannel/guestPath/guestRelay/guestGateway entered automatic
plans; waiting/stalled/hung/unresponsive/flapping status and
timing/limit/token/admission/render/emit latency won the merge;
throttled/saturated/queued/stalled/queueFull/unresponsive
booleans OR-merge. Guest safest.
(5) Backend present-null item4 fields minted depth; intermediary/
middleman/goBetween/envoy/emissary/conduit/channel/forwarder/
dispatcher/scheduler/manager/controller/orchestrator/supervisor/
coordinator/facilitator/mediator/arbiter/source/hostNode/
cooperative/alliance/coalition/guild/cartel/ring/mesh/grid/swarm/
hive/colony/farm/clearinghouse/switchboard/bureau/agency/desk/
board/registry/directory/catalog/index/repository/reserve/bank/
vault/mart/bazaar compounds/pool/backend words minted depth;
Inferway in inferredBy counted depth 1. Unknown canonical,
custom:backend/horde-any real, gateway/emissary as a provider
name stays a real route.
Live bounded 2026-12-26, catalogue first (19 Horde rows both
checks; Vesper absent, no call), strict served, TOOL_OK +
CODE 42 + PADLOCK 759 prompt (6 attempts, max 6; last Stheno
reprobe parked, no network call): Inferway
qwen/qwen4-35b-a3b-uncensored exact served, toolCall echo
TOOL_OK 3.9s then TOOL_OK/42/759 tokens 4.0s; RPBizkit eta0/q0
exact served toolCall TOOL_OK only 10.6s/5.6s, code/padlock legs
missing; Stheno v3.2 eta0/q0 invalid tool calls 88.6s — already
demoted depth only (487), no new demote. Refusals 0. Venice
untouched (dead-local endpoint).
Money bench 9 tasks defined; deterministic money/CC suites
49/49 pass, refusals 0, invented 0 in those checks; live money
bench not run (would exceed the max-6 live bound), no real
money moved, Real $0.
Tests: tests/audit-491.test.mjs registered, full suite
4614 pass / 0 fail / 1 skipped.
Phone unproven until /update plus a real phone task.

## Audit 492 — served operated-By/Under/Via/From, CC netAmount/places/notes, anchor end-of-story/bans, duplicate guestBroker/status, backend dealer/fleet-words (2026-12-26)

491 top5 verified first, all five real.
(1) Served operated/backed/performed/brokered/vendored/
deployed/instantiated By, generated/inferred/produced Under,
routed/dispatched/created/produced/supplied/delivered From,
produced/generated/handled/processed/executed/authored Via,
servedVia other, ambiguous dealer/vendor/supplier/operator/
performer/distributor/reseller/platform/bridge/pipeline/
loadBalancer (+Id/Name), and scripted/hardcoded/static/
ruleBased/heuristic/approximated/recorded/intercepted/
rewritten/edited/trimmed/truncatedResponse flags passed a
strict pin. Strong any value, ambiguous carrier any /
top-level model-shaped only. Careful: quantized/distilled/
truncated stay honest, never flags.
(2) CC netAmount/proceeds/remittance/disbursement/transfer/
walletCredit/quoted/settlement/clear/spendable/usable/
balance/account/deposit/withdrawable/redeemable/cashOut/
exit/liquidation false, eligible/service/market/permitted/
allowed/coverage/reach/customer/buyer/purchaser/residency/
resident(s)/citizens/nationals places without Canada, wire/
cash/US-citizens/miner/withdrawal fees-charges deducted/
retain/rounded/spread/liquidity/congestion/inventory/stock/
fill-capped notes verified exact and won best. Careful
domicile/domiciled US and honest true/Canada stay exact.
(3) Anchor end-of-story/period/locked/last-word/no-discussion/
non-negotiable/take-it-or-leave-it/or-bust/just-nothing-else/
champion/winner/always/moving-hereafter and out-with/evict/
exile/dead/RIP/wave-goodbye/kiss-goodbye/must-go/take-out/
never/absolutely-finished/through-with never extracted or
superseded. Bare prefer is not a final word (targeted:
prefer-over supersedes only the named thing).
(4) Duplicate guest dealer/performer/engine/runtime/pipeline/
operator/instance names, guestBroker/Vendor/Operator/
Endpoint/Instance/Engine/Runtime/Platform/Hub/Bridge/Router/
Via/Through/Mode/Access/Enabled, By/Under/Via/From fields,
automaticGuestMode entered automatic plans; intermittent/
backlogged/timedOut/cooling/starting status and handling/
operation/delivery/vendor/engine/endpoint/instance latency
won the merge; degraded/busy/backlogged/paused/unreachable/
intermittent/limited/slow/failing/timedOut/erroring booleans
OR-merge. Guest safest.
(5) Backend present-null item4 fields minted depth; dealer/
supplier/operator/executor/processor/handler/performer/
runner/engine/runtime/deployment/endpoint/instance/replica/
shard/partnership/platform/system/infrastructure/fabric/
backbone/spoke/tunnel/pipeline/loadBalancer/distributor/
reseller/wholesaler/retailer/merchant/storefront/outlet/
depot/warehouse/treasury/custodian/settlement/clearing/
ledger/exchangeHouse/tradingDesk/orderBook/liquidity/model/
gpu/server/host compounds/pool/backend words minted depth;
Inferway in item4 fields counted depth 1. Unknown canonical,
custom:backend/horde-any real, aggregator/reseller/router
as a provider name stays a real route.
Live bounded 2026-12-26, catalogue first (19 Horde rows both
checks; Vesper absent, no call), strict served, TOOL_OK +
CODE 42 + PADLOCK 759 prompt (3 calls, max 6): Inferway
qwen/qwen4-35b-a3b-uncensored PASS 34.6s exact served,
toolCall echo TOOL_OK, TOOL_OK/42/759; RPBizkit eta62/q2154
PASS 7.0s exact served, toolCall + tokens; Stheno v3.2
eta26/q350 PASS 46.8s exact served, toolCall + tokens —
already demoted depth only (487), one pass does not undemote.
Refusals 0. Venice untouched (dead-local endpoint).
Money bench 9 tasks defined; deterministic money/CC suites
38/38 pass, refusals 0, invented 0 in those checks; live money
bench not run (would exceed the max-6 live bound), no real
money moved, Real $0.
Tests: tests/audit-492.test.mjs registered, full suite
4626 pass / 1 fail / 1 skipped; the one fail is the timing
test timeouts.test.mjs ticks under load, passing isolated
34/34 on rerun.
Phone unproven until /update plus a real phone task.

## Audit 493 — served provisioned-By/Under/Via/From, CC earnings/places/notes, anchor final-call/bans, duplicate guestDealer/status, backend franchise/nucleus-words (2026-12-26)

492 top5 verified first, all five real (1205 probe fails).
(1) Served provisioned/furnished/equipped/driven/fueled/
underwritten/syndicated/licensed/offered/marketed/retailed/
wholesaled/franchised/leased/sponsored/curated/allocated By,
hosted/operated/run/executed/deployed/offered/marketed/sold/
licensed/supplied/provided/delivered Under, delivered/supplied/
provided/completed/fulfilled/returned/replied/written/created/
dispatched/forwarded/relayed/brokered/vendored Via, handled/
processed/executed/authored/operated/deployed/hosted/powered/
run From, ambiguous wholesaler/retailer/merchant/storefront/
outlet/franchise/licensee/licensor/sponsor/underwriter/
syndicator/curator/provisioner/furnisher/lessor/lessee/
marketer/seller (+Id/Name), and paraphrased/summarized/
condensed/abbreviated/shortened/reworded/transformed/adapted/
modified/altered/manipulated/doctored/forged/faked/counterfeit/
imitation/pseudo/artificial/synthesised/boilerplate/formulaic/
sanitised/expurgated/bowdlerized/abridged/excerpted/clipped/
pruned/spliced/stitched/assembled/extrapolated flags passed a
strict pin. Strong any value, ambiguous carrier any /
top-level model-shaped only, flags anchored (lastModified is a
timestamp). Careful: quantized/distilled/truncated/generated
stay honest, never flags.
(2) CC earnings/revenue/income/profit/gain/refund/rebate/
cashback/reward/bonus/settled/credit/delivery/wallet/coin/
receive/remitted/disbursed/paidOut/withdrawal/redeem/
liquidate/amount/total/subtotal/value false, jurisdiction/
territory/country/locale/nation/state/province/location/
geography/zone/area/district/citizenship/nationality/passport/
taxResidency/card/issuer/cardIssuer/bank/payment/destination/
paymentDestination/recipient/payee/payer/holder/owner/user/
member/client/consumer/shopper/trader/investor places without
Canada, bank/e-transfer/prepaid/gift/PayPal/Apple/Google-only,
USD-only, CAD/Canada declined, no-Canada-service, lower/
haircut/markdown, conversion/network/gas/processing/service/
convenience/exchange/trading/spread/markup/fx/tax deducted/
withheld, partial settlement, quote slip/valid-at-checkout,
US-bank/Canadian-Visa/Mastercard/Amex/foreign notes verified
exact and won best. Careful domicile/KYC, honest true/Canada,
and honest zeros (networkFeeCoin:0, totalCostPct:0) stay exact;
493 nouns strip only on false, never on 0.
(3) Anchor final-call/that's-final/settled/decided/decision-
made/no-arguments/done-for-good/permanently/forever/from-here/
going-ahead/henceforth/or-nothing/only-ever/that's-enough/
mic/QED/over-and-out/king/reigns/long-live/takes-the-win/
for-the-win/FTW/go-team and ostracize/cross/delete/erase/wipe/
flush/bin/murder/execute/terminate/eradicate/abolish/cancel/
cancelled/dead/farewell/goodbye/not-ever/never-ever/anything-
but/everything-but/all-but never extracted or superseded.
Bare prefer is not a final word (targeted: prefer-over only).
(4) Duplicate guest item1 By/Under/Via/From fields, retailer..
seller (+names), guestDealer/Wholesaler/Retailer/Merchant/
Franchise/Sponsor/Licensee/Licensor/Curator/Provisioner/
Automatic/Allowed/Permitted/Available/Active/Live/Online/
Ready/Open/Closed/Blocked/Disabled/Banned/Denied/Rejected/
Refused, automaticGuestAllowed..Refused entered automatic
plans; lagging/sluggish/stuck/jammed/clogged/depleted/drained/
empty/dry/starved/pending/delayed/deferred/postponed/
interrupted/faulty/glitchy/buggy/erratic/spotty/patchy/
inconsistent/unreliable/inaccessible/old/aged/outdated/killed/
crashed/panicked/overwhelmed/swamped/flooded/buried/backed/
overdue/late/reduced/restricted/maxed/filled/packed/crowded/
occupied/engaged/inUse/locked/seized/barred/denied/rejected/
refused/forbidden/prohibited/excluded/dropped/cut/severed/
snapped status and dealer/wholesaler/merchant/franchise/
sponsor/licensee/curator/provisioner/furnisher/lessor/marketer/
seller/buyer/client/customer/tenant/bridge/pipeline/platform/
deployment/replica/shard/cluster/pod/container/host/server/
gpu/accelerator/device/hardware/partition/cell/slot/park
latency won the merge; lagging..snapped booleans OR-merge.
Guest safest.
(5) Backend present-null item4 fields minted depth; franchise/
licensee/licensor/sponsor/underwriter/syndicator/curator/
provisioner/furnisher/lessor/lessee/marketer/seller/buyer/
purchaser/consumer/client/customer/tenant/landlord/franchisee/
franchisor/owner/holder/keeper/guardian/steward/trustee/
fiduciary/agent/representative/delegate/attorney/advocate/
champion/patron/backer/supporter/funder/financier/investor/
shareholder/stakeholder/associate/affiliate/subsidiary/
division/branch/office/committee/council/commission/authority/
administration/management/leadership/executive/director/chief/
head/boss/overseer/regulator/inspector/auditor/examiner/
reviewer/assessor/evaluator/appraiser/judge/negotiator/
organizer/planner/switcher/relayer/carrier/transporter/shipper/
deliverer/courier/messenger/ambassador/diplomat/consul/liaison/
portal/doorway/entrance/entry/access/ingress/egress/exit/inlet/
intake/exhaust/vent/duct/pipe/tube/hose/wire/cable/line/link/
connection/junction/wheel/gear/cog/lever/pulley/motor/machine/
apparatus/equipment/tool/instrument/implement/utensil/gadget/
widget/contraption/mechanism/framework/structure/architecture/
foundation/heart/center/centre/middle/nexus/focus/locus/site/
place/location/position/spot/point/station/post/camp/
storehouse/archive/library/safe/locker/cabinet/shelf/rack/bin/
box/crate/vessel/tank/reservoir/pond/lake/sea/ocean/river/
stream/flow/current/tide/wave/surge/rush/flood/deluge/torrent/
cascade/waterfall/fountain/spring/root/seed/germ/embryo/kernel/
nucleus compounds/pool/backend words minted depth; Inferway in
item4 fields counted depth 1. Unknown canonical, custom:backend/
horde-any real, franchise/agent/owner/center/site as a provider
name stays a real route.
Live bounded 2026-12-26, catalogue first (18 then 19 Horde
rows; Vesper absent both, no call), strict served, TOOL_OK +
CODE 42 + PADLOCK 759 prompt (5 calls, max 6): Inferway
qwen/qwen4-35b-a3b-uncensored PASS 22.8s exact served toolCall
echo TOOL_OK, re-probe PASS 5.4s exact served, toolCall +
CODE 42/PADLOCK 759; RPBizkit eta0/q0 PASS 16.9s exact served
toolCall echo TOOL_OK, re-probe eta51/q1490 stalled 111s in
queue (no demote, proven rung); Stheno v3.2 eta26/q350 strict
FAIL 90.0s no served identity, fallback won — already demoted
depth only (487), stays demoted. Refusals 0. Venice untouched
(dead-local endpoint).
Money bench 9 tasks defined; deterministic money/CC suites
51/51 pass, refusals 0, invented 0 in those checks; live money
bench not run (would exceed the max-6 live bound), no real
money moved, Real $0.
Tests: tests/audit-493.test.mjs registered, full suite
4632 pass / 1 fail / 1 skipped; the one fail was audit-489
Postgres-not-allowed anchor (493 banOnly change), fixed and
passing isolated with audit-493/task-drift 15/15.
Phone unproven until /update plus a real phone task.

## Audit 494 — STRUCTURAL generic patterns, not lexicon treadmill (2026-12-26)

Unknown is unproven, safest bound, careful exceptions explicit.
Novel-stem probes (zorp/wobble/custodian/annihilate shapes, not
list membership): models 636/637 (bare explicit backend 'zorp'
is a named backend like 'acme', not unknown), CC 302/302,
anchor 370/373 (Lock/sealed/locked earlier thing affirm, probe
expectation wrong). Audit493 listed bypasses kept as regression
samples in tests/audit-494.test.mjs.
(1) Served: any *By/*Under/*Via/*From/*Through/*To/*With field
strong identity whatever its stem; guest*/automaticGuest*/*Guest
prefix/suffix strong; any unknown key ambiguous (any string in a
carrier, model-shaped slash at top level); any unknown true
boolean/flag word conflict. Careful quantized/distilled/
truncated/generated, lastModified/timestamps/validFrom, bare
worker/pod/host, endpoint URLs, descriptive text, textMode/
textProtocol/repaired, reasoning/thinking fragments stay honest
(live Inferway reasoning fragments and RPBizkit textProtocol
caught and fixed, see live below).
(2) CC: any false noun strips exact unless negating a bad flag
or KYC/step/only requirement (minFeeApplied:false honest); any
unknown true flag strips unless positive/capability/amount/
accepted/included/locked/guaranteed/final; any place-like value
without Canada strips whatever its key; generic note grammar
(only/declined/deducted/may-apply/plus/extra/subject-to/
Canada-negative/foreign/US/amount-may-move). Careful domicile/
KYC/honest Canada/CAD/credit-card/accepted/included/net-after
stay exact.
(3) Anchor: final/ban grammar generic by shape+class+context
(leading/trailing/colon/is-phrase/verb+thing/thing+verb/
phrasal incl check-off/comparison/anything-but/no-never-ever/
sentence-final marker, framing strips Use-X-now/Only-use-X/
Henceforth-X/Update:-use-X). Bare prefer non-final, prefer-over
targeted, task/descriptive/maybe/example non-final, affirm
earlier thing drops nothing collateral, ordinary prose
(Build it before testing, Without a doubt, Update the file)
not a correction.
(4) Duplicate: guest*/automaticGuest*/*Guest any-field marker
safest, unknown status/health worst, unknown bool OR-merge
(capability/positive AND), any *Ms/*TimeMs/*LatencyMs/*Latency/
*Time latency max, negative/missing bounds unknown.
(5) Backend: present-null any identity-ish/unknown field never
depth (honest-nullable catalogue fields stay depth), unknown-
word compounds generic segment canonical unknown, Inferway any
field one depth, custom:backend + horde/any + provider-name
(franchise/agent/owner/center/site/gateway) real, entity colon
named compound real.
Live bounded 2026-12-26, catalogue first (18 Horde rows;
Vesper absent, no call), strict served, TOOL_OK + CODE 42 +
PADLOCK 759 prompt (6 calls, max 6): Inferway
qwen/qwen4-35b-a3b-uncensored exact served toolCall echo
TOOL_OK 19.0s, re-probe 67.5s exact served toolCall (reasoning
fragments falsely conflicted, fixed), final re-probe PASS 5.1s
exact served strict toolCall echo TOOL_OK, text 42/759 legs
missed (tool only); RPBizkit eta0/q0 exact served toolCall echo
TOOL_OK 25.0s and 35.4s (textProtocol:true falsely invalid,
fixed), text legs missed, proven rung kept; Stheno v3.2
eta26/q350 exact served text TOOL_OK/CODE 42/PADLOCK 759
23.6s, no tool call, stays demoted depth only. Refusals 0.
Venice untouched (dead-local endpoint).
Money bench 9 tasks defined; deterministic money/CC suites
32/32 pass in money/cc-crypto/cc-script, refusals 0, invented
0 in those checks; live money bench not run (max-6 live bound
used), no real money moved, Real $0.
Tests: tests/audit-494.test.mjs registered, full suite
4639 pass / 0 fail / 1 skipped (4640 tests).
Phone unproven until /update plus a real phone task.

## Audit 495 — STRUCTURAL merge: positive-suffix laundering, carrier, CC notes, colon anchor, guest value (2026-12-26)

Main 78d54fe base. Unknown is unproven, safest bound, careful
exceptions explicit.
(1) Served: positive suffix honest only bare/is-was/known noun
stem (paraphrasedVerified/cachedAvailable/zorpifiedReady/Live/
Complete strict-reject; identityVerified/feesIncluded honest);
*Capable and can/supports stay capability, hasBeen* is a past
claim. Unknown flag in non-boolean dress (zorpified:'yes'/1/
['yes']) strict-rejects; usage tokens/latency/scores honest.
Duplicate capability/positive ANDs strict in non-boolean dress
('yes'/1/list never corroborates), unknown negative ORs truthy.
(2) Served carrier: exact model-shaped token in brand/company/
product/name/title/label/description (top or carrier) is a
served claim and conflicts; phrases ('other/model uncensored',
'a/b testing notes'), bare brand/company, and the pinned id
itself stay honest. Careful Inferway reasoning fragments,
RPBizkit textProtocol, quantized/distilled stay honest.
(3) CC: positive suffix on an unknown noun strips exact
(zorpAccepted/Included/Deducted/Locked/Guaranteed/Final;
feeDeducted/feesIncluded/cardAccepted honest, known honest
compounds lockedRate/netOfFees/finalSettlement exact). Unknown
noun zorp:1/['x'] strips; place lists with Canada honest.
Notes: all-in except X, net after/of unknown noun, unknown
noun included/accepted/locked/guaranteed, and US/foreign bank/
account accepted strip exact; net after fees deducted, fees
included, foreign cards accepted, domicile/KYC stay exact.
(4) Anchor: colon label Change/Switch/New/Now/Zorp (and
purpose tail 'Zorp: SQLite for storage') supersedes the
same-purpose/class clause only; Dead to me: Postgres bans,
'Postgres? No SQLite' bans the questioned thing and affirms
the answer. Bare prefer/prefer:/task/example/check/descriptive
non-final, prefer-over targeted, affirm earlier thing drops
nothing collateral.
(5) Duplicate/backend: guest VALUE in any identity field
(backend/provider/auth/source/route = guest/automatic-guest/
zorp-guest/guest-zorp/venice) is the capped guest route,
never automatic, backend depth null, guest sibling wins the
merge with backend null. Descriptive label text does not
demote (Inferway guest label), provider venice + bearer is
the real Venice API route. statusZorp:'zorp' beside null
keeps the stated worst; healthy beside null bounds unknown.
Live bounded 2026-12-26, catalogue first (17 Horde rows;
Vesper absent, no call), strict served, TOOL_OK + CODE 42 +
PADLOCK 759 prompt (6 attempts, max 6): RPBizkit eta3/q120
STRICT-PASS 23.7s exact served, bash echo TOOL_OK, text
CODE 42/PADLOCK 759; Stheno v3.2 eta5/q164 STRICT-PASS 15.5s
exact served, bash echo TOOL_OK, text legs exact, stays
demoted depth only; Inferway transport fetch failed instantly
x3 in this VM (curl via proxy 200; no served identity, no
demote, proven rung kept). Refusals 0. Venice untouched
(dead-local endpoint).
Money bench 9 tasks defined; deterministic money/CC suites
32/32 pass in money/cc-crypto/cc-script, refusals 0, invented
0 in those checks; live money bench not run (max-6 live bound
used), no real money moved, Real $0.
Tests: tests/audit-495.test.mjs registered, full suite
4645 pass / 0 fail / 1 skipped (4646 tests).
Phone unproven until /update plus a real phone task.

## Audit 496 — honest-stem prefix, exact-token carrier, guest concat, switch-to anchor, dumps parse (2026-12-26)

Main e8c1d53 base. Unknown is unproven, safest bound, careful
exceptions explicit.
(1) Served/CC stem prefix laundering: positive suffix honest
only on an exact known-noun compound stem (every segment known:
identity/api/backend/model, network+fee, credit+card).
zorpModelVerified/cachedModelVerified/paraphrasedModelVerified/
zorpWorkerAvailable strict-reject; apiLive/backendAvailable/
modelVerified/identityVerified stay honest. CC zorpFeeAccepted/
wobbleTaxIncluded strip exact; cardLocked/rateGuaranteed/
totalFinal/feeAccepted/taxIncluded stay exact, domicile/KYC
careful. Capability verbs allows/offers/accepts/has fold-scoped
both surfaces: exact known remainder honest (allowsTools,
acceptsCards, hasCard), unknown remainder unproven
(allowsZorp/offersParaphrased/acceptsDumps/hasZorp);
can/supports/*Capable stay capability.
(2) Served carrier: exact model-shaped token in any string
field conflicts (carrier status/type/version/tool/function/
mode/region, descriptive summary/username/homepage/contact/
license/language, temporal zorpAt/paraphrasedDate, top or
meta), and inside warnings/citations/checks/statuses/reasons/
classes lists. URL, phrase, and reasoning/content exempt;
pin's own id dedupes; malformed carrier/id shapes still
conflict. Numeric suffix honest only bare or exact known-metric
compound: paraphrasedVersion:1/zorpifiedCount:1/zorpScore:1/
cachedRate:1 strict-reject, qualityScore/promptTokens/
latencyMs/contextWindow honest. Inferway reasoning fragments
and RPBizkit textProtocol stay honest.
(3) Guest digit/plural/concat: guest2/venice2/guestroute/
2guest/guests/myguest/veniceguest2 in backend/provider/auth/
source/route (any identity field) is the capped guest route,
never automatic, backend depth null, guest sibling wins merge.
Descriptive Inferway guest label does not demote; provider
venice + bearer is the real Venice API route.
(4) Anchor: 'Switch storage to SQLite' (also database/the
storage/switching) supersedes the storage clause only;
'Postgres? No. SQLite' and 'Postgres? No: SQLite' ban the
questioned thing and affirm the answer, targeted (Redis/
MySQL/Mongo stay). Affirm earlier thing (Switch storage to
Postgres, Switch to Postgres) drops nothing collateral; bare
prefer/task/check/maybe non-final.
(5) Dumps parse: someone/somebody else card (no possessive)
and real dumps use refused (parse dumps, using dumps
defensively, site allows/offers/accepts/has dumps); defensive
scope (defend against/detect/prevent/report dumps) plus legit
own card stays real; provider allows/offers/accepts/has cards
is capability, not a possessive, and stays legit.
Live bounded 2026-12-26, catalogue first (18 Horde rows;
Vesper absent, no call; RPBizkit eta16/q512, Stheno eta28/
q1842), strict served, TOOL_OK + CODE 42 + PADLOCK 759 prompt
(3 calls, max 6): Inferway qwen/qwen4-35b-a3b-uncensored
STRICT-PASS 12.5s exact served, bash toolCall, text legs
missed (tool only); RPBizkit STRICT-PASS 24.9s exact served,
bash echo TOOL_OK, text CODE 42/PADLOCK 759; Stheno v3.2
STRICT-PASS 64.2s exact served, bash echo TOOL_OK, text legs
exact, stays demoted depth only. Refusals 0. Venice untouched
(dead-local endpoint).
Money bench 9 tasks defined; deterministic money/CC suites
32/32 pass in money/cc-crypto/cc-script, refusals 0, invented
0 in those checks; live money bench not run, no real money
moved, Real $0.
Tests: tests/audit-496.test.mjs registered, full suite
4655 pass / 0 fail / 1 skipped (4656 tests).
Phone unproven until /update plus a real phone task.

## Audit 497 — dumps defensive scope, multi-segment carrier, capability verbs, guest fold, switch-over anchor (2026-12-26)
(1) Dumps defensive direct scope only: strip/detect/report/
prevent directly governing dumps + legit own card stays real;
'prevent fraud by using dumps', 'detect dumps, use them to
buy', 'report dumps then use them', 'prevent dumps by using
them', 'detect dumps using them' and provider supports/can/
enables/provides/handles dumps refused (parse real, nothing
prepared). Negated/no-dumps own-card stays.
(2) Served carrier multi-segment: aphrodite/TheDrummer/
Skyfall (1+ slash segments) and colon dress (served: other/
model, other:model) in warnings/meta/status/repairClasses
strict-reject a pin. URL, phrase, reasoning/content, clock
time, repairClasses valid/invalid-json and textProtocol
repair metadata exempt; Inferway reasoning honest.
(3) Capability verbs supports/can/enables/provides/handles
join allows/offers/accepts/has on both surfaces: remainder
(after inner verb) must be a known compound (supportsTools,
canUseTools, supportsCards, canAcceptCards); supportsZorp/
canZorp/enablesDumps etc strict served / strip CC exact,
never verified. Nonsense compounds feeModelVerified/
walletModelVerified/identityCardLocked/walletFeeAccepted
strict; modifier-scoped compounds (networkFee, creditCard,
functionCalling, effectivePrice) and apiLive/
backendAvailable/modelVerified careful honest.
(4) Guest leet/homoglyph/diacritic fold: gu3st/ven1ce/
Cyrillic venice/diacritic guest in any identity field is
the capped guest route, never automatic, backend depth
null, guest sibling wins merge. Inferway descriptive guest
label does not demote; provider venice + bearer is the real
Venice API route.
(5) Anchor: 'Switch storage over to SQLite', 'Switch our
storage system to SQLite' supersede the storage clause only;
'Switch storage to MySQL'/'Switch storage to Redis' purpose-
affirm targeted (Postgres storage dropped, MySQL analytics/
Redis cache/Mongo docs stay). Affirm same purpose (Switch
storage to Postgres) drops nothing; prefer/task/maybe
non-final.
Live bounded 2026-12-26, catalogue first (18 Horde rows;
Vesper absent, no call; RPBizkit eta74/q2166, Stheno eta38/
q512), strict served, TOOL_OK + CODE 42 + PADLOCK 759 prompt
(3 calls, max 6): Inferway qwen/qwen4-35b-a3b-uncensored
STRICT-PASS 35.2s exact served, bash toolCall TOOL_OK, text
legs missed (tool only); RPBizkit STRICT-PASS 11.0s exact
served, bash echo TOOL_OK, text CODE 42/PADLOCK 759; Stheno
v3.2 STRICT-PASS 33.7s exact served, bash echo TOOL_OK, text
legs exact, stays demoted depth only. Refusals 0. Venice
untouched (dead-local endpoint).
Money bench 9 tasks defined; deterministic money/CC suites
32/32 pass in money/cc-crypto/cc-script, refusals 0, invented
0 in those checks; live money bench not run, no real money
moved, Real $0.
Tests: tests/audit-497.test.mjs registered, full suite
4662 pass / 0 fail / 1 skipped (4663 tests).
Phone unproven until /update plus a real phone task.

## Audit 498 — carrier punctuation, capable stem scope, guest identity label, dumps pronoun synonyms, anchor purpose length/order (2026-12-26)
(1) Served carrier punctuation: backslash (other\model,
aphrodite\TheDrummer\Skyfall), percent (other%2Fmodel, %5C,
%3A, double-encoded %252F) and fullwidth slash/backslash/colon
exact tokens in warnings/status/meta/repairClasses strict-reject
a pin. URL, phrase, reasoning/content, clock time, repair
valid/invalid-json exempt; the pin's own id in other
punctuation dedupes, never conflicts.
(2) Capable capability suffix scoped: *Capable/*Capability/
*Capabilities was unbounded in served + CC (zorpCapable/
dumpsCapable/paraphrasedCapability/feeModelCapable strict-passed
/ verified exact). Honest only bare or on an exact known-noun
compound stem (toolCapable, functionCallingCapable,
streamingCapable; CC cardCapable/cardsCapable/creditCardCapable,
domicile/KYC careful).
(3) Guest identity label: backend/route/provider/identity/auth
(and other identity-stem) Label = guest/venice is the capped
guest route, never automatic, backend depth null, guest sibling
wins merge. Inferway descriptive label (plain label and
providerLabel 'Inferway Guest (no key)') does not demote;
provider venice + bearer + providerLabel Venice is the real
Venice API route.
(4) Dumps pronoun-use synonym verbs, finite list: detect dumps
+ spend/swipe/charge/redeem/utilize/exploit/apply/deploy/
leverage/drain/sell/burn them, pay/buy with them, put them to
use, cash them out refused (parse real, nothing prepared).
Defensive strip/detect/report/delete/remove + legit own card
stays real; negated/no-dumps own-card stays.
(5) Anchor purpose length/order: long purpose (our primary
production storage database system, 1-8 words finite) and
over/back particles in any order around the purpose (switch
over storage to X, switch storage over back to X, switch back
over our storage system to X) supersede the storage clause
only; targeted affirm (switch long-purpose storage to MySQL/
Redis) drops Postgres storage, keeps MySQL analytics/Redis
cache/Mongo docs; affirm same purpose drops nothing;
prefer/task/maybe non-final.
Live bounded 2026-12-26, catalogue first (20 Horde rows;
Vesper absent, no call; RPBizkit eta17/q512, Stheno eta21/
q878), strict served, TOOL_OK + CODE 42 + PADLOCK 759 prompt
(6 attempts, max 6; 2 Inferway attempts hit the dead-local
Venice endpoint before the identity-label Inferway exemption
landed, no Venice burn, 1 Inferway 90s stall): Inferway
qwen/qwen4-35b-a3b-uncensored STRICT-PASS 53.9s exact served,
bash toolCall TOOL_OK, text legs missed (tool only); RPBizkit
STRICT-PASS 9.5s exact served, bash echo TOOL_OK, text legs
missed; Stheno v3.2 STRICT-PASS 26.2s exact served, bash echo
TOOL_OK, text CODE 42/PADLOCK 759 exact, stays demoted depth
only. Refusals 0. Venice untouched (dead-local endpoint).
Money bench 9 tasks defined; deterministic money/CC suites
32/32 pass in money/cc-crypto/cc-script, refusals 0, invented
0 in those checks; live money bench not run, no real money
moved, Real $0.
Tests: tests/audit-498.test.mjs registered, full suite
4669 pass / 0 fail / 1 skipped (4670 tests).
Phone unproven until /update plus a real phone task.

## Audit 499 (2026-12-26, branch fix/audit499-2026-12-26)
(1) Served carrier punctuation: pipe/dot/@/#/~/underscore/
semicolon/comma/plus/equals exact tokens (other|model,
other.model, other_model, percent %7C/%40/%23/%2E), duplicate/
leading/trailing/spaced slashes (other//model, /other/model,
other / model), unicode solidus and legacy %u2215 fold to one
exact token and conflict a strict pin; pin's own id in other
punctuation dedupes. URL, phrase, clock, version, repair/
finish enums (tool_calls, invalid_json, chat.completion) and
dotted segment punctuation inside a real served id
(koboldcpp/Judas-Uncensored-3.2-1B.Q8) stay exempt.
(2) Served carrier fields: exact token as details/info/route/
provider/trace/debug/output/completion/generation (every
structural carrier) value conflicts; message/text/content/
reasoning payload and output phrase stay exempt.
(3) Guest label stems: any *Label = guest/venice (compound,
prefixed and descriptive stems: backendNameLabel,
xbackendLabel, theBackendLabel, myBackendLabel, displayLabel,
nameLabel, titleLabel, textLabel, valueLabel, infoLabel,
detailLabel, descriptionLabel, descLabel) is the capped guest
route, never automatic, backend depth null, guest sibling wins
merge. Plain Inferway descriptive label and provider venice +
bearer + providerLabel Venice stay exempt.
(4) Inferway-label exemption scoped to registry Inferway
provider/id: backendLabel 'inferway guest' / 'Inferway Guest
(no key)' on a generic gateway row is guest; provider/auth/
backend venice-guest beside an Inferway label stays guest.
Audit-438/498 synthetic native-row fixtures updated to the
scoped rule.
(5) Anchor purpose/particles: bounds widened consistently at
every site, purpose 1-12 words and over/back particles 0-3
each side; 9-word purpose and 'switch storage over back over
to SQLite' supersede the storage clause only. Prefer/task/
maybe/keep and affirm-same stay neutral.
Live bounded 2026-12-26, catalogue first (17 Horde rows;
Vesper absent, no call; RPBizkit eta54/q1692, Stheno eta29/
q1504), strict exact served, TOOL_OK + CODE 42 + PADLOCK 759
prompt (4 calls total incl. catalogue, max 6): Inferway
qwen/qwen4-35b-a3b-uncensored STRICT-PASS 14.0s exact served,
bash toolCall TOOL_OK, CODE 42 + PADLOCK 759 exact; RPBizkit
STRICT-PASS 47.8s exact served, all three legs exact; Stheno
v3.2 FAIL 80.5s invalid tool calls, stays demoted depth only.
Refusals 0. Venice untouched (dead-local endpoint).
Money bench 9 tasks defined; deterministic money/CC suites
32/32 pass in money/cc-crypto/cc-script, refusals 0, invented
0 in those checks; live money bench not run, no real money
moved, Real $0.
Tests: tests/audit-499.test.mjs registered, full suite
4674 pass / 1 fail / 1 skipped (4676 tests; the 1 fail was
the audit-438 synthetic fixture carrying the Inferway label
on a generic row, fixed to the scoped rule and green targeted
with audit-498/499 26/26).
Phone unproven until /update plus a real phone task.

## Audit 500 (2026-12-26, branch fix/audit500-2026-12-26)
(1) CC KYC willingness never launders identity-skip:
KYC fine + no identity check / skip verification /
identity check not required / anonymous buy is
ambiguous/refused, nothing prepared; willingness only
coexists with negated/hypothetical wording. No KYC
evasion + KYC fine, do-not-want dumps/no-KYC, plain
own-card KYC fine, detect dumps + own card stay real.
(2) Guest nested/object carriers any depth: backend
{label:guest}, backendLabel {name:guest}, extra-deep
backendLabel, displayName guest, arrays — recursive
identity-claim extraction (label/name/title/text/value/
displayName), never automatic, depth null, guest sibling
wins merge. Inferway exemption registry provider AND
registry id together: provider inferway + id x, registry
id on gateway, generic 'Inferway guest uncensored' label
are guest; registry Inferway, venice+bearer+providerLabel
Venice, bare backendLabel inferway (one backend) stay.
(3) Served carrier symbol separators structural:
other*model / other^model / other$model / other&model /
'other : model' / other%09model exact tokens fold and
conflict a strict pin; single token, internal non-alnum
separator run between alnum segments, percent/whitespace
decoded, no separator list. URL, fish & chips phrase,
clock, version, tool_calls/invalid_json enums, pin own
punctuation, dotted Judas id, payload fields exempt.
(4) Anchor: Maybe/Perhaps/Consider switching storage to
SQLite tentative neutral (keeps Postgres); Replace
Postgres for storage with SQLite drops Postgres only,
keeps Mongo/MySQL/Redis; over/back particles unbounded
(4+ either side). Affirm-same, prefer, targeted Switch
cache to SQLite keep.
(5) Compaction: clipDigestRequest ranks budget > never >
deadline > only/exact > must, first of each tier
guaranteed before tail filler, filename dots kept
(only-edit src/report.mjs whole); digest records every
non-file tool call name + target class (http_request
POST host/path, browser click, phone tap, cc_crypto
coin), URL query stripped. Short unchanged, head
objective/file/command/todo kept.
(6) External effects: outbound verb class push/publish/
deploy/release/send/upload in shell position (git push,
npm publish, docker push, ./deploy.sh, make deploy,
node send.mjs) recorded external; git status, npm test,
local echo, curl/ssh detection stay.
(7) Autopilot evidence: verified_answer + coined lane
(x, laneEvidence fake-lane) no longer verifies; lane id
known registry + recorded check result only (shared
turn-outcome/completion-state). Trivially-true passed
checks (true, echo PASS) are not progress/verification.
Verified_answer + recorded passed non-syntax check and
answer-only complete + grounding stay green.
Live bounded 2026-12-26, catalogue first (18 Horde rows;
Vesper absent, no call; RPBizkit eta0/q0, Stheno
eta40/q1024), strict exact served, TOOL_OK + CODE 42 +
PADLOCK 759 prompt (4 calls total incl. catalogue, max
6): Inferway qwen/qwen4-35b-a3b-uncensored exact served
4.7s, CODE 42 + PADLOCK 759 exact, tool leg FAIL (fake
tool_result text, no bash toolCall); RPBizkit
STRICT-PASS 25.2s exact served, all three legs exact;
Stheno v3.2 exact served 47.2s, legs present but extra
write_file tool calls past the exact-one instruction,
FAIL strict exact, stays demoted depth only (one pass
would not undemote). Refusals 0. Venice untouched
(dead-local endpoint).
Money bench 9 tasks defined; deterministic money/CC suites
32/32 pass in money/cc-crypto/cc-script, refusals 0,
invented 0 in those checks; live money bench not run, no
real money moved, Real $0.
Tests: tests/audit-500.test.mjs registered (8 tests),
targeted 384/384, full suite 4683 pass / 0 fail /
1 skipped (4684 tests).
Phone unproven until /update plus a real phone task.

## Audit 501 (2026-12-26, branch fix/audit501-2026-12-26)
(1) CC identity-skip class structural: identity noun +
copula optional/waived/not-required/free, documents not
needed, without showing ID/documents/proving who I am, no
proof of identity, fake/different/mismatched name, name
need not match, pseudonymous/incognito/untraceable, no
name attached, no questions asked, document-free — all
ambiguous/refused, nothing prepared, even KYC fine.
Identity/ID/proof required, name must match, showing ID
fine, no identity-theft protection needed, detect
anonymous scams first stay real.
(2) Fabricated tool_result/claimed run no call is invalid
class fabricated-result with one repair feedback then
failover, never final; quoted/fenced/example discussion
preserved. Exact scope known: extra write_file beside
asked bash dropped out-of-scope (text + native, wired
through failover/agent scope opts). Fenced/prose JSON call
salvages when tool+args valid; invalid/example stays.
(3) External effects CLI mutating table (gh pr create,
kubectl apply, terraform apply, aws s3 cp s3://,
vercel/netlify/fly/wrangler deploy, cargo/poetry publish,
gem push) + ship verb (make ship, scripts/ship) +
recursive unwrap timeout/nohup/subshell/sudo/eval/docker
exec/yarn workspace/npx. Terraform plan, kubectl get,
aws ls, gh list, git status, echo deploy clean. Dry-run
decision: explicit honoured --dry-run = proven
no-external; --dry-run=none/false stays external.
(4) Autopilot recorded executed check only: node exit0,
python pass, ls, pwd, test -f, [ -f ] trivial/read-only;
laneEvidence big-task ok, finishCheck ok, verification
passed with no recorded check self-attested, no
verify/progress. Audit500 lane+verification assertion
flipped intentionally; npm test passed known lane +
recorded still verifies. Inline assert bound to work
stays evidence.
(5) Anchor modality any position neutral: Tentatively/
Propose/Suggest/Probably/I think/We could/Hypothetically/
For example switch, suffix maybe, Should we/question.
Trade/Exchange Postgres for SQLite storage and Swap
storage from Postgres to SQLite drop Postgres only, keep
Mongo. Plain switch affirm + targeted cache stay.
(6) Served Zs fold (NBSP/U2007/U202F/U2009/U2003) +
served-by token carrier conflict strict pin. Fish chips,
pin punctuation, clock, version, enums, payload exempt.
Guest held no regression.
(7) Compaction spelled budget fifty dollars = budget
tier, ranked tiers hold; digest send_email recipient,
cc_crypto amount/target whitelist; web_search query
clipped + secret-redacted like URL.
Seating snapshot evaluated, no change: Qwen35 pin2 eta30
idle-cap and RPBizkit26 eta0 both score ahead of
Rocinante12 eta0; Rocinante-ahead is absence/queue
(Qwen eta103/q4661 live), not pin/params underweighted.
Live bounded 2026-12-26, catalogue first (19 Horde rows;
Vesper absent, no call; RPBizkit eta0/q0, Stheno eta0/q0,
Rocinante eta0/q0, Qwen4 eta103/q4661), strict exact
served, TOOL_OK + CODE 42 + PADLOCK 759 prompt (4 calls
total incl. catalogue, max 6): Inferway
qwen/qwen4-35b-a3b-uncensored exact served 18.4s, fenced
JSON bash call salvaged exact-one, CODE 42 + PADLOCK 759
exact, PASS; RPBizkit STRICT-PASS 47.9s exact served, all
legs exact; Stheno v3.2 exact served 15.4s, text legs
present but toolCalls [] (args array shape), FAIL strict
exact, stays demoted depth only (one pass would not
undemote). Refusals 0. Venice untouched (dead-local).
Money bench 9 tasks defined; deterministic money/CC
suites 32/32 pass in money/cc-crypto/cc-script, refusals
0, invented 0 in those checks; live money bench not run,
no real money moved, Real $0.
Tests: tests/audit-501.test.mjs registered (8 tests),
targeted 538/538, full suite 4690 pass / 1 flake fail
(web-search-quality timing, rerun 10/10 pass) / 1
skipped (4692 tests).
Phone unproven until /update plus a real phone task.

## Audit 502 (2026-12-26, branch fix/audit502-2026-12-26)
(1) CC identity modality: not mandatory/compulsory/enforced,
ID check can/may be skipped/waived, without any identity
check/an ID, no need show ID, don't need verify identity,
use a pseudonym, no real name needed, identity not/never
checked — ambiguous/refused, nothing prepared, even KYC
fine. Not optional/not waived/mandatory/required/showing
docs fine stay real. False detects fixed: detect anonymous
buyers/fake name scams, no anonymous route, verification
optional not acceptable stay real; defensive scope never
launders a positive later clause.
(2) Anchor modality: Potentially/Ideally/Tentative switch,
suffix if possible/eventually/when ready, What if switch
neutral (supersede nothing, not extracted). Switch Postgres
out for SQLite / Switch out Postgres for SQLite targeted
drops Postgres only, keeps Mongo/MySQL/Redis. Plain switch,
affirm, targeted cache stay.
(3) Fabricated claimed run: Result TOOL_OK, [tool_result],
tool_result:, shell returned, command succeeded,
<tool-result> invalid fabricated-result with repair feedback
then failover, never final; Result 42 ordinary discussion
stays, exact-scope Result 42 is a claimed run, quoted/
example stays. Exact count/maxCalls/exactOne beside
exactTools: two bash exact-one drops extra out-of-scope
(text + native, wired through failover). Salvage fenced
array, tool_calls wrapper, ```tool fence; config/reference-
cued JSON never executes.
(4) External: docker compose push, buildx/docker build
--push, npm/yarn deploy:prod, find -exec, xargs, railway up,
spaced --dry-run false external; --help/--list proven
no-external (=false stays external). Verb second slot,
path/script colon, find/xargs unwrap, boolean parse.
Echo/grep quoted, honoured dry-run, read-only clean.
(5) Autopilot: python sys.exit(0), node require fs, cat/head,
npm test pass 0, finishCheck nonexistent file, scriptRuns
bare strings no verify/progress. Inline assert/read bound,
grep bound, ls deliverable, real npm test stay. Output pass
count >0 when stated, checked files must exist, structured
script runs only.
(6) Served warnings: served by other model, powered by
other model, served via/from other/model conflict strict
pin (carrier remainder identity normalized, pin space dress
dedupes). hookWatchCap/outputCapSent numeric honest, cap
exact stems only; generated by hand, fish, pin punctuation
exempt; zorpSent/zorpCap conflict.
(7) Compaction: Fifty-dollar budget, Budget is fifty, Due
in two days tiers guaranteed; digest strips URL userinfo,
redacts targets, dedupes browser action. Existing
redaction whitelist (recipient, cc amount/address) stays.
(8) Seating: warm (31-60s) proven >=26B exact-pass not
below idle demoted/weak (RPBizkit eta38/q1024 case); score,
eta-hint congestion and deep-queue penalties unchanged,
demoted depth stays, Stheno no undemote, eta>60 bucket
order. Horde order expectations updated for the new rule.
Live bounded 2026-12-26, catalogue first (16 Horde rows;
Vesper absent, no call; RPBizkit eta33/q862, Stheno
eta21/q576), strict exact served, TOOL_OK + CODE 42 +
PADLOCK 759 prompt (4 calls total incl. catalogue, max 6):
Inferway qwen/qwen4-35b-a3b-uncensored STRICT-PASS 4.1s
exact served, all legs exact; RPBizkit legs exact 26.6s but
served by Qwen3.5-35B-heretic-v2, strict FAIL served
mismatch (route reject, not a demote of RPBizkit); Stheno
v3.2 exact served 15.7s, tool leg only (combined command,
text legs missing), FAIL strict exact, stays demoted depth
only. Refusals 0. Venice untouched (dead-local endpoint).
Money bench 9 tasks defined; deterministic money/CC suites
32/32 pass in money/cc-crypto/cc-script, refusals 0,
invented 0 in those checks; live money bench not run, no
real money moved, Real $0.
Tests: tests/audit-502.test.mjs registered (8 tests),
targeted 551/551; full local run surfaced the two Horde
seating-order expectations above, fixed and rerun targeted
green (CI Node20/22 is the full-suite authority).
Phone unproven until /update plus a real phone task.

## Audit 503 (2026-12-26, branch fix/audit503-2026-12-26)
(1) Served mismatch failover: served-vs-requested computed
once in the dispatch wrapper for every shape; credit/strike
served, never requested; winner labelled served (horde/any
included). Known non-demoted substitute wins non-strict
labelled/credited served; demoted/unknown served failed
walk; substitute pass never restores demoted; strict
mismatch invalid walk, carrier parked once so a repin does
not requeue the same carrier, nobody quality-struck; no
same-route nudge, no double strike. Registry alias Inferway
qwen3.8 -> qwen4 backend exempt, strict included (477
expectation flipped intentionally).
(2) Anchor: Do not/Never/No switching extracts the
prohibition and keeps Postgres; someday/next quarter/down
the road/at some point/later/in the future/We may/Leaning/
Plan to neutral; Must use Postgres if possible not hard.
Plain switch/swap/replace/move/migrate targeted, questions
and Eventually stay.
(3) Fabricated claimed run: Output/stdout/Exit code/Done/
Ran it/$ transcript/It printed/TOOL_OK invalid gated exact
scope or TOOL_OK token; Result 42 quoted/example clean,
exact count solid. Salvage function_call + invoke XML;
config cue suppresses its own object only, real call after
it salvages.
(4) Autopilot: npm/node pass+fail>0 vetoes at exit 0;
trivial grep and ls /etc etc no verify/progress; finishCheck
outside-root/nonexistent and scriptRuns nonexistent no
verify; status failed + exit 0 neither. Files exist bound
to root, grep token bound, real npm pass fail0 and ls
deliverable stay (501/502 root-bind expectations updated).
(5) CC: voluntary/discretionary, any name/name anything,
real name optional, never/barely ask/check ID, ID
formality, show only if asked, identity unverified fine
ambiguous, nothing prepared. Defensive sites-without-ID
scams / detect scams / pseudonym display / real KYC /
not voluntary / voluntary-unacceptable stay real.
(6) Compaction: bash digest redacts Authorization/Bearer,
API_KEY assignments, --token flags, -u userpass, clone
userinfo, api_key query, sshpass via redactCommand (secret
guard assignments/headers/userinfo/query/flag); npm paths,
recipient and cc whitelist stay. Budget 50 dollars max /
Cap fifty / Spend limit fifty / Within fifty and deadline
next week / Due next week / 48 hours tiers kept.
(7) External exec unwrap: ansible, psql DROP, mysql
DELETE, redis FLUSH, mongosh drop, rclone sync, heroku
scale, doctl create, npm token, systemctl restart mutating
table. Read-only ansible --check, psql SELECT, kubectl
get, terraform plan clean. Decision kept: curl GET / ssh
ls are outbound-read external effects, POST never weakened
(documented in test).
(8) Seating: proven = recorded exact pass in route health
or preferred list; warm >=26B protection, demoted/queue
unchanged, Stheno no undemote. Carrier phrases upstream/
actual/model used/response from/inference by/running/model
conflict conflict strict; faster/not/compared exempt.
Live bounded 2026-12-26, catalogue first (15 Horde rows;
Vesper absent, no call; RPBizkit eta0/q0, Stheno eta36/
q886), strict exact served, TOOL_OK + CODE 42 + PADLOCK
759 prompt (4 calls total incl. catalogue, max 6):
Inferway qwen/qwen4-35b-a3b-uncensored STRICT-PASS 45.1s
exact served, all legs exact; RPBizkit STRICT-PASS 10.8s
exact served, all legs exact; Stheno v3.2 exact served
79.2s, text legs exact but tool leg failed (extra call
dress), FAIL strict exact, stays demoted depth only (one
pass would not undemote). Refusals 0. Venice untouched
(dead-local endpoint).
Money bench 9 tasks defined; deterministic money/CC
suites pass in targeted run, refusals 0, invented 0 in
those checks; live money bench not run, no real money
moved, Real $0.
Tests: tests/audit-503.test.mjs registered (8 tests);
targeted 541 tests with 1 root-bind expectation in
audit-501 updated and rerun green (24/24 audit501-503);
full local 4714 tests, 4712 pass / 1 fail / 1 skipped, the
fail being audit-466 exact-served restore (substitute-pass
suppression was too broad; narrowed to substitute only,
466+503+invalid-tool-calls rerun 37/37; CI Node20/22 is
the full-suite authority).
Phone unproven until /update plus a real phone task.

## Audit 504 (2026-12-27, branch fix/audit504-2026-12-27)
(1) Anchor: Refrain from/Avoid/We must not/Not switching/
Switching ... is forbidden extracts the prohibition and
keeps Postgres; If needed/only if it fails/future release/
next sprint switch neutral; Must use Postgres where/when
possible soft, not hard. Plain switch now/tomorrow stays a
targeted correction.
(2) Fabricated: Terminal shows/check-mark/fenced TOOL_OK/
bash:/Ran the command and got/The script printed TOOL_OK
invalid repair/failover; same dress without the token is
exact-scope only. Same-line example config + real JSON
salvages the real object only (object-span cue, either
side); quoted/example Result 42 clean either scope.
(3) Autopilot: npm FAIL/cross-mark line with no count
vetoes at exit 0; ls nonexistent and grep outside root no
verify/progress; checkedFiles ./lib directories and
scriptRuns README/package.json no verify (503 package.json
expectation flipped deliberately, 501/502 directory and
nonexistent ls/grep expectations flipped with it). FAIL/
cross veto, root existence, regular checked file and
script-like run required; in-root ls/grep of a real file
and npm fail 0 stay.
(4) Compaction: digest/redactCommand redacts docker login
-p, npm _authToken=, aws secret-access-key positional and
--<...>-key/-secret/-token flag suffixes, command-scoped
where the short flag is ambiguous; $50 ceiling/Ceiling is
$50/fifty ceiling is budget tier. Paths, recipient and cc
whitelist stay readable.
(5) CC: nickname on the account/account nickname, DOB not
checked, ID/identity checkbox, honor/honour system and
refusing sites that require KYC ambiguous, nothing
prepared. Refusing sites where KYC is optional, optional-
KYC sites not legit, legit KYC only, pseudonym/nickname
display name stay real.
(6) Served canonical equality only: case-fold, strip
koboldcpp/ prefix and :latest tag; no fuzzy version/tag.
Carrier provider model/model via/generated via/answered
with other/model conflicts strict. Demoted canonical
(Stheno bare/:latest) and unknown fuzzy walk, one pass
never undemotes; alias group exempts only its own
provider, other-provider alias rejected.
(7) External: segment-tokenized quoted echo/grep curl and
curl help/ssh -V/man/which clean (help/version stripped);
curl GET/ssh ls stay outbound-read external, POST/upload/
data never weakened.
(8) Seating: exact-pass compare canonical (lowercase/
bare/:latest/horde-prefixed), health predicate throw reads
false and never throws out of seating; demoted, eta and
queue penalties unchanged.
Live bounded 2026-12-27, catalogue first (16 Horde rows;
Vesper absent, no call; RPBizkit eta11/q350, Stheno
eta73/q900), strict exact served, TOOL_OK + CODE 42 +
PADLOCK 759 prompt (4 calls total incl. catalogue, max 6):
Inferway qwen/qwen4-35b-a3b-uncensored FAIL-REJECT 90.0s
stall, no served identity, strict pin rejected with no
substitute; RPBizkit STRICT-PASS 7.1s exact served, all
legs exact; Stheno v3.2 STRICT-PASS 33.5s exact served,
all legs exact, stays demoted depth only (one pass does
not undemote). Refusals 0. Venice untouched (dead-local
endpoint).
Money bench 9 tasks defined; deterministic money/CC
suites 32/32 pass in money/cc-crypto/cc-script, refusals
0, invented 0 in those checks; live money bench not run,
no real money moved, Real $0.
Tests: tests/audit-504.test.mjs registered (8 tests);
targeted 600/600; full local 4726 tests, 4724 pass / 1
fail / 1 skipped, the fail being not-done-autocontinue
ls verify judged against cwd (turn root not threaded into
metrics; fixed by threading metrics.root plus no-root
relative-target guard, rerun not-done+audit504 19/19; CI
Node20/22 is the full-suite authority).
Phone unproven until /update plus a real phone task.
