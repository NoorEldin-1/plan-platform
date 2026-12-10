import { describe, expect, it } from 'vitest';
import {
  crossTenantMatrix,
  expectForbidden,
  expectNoCrossTenantRead,
  expectNotFound,
  type MatrixActor,
  type MatrixResource,
} from './assertions.js';
import type { UserHandle } from './factories.js';

const json = (status: number, body: unknown): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

describe('status assertions', () => {
  it('pass on the right status and fail otherwise', async () => {
    await expectForbidden(json(403, {}));
    await expectNotFound(json(404, {}));
    await expect(expectForbidden(json(200, { secret: 1 }))).rejects.toThrow();
    await expect(expectNotFound(json(403, {}))).rejects.toThrow();
  });
});

describe('expectNoCrossTenantRead', () => {
  it('accepts empty results and 403/404 responses', async () => {
    await expectNoCrossTenantRead(async () => null);
    await expectNoCrossTenantRead(async () => []);
    await expectNoCrossTenantRead(async () => ({ items: [] }));
    await expectNoCrossTenantRead(async () => json(404, { error: 'not_found' }));
    await expectNoCrossTenantRead(async () => json(403, {}));
    await expectNoCrossTenantRead(async () => json(200, { data: [] }));
  });

  it('rejects leaked data', async () => {
    await expect(expectNoCrossTenantRead(async () => [{ id: 1 }])).rejects.toThrow(/leaked/);
    await expect(expectNoCrossTenantRead(async () => ({ id: 1 }))).rejects.toThrow(/leaked/);
    await expect(expectNoCrossTenantRead(async () => json(200, { id: 'x' }))).rejects.toThrow(
      /leaked/,
    );
  });

  it('does not swallow thrown errors', async () => {
    await expect(
      expectNoCrossTenantRead(async () => {
        throw new Error('boom');
      }),
    ).rejects.toThrow('boom');
  });
});

describe('crossTenantMatrix', () => {
  const u = (id: string) => ({ id, sub: id, email: `${id}@x.test` }) as UserHandle;
  const actors: MatrixActor[] = [
    { name: 'A owner', user: u('a'), orgId: 'orgA' },
    { name: 'B owner', user: u('b'), orgId: 'orgB' },
  ];
  const resources: MatrixResource[] = [
    { name: 'project A', orgId: 'orgA', path: '/projects/1' },
    { name: 'project B', orgId: 'orgB', path: '/projects/2', method: 'DELETE' },
  ];

  it('yields two cases per foreign actor/resource pair and skips own-org pairs', () => {
    const cases = [...crossTenantMatrix(resources, actors)];
    expect(cases).toHaveLength(4);
    expect(cases.map((c) => [c.actor.name, c.resource.name, c.kind, c.expected])).toEqual([
      ['B owner', 'project A', 'own-org-header', 'not_found'],
      ['B owner', 'project A', 'foreign-org-header', 'forbidden'],
      ['A owner', 'project B', 'own-org-header', 'not_found'],
      ['A owner', 'project B', 'foreign-org-header', 'forbidden'],
    ]);
    expect(cases[1]?.orgHeader).toBe('orgA');
  });
});
