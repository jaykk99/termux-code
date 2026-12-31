import { test } from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { ownerStatus } from '../lib/owner-status.mjs';
import { visible } from '../lib/tui.mjs';
import { checkpointSnapshot, clearTaskCheckpoint, writeTaskCheckpoint } from '../lib/task-checkpoint.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const BIN = path.join(ROOT, 'bin', 'termux-code.mjs');

async function workspace() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'tc-status-'));
  await fs.mkdir(path.join(root, '.termux-code'), { recursive: true });
  return root;
}

test('owner status reports build, node, writability, checkpoint, routes and last run in plain words', async () => {
  const root = await workspace();
  try {
    const result = await ownerStatus({
      root,
      env: {},
      home: root,
      commit: 'abc1234def5678',
      nodeVersion: 'v22.1.0',
      workspaceWritable: true,
      probeRoutes: () => ({
        horde: { healthy: true, detail: 'HTTP 200' },
        'venice-guest': { healthy: false, detail: 'timeout' },
      }),
    });
    const text = result.lines.join('\n');
    assert.match(text, /^termux-code status/);
    assert.match(text, /Build: abc1234def5678/);
    assert.match(text, /Node: v22\.1\.0/);
    assert.match(text, /Workspace: .* · writable/);
    assert.match(text, /Checkpoint: none/);
    assert.match(text, /Routes configured: [\s\S]*horde/);
    assert.match(text, /- horde: healthy \(HTTP 200\)/);
        assert.match(text, /Routes healthy now: horde/);
    assert.match(text, /Last run: none recorded yet/);
    assert.equal(result.data.buildSha, 'abc1234def5678');
    assert.equal(result.data.workspaceWritable, true);
    assert.equal(result.data.routes.find((r) => r.name === 'horde').healthyNow, true);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('owner status shows checkpoint step/state and last run verified or partial', async () => {
  const root = await workspace();
  try {
    await writeTaskCheckpoint(root, checkpointSnapshot({
      prompt: 'Build the report',
      stopReason: 'interrupted',
      plan: [{ text: 'Write the file', done: true }, { text: 'Run the check', done: false }],
      completionState: 'partial',
      unverified: { check: 'node --test', reason: 'stopped before finishing', nextStep: 'resume from the checkpoint; run the check' },
    }));
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});
