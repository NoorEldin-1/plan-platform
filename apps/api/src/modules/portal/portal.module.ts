import { Module, type OnModuleInit } from '@nestjs/common';
import { ResourceAuthorizers } from '../../realtime/index.js';
import { ApprovalHooks, ApprovalsModule, ApprovalsService } from '../approvals/index.js';
import { MemberLifecycleHooks } from '../members/member-lifecycle.hooks.js';
import { OrgAccessModule } from '../org-access.module.js';
import { ClientApprovers, ContentApprovalsModule } from '../content/approvals/index.js';
import { FilesModule } from '../files/index.js';
import { InvitationsModule } from '../invitations/index.js';
import { ProjectCloseHooks, ProjectsModule } from '../projects/index.js';
import { PortalContentApprovers } from './portal-content.approvers.js';
import { PortalContentService } from './portal-content.service.js';
import { PortalAccessController } from './portal-access.controller.js';
import { PortalAccessService } from './portal-access.service.js';
import { PortalController } from './portal.controller.js';
import { CLIENT_APPROVAL_RESOURCE, PORTAL_REALTIME_TYPE } from './portal.constants.js';
import { PortalEvents } from './portal.events.js';
import { clientDeliverableHook } from './portal.hook.js';
import { PortalService } from './portal.service.js';

/**
 * Client portal (task 3.11): access grants, explicit shares, the client's own read API and its decisions through
 * the approval engine. Registers the approval hook of `client_deliverable` and the one realtime type a client
 * socket may listen to.
 */
@Module({
  imports: [
    ProjectsModule,
    ApprovalsModule,
    FilesModule,
    ContentApprovalsModule,
    OrgAccessModule,
    InvitationsModule,
  ],
  controllers: [PortalController, PortalAccessController],
  providers: [
    PortalService,
    PortalAccessService,
    PortalEvents,
    PortalContentService,
    PortalContentApprovers,
  ],
  exports: [PortalAccessService],
})
export class PortalModule implements OnModuleInit {
  constructor(
    private readonly hooks: ApprovalHooks,
    private readonly authorizers: ResourceAuthorizers,
    private readonly portal: PortalService,
    private readonly clientApprovers: ClientApprovers,
    private readonly contentApprovers: PortalContentApprovers,
    private readonly memberHooks: MemberLifecycleHooks,
    private readonly closeHooks: ProjectCloseHooks,
    private readonly approvals: ApprovalsService,
  ) {}

  onModuleInit(): void {
    this.hooks.register(clientDeliverableHook);
    // Only this module opens client requests (it names the approvers): the public approvals API refuses them.
    this.hooks.reserveForOwner(CLIENT_APPROVAL_RESOURCE);
    // Content approvals: the client step asks the clients named by the brand, through the portal.
    this.clientApprovers.use(this.contentApprovers);
    // a suspended client can no longer decide: they leave the open client step of content approvals
    this.memberHooks.onSuspended((tx, actor, id) =>
      this.contentApprovers.onMemberSuspended(tx, actor, id),
    );
    // A client is not asked about a deliverable of a project that was archived or deleted.
    this.closeHooks.onClose(async (tx, actor, projectId, reason) => {
      const deliverables = await tx.deliverable.findMany({
        where: { organizationId: actor.organizationId, projectId },
        select: { id: true },
      });
      await this.approvals.cancelAllInTx(
        tx,
        actor,
        CLIENT_APPROVAL_RESOURCE,
        deliverables.map((d) => d.id),
        reason,
      );
    });
    this.authorizers.register(PORTAL_REALTIME_TYPE, (ctx) => this.portal.canSubscribe(ctx));
  }
}
