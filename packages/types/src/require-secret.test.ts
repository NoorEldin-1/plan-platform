import { describe, expect, it } from 'vitest';
import { requireSecret } from './index.js';

const STRONG = '0123456789abcdef0123456789abcdef';

describe('requireSecret', () => {
  it('always needs a value', () => {
    for (const value of [undefined, '', '   '])
      expect(() => requireSecret('KEY', value, { production: false })).toThrow('KEY is required');
  });

  it('takes any value outside production, trimmed', () => {
    expect(requireSecret('KEY', ' short ', { production: false })).toBe('short');
  });

  it('refuses short, template and development values in production, without repeating them', () => {
    const weak = [
      STRONG.slice(1),
      `dev-only-${STRONG}`,
      `${STRONG}-CHANGE-ME`,
      `<openssl rand -hex 32>${STRONG}`,
    ];
    for (const value of weak) {
      expect(() => requireSecret('KEY', value, { production: true })).toThrow(/^KEY must be/);
      expect(() => requireSecret('KEY', value, { production: true })).not.toThrow(value);
    }
    expect(requireSecret('KEY', STRONG, { production: true })).toBe(STRONG);
  });

  it('throws the error class of the caller', () => {
    class ConfigError extends Error {}
    expect(() => requireSecret('KEY', '', { production: true, error: ConfigError })).toThrow(
      ConfigError,
    );
  });
});
