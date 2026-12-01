import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, chmod, symlink, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { workspaceDoctor } from '../lib/workspace-doctor.mjs';

test('reports local markers and executable presence without running anything', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'tc-doctor-'));
  try {
    const bin = path.join(root, 'bin');
    await mkdir(bin);
    await writeFile(path.join(root, 'package.json'), 'SECRET_CONTENT');
    await writeFile(path.join(root, 'go.mod'), 'module fixture');
    await symlink('package.json', path.join(root, 'Cargo.toml'));
    await mkdir(path.join(root, 'Makefile'));
    await writeFile(path.join(bin, 'git'), '#!/bin/sh\nexit 99');
    await chmod(path.join(bin, 'git'), 0o755);
    await writeFile(path.join(bin, 'npm'), 'not executable', { mode: 0o600 });
    await mkdir(path.join(bin, 'python'));
    const report = await workspaceDoctor(root, { searchPath: bin, nodeVersion: '22.0.0' });
    assert.deepEqual(report.projects, ['javascript', 'go']);
    assert.equal(report.commands.git, true);
    assert.equal(report.commands.npm, false);
    assert.equal(report.commands.python, false);
    assert.equal(report.nodeSupported, true);
    assert.doesNotMatch(JSON.stringify(report), /SECRET_CONTENT|tc-doctor-/);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('empty and relative PATH entries are ignored; old Node is reported', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'tc-doctor-'));
  try {
    const report = await workspaceDoctor(root, { searchPath: ':.:relative', nodeVersion: '16.0.0' });
    assert.deepEqual(report.projects, []);
    assert.equal(Object.values(report.commands).some(Boolean), false);
    assert.equal(report.nodeSupported, false);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('rejects nonexistent workspace and reports truncated search paths', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'tc-doctor-'));
  try {
    await assert.rejects(workspaceDoctor(path.join(root, 'missing')));
    const report = await workspaceDoctor(root, { searchPath: Array.from({length:129}, (_, i) => path.join(root, String(i))).join(path.delimiter) });
    assert.equal(report.pathEntriesTruncated, true);
  } finally { await rm(root, { recursive: true, force: true }); }
});
