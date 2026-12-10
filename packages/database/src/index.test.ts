import { describe, expect, it } from 'vitest';
import { packageName } from './index.js';

describe('@plan/database', () => {
  it('exposes its package name', () => {
    expect(packageName).toBe('@plan/database');
  });
});
