// Safe, mobile-friendly workspace tools for Termux-code.

import fs from 'node:fs';
import path from 'node:path';
import { execFileSync, execSync } from 'node:child_process';
import { isComposioConfigured, listOpenPullRequests, mergePullRequest, formatComposioStatus } from './composio.js';
import { gitStatus, gitDiff, gitLog, gitBranches } from './git.js';
import { invalidateRepoMap } from './repomap.js';
import { parseLooseJson } from './jsonutil.js';

const IGNORE_DIRS = new Set(['node_modules', '.git', '.termux-code', 'dist', 'build', '.next', '.cache']);
const MAX_OUTPUT_CHARS = 12_000;

const READ_ONLY_TOOLS = new Set([
  'list_files',
  'read_file',
  'search_text',
  'git_status',
  'git_diff',
  'git_log',
  'composio_status',
  'composio_list_prs',
]);

/** Read-only tools are safe to run concurrently. */
export function isReadOnlyTool(name) {
  return READ_ONLY_TOOLS.has(name);
}

/** Normalize CRLF and trailing whitespace for lenient edit matching. */
function normalizeForMatch(text) {
  return text
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((l) => l.replace(/[ \t]+$/, ''))
    .join('\n');
}

/** Run a fast offline `node --check` on edited JS files; returns a note or ''. */
function syntaxCheckNote(fullPath, relPath) {
  if (!/\.(c|m)?js$/.test(relPath)) return '';
  try {
    execFileSync(process.execPath, ['--check', fullPath], {
      encoding: 'utf8',
      timeout: 5000,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    return '\nSyntax check (node --check): OK';
  } catch (err) {
    const detail = `${err.stderr || err.message || ''}`.trim().split('\n').slice(0, 6).join('\n');
    return `\nSyntax check (node --check) FAILED:\n${detail}\nFix this syntax error before continuing.`;
  }
}

function safeResolve(rootDir, targetPath) {
  const resolvedRoot = path.resolve(rootDir);
  const full = path.resolve(resolvedRoot, targetPath || '.');
  if (full !== resolvedRoot && !full.startsWith(resolvedRoot + path.sep)) {
    throw new Error(`Path escapes workspace root: ${targetPath}`);
  }
  return full;
}

function truncate(text, limit = MAX_OUTPUT_CHARS) {
  if (text.length <= limit) return text;
  return `${text.slice(0, limit)}\n\n... [truncated ${text.length - limit} chars]`;
}

function findNearestHint(content, needle) {
  const firstLine = needle.split(/\r?\n/)[0]?.trim();
  if (!firstLine || firstLine.length < 3) return '';
  const lines = content.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].includes(firstLine.slice(0, Math.min(24, firstLine.length)))) {
      const start = Math.max(0, i - 2);
      const end = Math.min(lines.length, i + 4);
      const snippet = lines.slice(start, end).map((l, idx) => `${start + idx + 1}: ${l}`).join('\n');
      return `\nNearest match around line ${i + 1}:\n${snippet}`;
    }
  }
  return '';
}

function walkFiles(rootDir, dir, out, limit = 300) {
  if (out.length >= limit) return;
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    if (out.length >= limit) return;
    if (IGNORE_DIRS.has(entry.name)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walkFiles(rootDir, full, out, limit);
    } else if (entry.isFile()) {
      out.push(path.relative(rootDir, full));
    }
  }
}

export const TOOL_SCHEMAS = [
  {
    type: 'function',
    function: {
      name: 'list_files',
      description: 'List files in the workspace (ignores node_modules, .git, and build folders).',
      parameters: {
        type: 'object',
        properties: {
          subdir: { type: 'string', description: 'Optional relative directory to list.' },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'read_file',
      description: 'Read a text file with line numbers. Use start_line/end_line on large files.',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'Workspace-relative path.' },
          start_line: { type: 'integer', description: '1-based start line (optional).' },
          end_line: { type: 'integer', description: '1-based end line (optional).' },
        },
        required: ['path'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'edit_file',
      description: 'Replace old_text with new_text in an existing file. old_text must match exactly once.',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'Workspace-relative file path.' },
          old_text: { type: 'string', description: 'Exact existing snippet to replace.' },
          new_text: { type: 'string', description: 'Replacement snippet.' },
        },
        required: ['path', 'old_text', 'new_text'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'write_file',
      description: 'Create or replace a file in the workspace (creates missing parent folders).',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'Workspace-relative file path.' },
          content: { type: 'string', description: 'Full file content.' },
        },
        required: ['path', 'content'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'delete_file',
      description: 'Delete a single file in the workspace (directories are not allowed).',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'Workspace-relative file path.' },
        },
        required: ['path'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'move_file',
      description: 'Move or rename a file in the workspace.',
      parameters: {
        type: 'object',
        properties: {
          from: { type: 'string', description: 'Existing workspace-relative file path.' },
          to: { type: 'string', description: 'New workspace-relative file path.' },
        },
        required: ['from', 'to'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'search_text',
      description: 'Search for text or a regex pattern across workspace files.',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'Text (or regex when regex=true) to find.' },
          regex: { type: 'boolean', description: 'Treat query as a regular expression (optional).' },
          glob: { type: 'string', description: 'Optional ripgrep glob filter, e.g. "*.js".' },
        },
        required: ['query'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'run_shell',
      description: 'Run a shell command in the workspace with a timeout.',
      parameters: {
        type: 'object',
        properties: {
          command: { type: 'string', description: 'Shell command to run.' },
          timeout_ms: { type: 'integer', description: 'Optional timeout in ms (default 20000).' },
        },
        required: ['command'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'composio_status',
      description: 'Check if COMPOSIO_API_KEY is configured for GitHub PR tools.',
      parameters: { type: 'object', properties: {} },
    },
  },
  {
    type: 'function',
    function: {
      name: 'composio_list_prs',
      description: 'List open GitHub pull requests via Composio (requires COMPOSIO_API_KEY).',
      parameters: {
        type: 'object',
        properties: {
          repo: { type: 'string', description: 'Repository in owner/repo format.' },
        },
        required: ['repo'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'composio_merge_pr',
      description: 'Merge a GitHub pull request via Composio (requires COMPOSIO_API_KEY).',
      parameters: {
        type: 'object',
        properties: {
          repo: { type: 'string', description: 'Repository in owner/repo format.' },
          pull_number: { type: 'integer', description: 'Pull request number.' },
          method: { type: 'string', description: 'merge, squash, or rebase (default merge).' },
        },
        required: ['repo', 'pull_number'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'git_status',
      description: 'Show current branch and modified/untracked files in the local git repo.',
      parameters: { type: 'object', properties: {} },
    },
  },
  {
    type: 'function',
    function: {
      name: 'git_diff',
      description: 'Show unstaged or staged diff in the local git repo.',
      parameters: {
        type: 'object',
        properties: {
          staged: { type: 'boolean', description: 'If true, show staged diff.' },
          file: { type: 'string', description: 'Optional relative file path.' },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'git_log',
      description: 'Show recent git commits in compact oneline format.',
      parameters: {
        type: 'object',
        properties: {
          limit: { type: 'integer', description: 'Max commits (default 10).' },
        },
      },
    },
  },
];

const DANGEROUS_PATTERNS = [
  /\brm\s+-rf\s+\/(\s|$)/i,
  /\bmkfs\b/i,
  /\bdd\s+if=/i,
  /:\(\)\s*\{\s*:\|:&\s*\};:/,
  /\bshutdown\b|\breboot\b/i,
];

export function formatToolsList(filter = '') {
  const f = filter.trim().toLowerCase();
  return TOOL_SCHEMAS
    .map((t) => t.function)
    .filter((fn) => !f || fn.name.toLowerCase().includes(f) || fn.description.toLowerCase().includes(f))
    .map((fn) => `- ${fn.name}: ${fn.description}`)
    .join('\n');
}

export async function executeTool(rootDir, name, rawArgs) {
  let args;
  if (typeof rawArgs === 'string') {
    const parsed = parseLooseJson(rawArgs || '{}');
    if (parsed === undefined) {
      throw new Error(`Invalid JSON arguments for tool "${name}": could not parse ${rawArgs.slice(0, 80)}`);
    }
    args = parsed;
  } else {
    args = rawArgs || {};
  }

  switch (name) {
    case 'list_files': {
      const target = safeResolve(rootDir, args.subdir || '.');
      if (!fs.existsSync(target)) throw new Error(`Directory not found: ${args.subdir || '.'}`);
      const files = [];
      walkFiles(rootDir, target, files, 300);
      return files.length ? files.join('\n') : '(no files found)';
    }

    case 'read_file': {
      const full = safeResolve(rootDir, args.path);
      if (!fs.existsSync(full)) throw new Error(`File not found: ${args.path}`);
      if (fs.statSync(full).isDirectory()) throw new Error(`${args.path} is a directory — use list_files instead.`);
      const buf = fs.readFileSync(full);
      if (buf.includes(0)) throw new Error(`${args.path} appears to be a binary file and cannot be read as text.`);
      const raw = buf.toString('utf8');
      const lines = raw.split(/\r?\n/);
      const start = Math.max(1, Number(args.start_line) || 1);
      const end = Math.min(lines.length, Number(args.end_line) || lines.length);
      const slice = lines
        .slice(start - 1, end)
        .map((line, i) => `${start + i}: ${line}`)
        .join('\n');
      return truncate(slice || '(empty file)');
    }

    case 'edit_file': {
      const full = safeResolve(rootDir, args.path);
      if (!fs.existsSync(full)) throw new Error(`File not found: ${args.path}`);
      const original = fs.readFileSync(full, 'utf8');
      const oldText = String(args.old_text ?? '');
      const newText = String(args.new_text ?? '');
      if (!oldText) throw new Error('old_text cannot be empty.');

      const replaceUnique = (haystack, needle, label) => {
        const first = haystack.indexOf(needle);
        if (first === -1) return null;
        if (haystack.indexOf(needle, first + 1) !== -1) {
          throw new Error(`old_text matched multiple times in ${args.path}; include more surrounding lines.`);
        }
        const updated = haystack.slice(0, first) + newText + haystack.slice(first + needle.length);
        fs.writeFileSync(full, updated, 'utf8');
        invalidateRepoMap();
        return `Edited ${args.path} (${oldText.split('\n').length} -> ${newText.split('\n').length} lines${label}).${syntaxCheckNote(full, args.path)}`;
      };

      // 1) Exact match.
      const exact = replaceUnique(original, oldText, '');
      if (exact) return exact;

      // 2) Lenient fallback: ignore CRLF and trailing-whitespace differences.
      const normDoc = normalizeForMatch(original);
      const normOld = normalizeForMatch(oldText);
      const normResult = replaceUnique(normDoc, normOld, ', matched ignoring trailing whitespace');
      if (normResult) return normResult;

      throw new Error(`old_text not found in ${args.path}.${findNearestHint(original, oldText)}`);
    }

    case 'write_file': {
      const full = safeResolve(rootDir, args.path);
      fs.mkdirSync(path.dirname(full), { recursive: true });
      const content = String(args.content ?? '');
      fs.writeFileSync(full, content, 'utf8');
      invalidateRepoMap();
      return `Wrote ${args.path} (${content.length} bytes).${syntaxCheckNote(full, args.path)}`;
    }

    case 'delete_file': {
      const full = safeResolve(rootDir, args.path);
      if (!fs.existsSync(full)) throw new Error(`File not found: ${args.path}`);
      if (fs.statSync(full).isDirectory()) throw new Error(`${args.path} is a directory; use run_shell for directory removal.`);
      fs.unlinkSync(full);
      invalidateRepoMap();
      return `Deleted ${args.path}.`;
    }

    case 'move_file': {
      const fromFull = safeResolve(rootDir, args.from);
      const toFull = safeResolve(rootDir, args.to);
      if (!fs.existsSync(fromFull)) throw new Error(`File not found: ${args.from}`);
      if (fs.existsSync(toFull)) throw new Error(`Destination already exists: ${args.to}`);
      fs.mkdirSync(path.dirname(toFull), { recursive: true });
      fs.renameSync(fromFull, toFull);
      invalidateRepoMap();
      return `Moved ${args.from} -> ${args.to}.${syntaxCheckNote(toFull, args.to)}`;
    }

    case 'search_text': {
      const query = String(args.query || '');
      if (!query) throw new Error('query cannot be empty.');
      const isRegex = Boolean(args.regex);
      const glob = args.glob ? String(args.glob) : '';

      // Prefer ripgrep when installed (fast on Android Termux).
      try {
        const rgArgs = ['-n', '--max-count', '5', '--glob', '!node_modules', '--glob', '!.git'];
        if (!isRegex) rgArgs.push('--fixed-strings');
        if (glob) rgArgs.push('--glob', glob);
        rgArgs.push(query, '.');
        const out = execFileSync('rg', rgArgs, { cwd: rootDir, encoding: 'utf8', timeout: 8000 });
        return truncate(out.trim() || '(no matches)');
      } catch (err) {
        if (err.status === 1) return '(no matches)';
        if (isRegex && /regex|pattern/i.test(String(err.stderr || ''))) {
          throw new Error(`Invalid regular expression: ${query}`);
        }
      }

      // Pure JS fallback when ripgrep isn't installed.
      let matcher;
      if (isRegex) {
        let re;
        try {
          re = new RegExp(query);
        } catch (e) {
          throw new Error(`Invalid regular expression: ${query} (${e.message})`);
        }
        matcher = (line) => re.test(line);
      } else {
        matcher = (line) => line.includes(query);
      }
      const files = [];
      walkFiles(rootDir, rootDir, files, 200);
      const matches = [];
      for (const rel of files) {
        if (matches.length >= 60) break;
        try {
          const text = fs.readFileSync(path.join(rootDir, rel), 'utf8');
          const lines = text.split(/\r?\n/);
          for (let i = 0; i < lines.length; i++) {
            if (matcher(lines[i])) {
              matches.push(`${rel}:${i + 1}: ${lines[i].slice(0, 140)}`);
              if (matches.length >= 60) break;
            }
          }
        } catch {
          // ignore unreadable/binary files
        }
      }
      return matches.length ? matches.join('\n') : '(no matches)';
    }

    case 'run_shell': {
      const cmd = String(args.command || '').trim();
      if (!cmd) throw new Error('command cannot be empty.');
      if (DANGEROUS_PATTERNS.some((re) => re.test(cmd))) {
        throw new Error(`Blocked potentially destructive command: ${cmd}`);
      }
      const timeout = Math.min(60_000, Math.max(1000, Number(args.timeout_ms) || 20_000));
      try {
        const out = execSync(cmd, {
          cwd: rootDir,
          encoding: 'utf8',
          timeout,
          maxBuffer: 1024 * 1024,
        });
        return truncate(out.trim() || '(command succeeded with no output)');
      } catch (err) {
        const combined = `${err.stdout || ''}\n${err.stderr || ''}\n${err.message || ''}`.trim();
        return truncate(`Exit ${err.status ?? 'error'}:\n${combined}`);
      }
    }

    case 'composio_status':
      return formatComposioStatus();

    case 'composio_list_prs': {
      if (!isComposioConfigured()) return formatComposioStatus();
      const prs = await listOpenPullRequests(args.repo);
      if (prs.length === 0) return `No open pull requests found for ${args.repo}.`;
      return prs
        .map((p) => `#${p.number} ${p.draft ? '[DRAFT] ' : ''}${p.title} (${p.head} -> ${p.base}) by ${p.user}`)
        .join('\n');
    }

    case 'composio_merge_pr': {
      if (!isComposioConfigured()) return formatComposioStatus();
      const res = await mergePullRequest(args.repo, args.pull_number, { method: args.method || 'merge' });
      return `Merged PR #${args.pull_number} in ${args.repo}: ${JSON.stringify(res?.data || res).slice(0, 300)}`;
    }

    case 'git_status':
      return gitStatus(rootDir);

    case 'git_diff':
      return gitDiff(rootDir, { staged: Boolean(args.staged), file: args.file || '' });

    case 'git_log':
      return gitLog(rootDir, { limit: args.limit });

    default:
      throw new Error(`Unknown tool: ${name}`);
  }
}
