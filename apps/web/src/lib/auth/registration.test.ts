import { describe, expect, it } from 'vitest';
import { isRegistrationEnabled } from './registration';

describe('isRegistrationEnabled', () => {
  it('is off unless explicitly enabled', () => {
    expect(isRegistrationEnabled({})).toBe(false);
    expect(isRegistrationEnabled({ AUTH_REGISTRATION_ENABLED: '' })).toBe(false);
    expect(isRegistrationEnabled({ AUTH_REGISTRATION_ENABLED: 'false' })).toBe(false);
    expect(isRegistrationEnabled({ AUTH_REGISTRATION_ENABLED: 'yes please' })).toBe(false);
  });
  it('accepts true and 1, ignoring case and spaces', () => {
    expect(isRegistrationEnabled({ AUTH_REGISTRATION_ENABLED: 'true' })).toBe(true);
    expect(isRegistrationEnabled({ AUTH_REGISTRATION_ENABLED: ' TRUE ' })).toBe(true);
    expect(isRegistrationEnabled({ AUTH_REGISTRATION_ENABLED: '1' })).toBe(true);
  });
});
