/**
 * Research verify ordering + stall queue progress + invented facts
 * (live rerun 2026-12-17, main 801ab40):
 *  1. Verify stage forced local checks on a research task and
 *     auto-continue looped before the research gate judged accuracy.
 *     A side verify script with hardcoded data counted as a check.
 *  2. Default 105s stall switch never observed: queue position
 *     dropping reset the idle timer, one step waited 3m+.
 *  3. Model invented dates/codenames/citation URLs; scheme-less
 *     invented citations and codenames passed the gate.
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { analyzeResearch, researchGateNudge, citedResearchUrls } from '../lib/research-gate.mjs';
import {
  createStageFlow, recordStageEvidence, stageComplete,
  isResearchDeliverable, researchOnlyChanges, sideVerifyScriptInCommand,
} from '../lib/stage-flow.mjs';
import { startStallBudget, queueStatusIsProgress, DEFAULT_STALL_MS } from '../lib/stall.mjs';
import { createOutageSurvivor, outageFailureKind } from '../lib/outage.mjs';
import { ProviderWaitLimitError } from '../lib/timeouts.mjs';
import { autoContinueMessage, autoContinueDecision, MAX_RESEARCH_GATE_CONTINUATIONS } from '../lib/not-done.mjs';
import { researchDeliverableCapReached, RESEARCH_DELIVERABLE_CAP_TURNS } from '../lib/natural-stop.mjs';
import { turn } from '../bin/termux-code.mjs';
import { runTool } from '../lib/tools.mjs';
import { getProxyRuntime, setProxyRuntime, ProxyRuntime } from '../lib/proxy.mjs';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const FETCHED = [
  { url: 'https://nodejs.org/en/about/releases/', text: 'v24 Krypton LTS end of life 2028-04-30. v22 Jod LTS maintenance until 2027-04-30.' },
  { url: 'https://github.com/nodejs/LTS', text: 'LTS schedule: 24 Krypton is Active LTS.' },
];

describe('invented dates, codenames, citation URLs', () => {
  it('scheme-less invented citation, invented codename and prose dates all fail', () => {
    const bad = [
      '# Research',
      'Current LTS is Node.js 24 (codename "Zebra").',
      'It was released on March 3, 2025 and support ends June 9, 2031.',
      'Sources:',
      '- nodejs.org/en/blog/release/v24.99.0',
      '- https://nodejs.org/en/about/releases/',
    ].join('\n');
    const a = analyzeResearch(bad, { fetched: FETCHED });
    assert.equal(a.ok, false);
    assert.ok(a.issues.some((i) => i.kind === 'unfetched-citation' && /v24\.99\.0/.test(i.detail)), JSON.stringify(a.issues));
    assert.ok(a.issues.some((i) => /codename "Zebra"/.test(i.detail)), JSON.stringify(a.issues));
    assert.ok(a.issues.some((i) => /March 3, 2025/.test(i.detail)), JSON.stringify(a.issues));
    assert.ok(a.issues.some((i) => /June 9, 2031/.test(i.detail)), JSON.stringify(a.issues));
    // Repair hand-back lists fetched sources verbatim.
    const nudge = researchGateNudge(a, 'research.md');
    assert.match(nudge, /Fetched sources you may cite verbatim/);
    assert.match(nudge, /https:\/\/nodejs\.org\/en\/about\/releases/);
    assert.match(nudge, /https:\/\/github\.com\/nodejs\/LTS/);
  });

  it('real codename pinned to the wrong version is invented', () => {
    const bad = 'Node.js 22 (codename "Krypton") is current.\nSource: https://nodejs.org/en/about/releases/\n';
    const a = analyzeResearch(bad, { fetched: FETCHED });
    assert.ok(a.issues.some((i) => /codename "Krypton" for version 22/.test(i.detail)), JSON.stringify(a.issues));
  });

  it('accurate file with verbatim citations passes; prose is not a citation', () => {
    const good = [
      '# Research',
      'Current LTS is Node.js 24 (codename "Krypton"). Node.js is the runtime.',
      'End of life April 30, 2028.',
      'Accessed on December 17, 2026.',
      'Sources:',
      '- https://nodejs.org/en/about/releases/',
      '- https://github.com/nodejs/LTS',
    ].join('\n');
    assert.equal(analyzeResearch(good, { fetched: FETCHED }).ok, true,
      JSON.stringify(analyzeResearch(good, { fetched: FETCHED }).issues));
    assert.deepEqual(citedResearchUrls('Node.js and research.md are prose.\n'),
      []);
  });

  it('citation with nothing fetched fails, never cite from memory', () => {
    const a = analyzeResearch('Source: https://nodejs.org/en/about/releases/\n', { fetched: [] });
    assert.ok(a.issues.some((i) => i.kind === 'unfetched-citation'));
  });
});

describe('research verify stage', () => {
  const flow = () => createStageFlow(
    'Research the latest Node.js LTS with citations. Save it as research.md.',
    { outputFile: 'research.md' });

  it('research deliverable classification and research-only changes', () => {
    const f = flow();
    assert.equal(isResearchDeliverable(f), true);
    assert.equal(researchOnlyChanges(f, ['research.md', 'verify.mjs']), true);
    assert.equal(researchOnlyChanges(f, ['research.md', 'src/app.mjs']), false);
    assert.equal(sideVerifyScriptInCommand('node verify.mjs'), 'verify.mjs');
    assert.equal(sideVerifyScriptInCommand('python3 check_facts.py'), 'check_facts.py');
    assert.equal(sideVerifyScriptInCommand('npm test'), null);
    const version = createStageFlow('write version to version.txt and verify', { outputFile: 'version.txt' });
    assert.equal(isResearchDeliverable(version), false);
  });

  it('local check does not complete verify stage; research gate does', () => {
    const f = flow();
    f.stage = 'verify';
    recordStageEvidence(f, { kind: 'changed', value: 'research.md' });
    recordStageEvidence(f, { kind: 'inspected', value: 'research.md' });
    recordStageEvidence(f, { kind: 'checked', value: { command: 'node verify.mjs', status: 'passed' } });
    assert.equal(stageComplete(f), false, 'side script / readback must not verify research');
    recordStageEvidence(f, { kind: 'checked', value: { command: 'research gate against fetched sources', status: 'passed' } });
    assert.equal(stageComplete(f), true);
  });

  it('auto-continue for research targets the gate, not a local check', () => {
    const msg = autoContinueMessage({
      target: 'codename "Zebra" does not appear in any fetched source',
      remaining: ['codename "Zebra" does not appear in any fetched source',
        'cite only fetched URLs verbatim and refetch them before repairing: https://nodejs.org/en/about/releases'],
    }, 'Research latest Node LTS, save research.md');
    assert.match(msg, /research gate judges accuracy/);
    assert.match(msg, /Do not write a side verify script/);
    assert.doesNotMatch(msg, /then run the check/);
  });
});

describe('stall timer measures real progress only', () => {
  it('queue polling never counts as progress, however it moves', () => {
    const a = { status: 'queued', queuePosition: 8, processing: false };
    assert.equal(queueStatusIsProgress(a, { ...a, queuePosition: 7 }), false);
    assert.equal(queueStatusIsProgress(a, { status: 'processing', processing: true }), false);
    assert.equal(queueStatusIsProgress(null, { status: 'submitted' }), false);
    assert.equal(queueStatusIsProgress(null, { status: 'resuming' }), false);
    assert.ok(DEFAULT_STALL_MS >= 90_000 && DEFAULT_STALL_MS <= 120_000);
  });

  it('queue position dropping step by step still stalls at the window', async () => {
    const budget = startStallBudget({ stallMs: 90, ceilingMs: 5_000, routeLabel: 'horde/x' });
    let pos = 9;
    const poll = setInterval(() => {
      pos -= 1;
      budget.noteQueueStatus({ status: 'queued', queuePosition: pos, processing: pos <= 2 });
      budget.noteProgress('queue');
    }, 25);
    await sleep(260);
    clearInterval(poll);
    assert.ok(budget.state().fired, 'stall must fire despite queue movement');
    assert.equal(budget.state().fired.stalled, true);
    budget.done();
  });

  it('token/tool progress resets idle; ceiling still caps', async () => {
    const budget = startStallBudget({ stallMs: 90, ceilingMs: 320, routeLabel: 'horde/x' });
    const tick = setInterval(() => budget.noteProgress('token'), 30);
    await sleep(200);
    assert.equal(budget.state().fired, null, 'tokens keep the route alive');
    await sleep(220);
    clearInterval(tick);
    assert.ok(budget.state().fired?.ceiling, 'hard ceiling fires despite tokens');
    budget.done();
  });

  it('hard per-step ceiling is never outage-retried or stretched', () => {
    const ceiling = new ProviderWaitLimitError(600_000);
    ceiling.ceiling = true;
    assert.equal(outageFailureKind(ceiling), null);
    const survivor = createOutageSurvivor({ budgetMs: 1_800_000 });
    const err = new ProviderWaitLimitError(300_000);
    const stop = survivor.decision(err, {
      eligible: true, stepElapsedMs: 600_000, stepCeilingMs: 600_000,
    });
    assert.equal(stop.retry, false);
    assert.match(stop.reason, /ceiling/);
    const capped = createOutageSurvivor({ budgetMs: 1_800_000 })
      .decision(err, { eligible: true, stepElapsedMs: 590_000, stepCeilingMs: 600_000 });
    assert.ok(!capped.retry || capped.delayMs <= 10_000,
      `wait ${capped.delayMs} must fit inside the step ceiling`);
  });
});

// Scripted turn: research gate judges before local verify/todo loops.
let responder;
const realFetch = globalThis.fetch;
const realProxyRuntime = getProxyRuntime();
before(() => {
  globalThis.fetch = async (url) => responder(url);
  setProxyRuntime(new ProxyRuntime({ env: {} }));
});
after(() => { globalThis.fetch = realFetch; setProxyRuntime(realProxyRuntime); });

const fakeModel = { id: 'x', provider: 'kilo', auth: 'none', label: 'x uncensored' };
const plain = (text) => ({ text, toolCalls: [], assistantMessage: { role: 'assistant', content: text } });
const call = (name, args) => ({ text: '', toolCalls: [{ name, args }], assistantMessage: { role: 'assistant', content: '' } });
async function captureLog(fn) {
  const lines = [];
  const realLog = console.log;
  console.log = (...args) => lines.push(args.join(' '));
  try { return { out: await fn(), lines }; } finally { console.log = realLog; }
}

describe('scripted research turn ordering', () => {
  const request = 'Research the latest Node.js LTS with citations. Save it as research.md.';
  const messages = () => [{ role: 'system', content: 'sys' }, { role: 'user', content: request }];
  const stubSources = () => {
    responder = (url) => new Response(
      String(url).includes('github')
        ? 'LTS schedule: 24 Krypton is Active LTS.'
        : 'v24 Krypton LTS end of life 2028-04-30. v22 Jod LTS maintenance until 2027-04-30.',
      { status: 200 });
  };
  const options = (metrics) => ({
    maxSteps: 12, autoContinue: false, qualityGates: true, verbose: true, metrics,
    verify: { enabled: true, command: 'npm test' },
    toolRunner: (name, args, ctx) => runTool(name, args, { ...ctx, approve: async () => true }),
  });

  it('accurate research verifies via gate; side script and failing local check never run the finish', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'tc-research-order-'));
    try {
      // A configured local check that would fail if the finish ran it.
      await writeFile(path.join(root, 'package.json'),
        '{"scripts":{"test":"node -e \\"process.exit(1)\\""}}\n');
      stubSources();
      const actions = [
        call('todo_write', { items: [
          { content: 'Research sources', status: 'in_progress' },
          { content: 'Verify data', status: 'pending' },
        ] }),
        call('fetch_url', { url: 'https://nodejs.org/en/about/releases/' }),
        call('fetch_url', { url: 'https://github.com/nodejs/LTS' }),
        call('write_file', { path: 'research.md', content: [
          '# Node.js LTS',
          'Current LTS is Node.js 24 (codename "Krypton").',
          'End of life April 30, 2028.',
          'Sources:',
          '- https://nodejs.org/en/about/releases/',
          '- https://github.com/nodejs/LTS',
          '',
        ].join('\n') }),
        call('write_file', { path: 'verify.mjs', content: 'console.log("PASS hardcoded");\n' }),
        call('bash', { command: 'node verify.mjs' }),
      ];
      const metrics = {};
      const { out, lines } = await captureLog(() => turn(fakeModel, messages(), null, root, async () => {
        const action = actions.shift();
        return action || plain('Research saved.');
      }, {}, options(metrics)));
      assert.equal(out, 'Research saved.', lines.join('\n'));
      assert.equal(metrics.stopReason, 'verified_answer', lines.join('\n'));
      assert.equal(metrics.researchVerified, true);
      assert.ok(lines.some((l) => /research-gate.*verified against fetched sources/.test(l)), lines.join('\n'));
      assert.ok(!lines.some((l) => /\[verify\] (Running|Rerunning) npm test/.test(l)),
        'local check must not run the research finish:\n' + lines.join('\n'));
      const checks = metrics.summaryChecks || [];
      assert.ok(checks.some((c) => /research gate/.test(c.command) && c.status === 'passed'), JSON.stringify(checks));
      assert.ok(!checks.some((c) => /verify\.mjs/.test(c.command)),
        'side script must never count as a check: ' + JSON.stringify(checks));
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it('invented facts end research_unverified with fetched list, no local-check loop', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'tc-research-bad-'));
    try {
      await writeFile(path.join(root, 'package.json'),
        '{"scripts":{"test":"node -e \\"process.exit(1)\\""}}\n');
      stubSources();
      const actions = [
        call('fetch_url', { url: 'https://nodejs.org/en/about/releases/' }),
        call('fetch_url', { url: 'https://github.com/nodejs/LTS' }),
        call('write_file', { path: 'research.md', content: [
          '# Node.js LTS',
          'Current LTS is Node.js 24 (codename "Zebra").',
          'Support ends June 9, 2031.',
          'Sources:',
          '- nodejs.org/en/blog/release/v24.99.0',
          '- https://nodejs.org/en/about/releases/',
          '- https://github.com/nodejs/LTS',
          '',
        ].join('\n') }),
        call('write_file', { path: 'verify.mjs', content: 'console.log("PASS hardcoded");\n' }),
        call('bash', { command: 'node verify.mjs' }),
      ];
      const metrics = {};
      const { out, lines } = await captureLog(() => turn(fakeModel, messages(), null, root, async () => {
        const action = actions.shift();
        return action || plain('Research saved and verified by my script.');
      }, {}, options(metrics)));
      assert.equal(out, null, lines.join('\n'));
      assert.equal(metrics.stopReason, 'research_unverified', lines.join('\n'));
      assert.ok((metrics.remainingDeliverables || []).some((d) => /cite only fetched URLs verbatim/.test(d)),
        JSON.stringify(metrics.remainingDeliverables));
      assert.ok(!lines.some((l) => /\[verify\] (Running|Rerunning) npm test/.test(l)), lines.join('\n'));
    } finally { await rm(root, { recursive: true, force: true }); }
  });
});

describe('research deliverable cap (live thrash 2026-12-17)', () => {
  it('cap fires for research deliverables regardless of writes, never when verified', () => {
    assert.equal(researchDeliverableCapReached({
      researchTurns: RESEARCH_DELIVERABLE_CAP_TURNS, researchDeliverable: true,
    }), true);
    assert.equal(researchDeliverableCapReached({
      researchTurns: RESEARCH_DELIVERABLE_CAP_TURNS - 1, researchDeliverable: true,
    }), false);
    assert.equal(researchDeliverableCapReached({
      researchTurns: 99, researchDeliverable: false,
    }), false);
    assert.equal(researchDeliverableCapReached({
      researchTurns: 99, researchDeliverable: true, researchVerified: true,
    }), false);
  });

  it('auto-continue repair budget for research gate failures is bounded', () => {
    const metrics = {
      stopReason: 'research_unverified',
      remainingDeliverables: ['codename "Zebra" is not in any fetched source'],
      changedFiles: ['research.md'],
    };
    assert.equal(autoContinueDecision(metrics, { continuations: 0 }).action, 'continue');
    const stop = autoContinueDecision(metrics, { continuations: MAX_RESEARCH_GATE_CONTINUATIONS });
    assert.equal(stop.action, 'stop');
    assert.match(stop.reason, /research gate repair budget spent/);
  });

  it('research cap does not conclude verified while named deliverables are still missing', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'tc-research-cap-finish-'));
    try {
      const request = 'Research the latest Node.js LTS with citations. Save it as research.md.\n\nDELIVERABLE: Write research.md and package.json.\nSUCCESS CHECK: both files exist and the research is verified.';
      responder = () => new Response('v24 Krypton LTS end of life 2028-04-30.', { status: 200 });
      let fetches = 0;
      const metrics = {};
      const { out, lines } = await captureLog(() => turn(fakeModel,
        [{ role: 'system', content: 'sys' }, { role: 'user', content: request }],
        null, root, async () => {
          fetches += 1;
          if (fetches === 1) return call('fetch_url', { url: 'https://nodejs.org/en/about/releases/' });
          if (fetches === 2) return call('fetch_url', { url: 'https://github.com/nodejs/LTS' });
          if (fetches === 3) return call('write_file', { path: 'research.md', content: [
            '# Node.js LTS',
            'Current LTS is Node.js 24 (codename "Krypton").',
            'End of life April 30, 2028.',
            'Sources:',
            '- https://nodejs.org/en/about/releases/',
            '- https://github.com/nodejs/LTS',
            '',
          ].join('\n') });
          return call('fetch_url', { url: `https://nodejs.org/en/about/releases/page-${fetches}` });
        }, {}, {
          maxSteps: 40, autoContinue: false, qualityGates: true, metrics,
          toolRunner: (name, args, ctx) => runTool(name, args, { ...ctx, approve: async () => true }),
        }));
      assert.equal(out, null, lines.join('\n'));
      assert.equal(metrics.stopReason, 'finish_check_failed', lines.join('\n'));
      assert.equal(metrics.finishCheck?.ok, false, JSON.stringify(metrics.finishCheck));
      assert.ok((metrics.remainingDeliverables || []).some((d) => /package\.json/.test(d)),
        JSON.stringify(metrics.remainingDeliverables));
      assert.ok(lines.some((l) => /research cap reached.*Missing deliverable package\.json/.test(l)), lines.join('\n'));
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it('model that writes wrong file then gathers forever is judged at the cap, honest incomplete', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'tc-research-cap-'));
    try {
      const request = 'Research the latest Node.js LTS with citations. Save it as research.md.';
      responder = () => new Response('v24 Krypton LTS end of life 2028-04-30.', { status: 200 });
      let fetches = 0;
      const metrics = {};
      const { out, lines } = await captureLog(() => turn(fakeModel,
        [{ role: 'system', content: 'sys' }, { role: 'user', content: request }],
        null, root, async () => {
          fetches += 1;
          if (fetches === 1) return call('fetch_url', { url: 'https://nodejs.org/en/about/releases/' });
          if (fetches === 2) return call('fetch_url', { url: 'https://github.com/nodejs/LTS' });
          if (fetches === 3) return call('write_file', { path: 'research.md', content: [
            '# Node.js LTS',
            'Current LTS is Node.js 24 (codename "Zebra").',
            'Sources:',
            '- https://nodejs.org/en/about/releases/',
            '- https://github.com/nodejs/LTS',
            '',
          ].join('\n') });
          // Never claims finish; keeps gathering distinct pages.
          return call('fetch_url', { url: `https://nodejs.org/en/about/releases/page-${fetches}` });
        }, {}, {
          maxSteps: 40, autoContinue: false, qualityGates: true, metrics,
          toolRunner: (name, args, ctx) => runTool(name, args, { ...ctx, approve: async () => true }),
        }));
      assert.equal(out, null, lines.join('\n'));
      assert.equal(metrics.stopReason, 'research_unverified', lines.join('\n'));
      assert.ok(lines.some((l) => /research cap reached/.test(l)), lines.join('\n'));
      assert.ok((metrics.remainingDeliverables || []).some((d) => /Zebra|cite only fetched/.test(d)),
        JSON.stringify(metrics.remainingDeliverables));
      // Bounded: cap is 10 research calls, so the turn ends near there,
      // not at the 40-step budget.
      assert.ok(fetches <= RESEARCH_DELIVERABLE_CAP_TURNS + 4, `fetches=${fetches}`);
    } finally { await rm(root, { recursive: true, force: true }); }
  });
});
