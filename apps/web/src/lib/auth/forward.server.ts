import 'server-only';
import { headers } from 'next/headers';
import type { WebAuthEnv } from './env';
import { buildForwardHeaders } from './forward';

/**
 * Forwarding headers for the current request's API calls (see `buildForwardHeaders`). Outside a request
 * scope there is no visitor, hence nothing to forward.
 */
export async function internalForwardHeaders(env: WebAuthEnv): Promise<Record<string, string>> {
  try {
    return buildForwardHeaders(env, await headers());
  } catch {
    return {};
  }
}
