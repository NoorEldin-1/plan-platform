/** Where to land after sign-in. Only same-site relative paths are honoured (no open redirect). */
export const DEFAULT_RETURN_TO = '/dashboard';

/** Paths that would bounce straight back into the auth flow. */
const LOOP_PREFIXES = ['/auth', '/login'];

export function safeReturnTo(value: unknown, fallback: string = DEFAULT_RETURN_TO): string {
  if (typeof value !== 'string' || value.length === 0 || value.length > 2048) return fallback;
  // Must be a plain absolute path: one leading slash, no protocol-relative, no backslash tricks, no control chars.
  if (!value.startsWith('/') || value.startsWith('//') || value.includes('\\')) return fallback;
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(value)) return fallback;
  let url: URL;
  try {
    url = new URL(value, 'http://return-to.invalid');
  } catch {
    return fallback;
  }
  if (url.origin !== 'http://return-to.invalid') return fallback;
  if (LOOP_PREFIXES.some((p) => url.pathname === p || url.pathname.startsWith(`${p}/`)))
    return fallback;
  return `${url.pathname}${url.search}`;
}
