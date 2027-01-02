/**
 * Org-scoped routes that deliberately have NO tool. The coverage test (`registry.coverage.unit.test.ts`) requires
 * every org-scoped route to be mirrored by exactly one tool or listed here with one of the allowed reasons.
 */
export type ExclusionReason =
  /** Owner ruling R1: deletion through tools is soft (archive) only; hard deletes get no tool. */
  | 'hard-delete'
  /** File bytes: tools expose metadata and a signed link instead. */
  | 'binary-download/upload'
  | 'auth/session'
  /** Answers with a secret in clear: for the person in the app, never for a model. */
  | 'secret-disclosure'
  /** The person's own decision about what an AI app asked for: nothing but the app's page may reach it. */
  | 'human-approval'
  /** Client portal routes (client accounts only). */
  | 'portal-only'
  | 'webhook-ingress'
  /** Support-access and maintenance internals. */
  | 'admin-internal'
  /** The assistant's own routes. */
  | 'ai-self';

export interface ExcludedRoute {
  route: string;
  reason: ExclusionReason;
  note?: string;
}

export const EXCLUDED_ROUTES: readonly ExcludedRoute[] = [
  // tasks
  { route: 'DELETE /tasks/:id/checklist/:itemId', reason: 'hard-delete' },
  { route: 'DELETE /tasks/:id/dependencies/:dependencyId', reason: 'hard-delete' },
  // projects
  { route: 'DELETE /projects/:id/phases/:phaseId', reason: 'hard-delete' },
  { route: 'DELETE /projects/:id/milestones/:milestoneId', reason: 'hard-delete' },
  { route: 'DELETE /projects/:id/deliverables/:deliverableId', reason: 'hard-delete' },
  { route: 'DELETE /project-templates/:id', reason: 'hard-delete' },
  // knowledge
  {
    route: 'DELETE /knowledge/folders/:id',
    reason: 'hard-delete',
    note: 'Deletes the (empty) folder row.',
  },
  // capacity: these rows are deleted outright (no archive); editing or a new row is the tool path
  {
    route: 'DELETE /capacity/schedules/:id',
    reason: 'hard-delete',
    note: 'Deletes the schedule and its holidays.',
  },
  {
    route: 'DELETE /capacity/assignments/:id',
    reason: 'hard-delete',
    note: 'Deletes the assignment row.',
  },
  {
    route: 'DELETE /capacity/holidays/:id',
    reason: 'hard-delete',
    note: 'Deletes the holiday row.',
  },
  {
    route: 'DELETE /capacity/allocations/:id',
    reason: 'hard-delete',
    note: 'Deletes the allocation row.',
  },
  // saved-views
  { route: 'DELETE /saved-views/:id', reason: 'hard-delete', note: 'Deletes the saved view row.' },
  // members: removal deletes the membership and its grants; suspend_member is the reversible tool
  {
    route: 'DELETE /members/:id',
    reason: 'hard-delete',
    note: 'Deletes the membership; use suspend_member.',
  },
  // roles / teams / departments
  {
    route: 'DELETE /roles/:id',
    reason: 'hard-delete',
    note: 'Deletes the role and its grant history rows.',
  },
  { route: 'DELETE /teams/:id', reason: 'hard-delete', note: 'Deletes the team row.' },
  { route: 'DELETE /departments/:id', reason: 'hard-delete', note: 'Deletes the department row.' },
  // audit: list_audit_logs covers reading
  {
    route: 'GET /audit-logs/export',
    reason: 'binary-download/upload',
    note: 'Streams a CSV file and requires a fresh MFA step-up; list_audit_logs reads the same rows.',
  },
  // support-access
  {
    route: 'POST /support-access/grants/:id/approve',
    reason: 'admin-internal',
    note: 'Lets a platform operator into the tenant and requires a fresh MFA step-up: a person approves in the app.',
  },
  // mcp-server: credentials are created and revoked by the person in the app, never by a client holding one
  { route: 'GET /mcp-tokens', reason: 'auth/session' },
  { route: 'POST /mcp-tokens', reason: 'auth/session' },
  { route: 'POST /mcp-tokens/:id/revoke', reason: 'auth/session' },
  {
    route: 'GET /me/mcp-activity',
    reason: 'auth/session',
    note: 'The connections page view of what MCP clients did as the person; not a tool for those clients.',
  },
  { route: 'GET /mcp-approvals', reason: 'human-approval' },
  { route: 'GET /mcp-connections', reason: 'auth/session' },
  { route: 'POST /mcp-connections/:id/revoke', reason: 'auth/session' },
  { route: 'GET /members/:id/mcp-connections', reason: 'auth/session' },
  { route: 'POST /members/:id/mcp-connections/revoke', reason: 'auth/session' },
  { route: 'POST /mcp-approvals/:id/approve', reason: 'human-approval' },
  { route: 'POST /mcp-approvals/:id/reject', reason: 'human-approval' },
  // One OS: a key is typed by an admin in the app, never handed to an assistant
  {
    route: 'PUT /content-plan/one-os',
    reason: 'admin-internal',
    note: 'Carries the One OS key; an admin connects it in the app.',
  },
  {
    route: 'DELETE /content-plan/one-os',
    reason: 'admin-internal',
    note: 'Removes the stored One OS key; an admin does it in the app.',
  },
  // delivery (M3 PR A)
  {
    route: 'POST /approvals/maintenance/timers',
    reason: 'admin-internal',
    note: 'Fires due approval reminders and escalations; run by the scheduler, not a user action.',
  },
  {
    route: 'DELETE /projects/:id/environments/:envId',
    reason: 'hard-delete',
    note: 'Deletes the environment row and its test accounts for good (deleteMany).',
  },
  {
    route: 'DELETE /projects/:id/environments/:envId/credentials/:credId',
    reason: 'hard-delete',
    note: 'Deletes the stored test account for good (deleteMany).',
  },
  {
    route: 'POST /projects/:id/environments/:envId/credentials/:credId/reveal',
    reason: 'secret-disclosure',
    note: 'Shows the password of a test account; a person reveals it on the project page.',
  },
  {
    route: 'DELETE /budget/lines/:id',
    reason: 'hard-delete',
    note: 'Deletes the budget line row for good (deleteMany).',
  },
  {
    route: 'POST /files/uploads',
    reason: 'binary-download/upload',
    note: 'Returns a presigned PUT for the raw bytes, which a model cannot send; list_files / get_file / get_file_download_link cover the rest.',
  },
  {
    route: 'POST /files/:id/complete',
    reason: 'binary-download/upload',
    note: 'Second step of the byte upload (after the presigned PUT); meaningless without it.',
  },
  // social-accounts
  {
    route: 'POST /social/accounts/callback',
    reason: 'auth/session',
    note: 'OAuth step 2: the browser callback page posts the provider state and code; connect_social_account starts it',
  },
  // notifications
  {
    route: 'POST /notifications/push/subscriptions',
    reason: 'auth/session',
    note: 'Registers the browser that calls it, with keys only that browser has; get_push_notifications tells where',
  },
  // ai-agent: the Plan Assistant's own conversation routes (an assistant/MCP client must not drive another assistant)
  { route: 'GET /ai/agent/conversations', reason: 'ai-self' },
  { route: 'POST /ai/agent/conversations', reason: 'ai-self' },
  { route: 'GET /ai/agent/conversations/:id', reason: 'ai-self' },
  { route: 'POST /ai/agent/conversations/:id/messages', reason: 'ai-self' },
  { route: 'POST /ai/agent/actions/:id/confirm', reason: 'ai-self' },
  { route: 'POST /ai/agent/actions/:id/reject', reason: 'ai-self' },
];
