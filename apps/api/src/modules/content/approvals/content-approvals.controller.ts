import { Body, Controller, Delete, Get, HttpCode, Param, Put, Query } from '@nestjs/common';
import { CurrentActor, type Actor } from '../../organizations/actor.js';
import { RequireAnyScope } from '../../organizations/authz.js';
import { UuidPipe, ZodPipe } from '../../organizations/zod.pipe.js';
import {
  putApprovalSettingsBody,
  summariesQuery,
  type PutApprovalSettingsBody,
  type SummariesQuery,
} from './content-approvals.schemas.js';
import { ContentApprovalsService } from './content-approvals.service.js';

/**
 * Content approvals (task 3.3). Decisions themselves go through the approval engine API
 * (`POST /approvals/requests/:id/decisions`); this controller adds the exact-version preview, inbox descriptions,
 * the approval history of a post and the per-brand route. The service decides who may see what (404 otherwise):
 * an approver needs only `approval.read`-level access to the request, not to the brand.
 */
@Controller('content')
export class ContentApprovalsController {
  constructor(private readonly svc: ContentApprovalsService) {}

  @Get('approvals/summaries')
  @RequireAnyScope('approval.read', 'approval.decide', 'social.read')
  summaries(@CurrentActor() actor: Actor, @Query(new ZodPipe(summariesQuery)) q: SummariesQuery) {
    return this.svc.summaries(actor, q.requestIds);
  }

  @Get('approvals/:requestId/preview')
  @RequireAnyScope('approval.read', 'approval.decide', 'social.read')
  preview(@CurrentActor() actor: Actor, @Param('requestId', UuidPipe) requestId: string) {
    return this.svc.preview(actor, requestId);
  }

  @Get('posts/:postId/approvals')
  @RequireAnyScope('social.read')
  forPost(@CurrentActor() actor: Actor, @Param('postId', UuidPipe) postId: string) {
    return this.svc.forPost(actor, postId);
  }

  @Get('brands/:brandId/approval-settings')
  @RequireAnyScope('social.read')
  getSettings(@CurrentActor() actor: Actor, @Param('brandId', UuidPipe) brandId: string) {
    return this.svc.getSettings(actor, brandId);
  }

  @Put('brands/:brandId/approval-settings')
  @RequireAnyScope('social.manage_brand')
  putSettings(
    @CurrentActor() actor: Actor,
    @Param('brandId', UuidPipe) brandId: string,
    @Body(new ZodPipe(putApprovalSettingsBody)) body: PutApprovalSettingsBody,
  ) {
    return this.svc.putSettings(actor, brandId, body);
  }

  /** Takes the frozen version of a post away from the clients it was shared with (audited). */
  @Delete('posts/:postId/client-share')
  @HttpCode(204)
  @RequireAnyScope('social.manage_brand')
  unshare(@CurrentActor() actor: Actor, @Param('postId', UuidPipe) postId: string): Promise<void> {
    return this.svc.unshareFromClients(actor, postId);
  }
}
