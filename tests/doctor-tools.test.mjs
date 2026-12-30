import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { doctorChecks } from '../lib/doctor.mjs';

async function dir(t) {
  const d = await mkdtemp(path.join(os.tmpdir(), 'tc-doctor-tools-'));
  t.after(() => rm(d, { recursive: true, force: true }));
  return d;
}

test('reports git, gh, python3, ffmpeg and sh one line each', async (t) => {
  const root = await dir(t);
  const answers = new Map([
    ['git --version', 'git version 2.45.0'],
    ['gh --version', 'gh version 2.62.0 (2025-01-01)'],
    ['python3 --version', 'Python 3.12.3'],
    ['ffmpeg -version', 'ffmpeg version 7.1'],
    ["sh -c 'printf \"shell ok\\n\"'", 'shell ok'],
  ]);
  const seen = [];
  const report = await doctorChecks({
    root, home: root, env: {}, keys: [], fetchImpl: null,
    run: async (command) => {
      seen.push(command);
      const body = answers.get(command);
      return body ? { ok: true, body } : { ok: false, body: 'not found' };
    },
  });
  for (const command of answers.keys()) assert.ok(seen.includes(command), command);
  const text = report.rows.map((r) => `${r.level} ${r.label}`).join('\n');
  assert.match(text, /ok gh version 2\.62\.0/);
  assert.match(text, /ok python3 Python 3\.12\.3/);
  assert.match(text, /ok ffmpeg version 7\.1/);
  assert.match(text, /ok sh shell ok/);
});

test('missing companion tools are warnings with install hints, not failures', async (t) => {
  const root = await dir(t);
  const report = await doctorChecks({
    root, home: root, env: {}, keys: [], fetchImpl: null,
    run: async (command) => command === 'git --version'
      ? { ok: true, body: 'git version 2.45.0' }
      : { ok: false, body: 'not found' },
  });
  for (const name of ['gh', 'python3', 'ffmpeg', 'sh']) {
    const row = report.rows.find((r) => r.label === `${name} not found`);
    assert.ok(row, `${name} row`);
    assert.equal(row.level, 'warn');
    assert.match(row.hint, /Next:/);
  }
  assert.equal(report.ok, true, 'optional tools must not fail doctor');
});
