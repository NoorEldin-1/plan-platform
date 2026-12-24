import 'reflect-metadata';
import { withSystem, withTenant, type Tx } from '@plan/database';
import { BUILTIN_PROCEDURES_VERSION } from '@plan/validation';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { bootOrgAccess, type OrgAccessHarness } from '../../testing/org-access-harness.js';
import { seedBuiltinProcedures } from './templates.seed.js';

// Delivery procedure (v1.2), task 2: tables, RLS and the built-in template seeding.

let h: OrgAccessHarness;
beforeAll(async () => {
  h = await bootOrgAccess(inject('infra'));
});
afterAll(async () => {
  await h?.close();
});

const TABLES = [
  'procedure_templates',
  'procedure_template_versions',
  'org_role_defaults',
  'project_roles',
  'project_stages',
  'stage_criteria',
  'stage_outputs',
  'tailoring_logs',
  'template_recommendations',
  'project_environments',
  'project_profile_items',
  'environment_credentials',
] as const;

const asOwner = <T>(
  org: { id: string; users: { owner: { id: string } } },
  fn: (tx: Tx) => Promise<T>,
) => withTenant(org.id, org.users.owner.id, fn, { db: h.db });

describe('procedure tables', () => {
  it('every table is FORCE row-level secured', async () => {
    const rows = await withSystem(
      (tx) =>
        tx.$queryRaw<{ relname: string; relrowsecurity: boolean; relforcerowsecurity: boolean }[]>`
          SELECT relname, relrowsecurity, relforcerowsecurity FROM pg_class
           WHERE relname = ANY(${[...TABLES]}::text[]) AND relkind = 'r'`,
      { db: h.systemDb },
    );
    expect(rows.map((r) => r.relname).sort()).toEqual([...TABLES].sort());
    for (const r of rows) {
      expect(r.relrowsecurity, r.relname).toBe(true);
      expect(r.relforcerowsecurity, r.relname).toBe(true);
    }
  });

  it('tenant B never sees tenant A rows in any new table', async () => {
    const A = h.fx.orgA;
    const B = h.fx.orgB;
    await asOwner(A, (tx) => seedBuiltinProcedures(tx, A.id));
    await asOwner(B, (tx) => seedBuiltinProcedures(tx, B.id));
    for (const t of TABLES) {
      const leaked = await asOwner(B, (tx) =>
        tx.$queryRawUnsafe<{ n: bigint }[]>(
          `SELECT count(*)::bigint AS n FROM "${t}" WHERE "organization_id" <> $1::uuid`,
          B.id,
        ),
      );
      expect(Number(leaked[0]?.n), t).toBe(0);
    }
    const seenByB = await asOwner(B, (tx) =>
      tx.procedureTemplate.findMany({ where: { organizationId: A.id } }),
    );
    expect(seenByB).toEqual([]);
  });

  it('a tenant cannot write a row into another tenant', async () => {
    const A = h.fx.orgA;
    const B = h.fx.orgB;
    await expect(
      asOwner(B, (tx) =>
        tx.procedureTemplate.create({
          data: { organizationId: A.id, code: 'EVIL', name: 'x', nameAr: 'x' },
        }),
      ),
    ).rejects.toThrow();
  });

  it('a published version is immutable', async () => {
    const A = h.fx.orgA;
    await expect(
      asOwner(A, async (tx) => {
        const v = await tx.procedureTemplateVersion.findFirstOrThrow({
          where: { organizationId: A.id },
        });
        await tx.procedureTemplateVersion.updateMany({
          where: { id: v.id, organizationId: A.id },
          data: { definition: {} },
        });
      }),
    ).rejects.toThrow();
  });
});

describe('built-in templates', () => {
  it('a new organization gets the five built-ins at their latest version', async () => {
    const res = await h.api
      .as(h.fx.orgA.users.owner, h.fx.orgA.id)
      .post<{ id: string }>('organizations', { name: `Procedure seed ${Date.now()}` });
    expect(res.status, res.text).toBe(201);
    const orgId = res.body.id;
    const rows = await withTenant(
      orgId,
      h.fx.orgA.users.owner.id,
      (tx) =>
        tx.procedureTemplate.findMany({
          where: { organizationId: orgId },
          orderBy: { code: 'asc' },
          select: { code: true, latestVersion: true, builtIn: true, descriptionAr: true },
        }),
      { db: h.db },
    );
    expect(rows.map(({ descriptionAr: _, ...r }) => r)).toEqual(
      ['MASTER', 'T1', 'T2', 'T3', 'T4'].map((code) => ({
        code,
        latestVersion: BUILTIN_PROCEDURES_VERSION,
        builtIn: true,
      })),
    );
    // Every built-in template has an Arabic description (shown when the UI is Arabic).
    for (const r of rows) expect(r.descriptionAr).toMatch(/[\u0600-\u06FF]/);
    const versions = await withTenant(
      orgId,
      h.fx.orgA.users.owner.id,
      (tx) =>
        tx.procedureTemplateVersion.count({
          where: { organizationId: orgId, version: BUILTIN_PROCEDURES_VERSION },
        }),
      { db: h.db },
    );
    expect(versions).toBe(5);
  });

  it('seeding again creates nothing (idempotent, also when run concurrently)', async () => {
    const A = h.fx.orgA;
    const runs = await Promise.all([
      asOwner(A, (tx) => seedBuiltinProcedures(tx, A.id)),
      asOwner(A, (tx) => seedBuiltinProcedures(tx, A.id)),
    ]);
    expect(runs).toEqual([0, 0]);
    const n = await asOwner(A, (tx) =>
      tx.procedureTemplate.count({ where: { organizationId: A.id, builtIn: true } }),
    );
    expect(n).toBe(5);
  });
});
