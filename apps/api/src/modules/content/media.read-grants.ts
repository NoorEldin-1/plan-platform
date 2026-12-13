import { Injectable } from '@nestjs/common';
import type { Tx } from '@plan/database';
import type { Actor } from '../organizations/actor.js';

/** Extra ways to read the files of a media asset besides brand visibility (e.g. an approver of a frozen version (per exact file)). */
export type MediaReadGrant = (
  tx: Tx,
  actor: Actor,
  assetId: string,
  fileId: string,
) => Promise<boolean>;

/**
 * Registry of {@link MediaReadGrant}s. Content approvals (task 3.3) registers one so that an approver who cannot
 * see the brand can still open exactly the assets of the version they were asked to approve.
 */
@Injectable()
export class MediaReadGrants {
  private readonly grants: MediaReadGrant[] = [];

  register(grant: MediaReadGrant): void {
    this.grants.push(grant);
  }

  async allows(tx: Tx, actor: Actor, assetId: string, fileId: string): Promise<boolean> {
    for (const g of this.grants) if (await g(tx, actor, assetId, fileId)) return true;
    return false;
  }
}
