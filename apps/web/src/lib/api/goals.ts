/**
 * API client for goals / OKRs (task 3.13). Pure module over the injected transport (unit-testable); server wiring is
 * `workspace.server.ts`. Ratios arrive as 4-decimal strings and values as exact decimal strings: never floats.
 */
import type { OrgTransport } from './org';
import { makeCall, qs } from './rest';

export type Confidence = 'on_track' | 'at_risk' | 'off_track';
export type ObjectiveStatus = 'draft' | 'active' | 'closed';
export const CONFIDENCES: readonly Confidence[] = ['on_track', 'at_risk', 'off_track'];

export interface Person {
  membershipId: string;
  displayName: string;
}

export interface KeyResult {
  id: string;
  objectiveId: string;
  title: string;
  unit: string;
  startValue: string;
  targetValue: string;
  currentValue: string;
  progress: string;
  confidence: Confidence;
  owner: Person;
  canCheckIn: boolean;
  version: number;
  updatedAt: string;
}

export type Pace = 'done' | 'on_track' | 'behind' | 'late';

export interface GoalProject {
  id: string;
  code: string;
  title: string;
  titleAr: string | null;
  status: string;
  targetDate: string;
  progress: string | null;
  overdueTasks: number;
}

export interface Objective {
  id: string;
  title: string;
  description: string | null;
  owner: Person;
  department: { id: string; name: string } | null;
  parentObjectiveId: string | null;
  periodStart: string;
  periodEnd: string;
  status: ObjectiveStatus;
  progress: string | null;
  progressSource: 'key_results' | 'projects' | null;
  /** Share of the period that has passed. */
  expected: string;
  /** Active goals only. */
  pace: Pace | null;
  lastCheckInAt: string | null;
  projects: GoalProject[];
  confidence: Confidence | null;
  keyResultCount: number;
  canManage: boolean;
  version: number;
}

export interface ObjectiveDetail extends Objective {
  keyResults: KeyResult[];
  children: { id: string; title: string; status: string; progress: string | null }[];
}

export interface CheckIn {
  id: string;
  keyResultId: string;
  value: string;
  confidence: Confidence;
  note: string | null;
  author: Person;
  createdAt: string;
}

export interface CreateObjectiveInput {
  title: string;
  description?: string | null;
  departmentId?: string | null;
  parentObjectiveId?: string | null;
  periodStart: string;
  periodEnd: string;
  projectIds?: string[];
}

export interface UpdateObjectiveInput extends Partial<Omit<CreateObjectiveInput, 'departmentId'>> {
  expectedVersion: number;
  status?: ObjectiveStatus;
}

export interface UpdateKeyResultInput {
  expectedVersion: number;
  title?: string;
  targetValue?: number;
}

export interface GoalsApi {
  list(filters?: {
    status?: ObjectiveStatus | 'all';
    q?: string;
    departmentId?: string;
  }): Promise<{ items: Objective[]; canCreate: boolean }>;
  get(id: string): Promise<ObjectiveDetail>;
  create(input: CreateObjectiveInput): Promise<ObjectiveDetail>;
  update(id: string, input: UpdateObjectiveInput): Promise<ObjectiveDetail>;
  updateKeyResult(id: string, input: UpdateKeyResultInput): Promise<KeyResult>;
  addKeyResult(
    objectiveId: string,
    input: { title: string; unit?: string; startValue?: number; targetValue: number },
  ): Promise<KeyResult>;
  checkIn(
    keyResultId: string,
    input: { value: number; confidence: Confidence; note?: string | null },
  ): Promise<{ checkIn: CheckIn; keyResult: KeyResult }>;
  listCheckIns(keyResultId: string): Promise<{ items: CheckIn[] }>;
}

export function createHttpGoalsApi(transport: OrgTransport): GoalsApi {
  const call = makeCall(transport);
  const id = (v: string) => encodeURIComponent(v);
  return {
    list: (f = {}) =>
      call(
        'GET',
        `/goals/objectives${qs({ status: f.status, q: f.q, departmentId: f.departmentId })}`,
      ),
    get: (oid) => call('GET', `/goals/objectives/${id(oid)}`),
    create: (input) => call('POST', '/goals/objectives', input),
    update: (oid, input) => call('PATCH', `/goals/objectives/${id(oid)}`, input),
    addKeyResult: (oid, input) => call('POST', `/goals/objectives/${id(oid)}/key-results`, input),
    updateKeyResult: (kid, input) => call('PATCH', `/goals/key-results/${id(kid)}`, input),
    checkIn: (kid, input) => call('POST', `/goals/key-results/${id(kid)}/check-ins`, input),
    listCheckIns: (kid) => call('GET', `/goals/key-results/${id(kid)}/check-ins`),
  };
}

/** `0.2500` -> 25 (percent for display). */
export function percent(ratio: string | null): number {
  if (ratio === null) return 0;
  const n = Number(ratio);
  return Number.isFinite(n) ? Math.round(n * 100) : 0;
}
