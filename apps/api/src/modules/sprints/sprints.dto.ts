import { day } from '../tasks/tasks.dto.js';
import { isUnfinished } from './sprints.rules.js';

export interface SprintDto {
  id: string;
  projectId: string;
  name: string;
  goal: string | null;
  status: 'planned' | 'active' | 'closed';
  startDate: string;
  endDate: string;
  startedAt: string | null;
  closedAt: string | null;
  closedByMembershipId: string | null;
  closeTargetSprintId: string | null;
  carriedCount: number | null;
  /** Live for open sprints, the snapshot taken at closing for closed ones. */
  points: { planned: number; completed: number };
  taskCount: number;
  unfinishedCount: number;
  version: number;
  readOnly: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface SprintTaskDto {
  id: string;
  code: string;
  title: string;
  status: string;
  priority: string;
  storyPoints: number | null;
  rank: string | null;
  version: number;
  position: number;
  dueDate: string | null;
  assignees: { membershipId: string; displayName: string }[];
}

export interface SprintMoveEventDto {
  id: string;
  taskId: string;
  taskCode: string | null;
  fromSprintId: string | null;
  toSprintId: string | null;
  reason: 'planned' | 'unplanned' | 'carried_over' | 'returned_to_backlog';
  closingSprintId: string | null;
  actorMembershipId: string;
  createdAt: string;
}

export interface SprintDetailDto extends SprintDto {
  tasks: SprintTaskDto[];
  history: SprintMoveEventDto[];
}

export interface BacklogDto {
  items: SprintTaskDto[];
  totals: { count: number; points: number };
  /** The caller may plan (reorder, move, story points need task.update on the task). */
  canPlan: boolean;
  readOnly: boolean;
}

export interface SprintRow {
  id: string;
  projectId: string;
  name: string;
  goal: string | null;
  status: 'planned' | 'active' | 'closed';
  startDate: Date;
  endDate: Date;
  startedAt: Date | null;
  closedAt: Date | null;
  closedByMembershipId: string | null;
  closeTargetSprintId: string | null;
  carriedCount: number | null;
  pointsPlanned: number | null;
  pointsCompleted: number | null;
  version: number;
  createdAt: Date;
  updatedAt: Date;
}

export interface SprintTaskStat {
  status: string;
  storyPoints: number | null;
}

/** Live points of a sprint's tasks (cancelled work is not planned; completed counts as done). */
export function livePoints(tasks: readonly SprintTaskStat[]): {
  planned: number;
  completed: number;
} {
  let planned = 0;
  let completed = 0;
  for (const t of tasks) {
    if (t.status === 'cancelled') continue;
    planned += t.storyPoints ?? 0;
    if (t.status === 'completed') completed += t.storyPoints ?? 0;
  }
  return { planned, completed };
}

export function toSprintDto(
  row: SprintRow,
  tasks: readonly SprintTaskStat[],
  projectReadOnly: boolean,
): SprintDto {
  const closed = row.status === 'closed';
  return {
    id: row.id,
    projectId: row.projectId,
    name: row.name,
    goal: row.goal,
    status: row.status,
    startDate: day(row.startDate),
    endDate: day(row.endDate),
    startedAt: row.startedAt?.toISOString() ?? null,
    closedAt: row.closedAt?.toISOString() ?? null,
    closedByMembershipId: row.closedByMembershipId,
    closeTargetSprintId: row.closeTargetSprintId,
    carriedCount: row.carriedCount,
    points:
      closed && row.pointsPlanned !== null && row.pointsCompleted !== null
        ? { planned: row.pointsPlanned, completed: row.pointsCompleted }
        : livePoints(tasks),
    taskCount: tasks.length,
    unfinishedCount: tasks.filter((t) => isUnfinished(t.status)).length,
    version: row.version,
    readOnly: closed || projectReadOnly,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}
