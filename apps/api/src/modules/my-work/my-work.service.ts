import { Inject, Injectable } from '@nestjs/common';
import { withTenant, type Prisma, type PrismaClient } from '@plan/database';
import { can } from '@plan/permissions';
import { DB } from '../../database/database.module.js';
import type { Actor } from '../organizations/actor.js';
import { canReadProject, projectResource } from '../projects/index.js';
import {
  MY_TASKS_SCAN_CAP,
  type MyTaskDto,
  type MyTasksPage,
  type MyTasksQuery,
} from './my-work.schemas.js';

const DONE = ['completed', 'cancelled'] as const;
const day = (d: Date): string => d.toISOString().slice(0, 10);

/**
 * "My workspace" reads (task 2.12): the caller's own assigned tasks across projects. Every row goes through the
 * same visibility rule as the project and task APIs (`project.read` + project visibility, and `task.read` on the
 * project's scopes), so a task of a project the caller can no longer see never appears. RLS is the outer wall.
 */
@Injectable()
export class MyWorkService {
  constructor(@Inject(DB) private readonly db: PrismaClient) {}

  async tasks(actor: Actor, query: MyTasksQuery): Promise<MyTasksPage> {
    const where: Prisma.TaskWhereInput = {
      organizationId: actor.organizationId,
      deletedAt: null,
      assignees: { some: { membershipId: actor.membershipId } },
      ...(query.view === 'open' ? { status: { notIn: [...DONE] } } : {}),
      ...(query.from || query.to
        ? {
            dueDate: {
              ...(query.from ? { gte: new Date(`${query.from}T00:00:00Z`) } : {}),
              ...(query.to ? { lte: new Date(`${query.to}T00:00:00Z`) } : {}),
            },
          }
        : {}),
    };
    const { rows, projects } = await withTenant(
      actor.organizationId,
      actor.userId,
      async (tx) => {
        const found = await tx.task.findMany({
          where,
          orderBy: [
            { dueDate: { sort: 'asc', nulls: 'last' } },
            { createdAt: 'asc' },
            { id: 'asc' },
          ],
          take: MY_TASKS_SCAN_CAP + 1,
        });
        const ids = [...new Set(found.map((t) => t.projectId))];
        const list = await tx.project.findMany({
          where: { organizationId: actor.organizationId, id: { in: ids } },
          select: {
            id: true,
            organizationId: true,
            workspaceId: true,
            departmentId: true,
            ownerMembershipId: true,
            visibility: true,
            code: true,
            title: true,
            titleAr: true,
            members: { where: { membershipId: actor.membershipId }, select: { id: true } },
          },
        });
        return { rows: found, projects: new Map(list.map((p) => [p.id, p])) };
      },
      { db: this.db },
    );

    const today = day(new Date());
    const items: MyTaskDto[] = [];
    let more = rows.length > MY_TASKS_SCAN_CAP;
    for (const r of rows.slice(0, MY_TASKS_SCAN_CAP)) {
      const p = projects.get(r.projectId);
      if (!p) continue;
      if (!canReadProject(actor.principal, p, p.members.length > 0)) continue;
      if (!can(actor.principal, 'task.read', projectResource(p))) continue;
      if (items.length === query.limit) {
        more = true;
        break;
      }
      const due = r.dueDate ? day(r.dueDate) : null;
      items.push({
        id: r.id,
        code: r.code,
        title: r.title,
        status: r.status,
        priority: r.priority,
        startDate: r.startDate ? day(r.startDate) : null,
        dueDate: due,
        overdue: due !== null && due < today && !DONE.includes(r.status as never),
        project: { id: p.id, code: p.code, title: p.title, titleAr: p.titleAr },
      });
    }
    return { items, truncated: more };
  }
}
