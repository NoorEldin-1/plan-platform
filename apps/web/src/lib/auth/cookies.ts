/** Minimal cookie-jar abstraction so the same logic runs in route handlers, the proxy and unit tests. */

export interface CookieOptions {
  httpOnly: boolean;
  secure: boolean;
  sameSite: 'lax' | 'strict';
  path: string;
  /** Seconds. */
  maxAge?: number;
}

export interface CookieJar {
  get(name: string): string | undefined;
  set(name: string, value: string, options: CookieOptions): void;
  /** Expires the cookie. `path` and `secure` must repeat the original attributes (browsers enforce this for `__Host-`/`__Secure-`). */
  delete(name: string, options: Pick<CookieOptions, 'path' | 'secure'>): void;
}

/**
 * Browsers cap a cookie at ~4096 bytes including its name and attributes. Sealed sessions
 * (access + refresh + id token) are larger than that, so they are split into chunks.
 */
export const CHUNK_SIZE = 3600;
export const MAX_CHUNKS = 6;

/** Writes `value` into `<name>.0`, `<name>.1`, ... and removes leftovers from a previous, longer value. */
export function setChunked(
  jar: CookieJar,
  name: string,
  value: string,
  options: CookieOptions,
): void {
  const chunks: string[] = [];
  for (let i = 0; i < value.length; i += CHUNK_SIZE) chunks.push(value.slice(i, i + CHUNK_SIZE));
  if (chunks.length > MAX_CHUNKS) throw new Error('Session cookie would exceed the supported size');
  chunks.forEach((chunk, i) => jar.set(`${name}.${i}`, chunk, options));
  for (let i = chunks.length; i < MAX_CHUNKS; i++) jar.delete(`${name}.${i}`, options);
}

/** Reads consecutive chunks; returns undefined when the first one is missing. */
export function getChunked(jar: CookieJar, name: string): string | undefined {
  let out = '';
  for (let i = 0; i < MAX_CHUNKS; i++) {
    const part = jar.get(`${name}.${i}`);
    if (part === undefined) break;
    out += part;
  }
  return out === '' ? undefined : out;
}

export function deleteChunked(
  jar: CookieJar,
  name: string,
  options: Pick<CookieOptions, 'path' | 'secure'>,
): void {
  for (let i = 0; i < MAX_CHUNKS; i++) jar.delete(`${name}.${i}`, options);
}
