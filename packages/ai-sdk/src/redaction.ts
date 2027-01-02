import type { RedactionPattern, RedactionRules } from './types.js';

/**
 * Redaction applied to every text BEFORE it leaves for a model provider: e-mail addresses, phone numbers, secrets
 * and tokens, plus the tenant's own patterns. Replacements are typed placeholders so the model keeps the meaning
 * ("[EMAIL]") without the value.
 */

export const MAX_CUSTOM_PATTERNS = 20;
export const MAX_PATTERN_LENGTH = 200;

const SECRET_KEY = 'api[_-]?key|secret|password|passwd|token';

// A JSON value under a secret key, spaces included, also inside JSON that is itself a JSON string (\\"secret\\":...).
// The key stays so the model still sees what was there. A value cut off at the end of the text counts too. The
// alternatives of each group start with different characters, so these run in linear time.
const QUOTED_SECRETS: readonly RegExp[] = [
  new RegExp(String.raw`("[\w-]{0,40}(?:${SECRET_KEY})"\s*:\s*")(?:[^"\\]|\\.)+("|\\?$)`, 'gi'),
  new RegExp(
    String.raw`(\\"[\w-]{0,40}(?:${SECRET_KEY})\\"\s*:\s*\\")(?:[^"\\]|\\\\(?:\\["\\]|[^"\\]))+(\\"|\\{0,3}$)`,
    'gi',
  ),
];

const TOKEN_PATTERNS: readonly RegExp[] = [
  // Authorization headers / bearer tokens.
  /\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/g,
  // JSON Web Tokens.
  /\beyJ[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}/g,
  // Well-known API key shapes (OpenAI / Stripe style, GitHub, Slack, AWS access keys, Google API keys).
  /\b(?:sk|pk|rk)[-_](?:live[-_]|test[-_]|proj[-_])?[A-Za-z0-9_-]{16,}/g,
  /\bgh[pousr]_[A-Za-z0-9]{20,}/g,
  /\bxox[abprs]-[A-Za-z0-9-]{10,}/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
  /\bAIza[0-9A-Za-z_-]{35}\b/g,
  // key=value / "password": "..." style secrets.
  /\b(?:api[_-]?key|secret|password|passwd|token|access[_-]?token|client[_-]?secret)\b\s*(?:["']\s*)?[:=]\s*["']?(?!\[SECRET\])[^\s"',;]{6,}/gi,
];

// Long opaque strings mixing letters and digits (hex >= 32, base64url >= 40). Matched as whole runs (linear time) and
// checked for the letter + digit mix in code, so a long run of one character class cannot backtrack.
const OPAQUE_RUN = /(?<![A-Za-z0-9_-])[A-Za-z0-9_-]{32,}(?![A-Za-z0-9_-])/g;
const isOpaqueSecret = (run: string): boolean => {
  const mixed = /[A-Za-z]/.test(run) && /\d/.test(run);
  return mixed && (/^[A-Fa-f0-9]+$/.test(run) || run.length >= 40);
};

const EMAIL =
  /(?<![A-Za-z0-9._%+-])[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/g;
// A run of digits (Latin or Arabic-Indic) with common separators; counted as a phone when it has 9-15 digits.
const PHONE_CANDIDATE =
  /(?<![\w٠-٩+(])[+(]{0,2}[\d٠-٩](?:[\d٠-٩]|[\s().-]{1,3}(?=[\d٠-٩(])){7,22}(?![\w٠-٩])/;

// Ids first: one that begins with digits only would lose its beginning as a "phone", and the model the record it names.
const UUID = /(?<![\w-])[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}(?![\w-])/;
const PHONE_OR_ID = new RegExp(`${UUID.source}|${PHONE_CANDIDATE.source}`, 'gi');

const countDigits = (s: string): number => (s.match(/[\d٠-٩]/g) ?? []).length;

export class InvalidRedactionPatternError extends Error {
  readonly pattern: string;
  constructor(pattern: string, reason: string) {
    super(`Invalid redaction pattern: ${reason}`);
    this.name = 'InvalidRedactionPatternError';
    this.pattern = pattern;
  }
}

// A group that itself ends in a quantifier and is quantified again: the classic catastrophic-backtracking shape.
const NESTED_QUANTIFIER = /\((?:[^()\\]|\\.)*[+*}]\)[+*{?]/;
const BACKREFERENCE = /\\[1-9]|\\k</;

/** Validates and compiles one custom pattern (bounded, no nested quantifiers or backreferences, never matches ''). */
export function compileCustomPattern(p: RedactionPattern): RegExp {
  const source = p.pattern;
  if (source.length === 0 || source.length > MAX_PATTERN_LENGTH) {
    throw new InvalidRedactionPatternError(source, `must be 1 to ${MAX_PATTERN_LENGTH} characters`);
  }
  if (NESTED_QUANTIFIER.test(source)) {
    throw new InvalidRedactionPatternError(source, 'nested quantifiers are not allowed');
  }
  if (BACKREFERENCE.test(source)) {
    throw new InvalidRedactionPatternError(source, 'backreferences are not allowed');
  }
  let re: RegExp;
  try {
    re = new RegExp(source, 'gu');
  } catch {
    throw new InvalidRedactionPatternError(source, 'not a valid regular expression');
  }
  if (new RegExp(`^(?:${source})$`, 'u').test('')) {
    throw new InvalidRedactionPatternError(source, 'must not match an empty string');
  }
  return re;
}

export interface RedactionResult {
  text: string;
  count: number;
}

/** A reusable redactor for one rule set (custom patterns are compiled once). */
export class Redactor {
  private readonly custom: { name: string; re: RegExp }[];

  constructor(private readonly rules: RedactionRules) {
    if (rules.customPatterns.length > MAX_CUSTOM_PATTERNS) {
      throw new InvalidRedactionPatternError('', `at most ${MAX_CUSTOM_PATTERNS} custom patterns`);
    }
    this.custom = rules.customPatterns.map((p) => ({ name: p.name, re: compileCustomPattern(p) }));
  }

  redact(input: string): RedactionResult {
    let text = input;
    let count = 0;
    const apply = (re: RegExp, replace: (match: string) => string | null): void => {
      re.lastIndex = 0;
      text = text.replace(re, (match: string) => {
        const out = replace(match);
        if (out === null) return match;
        count += 1;
        return out;
      });
    };
    if (this.rules.tokens) {
      for (const re of QUOTED_SECRETS)
        text = text.replace(re, (_match, open: string, close: string) => {
          count += 1;
          return `${open}[SECRET]${close}`;
        });
      for (const re of TOKEN_PATTERNS) apply(re, () => '[SECRET]');
      apply(OPAQUE_RUN, (m) => (isOpaqueSecret(m) ? '[SECRET]' : null));
    }
    if (this.rules.emails) apply(EMAIL, () => '[EMAIL]');
    if (this.rules.phones) {
      apply(PHONE_OR_ID, (m) => {
        if (UUID.test(m)) return null;
        const digits = countDigits(m);
        return digits >= 9 && digits <= 15 ? '[PHONE]' : null;
      });
    }
    for (const c of this.custom) {
      const label = c.name.replace(/[^A-Za-z0-9_]/g, '_').toUpperCase() || 'REDACTED';
      apply(c.re, () => `[${label}]`);
    }
    return { text, count };
  }
}

/** One-shot helper. */
export function redact(input: string, rules: RedactionRules): RedactionResult {
  return new Redactor(rules).redact(input);
}
