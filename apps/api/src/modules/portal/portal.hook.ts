import type { ApprovalResourceHook } from '../approvals/index.js';
import { CLIENT_APPROVAL_RESOURCE } from './portal.constants.js';

/**
 * Approval hook of a client's decision on a shared deliverable. The resource's revision IS the shared revision, so:
 *  - a request can only be submitted for the revision that is shared right now;
 *  - re-sharing another revision, or unsharing, makes every pending request stale (the engine supersedes it and
 *    refuses the decision, whatever the client decided);
 *  - the request's project is the project of the share (role approvers are resolved from that scope only).
 * The approved/rejected request itself is the record of the client's decision: there is no other state to move.
 */
export const clientDeliverableHook: ApprovalResourceHook = {
  resourceType: CLIENT_APPROVAL_RESOURCE,

  async getSnapshot(tx, ref) {
    const share = await tx.clientShare.findFirst({
      where: {
        organizationId: ref.organizationId,
        resourceType: 'deliverable',
        resourceId: ref.resourceId,
        unsharedAt: null,
      },
    });
    if (!share || share.revision === null || share.projectId === null) return null;
    const project = await tx.project.findFirst({
      where: { id: share.projectId, organizationId: ref.organizationId },
      select: { workspaceId: true },
    });
    return {
      revision: share.revision,
      scope: { projectId: share.projectId, workspaceId: project?.workspaceId ?? null },
    };
  },

  async onOutcome() {
    // Nothing to release: the decision is recorded by the engine and read back by the portal.
  },
};
