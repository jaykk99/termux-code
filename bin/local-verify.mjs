#!/usr/bin/env node
import { runLocalVerificationCli } from '../lib/local-verification.mjs';
if (process.argv.length !== 2) {
  console.error('Usage: node bin/local-verify.mjs (from the local project directory)');
  process.exitCode=2;
} else {
  process.exitCode = await runLocalVerificationCli(process.cwd());
}
