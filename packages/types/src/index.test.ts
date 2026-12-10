import { describe, expect, it } from 'vitest';
import { packageName } from './index.js';

describe('@plan/types', () => {
  it('exposes its package name', () => {
    expect(packageName).toBe('@plan/types');
  });
});
