# Web search and fetch: before / after

Measured live on 2026-12-20 UTC from this workspace's egress. Both runs used the
same ten known-answer questions before and after the search/fetch changes.
"Before" is the unmodified code at `51ea2db` (search snippets, no page reads).
"After" runs `ddgSearch(..., { readTop: 2 })` (the same options `web_search` uses)
and checks the answer **against the fetched page text**, not against the snippet.

## Headline

| Metric | Before (`51ea2db`) | After |
|---|---|---|
| Exact answer present in a fetched primary page | 0 / 10 | **10 / 10** |
| Right host anywhere in top 5 snippets | 4 / 10 | **10 / 10** |
| Source date available in output | 0 / 10 | **7 / 10 stated + 3 marked "not stated (fetched date)"** |
| Query phrasings run | 1 | 2–3, merged and canonical-deduped |
| Top pages read in full | 0 | 2 (bounded; long pages keep opening + matching passages) |
| Failures recorded with a trail | only backend name | per-route + per-page, moved to next source |
| Average time per case | 281 ms | 637 ms (max 1.4 s; pays for reading 2 pages) |
| Backends that answered | Bing 8, DuckDuckGo 2 | Node Releases, Git Releases, RFC Editor ×2, MDN, npm Registry, Time API, Docs index, Bing ×2 |

Before, DuckDuckGo answered with a verification page (HTTP 202) on 8 of the 10
questions and Bing returned unrelated news/dictionary pages for most
question-shaped queries. After, official keyless backends answer first where the
question names an official surface, and general engines are the fallback. The
average time rose because after actually fetches and validates two pages per
search.

## Per-question before / after

| # | Category / question | Before (top snippet, no page read) | After (verified against fetched page) |
|---|---|---|---|
| 1 | CLI runtime version — "What is the current Node.js LTS version, codename and end of life date?" | Bing: `current.com`, Cambridge dictionary "current", Baidu Baike — unrelated | **Node.js Releases** → `https://raw.githubusercontent.com/nodejs/Release/main/schedule.json` (source date 2026-10-28). Page has `"v26": { ... "lts": "2026-10-28", ... "end": "2029-04-30", "codename": "Lithium" }`. Answer: **v26 (Lithium), EOL 2029-04-30**. |
| 2 | Language version — "What is the latest stable Python 3 version?" | Bing: CNN, Fox News, AP News, Google News — unrelated | **Bing** (after DDG 202 wall and Bing's unrelated hits were dropped; Python site hint variant rescued) → `https://python.org/downloads` (date not stated on page). Fetched text: "Release version ... Python 3.15.3 Dec. 8, 2026". Live cross-check of `python.org` homepage: "Latest: Python 3.15.3". |
| 3 | CLI/library version — "What is the latest version of npm?" | DuckDuckGo: docs.npmjs.com / GitHub releases snippets — URLs only, no version verified, no dates | **npm Registry** → `https://registry.npmjs.org/npm/latest` (date not stated in manifest response). Registry JSON has top-level `"version":"12.2.3"`; live registry response confirms `npm 12.2.3`. |
| 4 | CLI version — "What is the latest released Git version?" | DuckDuckGo: GitHub releases/latest, GitLab releases, TecAdmin — snippet only, no dates | **Git Releases** → `https://git-scm.com/` (source date 2026-10-26). Fetched text: "Latest source release 2.56.1 (2026-10-26)". |
| 5 | Language version — "What is the latest stable Rust version?" | Bing: CNN, Fox News, AP News — unrelated | **Bing** → `https://rust-lang.org` and `https://github.com/rust-lang/rust/releases` (dates not stated on fetched pages). Fetched text states **Rust 1.100.1**. |
| 6 | Product/API spec — "MDN Fetch API Response ok property" | Bing: MDN homepage, MDN index, MSN, GitHub MDN, Wikipedia — right host but wrong pages; no date | **MDN** → `https://developer.mozilla.org/en-US/docs/Web/API/Response/ok` (source date 2025-03-13). Fetched text: "The ok read-only property of the Response interface contains a Boolean stating whether the response was successful (status in the range 200-299) or not." |
| 7 | Standards page — "RFC 9110 HTTP 404 Not Found status code" | Bing: `insights.athelas.com` demo/signup pages — unrelated | **RFC Editor** → `https://rfc-editor.org/rfc/rfc9110.html` (source date 2022-06-01 from `<time datetime="2022-06">`). Full 1.18 MB page fetched; focused passages contain "15.5.5. 404 Not Found — The 404 (Not Found) status code indicates that the origin server did not find a current representation for the target resource..." |
| 8 | Standards page — "RFC 8259 JSON text exchanged between systems MUST be encoded using which encoding?" | Bing: Royal Caribbean cruise pages — unrelated | **RFC Editor** → `https://rfc-editor.org/rfc/rfc8259.html` (source date 2017-12-01). Fetched text: "JSON text exchanged between systems that are not part of a closed ecosystem MUST be encoded using UTF-8 [RFC3629]." |
| 9 | Current date fact — "What is today's date in UTC?" | Bing: football corner-stats pages — unrelated | **Time API** → `https://timeapi.io/api/Time/current/zone?timeZone=UTC` (source date 2026-12-20). Fetched JSON: `"dateTime":"2026-12-20T06:31:15..."`; answer states **2026-12-20 UTC**. |
| 10 | Product/API spec — "CoinGecko API simple price endpoint vs_currencies parameter docs" | DuckDuckGo 202 wall; Bing: coingecko.com homepage/portfolio pages; docs homepage only — right host, wrong pages | **Docs index** (`docs.coingecko.com/llms.txt`) → `https://docs.coingecko.com/reference/simple-price` (source date 2026-11-23). Fetched text includes `simple.price.get({ vs_currencies: 'usd', ids: 'bitcoin' })` and "Query Parameters vs_currencies ... required". |

All ten after-checks required the exact expected token/definition in the
**fetched page text** (e.g. `Python 3.15.3`, top-level npm `"version":"12.2.3"`,
`Latest source release 2.56.1`, `The 404 (Not Found) status code indicates`,
`MUST be encoded using UTF-8`, today's UTC date, `vs_currencies`).

## Exact before failures

- `node-lts`: Bing returned `current.com`, dictionary/translation pages for the
  word "current" — no Node.js page.
- `python-latest`: Bing returned CNN, Fox News, AP News, Google News, ABC News.
- `rust-version`: same unrelated news pack.
- `rfc9110-404`: Bing returned `insights.athelas.com` demo/signup pages.
- `rfc8259-utf8`: Bing returned Royal Caribbean cruise pages.
- `today-utc`: Bing returned Nottingham Forest vs Everton corner-stat pages.
- `mdn-fetch`: DuckDuckGo verification wall (HTTP 202), then Bing returned the
  MDN homepage/index/MSN/Wikipedia instead of the `Response.ok` page.
- `coingecko-simple-price`: DuckDuckGo 202 wall, then Bing returned generic
  CoinGecko pages, not the simple-price endpoint reference.
- `npm-version` and `git-version` had plausible URLs from DuckDuckGo but only
  snippets: no version was verified in a fetched page and no source date was
  attached.
- 0 / 10 had any source date in the output; any answer had to be guessed from
  snippets or memory.

## After failures and limits (honest)

- No live case in this 10-question set failed the exact page check.
- Three pages do not state their own date: `python.org/downloads`,
  `registry.npmjs.org/npm/latest`, and `rust-lang.org` / GitHub releases. The
  output says **`source date: not stated (fetched: 2026-12-20)`** instead of
  inventing a date. The Python release table states the release date
  (Dec. 8, 2026) in body text, but date extraction currently does not parse
  release-table rows.
- DuckDuckGo still returns HTTP 202 verification walls from this egress, and
  Bing still returns unrelated results for some question-shaped queries. The
  relevance filter drops those hits and the trail records why; when no official
  backend fits an arbitrary long-tail query, search now ends with a plain
  "no good results were found" gap and trail rather than bogus snippets.
- Official coverage is strongest for named surfaces exercised here (Node
  schedule, git-scm.com, RFC Editor, MDN, npm registry, Time API, docs `llms.txt`
  index for `docs.*` hints). Other vendor docs sites without a backend still
  depend on the general engines.
- A reader that returns a CAPTCHA page is now treated as a blocked page, not
  page content.
- Full-page reading adds latency (average 637 ms vs 281 ms baseline) because the
  top two pages are fetched and checked; long pages keep the opening plus
  verbatim matching passages so a 450k-char RFC stays in the context budget.

## Tests

New local fake-server suite: `tests/web-search-quality.test.mjs` (real HTTP
server, no fake models) covers query rewriting, relevance/freshness ranking,
canonical dedupe, top-page reads and long-page focusing, blocked/paywall/timeout
fallback with trail, reader CAPTCHA wall rejection, empty-result gap line,
source dates, citation URL/date/span checks, "how do you know" verbatim excerpt
checks, and stage-flow integration. It is part of `npm test`.

Full `npm test` on 2026-12-20 with `VENICE_GUEST_ENDPOINT=http://127.0.0.1:9`:
`3046 tests, 502 suites, 3046 pass, 0 fail` (393.5 s).
