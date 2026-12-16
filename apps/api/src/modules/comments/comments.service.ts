import { assertNoLegalHold } from '../legal-holds/legal-hold.guard.js';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { withTenant, type Prisma, type PrismaClient, type Tx } from '@plan/database';
import { realtimeRooms } from '@plan/notifications';
import {
  RichTextError,
  sanitizeRichText,
  type CommentDto,
  type CommentListQuery,
  type CommentPageDto,
  type CommentRevisionDto,
  type CommentThreadDto,
  type CreateCommentInput,
  type MentionCandidateDto,
  type MentionCandidatesQuery,
  type RichDoc,
  type UpdateCommentInput,
} from '@plan/validation';
import { DB } from '../../database/database.module.js';
import { decodeCursor, encodeCursor } from '../audit/audit.cursor.js';
import type { Actor } from '../organizations/actor.js';
import { recordChange } from '../organizations/audit.js';
import { forbidden, notFound, staleVersion } from '../organizations/errors.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import { isArchivedViolation, projectArchived } from '../projects/projects.errors.js';
import { RealtimeService } from '../../realtime/realtime.service.js';
import { CommentTargets, type LoadedTarget } from './comment-targets.js';
import { commentDeleted, invalidBody, invalidParent } from './comments.errors.js';
import { principalsFor, splitMentions } from './mention-eligibility.js';
import { rankMentionCandidates } from './mention-ranking.js';

type CommentRow = Prisma.CommentGetPayload<object>;

const EMPTY_DOC: RichDoc = { type: 'doc', content: [] };
const EXCERPT = 200;

/**
 * Polymorphic comments (task 2.8). Every method runs in the caller's tenant transaction (RLS) and re-checks the
 * caller against the TARGET resource's own read rule (a {@link CommentTargets} entry). Nothing reveals whether a
 * resource or comment exists to somebody who may not read it (404).
 */
@Injectable()
export class CommentsService {
  private readonly logger = new Logger(CommentsService.name);

  constructor(
    @Inject(DB) private readonly db: PrismaClient,
    private readonly targets: CommentTargets,
    private readonly notifications: NotificationsService,
    private readonly realtime: RealtimeService,
  ) {}

  private run<T>(actor: Actor, fn: (tx: Tx) => Promise<T>): Promise<T> {
    return withTenant(actor.organizationId, actor.userId, fn, { db: this.db }).catch(
      (e: unknown) => {
        if (isArchivedViolation(e)) throw projectArchived();
        throw e;
      },
    );
  }

  /** The resource the caller may read, or 404 (unknown type, missing, other organization, no access). */
  private async readableTarget(
    tx: Tx,
    actor: Actor,
    type: string,
    id: string,
  ): Promise<LoadedTarget> {
    const target = this.targets.get(type);
    const loaded = target ? await target.load(tx, actor.organizationId, id) : null;
    if (
      !loaded ||
      !loaded.canRead({ principal: actor.principal, membershipId: actor.membershipId })
    )
      throw notFound('Resource');
    return loaded;
  }

  private sanitize(body: unknown): ReturnType<typeof sanitizeRichText> {
    try {
      return sanitizeRichText(body);
    } catch (e) {
      if (e instanceof RichTextError) throw invalidBody(e.code, e.message);
      throw e;
    }
  }

  // ---- reads -----------------------------------------------------------------------------------

  async list(actor: Actor, query: CommentListQuery): Promise<CommentPageDto> {
    const after = query.cursor ? decodeCursor(query.cursor) : undefined;
    return this.run(actor, async (tx) => {
      const target = await this.readableTarget(tx, actor, query.resourceType, query.resourceId);
      const rows = await tx.comment.findMany({
        where: {
          organizationId: actor.organizationId,
          resourceType: query.resourceType,
          resourceId: query.resourceId,
          parentId: null,
          ...(after
            ? {
                OR: [
                  { createdAt: { lt: after.createdAt } },
                  { createdAt: after.createdAt, id: { lt: after.id } },
                ],
              }
            : {}),
        },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: query.limit + 1,
      });
      const page = rows.slice(0, query.limit);
      const replies = page.length
        ? await tx.comment.findMany({
            where: {
              organizationId: actor.organizationId,
              parentId: { in: page.map((c) => c.id) },
            },
            orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
            take: 500,
          })
        : [];
      const dtos = await this.toDtos(tx, actor, target, [...page, ...replies]);
      const byId = new Map(dtos.map((d) => [d.id, d]));
      const last = page[page.length - 1];
      return {
        items: page.map((c): CommentThreadDto => ({
          ...byId.get(c.id)!,
          replies: replies.filter((r) => r.parentId === c.id).map((r) => byId.get(r.id)!),
        })),
        nextCursor: rows.length > query.limit && last ? encodeCursor(last) : null,
      };
    });
  }

  async get(actor: Actor, id: string): Promise<CommentDto> {
    return this.run(actor, async (tx) => {
      const { row, target } = await this.loadReadable(tx, actor, id);
      return (await this.toDtos(tx, actor, target, [row]))[0]!;
    });
  }

  /** Previous bodies of a comment: the author and people who may moderate the resource only. */
  async history(actor: Actor, id: string): Promise<CommentRevisionDto[]> {
    return this.run(actor, async (tx) => {
      const { row, target } = await this.loadReadable(tx, actor, id);
      const subject = { principal: actor.principal, membershipId: actor.membershipId };
      if (row.authorUserId !== actor.userId && !target.canModerate(subject)) throw forbidden();
      const revisions = await tx.commentRevision.findMany({
        where: { organizationId: actor.organizationId, commentId: id },
        orderBy: { revision: 'asc' },
      });
      return revisions.map((r) => ({
        revision: r.revision,
        body: r.body as unknown as RichDoc,
        editedAt: r.createdAt.toISOString(),
      }));
    });
  }

  /** Active members who may read the resource and match `q`: what the editor's @-picker offers. */
  async mentionCandidates(
    actor: Actor,
    query: MentionCandidatesQuery,
  ): Promise<MentionCandidateDto[]> {
    return this.run(actor, async (tx) => {
      const target = await this.readableTarget(tx, actor, query.resourceType, query.resourceId);
      const members = await tx.membership.findMany({
        where: {
          organizationId: actor.organizationId,
          status: 'active',
          ...(query.q
            ? {
                user: {
                  OR: [
                    { displayName: { contains: query.q, mode: 'insensitive' } },
                    { email: { contains: query.q, mode: 'insensitive' } },
                  ],
                },
              }
            : {}),
        },
        select: { userId: true, user: { select: { displayName: true } } },
        orderBy: { user: { displayName: 'asc' } },
        take: 50,
      });
      const access = await principalsFor(
        tx,
        actor.organizationId,
        members.map((m) => m.userId),
      );
      const readers = members
        .filter((m) => {
          const a = access.get(m.userId);
          return a && target.canRead({ principal: a.principal, membershipId: a.membershipId });
        })
        .map((m) => ({ userId: m.userId, displayName: m.user.displayName }));
      return rankMentionCandidates(query.q, readers).slice(0, 10);
    });
  }

  // ---- writes ----------------------------------------------------------------------------------

  async create(actor: Actor, input: CreateCommentInput): Promise<CommentDto> {
    const clean = this.sanitize(input.body);
    const result = await this.run(actor, async (tx) => {
      const target = await this.readableTarget(tx, actor, input.resourceType, input.resourceId);
      if (target.archived) throw projectArchived();
      if (input.parentId) {
        const parent = await tx.comment.findFirst({
          where: {
            id: input.parentId,
            organizationId: actor.organizationId,
            resourceType: input.resourceType,
            resourceId: input.resourceId,
            parentId: null,
            deletedAt: null,
          },
          select: { id: true },
        });
        if (!parent) throw invalidParent();
      }
      const row = await tx.comment.create({
        data: {
          organizationId: actor.organizationId,
          projectId: target.projectId,
          resourceType: input.resourceType,
          resourceId: input.resourceId,
          parentId: input.parentId ?? null,
          authorUserId: actor.userId,
          body: clean.doc as unknown as Prisma.InputJsonValue,
          bodyText: clean.text,
        },
      });
      const notified = await this.notifyMentions(
        tx,
        actor,
        row,
        target,
        clean.mentions,
        clean.text,
      );
      await recordChange(tx, actor, {
        operation: 'comment.create',
        resourceType: 'comment',
        resourceId: row.id,
        summary: this.auditSummary(row, target, clean.mentions.length, notified),
        eventType: 'comment.created',
      });
      return { dto: (await this.toDtos(tx, actor, target, [row]))[0]!, row };
    });
    await this.publish(actor, result.row, 'comment.created');
    return result.dto;
  }

  async update(actor: Actor, id: string, input: UpdateCommentInput): Promise<CommentDto> {
    const clean = this.sanitize(input.body);
    const result = await this.run(actor, async (tx) => {
      const { row, target } = await this.loadReadable(tx, actor, id);
      if (row.authorUserId !== actor.userId) throw forbidden('Only the author can edit a comment');
      if (row.deletedAt) throw commentDeleted();
      if (target.archived) throw projectArchived();
      if (input.expectedVersion !== undefined && input.expectedVersion !== row.version)
        throw staleVersion('Comment');
      const changed = await tx.comment.updateMany({
        where: {
          id: row.id,
          organizationId: actor.organizationId,
          version: row.version,
          deletedAt: null,
        },
        data: {
          body: clean.doc as unknown as Prisma.InputJsonValue,
          bodyText: clean.text,
          version: row.version + 1,
          editedAt: new Date(),
        },
      });
      if (changed.count !== 1) throw staleVersion('Comment');
      // Written after the version-guarded update: a concurrent loser waits on the row, matches nothing and gets a
      // 409 instead of colliding on the unique (comment, revision) key.
      await tx.commentRevision.create({
        data: {
          organizationId: actor.organizationId,
          commentId: row.id,
          revision: row.version,
          body: row.body as Prisma.InputJsonValue,
          editedByUserId: actor.userId,
        },
      });
      const updated = await tx.comment.findUniqueOrThrow({ where: { id: row.id } });
      const notified = await this.notifyMentions(
        tx,
        actor,
        updated,
        target,
        clean.mentions,
        clean.text,
      );
      await recordChange(tx, actor, {
        operation: 'comment.update',
        resourceType: 'comment',
        resourceId: row.id,
        summary: this.auditSummary(updated, target, clean.mentions.length, notified),
        eventType: 'comment.updated',
      });
      return { dto: (await this.toDtos(tx, actor, target, [updated]))[0]!, row: updated };
    });
    await this.publish(actor, result.row, 'comment.updated');
    return result.dto;
  }

  /** Soft delete: the author, or somebody who may moderate the resource. The old body stays in the history. */
  async remove(actor: Actor, id: string): Promise<void> {
    const row = await this.run(actor, async (tx) => {
      const { row, target } = await this.loadReadable(tx, actor, id);
      const subject = { principal: actor.principal, membershipId: actor.membershipId };
      if (row.authorUserId !== actor.userId && !target.canModerate(subject)) throw forbidden();
      if (row.deletedAt) throw commentDeleted();
      if (target.archived) throw projectArchived();
      await assertNoLegalHold(tx, actor.organizationId, {
        projectId: row.projectId,
        userIds: [row.authorUserId],
      });
      await tx.commentRevision.create({
        data: {
          organizationId: actor.organizationId,
          commentId: row.id,
          revision: row.version,
          body: row.body as Prisma.InputJsonValue,
          editedByUserId: actor.userId,
        },
      });
      const changed = await tx.comment.updateMany({
        where: {
          id: row.id,
          organizationId: actor.organizationId,
          version: row.version,
          deletedAt: null,
        },
        data: {
          body: EMPTY_DOC as unknown as Prisma.InputJsonValue,
          bodyText: '',
          version: row.version + 1,
          deletedAt: new Date(),
          deletedByUserId: actor.userId,
        },
      });
      if (changed.count !== 1) throw commentDeleted();
      await recordChange(tx, actor, {
        operation: 'comment.delete',
        resourceType: 'comment',
        resourceId: row.id,
        summary: this.auditSummary(row, target, 0, 0),
        eventType: 'comment.deleted',
      });
      return row;
    });
    await this.publish(actor, row, 'comment.deleted');
  }

  // ---- internals -------------------------------------------------------------------------------

  private async loadReadable(
    tx: Tx,
    actor: Actor,
    id: string,
  ): Promise<{ row: CommentRow; target: LoadedTarget }> {
    const row = await tx.comment.findFirst({ where: { id, organizationId: actor.organizationId } });
    if (!row) throw notFound('Comment');
    try {
      return {
        row,
        target: await this.readableTarget(tx, actor, row.resourceType, row.resourceId),
      };
    } catch {
      throw notFound('Comment');
    }
  }

  private auditSummary(
    row: CommentRow,
    target: LoadedTarget,
    mentions: number,
    notified: number,
  ): Prisma.InputJsonValue {
    return {
      projectId: target.projectId,
      targetType: row.resourceType,
      targetId: row.resourceId,
      version: row.version,
      mentions,
      notified,
    };
  }

  /**
   * Notifies mentioned users who are active members AND can read the resource right now (their access is
   * re-checked here, not taken from the editor). Users already notified for this comment are skipped, so an
   * edit only reaches NEW mentions. Returns the number of notified users.
   */
  private async notifyMentions(
    tx: Tx,
    actor: Actor,
    row: CommentRow,
    target: LoadedTarget,
    mentioned: readonly string[],
    text: string,
  ): Promise<number> {
    if (mentioned.length === 0) return 0;
    const already = await tx.commentMention.findMany({
      where: { organizationId: actor.organizationId, commentId: row.id },
      select: { mentionedUserId: true },
    });
    const seen = new Set(already.map((m) => m.mentionedUserId));
    const fresh = mentioned.filter((id) => !seen.has(id));
    const { eligible } = await splitMentions(tx, actor.organizationId, target, fresh, actor.userId);
    if (eligible.length === 0) return 0;
    const author = await tx.user.findUnique({
      where: { id: actor.userId },
      select: { displayName: true },
    });
    const name = (author?.displayName ?? 'Someone').slice(0, 80);
    await tx.commentMention.createMany({
      data: eligible.map((userId) => ({
        organizationId: actor.organizationId,
        commentId: row.id,
        mentionedUserId: userId,
      })),
    });
    await this.notifications.notify(
      tx,
      {
        organizationId: actor.organizationId,
        ...(actor.correlationId ? { correlationId: actor.correlationId } : {}),
      },
      {
        eventType: 'comment.mention',
        recipients: eligible,
        title: { en: `${name} mentioned you`, ar: `${name} ذكرك في تعليق` },
        body: {
          en: `${target.title}: ${text.slice(0, EXCERPT)}`,
          ar: `${target.title}: ${text.slice(0, EXCERPT)}`,
        },
        link: target.link,
        resource: { type: row.resourceType, id: row.resourceId },
        data: { commentId: row.id, projectId: target.projectId },
        dedupKey: `comment:${row.id}:mention`,
      },
    );
    return eligible.length;
  }

  /** Best effort live update: ids only (clients refetch through the authorized REST read). */
  private async publish(
    actor: Actor,
    row: CommentRow,
    event: 'comment.created' | 'comment.updated' | 'comment.deleted',
  ): Promise<void> {
    try {
      await this.realtime.publish(
        realtimeRooms.resource(actor.organizationId, row.resourceType, row.resourceId),
        event,
        {
          commentId: row.id,
          resourceType: row.resourceType,
          resourceId: row.resourceId,
          parentId: row.parentId,
          version: row.version,
        },
      );
    } catch (error) {
      this.logger.warn(`realtime publish failed: ${String(error)}`);
    }
  }

  private async toDtos(
    tx: Tx,
    actor: Actor,
    target: LoadedTarget,
    rows: readonly CommentRow[],
  ): Promise<CommentDto[]> {
    if (rows.length === 0) return [];
    const authors = await tx.membership.findMany({
      where: {
        organizationId: actor.organizationId,
        userId: { in: [...new Set(rows.map((r) => r.authorUserId))] },
      },
      select: { userId: true, user: { select: { displayName: true } } },
    });
    const names = new Map(authors.map((a) => [a.userId, a.user.displayName]));
    const moderator = target.canModerate({
      principal: actor.principal,
      membershipId: actor.membershipId,
    });
    const ids = rows.map((r) => r.id);
    const mentions = await tx.commentMention.findMany({
      where: { organizationId: actor.organizationId, commentId: { in: ids } },
      select: { commentId: true, mentionedUserId: true },
    });
    return rows.map((r) => {
      const deleted = r.deletedAt !== null;
      const mine = r.authorUserId === actor.userId;
      return {
        id: r.id,
        resourceType: r.resourceType,
        resourceId: r.resourceId,
        parentId: r.parentId,
        author: { userId: r.authorUserId, displayName: names.get(r.authorUserId) ?? '' },
        body: deleted ? null : (r.body as unknown as RichDoc),
        text: deleted ? null : r.bodyText,
        mentions: deleted
          ? []
          : mentions.filter((m) => m.commentId === r.id).map((m) => m.mentionedUserId),
        createdAt: r.createdAt.toISOString(),
        editedAt: r.editedAt?.toISOString() ?? null,
        deletedAt: r.deletedAt?.toISOString() ?? null,
        version: r.version,
        capabilities: {
          edit: mine && !deleted && !target.archived,
          delete: (mine || moderator) && !deleted && !target.archived,
        },
      };
    });
  }
}
