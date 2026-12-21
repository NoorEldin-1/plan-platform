import { GoneException, HttpException, HttpStatus } from '@nestjs/common';
import { z } from 'zod';
import { conflict } from '../organizations/errors.js';

export const AI_AGENT_ERROR = {
  ACTION_NOT_PENDING: 'AI_ACTION_NOT_PENDING',
  ACTION_EXPIRED: 'AI_ACTION_EXPIRED',
  DAILY_CAP: 'AI_AGENT_DAILY_CAP',
} as const;

const uuid = z.guid().transform((s) => s.toLowerCase());

export const createConversationBody = z.strictObject({
  title: z.string().trim().min(1).max(200).optional(),
});
export type CreateConversationBody = z.output<typeof createConversationBody>;

export const sendMessageBody = z.strictObject({
  text: z.string().trim().min(1).max(4000),
  locale: z.enum(['en', 'ar']).default('en'),
  context: z
    .strictObject({
      route: z
        .string()
        .max(300)
        .regex(/^\/[^\s]*$/)
        .optional(),
      projectId: uuid.optional(),
      taskId: uuid.optional(),
    })
    .default({}),
});
export type SendMessageBody = z.output<typeof sendMessageBody>;

export const decideActionBody = z.strictObject({
  locale: z.enum(['en', 'ar']).default('en'),
});
export type DecideActionBody = z.output<typeof decideActionBody>;

export const actionNotPending = () =>
  conflict(AI_AGENT_ERROR.ACTION_NOT_PENDING, 'This action was already decided');
export const actionExpired = () =>
  new GoneException({
    code: AI_AGENT_ERROR.ACTION_EXPIRED,
    message: 'This action expired; ask the assistant again',
  });
export const dailyCapReached = (cap: number) =>
  new HttpException(
    {
      code: AI_AGENT_ERROR.DAILY_CAP,
      message: `You reached today's limit of ${cap} assistant messages`,
    },
    HttpStatus.TOO_MANY_REQUESTS,
  );
