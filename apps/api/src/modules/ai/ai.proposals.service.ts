import { HttpException, Inject, Injectable } from '@nestjs/common';
import { withTenant, type Prisma, type PrismaClient, type Tx } from '@plan/database';
import { orgResource } from '@plan/permissions';
import { createTask } from '@plan/validation';
import { z } from 'zod';
import { DB } from '../../database/database.module.js';
import { PostsService } from '../content/index.js';
import type { Actor } from '../organizations/actor.js';
import { recordChange, recordDenied } from '../organizations/audit.js';
import { authorize } from '../organizations/authz.js';
import { conflict, notFound } from '../organizations/errors.js';
import { ProjectsService, projectResource } from '../projects/index.js';
import { RisksService } from '../risks/index.js';
import { TasksService } from '../tasks/index.js';
import { proposalHash, type ResourceVersion } from './ai.hash.js';
import {
  AI_FEATURE_ERROR,
  proposalExpired,
  proposalInvalid,
  proposalNotPending,
  proposalStale,
  proposalTampered,
  type ApplyProposalBody,
} from './ai.schemas.js';
import type { Capability, ProposalAction } from './ai.tools.js';

/** How long a proposal can be applied. After that the human has to ask again (the context may have moved on). */
export const PROPOSAL_TTL_MS = 30 * 60 * 1000;
/** How long after expiry an `applying` proposal is considered interrupted. */
export const STUCK_GRACE_MS = 5 * 60 * 1000;
/** Most pending proposals the list returns (each lives 30 minutes, so this is a generous bound). */
const PENDING_LIST_LIMIT = 20;

const uuid = z.guid().transform((s) => s.toLowerCase());
const item = z.strictObject({
  title: z.string().min(1).max(300),
  description: z.string().max(4000),
});

/** The exact payload of each action (validated again when applied: the stored row is not trusted blindly either). */
export const PAYLOADS = {
  'tasks.create': z.strictObject({
    projectId: uuid,
    parentId: uuid.nullable(),
    tasks: z.array(item).min(1).max(15),
  }),
  'risks.create': z.strictObject({
    projectId: uuid,
    ownerMembershipId: uuid,
    risks: z
      .array(
        item.extend({
          probability: z.number().int().min(1).max(5),
          impact: z.number().int().min(1).max(5),
        }),
      )
      .min(1)
      .max(10),
  }),
  'content.create_draft': z.strictObject({
    brandId: uuid,
    campaignId: uuid.nullable(),
    title: z.string().min(1).max(200),
    brief: z.string().max(8000),
    caption: z.string().max(10000),
  }),
} as const satisfies Record<ProposalAction, z.ZodType>;

export type ProposalPayload<A extends ProposalAction> = z.output<(typeof PAYLOADS)[A]>;

export type ProposalStatus = 'pending' | 'applying' | 'applied' | 'rejected' | 'failed' | 'expired';

export interface ProposalDto {
  id: string;
  capability: Capability;
  action: ProposalAction;
  targetType: ResourceVersion['type'];
  targetId: string;
  payload: Record<string, unknown>;
  payloadHash: string;
  resourceVersions: ResourceVersion[];
  /** `expired` is derived: a pending proposal past its expiry. */
  status: ProposalStatus;
  expiresAt: string;
  createdAt: string;
  decidedAt: string | null;
  /** What applying created (`{ type, id }` per record), kept after a partial or interrupted apply too. */
  result: { created: { type: string; id: string }[]; interrupted?: boolean } | null;
}

export interface NewProposal<A extends ProposalAction = ProposalAction> {
  capability: Capability;
  action: A;
  targetType: ResourceVersion['type'];
  targetId: string;
  payload: ProposalPayload<A>;
  resourceVersions: ResourceVersion[];
  usageId: string | null;
}

type Row = Awaited<ReturnType<Tx['aiProposal']['findFirstOrThrow']>>;

function toDto(row: Row, now = new Date()): ProposalDto {
  const status =
    row.status === 'pending' && row.expiresAt <= now ? 'expired' : (row.status as ProposalStatus);
  return {
    id: row.id,
    capability: row.capability as Capability,
    action: row.action as ProposalAction,
    targetType: row.targetType as ResourceVersion['type'],
    targetId: row.targetId,
    payload: row.payload as Record<string, unknown>,
    payloadHash: row.payloadHash,
    resourceVersions: row.resourceVersions as unknown as ResourceVersion[],
    status,
    expiresAt: row.expiresAt.toISOString(),
    createdAt: row.createdAt.toISOString(),
    decidedAt: row.decidedAt?.toISOString() ?? null,
    result: (row.result as ProposalDto['result']) ?? null,
  };
}

/** Current versions of the resources a proposal was built from (missing resources are "changed"). */
export async function changedResources(
  tx: Tx,
  orgId: string,
  versions: readonly ResourceVersion[],
): Promise<{ type: string; id: string }[]> {
  const changed: { type: string; id: string }[] = [];
  for (const v of versions) {
    const where = { id: v.id, organizationId: orgId };
    const row =
      v.type === 'project'
        ? await tx.project.findFirst({ where, select: { version: true } })
        : v.type === 'task'
          ? await tx.task.findFirst({
              where: { ...where, deletedAt: null },
              select: { version: true },
            })
          : await tx.brand.findFirst({ where, select: { version: true } });
    if (!row || row.version !== v.version) changed.push({ type: v.type, id: v.id });
  }
  return changed;
}

/**
 * Proposals (task 4.4): what a model suggested, stored with the exact payload and its hash. Applying is a separate,
 * human call that re-validates the hash against the submitted payload (422), the expiry (409), the versions of the
 * resources the proposal was built from (409) and then executes through the existing domain services with the
 * caller's own permissions (403 / 404 from those services). A proposal is private to the person who asked for it.
 */
@Injectable()
export class AiProposalsService {
  constructor(
    @Inject(DB) private readonly db: PrismaClient,
    private readonly tasks: TasksService,
    private readonly risks: RisksService,
    private readonly posts: PostsService,
    private readonly projects: ProjectsService,
  ) {}

  private tenant<T>(actor: Actor, fn: (tx: Tx) => Promise<T>): Promise<T> {
    return withTenant(actor.organizationId, actor.userId, fn, { db: this.db });
  }

  private async load(tx: Tx, actor: Actor, id: string): Promise<Row> {
    const row = await tx.aiProposal.findFirst({
      where: { id, organizationId: actor.organizationId, actorUserId: actor.userId },
    });
    // Someone else's proposal is indistinguishable from a missing one (no existence oracle).
    if (!row) throw notFound('Proposal');
    return row.status === 'applying' && row.expiresAt.getTime() + STUCK_GRACE_MS <= Date.now()
      ? this.recoverStuck(tx, actor, row)
      : row;
  }

  /**
   * A claim is only taken before expiry and an apply takes seconds, so a proposal still `applying` well after its
   * expiry was interrupted (process crash between claim and settle). It becomes `failed`, with an audit row; what was
   * created before the crash, if anything, is in the domain services' own audit trail.
   */
  private async recoverStuck(tx: Tx, actor: Actor, row: Row): Promise<Row> {
    // Progress is persisted after every created record, so the list of what exists survives the crash.
    const created = (row.result as ProposalDto['result'])?.created ?? [];
    const done = await tx.aiProposal.updateMany({
      where: { id: row.id, organizationId: actor.organizationId, status: 'applying' },
      data: { status: 'failed', decidedAt: new Date(), result: { created, interrupted: true } },
    });
    if (done.count === 1) {
      await recordChange(tx, actor, {
        operation: 'ai.proposal.apply',
        resourceType: 'ai_proposal',
        resourceId: row.id,
        summary: { status: 'failed', created, error: 'AI_PROPOSAL_INTERRUPTED' },
      });
    }
    return tx.aiProposal.findFirstOrThrow({ where: { id: row.id } });
  }

  async create(actor: Actor, p: NewProposal): Promise<ProposalDto> {
    const payload = PAYLOADS[p.action].parse(p.payload) as Record<string, unknown>;
    const payloadHash = proposalHash({ ...p, payload });
    return this.tenant(actor, async (tx) => {
      const now = new Date();
      const row = await tx.aiProposal.create({
        data: {
          organizationId: actor.organizationId,
          actorUserId: actor.userId,
          capability: p.capability,
          action: p.action,
          targetType: p.targetType,
          targetId: p.targetId,
          payload: payload as Prisma.InputJsonValue,
          payloadHash,
          resourceVersions: p.resourceVersions as unknown as Prisma.InputJsonValue,
          usageId: p.usageId,
          correlationId: actor.correlationId ?? null,
          createdAt: now,
          expiresAt: new Date(now.getTime() + PROPOSAL_TTL_MS),
        },
      });
      await recordChange(tx, actor, {
        operation: 'ai.proposal.create',
        resourceType: 'ai_proposal',
        resourceId: row.id,
        summary: {
          capability: p.capability,
          action: p.action,
          targetType: p.targetType,
          targetId: p.targetId,
          payloadHash,
          usageId: p.usageId,
        },
      });
      return toDto(row, now);
    });
  }

  /** The caller's own proposals still waiting for a decision (newest first), so a reload does not lose them. */
  listPending(actor: Actor): Promise<ProposalDto[]> {
    return this.tenant(actor, async (tx) => {
      const now = new Date();
      const rows = await tx.aiProposal.findMany({
        where: {
          organizationId: actor.organizationId,
          actorUserId: actor.userId,
          status: 'pending',
          expiresAt: { gt: now },
        },
        orderBy: { createdAt: 'desc' },
        take: PENDING_LIST_LIMIT,
      });
      return rows.map((row) => toDto(row, now));
    });
  }

  get(actor: Actor, id: string): Promise<ProposalDto> {
    return this.tenant(actor, async (tx) => toDto(await this.load(tx, actor, id)));
  }

  async reject(actor: Actor, id: string): Promise<ProposalDto> {
    return this.tenant(actor, async (tx) => {
      const row = await this.load(tx, actor, id);
      if (row.status !== 'pending') throw proposalNotPending(row.status);
      const now = new Date();
      await tx.aiProposal.updateMany({
        where: { id, organizationId: actor.organizationId, status: 'pending' },
        data: { status: 'rejected', decidedAt: now },
      });
      await recordChange(tx, actor, {
        operation: 'ai.proposal.reject',
        resourceType: 'ai_proposal',
        resourceId: id,
        summary: { action: row.action, payloadHash: row.payloadHash },
      });
      return toDto(await tx.aiProposal.findFirstOrThrow({ where: { id } }), now);
    });
  }

  async apply(actor: Actor, id: string, body: ApplyProposalBody): Promise<ProposalDto> {
    // 1. Verify and claim (one transaction): pending, not expired, exact payload, unchanged resources.
    const verdict = await this.tenant(actor, async (tx) => {
      const row = await this.load(tx, actor, id);
      if (row.status !== 'pending') return { error: proposalNotPending(row.status) } as const;
      if (row.expiresAt <= new Date()) return { error: proposalExpired(), row } as const;
      const versions = row.resourceVersions as unknown as ResourceVersion[];
      const submitted = proposalHash({
        action: row.action,
        targetType: row.targetType,
        targetId: row.targetId,
        payload: body.payload,
        resourceVersions: versions,
      });
      if (body.payloadHash !== row.payloadHash || submitted !== row.payloadHash) {
        return { error: proposalTampered(), row, denied: 'tampered' } as const;
      }
      // Every item is validated before anything is created: an invalid one fails the whole proposal up front.
      try {
        this.validate(row.action as ProposalAction, row.payload);
      } catch (error) {
        return { error, row, denied: 'invalid' } as const;
      }
      // `ai.use` is checked where the proposal acts (its project, or the organization for content), not "anywhere".
      try {
        await this.authorizeUse(tx, actor, row.action as ProposalAction, row.payload);
      } catch (error) {
        if (error instanceof HttpException && [403, 404].includes(error.getStatus()))
          return { error, row, denied: 'forbidden' } as const;
        throw error;
      }
      const changed = await changedResources(tx, actor.organizationId, versions);
      if (changed.length > 0)
        return { error: proposalStale(changed), row, denied: 'stale' } as const;
      const claimed = await tx.aiProposal.updateMany({
        where: { id, organizationId: actor.organizationId, status: 'pending' },
        data: { status: 'applying' },
      });
      if (claimed.count !== 1) return { error: proposalNotPending('applying') } as const;
      return { row } as const;
    });
    if ('error' in verdict) {
      if ('denied' in verdict && verdict.row) {
        await recordDenied(this.db, actor, {
          operation: 'ai.proposal.apply',
          resourceType: 'ai_proposal',
          resourceId: id,
          summary: { reason: verdict.denied, payloadHash: verdict.row.payloadHash },
        });
      }
      throw verdict.error;
    }

    // 2. Execute through the domain services, as the caller (their permissions are checked again there).
    const row = verdict.row;
    const created: { type: string; id: string }[] = [];
    try {
      await this.execute(actor, row.action as ProposalAction, row.payload, created, () =>
        this.progress(actor, id, created),
      );
    } catch (error) {
      await this.settle(actor, id, created.length === 0 ? 'pending' : 'failed', created, error);
      if (created.length === 0) {
        // Nothing was created (for example a 403 after a role change): the proposal stays pending, and the refusal is
        // traceable on the proposal itself, not only in the domain service's audit.
        await recordDenied(this.db, actor, {
          operation: 'ai.proposal.apply',
          resourceType: 'ai_proposal',
          resourceId: id,
          summary: { reason: errorCode(error), payloadHash: row.payloadHash },
        });
        throw error;
      }
      throw conflict(
        AI_FEATURE_ERROR.PROPOSAL_PARTIALLY_APPLIED,
        'Only part of the proposal could be applied',
        { created, error: errorCode(error) },
      );
    }
    return this.settle(actor, id, 'applied', created, null);
  }

  /** The stored payload, checked against the proposal schema AND the domain validation of every item. */
  private validate(action: ProposalAction, stored: unknown): void {
    try {
      if (action === 'tasks.create') {
        const p = PAYLOADS['tasks.create'].parse(stored);
        for (const t of p.tasks) this.taskInput(t, p.parentId);
      } else if (action === 'risks.create') PAYLOADS['risks.create'].parse(stored);
      else PAYLOADS['content.create_draft'].parse(stored);
    } catch (error) {
      throw proposalInvalid(error instanceof Error ? error.message.slice(0, 500) : 'invalid');
    }
  }

  private taskInput(t: { title: string; description: string }, parentId: string | null) {
    return createTask.parse({
      title: t.title,
      ...(t.description ? { description: t.description } : {}),
      ...(parentId ? { parentId } : {}),
    });
  }

  /** `ai.use` at the target of the action (a project the caller can read, or the organization for content). */
  private async authorizeUse(
    tx: Tx,
    actor: Actor,
    action: ProposalAction,
    stored: unknown,
  ): Promise<void> {
    if (action === 'content.create_draft') {
      authorize(actor.principal, 'ai.use', orgResource(actor.organizationId));
      return;
    }
    const { projectId } = PAYLOADS[action].parse(stored) as { projectId: string };
    const project = await this.projects.loadReadable(tx, actor, projectId);
    authorize(actor.principal, 'ai.use', projectResource(project));
  }

  /** Persists what has been created so far, so a crash mid-way leaves the list of created records on the proposal. */
  private progress(
    actor: Actor,
    id: string,
    created: { type: string; id: string }[],
  ): Promise<unknown> {
    return this.tenant(actor, (tx) =>
      tx.aiProposal.updateMany({
        where: { id, organizationId: actor.organizationId, status: 'applying' },
        data: { result: { created: [...created] } },
      }),
    );
  }

  private async execute(
    actor: Actor,
    action: ProposalAction,
    stored: unknown,
    created: { type: string; id: string }[],
    saveProgress: () => Promise<unknown>,
  ): Promise<void> {
    if (action === 'tasks.create') {
      const p = PAYLOADS['tasks.create'].parse(stored);
      for (const t of p.tasks) {
        const task = await this.tasks.create(actor, p.projectId, this.taskInput(t, p.parentId));
        created.push({ type: 'task', id: task.id });
        await saveProgress();
      }
      return;
    }
    if (action === 'risks.create') {
      const p = PAYLOADS['risks.create'].parse(stored);
      for (const r of p.risks) {
        const risk = await this.risks.create(actor, p.projectId, {
          title: r.title,
          description: r.description || null,
          probability: r.probability,
          impact: r.impact,
          ownerMembershipId: p.ownerMembershipId,
        });
        created.push({ type: 'risk', id: risk.id });
        await saveProgress();
      }
      return;
    }
    // Content is only ever created as a DRAFT: never submitted, scheduled, published or sent.
    const p = PAYLOADS['content.create_draft'].parse(stored);
    const post = await this.posts.create(actor, {
      brandId: p.brandId,
      ...(p.campaignId ? { campaignId: p.campaignId } : {}),
      title: p.title,
      brief: p.brief || null,
      caption: p.caption,
    });
    created.push({ type: 'content_post', id: post.id });
    await saveProgress();
  }

  private settle(
    actor: Actor,
    id: string,
    status: 'pending' | 'applied' | 'failed',
    created: { type: string; id: string }[],
    error: unknown,
  ): Promise<ProposalDto> {
    return this.tenant(actor, async (tx) => {
      const now = new Date();
      await tx.aiProposal.updateMany({
        where: { id, organizationId: actor.organizationId, status: 'applying' },
        data:
          status === 'pending'
            ? { status: 'pending', decidedAt: null }
            : { status, decidedAt: now, result: { created } },
      });
      if (status !== 'pending') {
        await recordChange(tx, actor, {
          operation: 'ai.proposal.apply',
          resourceType: 'ai_proposal',
          resourceId: id,
          summary: {
            status,
            created,
            ...(error ? { error: errorCode(error) } : {}),
          },
        });
      }
      return toDto(await tx.aiProposal.findFirstOrThrow({ where: { id } }), now);
    });
  }
}

function errorCode(error: unknown): string {
  if (error instanceof HttpException) {
    const body = error.getResponse() as { code?: string };
    return body.code ?? String(error.getStatus());
  }
  return 'INTERNAL';
}
