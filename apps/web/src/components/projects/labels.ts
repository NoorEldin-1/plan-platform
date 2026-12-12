import type { BadgeTone } from '@plan/ui';
import type { ProjectStatus } from '../../lib/api/projects';

export const STATUS_TONE: Record<ProjectStatus, BadgeTone> = {
  draft: 'gray',
  active: 'green',
  on_hold: 'amber',
  delivered: 'violet',
  archived: 'dark',
};

/** Message key (under `projects.transition`) of the action that moves a project `from` -> `to`. */
export const transitionKey = (from: ProjectStatus, to: ProjectStatus): string => `${from}_${to}`;

export const MEMBER_ROLES = ['manager', 'contributor', 'reviewer', 'viewer'] as const;

/** `YYYY-MM-DD` of today in UTC (the API's overdue rule is by UTC day). */
export const todayUtc = (): string => new Date().toISOString().slice(0, 10);
