import type { Prisma } from '@plan/database';
import {
  availableTransitions,
  deliveryBlockers,
  permissionForTransition,
  type DeliveryBlocker,
  type ProjectStatus,
} from '@plan/validation';
import { can, type Principal } from '@plan/permissions';
import { capabilitiesFor, projectResource, type ProjectCapabilities } from './projects.access.js';

export const day = (d: Date): string => d.toISOString().slice(0, 10);
const iso = (d: Date): string => d.toISOString();
const money = (d: { toFixed(n: number): string } | null): string | null =>
  d ? d.toFixed(2) : null;

export interface ProjectOwnerDto {
  membershipId: string;
  userId: string;
  displayName: string;
  email: string;
}

export interface ProjectDto {
  id: string;
  code: string;
  title: string;
  titleAr: string | null;
  status: ProjectStatus;
  visibility: 'members' | 'org' | 'portal';
  /** True for archived projects: every write is refused until the project is restored. */
  readOnly: boolean;
  version: number;
  owner: ProjectOwnerDto;
  workspaceId: string | null;
  departmentId: string | null;
  clientReference: string | null;
  objective: string | null;
  scope: string | null;
  startDate: string;
  targetDate: string;
  /** Exact decimal as a string (never a float), with its ISO currency. */
  budget: string | null;
  currency: string | null;
  createdFromTemplate: string | null;
  memberCount: number;
  capabilities: ProjectCapabilities;
  /** Next states the CALLER may move the project to (lifecycle rules AND permissions). */
  transitions: ProjectStatus[];
  archivedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export const PROJECT_LIST_INCLUDE = {
  owner: { include: { user: true } },
  _count: { select: { members: true } },
} as const;

export type ProjectListRow = Prisma.ProjectGetPayload<{ include: typeof PROJECT_LIST_INCLUDE }>;

export function toProjectDto(row: ProjectListRow, principal: Principal): ProjectDto {
  const access = {
    id: row.id,
    organizationId: row.organizationId,
    workspaceId: row.workspaceId,
    departmentId: row.departmentId,
    ownerMembershipId: row.ownerMembershipId,
    visibility: row.visibility,
    deletedAt: row.deletedAt,
  };
  const resource = projectResource(access);
  return {
    id: row.id,
    code: row.code,
    title: row.title,
    titleAr: row.titleAr,
    status: row.status,
    visibility: row.visibility,
    readOnly: row.status === 'archived',
    version: row.version,
    owner: {
      membershipId: row.ownerMembershipId,
      userId: row.owner.userId,
      displayName: row.owner.user.displayName,
      email: row.owner.user.email,
    },
    workspaceId: row.workspaceId,
    departmentId: row.departmentId,
    clientReference: row.clientReference,
    objective: row.objective,
    scope: row.scope,
    startDate: day(row.startDate),
    targetDate: day(row.targetDate),
    budget: money(row.budget),
    currency: row.currency,
    createdFromTemplate: row.createdFromTemplate,
    memberCount: row._count.members,
    capabilities: capabilitiesFor(principal, access),
    transitions: availableTransitions(row.status).filter((to) =>
      can(principal, permissionForTransition(row.status, to), resource),
    ),
    archivedAt: row.archivedAt ? iso(row.archivedAt) : null,
    createdAt: iso(row.createdAt),
    updatedAt: iso(row.updatedAt),
  };
}

export interface PhaseDto {
  id: string;
  name: string;
  nameAr: string | null;
  position: number;
}
export interface MilestoneDto {
  id: string;
  name: string;
  nameAr: string | null;
  phaseId: string | null;
  dueDate: string;
  status: 'open' | 'achieved';
  /** Open and past its due date (UTC day). */
  overdue: boolean;
  achievedAt: string | null;
}
export interface DeliverableDto {
  id: string;
  name: string;
  nameAr: string | null;
  milestoneId: string | null;
  required: boolean;
  status: 'pending' | 'done';
  dueDate: string | null;
  completedAt: string | null;
}
export interface MemberDto {
  membershipId: string;
  userId: string;
  displayName: string;
  email: string;
  role: string;
  isOwner: boolean;
  addedAt: string;
}

export const toPhaseDto = (p: {
  id: string;
  name: string;
  nameAr: string | null;
  position: number;
}): PhaseDto => ({ id: p.id, name: p.name, nameAr: p.nameAr, position: p.position });

export const toMilestoneDto = (
  m: {
    id: string;
    name: string;
    nameAr: string | null;
    phaseId: string | null;
    dueDate: Date;
    status: 'open' | 'achieved';
    achievedAt: Date | null;
  },
  today: string = day(new Date()),
): MilestoneDto => ({
  id: m.id,
  name: m.name,
  nameAr: m.nameAr,
  phaseId: m.phaseId,
  dueDate: day(m.dueDate),
  status: m.status,
  overdue: m.status === 'open' && day(m.dueDate) < today,
  achievedAt: m.achievedAt ? iso(m.achievedAt) : null,
});

export const toDeliverableDto = (d: {
  id: string;
  name: string;
  nameAr: string | null;
  milestoneId: string | null;
  required: boolean;
  status: 'pending' | 'done';
  dueDate: Date | null;
  completedAt: Date | null;
}): DeliverableDto => ({
  id: d.id,
  name: d.name,
  nameAr: d.nameAr,
  milestoneId: d.milestoneId,
  required: d.required,
  status: d.status,
  dueDate: d.dueDate ? day(d.dueDate) : null,
  completedAt: d.completedAt ? iso(d.completedAt) : null,
});

export const toMemberDto = (
  m: {
    membershipId: string;
    role: string;
    createdAt: Date;
    membership: { userId: string; user: { displayName: string; email: string } };
  },
  ownerMembershipId: string,
): MemberDto => ({
  membershipId: m.membershipId,
  userId: m.membership.userId,
  displayName: m.membership.user.displayName,
  email: m.membership.user.email,
  role: m.role,
  isOwner: m.membershipId === ownerMembershipId,
  addedAt: iso(m.createdAt),
});

export interface ProjectDetailDto extends ProjectDto {
  members: MemberDto[];
  phases: PhaseDto[];
  milestones: MilestoneDto[];
  deliverables: DeliverableDto[];
  summary: {
    milestonesTotal: number;
    milestonesAchieved: number;
    milestonesOverdue: number;
    deliverablesRequired: number;
    deliverablesRequiredDone: number;
  };
  /**
   * Default progress = completed leaf tasks / eligible leaf tasks (cancelled excluded; `ratio` is null when the
   * denominator is zero). Tasks arrive with task 2.2, so until then nothing is eligible.
   */
  progress: { completed: number; eligible: number; ratio: number | null };
  /** Gates that currently stop the project from being marked Delivered. */
  deliveryBlockers: DeliveryBlocker[];
  /** Delivery procedure (v1.2) the project follows, if any; its stages live under `/projects/:id/procedure`. */
  procedure: { primaryCode: string; hybridCodes: string[] } | null;
}

export function toDetailDto(
  row: ProjectListRow & {
    members: Parameters<typeof toMemberDto>[0][];
    phases: Parameters<typeof toPhaseDto>[0][];
    milestones: Parameters<typeof toMilestoneDto>[0][];
    deliverables: Parameters<typeof toDeliverableDto>[0][];
  },
  principal: Principal,
  today: string = day(new Date()),
): ProjectDetailDto {
  const milestones = row.milestones
    .map((m) => toMilestoneDto(m, today))
    .sort((a, b) => a.dueDate.localeCompare(b.dueDate) || a.name.localeCompare(b.name));
  const deliverables = row.deliverables.map(toDeliverableDto);
  const required = deliverables.filter((d) => d.required);
  return {
    ...toProjectDto(row, principal),
    members: row.members
      .map((m) => toMemberDto(m, row.ownerMembershipId))
      .sort(
        (a, b) =>
          Number(b.isOwner) - Number(a.isOwner) || a.displayName.localeCompare(b.displayName),
      ),
    phases: row.phases.map(toPhaseDto).sort((a, b) => a.position - b.position),
    milestones,
    deliverables,
    summary: {
      milestonesTotal: milestones.length,
      milestonesAchieved: milestones.filter((m) => m.status === 'achieved').length,
      milestonesOverdue: milestones.filter((m) => m.overdue).length,
      deliverablesRequired: required.length,
      deliverablesRequiredDone: required.filter((d) => d.status === 'done').length,
    },
    progress: { completed: 0, eligible: 0, ratio: null },
    procedure:
      row.procedureTemplateVersionId && row.procedurePrimaryCode
        ? { primaryCode: row.procedurePrimaryCode, hybridCodes: row.procedureHybridCodes }
        : null,
    deliveryBlockers: deliveryBlockers({
      requiredPending: required.filter((d) => d.status !== 'done').length,
      optionalPending: deliverables.filter((d) => !d.required && d.status !== 'done').length,
    }),
  };
}
