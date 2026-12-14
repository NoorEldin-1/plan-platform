import { HttpException, HttpStatus } from '@nestjs/common';
import { z } from 'zod';
import { conflict, unprocessable } from '../organizations/errors.js';

const id = z.guid().transform((s) => s.toLowerCase());
const prompt = z.string().trim().max(2000);
const day = z.iso.date();

/** Request bodies of the use-case endpoints (`POST /ai/assist/<capability>`). */
export const planningBody = z.strictObject({ projectId: id, prompt: prompt.min(1) });
export const decompositionBody = z.strictObject({ taskId: id, prompt: prompt.optional() });
export const risksBody = z.strictObject({ projectId: id, prompt: prompt.optional() });
/** Ruling 5: summaries of user-supplied meeting notes, and/or of a project's recent activity. No audio. */
export const summaryBody = z
  .strictObject({
    notes: z.string().trim().max(20_000).optional(),
    projectId: id.optional(),
  })
  .refine((v) => (v.notes && v.notes.length > 0) || v.projectId, {
    message: 'notes or projectId is required',
    path: ['notes'],
  });
export const contentDraftBody = z.strictObject({
  brandId: id,
  campaignId: id.optional(),
  prompt: prompt.min(1),
});
export const workloadBody = z.strictObject({ projectId: id, prompt: prompt.optional() });
export const reportQueryBody = z.strictObject({
  question: prompt.min(1),
  from: day.optional(),
  to: day.optional(),
  projectId: id.optional(),
});
export const knowledgeBody = z.strictObject({
  question: prompt.min(1),
  projectId: id.optional(),
});

export type PlanningBody = z.output<typeof planningBody>;
export type DecompositionBody = z.output<typeof decompositionBody>;
export type RisksBody = z.output<typeof risksBody>;
export type SummaryBody = z.output<typeof summaryBody>;
export type ContentDraftBody = z.output<typeof contentDraftBody>;
export type WorkloadBody = z.output<typeof workloadBody>;
export type ReportQueryBody = z.output<typeof reportQueryBody>;
export type KnowledgeBody = z.output<typeof knowledgeBody>;

/** Applying binds the approval to the exact action the human reviewed: its hash AND its payload. */
export const applyProposalBody = z.strictObject({
  payloadHash: z.string().regex(/^[0-9a-f]{64}$/),
  payload: z.record(z.string(), z.unknown()),
});
export type ApplyProposalBody = z.output<typeof applyProposalBody>;

/** Machine-readable codes of the AI features API (part of the contract). */
export const AI_FEATURE_ERROR = {
  OUTPUT_INVALID: 'AI_OUTPUT_INVALID',
  PROPOSAL_TAMPERED: 'AI_PROPOSAL_TAMPERED',
  PROPOSAL_INVALID: 'AI_PROPOSAL_INVALID',
  PROPOSAL_STALE: 'AI_PROPOSAL_STALE',
  PROPOSAL_EXPIRED: 'AI_PROPOSAL_EXPIRED',
  PROPOSAL_NOT_PENDING: 'AI_PROPOSAL_NOT_PENDING',
  PROPOSAL_PARTIALLY_APPLIED: 'AI_PROPOSAL_PARTIALLY_APPLIED',
} as const;

/** The model answered, but not with a valid call of the use-case's tool: 502 (upstream produced garbage). */
export const outputInvalid = (reason: string): HttpException =>
  new HttpException(
    {
      code: AI_FEATURE_ERROR.OUTPUT_INVALID,
      message: 'The AI answer could not be used; try again or rephrase',
      details: { reason },
    },
    HttpStatus.BAD_GATEWAY,
  );

export const proposalTampered = () =>
  unprocessable(
    AI_FEATURE_ERROR.PROPOSAL_TAMPERED,
    'The submitted action does not match the proposal that was reviewed',
  );
/** An item of the stored proposal fails the domain validation: nothing is created (all items are checked first). */
export const proposalInvalid = (reason: string) =>
  unprocessable(
    AI_FEATURE_ERROR.PROPOSAL_INVALID,
    'The proposal contains an item that cannot be created; nothing was changed',
    { reason },
  );
export const proposalStale = (changed: { type: string; id: string }[]) =>
  conflict(
    AI_FEATURE_ERROR.PROPOSAL_STALE,
    'Something the proposal was based on has changed since; ask again',
    { changed },
  );
export const proposalExpired = () =>
  conflict(AI_FEATURE_ERROR.PROPOSAL_EXPIRED, 'The proposal has expired; ask again');
export const proposalNotPending = (status: string) =>
  conflict(AI_FEATURE_ERROR.PROPOSAL_NOT_PENDING, `The proposal is already ${status}`, { status });
