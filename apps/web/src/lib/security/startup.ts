/**
 * Production start-up guard of the web app (review I-1 / I-2). Without the forwarding set-up the API would count
 * every visitor under the web server's address (one bucket for the whole site) and the sign-in limit would never
 * apply; without Valkey the sign-in limit would not hold across replicas. Returns the problems, empty when fine.
 */
export function productionSecurityProblems(env: Record<string, string | undefined>): string[] {
  if (env.NODE_ENV !== 'production') return [];
  const problems: string[] = [];
  const secret = env.INTERNAL_PROXY_SECRET?.trim() ?? '';
  if (secret.length < 32 || /dev-only|change-me/i.test(secret)) {
    problems.push(
      'INTERNAL_PROXY_SECRET must be set (at least 32 characters, not the development value)',
    );
  }
  const hops = Number(env.TRUSTED_PROXY_HOPS?.trim() ?? '');
  if (!Number.isInteger(hops) || hops < 1 || hops > 5) {
    problems.push(
      'TRUSTED_PROXY_HOPS must be an integer from 1 to 5 (the reverse proxies in front of the web app)',
    );
  }
  if (!env.VALKEY_URL?.trim()) {
    problems.push('VALKEY_URL must be set (the sign-in rate limit is shared through Valkey)');
  }
  return problems;
}

/** Throws with every problem at once, so a deploy fails at start-up instead of running with weakened limits. */
export function assertProductionSecurity(env: Record<string, string | undefined>): void {
  const problems = productionSecurityProblems(env);
  if (problems.length > 0) {
    throw new Error(`Refusing to start in production:\n - ${problems.join('\n - ')}`);
  }
}
