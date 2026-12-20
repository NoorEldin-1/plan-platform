import { createHash } from 'node:crypto';

/** Stable uuid derived from a name (sha-1 based, v5-shaped) so seeds are idempotent. */
export function deterministicUuid(name: string): string {
  const h = createHash('sha1').update(`plan-seed:${name}`).digest('hex');
  const variant = ((parseInt(h.slice(16, 18), 16) & 0x3f) | 0x80).toString(16).padStart(2, '0');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-5${h.slice(13, 16)}-${variant}${h.slice(18, 20)}-${h.slice(20, 32)}`;
}

// NOTE: the permission catalogue of record lives in @plan/permissions (task 1.8).
// This list only has to be rich enough to give the demo roles realistic grants.
const PERMISSION_KEYS = [
  ['org.manage', 'Manage organization settings'],
  ['member.invite', 'Invite members'],
  ['member.manage', 'Manage and suspend members'],
  ['role.manage', 'Create and edit roles, grant roles'],
  ['audit.read', 'Read the audit log'],
  ['project.read', 'Read projects'],
  ['project.create', 'Create projects'],
  ['project.manage', 'Manage projects'],
  ['task.read', 'Read tasks'],
  ['task.create', 'Create tasks'],
  ['task.update', 'Update tasks'],
  ['task.assign', 'Assign tasks'],
  ['task.submit', 'Submit tasks for review'],
  ['approval.decide', 'Decide approval requests'],
  ['report.read', 'Read reports'],
  ['report.export', 'Export reports'],
  ['time.log', 'Log time'],
  ['social.publish', 'Publish social content'],
  ['procedure.read', 'View delivery procedures'],
  ['procedure.manage', 'Manage delivery procedure templates and role defaults'],
  ['project_stage.update', 'Work on procedure stages'],
  ['project_profile.manage', 'Manage the project profile'],
  ['project_secret.reveal', 'Reveal project test-account secrets'],
] as const;

const ALL = PERMISSION_KEYS.map(([k]) => k as string);

export const SEED = {
  oidcIssuer: process.env.OIDC_ISSUER ?? 'http://localhost:8080/realms/plan',
  permissions: PERMISSION_KEYS.map(([key, description]) => ({
    id: deterministicUuid(`permission:${key}`),
    key: key as string,
    description: description as string,
  })),
  /** System roles created in every organization (editable copies are custom roles). */
  defaultRoles: [
    { key: 'owner', name: 'Owner', permissions: ALL },
    {
      key: 'executive',
      name: 'CEO / Executive',
      permissions: [
        'project.read',
        'task.read',
        'report.read',
        'report.export',
        'approval.decide',
        'audit.read',
      ],
    },
    {
      key: 'department_manager',
      name: 'Department Manager',
      permissions: [
        'project.read',
        'task.read',
        'task.assign',
        'approval.decide',
        'report.read',
        'member.invite',
      ],
    },
    {
      key: 'project_manager',
      name: 'Project Manager',
      permissions: [
        'project.read',
        'project.create',
        'project.manage',
        'task.read',
        'task.create',
        'task.update',
        'task.assign',
        'report.read',
      ],
    },
    {
      key: 'team_lead',
      name: 'Team Lead / QA Reviewer',
      permissions: ['project.read', 'task.read', 'task.update', 'task.assign', 'approval.decide'],
    },
    {
      key: 'employee',
      name: 'Employee',
      permissions: ['project.read', 'task.read', 'task.update', 'task.submit', 'time.log'],
    },
    {
      key: 'marketing_manager',
      name: 'Marketing Manager',
      permissions: [
        'project.read',
        'task.read',
        'approval.decide',
        'social.publish',
        'report.read',
      ],
    },
    {
      key: 'creator',
      name: 'Creator / Designer',
      permissions: ['project.read', 'task.read', 'task.update', 'task.submit', 'time.log'],
    },
    {
      key: 'publisher',
      name: 'Publisher',
      permissions: ['project.read', 'task.read', 'social.publish'],
    },
    { key: 'client', name: 'Client / Guest', permissions: ['project.read'] },
  ] as { key: string; name: string; permissions: string[] }[],
  orgs: [
    { id: deterministicUuid('org:a'), slug: 'org-a', name: 'Org A', key: 'a' },
    { id: deterministicUuid('org:b'), slug: 'org-b', name: 'Org B', key: 'b' },
    // Route x role matrix E2E: one login per default role, isolated from the Org A demo data other specs mutate.
    { id: deterministicUuid('org:m'), slug: 'org-matrix', name: 'Matrix Org', key: 'm' },
  ],
  // ids double as Keycloak subjects: give the realm users these ids (or the
  // identity layer links by email on first login).
  users: [
    {
      id: deterministicUuid('user:ownerA'),
      email: 'ownera@orga.test',
      displayName: 'Owner A',
      org: 'a',
      role: 'owner',
    },
    {
      id: deterministicUuid('user:memberA'),
      email: 'membera@orga.test',
      displayName: 'Member A',
      org: 'a',
      role: 'employee',
    },
    {
      // Own login for E2E specs that need an extra role without touching memberA (tests run in parallel).
      id: deterministicUuid('user:approverA'),
      email: 'approvera@orga.test',
      displayName: 'Approver A',
      org: 'a',
      role: 'employee',
    },
    {
      id: deterministicUuid('user:leadA'),
      email: 'leada@orga.test',
      displayName: 'Lead A',
      org: 'a',
      role: 'employee',
    },
    {
      id: deterministicUuid('user:reviewerA'),
      email: 'reviewera@orga.test',
      displayName: 'Reviewer A',
      org: 'a',
      role: 'employee',
    },
    {
      id: deterministicUuid('user:journeyA'),
      email: 'journeya@orga.test',
      displayName: 'Journey A',
      org: 'a',
      role: 'employee',
    },
    {
      id: deterministicUuid('user:capacityA'),
      email: 'capacitya@orga.test',
      displayName: 'Capacity A',
      org: 'a',
      role: 'employee',
    },
    {
      // Own login for the Studio publishing E2E (3.7b): holds exactly this role, nothing else mutates it.
      id: deterministicUuid('user:qaA'),
      email: 'qaa@orga.test',
      displayName: 'QA A',
      org: 'a',
      role: 'team_lead',
    },
    {
      // Own login for the Studio publishing E2E (3.7b): holds exactly this role, nothing else mutates it.
      id: deterministicUuid('user:marketingA'),
      email: 'marketinga@orga.test',
      displayName: 'Marketing A',
      org: 'a',
      role: 'marketing_manager',
    },
    {
      // Own login for the Studio publishing E2E (3.7b): holds exactly this role, nothing else mutates it.
      id: deterministicUuid('user:publisherA'),
      email: 'publishera@orga.test',
      displayName: 'Publisher A',
      org: 'a',
      role: 'publisher',
    },
    {
      // Studio E2E (3.7a): each gets a custom role by the spec (read only / read + create) for partial-permission checks.
      id: deterministicUuid('user:studioReaderA'),
      email: 'studioreadera@orga.test',
      displayName: 'Studio Reader A',
      org: 'a',
      role: 'employee',
    },
    {
      id: deterministicUuid('user:studioCreatorA'),
      email: 'studiocreatora@orga.test',
      displayName: 'Studio Creator A',
      org: 'a',
      role: 'employee',
    },
    {
      id: deterministicUuid('user:ownerB'),
      email: 'ownerb@orgb.test',
      displayName: 'Owner B',
      org: 'b',
      role: 'owner',
    },
    {
      id: deterministicUuid('user:mxOwner'),
      email: 'mx-owner@orgm.test',
      displayName: 'Matrix Owner',
      org: 'm',
      role: 'owner',
    },
    {
      id: deterministicUuid('user:mxExecutive'),
      email: 'mx-executive@orgm.test',
      displayName: 'Matrix Executive',
      org: 'm',
      role: 'executive',
    },
    {
      id: deterministicUuid('user:mxDepartmentManager'),
      email: 'mx-department-manager@orgm.test',
      displayName: 'Matrix Dept Manager',
      org: 'm',
      role: 'department_manager',
    },
    {
      id: deterministicUuid('user:mxProjectManager'),
      email: 'mx-project-manager@orgm.test',
      displayName: 'Matrix Project Manager',
      org: 'm',
      role: 'project_manager',
    },
    {
      id: deterministicUuid('user:mxTeamLead'),
      email: 'mx-team-lead@orgm.test',
      displayName: 'Matrix Team Lead',
      org: 'm',
      role: 'team_lead',
    },
    {
      id: deterministicUuid('user:mxEmployee'),
      email: 'mx-employee@orgm.test',
      displayName: 'Matrix Employee',
      org: 'm',
      role: 'employee',
    },
    {
      id: deterministicUuid('user:mxMarketingManager'),
      email: 'mx-marketing-manager@orgm.test',
      displayName: 'Matrix Marketing Manager',
      org: 'm',
      role: 'marketing_manager',
    },
    {
      id: deterministicUuid('user:mxCreator'),
      email: 'mx-creator@orgm.test',
      displayName: 'Matrix Creator',
      org: 'm',
      role: 'creator',
    },
    {
      id: deterministicUuid('user:mxPublisher'),
      email: 'mx-publisher@orgm.test',
      displayName: 'Matrix Publisher',
      org: 'm',
      role: 'publisher',
    },
    {
      id: deterministicUuid('user:mxClient'),
      email: 'mx-client@orgm.test',
      displayName: 'Matrix Client',
      org: 'm',
      role: 'client',
    },
    {
      // Own login for the AI E2E (4.4): a role without ai.use in org B, which no other spec touches.
      id: deterministicUuid('user:aiViewerB'),
      email: 'aiviewerb@orgb.test',
      displayName: 'AI Viewer B',
      org: 'b',
      role: 'publisher',
    },
  ],
} as const;

export function roleId(orgId: string, key: string): string {
  return deterministicUuid(`role:${orgId}:${key}`);
}
export function membershipId(orgId: string, userId: string): string {
  return deterministicUuid(`membership:${orgId}:${userId}`);
}
