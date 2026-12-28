import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import type { Prisma, Tx } from '@plan/database';
import {
  channelsAfterStatus,
  isLate,
  localNow,
  oneOsPayload,
  PLAN_CHANNELS,
  statusAfterChannels,
  type ChannelState,
  type CreatePlanPostBody,
  type PlanChannel,
  type PlanPostQuery,
  type PlanStatus,
  type PlanType,
  type PlanVersionBody,
  type UpdatePlanPostBody,
} from '@plan/validation';
import type { Actor } from '../organizations/actor.js';
import { recordChange } from '../organizations/audit.js';
import { notFound, staleVersion, unprocessable } from '../organizations/errors.js';
import { oneOsHash, sourceOf } from './one-os.source.js';
import { contains, dayOf, PlanAccess, toDay, type PlanScope } from './content-plan.access.js';

export interface PlanChannelDto {
  channel: PlanChannel;
  caption: string | null;
  state: ChannelState;
  url: string | null;
  error: string | null;
  publishedAt: string | null;
  views: number | null;
  engagement: number | null;
}
export interface PlanPostDto {
  id: string;
  projectId: string | null;
  projectName: string | null;
  projectNameAr: string | null;
  product: string | null;
  plannedDate: string;
  plannedTime: string | null;
  type: PlanType;
  heading: string;
  caption: string;
  hashtags: string;
  imageBrief: string;
  designUrl: string | null;
  status: PlanStatus;
  notes: string;
  owner: { membershipId: string; displayName: string } | null;
  rating: number | null;
  views: number;
  engagement: number;
  late: boolean;
  channels: PlanChannelDto[];
  externalRef: string | null;
  externalUrl: string | null;
  /** In One OS, but the words, time or platforms were changed here since it was sent. */
  externalChanged: boolean;
  version: number;
  createdAt: string;
  updatedAt: string;
}
export interface PlanPostPage {
  items: PlanPostDto[];
  total: number;
  page: number;
  pageSize: number;
  canWrite: boolean;
  summary: { posts: number; published: number; views: number; engagement: number; late: number };
}

export type PostRow = Prisma.ContentPlanPostGetPayload<{ include: { channels: true } }>;
type ChannelInput = CreatePlanPostBody['channels'][number];

const sum = (values: (number | null)[]): number => values.reduce<number>((a, b) => a + (b ?? 0), 0);

/** Posts of the monthly content plan. */
@Injectable()
export class PlanPostsService {
  constructor(private readonly access: PlanAccess) {}

  async toDtos(tx: Tx, actor: Actor, rows: PostRow[]): Promise<PlanPostDto[]> {
    if (rows.length === 0) return [];
    const owners = [...new Set(rows.flatMap((r) => r.ownerMembershipId ?? []))];
    const people = owners.length
      ? await tx.membership.findMany({
          where: { organizationId: actor.organizationId, id: { in: owners } },
          select: { id: true, user: { select: { displayName: true } } },
        })
      : [];
    const name = new Map(people.map((p) => [p.id, p.user.displayName]));
    const projects = await this.access.projectNames(
      tx,
      actor,
      rows.map((r) => r.projectId),
    );
    const timeZone = await this.access.timeZone(tx, actor);
    const now = new Date();
    return rows.map((r) => {
      const project = r.projectId ? projects.get(r.projectId) : undefined;
      const status = r.status as PlanStatus;
      const plannedDate = dayOf(r.plannedDate);
      const channels = [...r.channels].sort(
        (a, b) =>
          PLAN_CHANNELS.indexOf(a.channel as PlanChannel) -
          PLAN_CHANNELS.indexOf(b.channel as PlanChannel),
      );
      return {
        id: r.id,
        projectId: r.projectId,
        projectName: project?.title ?? null,
        projectNameAr: project?.titleAr ?? null,
        product: r.product,
        plannedDate,
        plannedTime: r.plannedTime,
        type: r.type as PlanType,
        heading: r.heading,
        caption: r.caption,
        hashtags: r.hashtags,
        imageBrief: r.imageBrief,
        designUrl: r.designUrl,
        status,
        notes: r.notes,
        owner: r.ownerMembershipId
          ? { membershipId: r.ownerMembershipId, displayName: name.get(r.ownerMembershipId) ?? '' }
          : null,
        rating: r.rating,
        views: sum(channels.map((c) => c.views)),
        engagement: sum(channels.map((c) => c.engagement)),
        late: isLate({ plannedDate, plannedTime: r.plannedTime, status }, now, timeZone),
        channels: channels.map((c) => ({
          channel: c.channel as PlanChannel,
          caption: c.caption,
          state: c.state as ChannelState,
          url: c.url,
          error: c.error,
          publishedAt: c.publishedAt?.toISOString() ?? null,
          views: c.views,
          engagement: c.engagement,
        })),
        externalRef: r.externalRef,
        externalUrl: r.externalUrl,
        externalChanged:
          r.externalRef !== null &&
          status !== 'published' &&
          r.externalHash !== oneOsHash(oneOsPayload(sourceOf(r), timeZone)),
        version: r.version,
        createdAt: r.createdAt.toISOString(),
        updatedAt: r.updatedAt.toISOString(),
      };
    });
  }

  /** The post, when it exists and the actor may see it (404 otherwise). */
  async load(tx: Tx, actor: Actor, scope: PlanScope, id: string, archived = false) {
    const row = await tx.contentPlanPost.findFirst({
      where: {
        id,
        organizationId: actor.organizationId,
        archivedAt: archived ? { not: null } : null,
        ...scope.where,
      },
      include: { channels: true },
    });
    if (!row) throw notFound('Post');
    return row;
  }

  async dto(tx: Tx, actor: Actor, id: string): Promise<PlanPostDto> {
    const row = await tx.contentPlanPost.findUniqueOrThrow({
      where: { id },
      include: { channels: true },
    });
    return (await this.toDtos(tx, actor, [row]))[0] as PlanPostDto;
  }

  private assertComplete(status: PlanStatus, heading: string, channelCount: number): void {
    if (status === 'published' && channelCount === 0) {
      throw unprocessable('CHANNEL_REQUIRED', 'Choose a platform before marking it published', {
        field: 'channels',
      });
    }
    if (status !== 'idea' && heading === '') {
      throw unprocessable('HEADING_REQUIRED', 'Only an idea can have no heading', {
        field: 'heading',
      });
    }
  }

  async list(actor: Actor, q: PlanPostQuery): Promise<PlanPostPage> {
    this.access.assertRead(actor);
    return this.access.run(actor, async (tx) => {
      const scope = await this.access.scope(tx, actor);
      if (q.scope !== 'all' && q.scope !== 'company') this.access.assertProject(scope, q.scope);
      const today = localNow(new Date(), await this.access.timeZone(tx, actor));
      const late: Prisma.ContentPlanPostWhereInput = {
        status: { notIn: ['published', 'failed'] },
        OR: [
          { plannedDate: { lt: toDay(today.date) } },
          { plannedDate: toDay(today.date), plannedTime: { lt: today.time } },
        ],
      };
      const and: Prisma.ContentPlanPostWhereInput[] = [scope.where];
      if (q.scope === 'company') and.push({ projectId: null });
      else if (q.scope !== 'all') and.push({ projectId: q.scope });
      if (q.month) {
        const from = toDay(`${q.month}-01`);
        const to = new Date(Date.UTC(from.getUTCFullYear(), from.getUTCMonth() + 1, 1));
        and.push({ plannedDate: { gte: from, lt: to } });
      }
      if (q.status) and.push({ status: q.status });
      if (q.type) and.push({ type: q.type });
      if (q.channel) and.push({ channels: { some: { channel: q.channel } } });
      if (q.late) and.push(late);
      if (q.q) {
        const text = contains(q.q);
        and.push({
          OR: [{ heading: text }, { caption: text }, { hashtags: text }, { notes: text }],
        });
      }
      const where: Prisma.ContentPlanPostWhereInput = {
        organizationId: actor.organizationId,
        archivedAt: null,
        AND: and,
      };
      const skip = (q.page - 1) * q.pageSize;
      const total = await tx.contentPlanPost.count({ where });
      const rows =
        q.sort === 'views'
          ? await this.pageByViews(tx, where, skip, q.pageSize)
          : await tx.contentPlanPost.findMany({
              where,
              include: { channels: true },
              orderBy: [
                ...(q.sort === 'rating'
                  ? [{ rating: { sort: 'desc' as const, nulls: 'last' as const } }]
                  : []),
                { plannedDate: 'asc' },
                { plannedTime: { sort: 'asc', nulls: 'last' } },
                { id: 'asc' },
              ],
              skip,
              take: q.pageSize,
            });
      const published = await tx.contentPlanPost.count({
        where: { AND: [where, { status: 'published' }] },
      });
      const lateCount = await tx.contentPlanPost.count({ where: { AND: [where, late] } });
      const totals = await tx.contentPlanChannel.aggregate({
        where: { organizationId: actor.organizationId, post: where },
        _sum: { views: true, engagement: true },
      });
      return {
        items: await this.toDtos(tx, actor, rows),
        total,
        page: q.page,
        pageSize: q.pageSize,
        canWrite: this.access.canWrite(actor),
        summary: {
          posts: total,
          published,
          views: totals._sum.views ?? 0,
          engagement: totals._sum.engagement ?? 0,
          late: lateCount,
        },
      };
    });
  }

  private async pageByViews(
    tx: Tx,
    where: Prisma.ContentPlanPostWhereInput,
    skip: number,
    take: number,
  ): Promise<PostRow[]> {
    const all = await tx.contentPlanPost.findMany({
      where,
      select: { id: true, channels: { select: { views: true } } },
      orderBy: [{ plannedDate: 'asc' }, { id: 'asc' }],
    });
    const ids = all
      .map((p) => ({ id: p.id, views: sum(p.channels.map((c) => c.views)) }))
      .sort((a, b) => b.views - a.views)
      .slice(skip, skip + take)
      .map((p) => p.id);
    const rows = await tx.contentPlanPost.findMany({
      where: { id: { in: ids } },
      include: { channels: true },
    });
    const at = new Map(ids.map((id, i) => [id, i]));
    return rows.sort((a, b) => (at.get(a.id) ?? 0) - (at.get(b.id) ?? 0));
  }

  async get(actor: Actor, id: string): Promise<PlanPostDto> {
    this.access.assertRead(actor);
    return this.access.run(actor, async (tx) => {
      const row = await this.load(tx, actor, await this.access.scope(tx, actor), id);
      return (await this.toDtos(tx, actor, [row]))[0] as PlanPostDto;
    });
  }

  async create(actor: Actor, body: CreatePlanPostBody): Promise<PlanPostDto> {
    this.access.assertWrite(actor);
    return this.access.run(actor, async (tx) =>
      this.createInTx(tx, actor, await this.access.scope(tx, actor), body),
    );
  }

  async createInTx(
    tx: Tx,
    actor: Actor,
    scope: PlanScope,
    body: CreatePlanPostBody,
  ): Promise<PlanPostDto> {
    this.access.assertProject(scope, body.projectId);
    await this.access.assertOwner(tx, actor, body.ownerMembershipId);
    const { post: row, channels } = this.prepare(actor, body);
    await tx.contentPlanPost.create({ data: row });
    if (channels.length > 0) await tx.contentPlanChannel.createMany({ data: channels });
    await recordChange(tx, actor, {
      operation: 'content_plan.post_create',
      resourceType: 'content_plan_post',
      resourceId: row.id,
      summary: {
        after: {
          heading: row.heading,
          plannedDate: body.plannedDate,
          status: row.status,
          projectId: row.projectId,
        },
      },
      eventType: 'content_plan.post_created',
    });
    return this.dto(tx, actor, row.id);
  }

  /** The rows of a new post, checked but not written. References (project, owner) are the caller's to check. */
  prepare(actor: Actor, body: CreatePlanPostBody) {
    const marked = body.channels.some((c) => c.state !== undefined);
    const given = body.channels.map((c): ChannelState => c.state ?? 'pending');
    this.assertComplete(body.status, body.heading, body.channels.length);
    const states = marked ? given : channelsAfterStatus(body.status, given);
    const status = marked ? statusAfterChannels(body.status, states) : body.status;
    this.assertComplete(status, body.heading, body.channels.length);
    const organizationId = actor.organizationId;
    const post = {
      id: randomUUID(),
      organizationId,
      createdByMembershipId: actor.membershipId,
      projectId: body.projectId ?? null,
      product: body.product ?? null,
      plannedDate: toDay(body.plannedDate),
      plannedTime: body.plannedTime ?? null,
      type: body.type,
      heading: body.heading,
      caption: body.caption,
      hashtags: body.hashtags,
      imageBrief: body.imageBrief,
      designUrl: body.designUrl ?? null,
      notes: body.notes,
      ownerMembershipId: body.ownerMembershipId ?? null,
      status,
    };
    const channels = body.channels.map((c, i) => ({
      organizationId,
      postId: post.id,
      channel: c.channel,
      ...channelData(c, states[i] as ChannelState, null),
    }));
    return { post, channels };
  }

  async update(actor: Actor, id: string, body: UpdatePlanPostBody): Promise<PlanPostDto> {
    this.access.assertWrite(actor);
    return this.access.run(actor, async (tx) => {
      const scope = await this.access.scope(tx, actor);
      const before = await this.load(tx, actor, scope, id);
      await this.updateInTx(tx, actor, scope, before, body);
      await recordChange(tx, actor, {
        operation: 'content_plan.post_update',
        resourceType: 'content_plan_post',
        resourceId: id,
        summary: { changed: Object.keys(body).filter((k) => k !== 'expectedVersion') },
        eventType: 'content_plan.post_updated',
      });
      return this.dto(tx, actor, id);
    });
  }

  /** Applies a change without an audit row of its own (an import writes one row for the whole file). */
  async updateInTx(
    tx: Tx,
    actor: Actor,
    scope: PlanScope,
    before: PostRow,
    body: UpdatePlanPostBody,
  ): Promise<void> {
    const { expectedVersion, channels, status: wanted, plannedDate, ...fields } = body;
    this.access.assertProject(scope, fields.projectId);
    if (fields.ownerMembershipId !== before.ownerMembershipId)
      await this.access.assertOwner(tx, actor, fields.ownerMembershipId);

    const old = new Map(before.channels.map((c) => [c.channel, c]));
    const next: ChannelInput[] =
      channels ?? before.channels.map((c) => ({ channel: c.channel as PlanChannel }));
    const current = next.map(
      (c) => c.state ?? ((old.get(c.channel)?.state ?? 'pending') as ChannelState),
    );
    if (wanted) this.assertComplete(wanted, fields.heading ?? before.heading, next.length);
    const marked = channels !== undefined && (!wanted || channels.some((c) => c.state));
    const states = !marked && wanted ? channelsAfterStatus(wanted, current) : current;
    const status = marked
      ? statusAfterChannels(wanted ?? (before.status as PlanStatus), states)
      : (wanted ?? (before.status as PlanStatus));
    this.assertComplete(status, fields.heading ?? before.heading, next.length);

    const data = Object.fromEntries(Object.entries(fields).filter(([, v]) => v !== undefined));
    const res = await tx.contentPlanPost.updateMany({
      where: {
        id: before.id,
        organizationId: actor.organizationId,
        version: expectedVersion,
        archivedAt: null,
      },
      data: {
        ...data,
        ...(plannedDate ? { plannedDate: toDay(plannedDate) } : {}),
        status,
        version: { increment: 1 },
      },
    });
    if (res.count === 0) throw staleVersion('Post');
    if (channels === undefined && !wanted) return;

    await tx.contentPlanChannel.deleteMany({
      where: {
        organizationId: actor.organizationId,
        postId: before.id,
        channel: { notIn: next.map((c) => c.channel) },
      },
    });
    for (const [i, c] of next.entries()) {
      const was = old.get(c.channel) ?? null;
      const values = channelData(c, states[i] as ChannelState, was);
      if (was) await tx.contentPlanChannel.update({ where: { id: was.id }, data: values });
      else
        await tx.contentPlanChannel.create({
          data: {
            organizationId: actor.organizationId,
            postId: before.id,
            channel: c.channel,
            ...values,
          },
        });
    }
  }

  archive(actor: Actor, id: string, body: PlanVersionBody): Promise<PlanPostDto> {
    return this.setArchived(actor, id, body, true);
  }

  restore(actor: Actor, id: string, body: PlanVersionBody): Promise<PlanPostDto> {
    return this.setArchived(actor, id, body, false);
  }

  private async setArchived(
    actor: Actor,
    id: string,
    body: PlanVersionBody,
    archive: boolean,
  ): Promise<PlanPostDto> {
    this.access.assertWrite(actor);
    return this.access.run(actor, async (tx) => {
      const row = await this.load(tx, actor, await this.access.scope(tx, actor), id, !archive);
      const res = await tx.contentPlanPost.updateMany({
        where: {
          id,
          organizationId: actor.organizationId,
          version: body.expectedVersion,
          archivedAt: archive ? null : { not: null },
        },
        data: { archivedAt: archive ? new Date() : null, version: { increment: 1 } },
      });
      if (res.count === 0) throw staleVersion('Post');
      const verb = archive ? 'archive' : 'restore';
      await recordChange(tx, actor, {
        operation: `content_plan.post_${verb}`,
        resourceType: 'content_plan_post',
        resourceId: id,
        summary: { heading: row.heading },
        eventType: `content_plan.post_${verb}d`,
      });
      return this.dto(tx, actor, id);
    });
  }
}

/** Stored values of a platform: what the input leaves out stays as it was. */
function channelData(
  input: ChannelInput,
  state: ChannelState,
  was: PostRow['channels'][number] | null,
) {
  const keep = <T>(value: T | null | undefined, old: T | null | undefined): T | null =>
    value === undefined ? (old ?? null) : value;
  return {
    caption: keep(input.caption, was?.caption),
    state,
    url: keep(input.url, was?.url),
    error: state === 'failed' ? keep(input.error, was?.error) : null,
    publishedAt: state === 'published' ? (was?.publishedAt ?? new Date()) : null,
    views: keep(input.views, was?.views),
    engagement: keep(input.engagement, was?.engagement),
  };
}
