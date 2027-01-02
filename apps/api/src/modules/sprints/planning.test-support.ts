import { moveProject } from '../../testing/move-project.js';
import { withSystem } from '@plan/database';
import type { ActingClient } from '@plan/testing';
import { expect } from 'vitest';
import type { OrgAccessHarness, TestOrg } from '../../testing/org-access-harness.js';

/** Helpers shared by the 2.6 integration tests (sprints, risks, budget, change requests). */

export interface ErrBody {
  error: {
    code: string;
    message: string;
    details?: Record<string, unknown>;
    correlationId: string;
  };
}
export const err = (res: { body: unknown }): ErrBody['error'] => (res.body as ErrBody).error;

export const uuid0 = '00000000-0000-4000-8000-000000000000';

export interface Project {
  id: string;
  code: string;
  currency: string | null;
  members: { membershipId: string }[];
}
export interface TaskRef {
  id: string;
  code: string;
  version: number;
  status: string;
}

export function makeKit(h: () => OrgAccessHarness) {
  let seq = 0;
  const code = (): string =>
    `Q${String(++seq).padStart(3, '0')}${Math.floor(Math.random() * 9)}`.slice(0, 6);
  const org = (): TestOrg & { id: string } => h().fx.orgA as never;
  const fa = () => h().fx.orgA;
  const as = (role: string, o = h().fx.orgA): ActingClient =>
    h().api.as(o.users[role as keyof typeof o.users], o.id);

  async function expectErr(
    res: { status: number; body: unknown; text: string },
    status: number,
    errorCode: string,
  ) {
    expect(res.status, res.text).toBe(status);
    expect(err(res).code, res.text).toBe(errorCode);
    return err(res);
  }

  /** A project owned by the project manager; the employee is a contributor, the team lead a reviewer. */
  async function mkProject(over: Record<string, unknown> = {}, o = h().fx.orgA): Promise<Project> {
    const api = h().api.as(o.users.owner, o.id);
    const res = await api.post<Project>('projects', {
      title: 'Planning project',
      code: code(),
      ownerMembershipId: o.memberships.project_manager.id,
      startDate: '2026-12-14',
      targetDate: '2027-03-31',
      currency: 'EGP',
      budget: '1000.00',
      members: [
        { membershipId: o.memberships.employee.id, role: 'contributor' },
        { membershipId: o.memberships.team_lead.id, role: 'reviewer' },
      ],
      ...over,
    });
    expect(res.status, res.text).toBe(201);
    return res.body;
  }

  async function mkTask(
    projectId: string,
    over: Record<string, unknown> = {},
    api: ActingClient = as('project_manager'),
  ): Promise<TaskRef> {
    const res = await api.post<TaskRef>(`projects/${projectId}/tasks`, { title: 'Task', ...over });
    expect(res.status, res.text).toBe(201);
    return res.body;
  }

  /** Fixture-only: the task status belongs to task 2.3, so tests set it directly in the database. */
  async function setStatus(taskId: string, status: string, o = h().fx.orgA): Promise<void> {
    await withSystem(
      (tx) =>
        tx.$executeRaw`UPDATE "tasks" SET "status" = ${status}::task_status WHERE "id" = ${taskId}::uuid`,
      { db: h().systemDb, context: { orgId: o.id } },
    );
  }

  async function archive(projectId: string): Promise<void> {
    const owner = as('owner');
    for (const to of ['active', 'archived']) {
      const res = await moveProject(owner, projectId, to);
      if (res.status !== 200 && res.status !== 201) expect(res.status, res.text).toBe(409);
    }
  }

  const audit = (orgId: string, operation: string) =>
    withSystem(
      (tx) => tx.auditLog.findMany({ where: { operation }, orderBy: { createdAt: 'asc' } }),
      { db: h().systemDb, context: { orgId } },
    );
  const outbox = (orgId: string, eventType: string) =>
    withSystem((tx) => tx.outboxEvent.findMany({ where: { eventType } }), {
      db: h().systemDb,
      context: { orgId },
    });

  return { code, org, fa, as, expectErr, mkProject, mkTask, setStatus, archive, audit, outbox };
}
