/**
 * Loop circuit breaker (J 2026-12-18 stuck-on-loop): alternating
 * cycles, same call/shape in a window, state repeats, bounded
 * ladder to honest stop, milestone decay, [looping] status,
 * append-duplicate and hot-update re-exec caps.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { LoopBreaker, loopBreakerNote, loopPlainLine } from '../lib/loop-breaker.mjs';
import { createWorkStatus } from '../lib/work-status.mjs';
import { guardAppendChunk } from '../lib/chunk-guard.mjs';
import { hotUpdateAllowed, hotSwitchEnv, HOT_COUNT_ENV } from '../lib/hot-update.mjs';
import { turn } from '../bin/termux-code.mjs';

const step = (b, name, extra = {}) => b.note({
  fingerprint: name, shape: name, stateKey: 's0', label: name, ...extra,
});

describe('loop breaker detection', () => {
  it('catches A-B-A-B alternating loop the consecutive detector missed', () => {
    const b = new LoopBreaker();
    let r;
    for (const s of ['read a', 'read b', 'read a']) {
      r = step(b, s);
      assert.equal(r.loop, false, s);
    }
    r = step(b, 'read b');
    assert.equal(r.loop, true);
    assert.equal(r.action, 'switch');
    assert.match(r.evidence, /cycled|ran|repeated/);
  });

  it('catches same call three times in a window, varied steps between', () => {
    const b = new LoopBreaker();
    step(b, 'bash test');
    step(b, 'read x');
    step(b, 'bash test');
    step(b, 'grep y');
    const r = step(b, 'bash test');
    assert.equal(r.loop, true);
    assert.equal(r.kind, 'same-call');
  });

  it('catches same shape with varied args', () => {
    const b = new LoopBreaker();
    let r;
    for (let i = 0; i < 4; i++) {
      r = b.note({ fingerprint: `bash cat f${i}`, shape: 'bash@f.mjs', stateKey: 's0', label: 'bash f.mjs' });
    }
    assert.equal(r.loop, true);
    assert.equal(r.kind, 'same-shape');
  });

  it('progress clears the window; debugging after an edit is not a loop', () => {
    const b = new LoopBreaker();
    step(b, 'bash test'); step(b, 'bash test');
    step(b, 'edit', { progressed: true, stateKey: 's1' });
    step(b, 'bash test');
    const r = step(b, 'bash test');
    assert.equal(r.loop, false);
  });

  it('ladder is bounded: switch, skip, honest stop', () => {
    const b = new LoopBreaker();
    const actions = [];
    for (let trip = 0; trip < 3; trip++) {
      let r;
      for (let i = 0; i < 3; i++) r = step(b, 'read a');
      actions.push(r.action);
    }
    assert.deepEqual(actions, ['switch', 'skip', 'stop']);
    assert.match(loopBreakerNote({ action: 'skip', trips: 2, evidence: 'x ran 3 times' }), /Skip to the next/);
    assert.match(loopPlainLine({ action: 'stop', evidence: 'x ran 3 times' }), /Looping:.*stopping honestly/);
  });

  it('milestone decays the ladder', () => {
    const b = new LoopBreaker();
    for (let i = 0; i < 3; i++) step(b, 'read a');
    assert.equal(b.trips, 1);
    step(b, 'check', { progressed: true, milestone: true, stateKey: 's1' });
    assert.equal(b.trips, 0);
  });

  it('loop-time budget stops sooner', () => {
    let t = 0;
    const b = new LoopBreaker({ loopBudgetMs: 1000, now: () => t });
    for (let i = 0; i < 3; i++) step(b, 'read a');
    t = 5000;
    let r;
    for (let i = 0; i < 3; i++) r = step(b, 'read a');
    assert.equal(r.action, 'stop');
  });
});

describe('looping status + append + hot-update caps', () => {
  it('work status shows [looping] with evidence and next move', () => {
    const ws = createWorkStatus({ stallMs: 105000 });
    ws.beginStep({ step: 5, budget: 50 });
    ws.looping('read_file a.mjs ran 3 times with nothing changed', 'switching strategy and route');
    const text = ws.text();
    assert.match(text, /\[looping\] step 5\/50/);
    assert.match(text, /ran 3 times/);
    assert.match(text, /switching strategy/);
  });

  it('appending the exact same chunk again is rejected', () => {
    const chunk = 'export function add(a, b) {\n  return a + b;\n}\n';
    const r = guardAppendChunk({ path: 'src/add.mjs', before: chunk, chunk });
    assert.equal(r.ok, false);
    assert.match(r.error, /exact chunk is already/);
    const ok = guardAppendChunk({
      path: 'src/add.mjs', before: chunk,
      chunk: 'export function sub(a, b) {\n  return a - b;\n}\n',
    });
    assert.equal(ok.ok, true);
  });

  it('hot update switches cap at 3 per lineage', () => {
    let env = {};
    for (let i = 0; i < 3; i++) {
      assert.equal(hotUpdateAllowed(env), true);
      env = hotSwitchEnv(env, 'abc1234');
    }
    assert.equal(env[HOT_COUNT_ENV], '3');
    assert.equal(hotUpdateAllowed(env), false);
  });
});

describe('turn loop: alternating loop stops honestly, never infinite', () => {
  it('read A / read B forever trips the breaker and stops with loop_detected', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'tc-loopbreak-'));
    try {
      await writeFile(path.join(root, 'a.mjs'), 'export const a = 1;\n');
      await writeFile(path.join(root, 'b.mjs'), 'export const b = 2;\n');
      let calls = 0;
      const lines = [];
      const realLog = console.log;
      console.log = (...args) => lines.push(args.join(' '));
      let out;
      try {
        out = await turn(
          { id: 'x', provider: 'kilo', auth: 'none', label: 'x uncensored' },
          [{ role: 'system', content: 'sys' },
            { role: 'user', content: 'build the inventory app in src/app.mjs with tests' }],
          null, root,
          async () => {
            calls += 1;
            const file = calls % 2 ? 'a.mjs' : 'b.mjs';
            return {
              text: '',
              toolCalls: [{ name: 'read_file', args: { path: file } }],
              assistantMessage: { role: 'assistant', content: '' },
            };
          },
          {},
          { maxSteps: 60, autoContinue: false, qualityGates: true, verify: { enabled: false } },
        );
      } finally {
        console.log = realLog;
      }
      assert.equal(out, null);
      assert.ok(calls < 40, `stopped after ${calls} model calls, not the 60 budget`);
      assert.ok(lines.some((l) => l.includes('[looping]')), lines.slice(-20).join('\n'));
      assert.ok(lines.some((l) => /kept looping|Looping:/.test(l)), lines.slice(-20).join('\n'));
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
