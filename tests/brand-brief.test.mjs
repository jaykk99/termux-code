/**
 * A brand prompt is an interview. A one-shot run cannot answer it, so:
 *   - if the workspace already holds the answers (brief.md), use them and work;
 *   - otherwise stop with a blocked exit, not exit 0 and no artifacts.
 *
 * Benchmark case 10 used to stop at `awaiting_brand_brief` with 0/3 SVGs.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { promises as fs } from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { brandInterview, findBrandBrief } from '../lib/brand-studio.mjs';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const BIN = path.join(ROOT, 'bin', 'termux-code.mjs');
const MODEL = { id: 'lab/dolphin-brand', provider: 'kilo', label: 'Dolphin', source: 'gateway', free: true, auth: 'none' };
const PROMPT = 'Act as a senior brand designer. Interview me with 5 quick questions about my project. Once I answer, generate 3 distinct logo concepts as clean, scalable SVG files. Render them in HTML so I can preview.';

function stubGateway(replies) {
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      if (req.url === '/api/models') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ models: [MODEL] }));
        return;
      }
      const reply = replies.shift() || { text: 'Done.' };
      const calls = (reply.toolCalls || []).map((c, i) => ({
        id: `call_${i}`, type: 'function',
        function: { name: c.name, arguments: JSON.stringify(c.args) },
      }));
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        text: reply.text || '',
        toolCalls: reply.toolCalls || [],
        assistantMessage: { role: 'assistant', content: reply.text || null, ...(calls.length ? { tool_calls: calls } : {}) },
      }));
    });
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({ server, url: `http://127.0.0.1:${server.address().port}` })));
}

async function sandbox(gateway) {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'tc-brand-'));
  await fs.mkdir(path.join(home, '.termux-code'), { recursive: true });
  await fs.writeFile(path.join(home, '.termux-code', 'config.json'), JSON.stringify({ gateway }), 'utf8');
  return home;
}

function runCli(args, { home, project }) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [BIN, ...args], {
      cwd: project,
      env: { ...process.env, HOME: home, TERMUX_CODE_NO_UPDATE: '1' },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (c) => (stdout += c));
    child.stderr.on('data', (c) => (stderr += c));
    const timer = setTimeout(() => child.kill('SIGKILL'), 150_000);
    child.on('close', (code) => { clearTimeout(timer); resolve({ code, stdout, stderr }); });
  });
}

test('findBrandBrief reads a regular brief and refuses nothing else', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'tc-brief-'));
  try {
    assert.equal(await findBrandBrief(dir), null);
    await fs.writeFile(path.join(dir, 'brief.md'), '1. Name: Thistle\n2. Audience: hikers\n', 'utf8');
    const brief = await findBrandBrief(dir);
    assert.equal(brief.rel, 'brief.md');
    assert.match(brief.text, /Thistle/);
    assert.ok(brandInterview(PROMPT), 'the prompt still matches the interview detector');
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('a one-shot brand run uses the existing brief instead of stopping', async () => {
  const replies = [
    { text: '', toolCalls: [{ name: 'write_file', args: { path: 'logos/thistle.svg', content: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><circle cx="32" cy="32" r="30"/></svg>' } }] },
    { text: 'Wrote logos/thistle.svg from the brief.' },
  ];
  const stub = await stubGateway(replies);
  const home = await sandbox(stub.url);
  const project = path.join(home, 'project');
  await fs.mkdir(project, { recursive: true });
  await fs.writeFile(path.join(project, 'brief.md'), '1. Name: Thistle\n2. Audience: hikers\n3. Feeling: sturdy\n4. Colours: moss\n5. Use: app icon\n', 'utf8');
  try {
    const out = await runCli(['-C', project, '-p', PROMPT], { home, project });
    assert.equal(out.code, 0, out.stderr);
    assert.match(out.stdout + out.stderr, /using the brief in brief\.md/);
    const svg = await fs.readFile(path.join(project, 'logos/thistle.svg'), 'utf8').catch(() => '');
    assert.match(svg, /^<svg/);
  } finally {
    await new Promise((r) => stub.server.close(r));
    await fs.rm(home, { recursive: true, force: true });
  }
});

test('without a brief the one-shot interview still writes nothing, and says where answers go', async () => {
  const stub = await stubGateway([]);
  const home = await sandbox(stub.url);
  const project = path.join(home, 'project');
  await fs.mkdir(project, { recursive: true });
  try {
    const out = await runCli(['--json', '-C', project, '-p', PROMPT], { home, project });
    assert.equal(out.code, 0, out.stderr);
    const result = JSON.parse(out.stdout);
    assert.equal(result.outcome.status, 'awaiting_input', 'questions are an interview, not finished work');
    assert.equal(result.execution.toolResults, 0, 'no design work before the answers');
    assert.equal(result.answer.split('\n').filter((line) => /^\d\. .*\?$/.test(line)).length, 5);
    assert.match(out.stderr, /brief\.md/);
    const files = await fs.readdir(project);
    assert.deepEqual(files, [], 'nothing was written');
  } finally {
    await new Promise((r) => stub.server.close(r));
    await fs.rm(home, { recursive: true, force: true });
  }
});
