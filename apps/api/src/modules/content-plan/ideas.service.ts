import { Injectable } from '@nestjs/common';
import type { Prisma, Tx } from '@plan/database';
import {
  createPlanPostBody,
  type ConvertPlanIdeaBody,
  type CreatePlanIdeaBody,
  type PlanChannel,
  type PlanIdeaQuery,
  type PlanVersionBody,
  type UpdatePlanIdeaBody,
} from '@plan/validation';
import type { Actor } from '../organizations/actor.js';
import { recordChange } from '../organizations/audit.js';
import { conflict, notFound, staleVersion } from '../organizations/errors.js';
import { contains, PlanAccess, type PlanScope } from './content-plan.access.js';
import { PlanPostsService, type PlanPostDto } from './posts.service.js';

export interface PlanIdeaDto {
  id: string;
  title: string;
  details: string;
  channels: PlanChannel[];
  projectId: string | null;
  projectName: string | null;
  projectNameAr: string | null;
  product: string | null;
  status: 'open' | 'converted' | 'archived';
  postId: string | null;
  version: number;
  createdAt: string;
  updatedAt: string;
}
export interface PlanIdeaPage {
  items: PlanIdeaDto[];
  total: number;
  page: number;
  pageSize: number;
  canWrite: boolean;
}
type IdeaRow = Prisma.ContentPlanIdeaGetPayload<object>;

const notOpen = () => conflict('IDEA_NOT_OPEN', 'The idea was already used or archived');

/** Idea bank of the content plan: a thought kept without a date until it becomes a post. */
@Injectable()
export class PlanIdeasService {
  constructor(
    private readonly access: PlanAccess,
    private readonly posts: PlanPostsService,
  ) {}

  private async toDtos(tx: Tx, actor: Actor, rows: IdeaRow[]): Promise<PlanIdeaDto[]> {
    const projects = await this.access.projectNames(
      tx,
      actor,
      rows.map((r) => r.projectId),
    );
    return rows.map((r) => {
      const project = r.projectId ? projects.get(r.projectId) : undefined;
      return {
        id: r.id,
        title: r.title,
        details: r.details,
        channels: r.channels as PlanChannel[],
        projectId: r.projectId,
        projectName: project?.title ?? null,
        projectNameAr: project?.titleAr ?? null,
        product: r.product,
        status: r.status as PlanIdeaDto['status'],
        postId: r.postId,
        version: r.version,
        createdAt: r.createdAt.toISOString(),
        updatedAt: r.updatedAt.toISOString(),
      };
    });
  }

  private async load(tx: Tx, actor: Actor, scope: PlanScope, id: string): Promise<IdeaRow> {
    const row = await tx.contentPlanIdea.findFirst({
      where: { id, organizationId: actor.organizationId, ...scope.where },
    });
    if (!row) throw notFound('Idea');
    return row;
  }

  private async dto(tx: Tx, actor: Actor, id: string): Promise<PlanIdeaDto> {
    const row = await tx.contentPlanIdea.findUniqueOrThrow({ where: { id } });
    return (await this.toDtos(tx, actor, [row]))[0] as PlanIdeaDto;
  }

  async list(actor: Actor, q: PlanIdeaQuery): Promise<PlanIdeaPage> {
    this.access.assertRead(actor);
    return this.access.run(actor, async (tx) => {
      const scope = await this.access.scope(tx, actor);
      const where: Prisma.ContentPlanIdeaWhereInput = {
        organizationId: actor.organizationId,
        status: q.status,
        AND: [
          scope.where,
          ...(q.q ? [{ OR: [{ title: contains(q.q) }, { details: contains(q.q) }] }] : []),
        ],
      };
      const total = await tx.contentPlanIdea.count({ where });
      const rows = await tx.contentPlanIdea.findMany({
        where,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        skip: (q.page - 1) * q.pageSize,
        take: q.pageSize,
      });
      return {
        items: await this.toDtos(tx, actor, rows),
        total,
        page: q.page,
        pageSize: q.pageSize,
        canWrite: this.access.canWrite(actor),
      };
    });
  }

  async create(actor: Actor, body: CreatePlanIdeaBody): Promise<PlanIdeaDto> {
    this.access.assertWrite(actor);
    return this.access.run(actor, async (tx) => {
      this.access.assertProject(await this.access.scope(tx, actor), body.projectId);
      const row = await tx.contentPlanIdea.create({
        data: {
          organizationId: actor.organizationId,
          createdByMembershipId: actor.membershipId,
          title: body.title,
          details: body.details,
          channels: body.channels,
          projectId: body.projectId ?? null,
          product: body.product ?? null,
        },
      });
      await this.record(tx, actor, 'create', row);
      return this.dto(tx, actor, row.id);
    });
  }

  private record(tx: Tx, actor: Actor, verb: 'create' | 'update' | 'archive', row: IdeaRow) {
    return recordChange(tx, actor, {
      operation: `content_plan.idea_${verb}`,
      resourceType: 'content_plan_idea',
      resourceId: row.id,
      summary: { title: row.title },
      eventType: `content_plan.idea_${verb}d`,
    });
  }

  private async change(
    actor: Actor,
    id: string,
    expectedVersion: number,
    verb: 'update' | 'archive',
    data: Prisma.ContentPlanIdeaUncheckedUpdateManyInput,
  ): Promise<PlanIdeaDto> {
    this.access.assertWrite(actor);
    return this.access.run(actor, async (tx) => {
      const scope = await this.access.scope(tx, actor);
      const before = await this.load(tx, actor, scope, id);
      if (before.status !== 'open') throw notOpen();
      this.access.assertProject(scope, data.projectId as string | null | undefined);
      const res = await tx.contentPlanIdea.updateMany({
        where: {
          id,
          organizationId: actor.organizationId,
          status: 'open',
          version: expectedVersion,
        },
        data: { ...data, version: { increment: 1 } },
      });
      if (res.count === 0) throw staleVersion('Idea');
      await this.record(tx, actor, verb, before);
      return this.dto(tx, actor, id);
    });
  }

  update(actor: Actor, id: string, body: UpdatePlanIdeaBody): Promise<PlanIdeaDto> {
    const { expectedVersion, ...rest } = body;
    const data = Object.fromEntries(Object.entries(rest).filter(([, v]) => v !== undefined));
    return this.change(actor, id, expectedVersion, 'update', data);
  }

  archive(actor: Actor, id: string, body: PlanVersionBody): Promise<PlanIdeaDto> {
    return this.change(actor, id, body.expectedVersion, 'archive', { status: 'archived' });
  }

  async convert(actor: Actor, id: string, body: ConvertPlanIdeaBody): Promise<PlanPostDto> {
    this.access.assertWrite(actor);
    return this.access.run(actor, async (tx) => {
      const scope = await this.access.scope(tx, actor);
      const idea = await this.load(tx, actor, scope, id);
      if (idea.status !== 'open') throw notOpen();
      // Claimed before the post exists: of two requests at once, only one creates a post.
      const claimed = await tx.contentPlanIdea.updateMany({
        where: {
          id,
          organizationId: actor.organizationId,
          status: 'open',
          version: body.expectedVersion,
        },
        data: { status: 'converted', version: { increment: 1 } },
      });
      if (claimed.count === 0) {
        const now = await this.load(tx, actor, scope, id);
        throw now.status === 'open' ? staleVersion('Idea') : notOpen();
      }
      const post = await this.posts.createInTx(
        tx,
        actor,
        scope,
        createPlanPostBody.parse({
          projectId: idea.projectId,
          product: idea.product,
          plannedDate: body.plannedDate,
          plannedTime: body.plannedTime ?? null,
          heading: idea.title,
          caption: idea.details,
          channels: idea.channels.map((channel) => ({ channel })),
        }),
      );
      await tx.contentPlanIdea.update({ where: { id }, data: { postId: post.id } });
      return post;
    });
  }
}
