/** A request counted in the window of its key: how many there are, and when the window ends. */
export interface ICount {
  readonly count: number;
  readonly ttlMs: number;
}

const MAX_COUNTS = 100_000;

/** Fixed windows in the memory of the process. */
export class MemoryCounter {
  // Two halves, so the oldest counts are dropped at once. Dropping them one by one needs an iterator of the
  // map: a new one walks over what was deleted, and one that is kept holds the memory of all of it.
  private recent = new Map<string, { count: number; readonly endsAt: number }>();
  private older: typeof this.recent = new Map();

  increment(key: string, windowMs: number): ICount {
    const now = performance.now();
    let window = this.recent.get(key) ?? this.older.get(key);
    if (!window || window.endsAt <= now) {
      if (this.recent.size >= MAX_COUNTS / 2 && !this.recent.has(key)) {
        this.older = this.recent;
        this.recent = new Map();
      }
      window = { count: 0, endsAt: now + windowMs };
      this.recent.set(key, window);
    }
    window.count += 1;
    return { count: window.count, ttlMs: window.endsAt - now };
  }

  read(key: string): ICount {
    const window = this.recent.get(key) ?? this.older.get(key);
    const ttlMs = (window?.endsAt ?? 0) - performance.now();
    return window && ttlMs > 0 ? { count: window.count, ttlMs } : { count: 0, ttlMs: 0 };
  }
}
