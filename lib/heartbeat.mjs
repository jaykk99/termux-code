/**
 * A waiting turn must never look frozen.
 *
 * The spinner already redraws once a second on an interactive terminal. This
 * is for everywhere else — one-shot runs, piped output, a tool that prints
 * nothing while it works — where a ten-second silence is indistinguishable
 * from a hang. It fires on an interval and reports elapsed time; it never
 * touches the thing being waited on and stops cleanly.
 */

export function startHeartbeat(onTick, { everyMs = 10_000, now = Date.now, setIntervalFn = setInterval, clearIntervalFn = clearInterval } = {}) {
  if (typeof onTick !== 'function' || !(everyMs > 0)) return { stop() {} };
  const started = now();
  let ticks = 0;
  const id = setIntervalFn(() => {
    ticks += 1;
    try {
      onTick({ elapsedMs: now() - started, ticks });
    } catch {
      /* a heartbeat must never break the turn */
    }
  }, everyMs);
  id?.unref?.();
  return {
    stop() {
      clearIntervalFn(id);
    },
  };
}
