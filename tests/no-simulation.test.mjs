/**
 * No simulation by default (owner's standing rule): the prompts carry
 * the rule, and the finish gate scans changed files for simulation
 * markers the user did not ask for. Test fixtures and an explicit
 * simulation request must not trip it.
 * Run: node --test tests/no-simulation.test.mjs
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile, mkdir } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import {
  simulationRequested,
  simulationExemptPath,
  findSimulationMarkers,
  scanChangedFilesForSimulation,
  simulationNudge,
  NO_SIMULATION_RULE,
} from '../lib/no-simulation.mjs';
import { SYSTEM_PROMPT, TEXT_SYSTEM_PROMPT } from '../lib/agent.mjs';
import { turn } from '../bin/termux-code.mjs';
import { runTool } from '../lib/tools.mjs';

describe('no-simulation rule in the prompts', () => {
  it('both prompt routes carry the rule', () => {
    assert.match(SYSTEM_PROMPT, /Real work, never simulation/);
    assert.match(SYSTEM_PROMPT, /never invent data, prices, results/i);
    assert.match(SYSTEM_PROMPT, /only when the user explicitly asks/i);
    assert.match(TEXT_SYSTEM_PROMPT, /Real work only/);
    assert.match(TEXT_SYSTEM_PROMPT, /invent data, prices or results/i);
    assert.match(NO_SIMULATION_RULE, /mock data is not verification/i);
  });
});

describe('simulationRequested', () => {
  it('explicit asks exempt the gate', () => {
    assert.equal(simulationRequested('Build a gravity simulator'), true);
    assert.equal(simulationRequested('Write a script with mock data for the demo'), true);
    assert.equal(simulationRequested('Seed the database with sample data'), true);
  });

  it('ordinary real-work requests do not', () => {
    assert.equal(simulationRequested('Build a script that reports the current BTC price'), false);
    assert.equal(simulationRequested('Fix the arithmetic module'), false);
  });

  it('asking to REMOVE simulation is not an exemption', () => {
    assert.equal(simulationRequested('Replace the fake data with a real fetch'), false);
    assert.equal(simulationRequested('Remove the mock and wire the real API'), false);
    assert.equal(simulationRequested('Stop simulating it, do it for real'), false);
  });
});

describe('findSimulationMarkers', () => {
  it('names the marker and line', () => {
    const hits = findSimulationMarkers(
      'const price = 42;\n// simulated price for now\nconsole.log(price);\n',
      'price.js',
    );
    assert.equal(hits.length, 1);
    assert.equal(hits[0].marker, 'simulated');
    assert.equal(hits[0].line, 2);
  });

  it('catches the common fake-work shapes', () => {
    const cases = [
      'const mockData = [{ id: 1 }];',
      'return fakeResults;',
      '// placeholder logic until the API lands',
      'const rows = dummyData;',
      'throw new Error("not implemented");',
      '// TODO: implement the real fetch',
      'const text = "lorem ipsum dolor";',
      'const cannedResponse = { ok: true };',
      '// hardcoded prices until we wire the feed',
      'const sampleData = [1, 2, 3];',
    ];
    for (const code of cases) {
      assert.ok(findSimulationMarkers(code, 'app.js').length > 0, code);
    }
  });

  it('does not trip on innocent lookalikes', () => {
    const cases = [
      '<input placeholder="Add a task">',
      'input::placeholder { color: gray; }',
      'const simulateStep = (dt) => step(dt);',
      'const config = { hardcoded: true };',
      'export const remove = () => true;',
    ];
    for (const code of cases) {
      assert.deepEqual(findSimulationMarkers(code, 'app.js'), [], code);
    }
  });

  it('test fixtures and demo/seed files are exempt by path', () => {
    const code = 'const mockData = [{ id: 1 }]; // simulated';
    for (const p of [
      'price.test.js', 'tests/price.js', 'src/__mocks__/api.js',
      'fixtures/users.js', 'seed-data.js', 'demo.js', 'README.md',
      'lib/no-simulation.mjs',
    ]) {
      assert.equal(simulationExemptPath(p), true, p);
      assert.deepEqual(findSimulationMarkers(code, p), [], p);
    }
    assert.equal(simulationExemptPath('src/price.js'), false);
    assert.equal(simulationExemptPath('demoboss.js'), false);
  });
});

describe('scanChangedFilesForSimulation', () => {
  it('scans whole files outside git and skips exempt paths', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'tc-nosim-'));
    try {
      await writeFile(path.join(root, 'price.js'), '// simulated price\nconsole.log(42);\n');
      await writeFile(path.join(root, 'price.test.js'), 'const mockData = [];\n');
      await writeFile(path.join(root, 'real.js'), 'console.log(await fetchPrice());\n');
      const hits = await scanChangedFilesForSimulation(root, ['price.js', 'price.test.js', 'real.js', 'missing.js']);
      assert.equal(hits.length, 1);
      assert.equal(hits[0].path, 'price.js');
      assert.equal(hits[0].marker, 'simulated');
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it('in git, only lines the turn added count', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'tc-nosim-git-'));
    const git = (args) => new Promise((resolve, reject) => {
      execFile('git', args, { cwd: root }, (err, stdout) => (err ? reject(err) : resolve(stdout)));
    });
    try {
      await git(['init', '-q']);
      await git(['config', 'user.email', 't@t']);
      await git(['config', 'user.name', 't']);
      // Pre-existing marker in a tracked file: editing an unrelated
      // line must not trip the gate.
      await writeFile(path.join(root, 'legacy.js'), '// simulated legacy feed\nexport const a = 1;\n');
      await git(['add', '.']);
      await git(['commit', '-qm', 'init']);
      await writeFile(path.join(root, 'legacy.js'), '// simulated legacy feed\nexport const a = 2;\n');
      assert.deepEqual(await scanChangedFilesForSimulation(root, ['legacy.js']), []);
      // A marker the turn itself adds does trip it.
      await writeFile(path.join(root, 'legacy.js'), '// simulated legacy feed\nexport const a = 2;\nconst mockData = [];\n');
      const hits = await scanChangedFilesForSimulation(root, ['legacy.js']);
      assert.equal(hits.length, 1);
      assert.equal(hits[0].line, 3);
    } finally { await rm(root, { recursive: true, force: true }); }
  });
});

describe('simulationNudge', () => {
  it('names the marker, the fix, and the explicit-ask exception', () => {
    const text = simulationNudge(
      [{ path: 'price.js', marker: 'simulated', line: 2, text: '// simulated price' }], 1, 2,
    );
    assert.match(text, /price\.js:2 \(simulated\)/);
    assert.match(text, /Make the implementation real/);
    assert.match(text, /only exercises mock data is not verification/);
    assert.match(text, /explicitly asks/);
  });
});

describe('turn() — no-simulation finish gate', () => {
  const fakeModel = { id: 'x', provider: 'kilo', auth: 'none', label: 'x uncensored' };
  const plainAnswer = (text) => ({ text, toolCalls: [], assistantMessage: { role: 'assistant', content: text } });
  const toolReply = (name, args) => ({
    text: '', toolCalls: [{ name, args }], assistantMessage: { role: 'assistant', content: '' },
  });
  const plan = () => toolReply('todo', {
    action: 'write',
    items: [{ text: 'write the price script', status: 'completed' }],
  });

  async function runTurn(root, request, replies, metrics) {
    const messages = [
      { role: 'system', content: 'sys' },
      { role: 'user', content: request },
    ];
    const queue = [...replies];
    const out = await turn(fakeModel, messages, null, root,
      async () => queue.shift() ?? plainAnswer('Done.'),
      {}, {
        qualityGates: true, maxSteps: 12, autoContinue: false,
        verify: { enabled: false }, metrics,
        toolRunner: (name, args, ctx) => runTool(name, args, { ...ctx, approve: async () => true }),
      });
    return { out, messages };
  }

  it('nudges a mock-data script to real code before finishing', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'tc-nosim-turn-'));
    const metrics = {};
    try {
      const { out, messages } = await runTurn(root,
        'Create price.js that reports the current BTC price',
        [
          plan(),
          toolReply('write_file', {
            path: 'price.js',
            content: '// simulated BTC price\nconsole.log(97412);\n',
          }),
          plainAnswer('Done, price.js prints the BTC price.'),
          toolReply('write_file', {
            path: 'price.js',
            content: 'const r = await fetch("https://api.coinbase.com/v2/prices/BTC-USD/spot");\nconst j = await r.json();\nconsole.log(j.data.amount);\n',
          }),
          plainAnswer('Done, price.js fetches the live BTC price.'),
          plainAnswer('Done, price.js fetches the live BTC price.'),
        ], metrics);
      const nudges = messages.filter((m) => m.role === 'user' && String(m.content).includes('[No simulation]'));
      assert.equal(nudges.length, 1);
      assert.match(String(nudges[0].content), /price\.js:1 \(simulated\)/);
      assert.notEqual(metrics.stopReason, 'simulation_unresolved');
      assert.ok(out);
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it('stops incomplete when the simulation never goes away', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'tc-nosim-stuck-'));
    const metrics = {};
    try {
      const { out, messages } = await runTurn(root,
        'Create price.js that reports the current BTC price',
        [
          plan(),
          toolReply('write_file', {
            path: 'price.js',
            content: 'const mockData = { price: 97412 };\nconsole.log(mockData.price);\n',
          }),
          plainAnswer('Done.'),
          plainAnswer('Done.'),
          plainAnswer('Done.'),
        ], metrics);
      assert.equal(out, null);
      assert.equal(metrics.stopReason, 'simulation_unresolved');
      const nudges = messages.filter((m) => m.role === 'user' && String(m.content).includes('[No simulation]'));
      assert.equal(nudges.length, 2, 'nudge is capped, then the turn stops');
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it('explicit simulation labelled SIMULATION plus a real test passes; unlabelled does not', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'tc-nosim-asked-'));
    const metrics = {};
    try {
      const { messages } = await runTurn(root,
        'Build a demo script with mock data showing a price ticker, as a simulation test then a real test',
        [
          plan(),
          toolReply('write_file', {
            path: 'ticker.js',
            content: '// SIMULATION ticker for the demo\nconst mockData = [1, 2, 3];\nconsole.log("SIMULATION", mockData);\n',
          }),
          toolReply('bash', { command: 'node ticker.js' }),
          plainAnswer('Done. SIMULATION ticker shown. Real test: node ticker.js ran, exit 0.'),
          plainAnswer('Done. SIMULATION ticker shown. Real test: node ticker.js ran, exit 0.'),
          plainAnswer('Done. SIMULATION ticker shown. Real test: node ticker.js ran, exit 0.'),
          plainAnswer('Done. SIMULATION ticker shown. Real test: node ticker.js ran, exit 0.'),
          plainAnswer('Done. SIMULATION ticker shown. Real test: node ticker.js ran, exit 0.'),
          plainAnswer('Done. SIMULATION ticker shown. Real test: node ticker.js ran, exit 0.'),
        ], metrics);
      const nudges = messages.filter((m) => m.role === 'user' && String(m.content).includes('[Simulation then real]'));
      assert.equal(nudges.length, 0, JSON.stringify(nudges));
      assert.notEqual(metrics.stopReason, 'simulation_unresolved');
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it('mock data in a test fixture does not trip the gate', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'tc-nosim-fixture-'));
    const metrics = {};
    try {
      await mkdir(path.join(root, 'tests'), { recursive: true });
      const { messages } = await runTurn(root,
        'Create price.js that reports the current BTC price, with a test',
        [
          plan(),
          toolReply('write_file', {
            path: 'price.js',
            content: 'export async function price(fetchFn = fetch) {\n  const r = await fetchFn("https://api.coinbase.com/v2/prices/BTC-USD/spot");\n  return (await r.json()).data.amount;\n}\n',
          }),
          toolReply('write_file', {
            path: 'tests/price.test.js',
            content: 'const mockData = { data: { amount: "97412" } };\nconsole.log(mockData);\n',
          }),
          plainAnswer('Done.'),
          plainAnswer('Done.'),
        ], metrics);
      const nudges = messages.filter((m) => m.role === 'user' && String(m.content).includes('[No simulation]'));
      assert.equal(nudges.length, 0);
      assert.notEqual(metrics.stopReason, 'simulation_unresolved');
    } finally { await rm(root, { recursive: true, force: true }); }
  });
});
