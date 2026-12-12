import { scheduleOverlapDays, type DependencyType } from '@plan/validation';
import type { TaskStatus } from '@plan/validation';

const day = (d: Date | null): string | null => (d ? d.toISOString().slice(0, 10) : null);

export interface ScheduleViolationDto {
  /** Days the successor starts before the predecessor is due (>= 1). */
  overlapDays: number;
  predecessorDueDate: string;
  successorStartDate: string;
}

export interface LinkedTaskDto {
  id: string;
  code: string;
  title: string;
  status: TaskStatus;
  startDate: string | null;
  dueDate: string | null;
}

export interface TaskLite {
  id: string;
  code: string;
  title: string;
  status: TaskStatus;
  startDate: Date | null;
  dueDate: Date | null;
}

export const toLinkedTask = (t: TaskLite): LinkedTaskDto => ({
  id: t.id,
  code: t.code,
  title: t.title,
  status: t.status,
  startDate: day(t.startDate),
  dueDate: day(t.dueDate),
});

/** The schedule violation of one link (finish-to-start), or null. */
export function violationOf(
  predecessor: TaskLite,
  successor: TaskLite,
): ScheduleViolationDto | null {
  const p = { startDate: day(predecessor.startDate), dueDate: day(predecessor.dueDate) };
  const s = { startDate: day(successor.startDate), dueDate: day(successor.dueDate) };
  const overlapDays = scheduleOverlapDays(p, s);
  if (overlapDays === null) return null;
  return {
    overlapDays,
    predecessorDueDate: p.dueDate as string,
    successorStartDate: s.startDate as string,
  };
}

export interface DependencyDto {
  id: string;
  projectId: string;
  predecessorId: string;
  successorId: string;
  type: DependencyType;
  violation: ScheduleViolationDto | null;
  createdAt: string;
}

export interface TaskDependencyItemDto {
  id: string;
  type: DependencyType;
  /** The task on the other end of the link. */
  task: LinkedTaskDto;
  violation: ScheduleViolationDto | null;
  createdAt: string;
}

export interface TaskDependenciesDto {
  taskId: string;
  /** Tasks this one waits for. */
  predecessors: TaskDependencyItemDto[];
  /** Tasks waiting for this one. */
  successors: TaskDependencyItemDto[];
  /** This task starts before one of its predecessors is due. */
  startsTooEarly: boolean;
  /** Some successor starts before this task is due. */
  blocksViolatingTasks: boolean;
  readOnly: boolean;
  canManage: boolean;
}

export interface TimelineTaskDto extends LinkedTaskDto {
  parentId: string | null;
  phaseId: string | null;
  scheduled: boolean;
  /** Starts before one of its predecessors is due. */
  scheduleViolation: boolean;
}

export interface TimelineDto {
  projectId: string;
  /** Earliest and latest planned date across tasks and milestones; null when nothing is scheduled. */
  range: { start: string; end: string } | null;
  tasks: TimelineTaskDto[];
  unscheduled: string[];
  milestones: {
    id: string;
    name: string;
    nameAr: string | null;
    dueDate: string;
    status: string;
  }[];
  dependencies: (DependencyDto & { violation: ScheduleViolationDto | null })[];
  violations: (ScheduleViolationDto & {
    dependencyId: string;
    predecessorId: string;
    successorId: string;
  })[];
  /** More tasks than the endpoint returns; the chart is partial. */
  truncated: boolean;
  readOnly: boolean;
  canManage: boolean;
}
