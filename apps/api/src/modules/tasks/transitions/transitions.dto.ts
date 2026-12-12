import type { TaskStatus } from '@plan/validation';
import type { PersonDto, TaskDetailDto } from '../tasks.dto.js';
import type { TransitionAction, TransitionChannel } from './transition-table.js';

export interface HistoryEntryDto {
  id: string;
  from: TaskStatus | null;
  to: TaskStatus;
  action: string;
  actor: PersonDto | null;
  reason: string | null;
  revision: number;
  submissionId: string | null;
  approvalRequestId: string | null;
  taskVersion: number;
  meta: Record<string, unknown>;
  createdAt: string;
}

export interface SubmissionItemDto {
  id: string;
  fileId: string;
  deliverableVersionId: string | null;
  fileName: string;
  mime: string;
  sizeBytes: number;
  sha256: string;
}

export interface SubmissionDto {
  id: string;
  revision: number;
  submittedAt: string;
  submittedBy: PersonDto | null;
  note: string | null;
  acceptance: { id: string; text: string; done: boolean }[];
  items: SubmissionItemDto[];
}

/** One move the CALLER may make right now (the UI shows exactly these; the API re-checks each). */
export interface AvailableTransitionDto {
  to: TaskStatus;
  action: TransitionAction;
  channel: TransitionChannel;
  reasonRequired: boolean;
}

export interface WorkflowDto {
  taskId: string;
  status: TaskStatus;
  version: number;
  /** Revision of the latest submission (0: never submitted). The approval engine's resource revision. */
  revision: number;
  /** An approval policy gates completion (review passes into `pending_approval`). */
  approvalRequired: boolean;
  /** An approval is required but no active approval template exists: passing the review is refused. */
  approvalPolicyMissing: boolean;
  /** Moves the caller may make now. */
  transitions: AvailableTransitionDto[];
  /** Things worth knowing that do not block anything. */
  warnings: { openSubtasks: number };
  blocked: {
    reason: string | null;
    previousStatus: TaskStatus | null;
    at: string;
    by: PersonDto | null;
  } | null;
  review: {
    owner: PersonDto | null;
    claimedAt: string;
    dueAt: string | null;
  } | null;
  approval: { requestId: string; status: string; resourceRevision: number } | null;
  submissions: SubmissionDto[];
  history: HistoryEntryDto[];
}

export interface TransitionResultDto {
  task: TaskDetailDto;
  entry: HistoryEntryDto;
}

export interface SubmitResultDto {
  task: TaskDetailDto;
  submission: SubmissionDto;
  entry: HistoryEntryDto;
}
