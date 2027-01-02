'use server';

import { tryReadAuthEnv } from '../../../lib/auth/env';
import { internalForwardHeaders } from '../../../lib/auth/forward.server';
import { callUnsubscribe, type UnsubscribeResult } from './_lib/api';

/** Behind the button of the page. No session is needed or read: the token is the only proof, and the API checks it. */
export async function unsubscribeAction(token: string): Promise<UnsubscribeResult> {
  const env = tryReadAuthEnv();
  if (typeof token !== 'string') return { kind: 'invalid' };
  if (!env) return { kind: 'unavailable' };
  return callUnsubscribe(env.apiBaseUrl, 'POST', token, await internalForwardHeaders(env));
}
