import { HttpException, Injectable } from '@nestjs/common';
import type { Prisma, Tx } from '@plan/database';
import {
  createPlanPostBody,
  fold,
  IMPORT_MAX_ROWS,
  planImportRowData,
  rowIssues,
  type CommitPlanImportBody,
  type CreatePlanImportBody,
  type PlanImportRowData,
  type RowIssue,
  type StagePlanRowsBody,
} from '@plan/validation';
import type { Actor } from '../organizations/actor.js';
import { recordChange } from '../organizations/audit.js';
import { conflict, notFound, unprocessable } from '../organizations/errors.js';
import { dayOf, PlanAccess, toDay, type PlanScope } from './content-plan.access.js';
import { PlanPostsService, type PlanPostDto } from './posts.service.js';

export interface ImportPreviewRow {
  rowNo: number;
  issues: RowIssue[];
  duplicate: null | {
    kind: 'id' | 'content' | 'in_file';
    postId: string | null;
    rowNo: number | null;
  };
  suggested: 'insert' | 'update' | 'skip';
}
export interface ImportPreviewDto {
  rows: ImportPreviewRow[];
  /** The posts the duplicates point to, to compare old and new values. */
  posts: PlanPostDto[];
}
export interface ImportResultDto {
  id: string;
  status: 'staged' | 'committed' | 'undone';
  fileName: string;
  inserted: number;
  updated: number;
  skipped: number;
  /** First planned date among the imported posts. */
  firstDate: string | null;
  notImported: { rowNo: number; reason: string }[];
  /** Undo only: posts changed since the import, left as they are. */
  kept?: { rowNo: number; postId: string }[];
}

type ImportRow = Prisma.ContentPlanImportGetPayload<object>;
type StagedRow = Prisma.ContentPlanImportRowGetPayload<object>;
type PostRow = Prisma.ContentPlanPostGetPayload<{ include: { channels: true } }>;
interface CheckedRow extends ImportPreviewRow {
  staged: StagedRow;
  data: PlanImportRowData | null;
}

/** Commit and undo of a full file touch thousands of rows in one transaction. */
const LONG_TX_MS = 60_000;
const STALE_DAYS = 7;
const notStaged = () => conflict('IMPORT_NOT_STAGED', 'This import was already finished');

/** Spreadsheet import: rows are staged, checked and only then written, in one transaction that can be undone. */
@Injectable()
export class PlanImportsService {
  constructor(
    private readonly access: PlanAccess,
    private readonly posts: PlanPostsService,
  ) {}

  /** An import belongs to the person who started it; for anyone else it does not exist. */
  private async load(tx: Tx, actor: Actor, id: string): Promise<ImportRow> {
    const row = await tx.contentPlanImport.findFirst({
      where: {
        id,
        organizationId: actor.organizationId,
        createdByMembershipId: actor.membershipId,
      },
    });
    if (!row) throw notFound('Import');
    return row;
  }

  async lastMapping(actor: Actor, signature: string): Promise<{ mapping: Prisma.JsonValue }> {
    this.access.assertWrite(actor);
    return this.access.run(actor, async (tx) => {
      const row = await tx.contentPlanImport.findFirst({
        where: {
          organizationId: actor.organizationId,
          createdByMembershipId: actor.membershipId,
          headerSignature: signature,
          status: { not: 'staged' },
        },
        orderBy: { createdAt: 'desc' },
        select: { mapping: true },
      });
      return { mapping: row?.mapping ?? null };
    });
  }

  async start(actor: Actor, body: CreatePlanImportBody): Promise<ImportResultDto> {
    this.access.assertWrite(actor);
    return this.access.run(actor, async (tx) => {
      const old = await tx.contentPlanImport.findMany({
        where: {
          organizationId: actor.organizationId,
          createdByMembershipId: actor.membershipId,
          status: 'staged',
          createdAt: { lt: new Date(Date.now() - STALE_DAYS * 86_400_000) },
        },
        select: { id: true },
      });
      if (old.length > 0) {
        const importId = { in: old.map((o) => o.id) };
        const organizationId = actor.organizationId;
        await tx.contentPlanImportRow.deleteMany({ where: { organizationId, importId } });
        await tx.contentPlanImport.deleteMany({
          where: { organizationId, id: importId, status: 'staged' },
        });
      }
      const row = await tx.contentPlanImport.create({
        data: {
          organizationId: actor.organizationId,
          createdByMembershipId: actor.membershipId,
          fileName: body.fileName,
          sheetName: body.sheetName,
          headerSignature: body.headerSignature,
          mapping: body.mapping as Prisma.InputJsonValue,
        },
      });
      return this.result(tx, row);
    });
  }

  async stage(actor: Actor, id: string, body: StagePlanRowsBody): Promise<{ rows: number }> {
    this.access.assertWrite(actor);
    return this.access.run(actor, async (tx) => {
      await this.load(tx, actor, id);
      // Held until commit, so rows cannot slip into an import that is being finished.
      const locked = await tx.$queryRaw<{ status: string }[]>`
        SELECT "status" FROM "content_plan_imports" WHERE "id" = ${id}::uuid FOR UPDATE`;
      if (locked[0]?.status !== 'staged') throw notStaged();
      const rows = new Map(body.rows.map((r) => [r.rowNo, r]));
      const where = { organizationId: actor.organizationId, importId: id };
      await tx.contentPlanImportRow.deleteMany({
        where: { ...where, rowNo: { in: [...rows.keys()] } },
      });
      await tx.contentPlanImportRow.createMany({
        data: [...rows.values()].map((r) => ({
          ...where,
          rowNo: r.rowNo,
          postId: r.postId ?? null,
          data: storable(r.data),
        })),
      });
      const count = await tx.contentPlanImportRow.count({ where });
      if (count > IMPORT_MAX_ROWS) {
        throw unprocessable('IMPORT_TOO_LARGE', `An import holds at most ${IMPORT_MAX_ROWS} rows`);
      }
      return { rows: count };
    });
  }

  async preview(actor: Actor, id: string): Promise<ImportPreviewDto> {
    this.access.assertWrite(actor);
    return this.access.run(actor, async (tx) => {
      const row = await this.load(tx, actor, id);
      if (row.status !== 'staged') throw notStaged();
      const { rows, posts } = await this.check(tx, actor, await this.access.scope(tx, actor), id);
      const wanted = new Set(rows.flatMap((r) => r.duplicate?.postId ?? []));
      return {
        rows: rows.map(({ rowNo, issues, duplicate, suggested }) => ({
          rowNo,
          issues,
          duplicate,
          suggested,
        })),
        posts: await this.posts.toDtos(
          tx,
          actor,
          [...posts.values()].filter((p) => wanted.has(p.id)),
        ),
      };
    });
  }

  /** The same rules for the preview and for the commit. */
  private async check(tx: Tx, actor: Actor, scope: PlanScope, importId: string) {
    const organizationId = actor.organizationId;
    const staged = await tx.contentPlanImportRow.findMany({
      where: { organizationId, importId },
      orderBy: { rowNo: 'asc' },
    });
    const parsed = staged.map((s) => {
      const r = planImportRowData.safeParse(s.data);
      return r.success ? r.data : null;
    });
    const ids = staged.flatMap((s) => s.postId ?? []);
    const days = [...new Set(parsed.flatMap((d) => d?.plannedDate ?? []))].map(toDay);
    const found = await tx.contentPlanPost.findMany({
      where: {
        organizationId,
        archivedAt: null,
        AND: [scope.where, { OR: [{ id: { in: ids } }, { plannedDate: { in: days } }] }],
      },
      include: { channels: true },
      orderBy: { createdAt: 'asc' },
    });
    const posts = new Map(found.map((p) => [p.id, p]));
    const byContent = new Map<string, string>();
    for (const p of found) {
      const key = contentKey(dayOf(p.plannedDate), p.projectId, p.product, p.heading);
      if (key && !byContent.has(key)) byContent.set(key, p.id);
    }
    const owners = new Set(
      (
        await tx.membership.findMany({
          where: {
            organizationId,
            status: 'active',
            id: { in: parsed.flatMap((d) => d?.ownerMembershipId ?? []) },
          },
          select: { id: true },
        })
      ).map((m) => m.id),
    );

    const firstRow = new Map<string, number>();
    const rows = staged.map((s, i): CheckedRow => {
      const data = parsed[i] ?? null;
      const existing = s.postId ? posts.get(s.postId) : undefined;
      const issues = rowIssues(s.data as Record<string, unknown>, s.postId !== null);
      const error = (code: RowIssue['code'], field: RowIssue['field']) =>
        issues.push({ level: 'error', code, field });
      // One answer for unknown, deleted and hidden posts or projects: nothing is given away.
      if (s.postId && !existing) error('post_unknown', 'id');
      if (data?.projectId && !scope.projectIds.has(data.projectId))
        error('target_unknown', 'target');
      if (data?.ownerMembershipId && !owners.has(data.ownerMembershipId))
        error('owner_unknown', 'owner');

      const key = data?.plannedDate
        ? contentKey(data.plannedDate, data.projectId ?? null, data.product ?? null, data.heading)
        : null;
      const marks = [s.postId ? `id:${s.postId}` : null, key].filter((m): m is string => !!m);
      const earlier = marks.map((m) => firstRow.get(m)).find((n) => n !== undefined);
      for (const m of marks) if (!firstRow.has(m)) firstRow.set(m, s.rowNo);
      const same = key ? byContent.get(key) : undefined;
      const duplicate: ImportPreviewRow['duplicate'] =
        earlier !== undefined
          ? { kind: 'in_file', postId: existing?.id ?? null, rowNo: earlier }
          : existing
            ? { kind: 'id', postId: existing.id, rowNo: null }
            : same
              ? { kind: 'content', postId: same, rowNo: null }
              : null;
      const bad = data === null || issues.some((x) => x.level === 'error');
      const suggested = bad
        ? 'skip'
        : duplicate === null
          ? 'insert'
          : duplicate.kind === 'id'
            ? 'update'
            : 'skip';
      return { rowNo: s.rowNo, issues, duplicate, suggested, staged: s, data };
    });
    return { rows, posts };
  }

  async commit(actor: Actor, id: string, body: CommitPlanImportBody): Promise<ImportResultDto> {
    this.access.assertWrite(actor);
    return this.access.run(
      actor,
      async (tx) => {
        const file = await this.load(tx, actor, id);
        // Claimed first: a second click or a retry after a lost answer cannot import the file again.
        const claimed = await tx.contentPlanImport.updateMany({
          where: { id, organizationId: actor.organizationId, status: 'staged' },
          data: { status: 'committed', committedAt: new Date() },
        });
        if (claimed.count === 0) throw notStaged();
        const scope = await this.access.scope(tx, actor);
        const { rows, posts } = await this.check(tx, actor, scope, id);
        const decisions = new Map(body.decisions.map((d) => [d.rowNo, d.action]));
        const updatedPosts = new Set<string>();
        const counts = { inserted: 0, updated: 0, skipped: 0 };
        const newPosts: Prisma.ContentPlanPostCreateManyInput[] = [];
        const newChannels: Prisma.ContentPlanChannelCreateManyInput[] = [];

        for (const row of rows) {
          const settle = async (
            outcome: 'inserted' | 'updated' | 'skipped',
            data: Prisma.ContentPlanImportRowUncheckedUpdateInput,
          ) => {
            counts[outcome]++;
            await tx.contentPlanImportRow.update({
              where: { id: row.staged.id },
              data: { outcome, ...data },
            });
          };
          const skip = (reason: string) => settle('skipped', { reason });
          const action = decisions.get(row.rowNo);
          const error = row.issues.find((i) => i.level === 'error');
          if (error || !row.data) {
            await skip(error?.code ?? 'too_long');
            continue;
          }
          if (!action) {
            await skip('no_decision');
            continue;
          }
          if (action === 'skip') {
            await skip('ignored');
            continue;
          }
          try {
            if (action === 'insert') {
              const { rating, ...rest } = row.data;
              const made = this.posts.prepare(actor, createPlanPostBody.parse(rest));
              newPosts.push({ ...made.post, rating: rating ?? null, importId: id });
              newChannels.push(...made.channels);
              await settle('inserted', { postId: made.post.id, resultVersion: 1 });
              continue;
            }
            const before = row.duplicate?.postId ? posts.get(row.duplicate.postId) : undefined;
            if (!before) {
              await skip('nothing_to_update');
              continue;
            }
            if (updatedPosts.has(before.id)) {
              await skip('duplicate_in_file');
              continue;
            }
            await this.posts.updateInTx(tx, actor, scope, before, {
              expectedVersion: before.version,
              ...changedFields(before, row.data),
            });
            updatedPosts.add(before.id);
            await settle('updated', {
              postId: before.id,
              resultVersion: before.version + 1,
              before: JSON.parse(JSON.stringify(before)) as Prisma.InputJsonValue,
            });
          } catch (e) {
            // Rules are checked before anything is written, so the transaction is still good.
            const code = ruleCode(e);
            if (!code) throw e;
            await skip(code);
          }
        }
        if (newPosts.length > 0) await tx.contentPlanPost.createMany({ data: newPosts });
        if (newChannels.length > 0) await tx.contentPlanChannel.createMany({ data: newChannels });
        const done = await tx.contentPlanImport.update({ where: { id }, data: counts });
        await recordChange(tx, actor, {
          operation: 'content_plan.import_commit',
          resourceType: 'content_plan_import',
          resourceId: id,
          summary: { fileName: file.fileName, ...counts },
          eventType: 'content_plan.imported',
        });
        return this.result(tx, done);
      },
      LONG_TX_MS,
    );
  }

  async undo(actor: Actor, id: string): Promise<ImportResultDto> {
    this.access.assertWrite(actor);
    return this.access.run(
      actor,
      async (tx) => {
        const organizationId = actor.organizationId;
        const file = await this.load(tx, actor, id);
        const claimed = await tx.contentPlanImport.updateMany({
          where: { id, organizationId, status: 'committed' },
          data: { status: 'undone', undoneAt: new Date() },
        });
        if (claimed.count === 0)
          throw conflict('IMPORT_NOT_COMMITTED', 'There is no finished import to undo');
        const rows = await tx.contentPlanImportRow.findMany({
          where: { organizationId, importId: id, outcome: { in: ['inserted', 'updated'] } },
          orderBy: { rowNo: 'asc' },
        });
        const kept: { rowNo: number; postId: string }[] = [];

        const inserted = rows.filter((r) => r.outcome === 'inserted');
        const untouched = new Set(
          (
            await tx.contentPlanPost.findMany({
              where: { organizationId, importId: id, version: 1, archivedAt: null },
              select: { id: true },
            })
          ).map((p) => p.id),
        );
        await tx.contentPlanPost.updateMany({
          where: { organizationId, id: { in: [...untouched] }, version: 1, archivedAt: null },
          data: { archivedAt: new Date(), version: { increment: 1 } },
        });
        for (const r of inserted)
          if (!untouched.has(r.postId!)) kept.push({ rowNo: r.rowNo, postId: r.postId! });

        for (const r of rows.filter((x) => x.outcome === 'updated')) {
          const before = r.before as unknown as Snapshot;
          const { channels, id: postId, organizationId: _o, version: _v, ...fields } = before;
          const res = await tx.contentPlanPost.updateMany({
            where: { id: postId, organizationId, version: r.resultVersion!, archivedAt: null },
            data: { ...fields, updatedAt: new Date(), version: { increment: 1 } },
          });
          if (res.count === 0) {
            kept.push({ rowNo: r.rowNo, postId });
            continue;
          }
          await tx.contentPlanChannel.deleteMany({ where: { organizationId, postId } });
          await tx.contentPlanChannel.createMany({ data: channels });
        }
        await recordChange(tx, actor, {
          operation: 'content_plan.import_undo',
          resourceType: 'content_plan_import',
          resourceId: id,
          summary: {
            fileName: file.fileName,
            undone: rows.length - kept.length,
            kept: kept.length,
          },
          eventType: 'content_plan.import_undone',
        });
        return { ...(await this.result(tx, await this.load(tx, actor, id))), kept };
      },
      LONG_TX_MS,
    );
  }

  async get(actor: Actor, id: string): Promise<ImportResultDto> {
    this.access.assertWrite(actor);
    return this.access.run(actor, async (tx) => this.result(tx, await this.load(tx, actor, id)));
  }

  private async result(tx: Tx, row: ImportRow): Promise<ImportResultDto> {
    const where = { organizationId: row.organizationId, importId: row.id };
    const out = await tx.contentPlanImportRow.findMany({
      where: { ...where, outcome: 'skipped' },
      orderBy: { rowNo: 'asc' },
      select: { rowNo: true, reason: true },
    });
    const done = await tx.contentPlanImportRow.findMany({
      where: { ...where, outcome: { in: ['inserted', 'updated'] } },
      select: { data: true },
    });
    const dates = done
      .map((d) => (d.data as { plannedDate?: string }).plannedDate)
      .filter((d): d is string => !!d)
      .sort();
    return {
      id: row.id,
      status: row.status as ImportResultDto['status'],
      fileName: row.fileName,
      inserted: row.inserted,
      updated: row.updated,
      skipped: row.skipped,
      firstDate: dates[0] ?? null,
      notImported: out.map((r) => ({ rowNo: r.rowNo, reason: r.reason ?? 'ignored' })),
    };
  }
}

type Snapshot = Omit<PostRow, 'channels'> & { channels: PostRow['channels'] };

const contentKey = (
  date: string,
  projectId: string | null,
  product: string | null,
  heading: string | undefined,
): string | null =>
  heading ? [date, projectId ?? '', fold(product ?? ''), fold(heading) || heading].join('|') : null;

/** jsonb refuses NUL and half surrogate pairs; the row is still checked field by field afterwards. */
function storable(data: Record<string, unknown>): Prisma.InputJsonValue {
  return JSON.parse(JSON.stringify(data), (_k, v: unknown) =>
    typeof v === 'string' ? v.replace(/\0|\p{Surrogate}/gu, '') : v,
  ) as Prisma.InputJsonValue;
}

/**
 * Drops a status or platform list that says what the post already says: stating them again would reset the
 * publishing marks of each platform.
 */
function changedFields(before: PostRow, data: PlanImportRowData): PlanImportRowData {
  const { status, channels, ...rest } = data;
  const had = before.channels.map((c) => c.channel).sort();
  const names = channels?.map((c) => c.channel).sort();
  const sameSet = names !== undefined && names.join() === had.join();
  const counts = channels?.some((c) => c.views !== undefined || c.engagement !== undefined);
  return {
    ...rest,
    ...(status !== undefined && status !== before.status ? { status } : {}),
    ...(channels !== undefined && (!sameSet || counts) ? { channels } : {}),
  };
}

function ruleCode(e: unknown): string | null {
  if (!(e instanceof HttpException) || e.getStatus() !== 422) return null;
  const body = e.getResponse() as { code?: string };
  return body.code === 'CHANNEL_REQUIRED'
    ? 'channel_required'
    : body.code === 'HEADING_REQUIRED'
      ? 'heading_missing'
      : null;
}
