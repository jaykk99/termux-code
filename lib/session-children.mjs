/**
 * One session lifecycle for helper processes termux-code starts itself:
 * Tor, the ReconAnything backend, the local forward proxy.
 *
 * J's rule (2026-12-17): they run in the same session, managed by
 * termux-code, no separate terminal or background commands for him.
 * So a child registered here is NOT detached and NOT unref'd: it is
 * tracked, shown in status/doctor, restarted or reported when it
 * dies, and killed when the session exits (normal end, Ctrl-C at an
 * idle prompt, SIGTERM) instead of being left as an orphan.
 *
 * Only children termux-code started are registered. A Tor or backend
 * that was already running is reused and never killed by us.
 */

import { rmSync } from 'node:fs';

const children = new Map();
let exitHookInstalled = false;

function killChild(child, signal = 'SIGTERM') {
  // Group kill: helpers spawn detached (own pgid) so terminal
  // Ctrl-C/HUP does not kill them directly, and stopping them here
  // takes their grandchildren too instead of orphaning them.
  const pid = child?.pid;
  try {
    if (pid && pid > 1 && pid !== process.pid && process.platform !== 'win32') process.kill(-pid, signal);
    else child?.kill?.(signal);
  } catch {
    try { child?.kill?.(signal); } catch { /* already gone */ }
  }
}

/**
 * Track a child this session started. `cleanup` runs (sync-safe) when
 * the child is stopped or the process exits: temp dirs, pid files.
 * `onExit(code, signal)` narrates an unexpected death; it is not
 * called for a stop we asked for.
 */
export function registerSessionChild(name, child, { port = null, label = name, cleanup = null, onExit = null } = {}) {
  const entry = {
    name, child, pid: child?.pid ?? null, port, label,
    startedAt: Date.now(), stopping: false, cleanup, onExit,
  };
  children.set(name, entry);
  installExitHook();
  child?.once?.('exit', (code, signal) => {
    const wasStopping = entry.stopping;
    if (children.get(name) === entry) children.delete(name);
    try { entry.cleanup?.(); } catch { /* cleanup is best effort */ }
    if (!wasStopping) {
      try { entry.onExit?.(code, signal); } catch { /* narration only */ }
    }
  });
  return entry;
}

export function sessionChild(name) {
  return children.get(name) || null;
}

export function sessionChildren() {
  return [...children.values()];
}

/** Ports this session's children hold, so new children avoid them. */
export function sessionChildPorts() {
  return new Set(sessionChildren().map((c) => c.port).filter(Boolean));
}

/** Stop one child we started. Returns true when there was one. */
export async function stopSessionChild(name, { timeoutMs = 3000 } = {}) {
  const entry = children.get(name);
  if (!entry) return false;
  entry.stopping = true;
  children.delete(name);
  const exited = new Promise((resolve) => {
    if (!entry.child?.once) return resolve();
    if (entry.child.exitCode != null || entry.child.signalCode) return resolve();
    entry.child.once('exit', resolve);
    entry.child.once('close', resolve);
    setTimeout(resolve, timeoutMs).unref?.();
  });
  killChild(entry.child, 'SIGTERM');
  await exited;
  killChild(entry.child, 'SIGKILL');
  try { entry.cleanup?.(); } catch { /* best effort */ }
  return true;
}

/** Stop every child this session started. Never touches reused ones. */
export async function stopAllSessionChildren() {
  await Promise.all([...children.keys()].map((name) => stopSessionChild(name)));
}

/**
 * Last-resort orphan guard: whatever way the process ends, children
 * we started get SIGTERM and their cleanup runs. Sync only, as
 * 'exit' handlers must be.
 */
function installExitHook() {
  if (exitHookInstalled) return;
  exitHookInstalled = true;
  process.once('exit', () => {
    for (const entry of children.values()) {
      entry.stopping = true;
      killChild(entry.child, 'SIGTERM');
      try { entry.cleanup?.(); } catch { /* best effort */ }
    }
    children.clear();
  });
}

/** Remove a temp dir from a sync cleanup hook. */
export function removeDirSync(dir) {
  if (dir) { try { rmSync(dir, { recursive: true, force: true }); } catch { /* gone */ } }
}

/**
 * The one plain block for /untrackable status and /doctor: Tor,
 * ReconAnything backend and local proxy, in-session or not.
 * `extra` carries state only the owners know (tor manager, recon
 * install state): { tor: line|null, recon: line|null, proxy: line|null }
 */
export function sessionChildrenStatusLines(extra = {}) {
  const byName = new Map(sessionChildren().map((c) => [c.name, c]));
  const line = (name, fallback) => {
    const entry = byName.get(name);
    if (entry) {
      return `${entry.label}: running in this session (pid ${entry.pid}${entry.port ? `, 127.0.0.1:${entry.port}` : ''}), stops when termux-code exits`;
    }
    return fallback;
  };
  return [
    'in-session processes (started and stopped by termux-code, no separate terminal):',
    '  ' + line('tor', extra.tor || 'Tor: not running in this session'),
    '  ' + line('recon', extra.recon || 'ReconAnything backend: not running in this session (a recon call starts it here when needed)'),
    '  ' + line('local-proxy', extra.proxy || 'local proxy: not running in this session'),
  ];
}
