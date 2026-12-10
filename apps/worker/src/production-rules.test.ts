import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

// PLAN.md 1.3.1: no mock transports / test doubles in a production process.
const walk = (dir: string): string[] =>
  readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    return statSync(p).isDirectory() ? walk(p) : [p];
  });

const shipped = walk(import.meta.dirname).filter(
  (f) =>
    f.endsWith('.ts') &&
    !/\.(test|int\.test)\.ts$/.test(f) &&
    !f.includes(`${join(import.meta.dirname, 'testing')}`),
);

describe('production rule: no test doubles in shipped worker code', () => {
  it('finds the shipped sources', () => {
    expect(shipped.length).toBeGreaterThan(8);
  });

  it.each(shipped.map((f) => [f.slice(import.meta.dirname.length + 1), f] as const))(
    '%s imports no test double',
    (_name, file) => {
      const source = readFileSync(file, 'utf8');
      expect(source).not.toMatch(/@plan\/notifications\/testing/);
      expect(source).not.toMatch(/@plan\/testing/);
      expect(source).not.toMatch(/createMemoryTransport|createInMemoryLedger/);
      expect(source).not.toMatch(/from '\.\/testing\/|from '\.\.\/testing\//);
    },
  );
});
