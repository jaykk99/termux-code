/**
 * bash used to have one fixed 60s command timeout, so a real phone-side
 * ffmpeg render (or a slow install) was killed mid-run with no way for the
 * model to ask for more time — the media benchmark case could only finish
 * because its clips were tiny. The tool now accepts a bounded timeout_s.
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runTool, TOOL_SCHEMA, CMD_TIMEOUT_MAX_MS } from '../lib/tools.mjs';

let root;
const approve = async () => true;

before(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'tc-timeout-'));
});

after(async () => {
  await fs.rm(root, { recursive: true, force: true });
});

describe('command timeouts', () => {
  it('advertises timeout_s on bash and run_tests', () => {
    for (const name of ['bash', 'run_tests']) {
      const tool = TOOL_SCHEMA.find((t) => t.name === name);
      assert.equal(tool.parameters.properties.timeout_s.type, 'number', name);
    }
    assert.equal(CMD_TIMEOUT_MAX_MS, 3_600_000);
    const bash = TOOL_SCHEMA.find((t) => t.name === 'bash');
    assert.match(bash.parameters.properties.timeout_s.description, /3,600/);
  });

  it('lets a command outlive the default when the model asks for more time', async () => {
    const out = await runTool('bash', {
      command: 'node -e "setTimeout(() => console.log(\'slow-ok\'), 1200)"',
      timeout_s: 5,
    }, { root, approve });
    assert.match(out, /exit 0/);
    assert.match(out, /slow-ok/);
  });

  it('still cuts a command that outlives the requested timeout', async () => {
    const started = Date.now();
    const out = await runTool('bash', {
      command: 'node -e "setTimeout(() => {}, 5000)"',
      timeout_s: 1,
    }, { root, approve });
    assert.match(out, /Command timed out after 1s/);
    assert.ok(Date.now() - started < 4500, 'the requested timeout should win over the default');
  });

  it('refuses an unusable timeout without running the command', async () => {
    for (const bad of [0, -1, 3601, 'soon']) {
      const out = await runTool('bash', {
        command: 'echo should-not-run > marker.txt',
        timeout_s: bad,
      }, { root, approve });
      assert.match(out, /timeout_s must be a number of seconds from 1 to 3600/);
      await assert.rejects(fs.stat(path.join(root, 'marker.txt')));
    }
  });

  it('run_tests accepts the same bounded timeout', async () => {
    const pkgDir = await fs.mkdtemp(path.join(os.tmpdir(), 'tc-timeout-pkg-'));
    await fs.writeFile(path.join(pkgDir, 'package.json'), JSON.stringify({
      scripts: { test: 'node -e "require(\'assert\'); setTimeout(() => console.log(\'suite-ok\'), 1200)"' },
    }));
    try {
      const out = await runTool('run_tests', { timeout_s: 5 }, { root: pkgDir, approve });
      assert.match(out, /exit 0/);
      assert.match(out, /suite-ok/);
    } finally {
      await fs.rm(pkgDir, { recursive: true, force: true });
    }
  });
});
