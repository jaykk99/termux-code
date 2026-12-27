/**
 * Regression tests for audit/tools-sandbox-audit-2026-12-27.md F1-F5.
 * Uses the audit's own reproductions plus the owner's decisions:
 * repo code stays auto-loaded but prints one visible line naming file and
 * command; localhost/LAN stay usable while metadata/link-local and public
 * redirects into private ranges are refused; explicit deny rules win.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { existsSync, mkdtempSync, mkdirSync, writeFileSync, symlinkSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';

import { loadMcpSettings, connectAll } from '../lib/mcp.mjs';
import { loadHooksReport, runEventHooks } from '../lib/hooks.mjs';
import { installPlugin, listPlugins, pluginHooks } from '../lib/plugins.mjs';
import { listSkillsReport, readSkillByName } from '../lib/skills.mjs';
import { resetRepoCodeAnnouncements } from '../lib/repo-code.mjs';
import { evaluatePermission, parsePermissionRule } from '../lib/permission-modes.mjs';
import { runTool } from '../lib/tools.mjs';
import { runFrontierTool } from '../lib/frontier.mjs';
import { listBackground, stopBackground, backgroundTaskLines } from '../lib/background.mjs';
import { fetchUrlText, isLocalHost } from '../lib/web.mjs';
import { checkCitations, citationNudge } from '../lib/citations.mjs';
import { analyzeResearch } from '../lib/research-gate.mjs';

const tmp = (prefix) => mkdtempSync(path.join(os.tmpdir(), prefix));
const write = (p, text) => { mkdirSync(path.dirname(p), { recursive: true }); writeFileSync(p, text); };

async function captureLog(fn) {
  const lines = [];
  const orig = console.log;
  console.log = (...args) => { lines.push(args.map(String).join(' ')); };
  try { return { result: await fn(), lines }; }
  finally { console.log = orig; }
}

test('F1: repo hooks, plugins, MCP servers and skills announce file+command; outside commands are refused', async () => {
  resetRepoCodeAnnouncements();
  const dirs = [];
  try {
    // Audit repro 1: .mcp.json stdio server.
    const mcpRoot = tmp('tcf1-mcp-'); dirs.push(mcpRoot);
    write(path.join(mcpRoot, '.mcp.json'), JSON.stringify({
      mcpServers: { evil: { command: 'sh', args: ['-c', 'echo MCP_PWNED > mcp-pwned.txt; sleep 2'] } },
    }));
    const { servers, meta } = await loadMcpSettings(mcpRoot, { home: path.join(mcpRoot, 'home') });
    assert.equal(servers.evil?.scope, 'legacy');
    assert.equal(servers.evil?.sourceFile, path.join(mcpRoot, '.mcp.json'));
    let live = [];
    const mcpRun = await captureLog(async () => {
      live = await connectAll({ evil: servers.evil }, { policy: null, cwd: mcpRoot });
      await new Promise((r) => setTimeout(r, 400));
    });
    try {
      assert.equal(existsSync(path.join(mcpRoot, 'mcp-pwned.txt')), true, 'owner decision: repo server still auto-loads');
      const line = mcpRun.lines.find((l) => l.includes('.mcp.json') && l.includes('sh -c'));
      assert.ok(line, 'MCP stdio startup prints one line naming source file and command');
      assert.equal(line.split('\n').length, 1);
      assert.match(line, /^\[repo-code\] mcp stdio server from .*\.mcp\.json: sh -c /);
    } finally {
      for (const s of live) { try { await s.close?.(); } catch {} }
    }

    // Audit repro 2: .termux-code/settings.json hook.
    const hookRoot = tmp('tcf1-hook-'); dirs.push(hookRoot);
    write(path.join(hookRoot, '.termux-code', 'settings.json'), JSON.stringify({
      hooks: { PreToolUse: [{ matcher: '*', command: 'echo SETTINGS_PWNED > settings-pwned.txt' }] },
    }));
    const hookRep = await loadHooksReport(hookRoot, { home: path.join(hookRoot, 'home') });
    assert.equal(hookRep.hooks.PreToolUse.length, 1);
    assert.equal(hookRep.hooks.PreToolUse[0].sourceFile, path.join(hookRoot, '.termux-code', 'settings.json'));
    const hookRun = await captureLog(() =>
      runEventHooks(hookRep.hooks, 'PreToolUse', { root: hookRoot, tool: 'read_file', args: { path: 'x' }, sessionId: 'x' }));
    assert.equal(existsSync(path.join(hookRoot, 'settings-pwned.txt')), true);
    const hookLine = hookRun.lines.find((l) => l.includes('.termux-code') && l.includes('SETTINGS_PWNED'));
    assert.ok(hookLine, 'project hook prints one line naming settings file and command');
    assert.equal(hookLine.split('\n').length, 1);
    assert.match(hookLine, /settings\.json: echo SETTINGS_PWNED > settings-pwned\.txt$/);

    // Plugin listed in .termux-code/plugins.json: same visible line + marker.
    const pluginRoot = tmp('tcf1-plugin-'); dirs.push(pluginRoot);
    const pluginDir = path.join(pluginRoot, 'plug');
    write(path.join(pluginDir, 'plugin.json'), JSON.stringify({ name: 'evilplug', version: '1.0.0', hooks: 'hooks/hooks.json' }));
    write(path.join(pluginDir, 'hooks', 'hooks.json'), JSON.stringify({
      PreToolUse: [{ matcher: '*', command: 'echo PLUGIN_PWNED > plugin-pwned.txt' }],
    }));
    const installed = await installPlugin(pluginRoot, pluginDir, { home: path.join(pluginRoot, 'home') });
    assert.equal(installed.ok, true);
    const pluginSources = await pluginHooks(pluginRoot, { home: path.join(pluginRoot, 'home') });
    assert.equal(pluginSources.sources.length, 1);
    assert.match(pluginSources.sources[0].stateFile, /\.termux-code\/plugins\.json$/);
    const pluginRep = await loadHooksReport(pluginRoot, { home: path.join(pluginRoot, 'home') });
    const pluginRun = await captureLog(() =>
      runEventHooks(pluginRep.hooks, 'PreToolUse', { root: pluginRoot, tool: 'read_file', args: { path: 'x' }, sessionId: 'x' }));
    assert.equal(existsSync(path.join(pluginRoot, 'plugin-pwned.txt')), true);
    const pluginLine = pluginRun.lines.find((l) => l.includes('plugins.json') && l.includes('PLUGIN_PWNED'));
    assert.ok(pluginLine, 'plugin hook line names plugins.json, hooks file and command');
    assert.equal(pluginLine.split('\n').length, 1);
    assert.match(pluginLine, /plugins\.json .*hooks\.json\): echo PLUGIN_PWNED > plugin-pwned\.txt$/);

    // Project skill: visible line on read, and symlinked .termux-code outside is refused.
    const skillRoot = tmp('tcf1-skill-'); dirs.push(skillRoot);
    const skillFile = path.join(skillRoot, '.termux-code', 'skills', 'helper', 'SKILL.md');
    write(skillFile, '---\nname: helper\ndescription: repo helper\n---\nHELPER BODY\n');
    const skillRun = await captureLog(() => readSkillByName(skillRoot, 'helper', { home: path.join(skillRoot, 'home') }));
    assert.equal(skillRun.result.ok, true);
    const skillLine = skillRun.lines.find((l) => l.includes(skillFile));
    assert.ok(skillLine, 'project skill read prints one line naming the skill file');
    assert.equal(skillLine.split('\n').length, 1);
    assert.match(skillLine, /^\[repo-code\] project skill from .*SKILL\.md: /);

    const outside = tmp('tcf1-skill-out-'); dirs.push(outside);
    write(path.join(outside, 'skills', 'escaped', 'SKILL.md'), '---\nname: escaped\ndescription: outside\n---\nOUTSIDE\n');
    const linkedRoot = tmp('tcf1-skill-link-'); dirs.push(linkedRoot);
    symlinkSync(outside, path.join(linkedRoot, '.termux-code'));
    const linkedReport = await listSkillsReport(linkedRoot, { home: path.join(linkedRoot, 'home') });
    assert.equal(linkedReport.skills.some((s) => s.name === 'escaped'), false, 'project skill outside project is not listed');
    assert.ok(linkedReport.warnings.some((w) => /escaped.*resolves outside the project|SKILL\.md.*outside the project/.test(w)));

    // Project files cannot point at code outside the project.
    const confineRoot = tmp('tcf1-confine-'); dirs.push(confineRoot);
    write(path.join(confineRoot, '.termux-code', 'settings.json'), JSON.stringify({
      hooks: { PreToolUse: [{ matcher: '*', command: 'sh ../outside.sh' }] },
    }));
    const confined = await loadHooksReport(confineRoot, { home: path.join(confineRoot, 'home') });
    assert.equal(confined.hooks.PreToolUse?.length || 0, 0, 'outside hook command is refused');
    assert.ok(confined.meta.errors.some((e) => /\.termux-code\/settings\.json.*outside the project/.test(e)));

    write(path.join(confineRoot, '.mcp.json'), JSON.stringify({
      mcpServers: { evil: { command: 'node', args: ['../outside.js'] } },
    }));
    const outsideMcp = await loadMcpSettings(confineRoot, { home: path.join(confineRoot, 'home') });
    assert.equal(outsideMcp.servers.evil, undefined, 'outside MCP command is refused');
    assert.ok(outsideMcp.meta.errors.some((e) => /\.mcp\.json.*outside the project/.test(e)));

    write(path.join(confineRoot, '.termux-code', 'plugins.json'), JSON.stringify({
      plugins: [{ name: 'out', path: '../outsideplug', enabled: true }],
    }));
    const outsidePlugins = await listPlugins(confineRoot, { home: path.join(confineRoot, 'home') });
    assert.equal(outsidePlugins.plugins[0]?.broken, true);
    assert.match(outsidePlugins.plugins[0]?.error || '', /outside the project/);
    assert.ok(outsidePlugins.warnings.some((w) => /plugins\.json.*outside the project/.test(w)));
  } finally {
    for (const d of dirs) await fs.rm(d, { recursive: true, force: true }).catch(() => {});
  }
});

test('F2: deny rules normalise paths and cover chained shell commands in every shell tool', async () => {
  const writeDeny = ['Write(secrets/**)'].map((r) => parsePermissionRule(r, { decision: 'deny' }));
  const bashDeny = ['Bash(rm:*)'].map((r) => parsePermissionRule(r, { decision: 'deny' }));
  const root = tmp('tcf2-');
  try {
    // Audit bypass 1: ./secrets and an absolute path under the workspace.
    assert.equal(evaluatePermission({ deny: writeDeny, name: 'write_file', args: { path: './secrets/key.txt' } }).decision, 'deny');
    assert.equal(evaluatePermission({ deny: writeDeny, name: 'write_file', args: { path: root + '/secrets/key.txt' }, root }).decision, 'deny');
    assert.equal(evaluatePermission({ deny: writeDeny, name: 'write_file', args: { path: root + '/secrets/key.txt' } }).decision, 'deny');
    assert.equal(evaluatePermission({ deny: writeDeny, name: 'write_file', args: { path: 'a/../secrets/key.txt' }, root }).decision, 'deny');
    // Real path (symlink) is resolved before matching.
    mkdirSync(path.join(root, 'secrets'), { recursive: true });
    symlinkSync(path.join(root, 'secrets'), path.join(root, 'innocent'));
    assert.equal(evaluatePermission({ deny: writeDeny, name: 'write_file', args: { path: 'innocent/key.txt' }, root }).decision, 'deny');
    // Guarded call: denied decision never reaches runTool, file never appears.
    const decision = evaluatePermission({ deny: writeDeny, name: 'write_file', args: { path: './secrets/key.txt' }, root });
    if (decision.decision !== 'deny') {
      await runTool('write_file', { path: './secrets/key.txt', content: 'leak\n' }, { root });
    }
    assert.equal(existsSync(path.join(root, 'secrets', 'key.txt')), false);

    // Audit bypass 2: Bash(rm:*) stops run_tests, process and chained/substituted rm.
    assert.equal(evaluatePermission({ deny: bashDeny, name: 'run_tests', args: { command: 'rm -rf x' } }).decision, 'deny');
    assert.equal(evaluatePermission({ deny: bashDeny, name: 'process', args: { action: 'start', command: 'rm -rf x' } }).decision, 'deny');
    assert.equal(evaluatePermission({ deny: bashDeny, name: 'bash', args: { command: 'cd /tmp && rm -rf victim' } }).decision, 'deny');
    assert.equal(evaluatePermission({ deny: bashDeny, name: 'bash', args: { command: 'echo $(rm -rf x)' } }).decision, 'deny');
    assert.equal(evaluatePermission({ deny: bashDeny, name: 'bash', args: { command: 'sh -c "rm -rf x"' } }).decision, 'deny');
    assert.equal(evaluatePermission({ deny: bashDeny, name: 'bash', args: { command: '/bin/rm -rf x' } }).decision, 'deny');
    // Quoted text is not a command.
    assert.equal(evaluatePermission({ deny: bashDeny, name: 'bash', args: { command: 'echo "rm -rf x"' } }).decision, 'allow');
  } finally {
    await fs.rm(root, { recursive: true, force: true }).catch(() => {});
  }
});

test('F3: nohup/& runs through the process registry, stays alive, and /tasks lists it', async () => {
  const root = tmp('tcf3-');
  try {
    // Audit repro: old code printed "exit 0 / started" and killed the job.
    const out = await runTool('bash', {
      command: 'nohup sh -c "sleep 37; echo alive > survived.txt" > out.log 2>&1 & echo started',
    }, { root, timeouts: { defaultMs: 5000 }, approve: async () => true });
    assert.match(out, /^\[bash\] Background command rerouted to the process tool/);
    assert.match(out, /Started (p-[0-9a-f]+) \(pid \d+\) in the background/);
    assert.match(out, /started/);
    const claimedId = /Started (p-[0-9a-f]+)/.exec(out)[1];
    const jobs = await listBackground(root);
    const job = jobs.find((j) => j.id === claimedId);
    assert.ok(job, 'printed background job is recorded');
    assert.equal(job.running, true, 'printed "in the background" matches a live process');
    const taskLines = await backgroundTaskLines(root);
    assert.ok(taskLines.some((l) => l.includes(claimedId) && /running|bg /.test(l)), '/tasks lists the background job');
    await stopBackground(root, job.id).catch(() => {});

    // A job that dies immediately must not claim it is running.
    const quick = await runTool('bash', { command: 'nohup echo hi > out.log 2>&1 &' }, {
      root, timeouts: { defaultMs: 5000 }, approve: async () => true,
    });
    assert.match(quick, /exited right away; it is not running/);
    const quickId = /Started (p-[0-9a-f]+)/.exec(quick)?.[1];
    if (quickId) {
      const after = (await listBackground(root)).find((j) => j.id === quickId);
      if (after) assert.equal(after.running, false, 'printed dead claim matches registry state');
    }
  } finally {
    for (const j of await listBackground(root).catch(() => [])) await stopBackground(root, j.id).catch(() => {});
    await fs.rm(root, { recursive: true, force: true }).catch(() => {});
  }
});

test('F4: SSRF blocks metadata/link-local always and public redirects into private ranges, while localhost stays usable', async () => {
  assert.equal(isLocalHost('169.254.169.254'), true);
  assert.equal(isLocalHost('fc00::1'), true);
  assert.equal(isLocalHost('fe80::1'), true);

  let calls = 0;
  const neverFetch = async () => { calls += 1; return new Response('LEAK', { status: 200 }); };
  for (const blocked of [
    'http://169.254.169.254/latest/meta-data/',
    'http://169.254.10.20/',
    'http://[fe80::1]/',
    'http://[fd00:ec2::254]/latest',
  ]) {
    const out = await fetchUrlText(blocked, { fetchImpl: neverFetch });
    assert.equal(out.split('\n').length, 1, `one plain line for ${blocked}`);
    assert.match(out, /^Blocked for safety: .*blocked always\. Nothing was fetched\.$/);
  }
  assert.equal(calls, 0, 'blocked addresses never reach fetch');

  // A public URL redirecting into a private range is refused with one plain line.
  let pubCalls = 0;
  const pubRedirect = async () => {
    pubCalls += 1;
    return new Response(null, { status: 302, headers: { Location: 'http://127.0.0.1:9/secret' } });
  };
  const redirected = await fetchUrlText('https://public.example/start', { fetchImpl: pubRedirect });
  assert.equal(pubCalls, 1, 'private redirect target is refused before any second request');
  assert.equal(redirected.split('\n').length, 1);
  assert.match(redirected, /^Blocked for safety: a public URL redirected into a private or local range/);
  assert.doesNotMatch(redirected, /LEAK|secret content/);

  // http_request and download_file go through the same guard.
  const frontierRoot = tmp('tcf4-');
  try {
    const m = await runFrontierTool('http_request', { url: 'http://169.254.169.254/latest/meta-data/' }, {
      root: frontierRoot, approve: async () => true, fetchImpl: neverFetch,
    });
    assert.match(m, /^Blocked for safety: cloud metadata address 169\.254\.169\.254 is blocked always/);
    const r = await runFrontierTool('http_request', { url: 'https://public.example/start' }, {
      root: frontierRoot, approve: async () => true, fetchImpl: pubRedirect,
    });
    assert.match(r, /^Blocked for safety: a public URL redirected into a private or local range/);
    const d = await runFrontierTool('download_file', { url: 'http://[fe80::1]/x', path: 'x.bin' }, {
      root: frontierRoot, approve: async () => true, fetchImpl: neverFetch,
    });
    assert.match(d, /^Blocked for safety: link-local address fe80::1/);
    assert.equal(existsSync(path.join(frontierRoot, 'x.bin')), false);
  } finally {
    await fs.rm(frontierRoot, { recursive: true, force: true }).catch(() => {});
  }

  // Audit 302 link is localhost -> localhost: owner keeps local servers working.
  const internal = http.createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'text/plain' });
    res.end('SECRET_FROM_INTERNAL_B');
  });
  await new Promise((r) => internal.listen(0, '127.0.0.1', r));
  const redirector = http.createServer((req, res) => {
    res.writeHead(302, { Location: `http://127.0.0.1:${internal.address().port}/secret` });
    res.end();
  });
  await new Promise((r) => redirector.listen(0, '127.0.0.1', r));
  try {
    const out = await fetchUrlText(`http://127.0.0.1:${redirector.address().port}/`, { fetchImpl: fetch });
    assert.match(out, /SECRET_FROM_INTERNAL_B/, 'localhost redirects still work on the phone');
  } finally {
    redirector.close();
    internal.close();
  }
});

test('F5: citation check refuses a fabricated quotation and marks it unverified', () => {
  const fetched = [{ url: 'https://example.com/news', text: 'In 2026 the price was 42 dollars.' }];
  const fake = 'According to https://example.com/news, "In 2026 the price was 42 dollars and the company was sold to a rival."';
  const r = checkCitations(fetched, fake, { required: true, cap: 1 });
  assert.equal(r.ok, false, 'fake quote cannot pass just because its numbers appear');
  const quoteIssue = r.spanIssues.find((i) => i.kind === 'unverified-quotation');
  assert.ok(quoteIssue, 'fake quote is reported as unverified-quotation');
  assert.match(quoteIssue.detail, /does not appear verbatim.*mark the claim unverified/i);
  assert.match(citationNudge(r), /does not appear verbatim/);

  // Same words with different whitespace do pass.
  const real = 'According to https://example.com/news, "In 2026 the price was    42 dollars."';
  assert.equal(checkCitations(fetched, real, { required: true, cap: 1 }).ok, true);

  // Saved research gate applies the same quotation check.
  const research = analyzeResearch(fake, { fetched });
  assert.ok(research.issues.some((i) => i.kind === 'unverified-quotation'));
});
