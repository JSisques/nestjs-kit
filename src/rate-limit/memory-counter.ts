/** A request counted in the window of its key: how many there are, and when the window ends. */
export interface ICount {
  readonly count: number;
  readonly ttlMs: number;
}

const MAX_COUNTS = 100_000;

/** Fixed windows in the memory of the process. */
export class MemoryCounter {
  private readonly counts = new Map<string, { count: number; readonly endsAt: number }>();
  // Kept: a new iterator would walk over every count that was deleted before, at each request of a flood.
  private readonly oldest = this.counts.keys();

  increment(key: string, windowMs: number): ICount {
    const now = performance.now();
    let entry = this.counts.get(key);
    if (!entry || entry.endsAt <= now) {
      // Set again, so the map stays in the order in which the windows started.
      this.counts.delete(key);
      if (this.counts.size >= MAX_COUNTS) this.counts.delete(this.oldest.next().value!);
      entry = { count: 0, endsAt: now + windowMs };
      this.counts.set(key, entry);
    }
    entry.count += 1;
    return { count: entry.count, ttlMs: entry.endsAt - now };
  }
}
