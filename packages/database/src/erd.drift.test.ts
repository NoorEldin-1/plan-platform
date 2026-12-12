import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';

// docs/erd.md is generated from schema.prisma (node scripts/erd.mjs). A new table or column without a regenerated
// diagram fails here, so the documentation cannot silently fall behind the schema.
const repo = join(import.meta.dirname, '../../..');
const gen = (await import(pathToFileURL(join(repo, 'scripts/erd.mjs')).href)) as {
  renderErd(schema: string): string;
};

describe('docs/erd.md', () => {
  const schema = readFileSync(join(repo, 'packages/database/prisma/schema.prisma'), 'utf8');
  const doc = readFileSync(join(repo, 'docs/erd.md'), 'utf8').replace(/\r\n/g, '\n');

  it('is exactly what the generator produces from schema.prisma', () => {
    expect(doc).toBe(gen.renderErd(schema));
  });

  it('shows every table', () => {
    const tables = [...schema.matchAll(/^model \w+ \{[\s\S]*?^\}/gm)].map(
      (m) => /@@map\("(\w+)"\)/.exec(m[0])![1]!,
    );
    expect(tables.length).toBeGreaterThanOrEqual(52);
    for (const t of tables) expect(doc, t).toContain(`  ${t} {`);
  });
});
