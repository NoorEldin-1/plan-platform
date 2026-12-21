import 'reflect-metadata';
import { withTenant } from '@plan/database';
import { DEFAULT_ROLES, DEFAULT_ROLE_KEYS } from '@plan/permissions';
import { expectForbidden, expectUnauthorized } from '@plan/testing';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { bootOrgAccess, type OrgAccessHarness } from '../../testing/org-access-harness.js';

let h: OrgAccessHarness;
beforeAll(async () => {
  h = await bootOrgAccess(inject('infra'));
});
afterAll(async () => {
  await h?.close();
});

interface Item {
  id: string;
  operation: string;
  resourceType: string;
  resourceId: string | null;
  actorUserId: string | null;
  summary: Record<string, unknown>;
  organizationId: string;
  createdAt: string;
  outcome: string;
}
interface Page {
  items: Item[];
  nextCursor: string | null;
}

/** Writes audit rows through the runtime role (exactly what the API itself may do). */
async function seedAudit(
  orgId: string,
  actorUserId: string,
  rows: {
    operation: string;
    resourceType?: string;
    resourceId?: string | null;
    createdAt?: Date;
    outcome?: 'success' | 'failure' | 'denied';
    summary?: object;
  }[],
): Promise<void> {
  await withTenant(
    orgId,
    actorUserId,
    async (tx) => {
      for (const r of rows) {
        await tx.auditLog.create({
          data: {
            organizationId: orgId,
            actorUserId,
            operation: r.operation,
            resourceType: r.resourceType ?? 'thing',
            resourceId: r.resourceId ?? null,
            outcome: r.outcome ?? 'success',
            summary: r.summary ?? {},
            ...(r.createdAt ? { createdAt: r.createdAt } : {}),
          },
        });
      }
    },
    { db: h.db },
  );
}

const uuid = (n: number): string => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

describe('GET /audit-logs: authentication and authorization', () => {
  it('401 without a token', async () => {
    await expectUnauthorized(await h.api.anonymous(h.fx.orgA.id).get('audit-logs'));
  });

  it('400 without an organization', async () => {
    const res = await h.api.as(h.fx.orgA.users.owner, null).get('audit-logs');
    expect(res.status).toBe(400);
  });

  it('403 for every default role that does not hold audit.read; 200 for the ones that do', async () => {
    for (const key of DEFAULT_ROLE_KEYS) {
      const res = await h.api.as(h.fx.orgA.users[key], h.fx.orgA.id).get('audit-logs');
      if (DEFAULT_ROLES[key].permissions.includes('audit.read')) {
        expect(res.status, key).toBe(200);
      } else {
        expect(res.status, key).toBe(403);
        // A client account never reaches an internal route at all (task 3.11): the lockout answers first.
        expect((res.body as { error: { code: string } }).error.code).toBe(
          key === 'client' ? 'PORTAL_ONLY' : 'FORBIDDEN',
        );
      }
    }
    // the matrix says exactly one role reads audit logs by default
    expect(
      DEFAULT_ROLE_KEYS.filter((k) => DEFAULT_ROLES[k].permissions.includes('audit.read')),
    ).toEqual(['owner']);
  });

  it('403 for an owner of ANOTHER organization asking in this organization (no membership)', async () => {
    await expectForbidden(await h.api.as(h.fx.orgB.users.owner, h.fx.orgA.id).get('audit-logs'));
  });

  it('403 for a department-scoped grant of a role that carries audit.read (audit.read is organization-scoped)', async () => {
    const t = await h.freshOrg();
    const dept = await h.factories.department(t.org.id);
    const scoped = await t.addMember('owner', { scope: { type: 'department', id: dept.id } });
    await expectForbidden(await h.api.as(scoped.user, t.org.id).get('audit-logs'));
  });

  it('403 for a suspended owner', async () => {
    const t = await h.freshOrg();
    const s = await t.addMember('owner', { status: 'suspended' });
    await expectForbidden(await h.api.as(s.user, t.org.id).get('audit-logs'));
  });
});

describe('GET /audit-logs: content and tenant isolation', () => {
  it('returns the documented shape, newest first, and never rows of another organization', async () => {
    const a = await h.freshOrg('AuditA');
    const b = await h.freshOrg('AuditB');
    await seedAudit(a.org.id, a.owner.user.id, [
      {
        operation: 'a.first',
        createdAt: new Date('2026-01-01T00:00:00Z'),
        resourceId: uuid(1),
        summary: { note: 'x' },
      },
      {
        operation: 'a.second',
        createdAt: new Date('2026-01-02T00:00:00Z'),
        resourceId: uuid(2),
        outcome: 'denied',
      },
    ]);
    await seedAudit(b.org.id, b.owner.user.id, [
      { operation: 'b.secret', createdAt: new Date('2026-01-03T00:00:00Z'), resourceId: uuid(3) },
    ]);

    const res = await h.api.as(a.owner.user, a.org.id).get<Page>('audit-logs');
    expect(res.status).toBe(200);
    expect(res.body.items.map((i) => i.operation)).toEqual(['a.second', 'a.first']);
    expect(res.body.nextCursor).toBeNull();
    expect(res.body.items[0]).toEqual({
      id: expect.stringMatching(/^[0-9a-f-]{36}$/),
      operation: 'a.second',
      resourceType: 'thing',
      resourceId: uuid(2),
      resourceRevision: null,
      actorUserId: a.owner.user.id,
      actorName: a.owner.user.displayName,
      summary: {},
      organizationId: a.org.id,
      correlationId: null,
      createdAt: '2026-01-02T00:00:00.000Z',
      outcome: 'denied',
      channel: 'ui',
      clientName: null,
    });
    expect(JSON.stringify(res.body)).not.toContain('b.secret');
    expect(res.body.items.every((i) => i.organizationId === a.org.id)).toBe(true);

    const other = await h.api.as(b.owner.user, b.org.id).get<Page>('audit-logs');
    expect(other.body.items.map((i) => i.operation)).toEqual(['b.secret']);
  });

  it('names actors who are members of this organization only; a foreign or removed actor stays an id', async () => {
    const a = await h.freshOrg('NameA');
    const b = await h.freshOrg('NameB');
    // An audit row in org A whose actor is a person with no membership in A.
    await withTenant(
      a.org.id,
      a.owner.user.id,
      (tx) =>
        tx.auditLog.create({
          data: {
            organizationId: a.org.id,
            actorUserId: b.owner.user.id,
            operation: 'foreign.actor',
            resourceType: 'thing',
          },
        }),
      { db: h.db },
    );
    await seedAudit(a.org.id, a.owner.user.id, [{ operation: 'own.actor' }]);
    const res = await h.api.as(a.owner.user, a.org.id).get<Page>('audit-logs');
    const own = res.body.items.find((i) => i.operation === 'own.actor');
    const foreign = res.body.items.find((i) => i.operation === 'foreign.actor');
    expect((own as { actorName?: string }).actorName).toBe(a.owner.user.displayName);
    expect((foreign as { actorName?: string | null }).actorName).toBeNull();
    expect(foreign?.actorUserId).toBe(b.owner.user.id);
    expect(res.text).not.toContain(b.owner.user.displayName);
    expect(res.text).not.toContain(b.owner.user.email);
  });

  it('cannot be steered into another tenant through filters or a forged cursor', async () => {
    const a = await h.freshOrg('IsoA');
    const b = await h.freshOrg('IsoB');
    await seedAudit(b.org.id, b.owner.user.id, [
      { operation: 'b.only', resourceId: uuid(9), resourceType: 'b-type' },
    ]);
    const api = h.api.as(a.owner.user, a.org.id);
    const byResource = await api.get<Page>('audit-logs', { query: { resourceId: uuid(9) } });
    expect(byResource.body.items).toEqual([]);
    const byActor = await api.get<Page>('audit-logs', { query: { actorUserId: b.owner.user.id } });
    expect(byActor.body.items).toEqual([]);
    const forged = Buffer.from(
      JSON.stringify({ c: '2999-01-01T00:00:00.000Z', i: uuid(1) }),
    ).toString('base64url');
    const viaCursor = await api.get<Page>('audit-logs', { query: { cursor: forged } });
    expect(viaCursor.status).toBe(200);
    expect(viaCursor.body.items.every((i) => i.organizationId === a.org.id)).toBe(true);
    expect((await api.get('audit-logs', { query: { organizationId: b.org.id } })).status).toBe(422);
  });

  it('redacts secret-looking fields from a summary', async () => {
    const t = await h.freshOrg('Redact');
    await seedAudit(t.org.id, t.owner.user.id, [
      {
        operation: 'leak.try',
        summary: {
          via: 'invitation',
          token: 'RAW-TOKEN',
          nested: { sealedToken: 'SEALED', ok: true },
        },
      },
    ]);
    const res = await h.api
      .as(t.owner.user, t.org.id)
      .get<Page>('audit-logs', { query: { operation: 'leak.try' } });
    expect(res.text).not.toContain('RAW-TOKEN');
    expect(res.text).not.toContain('SEALED');
    expect(res.body.items[0]?.summary).toEqual({
      via: 'invitation',
      token: '[redacted]',
      nested: { sealedToken: '[redacted]', ok: true },
    });
  });
});

describe('GET /audit-logs: filters', () => {
  it('filters by operation, actorUserId, resourceType, resourceId and a from/to window', async () => {
    const t = await h.freshOrg('Filters');
    const other = await t.addMember('employee');
    await seedAudit(t.org.id, t.owner.user.id, [
      {
        operation: 'op.one',
        resourceType: 'alpha',
        resourceId: uuid(11),
        createdAt: new Date('2026-02-01T10:00:00Z'),
      },
      {
        operation: 'op.two',
        resourceType: 'beta',
        resourceId: uuid(12),
        createdAt: new Date('2026-02-02T10:00:00Z'),
      },
      {
        operation: 'op.two',
        resourceType: 'alpha',
        resourceId: uuid(11),
        createdAt: new Date('2026-02-03T10:00:00Z'),
      },
    ]);
    await seedAudit(t.org.id, other.user.id, [
      {
        operation: 'op.three',
        resourceType: 'beta',
        resourceId: uuid(13),
        createdAt: new Date('2026-02-04T10:00:00Z'),
      },
    ]);
    const api = h.api.as(t.owner.user, t.org.id);
    const ops = async (query: Record<string, string>): Promise<string[]> =>
      (await api.get<Page>('audit-logs', { query })).body.items.map((i) => i.operation);

    expect(await ops({ operation: 'op.two' })).toEqual(['op.two', 'op.two']);
    expect(await ops({ actorUserId: other.user.id })).toEqual(['op.three']);
    expect(await ops({ resourceType: 'alpha' })).toEqual(['op.two', 'op.one']);
    expect(await ops({ resourceId: uuid(11) })).toEqual(['op.two', 'op.one']);
    expect(await ops({ resourceType: 'alpha', operation: 'op.two' })).toEqual(['op.two']);
    expect(await ops({ from: '2026-02-02T00:00:00Z', to: '2026-02-03T23:59:59Z' })).toEqual([
      'op.two',
      'op.two',
    ]);
    expect(await ops({ from: '2026-02-04T10:00:00Z' })).toEqual(['op.three']); // inclusive
    expect(await ops({ to: '2026-02-01T10:00:00Z' })).toEqual(['op.one']); // inclusive
    expect(await ops({ operation: 'nothing' })).toEqual([]);
  });

  it.each([
    ['limit=0', { limit: '0' }],
    ['limit=201', { limit: '201' }],
    ['limit=abc', { limit: 'abc' }],
    ['actorUserId=nope', { actorUserId: 'nope' }],
    ['resourceId=nope', { resourceId: 'nope' }],
    ['from=garbage', { from: 'garbage' }],
    ['from after to', { from: '2026-03-01T00:00:00Z', to: '2026-01-01T00:00:00Z' }],
    ['unknown parameter', { orderBy: 'x' }],
  ])('422 for invalid query (%s)', async (_name, query) => {
    const res = await h.api.as(h.fx.orgA.users.owner, h.fx.orgA.id).get('audit-logs', { query });
    expect(res.status).toBe(422);
    expect((res.body as { error: { code: string } }).error.code).toBe('VALIDATION_FAILED');
  });

  it('400 for a malformed cursor', async () => {
    const res = await h.api
      .as(h.fx.orgA.users.owner, h.fx.orgA.id)
      .get('audit-logs', { query: { cursor: 'garbage' } });
    expect(res.status).toBe(400);
    expect((res.body as { error: { code: string } }).error.code).toBe('INVALID_CURSOR');
  });
});

describe('GET /audit-logs: cursor pagination', () => {
  it('walks every row exactly once, even when many rows share a timestamp, and stays stable while new rows arrive', async () => {
    const t = await h.freshOrg('Paging');
    const same = new Date('2026-05-05T05:05:05Z');
    const rows = Array.from({ length: 23 }, (_v, i) => ({
      operation: 'page.row',
      resourceId: uuid(100 + i),
      createdAt: i < 15 ? same : new Date(same.getTime() + i * 1000),
    }));
    await seedAudit(t.org.id, t.owner.user.id, rows);
    const api = h.api.as(t.owner.user, t.org.id);

    const seen: string[] = [];
    let cursor: string | null | undefined;
    let pages = 0;
    do {
      const res = await api.get<Page>('audit-logs', {
        query: { limit: 5, operation: 'page.row', ...(cursor ? { cursor } : {}) },
      });
      expect(res.status).toBe(200);
      expect(res.body.items.length).toBeLessThanOrEqual(5);
      seen.push(...res.body.items.map((i) => i.id));
      cursor = res.body.nextCursor;
      pages += 1;
      if (pages === 2) {
        // a NEWER row appended mid-walk must not shift or duplicate older pages
        await seedAudit(t.org.id, t.owner.user.id, [
          { operation: 'page.row', resourceId: uuid(999) },
        ]);
      }
    } while (cursor && pages < 20);

    expect(pages).toBe(5);
    expect(new Set(seen).size).toBe(seen.length);
    expect(seen).toHaveLength(23);

    const all = await api.get<Page>('audit-logs', { query: { limit: 200, operation: 'page.row' } });
    expect(all.body.items).toHaveLength(24);
    const order = all.body.items.map((i) => `${i.createdAt}|${i.id}`);
    expect(order).toEqual([...order].sort().reverse());
  });

  it('returns a null cursor exactly when the last page is full', async () => {
    const t = await h.freshOrg('Exact');
    await seedAudit(t.org.id, t.owner.user.id, [{ operation: 'e.1' }, { operation: 'e.2' }]);
    const res = await h.api
      .as(t.owner.user, t.org.id)
      .get<Page>('audit-logs', { query: { limit: 2 } });
    expect(res.body.items).toHaveLength(2);
    expect(res.body.nextCursor).toBeNull();
    const first = await h.api
      .as(t.owner.user, t.org.id)
      .get<Page>('audit-logs', { query: { limit: 1 } });
    expect(first.body.nextCursor).toEqual(expect.any(String));
  });
});
