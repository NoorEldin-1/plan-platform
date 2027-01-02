/**
 * Limits how many bytes are held in memory at the same time. Callers wait in the order they came, so a large file is
 * never overtaken for ever by small ones. Something bigger than the whole budget still gets its turn, alone.
 */
export class ByteBudget {
  private used = 0;
  private readonly queue: { bytes: number; start: () => void }[] = [];

  constructor(readonly limit: number) {
    if (!Number.isSafeInteger(limit) || limit < 1)
      throw new Error('the byte budget must be positive');
  }

  get inUse(): number {
    return this.used;
  }

  /** Resolves when the bytes may be read; call the result (once is enough, more is harmless) to give them back. */
  async acquire(bytes: number): Promise<() => void> {
    const need = Math.min(Math.max(0, bytes), this.limit);
    if (this.queue.length > 0 || this.used + need > this.limit)
      await new Promise<void>((resolve) => this.queue.push({ bytes: need, start: resolve }));
    else this.used += need;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.used -= need;
      this.drain();
    };
  }

  private drain(): void {
    for (let next = this.queue[0]; next; next = this.queue[0]) {
      if (this.used + next.bytes > this.limit) return;
      this.queue.shift();
      this.used += next.bytes;
      next.start();
    }
  }
}
