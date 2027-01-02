/**
 * Background work. Three inventories, each must match the code exactly:
 *  - OUTBOX_EVENTS: event types the worker's HandlerRegistry consumes (BullMQ carries `{eventId, organizationId}`).
 *    Every type is replayed (a) with Org A's event id under Org B's organization id: the job must be skipped and the
 *    event left untouched; (b) as Org B's own event whose payload names Org A's ids: nothing of Org A may change
 *    and nothing may be delivered to Org A's people. `foreignPayload` builds (b).
 *  - WORKER_JOBS: the periodic jobs of WorkerRuntime (`tick()` discovery + per-tenant transactions), plus their
 *    per-tenant entry points replayed with a foreign organization.
 *  - API_RUNNERS: in-process runners of the API (automation executor).
 */
export interface ForeignIds {
  /** Org A row id of a table. */
  id(table: string): string;
  userA: { id: string; email: string };
}

export const OUTBOX_HANDLER_FACTORIES = [
  'createAiIndexHandler',
  'createApprovalRetractionHandler',
  'createChatProjectListHandler',
  'createChatProjectUpdatesHandler',
  'createChatPushHandler',
  'createExportJobHandler',
  'createFileScanHandler',
  'createInvitationEmailHandler',
  'createNotificationHandler',
  'createSearchIndexHandler',
] as const;

export const OUTBOX_EVENTS: Readonly<
  Record<
    string,
    {
      note: string;
      foreignPayload(a: ForeignIds): Record<string, unknown>;
      /** Table whose Org A id the Org B replay carries as the event's resourceId. */
      resourceTable?: string;
    }
  >
> = {
  'approval.approver.withdrawn': {
    note: 'deletes the approver notifications of ONE request inside the event org',
    foreignPayload: (a) => ({
      requestId: a.id('approval_requests'),
      approverMembershipId: a.id('memberships'),
    }),
  },
  'file.scan_requested': {
    note: 'scans one file of the event org',
    foreignPayload: (a) => ({ fileId: a.id('files') }),
  },
  'report.export_requested': {
    note: 'renders one export job of the event org',
    foreignPayload: (a) => ({ exportJobId: a.id('export_jobs') }),
  },
  'invitation.created': {
    note: 'mails the invitation of the event org (sealed token bound to the invitation id)',
    foreignPayload: (a) => ({
      invitationId: a.id('invitations'),
      email: a.userA.email,
      locale: 'en',
      organizationName: 'Org A',
      inviterName: 'Probe',
      roleName: 'Employee',
      expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
      sealedToken: 'not-a-sealed-token',
    }),
  },
  'invitation.resent': {
    note: 'same handler as invitation.created',
    foreignPayload: (a) => ({
      invitationId: a.id('invitations'),
      email: a.userA.email,
      locale: 'en',
      organizationName: 'Org A',
      inviterName: 'Probe',
      roleName: 'Employee',
      expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
      sealedToken: 'not-a-sealed-token',
    }),
  },
  'notification.requested': {
    note: "stores + mails + pushes to recipients that MUST be members of the event's org (FK to memberships)",
    foreignPayload: (a) => ({
      version: 1,
      eventType: 'task.assigned',
      category: 'task',
      title: { en: 'Probe', ar: 'Probe' },
      resource: { type: 'task', id: a.id('tasks') },
      recipients: [{ userId: a.userA.id, email: a.userA.email, locale: 'en' }],
    }),
  },
};

const SEARCH_CONTENT = [
  'knowledge.document.created',
  'knowledge.document.updated',
  'knowledge.document.submit',
  'knowledge.document.review',
  'knowledge.document.archive',
  'knowledge.document.revise',
];
const SEARCH_ACCESS = [
  'member.updated',
  'member.suspended',
  'member.reactivated',
  'member.removed',
  'member.grant_created',
  'member.grant_revoked',
  'role.updated',
  'role.deleted',
  'department.updated',
  'department.deleted',
  'tenant.feature_flags.updated',
];
// AI retrieval indexer (4.4): marks ONE source of the event org in ai_index_queue (knowledge.* share the search entries)
for (const [t, table] of [
  ['task.created', 'tasks'],
  ['task.updated', 'tasks'],
  ['task.deleted', 'tasks'],
  ['project.created', 'projects'],
  ['project.updated', 'projects'],
  ['project.member_added', 'projects'],
  ['project.deleted', 'projects'],
] as const)
  (OUTBOX_EVENTS as Record<string, unknown>)[t] = {
    note: 'AI index: queues ONE source of the event org by resource id (no text read)',
    foreignPayload: () => ({}),
    resourceTable: table,
  };
for (const t of SEARCH_CONTENT)
  (OUTBOX_EVENTS as Record<string, unknown>)[t] = {
    note: 'search index: re-syncs ONE document of the event org from the database (payload ignored)',
    foreignPayload: () => ({}),
    resourceTable: 'knowledge_documents',
  };
for (const t of SEARCH_ACCESS)
  (OUTBOX_EVENTS as Record<string, unknown>)[t] = {
    note: 'search index: rebuilds the event org index from its own rows',
    foreignPayload: () =>
      t === 'tenant.feature_flags.updated'
        ? { changes: { 'search.meilisearch': { from: false, to: true } } }
        : {},
  };

// Chat: one line about the project in the channel of that project
(OUTBOX_EVENTS as Record<string, unknown>)['task.completed'] = {
  note: 'chat: posts in the project channel of the event org; task, project and person are read inside it',
  foreignPayload: (a: ForeignIds) => ({
    taskId: a.id('tasks'),
    projectId: a.id('projects'),
    actorMembershipId: a.id('memberships'),
  }),
};
for (const t of ['project.status_changed', 'project.milestone_achieved'])
  (OUTBOX_EVENTS as Record<string, unknown>)[t] = {
    note: 'chat: posts in the project channel of the event org by resource id',
    foreignPayload: (a: ForeignIds) => ({
      to: 'active',
      name: 'Probe',
      actorMembershipId: a.id('memberships'),
    }),
    resourceTable: 'projects',
  };

(OUTBOX_EVENTS as Record<string, unknown>)['chat.push_requested'] = {
  note: 'chat: web push to devices registered in the event org by its active members; names only, no message text',
  foreignPayload: (a: ForeignIds) => ({
    channelId: a.id('chat_channels'),
    seq: 1,
    author: 'Probe',
    where: null,
    recipients: [{ userId: a.userA.id, locale: 'en', kind: 'direct' }],
  }),
};

export const WORKER_JOBS: Readonly<Record<string, string>> = {
  dispatcher: 'claims due outbox events across tenants (plan_outbox_claim) and enqueues ids only',
  approvalTimers: 'discovers due approval timers, fires each inside its own tenant',
  reportSchedules: 'discovers due report schedules, renders each inside its own tenant',
  aiRetention: 'discovers organizations with expired AI content, purges inside each tenant',
  chatRetention:
    'discovers organizations with chat messages past their limit, deletes inside each tenant (plan_chat_retention_purge)',
  fileRetention:
    'discovers organizations with files to purge, marks and deletes inside each tenant (plan_file_retention_mark)',
  automationTimers: 'discovers due automation schedules, records runs inside each tenant',
  publishing:
    'runs due publishing jobs; runJob/reconcileJob/recoverStuck(org, jobId) replayed cross-tenant',
  metrics: 'pulls provider metrics; pullAccount(org, accountId) replayed cross-tenant',
  competitors: 'refreshes competitor snapshots, each profile inside its own tenant',
  dailySummary:
    'discovers organizations at their summary hour (plan_daily_summary_due), sends inside each tenant',
  inbox: 'pulls social inbox items per connected account inside its own tenant (plan_inbox_due)',
  recurringTasks: 'generates due recurring tasks inside each tenant (plan_generate_recurring_task)',
  supportAccessExpiry: 'closes expired support access grants inside each tenant',
};

export const API_RUNNERS: Readonly<Record<string, string>> = {
  'apps/api/src/modules/ai/ai.index-runner.ts AiIndexRunner':
    'embeds queued sources per tenant through the AI gateway; never reads another tenant queue',
  'apps/api/src/modules/content-plan/one-os.runner.ts OneOsRunner':
    'reads One OS changes per connected organization; a post is found only by its id AND organization',
  'apps/api/src/modules/automation/engine/runner.ts AutomationRunner':
    'executes due workflow runs; AutomationExecutor.execute(org, runId) replayed cross-tenant',
};
