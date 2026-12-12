import { Injectable } from '@nestjs/common';
import type { Tx } from '@plan/database';
import type { Actor } from '../organizations/actor.js';

/** A file that was just attached to a resource (its upload completed and was verified). */
export interface AttachedFile {
  id: string;
  resourceType: string;
  resourceId: string;
  fileName: string;
}

/**
 * A module that reacts to attachments of the resources it owns (a task whose approved work gets a new file).
 * Runs in the transaction that records the attachment, so the reaction commits or rolls back with it. A throw
 * aborts the upload's completion.
 */
export interface FileLifecycleHook {
  onAttached(tx: Tx, actor: Actor, file: AttachedFile): Promise<void>;
}

@Injectable()
export class FileLifecycleHooks {
  private readonly hooks: FileLifecycleHook[] = [];

  register(hook: FileLifecycleHook): void {
    this.hooks.push(hook);
  }

  async onAttached(tx: Tx, actor: Actor, file: AttachedFile): Promise<void> {
    for (const hook of this.hooks) await hook.onAttached(tx, actor, file);
  }
}
