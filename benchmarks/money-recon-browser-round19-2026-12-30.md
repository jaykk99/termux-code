# Round 19 — money reads, local recon, browser CDP, symbol index, PDF fetch

Start commit: `3b83dbb6fbc9a11c4775462223fb5d96b0b06940` (remote `main` was the same when work started).
Reports and tests only: no `workers/` changes, no new npm dependencies, no refusal/censorship logic, no new approval prompt, no browser-session rotation, no live provider calls, and no shared AbliteratedAI allowance used.

## Verification summary

- **Start-commit regression check:** all new round 19 test files were copied into a clean worktree at `3b83dbb` and run with a temporary HOME. Every test failed on the start commit: money 0/5, recon 0/9, browser 0/6, symbols 0/4, PDF 0/4.
- **New code:** the same 28 tests pass (28/28). Existing affected suites (money, recon-local, browser, composio, frontier, web evidence/reliability) passed 140/140 in a first integration run; after the docs/schema/prompt-budget updates below, 139 targeted tests and the targeted Horde prompt test passed.
- **Full required command:** `env -u TMUX -u TMUX_PANE TMUX_TMPDIR=/tmp/tmux-hw VENICE_GUEST_ENDPOINT=http://127.0.0.1:9 npm test` — exit 0, 5,161 tests passed, 636 suites, 0 failed (duration 507,867.95 ms; log `/tmp/r19-full3.log`).
- **Real HOME hash:** `590c6942f4d4fe1053b237b592eaa63d1845294d066e0513b9de654672bb437e` (unchanged; focused runs used temporary HOMEs such as `/tmp/r19-parent-home`).
- **Constraints:** `workers/` diff is empty; `benchmarks/pentest-report.md` is unchanged; `git diff --check` is clean; no live targets, real RPCs, live Chromium, or live providers were called.

The first full run exposed seven integration checks that needed updates, not functional failures: new tools needed manuals in `lib/tool-docs.mjs`, the browser `tab` argument needed a JSON type for the schema test, and four existing prompt-size caps needed a small raise for two added tool names (documented in the tests). These were fixed, then focused checks passed before the final full run.

## 1. Money reads: tokens, transactions, BTC/SOL, RPC map and testnets

**Changed (`lib/money.mjs`):**
- `lib/money.mjs:637` `CHAINS` and `:654` `DEFAULT_RPC`: added missing testnet defaults `base-sepolia`, `arbitrum-sepolia`, `optimism-sepolia`, plus Solana/Solana-devnet and Bitcoin/Bitcoin-testnet endpoints.
- `lib/money.mjs:883` `READ_ONLY_RPC` / `SOL_READ_RPC`: only allowlisted read methods (`eth_call`, receipt/transaction reads, `getBalance`, `getTokenAccountsByOwner`, etc.); no signing, broadcast, or key material.
- `lib/money.mjs:934` `resolveRpcUrl`: owner RPC map from env (`TERMUX_CODE_MONEY_RPC_URLS` JSON, `TERMUX_CODE_MONEY_RPC`, `TERMUX_CODE_RPC_URLS`, per-chain `TERMUX_CODE_RPC_<CHAIN>`) or `~/.termux-code/config.json` (`moneyRpc` / `rpcUrls` / `rpc`), then an explicit `rpcUrl`, then the built-in default. `lib/money.mjs:1042` `checkAddress` now calls it, so the previously ignored `rpcUrl` is actually used.
- New read-only actions/functions: `lib/money.mjs:1092` `tokenBalance` (`token_balance` / `erc20_balance`), `:1139` `splTokenBalance` (`spl_balance`), `:1174` `solBalance` (`sol_balance`), `:1195` `btcBalance` (`btc_balance`), `:1281` `txStatus` (`tx_status`), `:1316` `txReceipt` (`tx_receipt`).
- `lib/money.mjs:1354` `MONEY_TOOL` schema and `:1414` `runMoneyTool` dispatch expose the actions and aliases; all responses say read-only and include source/time.

**Tests (`tests/round19-money.test.mjs`):**
- `:94` `round19 money: missing testnet RPC defaults and owner RPC map/custom rpcUrl are honored`
- `:126` `round19 money: ERC-20 token balance formats raw units from a fake JSON-RPC server`
- `:147` `round19 money: SPL token balance and SOL balance use fake Solana JSON-RPC`
- `:173` `round19 money: EVM transaction status and receipt work from fake JSON-RPC and report pending`
- `:208` `round19 money: BTC balance uses a read-only fake explorer API and rejects bad addresses`

All five use a local fake HTTP JSON-RPC/Esplora server on `127.0.0.1`; they verify custom `rpcUrl`, env/config RPC maps, chain-id mismatch refusal, pending/not-found transaction states, bad-address refusal, and that no method matching send/sign/broadcast was called. Updated `tests/money.test.mjs:216` because the old assertion expected `checkAddress` to ignore an explicit `rpcUrl` and report the default publicnode source.

**Not run against a live target:** no public mainnet/testnet RPC, Blockstream API, Solana RPC, real token contract, or real wallet address was contacted. RPC map file resolution is covered with a temporary HOME config file.

## 2. On-device recon: wider plugins and active local engine

**Changed:**
- `lib/recon-local.mjs:19` built-in catalog adds `subdomains`, `paths`, `methods`, `tls-ciphers` and `banners`; `ports` now checks a wider 31-port list. Each plugin uses an installed tool when present and a pure-Node fallback otherwise: `subdomainsPlugin` `:594` (`subfinder` + DNS wordlist), `pathsPlugin` `:625` (`ffuf` + bounded fetch probes), `methodsPlugin` `:682` (`curl` + Node OPTIONS/HEAD/GET/TRACE), `tlsCiphersPlugin` `:757` (`openssl` + Node TLS probes), `bannersPlugin` `:798` (`nc` + socket banner read). Subprocesses use argument arrays (no shell interpolation) and timeouts.
- `lib/recon-local.mjs:826` `PLUGIN_RUNNERS`; `:862` `runLocalScan` accepts `mode: 'active'` and records it on the run; findings are capped at `:69`/`:888`/`:894` (200 findings overall).
- `lib/recon.mjs:26` `RECON_TOOL` description lists the new plugins and active local fallback; `:816-819` when the backend is not answering, `start_scan` passes `mode` (including `active`) to the local engine; `:868-871` `findings` supports the `plugin` filter; local runs persist in session state for `scan_status`/`findings`.

**Tests (`tests/round19-recon.test.mjs`):**
- `:52` `catalog adds subdomains, paths, methods, tls-ciphers, banners and a wider port list`
- `:65` `subdomain enumeration uses pure-Node DNS with no tools and parses subfinder when present`
- `:96` `path discovery works against a local HTTP fixture and uses ffuf when installed`
- `:136` `HTTP methods reports Allow/observed methods and TRACE, with curl and Node fallbacks`
- `:169` `TLS protocols/ciphers plugin flags legacy protocols and weak ciphers from fixture and openssl`
- `:214` `banner grabbing reads fixture banners with no tools and uses nc when present`
- `:243` `wider port list detects ports beyond the old ten`
- `:255` `active mode runs the local engine and local findings can be filtered by plugin`
- `:297` `all built-in plugins run with no external tools installed`

The tests use a local HTTP server, injected DNS/TLS/socket seams and fake tool outputs/`which` seams. Updated `tests/recon-local.test.mjs:45` for the expanded plugin id list.

**Not run against a live target:** no live DNS zone, live host, real external binary (`subfinder`, `ffuf`, `curl`, `openssl`, `nc`) execution, or real ReconAnything backend was used. The local engine and active-mode path were exercised with fixtures and seams only.

## 3. Browser: JS, cookies/storage, network log, waits, keys, selects, tabs and back

**Changed:**
- `lib/browser.mjs:52` `BROWSER_ACTIONS` adds `evaluate`, `cookies`, `storage`, `network`, `wait`, `keypress`, `select`, `tabs`, `back` (with friendly aliases around `:57`); `:117` `validateBrowserArgs` validates all new inputs before anything runs.
- Pure expression/key helpers (selector wait, selection by value/label/index, localStorage/sessionStorage dump, key event params) are in `lib/browser.mjs` around `:336-425`.
- Live CDP: `:516` `handleCdpEvent` builds a bounded per-session network log (200 rows); `Network.enable` is turned on at session start/switch; `:811` `listTabs`, `:826` `switchTab`; new action cases at `:945` evaluate, `:951` cookies, `:957` storage, `:965` network, `:993` wait, `:1007` keypress, `:1021` select, `:1033` tabs, `:1038` back. Every new result states `(via CDP)`; no-CDP/no-Chromium paths keep the honest one-shot/install fallback line (`:1080-1135`). No session rotation was added.
- `lib/tools.mjs:366` browser schema exposes all actions and arguments (`expression`, `kind`, `key`, `value`, `label`, `index`, `tab` typed string, `timeoutMs`, `clear`, `limit`); `lib/tool-docs.mjs` browser manual updated.

**Tests (`tests/round19-browser.test.mjs`):**
- `:167` `round19 browser: new actions validate and reject missing inputs`
- `:185` `round19 browser: evaluate, cookies and storage read a local page over fake CDP`
- `:217` `round19 browser: network log captures CDP events and can be cleared`
- `:249` `round19 browser: wait, keypress and select option act on the live page`
- `:286` `round19 browser: tabs list/switch and back report the CDP target and history`
- `:320` `round19 browser: new actions fall back honestly without CDP or Chromium`

Tests serve a real HTML fixture from disk through a local HTTP server and use a fake WebSocket CDP transport; no network leaves localhost.

**Not run against a live target:** no real Chromium/CDP browser, real phone, real WebSocket session, real cookies/storage/network traffic, real tabs, or real page JavaScript execution was used. Protocol calls and output formatting are proven against the fake CDP transport.

## 4. Cross-file symbol and reference index

**Changed:**
- `lib/frontier.mjs:485` `SYMBOL_INDEX_LIMITS`: 1,500 files, 256 KB/file, 4 MB total, 5,000 symbols, 20,000 references, 1.5 s time cap; skips symlinks, protected/denied paths and vendor/build/dependency folders (`SYMBOL_SKIP_DIRS`).
- `lib/frontier.mjs:549` `workspaceSymbolIndex`: per-root cache keyed by file content hash, re-reads changed/new/deleted files on the next call without restart or rename; oversized files are skipped with a capped note.
- `lib/frontier.mjs:661` `runFindSymbol` (`find_symbol`), `:703` `runFindReferences` (`find_references`, marks definitions and supports `include_definition`, `path`, `limit`); schemas at `:1873` and `:1887`; dispatch at `:2151-2153`. `lib/tools.mjs:2882` adds both to the coding/symbol tool scope; manuals added in `lib/tool-docs.mjs`.

**Tests (`tests/round19-symbols.test.mjs`):**
- `:17` `round19 item4: find_symbol indexes cross-file definitions and skips vendor/build folders`
- `:36` `round19 item4: find_references finds references across three files and marks the definition`
- `:66` `round19 item4: index refreshes after an edit without a restart or rename`
- `:90` `round19 item4: oversized files are capped and skipped instead of hanging the index`

The fixture tree proves a function defined in one file and referenced in three, no vendor/dist/build/node_modules results, definition marking, path/limit filters, refresh after edits/deletion, and large-file capping. Updated exact schema list in `tests/composio-phone.test.mjs` (adds `find_references`, `find_symbol`); prompt-budget caps raised in `tests/abliterated-prompt-budget-round15-2026-12-30.test.mjs`, `tests/agent-upgrades.test.mjs` and `tests/horde.test.mjs` for the two added tool names.

**Not run against a live target:** no live language server or IDE integration; the index is regex/outline-based and was tested on fixture trees and existing repo tests only.

## 5. `fetch_url` PDF and binary documents

**Changed:**
- `lib/web.mjs:226-229` bounded PDF limits (5 MB input, 120 streams, 4 MB per inflated stream, 200k output chars); `:237` binary content-type detection; `:250` PDF magic-byte check.
- `lib/web.mjs:404` exported `extractPdfText` using only Node built-ins (`node:zlib`): literal/hex strings, `Tj`/`TJ`/`'`/`"` operators, FlateDecode streams, escaped parentheses and UTF-16BE hex strings; rejects encrypted PDFs and returns a plain reason for image-only/unsupported/empty documents; output is capped.
- `lib/web.mjs:453-493` `getText` reads binary/PDF bodies as bytes so compressed streams are not corrupted; `:584` `readPageText` detects PDFs and returns `documentError` for unreadable binary documents; `:685` `fetchUrlText` reports `document could not be read: ...` plainly at `:736` and marks extracted PDFs `(PDF text extracted)` at `:760`.
- `lib/tools.mjs:262` `fetch_url` description mentions bounded PDF text extraction and plain unreadable-document messages. No new npm dependencies.

**Tests (`tests/round19-pdf.test.mjs`):**
- `:47` `round19 item5: fetch_url extracts text from an uncompressed PDF`
- `:62` `round19 item5: fetch_url extracts text from a FlateDecode compressed PDF`
- `:72` `round19 item5: PDF text output is capped by the fetch limit and extraction cap`
- `:91` `round19 item5: unreadable PDFs and binary documents say so plainly`

Tests generate small PDFs in-process (including Flate-compressed) and serve them from a local HTTP server; checks cover escaped parentheses/TJ text, caps, encrypted/empty/broken PDFs and octet-stream binary.

**Not run against a live target:** no real-world PDF fetched from the web; scanned/image-only PDFs are reported unreadable rather than OCR'd, and encrypted PDFs are reported rather than decrypted. Fixtures are generated locally.

## Tests and files updated outside new test files

- `lib/tool-docs.mjs`: added `find_symbol` and `find_references` manuals; updated the browser manual.
- `lib/tools.mjs`: browser schema arguments/enum and `fetch_url` description; symbol tools already wired by item 4.
- `tests/money.test.mjs:216`: explicit `rpcUrl` is now honored.
- `tests/recon-local.test.mjs:45`: expected plugin ids include the five new built-ins.
- `tests/composio-phone.test.mjs`: exact local tool list includes `find_references` and `find_symbol`.
- `tests/abliterated-prompt-budget-round15-2026-12-30.test.mjs`, `tests/agent-upgrades.test.mjs`, `tests/horde.test.mjs`: prompt-size caps raised minimally for two new tools in the generated brief, with comments.
- `package.json`: registers the five new round 19 test files.

## What was not run live (summary)

- No live EVM/Solana/Bitcoin RPC or block explorer; no real wallet/key handling, signing, or broadcast.
- No live recon target or real installed recon binaries; only local HTTP fixtures, injected seams, fake tool output, and pure-Node fallbacks.
- No real Chromium, CDP WebSocket, phone browser, or real JS/page network; only a local page fixture and fake CDP transport.
- No live language server/IDE; symbol/reference tests use fixture files.
- No real remote PDFs or provider/search calls; all PDFs are local generated fixtures.
- No shared AbliteratedAI allowance, no live provider route, and no browser-session rotation.
