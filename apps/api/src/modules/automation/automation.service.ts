import { randomBytes } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { Prisma, withTenant, type PrismaClient, type Tx } from '@plan/database';
import { orgResource } from '@plan/permissions';
import {
  nextCronTime,
  type CreateDestinationBody,
  type CreateHookBody,
  type CreateWorkflowBody,
  type ListRunsQuery,
  type UpdateWorkflowBody,
  type WorkflowDefinition,
} from '@plan/validation';
import { DB } from '../../database/database.module.js';
import type { Actor } from '../organizations/actor.js';
import { recordChange } from '../organizations/audit.js';
import { authorize } from '../organizations/authz.js';
import { notFound, staleVersion } from '../organizations/errors.js';
import { decodeCursor } from '../organizations/pagination.js';
import { destinationAad } from './actions/actions.js';
import { AutomationRegistry } from './actions/registry.js';
import { AUTOMATION_SECRETS, type AutomationSecrets } from './automation.config.js';
import {
  archived,
  invalidDefinition,
  notPublished,
  runNotReplayable,
  secretsUnavailable,
} from './automation.errors.js';
import { ENGINE_LIMITS } from './engine/guards.js';
import { validateDefinition } from './engine/validator.js';

type WorkflowRow = Prisma.WorkflowGetPayload<object>;
type RunRow = Prisma.WorkflowRunGetPayload<object>;

export interface WorkflowDto {
  id: string;
  name: string;
  description: string | null;
  definition: unknown;
  enabled: boolean;
  latestVersion: number;
  currentVersionId: string | null;
  triggerType: string | null;
  nextFireAt: string | null;
  runAsMembershipId: string | null;
  archived: boolean;
  version: number;
  createdAt: string;
  updatedAt: string;
}

export interface RunDto {
  id: string;
  workflowId: string;
  workflowVersionId: string;
  definitionVersion: number | null;
  runAsMembershipId: string;
  status: string;
  trigger: {
    type: string;
    eventType: string | null;
    eventId: string | null;
    resourceId: string | null;
  };
  correlationId: string;
  depth: number;
  parentRunId: string | null;
  originRunId: string | null;
  replayOfRunId: string | null;
  attempts: number;
  maxAttempts: number;
  retryCount: number;
  nextAttemptAt: string | null;
  error: { code: string; message: string | null } | null;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
}

export interface StepDto {
  stepIndex: number;
  actionKey: string;
  attempt: number;
  status: string;
  output: unknown;
  error: { code: string; message: string | null } | null;
  startedAt: string;
  finishedAt: string | null;
}

export interface HookDto {
  id: string;
  name: string;
  enabled: boolean;
  path: string;
  rotatedAt: string | null;
  createdAt: string;
  version: number;
}

export interface DestinationDto {
  id: string;
  name: string;
  url: string;
  enabled: boolean;
  approvedByMembershipId: string;
  approvedAt: string;
  version: number;
}

const iso = (d: Date | null | undefined): string | null => d?.toISOString() ?? null;

function workflowDto(w: WorkflowRow): WorkflowDto {
  return {
    id: w.id,
    name: w.name,
    description: w.description,
    definition: w.definition,
    enabled: w.enabled,
    latestVersion: w.latestVersion,
    currentVersionId: w.currentVersionId,
    triggerType: w.triggerType,
    nextFireAt: iso(w.nextFireAt),
    runAsMembershipId: w.runAsMembershipId,
    archived: w.archivedAt !== null,
    version: w.version,
    createdAt: w.createdAt.toISOString(),
    updatedAt: w.updatedAt.toISOString(),
  };
}

function snapshotField(snapshot: unknown, key: string): string | null {
  if (!snapshot || typeof snapshot !== 'object' || !Object.hasOwn(snapshot, key)) return null;
  const v = (snapshot as Record<string, unknown>)[key];
  return typeof v === 'string' ? v : null;
}

function runDto(r: RunRow, versions: Map<string, number>): RunDto {
  return {
    id: r.id,
    workflowId: r.workflowId,
    workflowVersionId: r.workflowVersionId,
    definitionVersion: versions.get(r.workflowVersionId) ?? null,
    runAsMembershipId: r.runAsMembershipId,
    status: r.status,
    trigger: {
      type: r.triggerType,
      eventType: r.triggerEventType,
      eventId: r.triggerEventId,
      resourceId: snapshotField(r.triggerSnapshot, 'resourceId'),
    },
    correlationId: r.correlationId,
    depth: r.depth,
    parentRunId: r.parentRunId,
    originRunId: r.originRunId,
    replayOfRunId: r.replayOfRunId,
    attempts: r.attempts,
    maxAttempts: r.maxAttempts,
    retryCount: Math.max(0, r.attempts - 1),
    nextAttemptAt: r.status === 'queued' ? r.nextAttemptAt.toISOString() : null,
    error: r.errorCode ? { code: r.errorCode, message: r.errorMessage } : null,
    createdAt: r.createdAt.toISOString(),
    startedAt: iso(r.startedAt),
    finishedAt: iso(r.finishedAt),
  };
}

function hookDto(h: Prisma.WebhookHookGetPayload<object>): HookDto {
  return {
    id: h.id,
    name: h.name,
    enabled: h.enabled,
    path: `/api/v1/webhooks/automation/${h.id}`,
    rotatedAt: iso(h.rotatedAt),
    createdAt: h.createdAt.toISOString(),
    version: h.version,
  };
}

function destinationDto(d: Prisma.AutomationDestinationGetPayload<object>): DestinationDto {
  return {
    id: d.id,
    name: d.name,
    url: d.url,
    enabled: d.enabled,
    approvedByMembershipId: d.approvedByMembershipId,
    approvedAt: d.approvedAt.toISOString(),
    version: d.version,
  };
}

export const hookAad = (organizationId: string, hookId: string): string =>
  `automation-hook:${organizationId}:${hookId}`;

const newSecret = (): string => `whsec_${randomBytes(32).toString('base64url')}`;

/** Where a published trigger lives on the workflow row (single indexed lookups for the trigger paths). */
function triggerColumns(def: WorkflowDefinition, now: Date) {
  const t = def.trigger;
  return {
    triggerType: t.type,
    triggerEventType: t.type === 'event' ? t.event : null,
    hookId: t.type === 'webhook' ? t.hookId : null,
    nextFireAt:
      t.type === 'schedule'
        ? nextCronTime(t.cron, now)
        : t.type === 'at'
          ? new Date(Math.max(new Date(t.at).getTime(), now.getTime()))
          : null,
  };
}

/**
 * Workflow automation API (task 4.1). Building, publishing and enabling need `automation.manage` at organization
 * level; reading needs `automation.read` or `automation.manage`; replay needs `automation.replay`; approving an
 * outbound destination is an administrator decision (`integration.manage`).
 */
@Injectable()
export class AutomationService {
  constructor(
    @Inject(DB) private readonly db: PrismaClient,
    private readonly registry: AutomationRegistry,
    @Inject(AUTOMATION_SECRETS) private readonly secrets: AutomationSecrets | null,
  ) {}

  private tenant<T>(actor: Actor, fn: (tx: Tx) => Promise<T>): Promise<T> {
    return withTenant(actor.organizationId, actor.userId, fn, { db: this.db });
  }

  private requireManage(actor: Actor): void {
    authorize(actor.principal, 'automation.manage', orgResource(actor.organizationId));
  }

  private requireRead(actor: Actor): void {
    try {
      authorize(actor.principal, 'automation.read', orgResource(actor.organizationId));
    } catch {
      this.requireManage(actor);
    }
  }

  private async load(tx: Tx, actor: Actor, id: string): Promise<WorkflowRow> {
    const w = await tx.workflow.findFirst({ where: { id, organizationId: actor.organizationId } });
    if (!w) throw notFound('Workflow');
    return w;
  }

  actions(actor: Actor) {
    this.requireRead(actor);
    return { items: this.registry.describe() };
  }

  // ---- drafts ------------------------------------------------------------------------------------------------

  async create(actor: Actor, body: CreateWorkflowBody): Promise<WorkflowDto> {
    this.requireManage(actor);
    return this.tenant(actor, async (tx) => {
      const w = await tx.workflow.create({
        data: {
          organizationId: actor.organizationId,
          name: body.name,
          description: body.description ?? null,
          definition: body.definition as Prisma.InputJsonValue,
          createdByMembershipId: actor.membershipId,
        },
      });
      await recordChange(tx, actor, {
        operation: 'automation.workflow.create',
        resourceType: 'workflow',
        resourceId: w.id,
        summary: { after: { name: w.name } },
      });
      return workflowDto(w);
    });
  }

  async list(actor: Actor, q: { cursor?: string | undefined; limit: number }) {
    this.requireRead(actor);
    const after = decodeCursor(q.cursor);
    return this.tenant(actor, async (tx) => {
      const rows = await tx.workflow.findMany({
        where: {
          organizationId: actor.organizationId,
          ...(after
            ? {
                OR: [
                  { createdAt: { gt: after.createdAt } },
                  { createdAt: after.createdAt, id: { gt: after.id } },
                ],
              }
            : {}),
        },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        take: q.limit + 1,
      });
      const items = rows.slice(0, q.limit);
      const last = items[items.length - 1];
      return {
        items: items.map(workflowDto),
        nextCursor:
          rows.length > q.limit && last
            ? Buffer.from(JSON.stringify({ c: last.createdAt.toISOString(), i: last.id })).toString(
                'base64url',
              )
            : null,
      };
    });
  }

  async get(actor: Actor, id: string) {
    this.requireRead(actor);
    return this.tenant(actor, async (tx) => {
      const w = await this.load(tx, actor, id);
      const versions = await tx.workflowVersion.findMany({
        where: { organizationId: actor.organizationId, workflowId: id },
        orderBy: { version: 'desc' },
        take: 50,
      });
      return {
        ...workflowDto(w),
        versions: versions.map((v) => ({
          id: v.id,
          version: v.version,
          definition: v.definition,
          publishedByMembershipId: v.publishedByMembershipId,
          publishedAt: v.publishedAt.toISOString(),
        })),
      };
    });
  }

  async update(actor: Actor, id: string, body: UpdateWorkflowBody): Promise<WorkflowDto> {
    this.requireManage(actor);
    return this.tenant(actor, async (tx) => {
      const w = await this.load(tx, actor, id);
      if (w.archivedAt) throw archived();
      const res = await tx.workflow.updateMany({
        where: { id, organizationId: actor.organizationId, version: body.expectedVersion },
        data: {
          ...(body.name !== undefined ? { name: body.name } : {}),
          ...(body.description !== undefined ? { description: body.description } : {}),
          ...(body.definition !== undefined
            ? { definition: body.definition as Prisma.InputJsonValue }
            : {}),
        },
      });
      if (res.count === 0) throw staleVersion('Workflow');
      await recordChange(tx, actor, {
        operation: 'automation.workflow.update',
        resourceType: 'workflow',
        resourceId: id,
        summary: { fields: Object.keys(body).filter((k) => k !== 'expectedVersion') },
      });
      return workflowDto(await this.load(tx, actor, id));
    });
  }

  async archive(actor: Actor, id: string, expectedVersion: number): Promise<void> {
    this.requireManage(actor);
    await this.tenant(actor, async (tx) => {
      const w = await this.load(tx, actor, id);
      if (w.archivedAt) return;
      const res = await tx.workflow.updateMany({
        where: { id, organizationId: actor.organizationId, version: expectedVersion },
        data: { archivedAt: new Date(), enabled: false },
      });
      if (res.count === 0) throw staleVersion('Workflow');
      await recordChange(tx, actor, {
        operation: 'automation.workflow.archive',
        resourceType: 'workflow',
        resourceId: id,
        summary: { before: { enabled: w.enabled } },
      });
    });
  }

  private async checkReferences(tx: Tx, actor: Actor, def: WorkflowDefinition) {
    const issues: { path: string; message: string }[] = [];
    if (def.trigger.type === 'webhook') {
      const hook = await tx.webhookHook.findFirst({
        where: { id: def.trigger.hookId, organizationId: actor.organizationId, enabled: true },
        select: { id: true },
      });
      if (!hook) issues.push({ path: 'trigger.hookId', message: 'unknown or disabled hook' });
    }
    if (def.trigger.type === 'at' && new Date(def.trigger.at).getTime() < Date.now())
      issues.push({ path: 'trigger.at', message: 'the time is in the past' });
    return issues;
  }

  async validate(actor: Actor, id: string) {
    this.requireManage(actor);
    return this.tenant(actor, async (tx) => {
      const w = await this.load(tx, actor, id);
      const r = validateDefinition(w.definition, this.registry);
      if (!r.ok) return { valid: false, issues: r.issues };
      const issues = await this.checkReferences(tx, actor, r.definition);
      return { valid: issues.length === 0, issues };
    });
  }

  /**
   * Publishing freezes the draft into a new immutable version and makes it current. Runs already started keep the
   * version they were pinned to. The publisher becomes the run identity (recorded on the version and the workflow).
   */
  async publish(actor: Actor, id: string, expectedVersion: number): Promise<WorkflowDto> {
    this.requireManage(actor);
    return this.tenant(actor, async (tx) => {
      const w = await this.load(tx, actor, id);
      if (w.archivedAt) throw archived();
      if (w.version !== expectedVersion) throw staleVersion('Workflow');
      const r = validateDefinition(w.definition, this.registry);
      if (!r.ok) throw invalidDefinition(r.issues);
      const refIssues = await this.checkReferences(tx, actor, r.definition);
      if (refIssues.length) throw invalidDefinition(refIssues);
      const next = w.latestVersion + 1;
      const version = await tx.workflowVersion.create({
        data: {
          organizationId: actor.organizationId,
          workflowId: id,
          version: next,
          definition: r.definition as unknown as Prisma.InputJsonValue,
          publishedByMembershipId: actor.membershipId,
        },
      });
      const res = await tx.workflow.updateMany({
        where: { id, organizationId: actor.organizationId, version: expectedVersion },
        data: {
          latestVersion: next,
          currentVersionId: version.id,
          runAsMembershipId: actor.membershipId,
          ...triggerColumns(r.definition, new Date()),
        },
      });
      if (res.count === 0) throw staleVersion('Workflow');
      await recordChange(tx, actor, {
        operation: 'automation.workflow.publish',
        resourceType: 'workflow',
        resourceId: id,
        summary: {
          version: next,
          trigger: r.definition.trigger.type,
          actions: r.definition.actions.map((a) => a.key),
        },
        eventType: 'automation.workflow.published',
        payload: { workflowId: id, version: next },
      });
      return workflowDto(await this.load(tx, actor, id));
    });
  }

  /** Enabling records the enabling member as the run identity (it is re-checked at every step of every run). */
  async setEnabled(
    actor: Actor,
    id: string,
    expectedVersion: number,
    enabled: boolean,
  ): Promise<WorkflowDto> {
    this.requireManage(actor);
    return this.tenant(actor, async (tx) => {
      const w = await this.load(tx, actor, id);
      if (w.archivedAt) throw archived();
      if (enabled && !w.currentVersionId) throw notPublished();
      const res = await tx.workflow.updateMany({
        where: { id, organizationId: actor.organizationId, version: expectedVersion },
        data: { enabled, ...(enabled ? { runAsMembershipId: actor.membershipId } : {}) },
      });
      if (res.count === 0) throw staleVersion('Workflow');
      await recordChange(tx, actor, {
        operation: enabled ? 'automation.workflow.enable' : 'automation.workflow.disable',
        resourceType: 'workflow',
        resourceId: id,
        summary: { before: { enabled: w.enabled }, after: { enabled } },
      });
      return workflowDto(await this.load(tx, actor, id));
    });
  }

  // ---- runs --------------------------------------------------------------------------------------------------

  private async versionNumbers(tx: Tx, actor: Actor, rows: RunRow[]): Promise<Map<string, number>> {
    const ids = [...new Set(rows.map((r) => r.workflowVersionId))];
    const vs = ids.length
      ? await tx.workflowVersion.findMany({
          where: { organizationId: actor.organizationId, id: { in: ids } },
          select: { id: true, version: true },
        })
      : [];
    return new Map(vs.map((v) => [v.id, v.version]));
  }

  /** Newest first, keyset on (created_at, id) descending. */
  async runs(actor: Actor, q: ListRunsQuery, statuses?: string[]) {
    this.requireRead(actor);
    const after = decodeCursor(q.cursor);
    return this.tenant(actor, async (tx) => {
      const rows = await tx.workflowRun.findMany({
        where: {
          organizationId: actor.organizationId,
          ...(q.workflowId ? { workflowId: q.workflowId } : {}),
          ...(statuses ? { status: { in: statuses } } : q.status ? { status: q.status } : {}),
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
        take: q.limit + 1,
      });
      const items = rows.slice(0, q.limit);
      const versions = await this.versionNumbers(tx, actor, items);
      const last = items[items.length - 1];
      return {
        items: items.map((r) => runDto(r, versions)),
        nextCursor:
          rows.length > q.limit && last
            ? Buffer.from(JSON.stringify({ c: last.createdAt.toISOString(), i: last.id })).toString(
                'base64url',
              )
            : null,
      };
    });
  }

  async run(actor: Actor, id: string): Promise<RunDto & { steps: StepDto[] }> {
    this.requireRead(actor);
    return this.tenant(actor, async (tx) => {
      const r = await tx.workflowRun.findFirst({
        where: { id, organizationId: actor.organizationId },
      });
      if (!r) throw notFound('Run');
      const steps = await tx.workflowAction.findMany({
        where: { organizationId: actor.organizationId, runId: id },
        orderBy: [{ attempt: 'asc' }, { stepIndex: 'asc' }],
      });
      const versions = await this.versionNumbers(tx, actor, [r]);
      return {
        ...runDto(r, versions),
        steps: steps.map((s) => ({
          stepIndex: s.stepIndex,
          actionKey: s.actionKey,
          attempt: s.attempt,
          status: s.status,
          output: s.output,
          error: s.errorCode ? { code: s.errorCode, message: s.errorMessage } : null,
          startedAt: s.startedAt.toISOString(),
          finishedAt: iso(s.finishedAt),
        })),
      };
    });
  }

  /**
   * Replay: a NEW run of the SAME pinned version with the same trigger snapshot and chain. It shares the original's
   * idempotency root, so steps that already succeeded are not executed again. Audited.
   */
  async replay(actor: Actor, id: string): Promise<RunDto> {
    authorize(actor.principal, 'automation.replay', orgResource(actor.organizationId));
    return this.tenant(actor, async (tx) => {
      const r = await tx.workflowRun.findFirst({
        where: { id, organizationId: actor.organizationId },
      });
      if (!r) throw notFound('Run');
      if (!['failed', 'blocked', 'cancelled'].includes(r.status)) throw runNotReplayable(r.status);
      // An intake-cap marker stands for triggers that were never recorded: there is nothing to replay.
      if (r.triggerType === 'intake_capped') throw runNotReplayable(r.status);
      const w = await this.load(tx, actor, r.workflowId);
      if (w.archivedAt) throw archived();
      const created = await tx.workflowRun.create({
        data: {
          organizationId: actor.organizationId,
          workflowId: r.workflowId,
          workflowVersionId: r.workflowVersionId,
          runAsMembershipId: w.runAsMembershipId ?? r.runAsMembershipId,
          triggerType: 'replay',
          triggerKey: `replay:${r.id}:${Date.now()}:${randomBytes(4).toString('hex')}`,
          triggerEventId: r.triggerEventId,
          triggerEventType: r.triggerEventType,
          triggerSnapshot: r.triggerSnapshot as Prisma.InputJsonValue,
          triggerCorrelationId: r.triggerCorrelationId,
          parentRunId: r.parentRunId,
          originRunId: r.originRunId,
          depth: r.depth,
          chainWorkflowIds: r.chainWorkflowIds,
          idempotencyRoot: r.idempotencyRoot,
          replayOfRunId: r.id,
          replayedByMembershipId: actor.membershipId,
          maxAttempts: ENGINE_LIMITS.maxAttempts,
        },
      });
      await recordChange(tx, actor, {
        operation: 'automation.run.replay',
        resourceType: 'workflow_run',
        resourceId: r.id,
        summary: { replayRunId: created.id, previousStatus: r.status, errorCode: r.errorCode },
      });
      return runDto(created, await this.versionNumbers(tx, actor, [created]));
    });
  }

  // ---- incoming hooks ----------------------------------------------------------------------------------------

  async createHook(actor: Actor, body: CreateHookBody): Promise<{ hook: HookDto; secret: string }> {
    this.requireManage(actor);
    const secrets = this.secrets;
    if (!secrets) throw secretsUnavailable();
    const secret = newSecret();
    return this.tenant(actor, async (tx) => {
      const id = crypto.randomUUID();
      const hook = await tx.webhookHook.create({
        data: {
          id,
          organizationId: actor.organizationId,
          name: body.name,
          secretCiphertext: secrets.seal(secret, hookAad(actor.organizationId, id)),
          createdByMembershipId: actor.membershipId,
        },
      });
      await recordChange(tx, actor, {
        operation: 'automation.hook.create',
        resourceType: 'webhook_hook',
        resourceId: id,
        summary: { after: { name: body.name } },
      });
      return { hook: hookDto(hook), secret };
    });
  }

  async hooks(actor: Actor) {
    this.requireRead(actor);
    return this.tenant(actor, async (tx) => ({
      items: (
        await tx.webhookHook.findMany({
          where: { organizationId: actor.organizationId },
          orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
          take: 200,
        })
      ).map(hookDto),
    }));
  }

  async rotateHook(actor: Actor, id: string): Promise<{ hook: HookDto; secret: string }> {
    this.requireManage(actor);
    const secrets = this.secrets;
    if (!secrets) throw secretsUnavailable();
    const secret = newSecret();
    return this.tenant(actor, async (tx) => {
      const h = await tx.webhookHook.findFirst({
        where: { id, organizationId: actor.organizationId },
      });
      if (!h) throw notFound('Hook');
      const hook = await tx.webhookHook.update({
        where: { id },
        data: {
          secretCiphertext: secrets.seal(secret, hookAad(actor.organizationId, id)),
          rotatedAt: new Date(),
        },
      });
      await recordChange(tx, actor, {
        operation: 'automation.hook.rotate',
        resourceType: 'webhook_hook',
        resourceId: id,
        summary: { rotated: true },
      });
      return { hook: hookDto(hook), secret };
    });
  }

  async disableHook(actor: Actor, id: string): Promise<HookDto> {
    this.requireManage(actor);
    return this.tenant(actor, async (tx) => {
      const h = await tx.webhookHook.findFirst({
        where: { id, organizationId: actor.organizationId },
      });
      if (!h) throw notFound('Hook');
      const hook = await tx.webhookHook.update({ where: { id }, data: { enabled: false } });
      await recordChange(tx, actor, {
        operation: 'automation.hook.disable',
        resourceType: 'webhook_hook',
        resourceId: id,
        summary: { before: { enabled: h.enabled }, after: { enabled: false } },
      });
      return hookDto(hook);
    });
  }

  // ---- approved outbound destinations ------------------------------------------------------------------------

  async createDestination(
    actor: Actor,
    body: CreateDestinationBody,
  ): Promise<{ destination: DestinationDto; secret: string }> {
    authorize(actor.principal, 'integration.manage', orgResource(actor.organizationId));
    const secrets = this.secrets;
    if (!secrets) throw secretsUnavailable();
    const secret = newSecret();
    return this.tenant(actor, async (tx) => {
      const id = crypto.randomUUID();
      const d = await tx.automationDestination.create({
        data: {
          id,
          organizationId: actor.organizationId,
          name: body.name,
          url: body.url,
          secretCiphertext: secrets.seal(secret, destinationAad(actor.organizationId, id)),
          approvedByMembershipId: actor.membershipId,
        },
      });
      await recordChange(tx, actor, {
        operation: 'automation.destination.approve',
        resourceType: 'automation_destination',
        resourceId: id,
        summary: { after: { name: body.name, url: body.url } },
      });
      return { destination: destinationDto(d), secret };
    });
  }

  async destinations(actor: Actor) {
    this.requireRead(actor);
    return this.tenant(actor, async (tx) => ({
      items: (
        await tx.automationDestination.findMany({
          where: { organizationId: actor.organizationId },
          orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
          take: 200,
        })
      ).map(destinationDto),
    }));
  }

  async disableDestination(actor: Actor, id: string): Promise<DestinationDto> {
    authorize(actor.principal, 'integration.manage', orgResource(actor.organizationId));
    return this.tenant(actor, async (tx) => {
      const d = await tx.automationDestination.findFirst({
        where: { id, organizationId: actor.organizationId },
      });
      if (!d) throw notFound('Destination');
      const updated = await tx.automationDestination.update({
        where: { id },
        data: { enabled: false },
      });
      await recordChange(tx, actor, {
        operation: 'automation.destination.disable',
        resourceType: 'automation_destination',
        resourceId: id,
        summary: { before: { enabled: d.enabled }, after: { enabled: false } },
      });
      return destinationDto(updated);
    });
  }
}
