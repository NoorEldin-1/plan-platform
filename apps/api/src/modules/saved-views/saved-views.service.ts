import { Injectable } from '@nestjs/common';
import type { Prisma, Tx } from '@plan/database';
import type { Actor } from '../organizations/actor.js';
import { recordChange } from '../organizations/audit.js';
import { authorize } from '../organizations/authz.js';
import {
  conflict,
  forbidden,
  notFound,
  staleVersion,
  unprocessable,
} from '../organizations/errors.js';
import { ProjectsService, projectResource } from '../projects/index.js';
import type { ProjectDetailRow } from '../projects/projects.service.js';
import {
  MAX_VIEWS_PER_MEMBER,
  savedViewFilters,
  type CreateSavedViewBody,
  type SavedViewFilters,
  type SavedViewKind,
  type UpdateSavedViewBody,
} from './saved-views.schemas.js';

export const SAVED_VIEW_ERROR = {
  NAME_TAKEN: 'SAVED_VIEW_NAME_TAKEN',
  LIMIT: 'SAVED_VIEW_LIMIT',
} as const;

export interface SavedViewDto {
  id: string;
  projectId: string;
  name: string;
  kind: SavedViewKind;
  filters: SavedViewFilters;
  shared: boolean;
  owner: { membershipId: string; displayName: string };
  /** The caller owns it (may edit and delete). */
  mine: boolean;
  /** The caller may change or remove it: its owner, or anyone who manages the project. */
  canEdit: boolean;
  version: number;
  createdAt: string;
  updatedAt: string;
}

type Row = Awaited<ReturnType<Tx['savedView']['findMany']>>[number];

/**
 * Saved task views (task 2.5). Everyone who can read the project keeps personal views; sharing one with the project's
 * members needs `project.update`. A view stores filters only, never task data, so reading it grants nothing the
 * project does not already show. Archived projects keep working: a view is a viewing preference, not project data.
 */
@Injectable()
export class SavedViewsService {
  constructor(private readonly projects: ProjectsService) {}

  private manages(actor: Actor, project: ProjectDetailRow): boolean {
    try {
      authorize(actor.principal, 'project.update', projectResource(project));
      return true;
    } catch {
      return false;
    }
  }

  private async toDtos(
    tx: Tx,
    actor: Actor,
    project: ProjectDetailRow,
    rows: Row[],
  ): Promise<SavedViewDto[]> {
    const people = await tx.membership.findMany({
      where: {
        organizationId: actor.organizationId,
        id: { in: [...new Set(rows.map((r) => r.ownerMembershipId))] },
      },
      select: { id: true, user: { select: { displayName: true } } },
    });
    const name = new Map(people.map((p) => [p.id, p.user.displayName]));
    const manages = this.manages(actor, project);
    return rows.map((r) => {
      const mine = r.ownerMembershipId === actor.membershipId;
      const parsed = savedViewFilters.safeParse(r.filters);
      return {
        id: r.id,
        projectId: r.projectId,
        name: r.name,
        kind: r.kind as SavedViewKind,
        filters: parsed.success ? parsed.data : {},
        shared: r.shared,
        owner: {
          membershipId: r.ownerMembershipId,
          displayName: name.get(r.ownerMembershipId) ?? '',
        },
        mine,
        canEdit: mine || (manages && r.shared),
        version: r.version,
        createdAt: r.createdAt.toISOString(),
        updatedAt: r.updatedAt.toISOString(),
      };
    });
  }

  /** The caller's own views plus every shared view of the project. */
  async list(actor: Actor, projectId: string): Promise<{ items: SavedViewDto[] }> {
    return this.projects.run(actor, async (tx) => {
      const project = await this.projects.loadReadable(tx, actor, projectId);
      authorize(actor.principal, 'task.read', projectResource(project));
      const rows = await tx.savedView.findMany({
        where: {
          organizationId: actor.organizationId,
          projectId,
          OR: [{ ownerMembershipId: actor.membershipId }, { shared: true }],
        },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      });
      return { items: await this.toDtos(tx, actor, project, rows) };
    });
  }

  private assertMayShare(actor: Actor, project: ProjectDetailRow): void {
    if (!this.manages(actor, project)) throw forbidden('Sharing a view needs project.update');
  }

  async create(actor: Actor, projectId: string, body: CreateSavedViewBody): Promise<SavedViewDto> {
    return this.projects.run(actor, async (tx) => {
      const project = await this.projects.loadReadable(tx, actor, projectId);
      authorize(actor.principal, 'task.read', projectResource(project));
      if (body.shared) this.assertMayShare(actor, project);
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`plan:saved-views:${projectId}:${actor.membershipId}`}, 0))`;
      const mine = await tx.savedView.count({
        where: {
          organizationId: actor.organizationId,
          projectId,
          ownerMembershipId: actor.membershipId,
        },
      });
      if (mine >= MAX_VIEWS_PER_MEMBER) {
        throw unprocessable(
          SAVED_VIEW_ERROR.LIMIT,
          `At most ${MAX_VIEWS_PER_MEMBER} saved views per project`,
        );
      }
      await this.assertNameFree(tx, actor, projectId, actor.membershipId, body.name);
      const row = await tx.savedView.create({
        data: {
          organizationId: actor.organizationId,
          projectId,
          ownerMembershipId: actor.membershipId,
          name: body.name,
          kind: body.kind,
          filters: body.filters as Prisma.InputJsonValue,
          shared: body.shared,
        },
      });
      await recordChange(tx, actor, {
        operation: 'saved_view.create',
        resourceType: 'saved_view',
        resourceId: row.id,
        summary: { projectId, name: row.name, kind: row.kind, shared: row.shared },
      });
      return (await this.toDtos(tx, actor, project, [row]))[0] as SavedViewDto;
    });
  }

  private async assertNameFree(
    tx: Tx,
    actor: Actor,
    projectId: string,
    owner: string,
    name: string,
    exceptId?: string,
  ): Promise<void> {
    const clash = await tx.savedView.findFirst({
      where: {
        organizationId: actor.organizationId,
        projectId,
        ownerMembershipId: owner,
        name,
        ...(exceptId ? { id: { not: exceptId } } : {}),
      },
      select: { id: true },
    });
    if (clash) {
      throw conflict(SAVED_VIEW_ERROR.NAME_TAKEN, `A saved view named ${name} already exists`, {
        name,
      });
    }
  }

  /** Loads a view the caller may see (404 otherwise: other people's personal views do not exist for them). */
  private async loadVisible(
    tx: Tx,
    actor: Actor,
    id: string,
  ): Promise<{ row: Row; project: ProjectDetailRow }> {
    const row = await tx.savedView.findFirst({
      where: { id, organizationId: actor.organizationId },
    });
    if (!row) throw notFound('Saved view');
    const project = await this.projects.loadReadable(tx, actor, row.projectId);
    if (row.ownerMembershipId !== actor.membershipId && !row.shared) throw notFound('Saved view');
    return { row, project };
  }

  private assertMayEdit(actor: Actor, row: Row, project: ProjectDetailRow): void {
    if (row.ownerMembershipId === actor.membershipId) return;
    if (row.shared && this.manages(actor, project)) return;
    throw forbidden('Only the owner of a view can change it');
  }

  async update(actor: Actor, id: string, body: UpdateSavedViewBody): Promise<SavedViewDto> {
    return this.projects.run(actor, async (tx) => {
      const { row, project } = await this.loadVisible(tx, actor, id);
      this.assertMayEdit(actor, row, project);
      if (body.shared === true && !row.shared) this.assertMayShare(actor, project);
      if (body.name !== undefined && body.name !== row.name) {
        await this.assertNameFree(tx, actor, row.projectId, row.ownerMembershipId, body.name, id);
      }
      const res = await tx.savedView.updateMany({
        where: { id, organizationId: actor.organizationId, version: body.expectedVersion },
        data: {
          ...(body.name !== undefined ? { name: body.name } : {}),
          ...(body.kind !== undefined ? { kind: body.kind } : {}),
          ...(body.filters !== undefined ? { filters: body.filters as Prisma.InputJsonValue } : {}),
          ...(body.shared !== undefined ? { shared: body.shared } : {}),
        },
      });
      if (res.count !== 1) throw staleVersion('Saved view');
      const fresh = await tx.savedView.findFirstOrThrow({ where: { id } });
      await recordChange(tx, actor, {
        operation: 'saved_view.update',
        resourceType: 'saved_view',
        resourceId: id,
        summary: {
          projectId: row.projectId,
          changed: Object.keys(body).filter((k) => k !== 'expectedVersion'),
        },
      });
      return (await this.toDtos(tx, actor, project, [fresh]))[0] as SavedViewDto;
    });
  }

  async remove(actor: Actor, id: string, expectedVersion: number): Promise<void> {
    await this.projects.run(actor, async (tx) => {
      const { row, project } = await this.loadVisible(tx, actor, id);
      this.assertMayEdit(actor, row, project);
      const res = await tx.savedView.deleteMany({
        where: { id, organizationId: actor.organizationId, version: expectedVersion },
      });
      if (res.count !== 1) throw staleVersion('Saved view');
      await recordChange(tx, actor, {
        operation: 'saved_view.delete',
        resourceType: 'saved_view',
        resourceId: id,
        summary: { projectId: row.projectId, name: row.name },
      });
    });
  }
}
