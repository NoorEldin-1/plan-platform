/** Uploads verified at the same time in one process; each one reads its whole object from the store. */
const MAX_COMPLETIONS = 4;

/**
 * Bounds the work of `complete`: a fixed number of files at a time, and never the same file twice at once. It does not
 * queue: whoever finds no slot is told to come back in a moment.
 */
export class CompletionSlots {
  private readonly running = new Set<string>();

  constructor(private readonly max: number = MAX_COMPLETIONS) {}

  /** The function that frees the slot, or null when there is none. */
  tryAcquire(fileId: string): (() => void) | null {
    if (this.running.size >= this.max || this.running.has(fileId)) return null;
    this.running.add(fileId);
    return () => void this.running.delete(fileId);
  }
}
