import type { ScopeType } from './scope.js';

/**
 * Who a permission may ever be given to.
 * - `internal`: staff only. A client / guest can NEVER hold or exercise it.
 * - `both`: staff and clients (for explicitly shared resources).
 * - `client`: client portal only.
 */
export type PermissionAudience = 'internal' | 'both' | 'client';

export interface PermissionDefinition {
  readonly description: string;
  readonly audience: PermissionAudience;
  /**
   * The narrowest scope type at which a grant containing this permission is
   * effective. A grant scoped narrower than this is ignored for the permission
   * (for example `org.manage` is only meaningful on an org-scoped grant).
   */
  readonly narrowestScope: ScopeType;
}

const def = (
  description: string,
  narrowestScope: ScopeType = 'resource',
  audience: PermissionAudience = 'internal',
): PermissionDefinition => ({ description, audience, narrowestScope });

/** The permission catalog. Add new permissions here; everything else derives from it. */
export const PERMISSION_DEFINITIONS = {
  // Organization, identity and administration
  'org.manage': def('Manage organization settings, branding, locale and schedules', 'org'),
  'org.transfer_ownership': def('Transfer organization ownership to an active successor', 'org'),
  'admin.settings': def('Change administrative settings and access policies', 'org'),
  'integration.manage': def('Configure organization integrations and credentials', 'org'),
  'workspace.manage': def('Manage workspaces', 'workspace'),
  'department.manage': def('Manage departments and reporting lines', 'department'),
  'team.manage': def('Manage teams and team membership', 'department'),
  'member.read': def('View organization members', 'department'),
  'member.invite': def('Invite members', 'department'),
  'member.manage': def('Edit member profiles and placement', 'department'),
  'member.suspend': def('Suspend, reactivate or remove members', 'department'),
  'role.manage': def('Create and edit role definitions', 'org'),
  'role.grant': def('Grant and revoke roles within own grantable scope', 'project'),
  'audit.read': def('Read audit logs', 'org'),
  'audit.export': def('Export audit logs', 'org'),

  // Projects
  'project.read': def('View projects', 'resource', 'both'),
  'project.create': def('Create projects', 'department'),
  'project.update': def('Edit project details, phases, milestones and risks', 'project'),
  'project.archive': def('Archive projects', 'project'),
  'project.manage_members': def('Manage project membership', 'project'),
  'project.manage_budget': def('Manage project budget and change requests', 'project'),
  'project.deliver': def('Mark a project delivered once gates pass', 'project'),

  // Tasks, collaboration and files
  'task.read': def('View tasks'),
  'task.create': def('Create tasks and subtasks'),
  'task.update': def('Edit task fields'),
  'task.assign': def('Assign and reassign tasks'),
  'task.transition': def('Move tasks between workflow states'),
  'task.submit': def('Submit task deliverables for review'),
  'task.review': def('Review and QA submitted work'),
  'task.delete': def('Delete tasks'),
  'comment.create': def('Comment on shared or accessible work', 'resource', 'both'),
  'file.read': def('View and download files and deliverables', 'resource', 'both'),
  'file.upload': def('Upload files and deliverable versions'),
  'file.delete': def('Delete files'),

  // Approvals
  'approval.read': def('View approval requests', 'resource', 'both'),
  'approval.request': def('Submit approval requests'),
  'approval.decide': def(
    'Approve, reject or request changes on assigned steps',
    'resource',
    'both',
  ),
  'approval.delegate': def('Delegate approval steps', 'department'),
  'approval.manage_templates': def('Create and version approval templates', 'workspace'),

  // Social studio
  'social.read': def('View brands, campaigns, content and the social calendar'),
  'social.create_content': def('Create and edit content and creative assets'),
  'social.manage_brand': def('Manage brands and brand membership', 'department'),
  'social.manage_campaign': def('Manage campaigns', 'department'),
  'social.schedule': def('Schedule and cancel approved posts on authorized accounts'),
  'social.publish': def('Publish approved posts on authorized accounts'),
  'social.connect_account': def('Connect and disconnect social accounts', 'department'),
  'social.read_analytics': def('View social analytics'),

  // Time and capacity
  'timesheet.log': def('Log time and run timers'),
  'timesheet.submit': def('Submit own timesheets'),
  'timesheet.read': def("View other people's timesheets", 'project'),
  'timesheet.approve': def('Approve timesheets', 'project'),
  'timesheet.export': def('Export approved timesheets', 'project'),
  'workload.read': def('View workload and capacity', 'project'),
  'workload.manage': def('Allocate resources and manage capacity', 'project'),

  // Daily reports (own report; the team view is scoped by who the reader may see)
  'daily_report.submit': def('Write and submit your own daily report'),
  'daily_report.read': def('Read the daily reports of the people in your scope', 'project'),

  // Reporting, goals, knowledge
  'report.read': def('View reports and dashboards', 'project'),
  'report.export': def('Export reports', 'project'),
  'goal.read': def('View goals and OKRs', 'department'),
  'goal.manage': def('Manage goals and OKRs', 'department'),
  'knowledge.read': def('Read knowledge articles', 'department'),
  'knowledge.manage': def('Author and review knowledge articles', 'department'),

  // Delivery procedure (v1.2)
  'procedure.read': def('View delivery procedure templates and project procedures'),
  'procedure.manage': def('Manage delivery procedure templates and role defaults', 'org'),
  'project_stage.update': def(
    'Work on procedure stages: start, check criteria, link outputs, complete',
    'project',
  ),
  'project_profile.manage': def(
    'Manage the project profile: environments and test accounts',
    'project',
  ),
  'project_secret.reveal': def('Reveal project test-account secrets (audited)', 'project'),

  // Client portal
  'client.portal_access': def('Use the client portal', 'resource', 'client'),
  'client.manage_access': def('Share resources with clients and manage client grants', 'project'),

  // Automation and AI
  'automation.manage': def('Build, publish and run automations', 'workspace'),
  'automation.read': def('View automations, their runs and step outcomes', 'workspace'),
  'automation.replay': def('Replay failed automation runs (audited)', 'org'),
  'ai.use': def('Use permission-aware AI assistance'),
  'ai.manage_policy': def(
    'Manage the AI policy: providers, models, budgets, retention and redaction',
    'org',
  ),

  // Tenant settings and feature flags
  'settings.manage': def('Manage tenant settings and feature flags', 'org'),

  // Support access (operator access to this organization)
  'support_access.manage': def(
    'Grant, deny and revoke time-limited support access for platform operators',
    'org',
  ),

  // Legal holds
  'legal_hold.manage': def(
    'Place and release legal holds that block deletion and retention purge of project or user data',
    'org',
  ),
} as const satisfies Record<string, PermissionDefinition>;

export type Permission = keyof typeof PERMISSION_DEFINITIONS;

export const PERMISSIONS: readonly Permission[] = Object.freeze(
  Object.keys(PERMISSION_DEFINITIONS) as Permission[],
);

export function isPermission(value: unknown): value is Permission {
  return typeof value === 'string' && Object.hasOwn(PERMISSION_DEFINITIONS, value);
}

export function getPermissionDefinition(permission: Permission): PermissionDefinition {
  return PERMISSION_DEFINITIONS[permission];
}

/** Permissions a client / guest may ever exercise (audience `both` or `client`). */
export const CLIENT_PERMISSIONS: readonly Permission[] = Object.freeze(
  PERMISSIONS.filter((p) => PERMISSION_DEFINITIONS[p].audience !== 'internal'),
);

/** Permissions given to staff roles (everything except the client-portal-only ones). */
export const STAFF_PERMISSIONS: readonly Permission[] = Object.freeze(
  PERMISSIONS.filter((p) => PERMISSION_DEFINITIONS[p].audience !== 'client'),
);

export function isClientPermission(permission: Permission): boolean {
  return PERMISSION_DEFINITIONS[permission].audience !== 'internal';
}
