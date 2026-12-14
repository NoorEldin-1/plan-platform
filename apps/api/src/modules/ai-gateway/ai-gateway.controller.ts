import { Body, Controller, Get, Header, Put, Query } from '@nestjs/common';
import { RequirePermission } from '@plan/permissions/nest';
import { RateLimit } from '../../common/security/rate-limit.js';
import { CurrentActor, type Actor } from '../organizations/actor.js';
import { ZodPipe } from '../organizations/zod.pipe.js';
import {
  putPolicyBody,
  usageQuery,
  type PutPolicyBody,
  type UsageQuery,
} from './ai-gateway.schemas.js';
import { AiPolicyService, type AiPolicyDto, type AiUsageDto } from './ai-policy.service.js';

/**
 * `/ai/policy`, `/ai/usage`: the tenant AI policy and its usage ledger. Organization-level `ai.manage_policy`
 * (Owner by default). These are settings, so they stay reachable while the `ai` feature is switched off (that is
 * how an administrator prepares a policy before enabling it). Nothing here is cacheable.
 */
@Controller('ai')
@RateLimit('ai')
export class AiGatewayController {
  constructor(private readonly policies: AiPolicyService) {}

  @Get('policy')
  @Header('Cache-Control', 'no-store')
  @RequirePermission('ai.manage_policy')
  getPolicy(@CurrentActor() actor: Actor): Promise<AiPolicyDto> {
    return this.policies.get(actor);
  }

  @Put('policy')
  @Header('Cache-Control', 'no-store')
  @RequirePermission('ai.manage_policy')
  putPolicy(
    @CurrentActor() actor: Actor,
    @Body(new ZodPipe(putPolicyBody)) body: PutPolicyBody,
  ): Promise<AiPolicyDto> {
    return this.policies.put(actor, body);
  }

  @Get('usage')
  @Header('Cache-Control', 'no-store')
  @RequirePermission('ai.manage_policy')
  usage(
    @CurrentActor() actor: Actor,
    @Query(new ZodPipe(usageQuery)) q: UsageQuery,
  ): Promise<AiUsageDto> {
    return this.policies.usage(actor, q);
  }
}
