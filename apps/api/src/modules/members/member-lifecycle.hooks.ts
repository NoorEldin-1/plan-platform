import { Injectable } from '@nestjs/common';
import type { Tx } from '@plan/database';
import type { Actor } from '../organizations/actor.js';

/** A module that must react when a member is suspended, in the suspension's own transaction. */
export type MemberSuspendedHook = (tx: Tx, actor: Actor, membershipId: string) => Promise<void>;

/** Registry of {@link MemberSuspendedHook}s (e.g. open approvals the member can no longer decide). */
@Injectable()
export class MemberLifecycleHooks {
  private readonly suspended: MemberSuspendedHook[] = [];

  onSuspended(hook: MemberSuspendedHook): void {
    this.suspended.push(hook);
  }

  async runSuspended(tx: Tx, actor: Actor, membershipId: string): Promise<void> {
    for (const h of this.suspended) await h(tx, actor, membershipId);
  }
}
