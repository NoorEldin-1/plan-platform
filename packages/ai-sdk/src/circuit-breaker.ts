export interface CircuitBreakerOptions {
  /** Consecutive failures that open the circuit. */
  failureThreshold: number;
  /** How long the circuit stays open before one trial request is let through (half-open). */
  cooldownMs: number;
  clock?: () => number;
}

export type CircuitState = 'closed' | 'open' | 'half_open';

/**
 * Per-provider circuit breaker (process-local). Closed: requests flow, consecutive failures are counted. Open: every
 * request is refused at once until the cooldown has passed. Half-open: exactly one trial request is let through; its
 * success closes the circuit, its failure opens it again for another cooldown.
 */
export class CircuitBreaker {
  private failures = 0;
  private openedAt: number | null = null;
  private trialInFlight = false;
  private readonly now: () => number;

  constructor(private readonly options: CircuitBreakerOptions) {
    if (!Number.isInteger(options.failureThreshold) || options.failureThreshold < 1) {
      throw new Error('failureThreshold must be a positive integer');
    }
    if (!Number.isFinite(options.cooldownMs) || options.cooldownMs < 0) {
      throw new Error('cooldownMs must be a non-negative number');
    }
    this.now = options.clock ?? Date.now;
  }

  state(): CircuitState {
    if (this.openedAt === null) return 'closed';
    return this.now() - this.openedAt >= this.options.cooldownMs ? 'half_open' : 'open';
  }

  /** True when a request may be sent now (claims the single half-open trial slot). */
  tryAcquire(): boolean {
    const state = this.state();
    if (state === 'closed') return true;
    if (state === 'open' || this.trialInFlight) return false;
    this.trialInFlight = true;
    return true;
  }

  onSuccess(): void {
    this.failures = 0;
    this.openedAt = null;
    this.trialInFlight = false;
  }

  onFailure(): void {
    if (this.trialInFlight || this.openedAt !== null) {
      this.openedAt = this.now();
      this.trialInFlight = false;
      return;
    }
    this.failures += 1;
    if (this.failures >= this.options.failureThreshold) this.openedAt = this.now();
  }

  /** A request that ended without a verdict on the provider's health (e.g. cancelled by policy). */
  release(): void {
    this.trialInFlight = false;
  }
}
