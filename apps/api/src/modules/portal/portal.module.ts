import { Module, type OnModuleInit } from '@nestjs/common';
import { ResourceAuthorizers } from '../../realtime/index.js';
import { ApprovalHooks, ApprovalsModule } from '../approvals/index.js';
import { FilesModule } from '../files/index.js';
import { ProjectsModule } from '../projects/index.js';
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
  imports: [ProjectsModule, ApprovalsModule, FilesModule],
  controllers: [PortalController, PortalAccessController],
  providers: [PortalService, PortalAccessService, PortalEvents],
  exports: [PortalAccessService],
})
export class PortalModule implements OnModuleInit {
  constructor(
    private readonly hooks: ApprovalHooks,
    private readonly authorizers: ResourceAuthorizers,
    private readonly portal: PortalService,
  ) {}

  onModuleInit(): void {
    this.hooks.register(clientDeliverableHook);
    // Only this module opens client requests (it names the approvers): the public approvals API refuses them.
    this.hooks.reserveForOwner(CLIENT_APPROVAL_RESOURCE);
    this.authorizers.register(PORTAL_REALTIME_TYPE, (ctx) => this.portal.canSubscribe(ctx));
  }
}
