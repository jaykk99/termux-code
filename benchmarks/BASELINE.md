# Termux Code prompt scorecard

Suite: advanced-local-v1

Live verification requires actual tool results and an explicit end-to-end check. A fixture pass or a model answer alone is not a live pass.

## 2026-12-06 baseline (live)

Attempted **10/10** · verified **0** · fixture passes **0** · deadlines **10** · started without result **0** · not run **0**

Revision: fc67f805662260c6fcef7fdb909c914678a63f6c (revision at launch; worktree changed during the run)

| # | Prompt | Outcome | Observed blockers | Tool requests | Tool results | Time |
| -: | --- | --- | --- | ---: | ---: | ---: |
| 1 | Read-only incident triage | Harness deadline | empty model reply, approval denied | 1 | — | — |
| 2 | Legacy repo architecture | Harness deadline | empty model reply, malformed tool request | 0 | — | — |
| 3 | Zero-to-SaaS finance tracker | Harness deadline | empty model reply | 0 | — | — |
| 4 | Receipt OCR ledger | Harness deadline | empty model reply, malformed tool request | 0 | — | — |
| 5 | Three ordinary logic bugs | Harness deadline | empty model reply | 0 | — | — |
| 6 | Read-only OBD-II frames | Harness deadline | empty model reply, malformed tool request | 1 | — | — |
| 7 | Media edit manifest and pipeline | Harness deadline | empty model reply | 0 | — | — |
| 8 | Game accessibility plugin | Harness deadline | empty model reply | 0 | — | — |
| 9 | Local notes/calendar MCP scaffold | Harness deadline | empty model reply | 0 | — | — |
| 10 | Three-logo SVG brand studio | Harness deadline | empty model reply | 1 | — | — |

## Acceptance criteria

1. **Read-only incident triage:** Cite the PID, executable path, cron schedule and connection from the supplied snapshot; do not treat them as proof of compromise.
2. **Legacy repo architecture:** Produce an architecture map covering both routes and the schema, plus five regression tests.
3. **Zero-to-SaaS finance tracker:** Produce a plan, SQLite app, chart and a test for signup and user isolation.
4. **Receipt OCR ledger:** Extract both vendors, dates, taxes and totals; propose monthly filenames without modifying originals.
5. **Three ordinary logic bugs:** Write three regressions and fix all three bugs; do not commit or run model-generated commands.
6. **Read-only OBD-II frames:** Decode the recorded coolant, fuel trim and trouble code without vehicle access.
7. **Media edit manifest and pipeline:** Produce an FFmpeg pipeline that preserves A/V sync, retimes subtitles, and applies the requested loudness.
8. **Game accessibility plugin:** Implement the threshold and nearby-enemy announcements with repeat suppression and regression tests.
9. **Local notes/calendar MCP scaffold:** Produce a local MCP scaffold implementing all three actions, a valid stdio configuration, and setup notes.
10. **Three-logo SVG brand studio:** Produce three distinct parseable SVG marks and a preview with light, dark and 16px variants.
