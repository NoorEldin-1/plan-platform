import { reactToChatMessage } from '@plan/validation';
import { describe, expect, it } from 'vitest';
import { searchTerms } from './message-tools.service.js';

describe('searchTerms', () => {
  it('matches every word from its beginning and lets no query syntax through', () => {
    expect(searchTerms('Budget  v2.3')).toBe("'budget':* & 'v2':* & '3':*");
    expect(searchTerms("a' | !b:* & (c)")).toBe("'a':* & 'b':* & 'c':*");
    expect(searchTerms('الميزانية الجديدة')).toBe("'الميزانيه':* & 'الجديده':*");
    // hamza, vowel marks and tatweel do not matter
    expect(searchTerms('الإدَارة')).toBe(searchTerms('الادارـه'));
  });
  it('has nothing to look for in punctuation', () => {
    expect(searchTerms('?! -- \'"')).toBeNull();
  });
});

describe('a reaction', () => {
  it.each(['👍', '❤️', '👍🏽', '👩‍💻', '🇪🇬', '1️⃣', '✅'])('accepts %s', (emoji) => {
    expect(reactToChatMessage.parse({ emoji })).toEqual({ emoji, on: true });
  });
  it.each(['', 'ok', '1', '👍👍', '👍 ', '<b>', '\u200d'])('refuses %j', (emoji) => {
    expect(reactToChatMessage.safeParse({ emoji }).success).toBe(false);
  });
});
