import { Injectable } from '@nestjs/common';
import type { Tx } from '@plan/database';
import type { Actor } from '../organizations/actor.js';
import type { ContentStatus } from './content.lifecycle.js';

/**
 * A material edit (caption, targets, per-channel copy or media) of a post changed what would be published.
 * Everything bound to the previous revision is now stale: reviews of the frozen version (task 3.3) and the
 * schedules created for it (task 3.6) must be invalidated.
 */
export interface MaterialEdit {
  postId: string;
  brandId: string;
  fromRevision: number;
  toRevision: number;
  fromStatus: ContentStatus;
  toStatus: ContentStatus;
  /** The frozen version that was current (submitted or approved) before the edit, if any. */
  invalidatedVersionId: string | null;
  /** `edit`: content changed; `reopen`: an author pulled the post back to production. */
  reason: 'edit' | 'reopen';
}

export interface StatusChange {
  postId: string;
  brandId: string;
  revision: number;
  from: ContentStatus;
  to: ContentStatus;
  versionId: string | null;
}

/** A frozen submission: the freeze point approvals bind to. */
export interface VersionFrozen {
  postId: string;
  brandId: string;
  versionId: string;
  versionNo: number;
  revision: number;
  contentHash: string;
}

/** The background worker (publisher): no membership, audited as `system`. */
export interface SystemActor {
  system: true;
  organizationId: string;
  correlationId?: string;
}
export type ContentActor = Actor | SystemActor;

export interface ContentHook {
  /** Runs inside the editing transaction. A throw rolls the edit back. */
  onMaterialEdit?(tx: Tx, actor: Actor, edit: MaterialEdit): Promise<void>;
  /** Runs inside the transaction that changes the status. */
  onStatusChange?(tx: Tx, actor: ContentActor, change: StatusChange): Promise<void>;
  /** Runs inside the submitting transaction, after the version row exists. */
  onVersionFrozen?(tx: Tx, actor: Actor, frozen: VersionFrozen): Promise<void>;
}

/**
 * Registry for modules that react to content changes in the same transaction (3.3 approvals, 3.6 scheduling).
 * The same facts are also written to the outbox (`content.post.material_edit`, `content.post.status_changed`,
 * `content.version.frozen`) for asynchronous consumers.
 */
@Injectable()
export class ContentHooks {
  private readonly hooks: ContentHook[] = [];

  register(hook: ContentHook): void {
    this.hooks.push(hook);
  }

  async materialEdit(tx: Tx, actor: Actor, edit: MaterialEdit): Promise<void> {
    for (const h of this.hooks) await h.onMaterialEdit?.(tx, actor, edit);
  }
  async statusChange(tx: Tx, actor: ContentActor, change: StatusChange): Promise<void> {
    for (const h of this.hooks) await h.onStatusChange?.(tx, actor, change);
  }
  async versionFrozen(tx: Tx, actor: Actor, frozen: VersionFrozen): Promise<void> {
    for (const h of this.hooks) await h.onVersionFrozen?.(tx, actor, frozen);
  }
}
