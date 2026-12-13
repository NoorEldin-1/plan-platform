import { Module, type OnModuleInit } from '@nestjs/common';
import { ApprovalHooks, ApprovalsModule } from '../../approvals/index.js';
import { ContentHooks } from '../content.hooks.js';
import { ContentModule } from '../content.module.js';
import { MediaReadGrants } from '../media.read-grants.js';
import { ClientApprovers } from './client-approvers.js';
import { ContentApprovalsController } from './content-approvals.controller.js';
import { ContentApprovalHook } from './content-approvals.hook.js';
import { ContentApprovalsService } from './content-approvals.service.js';

/**
 * Content approvals (task 3.3): QA -> marketing -> optional brand / client approval, bound to the exact frozen
 * version, on the approval engine (resource type `content_post`).
 */
@Module({
  imports: [ContentModule, ApprovalsModule],
  controllers: [ContentApprovalsController],
  providers: [ClientApprovers, ContentApprovalHook, ContentApprovalsService],
  exports: [ClientApprovers, ContentApprovalsService],
})
export class ContentApprovalsModule implements OnModuleInit {
  constructor(
    private readonly approvalHooks: ApprovalHooks,
    private readonly contentHooks: ContentHooks,
    private readonly mediaGrants: MediaReadGrants,
    private readonly hook: ContentApprovalHook,
    private readonly svc: ContentApprovalsService,
  ) {}

  onModuleInit(): void {
    this.approvalHooks.register(this.hook.resourceHook);
    this.contentHooks.register(this.hook);
    this.mediaGrants.register((tx, actor, assetId, fileId) =>
      this.svc.mayOpenFile(tx, actor, assetId, fileId),
    );
  }
}
