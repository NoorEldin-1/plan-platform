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
  // mcp-server: credentials are created and revoked by the person in the app, never by a client holding one
  { route: 'GET /mcp-tokens', reason: 'auth/session' },
  { route: 'POST /mcp-tokens', reason: 'auth/session' },
  { route: 'POST /mcp-tokens/:id/revoke', reason: 'auth/session' },
];
