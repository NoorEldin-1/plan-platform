import { HttpException, Inject, Injectable, Logger } from '@nestjs/common';
import { setTenantContext, type PrismaClient, type Tx } from '@plan/database';
import { can, orgResource } from '@plan/permissions';
import { openToken, sealToken } from '@plan/social-connectors';
import {
  applyOneOs,
  isLate,
  oneOsPayload,
  oneOsPost,
  oneOsSlot,
  type OneOsConnectBody,
  type OneOsPost,
  type OneOsSendBody,
  type PlanStatus,
  type PlanVersionBody,
} from '@plan/validation';
import { DB } from '../../database/database.module.js';
import type { Actor } from '../organizations/actor.js';
import { recordChange } from '../organizations/audit.js';
import { authorize } from '../organizations/authz.js';
import { conflict, staleVersion, unprocessable } from '../organizations/errors.js';
import { PlanAccess, toDay } from './content-plan.access.js';
import { OneOsClient, OneOsError, type OneOsFailure } from './one-os.client.js';
import { ONE_OS_RUNTIME, type OneOsRuntime } from './one-os.config.js';
import { oneOsHash, resultOf, sourceOf } from './one-os.source.js';
import { PlanPostsService, type PlanPostDto, type PostRow } from './posts.service.js';

export interface OneOsStatusDto {
  /** This server knows where One OS is. When false nothing of the link is shown. */
  available: boolean;
  connected: boolean;
  workspaceName: string | null;
  /** The last characters of the key, to tell keys apart. The key itself is never given back. */
  keyHint: string | null;
  connectedAt: string | null;
  syncedAt: string | null;
  /** Why the last read failed, or null. */
  problem: OneOsFailure | null;
  canManage: boolean;
  canSend: boolean;
}
export type OneOsSendCode =
  | 'NOT_READY'
  | 'CHANNEL_REQUIRED'
  | 'HEADING_REQUIRED'
  | 'DATE_PASSED'
  | 'ALREADY_PUBLISHED'
  | 'NOT_FOUND'
  | 'ONE_OS_KEY'
  | 'ONE_OS_REJECTED'
  | 'ONE_OS_GONE'
  | 'ONE_OS_BUSY'
  | 'ONE_OS_UNAVAILABLE';
export interface OneOsSendResult {
  postId: string;
  ok: boolean;
  /** Set when it was not sent; `message` holds the words of One OS when it gave a reason. */
  code: OneOsSendCode | null;
  message: string | null;
  post: PlanPostDto | null;
}
export interface OneOsSyncResult {
  read: number;
  changed: number;
  failed: number;
}

const codeOf = (kind: OneOsFailure): OneOsSendCode =>
  `ONE_OS_${kind.toUpperCase()}` as OneOsSendCode;
const aad = (organizationId: string): string => `one-os:${organizationId}`;
/** Pages of one read; what is left waits for the next one. */
const MAX_PAGES = 20;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * The link to One OS, which publishes the posts. A person sends posts that are ready; status, links and numbers come
 * back by reading what changed there. No database transaction is open while One OS is being called.
 */
@Injectable()
export class OneOsService {
  private readonly logger = new Logger(OneOsService.name);

  constructor(
    @Inject(DB) private readonly db: PrismaClient,
    @Inject(ONE_OS_RUNTIME) private readonly runtime: OneOsRuntime | null,
    private readonly access: PlanAccess,
    private readonly posts: PlanPostsService,
  ) {}

  private on(): OneOsRuntime {
    if (!this.runtime)
      throw new HttpException(
        { code: 'ONE_OS_NOT_SET_UP', message: 'One OS is not set up on this server' },
        503,
      );
    return this.runtime;
  }

  private canManage(actor: Actor): boolean {
    return can(actor.principal, 'integration.manage', orgResource(actor.organizationId));
  }

  async status(actor: Actor): Promise<OneOsStatusDto> {
    const canManage = this.canManage(actor);
    if (!canManage) this.access.assertRead(actor);
    const c = this.runtime
      ? await this.access.run(actor, (tx) =>
          tx.oneOsConnection.findUnique({ where: { organizationId: actor.organizationId } }),
        )
      : null;
    return {
      available: this.runtime !== null,
      connected: c !== null,
      workspaceName: c?.workspaceName ?? null,
      keyHint: canManage ? (c?.keyHint ?? null) : null,
      connectedAt: c?.connectedAt.toISOString() ?? null,
      syncedAt: c?.syncedAt?.toISOString() ?? null,
      problem: (c?.problem as OneOsFailure | null | undefined) ?? null,
      canManage,
      canSend: c !== null && this.access.canWrite(actor),
    };
  }

  /** Tries the key first: a key that does not work is never stored. */
  async connect(actor: Actor, body: OneOsConnectBody): Promise<OneOsStatusDto> {
    authorize(actor.principal, 'integration.manage', orgResource(actor.organizationId));
    const runtime = this.on();
    let workspace: { id: string; name: string };
    try {
      ({ workspace } = await new OneOsClient({ ...runtime, apiKey: body.apiKey }).account());
    } catch (e) {
      if (!(e instanceof OneOsError)) throw e;
      throw e.kind === 'key'
        ? unprocessable('ONE_OS_KEY', 'One OS does not accept this key', { field: 'apiKey' })
        : unprocessable('ONE_OS_UNAVAILABLE', 'One OS did not answer as expected');
    }
    const organizationId = actor.organizationId;
    await this.access.run(actor, async (tx) => {
      const before = await tx.oneOsConnection.findUnique({ where: { organizationId } });
      const now = new Date();
      const data = {
        keyCiphertext: sealToken(runtime.keyring, body.apiKey, aad(organizationId)),
        keyHint: body.apiKey.slice(-4),
        workspaceId: workspace.id,
        workspaceName: workspace.name,
        connectedByMembershipId: actor.membershipId,
        connectedAt: now,
        nextSyncAt: now,
        problem: null,
        // A new key of the same workspace goes on where the old one stopped; otherwise a month back, so that what
        // happened while nothing was connected is not lost.
        ...(before?.workspaceId === workspace.id
          ? {}
          : { changedSince: new Date(now.getTime() - 30 * 86_400_000), syncedAt: null }),
      };
      await tx.oneOsConnection.upsert({
        where: { organizationId },
        create: { organizationId, ...data },
        update: data,
      });
      // The posts of another workspace are not there: they are sent as new ones.
      if (before && before.workspaceId !== workspace.id)
        await tx.contentPlanPost.updateMany({
          where: { organizationId, externalRef: { not: null } },
          data: { externalRef: null, externalUrl: null, externalHash: null },
        });
      await recordChange(tx, actor, {
        operation: 'content_plan.one_os_connect',
        resourceType: 'one_os_connection',
        resourceId: organizationId,
        summary: { workspace: workspace.name, keyHint: data.keyHint, replaced: before !== null },
      });
    });
    return this.status(actor);
  }

  async disconnect(actor: Actor): Promise<OneOsStatusDto> {
    authorize(actor.principal, 'integration.manage', orgResource(actor.organizationId));
    await this.access.run(actor, async (tx) => {
      const { count } = await tx.oneOsConnection.deleteMany({
        where: { organizationId: actor.organizationId },
      });
      if (count > 0)
        await recordChange(tx, actor, {
          operation: 'content_plan.one_os_disconnect',
          resourceType: 'one_os_connection',
          resourceId: actor.organizationId,
          summary: {},
        });
    });
    return this.status(actor);
  }

  private async client(tx: Tx, organizationId: string): Promise<OneOsClient | null> {
    const runtime = this.on();
    const c = await tx.oneOsConnection.findUnique({ where: { organizationId } });
    return c
      ? new OneOsClient({
          ...runtime,
          apiKey: openToken(runtime.keyring, c.keyCiphertext, aad(organizationId)),
        })
      : null;
  }
  private async mustClient(actor: Actor): Promise<OneOsClient> {
    const client = await this.access.run(actor, (tx) => this.client(tx, actor.organizationId));
    if (!client) throw conflict('ONE_OS_NOT_CONNECTED', 'Connect One OS first');
    return client;
  }

  /**
   * Sends ready posts, and the changes of posts that are already there. Each post stands for itself: one that is
   * refused stays as it was and says why. Sending twice never makes a second post in One OS.
   */
  async send(actor: Actor, body: OneOsSendBody): Promise<{ results: OneOsSendResult[] }> {
    this.access.assertWrite(actor);
    const client = await this.mustClient(actor);
    const results: OneOsSendResult[] = [];
    let stop: OneOsFailure | null = null;
    for (const postId of body.postIds) {
      const no = (code: OneOsSendCode, message = ''): OneOsSendResult => ({
        postId,
        ok: false,
        code,
        message: message || null,
        post: null,
      });
      if (stop) {
        results.push(no(codeOf(stop)));
        continue;
      }
      try {
        results.push(await this.sendOne(actor, client, postId, no));
      } catch (e) {
        if (!(e instanceof OneOsError)) throw e;
        results.push(no(codeOf(e.kind), e.message && e.kind === 'rejected' ? e.message : ''));
        // The next post would meet the same wall.
        if (e.kind !== 'rejected' && e.kind !== 'gone') stop = e.kind;
      }
    }
    return { results };
  }

  private async sendOne(
    actor: Actor,
    client: OneOsClient,
    postId: string,
    no: (code: OneOsSendCode) => OneOsSendResult,
  ): Promise<OneOsSendResult> {
    const found = await this.access.run(actor, async (tx) => {
      const scope = await this.access.scope(tx, actor);
      const row = await tx.contentPlanPost.findFirst({
        where: {
          id: postId,
          organizationId: actor.organizationId,
          archivedAt: null,
          ...scope.where,
        },
        include: { channels: true },
      });
      return row ? { row, timeZone: await this.access.timeZone(tx, actor) } : null;
    });
    if (!found) return no('NOT_FOUND');
    const { row, timeZone } = found;
    const source = sourceOf(row);
    const payload = oneOsPayload(source, timeZone);
    const hash = oneOsHash(payload);
    const status = row.status as PlanStatus;
    if (status === 'published') return no('ALREADY_PUBLISHED');
    if (status === 'idea' || (!row.externalRef && status !== 'ready')) return no('NOT_READY');
    if (row.heading === '') return no('HEADING_REQUIRED');
    if (row.channels.length === 0) return no('CHANNEL_REQUIRED');
    // Sent now, a time in the past would go out at once: that has to be somebody's decision.
    if (isLate({ ...source, status: 'ready' }, new Date(), timeZone)) return no('DATE_PASSED');

    let remote: OneOsPost;
    if (!row.externalRef) remote = await client.create(payload);
    else
      remote = await client.update(row.externalRef, payload).catch((e: unknown) => {
        // Deleted there in the meantime: it is sent again as a new one.
        if (e instanceof OneOsError && e.kind === 'gone') return client.create(payload);
        throw e;
      });
    const post = await this.access.run(actor, async (tx) => {
      const now = await tx.contentPlanPost.findFirst({
        where: { id: postId, organizationId: actor.organizationId },
        include: { channels: true },
      });
      if (!now) return null;
      await this.save(tx, now, remote, { externalRef: remote.id, externalHash: hash });
      await recordChange(tx, actor, {
        operation: 'content_plan.one_os_send',
        resourceType: 'content_plan_post',
        resourceId: postId,
        summary: { heading: row.heading, oneOsId: remote.id, again: row.externalRef !== null },
        eventType: 'content_plan.post_updated',
      });
      return this.posts.dto(tx, actor, postId);
    });
    return { postId, ok: true, code: null, message: null, post };
  }

  /** Takes a post out of One OS again; here it is ready once more. */
  async takeBack(actor: Actor, id: string, body: PlanVersionBody): Promise<PlanPostDto> {
    this.access.assertWrite(actor);
    const row = await this.access.run(actor, async (tx) =>
      this.posts.load(tx, actor, await this.access.scope(tx, actor), id),
    );
    if (row.version !== body.expectedVersion) throw staleVersion('Post');
    if (!row.externalRef) throw conflict('NOT_IN_ONE_OS', 'The post is not in One OS');
    if (row.channels.some((c) => c.state === 'published'))
      throw conflict('ALREADY_PUBLISHED', 'The post is already out');
    const client = await this.mustClient(actor);
    try {
      await client.remove(row.externalRef);
    } catch (e) {
      if (!(e instanceof OneOsError)) throw e;
      if (e.kind !== 'gone')
        throw e.kind === 'rejected'
          ? conflict('ONE_OS_REJECTED', e.message || 'One OS keeps this post')
          : unprocessable(codeOf(e.kind), 'One OS did not take the post out');
    }
    return this.access.run(actor, async (tx) => {
      await this.clear(tx, row);
      await recordChange(tx, actor, {
        operation: 'content_plan.one_os_take_back',
        resourceType: 'content_plan_post',
        resourceId: id,
        summary: { heading: row.heading, oneOsId: row.externalRef },
        eventType: 'content_plan.post_updated',
      });
      return this.posts.dto(tx, actor, id);
    });
  }

  /** The post is no longer in One OS. */
  private async clear(tx: Tx, row: PostRow): Promise<void> {
    const waiting = ['sent', 'scheduled', 'failed'].includes(row.status);
    if (waiting)
      await tx.contentPlanChannel.updateMany({
        where: { organizationId: row.organizationId, postId: row.id, state: 'failed' },
        data: { state: 'pending', error: null },
      });
    await tx.contentPlanPost.update({
      where: { id: row.id },
      data: {
        externalRef: null,
        externalUrl: null,
        externalHash: null,
        ...(waiting && !row.channels.some((c) => c.state === 'published')
          ? { status: 'ready' }
          : {}),
        version: { increment: 1 },
      },
    });
  }

  /** Stores what One OS says about a post; nothing is written (and no version used up) when it says nothing new. */
  private async save(
    tx: Tx,
    row: PostRow,
    remote: OneOsPost,
    sent?: { externalRef: string; externalHash: string },
  ): Promise<boolean> {
    if (remote.status === 'deleted') {
      await this.clear(tx, row);
      return true;
    }
    const { timeZone } = await tx.organization.findUniqueOrThrow({
      where: { id: row.organizationId },
      select: { timeZone: true },
    });
    const source = sourceOf(row);
    const known = sent?.externalHash ?? row.externalHash;
    const unsent = oneOsHash(oneOsPayload(source, timeZone)) !== known;
    const before = resultOf(row);
    const after = applyOneOs(before, remote);
    // A new slot over there is taken over, unless somebody changed the post here and has not sent it yet.
    const slot = (unsent ? null : oneOsSlot(remote, timeZone)) ?? {
      plannedDate: source.plannedDate,
      plannedTime: source.plannedTime,
    };
    const moved =
      slot.plannedDate !== source.plannedDate || slot.plannedTime !== source.plannedTime;
    if (!sent && !moved && JSON.stringify(after) === JSON.stringify(before)) return false;
    // What came from One OS is no change made here, so the fingerprint follows it.
    const hash = unsent
      ? known
      : oneOsHash(oneOsPayload({ ...source, ...slot, designUrl: after.designUrl }, timeZone));
    await tx.contentPlanPost.update({
      where: { id: row.id },
      data: {
        status: after.status,
        externalUrl: after.externalUrl,
        designUrl: after.designUrl,
        externalHash: hash,
        ...(moved ? { plannedDate: toDay(slot.plannedDate), plannedTime: slot.plannedTime } : {}),
        ...(sent ? { externalRef: sent.externalRef } : {}),
        version: { increment: 1 },
      },
    });
    for (const [i, c] of after.channels.entries()) {
      if (JSON.stringify(c) === JSON.stringify(before.channels[i])) continue;
      await tx.contentPlanChannel.update({
        where: { id: row.channels[i]!.id },
        data: {
          state: c.state,
          url: c.url,
          error: c.error,
          publishedAt:
            c.state === 'published' ? (c.publishedAt ? new Date(c.publishedAt) : new Date()) : null,
          views: c.views,
          engagement: c.engagement,
        },
      });
    }
    return true;
  }

  /** Reads what changed in One OS for one organization, when it is due. Safe with several API instances. */
  async sync(organizationId: string, now: Date = new Date()): Promise<OneOsSyncResult | null> {
    const runtime = this.on();
    const run = <T>(fn: (tx: Tx) => Promise<T>): Promise<T> =>
      // Nobody is signed in here: the organization alone is the context.
      this.db.$transaction(async (tx) => {
        await setTenantContext(tx, { orgId: organizationId });
        return fn(tx);
      });
    const start = await run(async (tx) => {
      const claimed = await tx.oneOsConnection.updateMany({
        where: { organizationId, nextSyncAt: { lte: now } },
        data: { nextSyncAt: new Date(now.getTime() + runtime.syncEveryMs) },
      });
      if (claimed.count === 0) return null;
      const c = await tx.oneOsConnection.findUniqueOrThrow({ where: { organizationId } });
      return { client: await this.client(tx, organizationId), since: c.changedSince };
    });
    if (!start?.client) return null;
    const result: OneOsSyncResult = { read: 0, changed: 0, failed: 0 };
    let since = start.since;
    let problem: OneOsFailure | null = null;
    try {
      let cursor: string | undefined;
      for (let page = 0; page < MAX_PAGES; page++) {
        const answer = await start.client.changes(start.since, cursor);
        for (const item of answer.items) {
          result.read += 1;
          const parsed = oneOsPost.safeParse(item);
          if (!parsed.success) {
            result.failed += 1;
            continue;
          }
          if (await run((tx) => this.receive(tx, organizationId, parsed.data))) result.changed += 1;
          const at = new Date(parsed.data.updated_at);
          // Never past our own clock: a wrong date there must not hide every later change.
          if (at > since && at <= now) since = at;
        }
        cursor = answer.next_cursor ?? undefined;
        if (!cursor) break;
      }
    } catch (e) {
      if (!(e instanceof OneOsError)) throw e;
      problem = e.kind;
    }
    if (result.failed > 0)
      this.logger.warn(`One OS sent ${result.failed} posts that were not understood`);
    await run((tx) =>
      tx.oneOsConnection.updateMany({
        where: { organizationId },
        data: { changedSince: since, problem, ...(problem ? {} : { syncedAt: now }) },
      }),
    );
    return result;
  }

  private async receive(tx: Tx, organizationId: string, remote: OneOsPost): Promise<boolean> {
    if (!remote.external_id || !UUID.test(remote.external_id)) return false;
    const row = await tx.contentPlanPost.findFirst({
      where: { id: remote.external_id, organizationId, externalRef: remote.id, archivedAt: null },
      include: { channels: true },
    });
    return row ? this.save(tx, row, remote) : false;
  }
}
