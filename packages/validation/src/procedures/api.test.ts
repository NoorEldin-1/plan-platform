import { describe, expect, it } from 'vitest';
import { credentialBody, linkOutput, recommendBody } from './api.js';

describe('procedure api schemas', () => {
  it('accepts only https output links', () => {
    expect(linkOutput.safeParse({ linkKind: 'url', url: 'http://x.test/a' }).success).toBe(false);
    expect(linkOutput.safeParse({ linkKind: 'url', url: 'https://x.test/a' }).success).toBe(true);
  });
  it('bounds the brief', () => {
    expect(recommendBody.safeParse({ brief: 'too short' }).success).toBe(false);
    expect(recommendBody.safeParse({ brief: 'x'.repeat(8001) }).success).toBe(false);
  });
  it('bounds credentials', () => {
    expect(credentialBody.safeParse({ label: 'a', username: 'u', secret: '' }).success).toBe(false);
  });
});
