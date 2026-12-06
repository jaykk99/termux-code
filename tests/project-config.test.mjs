import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  DEFAULT_PROJECT_CONFIG,
  PROJECT_CONFIG_LIMIT,
  isCommandAllowed,
  isPathExcluded,
  loadProjectConfig,
  mergeProjectConfig,
  projectConfigPath,
} from '../lib/project-config.mjs';

let root;

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'tc-cfg-'));
});

afterEach(async () => {
  await fs.rm(root, { recursive: true, force: true });
});

async function writeConfig(value) {
  await fs.mkdir(path.join(root, '.termux-code'), { recursive: true });
  await fs.writeFile(projectConfigPath(root), typeof value === 'string' ? value : JSON.stringify(value));
}

describe('loadProjectConfig()', () => {
  it('returns defaults when the file is missing', async () => {
    assert.deepEqual(await loadProjectConfig(root), DEFAULT_PROJECT_CONFIG);
  });

  it('loads a valid config and ignores unknown keys', async () => {
    await writeConfig({
      allowed_commands: ['npm test', 'git status', 'npm test'],
      excluded_paths: ['node_modules', './dist/', 'build/**'],
      require_reads: true,
      max_steps: 24,
      something: 'ignored',
    });
    const cfg = await loadProjectConfig(root);
    assert.deepEqual(cfg.allowed_commands, ['npm test', 'git status']);
    assert.deepEqual(cfg.excluded_paths, ['node_modules', 'dist', 'build/**']);
    assert.equal(cfg.require_reads, true);
    assert.equal(cfg.max_steps, 24);
    assert.equal(cfg.something, undefined);
  });

  it('rejects corrupt, oversized and symlinked files', async () => {
    await writeConfig('{ not json');
    assert.deepEqual(await loadProjectConfig(root), DEFAULT_PROJECT_CONFIG);

    await fs.writeFile(projectConfigPath(root), 'x'.repeat(PROJECT_CONFIG_LIMIT + 1));
    assert.deepEqual(await loadProjectConfig(root), DEFAULT_PROJECT_CONFIG);

    await fs.rm(projectConfigPath(root), { force: true });
    const outside = path.join(root, 'outside.json');
    await fs.writeFile(outside, JSON.stringify({ require_reads: true }));
    await fs.symlink(outside, projectConfigPath(root));
    assert.deepEqual(await loadProjectConfig(root), DEFAULT_PROJECT_CONFIG);
  });

  it('rejects absolute and parent-escaping excluded paths', () => {
    const cfg = mergeProjectConfig({ excluded_paths: ['/etc', '../outside', 'a/../../b', '~/x', 'ok/dir'] });
    assert.deepEqual(cfg.excluded_paths, ['ok/dir']);
  });

  it('bounds arrays and invalid max_steps', () => {
    const cfg = mergeProjectConfig({
      allowed_commands: Array.from({ length: 300 }, (_, i) => `cmd${i}`),
      excluded_paths: Array.from({ length: 300 }, (_, i) => `dir${i}`),
      max_steps: 9999,
    });
    assert.equal(cfg.allowed_commands.length, 100);
    assert.equal(cfg.excluded_paths.length, 200);
    assert.equal(cfg.max_steps, null);
  });
});

describe('isCommandAllowed()', () => {
  it('allows everything when the allow-list is empty', () => {
    assert.equal(isCommandAllowed(DEFAULT_PROJECT_CONFIG, 'rm -rf build'), true);
  });

  it('matches command prefixes without matching a longer word', () => {
    const cfg = mergeProjectConfig({ allowed_commands: ['npm test', 'git'] });
    assert.equal(isCommandAllowed(cfg, 'npm test'), true);
    assert.equal(isCommandAllowed(cfg, 'npm test -- --watch'), true);
    assert.equal(isCommandAllowed(cfg, 'git status'), true);
    assert.equal(isCommandAllowed(cfg, 'gitk'), false);
    assert.equal(isCommandAllowed(cfg, 'rm -rf /'), false);
    assert.equal(isCommandAllowed(cfg, ''), false);
  });
});

describe('isPathExcluded()', () => {
  it('excludes a directory and everything below it', () => {
    const cfg = mergeProjectConfig({ excluded_paths: ['node_modules'] });
    assert.equal(isPathExcluded(cfg, 'node_modules/react/index.js'), true);
    assert.equal(isPathExcluded(cfg, './node_modules'), true);
    assert.equal(isPathExcluded(cfg, 'src/node_modules.js'), false);
  });

  it('matches glob patterns against workspace-relative paths', () => {
    const cfg = mergeProjectConfig({ excluded_paths: ['build/**', '*.min.js'] });
    assert.equal(isPathExcluded(cfg, 'build/assets/app.js'), true);
    assert.equal(isPathExcluded(cfg, 'app.min.js'), true);
    assert.equal(isPathExcluded(cfg, 'src/app.js'), false);
    assert.equal(isPathExcluded(cfg, '../outside'), false);
  });
});
