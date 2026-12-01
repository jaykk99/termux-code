#!/usr/bin/env node
import { workspaceDoctor } from '../lib/workspace-doctor.mjs';
if (process.argv.length > 3) {
  console.error('Usage: termux-code-doctor [workspace]');
  process.exitCode = 2;
} else {
  try {
    const result = await workspaceDoctor(process.argv[2] || process.cwd());
    console.log(JSON.stringify(result, null, 2));
    process.exitCode = result.nodeSupported ? 0 : 1;
  } catch {
    console.error('Workspace diagnostics could not complete. Check that the directory exists and is accessible.');
    process.exitCode = 2;
  }
}
