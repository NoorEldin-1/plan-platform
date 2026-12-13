export const REDACTED = '[REDACTED]';

/** Key names whose values never reach a log line or an alert (spec p.16). Matched case-insensitively. */
const SENSITIVE_KEY =
  /(authorization|cookie|password|passwd|secret|token|api[-_]?key|private[-_]?key|credential|signature)/i;

/** Personal contact data (spec p.16: redact logs). Address-like values under other keys are caught by redactText. */
const PII_KEY = /^(e-?mail|phone|mobile)$/i;

/** Names that look sensitive but carry only an identifier or a count. */

const SAFE_KEY = /^(tokenId|token_id|tokenCount|tokensUsed|tokens|inputTokens|outputTokens)$/;

/** pino `redact` paths: a second, structural layer on top of {@link redactValue}. */
export const REDACT_PATHS: readonly string[] = [
  'authorization',
  'cookie',
  'password',
  'token',
  'accessToken',
  'refreshToken',
  'secret',
  'clientSecret',
  'apiKey',
  'headers.authorization',
  'headers.cookie',
  'headers["set-cookie"]',
  'req.headers.authorization',
  'req.headers.cookie',
  'res.headers["set-cookie"]',
  '*.authorization',
  '*.cookie',
  '*.password',
  '*.token',
  '*.accessToken',
  '*.refreshToken',
  '*.secret',
  '*.clientSecret',
  '*.apiKey',
];

const MAX_DEPTH = 8;

/** Deep copy with the value of every sensitive key replaced. Never mutates its input; cycles are cut. */
export function redactValue(value: unknown, depth = 0, seen = new WeakSet<object>()): unknown {
  if (typeof value === 'string') return redactText(value);
  if (value === null || typeof value !== 'object') return value;
  if (value instanceof Date) return value;
  if (seen.has(value)) return '[Circular]';
  if (depth >= MAX_DEPTH) return '[Truncated]';
  seen.add(value);
  if (Array.isArray(value)) return value.map((item) => redactValue(item, depth + 1, seen));
  if (value instanceof Error) {
    return { name: value.name, message: redactText(value.message) };
  }
  const out: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value)) {
    out[key] =
      (SENSITIVE_KEY.test(key) && !SAFE_KEY.test(key)) || PII_KEY.test(key)
        ? REDACTED
        : redactValue(item, depth + 1, seen);
  }
  return out;
}

/** Bearer/Basic credentials, JWTs, token query params and e-mail addresses inside free text (messages, errors). */
export function redactText(text: string): string {
  // The e-mail rule only runs when there is an '@', and its atoms are length-bounded and left-anchored, so a long
  // unbroken run (base64, hex, paths) cannot make the scan quadratic.
  const mailed = text.includes('@')
    ? text.replace(
        /(?<![A-Za-z0-9._%+-])[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9-]{1,63}(?:\.[A-Za-z0-9-]{1,63}){0,8}\.[A-Za-z]{2,24}/g,
        REDACTED,
      )
    : text;
  return mailed
    .replace(/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]+/gi, `$1 ${REDACTED}`)
    .replace(/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]*/g, REDACTED)
    .replace(
      /([?&](?:access_token|refresh_token|token|api_key|apikey|secret)=)[^&\s]+/gi,
      `$1${REDACTED}`,
    );
}
