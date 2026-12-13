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
  'createApprovalRetractionHandler',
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

export const WORKER_JOBS: Readonly<Record<string, string>> = {
  dispatcher: 'claims due outbox events across tenants (plan_outbox_claim) and enqueues ids only',
  approvalTimers: 'discovers due approval timers, fires each inside its own tenant',
  reportSchedules: 'discovers due report schedules, renders each inside its own tenant',
  aiRetention: 'discovers organizations with expired AI content, purges inside each tenant',
  automationTimers: 'discovers due automation schedules, records runs inside each tenant',
  publishing:
    'runs due publishing jobs; runJob/reconcileJob/recoverStuck(org, jobId) replayed cross-tenant',
  metrics: 'pulls provider metrics; pullAccount(org, accountId) replayed cross-tenant',
};

export const API_RUNNERS: Readonly<Record<string, string>> = {
  'apps/api/src/modules/automation/engine/runner.ts AutomationRunner':
    'executes due workflow runs; AutomationExecutor.execute(org, runId) replayed cross-tenant',
};
