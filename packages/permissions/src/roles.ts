import { CLIENT_PERMISSIONS, STAFF_PERMISSIONS, type Permission } from './catalog.js';
import type { ScopeType } from './scope.js';
import type { RoleDefinition } from './types.js';

export const DEFAULT_ROLE_KEYS = [
  'owner',
  'executive',
  'department_manager',
  'project_manager',
  'team_lead',
  'employee',
  'marketing_manager',
  'creator_designer',
  'publisher',
  'client',
] as const;

export type DefaultRoleKey = (typeof DEFAULT_ROLE_KEYS)[number];

export interface DefaultRole extends RoleDefinition {
  readonly key: DefaultRoleKey;
  readonly name: string;
  readonly permissions: readonly Permission[];
  readonly participantOnly: readonly Permission[];
  readonly grantableScopes: readonly ScopeType[];
}

interface RoleInput {
  key: DefaultRoleKey;
  name: string;
  permissions: readonly Permission[];
  participantOnly?: readonly Permission[];
  grantableScopes: readonly ScopeType[];
  isClientRole?: boolean;
}

const role = (input: RoleInput): DefaultRole =>
  Object.freeze({
    key: input.key,
    name: input.name,
    permissions: Object.freeze([...input.permissions]),
    participantOnly: Object.freeze([...(input.participantOnly ?? [])]),
    grantableScopes: Object.freeze([...input.grantableScopes]),
    ...(input.isClientRole ? { isClientRole: true } : {}),
  });

// Shared building blocks -----------------------------------------------------

const collaboration: readonly Permission[] = ['comment.create', 'file.read', 'file.upload'];
const timeTracking: readonly Permission[] = ['timesheet.log', 'timesheet.submit'];
/** Everyone who tracks time also writes a daily report. */
const dailyReport: readonly Permission[] = ['daily_report.submit'];
const taskManagement: readonly Permission[] = [
  'task.read',
  'task.create',
  'task.update',
  'task.assign',
  'task.transition',
  'task.submit',
];

/**
 * Default roles (spec p.3). Roles are editable collections of permissions; a
 * deployment stores its own copy. The platform administrator is a deployment
 * role outside tenants and is deliberately not modelled here.
 */
export const DEFAULT_ROLES: Readonly<Record<DefaultRoleKey, DefaultRole>> = Object.freeze({
  // Owner holds every staff permission so it can delegate any of them (delegation
  // is limited to permissions the granter holds). Separation of duties such as
  // self-approval is a workflow rule, not an RBAC one.
  owner: role({
    key: 'owner',
    name: 'Owner',
    permissions: STAFF_PERMISSIONS,
    grantableScopes: ['org'],
  }),

  executive: role({
    key: 'executive',
    name: 'Executive',
    permissions: [
      'project.read',
      'task.read',
      'file.read',
      'comment.create',
      'approval.read',
      'approval.decide',
      'member.read',
      'report.read',
      'report.export',
      'goal.read',
      'goal.manage',
      'workload.read',
      'social.read',
      'social.read_analytics',
      'knowledge.read',
      'ai.use',
      'procedure.read',
    ],
    grantableScopes: ['org', 'workspace'],
  }),

  department_manager: role({
    key: 'department_manager',
    name: 'Department Manager',
    permissions: [
      ...taskManagement,
      ...collaboration,
      ...timeTracking,
      ...dailyReport,
      'daily_report.read',
      'department.manage',
      'team.manage',
      'member.read',
      'member.invite',
      'member.manage',
      'role.grant',
      'project.read',
      'project.create',
      'project.update',
      'project.archive',
      'project.manage_members',
      'project.manage_budget',
      'project.deliver',
      'task.review',
      'approval.read',
      'approval.request',
      'approval.decide',
      'approval.delegate',
      'timesheet.read',
      'timesheet.approve',
      'workload.read',
      'workload.manage',
      'report.read',
      'goal.read',
      'knowledge.read',
      'ai.use',
      'procedure.read',
      'project_stage.update',
      'project_profile.manage',
      'project_secret.reveal',
    ],
    grantableScopes: ['department'],
  }),

  project_manager: role({
    key: 'project_manager',
    name: 'Project Manager',
    permissions: [
      ...taskManagement,
      ...collaboration,
      ...timeTracking,
      ...dailyReport,
      'daily_report.read',
      'role.grant',
      'project.read',
      'project.update',
      'project.manage_members',
      'project.manage_budget',
      'project.deliver',
      'approval.read',
      'approval.request',
      'approval.decide',
      'timesheet.read',
      'timesheet.approve',
      'workload.read',
      'workload.manage',
      'report.read',
      'client.manage_access',
      'ai.use',
      'procedure.read',
      'project_stage.update',
      'project_profile.manage',
      'project_secret.reveal',
    ],
    grantableScopes: ['project'],
  }),

  team_lead: role({
    key: 'team_lead',
    name: 'Team Lead / QA Reviewer',
    permissions: [
      ...taskManagement,
      ...collaboration,
      ...timeTracking,
      ...dailyReport,
      'daily_report.read',
      'task.review',
      'project.read',
      'approval.read',
      'approval.request',
      'approval.decide',
      'workload.read',
      'ai.use',
      'procedure.read',
      'project_stage.update',
    ],
    grantableScopes: ['department', 'project'],
  }),

  employee: role({
    key: 'employee',
    name: 'Employee',
    permissions: [
      'project.read',
      'task.read',
      ...collaboration,
      ...timeTracking,
      ...dailyReport,
      'ai.use',
      'procedure.read',
      'project_stage.update',
    ],
    participantOnly: ['task.update', 'task.transition', 'task.submit', 'approval.read'],
    grantableScopes: ['department', 'project'],
  }),

  marketing_manager: role({
    key: 'marketing_manager',
    name: 'Marketing Manager',
    permissions: [
      ...collaboration,
      ...timeTracking,
      ...dailyReport,
      'daily_report.read',
      'project.read',
      'task.read',
      'task.create',
      'task.update',
      'task.assign',
      'approval.read',
      'approval.request',
      'approval.decide',
      'social.read',
      'social.create_content',
      'social.manage_brand',
      'social.manage_campaign',
      'social.connect_account',
      'social.read_analytics',
      'report.read',
      'knowledge.read',
      'ai.use',
      'procedure.read',
      'project_stage.update',
    ],
    grantableScopes: ['org', 'workspace', 'department'],
  }),

  creator_designer: role({
    key: 'creator_designer',
    name: 'Creator / Designer',
    permissions: [
      ...collaboration,
      ...timeTracking,
      ...dailyReport,
      'project.read',
      'task.read',
      'social.read',
      'social.create_content',
      'ai.use',
      'procedure.read',
      'project_stage.update',
    ],
    participantOnly: ['task.update', 'task.transition', 'task.submit'],
    grantableScopes: ['org', 'workspace', 'department', 'project'],
  }),

  publisher: role({
    key: 'publisher',
    name: 'Publisher',
    permissions: [
      'comment.create',
      'file.read',
      ...timeTracking,
      ...dailyReport,
      'project.read',
      'task.read',
      'social.read',
      'social.schedule',
      'social.publish',
      'social.read_analytics',
      'procedure.read',
    ],
    grantableScopes: ['org', 'workspace', 'department', 'project'],
  }),

  client: role({
    key: 'client',
    name: 'Client / Guest',
    permissions: [
      'client.portal_access',
      'project.read',
      'file.read',
      'comment.create',
      'approval.read',
      'approval.decide',
    ],
    grantableScopes: ['project', 'resource'],
    isClientRole: true,
  }),
});

export function getDefaultRole(key: DefaultRoleKey): DefaultRole {
  return DEFAULT_ROLES[key];
}

/** Sanity check used by tests: every client role permission must be client-safe. */
export const CLIENT_SAFE_PERMISSION_SET: ReadonlySet<Permission> = new Set(CLIENT_PERMISSIONS);
