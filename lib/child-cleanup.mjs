/**
 * Child process group cleanup.
 *
 * Shell tools and gate runners spawn detached process groups so a timeout can
 * signal the whole tree. Detached groups also survive the parent if nobody
 * sweeps them: generated `node --test` workers and test HTTP servers were left
 * reparented to PID 1 and inherited stdio pipes, so the live runner waited for
 * EOF until it killed the CLI. Every spawned group is tracked here. A group is
 * swept when its direct child exits and every tracked group is swept when the
 * CLI exits or receives SIGTERM/SIGHUP/SIGQUIT.
 */
const tracked = new Map();
let exitHookInstalled = false;

function killPid(pid, signal) {
  if (!pid) return false;
  try {
    if (process.platform !== 'win32') process.kill(-pid, signal);
    else process.kill(pid, signal);
    return true;
  } catch {
    try { process.kill(pid, signal); return true; } catch { return false; }
  }
}

function installExitHook() {
  if (exitHookInstalled) return;
  exitHookInstalled = true;
  process.once('exit', () => { cleanupTrackedChildrenSync(); });
}

/** Register a spawned child's process group (pid is the group leader). */
export function trackChildProcess(child, label = '') {
  const pid = Number(child?.pid);
  if (!Number.isInteger(pid) || pid <= 0 || pid === process.pid) return null;
  tracked.set(pid, { pid, label: String(label || '') });
  installExitHook();
  return pid;
}

/** Kill one process group: SIGTERM now, SIGKILL after graceMs. */
export function sweepProcessGroup(pid, { graceMs = 200 } = {}) {
  const n = Number(pid);
  if (!Number.isInteger(n) || n <= 0 || n === process.pid) return;
  killPid(n, 'SIGTERM');
  if (graceMs <= 0) {
    killPid(n, 'SIGKILL');
    return;
  }
  const timer = setTimeout(() => { killPid(n, 'SIGKILL'); }, graceMs);
  timer.unref?.();
}

/** Sweep every tracked group; used at turn end and on termination signals. */
export async function cleanupTrackedChildren({ graceMs = 250 } = {}) {
  const pids = [...tracked.keys()];
  tracked.clear();
  for (const pid of pids) killPid(pid, 'SIGTERM');
  if (graceMs > 0) {
    await new Promise((resolve) => {
      const timer = setTimeout(resolve, graceMs);
      timer.unref?.();
    });
  }
  for (const pid of pids) killPid(pid, 'SIGKILL');
}

/** Synchronous best-effort sweep for the process exit hook. */
export function cleanupTrackedChildrenSync() {
  const pids = [...tracked.keys()];
  tracked.clear();
  for (const pid of pids) {
    killPid(pid, 'SIGTERM');
    killPid(pid, 'SIGKILL');
  }
}

/** Test seam: number of groups still registered. */
export function trackedChildCount() {
  return tracked.size;
}
