import { describe, expect, it } from 'vitest';
import { defaultLocale, dirOf, intlLocaleOf, isLocale, locales } from './config';

describe('i18n config', () => {
  it('supports en and ar with en default', () => {
    expect(locales).toEqual(['en', 'ar']);
    expect(defaultLocale).toBe('en');
  });
  it('validates locales', () => {
    expect(isLocale('ar')).toBe(true);
    expect(isLocale('fr')).toBe(false);
    expect(isLocale(undefined)).toBe(false);
  });
  it('ar is rtl, en is ltr', () => {
    expect(dirOf('ar')).toBe('rtl');
    expect(dirOf('en')).toBe('ltr');
  });
  it('maps to Intl locales like the reference', () => {
    expect(intlLocaleOf('ar')).toBe('ar-EG');
    expect(intlLocaleOf('en')).toBe('en-US');
  });
});
