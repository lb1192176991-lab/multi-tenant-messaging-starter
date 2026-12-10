export interface Limiter {
  // Counts one attempt and returns false once the limit for the window is passed.
  hit(key: string): boolean;
  // Reads without counting. True when the next hit would return false.
  blocked(key: string): boolean;
  reset(key: string): void;
  // Takes back one counted attempt, for a hit that turned out not to be a failure. Never goes below zero.
  undo(key: string): void;
  // Number of tracked keys, for tests and diagnostics.
  size(): number;
}

const SWEEP_PER_CALL = 8;

// A fixed window counter with constant cost per call and lazy expiry. Every window has the same length and a
// key is re-inserted when its window restarts, so map order is expiry order and a sweep only looks at the front.
export function createLimiter(limit: number, windowMs: number, now: () => number = Date.now): Limiter {
  const entries = new Map<string, { count: number; resetAt: number }>();

  const sweep = (at: number) => {
    let looked = 0;
    for (const [key, entry] of entries) {
      if (entry.resetAt > at || looked++ >= SWEEP_PER_CALL) break;
      entries.delete(key);
    }
  };

  const live = (key: string, at: number) => {
    const entry = entries.get(key);
    return entry && entry.resetAt > at ? entry : undefined;
  };

  return {
    hit(key) {
      const at = now();
      sweep(at);
      const entry = live(key, at);
      if (entry) {
        entry.count++;
        return entry.count <= limit;
      }
      entries.delete(key);
      entries.set(key, { count: 1, resetAt: at + windowMs });
      return 1 <= limit;
    },
    blocked(key) {
      return (live(key, now())?.count ?? 0) >= limit;
    },
    reset(key) {
      entries.delete(key);
    },
    undo(key) {
      const entry = live(key, now());
      if (entry && entry.count > 0) entry.count--;
    },
    size: () => entries.size,
  };
}
