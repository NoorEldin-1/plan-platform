import 'reflect-metadata';
import { DEFAULT_ROLES, type Grant, type Principal } from '@plan/permissions';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Actor } from '../organizations/actor.js';
import { DashboardsService } from './dashboards.service.js';

/**
 * Wiring of the executive dashboard cache inside the service (the Map class has its own test): the key must be built
 * from what the caller may see, the organization must separate entries, and an audited write must invalidate.
 */

const ORG_A = '00000000-0000-4000-8000-00000000000a';
const ORG_B = '00000000-0000-4000-8000-00000000000b';
const P1 = '10000000-0000-4000-8000-000000000001';
const P2 = '10000000-0000-4000-8000-000000000002';
const OWNER_P1 = 'f0000000-0000-4000-8000-000000000001';

const project = (id: string, organizationId: string) => ({
  id,
  code: id.slice(-1),
  title: `Project ${id.slice(-1)}`,
  titleAr: null,
  status: 'active',
  targetDate: new Date('2027-01-01T00:00:00Z'),
  workspaceId: null,
  departmentId: null,
  ownerMembershipId: OWNER_P1,
  visibility: 'members' as const,
  organizationId,
  members: [],
});

const actor = (organizationId: string, membershipId: string, grants: Grant[]): Actor => {
  const principal: Principal = {
    userId: `u-${membershipId}`,
    organizationId,
    membershipId,
    status: 'active',
    membershipType: 'internal',
    grants,
  };
  return { userId: principal.userId, organizationId, membershipId, principal };
};

const orgGrant = (org: string, role: Grant['role']): Grant => ({
  role,
  scopeType: 'org',
  scopeId: org,
});
const projectGrant = (id: string, role: Grant['role']): Grant => ({
  role,
  scopeType: 'project',
  scopeId: id,
});

/** Same permissions as `read`, plus approvals: visibility is identical, only the approval.read flag differs. */
const READ_ONLY = {
  key: 'reader',
  permissions: ['project.read', 'report.read', 'task.read'],
} as const;
const READ_APPROVALS = {
  key: 'reader_approvals',
  permissions: ['project.read', 'report.read', 'task.read', 'approval.read'],
} as const;

describe('DashboardsService executive cache wiring', () => {
  let version: string;
  let computed: number;
  let service: DashboardsService;

  beforeEach(() => {
    version = 'v1';
    computed = 0;
    const tx = {
      organization: { findUniqueOrThrow: async () => ({ timeZone: 'UTC' }) },
      project: {
        // The database (RLS) only returns the caller's own organization; the fake does the same.
        findMany: async ({ where }: { where: { organizationId: string } }) =>
          [project(P1, where.organizationId), project(P2, where.organizationId)] as unknown[],
      },
      auditLog: {
        findFirst: async () => ({ id: version, createdAt: new Date('2026-12-14T00:00:00Z') }),
      },
    };
    const projects = { run: async (_a: Actor, fn: (t: unknown) => unknown) => fn(tx) };
    service = new DashboardsService(
      projects as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    );
    vi.spyOn(
      service as unknown as { computeExecutive: (...a: unknown[]) => Promise<unknown> },
      'computeExecutive',
    ).mockImplementation(async (_tx, a, c) => {
      computed += 1;
      const ctx = c as { projects: { id: string }[] };
      return {
        marker: `${(a as Actor).organizationId}|${ctx.projects.map((p) => p.id).join(',')}|${computed}`,
      };
    });
  });

  const run = async (a: Actor): Promise<string> =>
    ((await service.executive(a, {} as never)) as unknown as { marker: string }).marker;

  it('shares an entry only between callers who see exactly the same projects and flags', async () => {
    const owner = actor(ORG_A, 'm1', [orgGrant(ORG_A, DEFAULT_ROLES.owner)]);
    const sameViewOtherOwner = actor(ORG_A, 'm2', [orgGrant(ORG_A, DEFAULT_ROLES.owner)]);
    const first = await run(owner);
    expect(await run(sameViewOtherOwner)).toBe(first);
    expect(computed).toBe(1);
  });

  it('never serves a caller who sees fewer projects the result of one who sees more', async () => {
    const all = actor(ORG_A, 'm1', [orgGrant(ORG_A, DEFAULT_ROLES.owner)]);
    const onlyP1 = actor(ORG_A, 'm2', [projectGrant(P1, DEFAULT_ROLES.project_manager)]);
    const full = await run(all);
    const narrow = await run(onlyP1);
    expect(full).toContain(`${P1},${P2}`);
    expect(narrow).toContain(`|${P1}|`);
    expect(narrow).not.toContain(P2);
    expect(computed).toBe(2);
    // and the narrow caller keeps getting its own entry, not the wide one
    expect(await run(onlyP1)).toBe(narrow);
    expect(await run(all)).toBe(full);
    expect(computed).toBe(2);
  });

  it('separates callers whose visibility is equal but whose approval.read differs', async () => {
    const withoutApprovals = actor(ORG_A, 'm1', [orgGrant(ORG_A, READ_ONLY)]);
    const withApprovals = actor(ORG_A, 'm2', [orgGrant(ORG_A, READ_APPROVALS)]);
    await run(withoutApprovals);
    await run(withApprovals);
    expect(computed).toBe(2);
    await run(withoutApprovals);
    await run(withApprovals);
    expect(computed).toBe(2);
  });

  it('never serves one organization the entry of another, for an identical view', async () => {
    const a = actor(ORG_A, 'm1', [orgGrant(ORG_A, DEFAULT_ROLES.owner)]);
    const b = actor(ORG_B, 'm1', [orgGrant(ORG_B, DEFAULT_ROLES.owner)]);
    const resultA = await run(a);
    const resultB = await run(b);
    expect(resultA).toContain(ORG_A);
    expect(resultB).toContain(ORG_B);
    expect(computed).toBe(2);
  });

  it('recomputes after an audited write (data version changed) and not before', async () => {
    const a = actor(ORG_A, 'm1', [orgGrant(ORG_A, DEFAULT_ROLES.owner)]);
    const before = await run(a);
    expect(await run(a)).toBe(before);
    expect(computed).toBe(1);
    version = 'v2';
    const after = await run(a);
    expect(after).not.toBe(before);
    expect(computed).toBe(2);
  });

  it('lets a revoked caller see nothing of a previous entry: authorization runs before the lookup', async () => {
    const a = actor(ORG_A, 'm1', [orgGrant(ORG_A, DEFAULT_ROLES.owner)]);
    await run(a);
    const revoked = actor(ORG_A, 'm1', []);
    const result = await run(revoked);
    expect(result).not.toContain(P1);
    expect(result).not.toContain(P2);
  });
});
