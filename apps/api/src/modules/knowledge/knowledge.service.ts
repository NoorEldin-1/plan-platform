import { ForbiddenException, Inject, Injectable } from '@nestjs/common';
import { Prisma, withTenant, type PrismaClient, type Tx } from '@plan/database';
import { can } from '@plan/permissions';
import { RichTextError, sanitizeRichText, type RichDoc } from '@plan/validation';
import { DB } from '../../database/database.module.js';
import { principalsFor } from '../comments/mention-eligibility.js';
import type { Actor } from '../organizations/actor.js';
import { recordChange } from '../organizations/audit.js';
import {
  authorize,
  departmentResource,
  holdsAnywhere,
  visibleDepartments,
} from '../organizations/authz.js';
import {
  conflict,
  notFound,
  ORG_ERROR,
  staleVersion,
  unprocessable,
} from '../organizations/errors.js';
import { canSeeDocument, type DocumentStatus } from './knowledge.access.js';
import { KnowledgeSearchBackend } from './knowledge.search.js';
import type {
  CreateDocumentBody,
  CreateFolderBody,
  DocumentListQuery,
  ReviewBody,
  SearchQuery,
  SubmitBody,
  UpdateDocumentBody,
  UpdateFolderBody,
  VersionBody,
} from './knowledge.schemas.js';

export const KNOWLEDGE_ERROR = {
  INVALID_BODY: 'KNOWLEDGE_INVALID_BODY',
  INVALID_STATE: 'KNOWLEDGE_INVALID_STATE',
  SELF_REVIEW: 'KNOWLEDGE_SELF_REVIEW_FORBIDDEN',
  NOT_REVIEWER: 'KNOWLEDGE_NOT_REVIEWER',
  REVIEWER_NOT_ELIGIBLE: 'KNOWLEDGE_REVIEWER_NOT_ELIGIBLE',
  EMPTY_ARTICLE: 'KNOWLEDGE_EMPTY_ARTICLE',
  FOLDER_NOT_EMPTY: 'KNOWLEDGE_FOLDER_NOT_EMPTY',
  FOLDER_NAME_TAKEN: 'KNOWLEDGE_FOLDER_NAME_TAKEN',
  FOLDER_TOO_DEEP: 'KNOWLEDGE_FOLDER_TOO_DEEP',
} as const;

const MAX_FOLDER_DEPTH = 6;
const EXCERPT = 160;

type FolderRow = Prisma.KnowledgeFolderGetPayload<object>;
type DocRow = Prisma.KnowledgeDocumentGetPayload<object>;
type Person = { membershipId: string; displayName: string };

export interface FolderDto {
  id: string;
  parentId: string | null;
  name: string;
  department: { id: string; name: string } | null;
  canManage: boolean;
  version: number;
}

export interface DocumentDto {
  id: string;
  folderId: string | null;
  department: { id: string; name: string } | null;
  kind: 'document' | 'article';
  title: string;
  excerpt: string;
  status: DocumentStatus;
  author: Person;
  reviewer: Person | null;
  reviewNote: string | null;
  submittedAt: string | null;
  reviewedAt: string | null;
  publishedAt: string | null;
  canEdit: boolean;
  /** The caller may approve or reject it right now (in review, may manage, is not its author). */
  canReview: boolean;
  version: number;
  createdAt: string;
  updatedAt: string;
}

export interface DocumentDetailDto extends DocumentDto {
  body: unknown;
}

export interface SearchHitDto {
  id: string;
  title: string;
  kind: 'document' | 'article';
  status: DocumentStatus;
  folderId: string | null;
  snippet: string;
  rank: number;
}

/**
 * Knowledge base (task 3.13): folders, documents and articles. A folder (and every document in it) lives in a
 * department or in the organization. `knowledge.read` / `knowledge.manage` are checked AT THAT scope on every call;
 * what the caller may not read is a 404, and lists and search are filtered by the same rule in SQL and again per
 * record. Articles are reviewed (maker-checker: nobody reviews their own article) before they are published; plain
 * documents publish immediately. Attachments are `files` rows of the `knowledge_document` resource type.
 */
@Injectable()
export class KnowledgeService {
  constructor(
    @Inject(DB) private readonly db: PrismaClient,
    private readonly searchBackend: KnowledgeSearchBackend,
  ) {}

  private run<T>(actor: Actor, fn: (tx: Tx) => Promise<T>): Promise<T> {
    return withTenant(actor.organizationId, actor.userId, fn, { db: this.db });
  }

  private res(actor: Actor, departmentId: string | null) {
    return departmentResource(actor.organizationId, departmentId);
  }
  private mayRead(actor: Actor, departmentId: string | null): boolean {
    return can(actor.principal, 'knowledge.read', this.res(actor, departmentId));
  }
  private mayManage(actor: Actor, departmentId: string | null): boolean {
    return can(actor.principal, 'knowledge.manage', this.res(actor, departmentId));
  }
  /** The single per-record read rule (shared with the files authorizer). */
  canSee(
    actor: Actor,
    d: Pick<DocRow, 'departmentId' | 'status' | 'authorMembershipId' | 'reviewerMembershipId'>,
  ): boolean {
    return canSeeDocument({
      canRead: this.mayRead(actor, d.departmentId),
      canManage: this.mayManage(actor, d.departmentId),
      status: d.status as DocumentStatus,
      isAuthor: d.authorMembershipId === actor.membershipId,
      isReviewer: d.reviewerMembershipId === actor.membershipId,
    });
  }

  /** 404 when missing, other organization's, or not visible to the caller. Exposed for the file authorizer. */
  async loadVisible(tx: Tx, actor: Actor, id: string): Promise<DocRow> {
    const row = await tx.knowledgeDocument.findFirst({
      where: { id, organizationId: actor.organizationId },
    });
    if (!row || !this.canSee(actor, row)) throw notFound('Document');
    return row;
  }
  async loadManageable(tx: Tx, actor: Actor, id: string): Promise<DocRow> {
    const row = await this.loadVisible(tx, actor, id);
    authorize(actor.principal, 'knowledge.manage', this.res(actor, row.departmentId));
    return row;
  }

  private async loadFolder(tx: Tx, actor: Actor, id: string): Promise<FolderRow> {
    const f = await tx.knowledgeFolder.findFirst({
      where: { id, organizationId: actor.organizationId },
    });
    if (!f || !this.mayRead(actor, f.departmentId)) throw notFound('Folder');
    return f;
  }

  private async people(tx: Tx, actor: Actor, ids: (string | null)[]): Promise<Map<string, string>> {
    const list = [...new Set(ids.filter((x): x is string => !!x))];
    if (!list.length) return new Map();
    const rows = await tx.membership.findMany({
      where: { organizationId: actor.organizationId, id: { in: list } },
      select: { id: true, user: { select: { displayName: true } } },
    });
    return new Map(rows.map((r) => [r.id, r.user.displayName]));
  }

  private async deptNames(
    tx: Tx,
    actor: Actor,
    ids: (string | null)[],
  ): Promise<Map<string, string>> {
    const list = [...new Set(ids.filter((x): x is string => !!x))];
    if (!list.length) return new Map();
    const rows = await tx.department.findMany({
      where: { organizationId: actor.organizationId, id: { in: list } },
      select: { id: true, name: true },
    });
    return new Map(rows.map((r) => [r.id, r.name]));
  }

  private sanitize(
    body: Record<string, unknown> | null | undefined,
  ): { doc: RichDoc; text: string } | null {
    if (body === null || body === undefined) return null;
    try {
      const s = sanitizeRichText(body);
      return { doc: s.doc, text: s.text };
    } catch (e) {
      if (e instanceof RichTextError)
        throw unprocessable(KNOWLEDGE_ERROR.INVALID_BODY, e.message, { reason: e.code });
      throw e;
    }
  }

  private async docDtos(tx: Tx, actor: Actor, rows: DocRow[]): Promise<DocumentDto[]> {
    const names = await this.people(
      tx,
      actor,
      rows.flatMap((r) => [r.authorMembershipId, r.reviewerMembershipId]),
    );
    const depts = await this.deptNames(
      tx,
      actor,
      rows.map((r) => r.departmentId),
    );
    const person = (id: string): Person => ({ membershipId: id, displayName: names.get(id) ?? '' });
    return rows.map((r) => {
      const manage = this.mayManage(actor, r.departmentId);
      const status = r.status as DocumentStatus;
      const flat = r.bodyText.replace(/\s+/g, ' ').trim();
      return {
        id: r.id,
        folderId: r.folderId,
        department: r.departmentId
          ? { id: r.departmentId, name: depts.get(r.departmentId) ?? '' }
          : null,
        kind: r.kind as DocumentDto['kind'],
        title: r.title,
        excerpt: flat.length > EXCERPT ? `${flat.slice(0, EXCERPT)}…` : flat,
        status,
        author: person(r.authorMembershipId),
        reviewer: r.reviewerMembershipId ? person(r.reviewerMembershipId) : null,
        reviewNote: r.reviewNote,
        submittedAt: r.submittedAt?.toISOString() ?? null,
        reviewedAt: r.reviewedAt?.toISOString() ?? null,
        publishedAt: r.publishedAt?.toISOString() ?? null,
        canEdit: manage && status !== 'archived' && (r.kind === 'document' || status === 'draft'),
        canReview:
          manage &&
          status === 'in_review' &&
          r.authorMembershipId !== actor.membershipId &&
          (!r.reviewerMembershipId || r.reviewerMembershipId === actor.membershipId),
        version: r.version,
        createdAt: r.createdAt.toISOString(),
        updatedAt: r.updatedAt.toISOString(),
      };
    });
  }

  // ---- folders -----------------------------------------------------------------------------------

  async listFolders(actor: Actor): Promise<{ items: FolderDto[]; canCreate: boolean }> {
    return this.run(actor, async (tx) => {
      const rows = await tx.knowledgeFolder.findMany({
        where: { organizationId: actor.organizationId },
        orderBy: [{ name: 'asc' }, { id: 'asc' }],
        take: 1000,
      });
      const readable = rows.filter((f) => this.mayRead(actor, f.departmentId));
      const depts = await this.deptNames(
        tx,
        actor,
        readable.map((f) => f.departmentId),
      );
      return {
        items: readable.map((f) => ({
          id: f.id,
          parentId: f.parentId,
          name: f.name,
          department: f.departmentId
            ? { id: f.departmentId, name: depts.get(f.departmentId) ?? '' }
            : null,
          canManage: this.mayManage(actor, f.departmentId),
          version: f.version,
        })),
        canCreate: holdsAnywhere(actor.principal, 'knowledge.manage'),
      };
    });
  }

  private folderDto(actor: Actor, f: FolderRow, deptName?: string): FolderDto {
    return {
      id: f.id,
      parentId: f.parentId,
      name: f.name,
      department: f.departmentId ? { id: f.departmentId, name: deptName ?? '' } : null,
      canManage: this.mayManage(actor, f.departmentId),
      version: f.version,
    };
  }

  private async depthOf(tx: Tx, actor: Actor, parentId: string | null): Promise<number> {
    let depth = 0;
    let cursor = parentId;
    while (cursor) {
      const p: Pick<FolderRow, 'parentId'> | null = await tx.knowledgeFolder.findFirst({
        where: { id: cursor, organizationId: actor.organizationId },
        select: { parentId: true },
      });
      if (!p) break;
      depth += 1;
      cursor = p.parentId;
    }
    return depth;
  }

  async createFolder(actor: Actor, body: CreateFolderBody): Promise<FolderDto> {
    return this.run(actor, async (tx) => {
      let departmentId = body.departmentId ?? null;
      if (body.parentId) {
        const parent = await this.loadFolder(tx, actor, body.parentId);
        departmentId = parent.departmentId; // a sub-folder never widens or changes its parent's audience
        if ((await this.depthOf(tx, actor, body.parentId)) + 1 >= MAX_FOLDER_DEPTH)
          throw unprocessable(
            KNOWLEDGE_ERROR.FOLDER_TOO_DEEP,
            `Folders nest at most ${MAX_FOLDER_DEPTH} levels deep`,
          );
      } else if (departmentId) {
        const d = await tx.department.findFirst({
          where: { id: departmentId, organizationId: actor.organizationId },
          select: { id: true },
        });
        if (!d)
          throw unprocessable(ORG_ERROR.REFERENCE_INVALID, 'Unknown department', {
            field: 'departmentId',
          });
      }
      authorize(actor.principal, 'knowledge.manage', this.res(actor, departmentId));
      try {
        const f = await tx.knowledgeFolder.create({
          data: {
            organizationId: actor.organizationId,
            parentId: body.parentId ?? null,
            name: body.name,
            departmentId,
            createdByMembershipId: actor.membershipId,
          },
        });
        await recordChange(tx, actor, {
          operation: 'knowledge.folder.create',
          resourceType: 'knowledge_folder',
          resourceId: f.id,
          summary: { name: f.name, parentId: f.parentId, departmentId },
        });
        const depts = await this.deptNames(tx, actor, [departmentId]);
        return this.folderDto(actor, f, departmentId ? depts.get(departmentId) : undefined);
      } catch (e) {
        if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002')
          throw conflict(
            KNOWLEDGE_ERROR.FOLDER_NAME_TAKEN,
            'A folder with this name already exists here',
          );
        throw e;
      }
    });
  }

  async renameFolder(actor: Actor, id: string, body: UpdateFolderBody): Promise<FolderDto> {
    return this.run(actor, async (tx) => {
      const f = await this.loadFolder(tx, actor, id);
      authorize(actor.principal, 'knowledge.manage', this.res(actor, f.departmentId));
      try {
        const r = await tx.knowledgeFolder.updateMany({
          where: { id, organizationId: actor.organizationId, version: body.expectedVersion },
          data: { name: body.name },
        });
        if (r.count !== 1) throw staleVersion('Folder');
      } catch (e) {
        if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002')
          throw conflict(
            KNOWLEDGE_ERROR.FOLDER_NAME_TAKEN,
            'A folder with this name already exists here',
          );
        throw e;
      }
      await recordChange(tx, actor, {
        operation: 'knowledge.folder.rename',
        resourceType: 'knowledge_folder',
        resourceId: id,
        summary: { before: f.name, after: body.name },
      });
      const fresh = await tx.knowledgeFolder.findFirstOrThrow({ where: { id } });
      const depts = await this.deptNames(tx, actor, [fresh.departmentId]);
      return this.folderDto(
        actor,
        fresh,
        fresh.departmentId ? depts.get(fresh.departmentId) : undefined,
      );
    });
  }

  async deleteFolder(actor: Actor, id: string, expectedVersion: number): Promise<void> {
    await this.run(actor, async (tx) => {
      const f = await this.loadFolder(tx, actor, id);
      authorize(actor.principal, 'knowledge.manage', this.res(actor, f.departmentId));
      const [kids, docs] = await Promise.all([
        tx.knowledgeFolder.count({ where: { organizationId: actor.organizationId, parentId: id } }),
        tx.knowledgeDocument.count({
          where: { organizationId: actor.organizationId, folderId: id },
        }),
      ]);
      if (kids + docs > 0)
        throw conflict(KNOWLEDGE_ERROR.FOLDER_NOT_EMPTY, 'Only an empty folder can be deleted');
      const r = await tx.knowledgeFolder.deleteMany({
        where: { id, organizationId: actor.organizationId, version: expectedVersion },
      });
      if (r.count !== 1) throw staleVersion('Folder');
      await recordChange(tx, actor, {
        operation: 'knowledge.folder.delete',
        resourceType: 'knowledge_folder',
        resourceId: id,
        summary: { name: f.name },
      });
    });
  }

  // ---- documents ---------------------------------------------------------------------------------

  /** SQL twin of {@link canSee}: the department filter the caller's grants allow, for lists and search. */
  private visibilitySql(actor: Actor, alias: string): Prisma.Sql | null {
    const col = Prisma.raw(`${alias}."department_id"`);
    const status = Prisma.raw(`${alias}."status"`);
    const author = Prisma.raw(`${alias}."author_membership_id"`);
    const reviewer = Prisma.raw(`${alias}."reviewer_membership_id"`);
    const read = visibleDepartments(actor.principal, ['knowledge.read']);
    if (read !== 'all' && read.departmentIds.length === 0) return null;
    const manage = visibleDepartments(actor.principal, ['knowledge.manage']);
    const readSql =
      read === 'all' ? Prisma.sql`TRUE` : Prisma.sql`${col} = ANY(${read.departmentIds}::uuid[])`;
    const manageSql =
      manage === 'all'
        ? Prisma.sql`TRUE`
        : manage.departmentIds.length
          ? Prisma.sql`${col} = ANY(${manage.departmentIds}::uuid[])`
          : Prisma.sql`FALSE`;
    return Prisma.sql`(${readSql}) AND (${status} = 'published' OR ${author} = ${actor.membershipId}::uuid OR ${reviewer} = ${actor.membershipId}::uuid OR (${manageSql}))`;
  }

  async listDocuments(
    actor: Actor,
    q: DocumentListQuery,
  ): Promise<{ items: DocumentDto[]; canCreate: boolean }> {
    return this.run(actor, async (tx) => {
      const visibility = this.visibilitySql(actor, 'd');
      if (!visibility) return { items: [], canCreate: false };
      const ids = await tx.$queryRaw<{ id: string }[]>(Prisma.sql`
        SELECT d."id"::text AS id FROM "knowledge_documents" d
        WHERE d."organization_id" = ${actor.organizationId}::uuid
          AND ${visibility}
          ${q.folderId ? Prisma.sql`AND d."folder_id" = ${q.folderId}::uuid` : Prisma.empty}
          ${q.root ? Prisma.sql`AND d."folder_id" IS NULL` : Prisma.empty}
          ${q.kind ? Prisma.sql`AND d."kind" = ${q.kind}` : Prisma.empty}
          ${q.status !== 'all' ? Prisma.sql`AND d."status" = ${q.status}` : Prisma.empty}
        ORDER BY d."updated_at" DESC, d."id"
        LIMIT 200`);
      const rows = await tx.knowledgeDocument.findMany({
        where: { organizationId: actor.organizationId, id: { in: ids.map((r) => r.id) } },
      });
      const order = new Map(ids.map((r, i) => [r.id, i]));
      const visible = rows
        .filter((r) => this.canSee(actor, r))
        .sort((a, b) => (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0));
      return {
        items: await this.docDtos(tx, actor, visible),
        canCreate: holdsAnywhere(actor.principal, 'knowledge.manage'),
      };
    });
  }

  async getDocument(actor: Actor, id: string): Promise<DocumentDetailDto> {
    return this.run(actor, async (tx) => {
      const row = await this.loadVisible(tx, actor, id);
      return { ...((await this.docDtos(tx, actor, [row]))[0] as DocumentDto), body: row.body };
    });
  }

  async createDocument(actor: Actor, body: CreateDocumentBody): Promise<DocumentDetailDto> {
    return this.run(actor, async (tx) => {
      let departmentId: string | null = null;
      if (body.folderId)
        departmentId = (await this.loadFolder(tx, actor, body.folderId)).departmentId;
      authorize(actor.principal, 'knowledge.manage', this.res(actor, departmentId));
      const clean = this.sanitize(body.body);
      const now = new Date();
      const publishNow = body.kind === 'document';
      const row = await tx.knowledgeDocument.create({
        data: {
          organizationId: actor.organizationId,
          folderId: body.folderId ?? null,
          departmentId,
          kind: body.kind,
          title: body.title,
          body: clean ? (clean.doc as unknown as Prisma.InputJsonValue) : Prisma.DbNull,
          bodyText: clean?.text ?? '',
          status: publishNow ? 'published' : 'draft',
          publishedAt: publishNow ? now : null,
          authorMembershipId: actor.membershipId,
        },
      });
      await recordChange(tx, actor, {
        operation: 'knowledge.document.create',
        resourceType: 'knowledge_document',
        resourceId: row.id,
        summary: { title: row.title, kind: row.kind, folderId: row.folderId, departmentId },
        eventType: 'knowledge.document.created',
      });
      return { ...((await this.docDtos(tx, actor, [row]))[0] as DocumentDto), body: row.body };
    });
  }

  private assertEditable(row: DocRow): void {
    const status = row.status as DocumentStatus;
    if (status === 'archived' || (row.kind === 'article' && status !== 'draft'))
      throw conflict(
        KNOWLEDGE_ERROR.INVALID_STATE,
        row.kind === 'article'
          ? 'Only a draft article can be edited; revise it first'
          : 'An archived document cannot be edited',
      );
  }

  async updateDocument(
    actor: Actor,
    id: string,
    body: UpdateDocumentBody,
  ): Promise<DocumentDetailDto> {
    return this.run(actor, async (tx) => {
      const row = await this.loadManageable(tx, actor, id);
      this.assertEditable(row);
      let departmentId = row.departmentId;
      if (body.folderId !== undefined) {
        departmentId = body.folderId
          ? (await this.loadFolder(tx, actor, body.folderId)).departmentId
          : null;
        authorize(actor.principal, 'knowledge.manage', this.res(actor, departmentId));
      }
      const clean = body.body === undefined ? undefined : this.sanitize(body.body);
      const r = await tx.knowledgeDocument.updateMany({
        where: { id, organizationId: actor.organizationId, version: body.expectedVersion },
        data: {
          ...(body.title !== undefined ? { title: body.title } : {}),
          ...(body.folderId !== undefined ? { folderId: body.folderId, departmentId } : {}),
          ...(clean !== undefined
            ? {
                body: clean ? (clean.doc as unknown as Prisma.InputJsonValue) : Prisma.DbNull,
                bodyText: clean?.text ?? '',
              }
            : {}),
        },
      });
      if (r.count !== 1) throw staleVersion('Document');
      await recordChange(tx, actor, {
        operation: 'knowledge.document.update',
        resourceType: 'knowledge_document',
        resourceId: id,
        summary: { changed: Object.keys(body).filter((k) => k !== 'expectedVersion') },
        eventType: 'knowledge.document.updated',
      });
      const fresh = await tx.knowledgeDocument.findFirstOrThrow({ where: { id } });
      return { ...((await this.docDtos(tx, actor, [fresh]))[0] as DocumentDto), body: fresh.body };
    });
  }

  private async transition(
    actor: Actor,
    id: string,
    expectedVersion: number,
    from: DocumentStatus[],
    op: string,
    guard: (tx: Tx, row: DocRow) => Promise<Prisma.KnowledgeDocumentUncheckedUpdateManyInput>,
    kind?: 'article',
  ): Promise<DocumentDetailDto> {
    return this.run(actor, async (tx) => {
      const row = await this.loadManageable(tx, actor, id);
      if (!from.includes(row.status as DocumentStatus) || (kind && row.kind !== kind))
        throw conflict(KNOWLEDGE_ERROR.INVALID_STATE, `Cannot ${op} a ${row.status} ${row.kind}`);
      const data = await guard(tx, row);
      const r = await tx.knowledgeDocument.updateMany({
        where: { id, organizationId: actor.organizationId, version: expectedVersion },
        data,
      });
      if (r.count !== 1) throw staleVersion('Document');
      const fresh = await tx.knowledgeDocument.findFirstOrThrow({ where: { id } });
      await recordChange(tx, actor, {
        operation: `knowledge.document.${op}`,
        resourceType: 'knowledge_document',
        resourceId: id,
        summary: { before: row.status, after: fresh.status },
        eventType: `knowledge.document.${op}`,
      });
      return { ...((await this.docDtos(tx, actor, [fresh]))[0] as DocumentDto), body: fresh.body };
    });
  }

  /** draft -> in_review. The author (or any manager) submits; a reviewer may be designated. */
  submit(actor: Actor, id: string, body: SubmitBody): Promise<DocumentDetailDto> {
    return this.transition(
      actor,
      id,
      body.expectedVersion,
      ['draft'],
      'submit',
      async (tx, row) => {
        if (!row.bodyText.trim())
          throw unprocessable(
            KNOWLEDGE_ERROR.EMPTY_ARTICLE,
            'Write the article before submitting it for review',
          );
        if (body.reviewerMembershipId) {
          if (body.reviewerMembershipId === row.authorMembershipId)
            throw unprocessable(
              KNOWLEDGE_ERROR.SELF_REVIEW,
              'The author cannot review their own article',
              {
                field: 'reviewerMembershipId',
              },
            );
          const m = await tx.membership.findFirst({
            where: {
              id: body.reviewerMembershipId,
              organizationId: actor.organizationId,
              status: 'active',
            },
            select: { id: true, userId: true },
          });
          if (!m)
            throw unprocessable(
              ORG_ERROR.REFERENCE_INVALID,
              'The reviewer is not an active member',
              {
                field: 'reviewerMembershipId',
              },
            );
          // The reviewer must be able to read AND review at the document's own scope, today.
          const access = (await principalsFor(tx, actor.organizationId, [m.userId])).get(m.userId);
          const resource = this.res(actor, row.departmentId);
          if (
            !access ||
            !can(access.principal, 'knowledge.read', resource) ||
            !can(access.principal, 'knowledge.manage', resource)
          )
            throw unprocessable(
              KNOWLEDGE_ERROR.REVIEWER_NOT_ELIGIBLE,
              'The reviewer cannot review articles in this scope',
              { field: 'reviewerMembershipId' },
            );
        }
        return {
          status: 'in_review',
          reviewerMembershipId: body.reviewerMembershipId ?? null,
          submittedAt: new Date(),
          reviewNote: null,
          reviewedAt: null,
        };
      },
      'article',
    );
  }

  /** in_review -> published (approve) or back to draft (reject). Maker-checker. */
  review(actor: Actor, id: string, body: ReviewBody): Promise<DocumentDetailDto> {
    return this.transition(
      actor,
      id,
      body.expectedVersion,
      ['in_review'],
      'review',
      async (_tx, row) => {
        if (row.authorMembershipId === actor.membershipId)
          throw new ForbiddenException({
            code: KNOWLEDGE_ERROR.SELF_REVIEW,
            message: 'You cannot review your own article',
          });
        if (row.reviewerMembershipId && row.reviewerMembershipId !== actor.membershipId)
          throw new ForbiddenException({
            code: KNOWLEDGE_ERROR.NOT_REVIEWER,
            message: 'Another member was asked to review this article',
          });
        const now = new Date();
        return body.decision === 'approve'
          ? {
              status: 'published',
              reviewerMembershipId: actor.membershipId,
              reviewedAt: now,
              publishedAt: now,
              reviewNote: body.note ?? null,
            }
          : {
              status: 'draft',
              reviewerMembershipId: actor.membershipId,
              reviewedAt: now,
              reviewNote: body.note ?? null,
            };
      },
      'article',
    );
  }

  archive(actor: Actor, id: string, body: VersionBody): Promise<DocumentDetailDto> {
    return this.transition(
      actor,
      id,
      body.expectedVersion,
      ['draft', 'published'],
      'archive',
      async () => ({
        status: 'archived',
      }),
    );
  }

  /** Reopens a published or archived article as a draft (it must be reviewed again). */
  revise(actor: Actor, id: string, body: VersionBody): Promise<DocumentDetailDto> {
    return this.transition(
      actor,
      id,
      body.expectedVersion,
      ['published', 'archived'],
      'revise',
      async () => ({
        status: 'draft',
        reviewerMembershipId: null,
        reviewedAt: null,
        publishedAt: null,
      }),
      'article',
    );
  }

  // ---- search ------------------------------------------------------------------------------------

  /**
   * Search over titles and bodies through the search adapter (PostgreSQL full-text by default, Meilisearch when the
   * tenant's flag is on). The tenant and permission filters are mandatory adapter arguments, so non-readable rows
   * never come back as candidates; each candidate is then re-checked against the live per-record rule and the
   * database row, so a stale index can never leak a title.
   */
  async search(actor: Actor, q: SearchQuery): Promise<{ items: SearchHitDto[] }> {
    const useMeili = await this.searchBackend.useMeilisearch(actor.organizationId);
    return this.run(actor, async (tx) => {
      const read = visibleDepartments(actor.principal, ['knowledge.read']);
      if (read !== 'all' && read.departmentIds.length === 0) return { items: [] };
      const manage = visibleDepartments(actor.principal, ['knowledge.manage']);
      const hits = await this.searchBackend.candidates(
        tx,
        {
          organizationId: actor.organizationId,
          visibility: { membershipId: actor.membershipId, read, manage },
          q: q.q,
          limit: q.limit,
          ...(q.kind ? { kind: q.kind } : {}),
        },
        useMeili,
      );
      if (!hits.length) return { items: [] };
      const rows = await tx.knowledgeDocument.findMany({
        where: { organizationId: actor.organizationId, id: { in: hits.map((h) => h.id) } },
      });
      const byId = new Map(rows.map((r) => [r.id, r]));
      const items: SearchHitDto[] = [];
      for (const h of hits) {
        const r = byId.get(h.id);
        if (!r || !this.canSee(actor, r)) continue;
        items.push({
          id: r.id,
          title: r.title,
          kind: r.kind as SearchHitDto['kind'],
          status: r.status as DocumentStatus,
          folderId: r.folderId,
          snippet: h.snippet.replace(/\s+/g, ' ').trim(),
          rank: h.rank,
        });
      }
      return { items };
    });
  }
}
