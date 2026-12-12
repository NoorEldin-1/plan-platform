import { z } from 'zod';

import { isCalendarDate } from './sprints.rules.js';

const id = z.guid().transform((s) => s.toLowerCase());
const date = z.string().refine(isCalendarDate, 'must be a calendar date (yyyy-mm-dd)');
const version = z.number().int().min(1);
const goal = z.string().trim().max(1000);

export const createSprintBody = z.strictObject({
  name: z.string().trim().min(1).max(120),
  goal: goal.nullish(),
  startDate: date,
  endDate: date,
});
export type CreateSprintBody = z.output<typeof createSprintBody>;

export const updateSprintBody = z.strictObject({
  expectedVersion: version,
  name: z.string().trim().min(1).max(120).optional(),
  goal: goal.nullable().optional(),
  startDate: date.optional(),
  endDate: date.optional(),
});
export type UpdateSprintBody = z.output<typeof updateSprintBody>;

export const startSprintBody = z.strictObject({ expectedVersion: version });
export type StartSprintBody = z.output<typeof startSprintBody>;

export const closeSprintBody = z.strictObject({
  expectedVersion: version,
  moveTo: z.discriminatedUnion('type', [
    z.strictObject({ type: z.literal('backlog') }),
    z.strictObject({ type: z.literal('sprint'), sprintId: id }),
  ]),
});
export type CloseSprintBody = z.output<typeof closeSprintBody>;

export const moveTaskBody = z.strictObject({
  taskId: id,
  expectedVersion: version,
  /** Target container: a sprint id, or null for the backlog. */
  sprintId: id.nullable(),
  /** Place the task right after this one in the target list; null = first. */
  afterTaskId: id.nullable(),
});
export type MoveTaskBody = z.output<typeof moveTaskBody>;

export const storyPointsBody = z.strictObject({
  expectedVersion: version,
  storyPoints: z.number().int().min(1).max(21).nullable(),
});
export type StoryPointsBody = z.output<typeof storyPointsBody>;
