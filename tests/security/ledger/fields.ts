/**
 * IDOR probes: which Org A table a UUID-typed request field (body or query) points at. When the owner of Org B
 * replays an operation, every UUID field is filled with the id of a real Org A row of that table, so an endpoint
 * that trusts a foreign key from the body (instead of resolving it inside the caller's tenant) is caught.
 *
 * Keys are `<field>` or `<METHOD path>#<field>` (the latter wins). The inventory test fails for a UUID field that is
 * not listed here.
 */
export const UUID_FIELDS: Readonly<Record<string, string>> = {
  // people and structure
  membershipId: 'memberships',
  membershipIds: 'memberships',
  ownerMembershipId: 'memberships',
  delegatorMembershipId: 'memberships',
  delegateMembershipId: 'memberships',
  successorMembershipId: 'memberships',
  managerMembershipId: 'memberships',
  reviewerMembershipId: 'memberships',
  approverMembershipId: 'memberships',
  assigneeMembershipId: 'memberships',
  assigneeMembershipIds: 'memberships',
  recipientMembershipIds: 'memberships',
  brandApproverMembershipIds: 'memberships',
  clientRecipientIds: 'memberships',
  onBehalfOf: 'memberships',
  assignee: 'memberships',
  actorUserId: 'users',
  userIds: 'users',
  fromUserId: 'users',
  channelId: 'chat_channels',
  clientId: 'chat_messages',
  roleId: 'roles',
  demoteToRoleId: 'roles',
  scopeId: 'departments',
  departmentId: 'departments',
  teamId: 'teams',
  recommendationId: 'template_recommendations',
  workspaceId: 'workspaces',
  // work
  projectId: 'projects',
  projectIds: 'projects',
  taskId: 'tasks',
  predecessorId: 'tasks',
  afterTaskId: 'tasks',
  sprintId: 'sprints',
  phaseId: 'project_phases',
  milestoneId: 'milestones',
  deliverableId: 'deliverables',
  deliverableVersionIds: 'deliverable_versions',
  fileIds: 'files',
  fileId: 'files',
  entryId: 'time_entries',
  scheduleId: 'work_schedules',
  folderId: 'knowledge_folders',
  parentObjectiveId: 'objectives',
  templateId: 'approval_templates',
  stepId: 'approval_request_steps',
  // marketing
  'POST /content-plan/one-os/send#postIds': 'content_plan_posts',
  brandId: 'brands',
  campaignId: 'campaigns',
  ideaId: 'content_ideas',
  postId: 'content_posts',
  versionId: 'content_versions',
  assetVersionId: 'media_asset_versions',
  socialAccountId: 'social_accounts',
  accountId: 'social_accounts',
  accountIds: 'social_accounts',
  workflowId: 'workflows',
  // polymorphic targets (`resourceType` is synthesized as the matching type)
  resourceId: 'tasks',
  // route-specific
  'POST /departments#parentId': 'departments',
  'PATCH /departments/{id}#parentId': 'departments',
  'PATCH /tasks/{id}#parentId': 'tasks',
  // acceptanceCriteria[].id: a criterion id; any foreign uuid probes it
  'PATCH /tasks/{id}#id': 'tasks',
  'POST /projects/{projectId}/tasks#id': 'tasks',
  'POST /knowledge/folders#parentId': 'knowledge_folders',
  'POST /projects/{projectId}/tasks#parentId': 'tasks',
  'GET /projects/{projectId}/tasks#parentId': 'tasks',
  'POST /comments#parentId': 'comments',
  'POST /chat/channels/{id}/messages#parentId': 'chat_messages',
  'POST /chat/messages/{id}/tasks#parentId': 'tasks',
  'POST /chat/messages/{id}/tasks#id': 'tasks',
  'POST /projects/{projectId}/tasks/bulk#id': 'tasks',
  'POST /tasks/{id}/blockers#unblockerMembershipId': 'memberships',
  // the organization a support engineer asks to enter: Org A from Org B must not open a grant on Org A
  'POST /support-access/requests#organizationId': 'organizations',
  'POST /projects#templateId': 'project_templates',
  'PUT /projects/{projectId}/client-access/shares#resourceId': 'milestones',
  'POST /files/uploads#resourceId': 'projects',
  'GET /files#resourceId': 'projects',
};

/** Value of a `resourceType` field next to a probed `resourceId` (must match the table above). */
export const RESOURCE_TYPE_FOR: Readonly<Record<string, string>> = {
  'PUT /projects/{projectId}/client-access/shares': 'milestone',
  'POST /files/uploads': 'project',
  'GET /files': 'project',
};
export const DEFAULT_RESOURCE_TYPE = 'task';

export function uuidFieldTable(opKey: string, field: string): string | undefined {
  return UUID_FIELDS[`${opKey}#${field}`] ?? UUID_FIELDS[field];
}
