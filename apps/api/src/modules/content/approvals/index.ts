export { ContentApprovalsModule } from './content-approvals.module.js';
export {
  ClientApprovers,
  explicitMembershipResolver,
  type ClientApproverContext,
  type ClientRecipientsChanged,
  type ClientRequestEnded,
  type ClientRequestOpened,
  type ClientApproverResolver,
} from './client-approvers.js';
export {
  CONTENT_APPROVAL_RESOURCE,
  DEFAULT_CONTENT_TEMPLATE_KEY,
  type ContentApprovalData,
} from './content-approvals.hook.js';
export { ContentApprovalsService } from './content-approvals.service.js';
export { CONTENT_APPROVAL_ERROR } from './content-approvals.errors.js';
export type {
  ApprovalSettingsDto,
  ContentApprovalPreviewDto,
  ContentApprovalSummaryDto,
  PostApprovalDto,
} from './content-approvals.service.js';
