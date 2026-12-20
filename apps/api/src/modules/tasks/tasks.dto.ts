import type { Prisma, Tx } from '@plan/database';
import type { CustomFieldType, SelectOption, TaskPriority, TaskStatus } from '@plan/validation';
import type { TaskCapabilities } from './tasks.access.js';

const iso = (d: Date): string => d.toISOString();
export const day = (d: Date): string => d.toISOString().slice(0, 10);

export interface PersonDto {
  membershipId: string;
  userId: string;
  displayName: string;
  email: string;
}

export interface AcceptanceCriterionDto {
  id: string;
  text: string;
  done: boolean;
}

export interface ChecklistItemDto {
  id: string;
  text: string;
  done: boolean;
  position: number;
  doneAt: string | null;
}

export interface CustomFieldDefinitionDto {
  id: string;
  projectId: string;
  key: string;
  label: string;
  labelAr: string | null;
  type: CustomFieldType;
  options: SelectOption[];
  required: boolean;
  position: number;
  archived: boolean;
  createdAt: string;
}

export interface TaskDto {
  id: string;
  projectId: string;
  /** `<project code>-<number>`, unique in the project, never changes. */
  code: string;
  number: number;
  title: string;
  description: string | null;
  status: TaskStatus;
  priority: TaskPriority;
  parentId: string | null;
  departmentId: string | null;
  phaseId: string | null;
  assignees: PersonDto[];
  reviewer: PersonDto | null;
  approver: PersonDto | null;
  startDate: string | null;
  dueDate: string | null;
  overdue: boolean;
  estimateMinutes: number | null;
  /** Procedure stage this task belongs to (`S7` = build) and its build track, if any. */
  stageCode: string | null;
  buildTrack: string | null;
  actualMinutes: number;
  acceptanceCriteria: AcceptanceCriterionDto[];
  tags: string[];
  customFields: Record<string, string | number | boolean>;
  subtasks: { total: number; completed: number };
  checklist: { total: number; done: number };
  /** Optimistic concurrency token: send it back as `expectedVersion`. */
  version: number;
  completedAt: string | null;
  createdBy: PersonDto | null;
  updatedBy: PersonDto | null;
  createdAt: string;
  updatedAt: string;
  /** True when the project is archived: every write is refused until it is restored. */
  readOnly: boolean;
  capabilities: TaskCapabilities;
}

export interface TaskDetailDto extends TaskDto {
  project: { id: string; code: string; title: string; titleAr: string | null; status: string };
  parent: { id: string; code: string; title: string } | null;
  checklistItems: ChecklistItemDto[];
  subtaskList: {
    id: string;
    code: string;
    title: string;
    status: TaskStatus;
    assignees: PersonDto[];
  }[];
  customFieldDefinitions: CustomFieldDefinitionDto[];
}

export const TASK_INCLUDE = { assignees: true } as const;
export type TaskRow = Prisma.TaskGetPayload<{ include: typeof TASK_INCLUDE }>;

export type People = ReadonlyMap<string, PersonDto>;

/** Memberships (with their users) for the ids a set of tasks mentions. */
export async function loadPeople(
  tx: Tx,
  organizationId: string,
  tasks: readonly TaskRow[],
  extra: readonly string[] = [],
): Promise<People> {
  const ids = new Set<string>(extra);
  for (const t of tasks) {
    t.assignees.forEach((a) => ids.add(a.membershipId));
    for (const id of [
      t.reviewerMembershipId,
      t.approverMembershipId,
      t.createdByMembershipId,
      t.updatedByMembershipId,
    ])
      if (id) ids.add(id);
  }
  if (ids.size === 0) return new Map();
  const rows = await tx.membership.findMany({
    where: { organizationId, id: { in: [...ids] } },
    include: { user: { select: { displayName: true, email: true } } },
  });
  return new Map(
    rows.map((m) => [
      m.id,
      {
        membershipId: m.id,
        userId: m.userId,
        displayName: m.user.displayName,
        email: m.user.email,
      },
    ]),
  );
}

const person = (people: People, id: string | null): PersonDto | null =>
  (id ? people.get(id) : undefined) ?? null;

export interface Counts {
  subtasks: Map<string, { total: number; completed: number }>;
  checklist: Map<string, { total: number; done: number }>;
}

/** Subtask and checklist counters for a page of tasks, in two grouped queries. */
export async function loadCounts(
  tx: Tx,
  organizationId: string,
  taskIds: readonly string[],
): Promise<Counts> {
  const counts: Counts = { subtasks: new Map(), checklist: new Map() };
  if (taskIds.length === 0) return counts;
  const [kids, items] = await Promise.all([
    tx.task.groupBy({
      by: ['parentId', 'status'],
      where: { organizationId, parentId: { in: [...taskIds] }, deletedAt: null },
      _count: { _all: true },
    }),
    tx.taskChecklistItem.groupBy({
      by: ['taskId', 'done'],
      where: { organizationId, taskId: { in: [...taskIds] } },
      _count: { _all: true },
    }),
  ]);
  for (const k of kids) {
    if (!k.parentId) continue;
    const c = counts.subtasks.get(k.parentId) ?? { total: 0, completed: 0 };
    c.total += k._count._all;
    if (k.status === 'completed') c.completed += k._count._all;
    counts.subtasks.set(k.parentId, c);
  }
  for (const i of items) {
    const c = counts.checklist.get(i.taskId) ?? { total: 0, done: 0 };
    c.total += i._count._all;
    if (i.done) c.done += i._count._all;
    counts.checklist.set(i.taskId, c);
  }
  return counts;
}

export function criteriaOf(json: Prisma.JsonValue): AcceptanceCriterionDto[] {
  if (!Array.isArray(json)) return [];
  return json.flatMap((c) => {
    const o = c as { id?: unknown; text?: unknown; done?: unknown } | null;
    return o && typeof o.id === 'string' && typeof o.text === 'string'
      ? [{ id: o.id, text: o.text, done: o.done === true }]
      : [];
  });
}

export function toTaskDto(
  row: TaskRow,
  people: People,
  counts: Counts,
  ctx: { readOnly: boolean; capabilities: TaskCapabilities; today: string },
): TaskDto {
  const dueDate = row.dueDate ? day(row.dueDate) : null;
  const open = row.status !== 'completed' && row.status !== 'cancelled';
  return {
    id: row.id,
    projectId: row.projectId,
    code: row.code,
    number: row.number,
    title: row.title,
    description: row.description,
    status: row.status,
    priority: row.priority,
    parentId: row.parentId,
    departmentId: row.departmentId,
    phaseId: row.phaseId,
    assignees: row.assignees
      .slice()
      .sort((a, b) => a.assignedAt.getTime() - b.assignedAt.getTime())
      .flatMap((a) => person(people, a.membershipId) ?? []),
    reviewer: person(people, row.reviewerMembershipId),
    approver: person(people, row.approverMembershipId),
    startDate: row.startDate ? day(row.startDate) : null,
    dueDate,
    overdue: open && dueDate !== null && dueDate < ctx.today,
    estimateMinutes: row.estimateMinutes,
    stageCode: row.stageCode,
    buildTrack: row.buildTrack,
    actualMinutes: row.actualMinutes,
    acceptanceCriteria: criteriaOf(row.acceptanceCriteria),
    tags: row.tags,
    customFields: row.customFields as Record<string, string | number | boolean>,
    subtasks: counts.subtasks.get(row.id) ?? { total: 0, completed: 0 },
    checklist: counts.checklist.get(row.id) ?? { total: 0, done: 0 },
    version: row.version,
    completedAt: row.completedAt ? iso(row.completedAt) : null,
    createdBy: person(people, row.createdByMembershipId),
    updatedBy: person(people, row.updatedByMembershipId),
    createdAt: iso(row.createdAt),
    updatedAt: iso(row.updatedAt),
    readOnly: ctx.readOnly,
    capabilities: ctx.capabilities,
  };
}

export const toChecklistItemDto = (r: {
  id: string;
  text: string;
  done: boolean;
  position: number;
  doneAt: Date | null;
}): ChecklistItemDto => ({
  id: r.id,
  text: r.text,
  done: r.done,
  position: r.position,
  doneAt: r.doneAt ? iso(r.doneAt) : null,
});

export const toDefinitionDto = (r: {
  id: string;
  projectId: string;
  key: string;
  label: string;
  labelAr: string | null;
  type: CustomFieldType;
  options: Prisma.JsonValue;
  required: boolean;
  position: number;
  archivedAt: Date | null;
  createdAt: Date;
}): CustomFieldDefinitionDto => ({
  id: r.id,
  projectId: r.projectId,
  key: r.key,
  label: r.label,
  labelAr: r.labelAr,
  type: r.type,
  options: Array.isArray(r.options) ? (r.options as unknown as SelectOption[]) : [],
  required: r.required,
  position: r.position,
  archived: r.archivedAt !== null,
  createdAt: iso(r.createdAt),
});
