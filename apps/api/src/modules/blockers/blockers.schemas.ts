import { z } from 'zod';

export const BLOCKER_IMPACTS = ['low', 'medium', 'high'] as const;
export type BlockerImpact = (typeof BLOCKER_IMPACTS)[number];
export const BLOCKER_REASON_MAX = 1000;
export const BLOCKERS_SCAN_CAP = 300;

/**
 * `POST /tasks/:id/blockers`: flags a blocker on a task. It is the task's `block` transition (same permission,
 * same version check) plus the impact and an optional person who can clear it.
 */
export const flagBlockerBody = z.strictObject({
  expectedVersion: z.number().int().min(1),
  reason: z.string().trim().min(1).max(BLOCKER_REASON_MAX),
  impact: z.enum(BLOCKER_IMPACTS),
  unblockerMembershipId: z.uuid().optional(),
});
export type FlagBlockerBody = z.output<typeof flagBlockerBody>;

/** `GET /blockers`: `mine` are blocked tasks assigned to the caller, `team` those in projects they may assign in. */
export const blockersQuery = z.strictObject({
  scope: z.enum(['mine', 'team']).default('team'),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});
export type BlockersQuery = z.output<typeof blockersQuery>;

export interface BlockerPersonDto {
  membershipId: string;
  displayName: string;
}

/** One task that is blocked right now, with what the person who blocked it said. */
export interface BlockerDto {
  taskId: string;
  taskCode: string;
  taskTitle: string;
  taskVersion: number;
  project: { id: string; code: string; title: string; titleAr: string | null };
  reason: string | null;
  impact: BlockerImpact | null;
  flaggedAt: string | null;
  flaggedBy: BlockerPersonDto | null;
  unblocker: BlockerPersonDto | null;
  assignees: BlockerPersonDto[];
}

export interface BlockersPage {
  items: BlockerDto[];
  truncated: boolean;
}
