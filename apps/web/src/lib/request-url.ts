import { headers } from 'next/headers';

/** Set by the proxy for every request (never taken from the visitor). */
export const REQUEST_URL_HEADER = 'x-request-url';

/** The address being rendered, for a layout that needs more than its own part of it. */
export async function requestUrl(): Promise<URL> {
  return new URL((await headers()).get(REQUEST_URL_HEADER) ?? '/', 'http://localhost');
}
