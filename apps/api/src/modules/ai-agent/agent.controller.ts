import {
  Body,
  Controller,
  Get,
  Header,
  HttpCode,
  Inject,
  Param,
  Post,
  Req,
  Res,
} from '@nestjs/common';
import type { ServerResponse } from 'node:http';
import type { AuthenticatedRequest } from '../../auth/auth.types.js';
import { hasMfa, MFA_CONFIG, type MfaConfig } from '../../common/security/mfa.js';
import { RateLimit } from '../../common/security/rate-limit.js';
import { CurrentActor, type Actor } from '../organizations/actor.js';
import { RequireAnyScope } from '../organizations/authz.js';
import { UuidPipe, ZodPipe } from '../organizations/zod.pipe.js';
import { RequireFeature } from '../tenant-settings/index.js';
import type { AgentEvent } from './agent-loop.js';
import {
  createConversationBody,
  decideActionBody,
  sendMessageBody,
  type CreateConversationBody,
  type DecideActionBody,
  type SendMessageBody,
} from './ai-agent.schemas.js';
import { AgentService, type ConversationDetailDto, type DecisionDto } from './agent.service.js';
import type { ConversationDto } from './conversations.service.js';

/** Writes one server-sent event (`event:` + one JSON `data:` line). */
export function sseFrame(e: AgentEvent): string {
  const { type, ...data } = e;
  return `event: ${type}\ndata: ${JSON.stringify(data)}\n\n`;
}

/**
 * The Plan Assistant (agent), behind the `ai.agent` flag (404 FEATURE_DISABLED; `ai` is required too) and `ai.use`
 * at some scope. Conversations and actions are private to their user (404 for anyone else).
 */
@Controller('ai/agent')
@RequireFeature('ai.agent')
@RequireAnyScope('ai.use')
export class AgentController {
  constructor(
    private readonly agent: AgentService,
    @Inject(MFA_CONFIG) private readonly mfa: MfaConfig,
  ) {}

  @Post('conversations')
  @Header('Cache-Control', 'no-store')
  create(
    @CurrentActor() actor: Actor,
    @Body(new ZodPipe(createConversationBody)) body: CreateConversationBody,
  ): Promise<ConversationDto> {
    return this.agent.createConversation(actor, body.title);
  }

  @Get('conversations')
  @Header('Cache-Control', 'no-store')
  list(@CurrentActor() actor: Actor): Promise<ConversationDto[]> {
    return this.agent.list(actor);
  }

  @Get('conversations/:id')
  @Header('Cache-Control', 'no-store')
  get(
    @CurrentActor() actor: Actor,
    @Param('id', UuidPipe) id: string,
  ): Promise<ConversationDetailDto> {
    return this.agent.detail(actor, id);
  }

  /** One user message; the answer streams as SSE: token, tool_call, tool_result, action_pending, done, error. */
  @Post('conversations/:id/messages')
  @RateLimit('ai')
  async send(
    @CurrentActor() actor: Actor,
    @Param('id', UuidPipe) id: string,
    @Body(new ZodPipe(sendMessageBody)) body: SendMessageBody,
    @Res() res: ServerResponse,
  ): Promise<void> {
    const turn = await this.agent.prepareTurn(actor, id, body);
    res.statusCode = 200;
    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Accel-Buffering', 'no');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders();
    let open = true;
    res.on('close', () => {
      open = false;
    });
    await turn((e) => {
      if (open) res.write(sseFrame(e));
    });
    res.end();
  }

  @Post('actions/:id/confirm')
  @RateLimit('ai')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  confirm(
    @CurrentActor() actor: Actor,
    @Param('id', UuidPipe) id: string,
    @Body(new ZodPipe(decideActionBody)) body: DecideActionBody,
    @Req() req: AuthenticatedRequest,
  ): Promise<DecisionDto> {
    const claims = (req.auth?.identity.claims ?? {}) as Record<string, unknown>;
    return this.agent.confirm(actor, id, body.locale, hasMfa(claims, this.mfa));
  }

  @Post('actions/:id/reject')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  reject(
    @CurrentActor() actor: Actor,
    @Param('id', UuidPipe) id: string,
    @Body(new ZodPipe(decideActionBody)) body: DecideActionBody,
  ): Promise<DecisionDto> {
    return this.agent.reject(actor, id, body.locale);
  }
}
