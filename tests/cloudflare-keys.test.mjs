import { describe, it, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';

import {
  CF_SWITCH_EVERY_DEFAULT,
  cloudflareCredentials,
  cloudflareConfigured,
  cloudflareSwitchEvery,
  cloudflareChatUrl,
  cloudflareCredential,
  cloudflareStatus,
  rotateCloudflareNow,
  resetCloudflareRotation,
  cloudflareStatePath,
} from '../lib/cloudflare-keys.mjs';
import { directModels, resolveModel, PROVIDERS } from '../lib/models.mjs';
import { complete } from '../lib/agent.mjs';

let home;
beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'tc-cf-keys-'));
});

function envWith(extra = {}) {
  return { HOME: home, ...extra };
}

const TWO_KEYS = {
  CLOUDFLARE_API_TOKENS: 'token-one, token-two',
  CLOUDFLARE_ACCOUNT_IDS: 'acct-one,acct-two',
};

describe('cloudflare credential parsing', () => {
  it('reads a single token and account id from the fallback vars', () => {
    const creds = cloudflareCredentials(envWith({ CLOUDFLARE_API_TOKEN: 'tok', CLOUDFLARE_ACCOUNT_ID: 'acct' }));
    assert.deepEqual(creds, [{ accountId: 'acct', token: 'tok' }]);
  });

  it('pairs a list of tokens with a list of account ids by position', () => {
    const creds = cloudflareCredentials(envWith(TWO_KEYS));
    assert.deepEqual(creds, [
      { accountId: 'acct-one', token: 'token-one' },
      { accountId: 'acct-two', token: 'token-two' },
    ]);
  });

  it('applies one account id to every token', () => {
    const creds = cloudflareCredentials(envWith({
      CLOUDFLARE_API_TOKENS: 'a\nb\nc',
      CLOUDFLARE_ACCOUNT_IDS: 'acct',
    }));
    assert.deepEqual(creds.map((c) => c.accountId), ['acct', 'acct', 'acct']);
    assert.deepEqual(creds.map((c) => c.token), ['a', 'b', 'c']);
  });

  it('accepts "accountId:token" pairs in the token var', () => {
    const creds = cloudflareCredentials(envWith({ CLOUDFLARE_API_TOKENS: 'acct-1:tok-1 acct-2:tok-2' }));
    assert.deepEqual(creds, [
      { accountId: 'acct-1', token: 'tok-1' },
      { accountId: 'acct-2', token: 'tok-2' },
    ]);
  });

  it('drops half a credential instead of dispatching a certain 401', () => {
    // Three tokens, one account id in the list, no pair syntax for the rest.
    const creds = cloudflareCredentials(envWith({
      CLOUDFLARE_API_TOKENS: 'tok-1, acct-2:tok-2',
      CLOUDFLARE_ACCOUNT_IDS: 'acct-1,',
    }));
    assert.deepEqual(creds, [
      { accountId: 'acct-1', token: 'tok-1' },
      { accountId: 'acct-2', token: 'tok-2' },
    ]);
  });

  it('is not configured with no key at all, and ignores empty values', () => {
    assert.equal(cloudflareConfigured(envWith()), false);
    assert.equal(cloudflareConfigured(envWith({ CLOUDFLARE_API_TOKENS: '   ' })), false);
    assert.equal(cloudflareCredentials(envWith({ CLOUDFLARE_API_TOKENS: 'tok' })).length, 0);
  });

  it('defaults to a switch every 8 prompts and honours an override', () => {
    assert.equal(cloudflareSwitchEvery(envWith()), CF_SWITCH_EVERY_DEFAULT);
    assert.equal(CF_SWITCH_EVERY_DEFAULT, 8);
    assert.equal(cloudflareSwitchEvery(envWith({ CLOUDFLARE_KEY_SWITCH_EVERY: '3' })), 3);
    assert.equal(cloudflareSwitchEvery(envWith({ CLOUDFLARE_KEY_SWITCH_EVERY: '0' })), 8);
    assert.equal(cloudflareSwitchEvery(envWith({ CLOUDFLARE_KEY_SWITCH_EVERY: 'nope' })), 8);
  });

  it('builds the account-scoped OpenAI-compatible URL', () => {
    assert.equal(
      cloudflareChatUrl('abc123'),
      'https://api.cloudflare.com/client/v4/accounts/abc123/ai/v1/chat/completions',
    );
  });
});

describe('cloudflare key rotation', () => {
  it('spends 8 prompts on the first key, then switches to the second', () => {
    const env = envWith(TWO_KEYS);
    const seen = [];
    for (let i = 0; i < 9; i += 1) seen.push(cloudflareCredential(env));
    assert.deepEqual(seen.slice(0, 8).map((c) => c.index), [0, 0, 0, 0, 0, 0, 0, 0]);
    assert.deepEqual(seen.slice(0, 8).map((c) => c.token), Array(8).fill('token-one'));
    assert.equal(seen[8].index, 1);
    assert.equal(seen[8].token, 'token-two');
    // The URL always belongs to the key that serves the request.
    assert.equal(seen[8].url, cloudflareChatUrl('acct-two'));
    assert.equal(seen[0].url, cloudflareChatUrl('acct-one'));
    assert.deepEqual(seen.slice(0, 8).map((c) => c.used), [1, 2, 3, 4, 5, 6, 7, 8]);
  });

  it('wraps back to the first key after every key has had its turn', () => {
    const env = envWith(TWO_KEYS);
    const indexes = [];
    for (let i = 0; i < 17; i += 1) indexes.push(cloudflareCredential(env).index);
    assert.deepEqual(indexes, [...Array(8).fill(0), ...Array(8).fill(1), 0]);
  });

  it('does not lose increments when multiple processes rotate at once', async () => {
    const env = envWith(TWO_KEYS);
    const moduleUrl = new URL('../lib/cloudflare-keys.mjs', import.meta.url).href;
    const childCode = `import { cloudflareCredential } from ${JSON.stringify(moduleUrl)}; for (let i = 0; i < 8; i += 1) cloudflareCredential(process.env);`;
    const children = Array.from({ length: 4 }, () => new Promise((resolve, reject) => {
      const child = spawn(process.execPath, ['--input-type=module', '-e', childCode], {
        env: { ...process.env, ...env },
        stdio: 'ignore',
      });
      child.once('error', reject);
      child.once('exit', (code) => code === 0 ? resolve() : reject(new Error(`rotation child exited ${code}`)));
    }));
    await Promise.all(children);
    const status = cloudflareStatus(env);
    assert.equal(status.index, 0);
    assert.equal(status.used, 0);
  });

  it('keeps the count on disk so a restart continues the same key', () => {
    const env = envWith(TWO_KEYS);
    cloudflareCredential(env);
    cloudflareCredential(env);
    const state = JSON.parse(fs.readFileSync(cloudflareStatePath(env), 'utf8'));
    assert.deepEqual(state.index, 0);
    assert.deepEqual(state.used, 2);
    // Never a token in the state file.
    assert.equal(fs.readFileSync(cloudflareStatePath(env), 'utf8').includes('token-one'), false);
    assert.equal(cloudflareCredential(env).used, 3);
  });

  it('writes the state file owner-only', () => {
    const env = envWith(TWO_KEYS);
    cloudflareCredential(env);
    const mode = fs.statSync(cloudflareStatePath(env)).mode & 0o777;
    assert.equal(mode, 0o600);
  });

  it('treats a corrupt state file as a cold start, not a failure', () => {
    const env = envWith(TWO_KEYS);
    const file = cloudflareStatePath(env);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, '{not json');
    const cred = cloudflareCredential(env);
    assert.equal(cred.index, 0);
    assert.equal(cred.used, 1);
    assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).used, 1);
  });

  it('follows CLOUDFLARE_KEY_SWITCH_EVERY', () => {
    const env = envWith({ ...TWO_KEYS, CLOUDFLARE_KEY_SWITCH_EVERY: '2' });
    assert.deepEqual([
      cloudflareCredential(env).index,
      cloudflareCredential(env).index,
      cloudflareCredential(env).index,
    ], [0, 0, 1]);
  });

  it('steps off a rejected key at once and starts the next one fresh', () => {
    const env = envWith(TWO_KEYS);
    cloudflareCredential(env);
    const status = rotateCloudflareNow(env);
    assert.equal(status.index, 1);
    assert.equal(status.used, 0);
    assert.equal(cloudflareCredential(env).token, 'token-two');
  });

  it('does not pretend to rotate with a single key', () => {
    const env = envWith({ CLOUDFLARE_API_TOKEN: 'only', CLOUDFLARE_ACCOUNT_ID: 'acct' });
    cloudflareCredential(env);
    assert.equal(rotateCloudflareNow(env).index, 0);
    assert.equal(cloudflareCredential(env).token, 'only');
  });

  it('reports status without spending a prompt, and resets on request', () => {
    const env = envWith(TWO_KEYS);
    cloudflareCredential(env);
    const before = cloudflareStatus(env);
    assert.equal(before.used, 1);
    assert.equal(before.remaining, 7);
    assert.equal(cloudflareStatus(env).used, 1); // read-only
    const reset = resetCloudflareRotation(env);
    assert.equal(reset.index, 0);
    assert.equal(reset.used, 0);
    assert.equal(cloudflareCredential(env).used, 1);
  });

  it('returns null when no key is configured', () => {
    assert.equal(cloudflareCredential(envWith()), null);
    assert.equal(cloudflareStatus(envWith()).configured, false);
  });
});

describe('cloudflare in the model registry', () => {
  const GLM = '@cf/zai-org/glm-4.7-flash';
  const DS = '@cf/deepseek-ai/deepseek-v4.1-flash-1017';

  it('registers the two Cloudflare model families behind the key pool', () => {
    const ids = PROVIDERS.cloudflare.models.map((m) => m.id);
    assert.deepEqual(ids, [GLM, DS]);
    assert.equal(PROVIDERS.cloudflare.auth, 'bearer');
    assert.equal(PROVIDERS.cloudflare.envKey, 'CLOUDFLARE_API_TOKENS');
    assert.equal(PROVIDERS.cloudflare.url, null); // account id lives in the path
  });

  it('is off with no key and on with a single-token fallback', () => {
    assert.equal(directModels(envWith()).some((m) => m.provider === 'cloudflare'), false);
    const single = directModels(envWith({ CLOUDFLARE_API_TOKEN: 'tok', CLOUDFLARE_ACCOUNT_ID: 'acct' }));
    assert.ok(single.some((m) => m.provider === 'cloudflare' && m.id === GLM));
  });

  it('lists the uncensored GLM build by default and the stock DeepSeek only on request', () => {
    const env = envWith(TWO_KEYS);
    const visible = directModels(env).filter((m) => m.provider === 'cloudflare');
    assert.deepEqual(visible.map((m) => m.id), [GLM]);
    const all = directModels(env, { includeStock: true }).filter((m) => m.provider === 'cloudflare');
    assert.deepEqual(all.map((m) => m.id), [GLM, DS]);
  });

  it('resolves a Cloudflare pick only while a key is configured', async () => {
    const ref = { id: GLM, provider: 'cloudflare', source: 'direct' };
    assert.equal(await resolveModel(ref, envWith()), null);
    const resolved = await resolveModel(ref, envWith({ CLOUDFLARE_API_TOKEN: 'tok', CLOUDFLARE_ACCOUNT_ID: 'acct' }));
    assert.equal(resolved.provider, 'cloudflare');
    assert.equal(resolved.auth, 'bearer');
    // No static URL: the account id in the path comes from the rotated
    // credential, which lib/agent.mjs urlFor supplies at dispatch.
    assert.equal(resolved.url, null);
  });
});

describe('cloudflare completion wire shape', () => {
  let realFetch;
  let calls;
  let responder;
  const realHome = process.env.HOME;

  beforeEach(() => {
    process.env.HOME = home;
    calls = [];
    realFetch = globalThis.fetch;
    globalThis.fetch = async (url, options) => {
      calls.push({ url: String(url), auth: options?.headers?.Authorization, body: options?.body });
      return responder(String(url), options);
    };
  });
  after(() => {
    globalThis.fetch = realFetch;
    if (realHome === undefined) delete process.env.HOME;
    else process.env.HOME = realHome;
  });

  const jsonRes = (body, ok = true, status = 200) => ({
    ok,
    status,
    headers: { get: () => null },
    json: async () => body,
    text: async () => JSON.stringify(body),
  });
  const answer = () => jsonRes({ choices: [{ message: { role: 'assistant', content: 'hello from cloudflare' } }] });
  const cfModel = () => directModels(envWith(TWO_KEYS)).find((m) => m.provider === 'cloudflare');

  it('POSTs to the account in the rotated key, with that key as the bearer', async () => {
    responder = async () => answer();
    const reply = await complete(cfModel(), [{ role: 'user', content: 'hi' }], envWith(TWO_KEYS));
    assert.equal(reply.text, 'hello from cloudflare');
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, cloudflareChatUrl('acct-one'));
    assert.equal(calls[0].auth, 'Bearer token-one');
    const body = JSON.parse(calls[0].body);
    assert.equal(body.model, '@cf/zai-org/glm-4.7-flash');
    // One prompt spent, not two: keyFor and urlFor shared one credential.
    assert.equal(cloudflareStatus(envWith(TWO_KEYS)).used, 1);
  });

  it('switches account on the 9th prompt without any failure', async () => {
    responder = async () => answer();
    const model = cfModel();
    for (let i = 0; i < 9; i += 1) {
      await complete(model, [{ role: 'user', content: `p${i}` }], envWith(TWO_KEYS));
    }
    assert.equal(calls[8].url, cloudflareChatUrl('acct-two'));
    assert.equal(calls[8].auth, 'Bearer token-two');
    assert.equal(calls[7].url, cloudflareChatUrl('acct-one'));
  });

  it('reuses the same key for the internal tools retry instead of spending another prompt', async () => {
    let first = true;
    responder = async () => {
      if (first) {
        first = false;
        return jsonRes({ error: 'tools not supported' }, false, 400);
      }
      return answer();
    };
    const reply = await complete(cfModel(), [{ role: 'user', content: 'hi' }], envWith(TWO_KEYS));
    assert.equal(reply.text, 'hello from cloudflare');
    assert.equal(calls.length, 2);
    assert.equal(calls[1].auth, 'Bearer token-one');
    assert.equal(cloudflareStatus(envWith(TWO_KEYS)).used, 1);
  });

  it('steps off a rejected key immediately so the next prompt leaves on the next account', async () => {
    responder = async () => jsonRes({ error: 'invalid api token' }, false, 401);
    await assert.rejects(
      () => complete(cfModel(), [{ role: 'user', content: 'hi' }], envWith(TWO_KEYS)),
      /401/,
    );
    const status = cloudflareStatus(envWith(TWO_KEYS));
    assert.equal(status.index, 1);
    assert.equal(status.used, 0);
    responder = async () => answer();
    await complete(cfModel(), [{ role: 'user', content: 'again' }], envWith(TWO_KEYS));
    assert.equal(calls.at(-1).auth, 'Bearer token-two');
  });
});
