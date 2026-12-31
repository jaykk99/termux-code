// Zero-dependency Composio client for Termux-code.
// Enables GitHub PR listing and merging into main when COMPOSIO_API_KEY is set.

const DEFAULT_BASE_URL = 'https://backend.composio.dev/api/v2';

export function getComposioConfig() {
  return {
    apiKey: process.env.COMPOSIO_API_KEY || '',
    baseUrl: (process.env.COMPOSIO_BASE_URL || DEFAULT_BASE_URL).replace(/\/+$/, ''),
    entityId: process.env.COMPOSIO_ENTITY_ID || 'default',
  };
}

export function isComposioConfigured() {
  return Boolean(getComposioConfig().apiKey);
}

export function formatComposioStatus() {
  const cfg = getComposioConfig();
  if (!cfg.apiKey) {
    return [
      'Composio: NOT CONFIGURED',
      'Set COMPOSIO_API_KEY in Termux to enable GitHub PR listing and merging via Composio:',
      '  export COMPOSIO_API_KEY="your_key_here"',
      '  export COMPOSIO_ENTITY_ID="default"   # optional',
    ].join('\n');
  }
  return [
    'Composio: READY',
    `Base URL:  ${cfg.baseUrl}`,
    `Entity ID: ${cfg.entityId}`,
    'Use /prs <owner/repo> to list open pull requests, or ask the agent to merge them into main.',
  ].join('\n');
}

async function composioFetch(path, { method = 'GET', body, timeoutMs = 20_000 } = {}) {
  const cfg = getComposioConfig();
  if (!cfg.apiKey) {
    throw new Error('COMPOSIO_API_KEY is not set. Export it in your shell to use Composio actions.');
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error(`Composio request timed out after ${timeoutMs}ms`)), timeoutMs);
  try {
    const res = await fetch(`${cfg.baseUrl}${path}`, {
      method,
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': cfg.apiKey,
      },
      body: body ? JSON.stringify(body) : undefined,
      signal: controller.signal,
    });
    if (!res.ok) {
      const txt = await res.text().catch(() => '');
      throw new Error(`Composio HTTP ${res.status}: ${txt.slice(0, 240)}`);
    }
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

export async function executeComposioAction(actionName, input = {}) {
  const cfg = getComposioConfig();
  return await composioFetch(`/actions/${encodeURIComponent(actionName)}/execute`, {
    method: 'POST',
    body: {
      entityId: cfg.entityId,
      input,
    },
  });
}

function splitRepo(repoSlug) {
  const [owner, repo] = String(repoSlug || '').trim().split('/');
  if (!owner || !repo) {
    throw new Error('Repository must be in "owner/repo" format, e.g. jaykk99/termux-code.');
  }
  return { owner, repo };
}

export async function listOpenPullRequests(repoSlug) {
  const { owner, repo } = splitRepo(repoSlug);
  const res = await executeComposioAction('GITHUB_LIST_PULL_REQUESTS', {
    owner,
    repo,
    state: 'open',
  });
  const list = Array.isArray(res?.data?.details)
    ? res.data.details
    : Array.isArray(res?.data)
      ? res.data
      : [];
  return list.map((pr) => ({
    number: pr.number,
    title: pr.title,
    head: pr.head?.ref || '',
    base: pr.base?.ref || 'main',
    user: pr.user?.login || '',
    draft: Boolean(pr.draft),
  }));
}

export async function mergePullRequest(repoSlug, pullNumber, { method = 'merge' } = {}) {
  const { owner, repo } = splitRepo(repoSlug);
  const num = Number(pullNumber);
  if (!Number.isInteger(num) || num <= 0) {
    throw new Error('pull_number must be a positive integer.');
  }
  return await executeComposioAction('GITHUB_MERGE_A_PULL_REQUEST', {
    owner,
    repo,
    pull_number: num,
    merge_method: method,
  });
}
