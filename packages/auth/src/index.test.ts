import { describe, expect, it } from 'vitest';
import { packageName } from './index.js';

describe('@plan/auth', () => {
  it('exposes its package name', () => {
    expect(packageName).toBe('@plan/auth');
  });
});
