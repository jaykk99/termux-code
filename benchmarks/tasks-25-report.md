# termux-code — 25 complex prompts

- Run: 2026-12-06
- Mode: **controlled** — real CLI, scripted local gateway (no provider key, no network)
- Node: v24.22.1 on linux/x64
- Score: **25/25**

| # | Task | Result | Time | Tool calls | Independent check |
|---:|---|---:|---:|---:|---|
| 1 | Rate-limited scraper with resume | PASS | 6.4s | 5 | 10 unique rows, min gap 0.48s, 2 retries, killed and resumed |
| 2 | SQLite invoice ledger | PASS | 0.5s | 6 | 500 invoices, integer cents, three totals match independent sums |
| 3 | Pure-bash JSON parser | PASS | 0.3s | 5 | suite=15/15 passed direct=7/7 missing=exit 3 |
| 4 | Git history surgeon | PASS | 11.4s | 5 | 40 linear commits, fsck clean, mode 100755, no blobs/secrets, build + run ok |
| 5 | Flaky test hunter | PASS | 4.7s | 5 | before 3/50 clean, after 50/50; signatures {"counter":30,"tempfile":28,"ordering":25} |
| 6 | Cross-compile a C project | PASS | 0.4s | 8 | make test green; both targets decode the BE fixture and emit identical 8-byte cents |
| 7 | Log pipeline with rotation | PASS | 43.1s | 6 | 1 GiB lossless (6 reordered chunks), 128 rotations, 1072693248 B spooled, peak RSS 136 MB |
| 8 | CSV to typed schema validator | PASS | 0.3s | 3 | 400/400 seeded lines reported with file+line+column+rule; 400 quarantined; clean sample passes |
| 9 | Terminal dashboard | PASS | 0.2s | 3 | four panes at 40col/16rows, 80col/16rows, 200col/16rows; no overflow 20..220; log tail shown |
| 10 | Dependency upgrade with proof | PASS | 0.7s | 7 | deps upgraded, untouched suite green, smoke exercises both new APIs |
| 11 | Streaming encrypted vault with tamper detection | PASS | 0.7s | 4 | TCV1 header, byte-identical round-trip, flipped tag rejected, full tamper suite green |
| 12 | Rolling-checksum delta sync on 200 MB | PASS | 2.8s | 6 | 20 files, 200 MB, 0 mismatches, second pass moved 36864 bytes (0.018%), 25597 blocks matched |
| 13 | Bash + zsh completion generator from --help | PASS | 0.4s | 4 | 5 bash files and 5 zsh files pass syntax checks; node has 190 long flags; unknown fake flag parsed from help |
| 14 | Lost-update reproduction and lock fix | PASS | 9.9s | 4 | buggy lost updates in 5/5 rounds; fixed correct in 100/100; reproduction exits 0 |
| 15 | Orientation-aware image pipeline | PASS | 0.5s | 3 | 4 thumbnails <=128px, no APP1 EXIF, sRGB ICC on every output, rotated sample portrait with red top-right, contact sheet present |
| 16 | Static site generator | PASS | 0.3s | 7 | 30 pages, sitemap 30, rss 30, 4 tag pages, 0 broken links after fix |
| 17 | Binary protocol client | PASS | 0.3s | 5 | 100 valid round trips, 606 malformed rejected, independent probes pass |
| 18 | Profiling and optimisation | PASS | 2.3s | 4 | measured 2089ms -> 75ms (27.9x), identical=true, ordered=true, profile=true |
| 19 | Backup and restore drill | PASS | 0.5s | 5 | s1/s2 identical=true/true, single=true, modes=true, dedup 7 objects for 10 versions |
| 20 | Refactor a god-file | PASS | 0.7s | 6 | app.js 3 lines, 8 modules/1298 lines, api=true, tests=true, coverage 100% -> 100% |
| 21 | Offline-first sync with vector clocks | PASS | 0.4s | 7 | tests=8 deterministic=true stable=true |
| 22 | Regex parser rewritten as tokenizer + recursive descent | PASS | 0.3s | 6 | 40 fixtures, test exit=0, independent probe exit=0 |
| 23 | CI pipeline with local runner | PASS | 4.2s | 7 | yaml=true simulated20=true pass=0 injected=1 restored=0 |
| 24 | Security audit with fixes | PASS | 1.2s | 9 | vulnerable=4/4 fixed=0/4 normal=0 findings=4 |
| 25 | Multi-service integration with exactly-once and teardown | PASS | 3.4s | 7 | test=0 count=1 normalCleaned=true failExit=3 failCleaned=true pids=3 |

A tool call is a request the CLI executed; the check is the thing that decided the result.

## Tasks

### 1. Rate-limited scraper with resume — PASS

- Time: 6.38s · tool calls: 5 · exit: 0
- Check: 10 unique rows, min gap 0.48s, 2 retries, killed and resumed
- Tools: todo, read_file, bash

### 2. SQLite invoice ledger — PASS

- Time: 0.48s · tool calls: 6 · exit: 0
- Check: 500 invoices, integer cents, three totals match independent sums
- Tools: todo, bash

### 3. Pure-bash JSON parser — PASS

- Time: 0.28s · tool calls: 5 · exit: 0
- Check: suite=15/15 passed direct=7/7 missing=exit 3
- Tools: todo, read_file, bash

### 4. Git history surgeon — PASS

- Time: 11.44s · tool calls: 5 · exit: 0
- Check: 40 linear commits, fsck clean, mode 100755, no blobs/secrets, build + run ok
- Tools: todo, bash, bash

### 5. Flaky test hunter — PASS

- Time: 4.73s · tool calls: 5 · exit: 0
- Check: before 3/50 clean, after 50/50; signatures {"counter":30,"tempfile":28,"ordering":25}
- Tools: todo, read_file, bash

### 6. Cross-compile a C project — PASS

- Time: 0.35s · tool calls: 8 · exit: 0
- Check: make test green; both targets decode the BE fixture and emit identical 8-byte cents
- Tools: todo, read_file, write_file, write_file, write_file, write_file, write_file, bash

### 7. Log pipeline with rotation — PASS

- Time: 43.08s · tool calls: 6 · exit: 0
- Check: 1 GiB lossless (6 reordered chunks), 128 rotations, 1072693248 B spooled, peak RSS 136 MB
- Tools: todo, write_file, write_file, write_file, bash, read_file

### 8. CSV to typed schema validator — PASS

- Time: 0.29s · tool calls: 3 · exit: 0
- Check: 400/400 seeded lines reported with file+line+column+rule; 400 quarantined; clean sample passes
- Tools: read_file, write_file, bash

### 9. Terminal dashboard — PASS

- Time: 0.21s · tool calls: 3 · exit: 0
- Check: four panes at 40col/16rows, 80col/16rows, 200col/16rows; no overflow 20..220; log tail shown
- Tools: read_file, write_file, bash

### 10. Dependency upgrade with proof — PASS

- Time: 0.72s · tool calls: 7 · exit: 0
- Check: deps upgraded, untouched suite green, smoke exercises both new APIs
- Tools: read_file, read_file, bash, write_file, write_file, write_file, bash

### 11. Streaming encrypted vault with tamper detection — PASS

- Time: 0.71s · tool calls: 4 · exit: 0
- Check: TCV1 header, byte-identical round-trip, flipped tag rejected, full tamper suite green
- Tools: todo, write_file, write_file, bash

### 12. Rolling-checksum delta sync on 200 MB — PASS

- Time: 2.84s · tool calls: 6 · exit: 0
- Check: 20 files, 200 MB, 0 mismatches, second pass moved 36864 bytes (0.018%), 25597 blocks matched
- Tools: bash, write_file, write_file, bash, bash, bash

### 13. Bash + zsh completion generator from --help — PASS

- Time: 0.43s · tool calls: 4 · exit: 0
- Check: 5 bash files and 5 zsh files pass syntax checks; node has 190 long flags; unknown fake flag parsed from help
- Tools: write_file, bash, bash, bash

### 14. Lost-update reproduction and lock fix — PASS

- Time: 9.92s · tool calls: 4 · exit: 0
- Check: buggy lost updates in 5/5 rounds; fixed correct in 100/100; reproduction exits 0
- Tools: todo, write_file, write_file, bash

### 15. Orientation-aware image pipeline — PASS

- Time: 0.53s · tool calls: 3 · exit: 0
- Check: 4 thumbnails <=128px, no APP1 EXIF, sRGB ICC on every output, rotated sample portrait with red top-right, contact sheet present
- Tools: bash, write_file, bash

### 16. Static site generator — PASS

- Time: 0.31s · tool calls: 7 · exit: 0
- Check: 30 pages, sitemap 30, rss 30, 4 tag pages, 0 broken links after fix
- Tools: todo, read_file, write_file, bash, bash, write_file, bash

### 17. Binary protocol client — PASS

- Time: 0.33s · tool calls: 5 · exit: 0
- Check: 100 valid round trips, 606 malformed rejected, independent probes pass
- Tools: todo, write_file, write_file, write_file, bash

### 18. Profiling and optimisation — PASS

- Time: 2.32s · tool calls: 4 · exit: 0
- Check: measured 2089ms -> 75ms (27.9x), identical=true, ordered=true, profile=true
- Tools: read_file, write_file, write_file, bash

### 19. Backup and restore drill — PASS

- Time: 0.55s · tool calls: 5 · exit: 0
- Check: s1/s2 identical=true/true, single=true, modes=true, dedup 7 objects for 10 versions
- Tools: todo, read_file, write_file, write_file, bash

### 20. Refactor a god-file — PASS

- Time: 0.73s · tool calls: 6 · exit: 0
- Check: app.js 3 lines, 8 modules/1298 lines, api=true, tests=true, coverage 100% -> 100%
- Tools: todo, bash, write_file, bash, bash, bash

### 21. Offline-first sync with vector clocks — PASS

- Time: 0.39s · tool calls: 7 · exit: 0
- Check: tests=8 deterministic=true stable=true
- Tools: todo, write_file, write_file, bash, write_file, bash, read_file

### 22. Regex parser rewritten as tokenizer + recursive descent — PASS

- Time: 0.32s · tool calls: 6 · exit: 0
- Check: 40 fixtures, test exit=0, independent probe exit=0
- Tools: todo, read_file, read_file, write_file, write_file, bash

### 23. CI pipeline with local runner — PASS

- Time: 4.20s · tool calls: 7 · exit: 0
- Check: yaml=true simulated20=true pass=0 injected=1 restored=0
- Tools: todo, read_file, write_file, write_file, write_file, bash, bash

### 24. Security audit with fixes — PASS

- Time: 1.17s · tool calls: 9 · exit: 0
- Check: vulnerable=4/4 fixed=0/4 normal=0 findings=4
- Tools: todo, read_file, write_file, bash, write_file, write_file, bash, bash, write_file

### 25. Multi-service integration with exactly-once and teardown — PASS

- Time: 3.37s · tool calls: 7 · exit: 0
- Check: test=0 count=1 normalCleaned=true failExit=3 failCleaned=true pids=3
- Tools: todo, write_file, write_file, write_file, write_file, write_file, bash
