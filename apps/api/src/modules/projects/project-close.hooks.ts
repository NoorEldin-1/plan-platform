import { Injectable } from '@nestjs/common';
import type { Tx } from '@plan/database';
import type { Actor } from '../organizations/actor.js';

export type ProjectCloseReason = 'project archived' | 'project deleted';

export type CloseHook = (
  tx: Tx,
  actor: Actor,
  projectId: string,
  reason: ProjectCloseReason,
) => Promise<void>;
export type RestoreHook = (tx: Tx, actor: Actor, projectId: string) => Promise<void>;

/**
 * Extension point of archiving, deleting and restoring a project. The modules whose approvals wait on something in
 * the project (tasks, gates, change requests, client deliverables) register how those requests end; it runs INSIDE
 * the transaction that closes the project, so nobody is left with a request they can neither decide nor clear.
 * (A registry instead of an import, like `ProjectCreateHooks`.)
 */
@Injectable()
export class ProjectCloseHooks {
  private readonly closing: CloseHook[] = [];
  private readonly restored: RestoreHook[] = [];

  onClose(fn: CloseHook): void {
    this.closing.push(fn);
  }

  onRestore(fn: RestoreHook): void {
    this.restored.push(fn);
  }

  async close(tx: Tx, actor: Actor, projectId: string, reason: ProjectCloseReason): Promise<void> {
    for (const fn of this.closing) await fn(tx, actor, projectId, reason);
  }

  async restore(tx: Tx, actor: Actor, projectId: string): Promise<void> {
    for (const fn of this.restored) await fn(tx, actor, projectId);
  }
}

/** A deleted project is gone for good: its records stay read-only, so an ended request moves nothing in it. */
export async function isProjectDeleted(tx: Tx, org: string, projectId: string): Promise<boolean> {
  const project = await tx.project.findFirst({
    where: { id: projectId, organizationId: org },
    select: { deletedAt: true },
  });
  return !project || project.deletedAt !== null;
}
