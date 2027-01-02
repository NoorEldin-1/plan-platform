/** Template placeholders and the development values this repository ships (the same rule as scripts/deploy/lib.sh). */
const WEAK = /dev-only|change-me|</i;

/**
 * The one rule for secrets read from the environment. Production: at least `min` characters (default 32) and not a
 * template or development value. Elsewhere: any non-empty value. The message names the variable, never its value.
 */
export function requireSecret(
  name: string,
  value: string | undefined,
  opts: { production: boolean; min?: number; error?: new (message: string) => Error },
): string {
  const Failure = opts.error ?? Error;
  const secret = value?.trim() ?? '';
  if (!secret) throw new Failure(`${name} is required`);
  const min = opts.min ?? 32;
  if (opts.production && (secret.length < min || WEAK.test(secret)))
    throw new Failure(
      `${name} must be at least ${min} characters and not a development value in production`,
    );
  return secret;
}
