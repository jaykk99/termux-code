/**
 * Defaults guard: a plain run with no new parity flags keeps the pre-parity
 * defaults — normal output style, no skill index, no MCP work, no plugin
 * loading, and the same default provider order.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { loadOutputStyle, styleNote } from '../lib/output-styles.mjs';
import { listSkillsReport, skillsNoteForPrompt } from '../lib/skills.mjs';
import { loadMcpSettings, connectAll } from '../lib/mcp.mjs';
import { listPlugins, pluginSources, pluginHooks } from '../lib/plugins.mjs';
import { directModels, PROVIDERS } from '../lib/models.mjs';

test('plain run keeps default output style, skills, MCP, plugins and provider order', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'tc-defaults-root-'));
  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'tc-defaults-home-'));
  try {
    // Same default output style ("normal") and no style setting file created.
    assert.equal(await loadOutputStyle(root, { home }), 'normal');
    assert.match(styleNote('normal'), /## Output style: normal/);
    await assert.rejects(fs.stat(path.join(root, '.termux-code', 'settings.json')), { code: 'ENOENT' });

    // No skill index when no skills exist, and no skill folders created.
    const skills = await listSkillsReport(root, { home });
    assert.deepEqual(skills.skills, []);
    assert.equal(skills.warnings.length, 0);
    assert.equal(await skillsNoteForPrompt(root, 'make a plan and edit files', home), '');
    await assert.rejects(fs.stat(path.join(root, '.termux-code', 'skills')), { code: 'ENOENT' });

    // No MCP servers configured -> no connect work, no errors, no state file.
    const mcp = await loadMcpSettings(root, { home, config: {} });
    assert.deepEqual(mcp.servers, {});
    assert.deepEqual(mcp.meta.errors, []);
    assert.equal(mcp.meta.counts.servers, 0);
    assert.deepEqual(await connectAll(mcp.servers), []);
    await assert.rejects(fs.stat(path.join(root, '.termux-code', 'mcp-state.json')), { code: 'ENOENT' });

    // No plugin enabled -> nothing loaded, no plugin state written.
    const plugins = await listPlugins(root, { home });
    assert.deepEqual(plugins.plugins, []);
    assert.deepEqual((await pluginSources(root, 'commands', { home })).sources, []);
    assert.deepEqual((await pluginSources(root, 'skills', { home })).sources, []);
    assert.deepEqual((await pluginHooks(root, { home })).sources, []);
    await assert.rejects(fs.stat(path.join(root, '.termux-code', 'plugins.json')), { code: 'ENOENT' });

    // Default provider order (owner brief 2026-12-28): AbliteratedAI
    // uncensored DeepSeek/GLM first, GrexLabs free (reachability probe) ->
    // vireonix/auto -> OVH DeepSeek (no auth) -> freeseek deepseek-flash
    // (PoW token) -> existing keyless routes as fallback -> Horde (GLM Steam
    // low priority) -> Venice Guest pin-only last resort.
    assert.deepEqual(
      directModels({}, {}).map((m) => `${m.provider}/${m.id}`),
      [
        'abliteratedai/deepseek-v4.1-flash-abliterated',
        'abliteratedai/glm-5.3-flash-abliterated',
        'grexlabs/zhipu/glm-5.3:free',
        'grexlabs/deepseek/deepseek-v4:free',
        'grexlabs/auto:free',
        'vireonix/auto',
        'ovh/DeepSeek-V4.1-Flash-1017',
        'ovh/Qwen3.5-397B-A17B',
        'ovh/Qwen3.5-9B',
        'ovh/gpt-oss-120b',
        'ovh/Meta-Llama-3_3-70B-Instruct',
        'freeseek/deepseek-flash',
        'inferway/qwen/qwen4-35b-a3b-uncensored',
        'inferway/inferway/qwen3.8-27b-uncensored',
        'flm/auto',
        'apisfreellm/free-ai',
        'apiaifree/free-ai',
        'kilo/kilo-auto/free',
        'kilo/nvidia/nemotron-3.5-lightning:free',
        'kilo/nvidia/nemotron-3-ultra-550b-a55b:free',
        'kilo/particle-ai/particle-1:free',
        'kilo/recursive/flint-v1.1:free',
        'blockrun/nvidia/nemotron-3-super-120b',
        'blockrun/nvidia/nemotron-3.5-lightning',
        'blockrun/nvidia/nemotron-3-ultra-550b',
        'blockrun/poolside/laguna-xs-2.1',
        'blockrun/stepfun/step-5-preview',
        'blockrun/thinkingmachines/inkling-2-small',
        'blockrun/nvidia/minimax-m3.1-flash',
        'horde/any',
        'venice-guest/olafangensan-glm-4.7-flash-heretic',
        'venice-guest/venice-uncensored-1-2',
        'venice-guest/deepseek-v4-1-flash-uncensored',
      ],
    );
    assert.deepEqual([...new Set(directModels({}, {}).map((m) => m.provider))], ['abliteratedai', 'grexlabs', 'vireonix', 'ovh', 'freeseek', 'inferway', 'flm', 'apisfreellm', 'apiaifree', 'kilo', 'blockrun', 'horde', 'venice-guest']);
    assert.deepEqual(Object.keys(PROVIDERS), [
      'bro', 'oneai', 'chutes', 'openuncensored', 'cloudflare', 'kilo', 'llm7', 'freeai', 'inferway',
      'apiaifree', 'flm', 'apisfreellm', 'blockrun', 'abliteratedai', 'grexlabs', 'ovh', 'vireonix', 'freeseek', 'horde',
      'openrouter', 'deepinfra', 'venice', 'naga', 'venice-guest', 'cohere', 'anthropic', 'hf', 'gratisfy',
    ]);
  } finally {
    await Promise.all([root, home].map((d) => fs.rm(d, { recursive: true, force: true })));
  }
});
