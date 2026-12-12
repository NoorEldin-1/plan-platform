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

async function seed(
  orgId: string,
  actorUserId: string,
  rows: { operation: string; summary?: object; createdAt?: Date }[],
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
            resourceType: 'thing',
            outcome: 'success',
            summary: r.summary ?? {},
            ...(r.createdAt ? { createdAt: r.createdAt } : {}),
          },
        });
      }
    },
    { db: h.db },
  );
}

interface Page {
  items: { operation: string; summary: Record<string, unknown> }[];
}

describe('GET /audit-logs/export: authorization', () => {
  it('401 without a token', async () => {
    await expectUnauthorized(await h.api.anonymous(h.fx.orgA.id).get('audit-logs/export'));
  });

  it('only roles holding audit.export may export; everyone else is 403', async () => {
    for (const key of DEFAULT_ROLE_KEYS) {
      const res = await h.api.as(h.fx.orgA.users[key], h.fx.orgA.id).get('audit-logs/export');
      if (DEFAULT_ROLES[key].permissions.includes('audit.export')) {
        expect(res.status, key).toBe(200);
      } else {
        expect(res.status, key).toBe(403);
      }
    }
  });

  it('403 for another organization owner and for a department-scoped grant', async () => {
    await expectForbidden(
      await h.api.as(h.fx.orgB.users.owner, h.fx.orgA.id).get('audit-logs/export'),
    );
    const t = await h.freshOrg();
    const dept = await h.factories.department(t.org.id);
    const scoped = await t.addMember('owner', { scope: { type: 'department', id: dept.id } });
    await expectForbidden(await h.api.as(scoped.user, t.org.id).get('audit-logs/export'));
  });

  it('422 for unknown or malformed filters', async () => {
    const t = await h.freshOrg();
    const api = h.api.as(t.owner.user, t.org.id);
    expect((await api.get('audit-logs/export', { query: { nope: '1' } })).status).toBe(422);
    expect((await api.get('audit-logs/export', { query: { actorUserId: 'x' } })).status).toBe(422);
  });
});

describe('GET /audit-logs/export: content', () => {
  it('returns a CSV attachment with a header, only this tenant, filters applied', async () => {
    const a = await h.freshOrg('ExpA');
    const b = await h.freshOrg('ExpB');
    await seed(a.org.id, a.owner.user.id, [
      { operation: 'a.keep', createdAt: new Date('2026-02-01T00:00:00Z') },
      { operation: 'a.other', createdAt: new Date('2026-02-02T00:00:00Z') },
    ]);
    await seed(b.org.id, b.owner.user.id, [{ operation: 'b.secret' }]);

    const res = await h.api
      .as(a.owner.user, a.org.id)
      .get('audit-logs/export', { query: { operation: 'a.keep' } });
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('text/csv');
    expect(res.headers.get('content-disposition')).toMatch(/^attachment; filename="audit-log-/);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(res.headers.get('x-export-truncated')).toBe('false');
    const lines = res.text.trimEnd().split('\r\n');
    expect(lines[0]).toBe(
      'id,created_at,operation,outcome,actor_user_id,resource_type,resource_id,resource_revision,correlation_id,summary',
    );
    expect(lines).toHaveLength(2);
    expect(lines[1]).toContain('a.keep');
    expect(res.text).not.toContain('b.secret');
    expect(res.text).not.toContain('a.other');
  });

  it('neutralises formula injection in operation/resource fields and redacts secrets in the summary', async () => {
    const t = await h.freshOrg('ExpInj');
    await seed(t.org.id, t.owner.user.id, [
      { operation: '=HYPERLINK("http://evil")', summary: { password: 'hunter2', note: '+1' } },
    ]);
    const res = await h.api
      .as(t.owner.user, t.org.id)
      .get('audit-logs/export', { query: { operation: '=HYPERLINK("http://evil")' } });
    expect(res.status).toBe(200);
    const row = res.text.trimEnd().split('\r\n')[1] ?? '';
    expect(row).toContain(`"'=HYPERLINK(""http://evil"")"`);
    expect(res.text).not.toContain('hunter2');
    expect(res.text).toContain('[redacted]');
  });

  it('is itself audited, before data is returned, with the filters used', async () => {
    const t = await h.freshOrg('ExpSelf');
    const api = h.api.as(t.owner.user, t.org.id);
    const res = await api.get('audit-logs/export', { query: { resourceType: 'thing' } });
    expect(res.status).toBe(200);
    const log = await api.get<Page>('audit-logs', { query: { operation: 'audit.export' } });
    expect(log.body.items).toHaveLength(1);
    expect(log.body.items[0]?.summary).toMatchObject({
      format: 'csv',
      truncated: false,
      filters: { resourceType: 'thing' },
    });
  });

  it('streams more rows than one batch and keeps newest-first order', async () => {
    const t = await h.freshOrg('ExpMany');
    const base = Date.parse('2026-03-01T00:00:00Z');
    await seed(
      t.org.id,
      t.owner.user.id,
      Array.from({ length: 520 }, (_, i) => ({
        operation: 'bulk.row',
        createdAt: new Date(base + i * 1000),
      })),
    );
    const res = await h.api
      .as(t.owner.user, t.org.id)
      .get('audit-logs/export', { query: { operation: 'bulk.row' } });
    const lines = res.text.trimEnd().split('\r\n');
    expect(lines).toHaveLength(521);
    const times = lines.slice(1).map((l) => l.split(',')[1] ?? '');
    expect(times).toEqual([...times].sort().reverse());
    expect(new Set(lines.slice(1).map((l) => l.split(',')[0])).size).toBe(520);
  });
});
