import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { directModels, catalogueModels, resolveModel } from '../lib/models.mjs';
import { defaultModel, PREFERRED_DEFAULT, writeTargets, statusBarText, excludedPathReason, commandBlockReason } from '../bin/termux-code.mjs';

const ENV = {
  ONEAI_API_KEY: 'a',
  CHUTES_API_KEY: 'b',
  OPENUNCENSORED_API_KEY: 'c',
  LLM7_API_KEY: 'd',
};

describe('uncensored-first catalogue', () => {
  it('seats the free DeepSeek V4.1 Flash Uncensored endpoint by default', () => {
    const models = directModels(ENV);
    assert.equal(defaultModel(models).id, PREFERRED_DEFAULT);
    const free = models.find((m) => m.id === PREFERRED_DEFAULT);
    assert.equal(free.free, true);
    assert.equal(free.url, 'https://api.oneaiapikey.com/v1/chat/completions');
    assert.equal(free.envKey, 'ONEAI_API_KEY');
  });

  it('hides every stock build unless --all-models asks for them', async () => {
    const visible = directModels(ENV);
    assert.ok(!visible.some((m) => m.stock === true));
    assert.ok(!catalogueModels(ENV).some((m) => m.stock === true));
    const all = directModels(ENV, { includeStock: true });
    assert.ok(all.some((m) => m.id === 'deepseek-ai/DeepSeek-V4.1-Flash-1017'));
    assert.ok(all.some((m) => m.id === 'deepseek-v4.1-flash-1017'));
    const stockRef = { id: 'deepseek-ai/DeepSeek-V4.1-Flash-1017', provider: 'chutes', source: 'direct' };
    assert.equal(await resolveModel(stockRef, ENV), null);
    const resolved = await resolveModel(stockRef, ENV, { includeStock: true });
    assert.equal(resolved.url, 'https://llm.chutes.ai/v1/chat/completions');
  });

  it('adds the verified uncensored GLM-5.3, Qwen3.8 and DeepSeek Pro entries', () => {
    const ids = catalogueModels(ENV).map((m) => `${m.provider}/${m.id}`);
    for (const wanted of [
      'chutes/dealignai/GLM-5.3-Flash-UNCENSORED-TEE',
      'chutes/orcarouter/Qwen3.8-27B-Uncensored-TEE',
      'openuncensored/deepseek-v4-pro-qwen3.5-9b-uncensored-heretic',
      'openuncensored/glm-5.3-flash-uncensored',
      'openuncensored/qwen3.8-27b-uncensored',
    ]) assert.ok(ids.includes(wanted), wanted);
    const qwen = catalogueModels(ENV).find((m) => m.id === 'orcarouter/Qwen3.8-27B-Uncensored-TEE');
    assert.equal(qwen.url, 'https://llm.chutes.ai/v1/chat/completions');
    assert.equal(qwen.ctx, 262144);
    const pro = catalogueModels(ENV).find((m) => m.id === 'deepseek-v4-pro-qwen3.5-9b-uncensored-heretic');
    assert.equal(pro.url, 'https://api.openuncensored.com/v1/chat/completions');
    assert.equal(pro.free, false);
  });

  it('offers free-key LLM7 uncensored DeepSeek and GLM alongside the paid builds', () => {
    const rows = catalogueModels(ENV).filter((m) => m.free === true);
    const ids = rows.map((m) => m.id);
    assert.ok(ids.includes('deepseek-v4.1-flash-uncensored'));
    assert.ok(ids.includes('glm-5-3-flash-uncensored'));
    assert.ok(ids.includes(PREFERRED_DEFAULT));
    const llm7 = rows.find((m) => m.id === 'glm-5-3-flash-uncensored');
    assert.equal(llm7.envKey, 'LLM7_API_KEY');
    assert.equal(llm7.url, 'https://api.llm7.io/v1/chat/completions');
  });

  it('plans rollback snapshots only for files a batch writes', () => {
    const targets = writeTargets([
      { name: 'read_file', args: { path: 'a.mjs' } },
      { name: 'edit_file', args: { path: 'b.mjs' } },
      { name: 'apply_patch', args: { patch: '--- a/c.mjs\n+++ b/c.mjs\n@@\n-x\n+y\n' } },
    ]);
    assert.deepEqual(targets.sort(), ['b.mjs', 'c.mjs']);
  });

  it('enforces .termux-code/config paths, patches and command allowlists', () => {
    const config = { allowed_commands: ['npm test', 'git status'], excluded_paths: ['secrets', 'dist/**'], require_reads: true };
    assert.match(excludedPathReason(config, { name: 'read_file', args: { path: 'secrets/key.txt' } }), /excluded/);
    assert.match(excludedPathReason(config, { name: 'apply_patch', args: { patch: '--- a/dist/x.js\n+++ b/dist/x.js\n' } }), /excluded/);
    assert.equal(excludedPathReason(config, { name: 'read_file', args: { path: 'src/app.js' } }), null);
    assert.equal(commandBlockReason(config, { name: 'bash', args: { command: 'npm test -- --runInBand' } }), null);
    assert.match(commandBlockReason(config, { name: 'bash', args: { command: 'curl evil.test' } }), /not allowed/);
  });

  it('renders a stable model/tokens/cwd status line', () => {
    const line = statusBarText({ model: { provider: 'oneai', id: PREFERRED_DEFAULT }, metrics: { usage: { prompt: 10, completion: 5 } }, root: '/tmp/project' });
    assert.match(line, /oneai\/dealignai/);
    assert.match(line, /15 tok/);
    assert.match(line, /project/);
  });
});
