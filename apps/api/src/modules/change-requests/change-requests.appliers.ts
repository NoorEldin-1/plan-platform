import { Injectable } from '@nestjs/common';
import type { Tx } from '@plan/database';

/** What an applier gets when a change request of its kind is approved (inside the decision transaction). */
export interface ApprovedChange {
  tx: Tx;
  organizationId: string;
  changeRequestId: string;
  projectId: string;
  payload: unknown;
  /** Member who made the closing decision; the requester for an auto-approved request. */
  actorMembershipId: string;
  approvalRequestId: string;
}

export type ChangeApplier = (change: ApprovedChange) => Promise<void>;

/**
 * Change-request kinds other than `general` (v1.2: `procedure_tailoring`) are applied by the module that owns them.
 * The owning module registers its applier once; the change-request hook calls it in the decision's transaction, so
 * the approval and its effect commit (or roll back) together.
 */
@Injectable()
export class ChangeRequestAppliers {
  private readonly appliers = new Map<string, ChangeApplier>();

  use(kind: string, applier: ChangeApplier): void {
    if (this.appliers.has(kind)) throw new Error(`An applier for "${kind}" is already registered`);
    this.appliers.set(kind, applier);
  }

  async apply(kind: string, change: ApprovedChange): Promise<void> {
    const applier = this.appliers.get(kind);
    if (!applier) throw new Error(`No applier is registered for change requests of kind "${kind}"`);
    await applier(change);
  }
}
