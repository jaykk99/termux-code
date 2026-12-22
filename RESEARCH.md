# Verification research

Checked 2026-12-22 UTC.

- [Node 22 test runner and reporters](https://nodejs.org/docs/latest-v22.x/api/test.html#test-reporters):
  TAP and spec report real execution separately from skipped tests. Use counts
  and exit status together; a zero process exit can accompany all tests being
  skipped. The actual local repro used Node 24; the repository CI exercises
  Node 20 and 22.
- [npm ci](https://docs.npmjs.com/cli/v11/commands/npm-ci/): keep dependency
  installation locked for CI. The local verification subset needs no dependency
  migration or new runner.

Trade-off: withholding verification for missing or clipped summary counts is
preferable to claiming a test passed. A test file can still print arbitrary
text, so summary parsing is not an authenticity guarantee or a substitute
for independent end-to-end checks. No ADR is needed for this parser fix.
