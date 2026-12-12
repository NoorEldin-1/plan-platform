import { Inject, Injectable, Logger } from '@nestjs/common';
import { withTenant, type PrismaClient, type Tx } from '@plan/database';
import { can, type Principal } from '@plan/permissions';
import { DB } from '../../database/database.module.js';
import { ResourceAuthorizers } from '../../realtime/resource-authorizers.js';
import { canReadProject, projectResource } from '../projects/projects.access.js';

/** Who is asking: the signed-in user, or a mentioned user whose access is being re-checked. */
export interface TargetSubject {
  principal: Principal;
  membershipId: string;
}

/** A resource a comment can be attached to, loaded under the caller's tenant transaction. */
export interface LoadedTarget {
  /** Every comment belongs to a project (activity, archive rule). */
  projectId: string;
  /** Short display name used in notifications (the project title, the deliverable name, ...). */
  title: string;
  /** App-relative link that opens the resource. */
  link: string;
  /** Archived project: comments are read-only. */
  archived: boolean;
  /** Same rule as the resource's own REST read. Must not throw. */
  canRead(subject: TargetSubject): boolean;
  /** May delete other people's comments on this resource. */
  canModerate(subject: TargetSubject): boolean;
}

export interface CommentTarget {
  /** lower_snake_case resource type, e.g. `project`, `deliverable`, `task`. */
  type: string;
  /** Resolve the resource in the organization, or null when it does not exist. No authorization here. */
  load(tx: Tx, organizationId: string, id: string): Promise<LoadedTarget | null>;
}

/**
 * Registry of the resource types that accept comments (deny by default). Feature modules plug in once:
 *
 *   constructor(targets: CommentTargets) {}
 *   onModuleInit() { this.targets.register({ type: 'task', load: ... }); }
 *
 * Registering also opens realtime subscriptions for that type (unless an authorizer already exists), using
 * the same `canRead` rule, so a live comment room can never be joined by somebody who cannot read the resource.
 */
@Injectable()
export class CommentTargets {
  private readonly logger = new Logger(CommentTargets.name);
  private readonly byType = new Map<string, CommentTarget>();

  constructor(
    @Inject(DB) private readonly db: PrismaClient,
    private readonly realtime: ResourceAuthorizers,
  ) {}

  register(target: CommentTarget): void {
    if (!/^[a-z][a-z0-9_]{0,39}$/.test(target.type))
      throw new Error('comment target type must be lower_snake_case');
    if (this.byType.has(target.type))
      throw new Error(`A comment target for "${target.type}" is already registered`);
    this.byType.set(target.type, target);
    if (this.realtime.get(target.type)) return;
    this.realtime.register(target.type, async (ctx) => {
      try {
        return await withTenant(
          ctx.organizationId,
          ctx.userId,
          async (tx) => {
            const loaded = await target.load(tx, ctx.organizationId, ctx.resourceId);
            return (
              loaded?.canRead({ principal: ctx.principal, membershipId: ctx.membershipId }) ?? false
            );
          },
          { db: this.db },
        );
      } catch (error) {
        this.logger.warn(`realtime authorizer for ${target.type} failed: ${String(error)}`);
        return false;
      }
    });
  }

  get(type: string): CommentTarget | undefined {
    return this.byType.get(type);
  }

  types(): string[] {
    return [...this.byType.keys()].sort();
  }
}

// ---- built-in targets (project, deliverable) ---------------------------------------------------

async function loadProjectTarget(
  tx: Tx,
  organizationId: string,
  projectId: string,
  title: (p: { title: string }) => string,
  link: (id: string) => string,
): Promise<LoadedTarget | null> {
  const row = await tx.project.findFirst({
    where: { id: projectId, organizationId },
    include: { members: { select: { membershipId: true } } },
  });
  if (!row) return null;
  const isMember = (s: TargetSubject): boolean =>
    row.members.some((m) => m.membershipId === s.membershipId);
  return {
    projectId: row.id,
    title: title(row),
    link: link(row.id),
    archived: row.status === 'archived',
    canRead: (s) => canReadProject(s.principal, row, isMember(s)),
    canModerate: (s) =>
      canReadProject(s.principal, row, isMember(s)) &&
      can(s.principal, 'project.update', projectResource(row)),
  };
}

export const projectTarget: CommentTarget = {
  type: 'project',
  load: (tx, org, id) =>
    loadProjectTarget(
      tx,
      org,
      id,
      (p) => p.title,
      (pid) => `/projects/${pid}`,
    ),
};

export const deliverableTarget: CommentTarget = {
  type: 'deliverable',
  async load(tx, org, id) {
    const d = await tx.deliverable.findFirst({
      where: { id, organizationId: org },
      select: { projectId: true, name: true },
    });
    if (!d) return null;
    return loadProjectTarget(
      tx,
      org,
      d.projectId,
      () => d.name,
      (pid) => `/projects/${pid}`,
    );
  },
};
