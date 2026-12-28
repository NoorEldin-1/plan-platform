import { Body, Controller, Delete, Get, HttpCode, Param, Post, Put } from '@nestjs/common';
import {
  oneOsConnectBody,
  oneOsSendBody,
  planVersionBody,
  type OneOsConnectBody,
  type OneOsSendBody,
  type PlanVersionBody,
} from '@plan/validation';
import { CurrentActor, type Actor } from '../organizations/actor.js';
import { RequireAnyScope } from '../organizations/authz.js';
import { UuidPipe, ZodPipe } from '../organizations/zod.pipe.js';
import { OneOsService } from './one-os.service.js';

@Controller('content-plan/one-os')
export class OneOsController {
  constructor(private readonly oneOs: OneOsService) {}

  @Get()
  @RequireAnyScope('social.read', 'integration.manage')
  status(@CurrentActor() actor: Actor) {
    return this.oneOs.status(actor);
  }

  @Put()
  @RequireAnyScope('integration.manage')
  connect(
    @CurrentActor() actor: Actor,
    @Body(new ZodPipe(oneOsConnectBody)) body: OneOsConnectBody,
  ) {
    return this.oneOs.connect(actor, body);
  }

  @Delete()
  @RequireAnyScope('integration.manage')
  disconnect(@CurrentActor() actor: Actor) {
    return this.oneOs.disconnect(actor);
  }

  @Post('send')
  @HttpCode(200)
  @RequireAnyScope('social.create_content')
  send(@CurrentActor() actor: Actor, @Body(new ZodPipe(oneOsSendBody)) body: OneOsSendBody) {
    return this.oneOs.send(actor, body);
  }
}

@Controller('content-plan/posts')
export class PlanTakeBackController {
  constructor(private readonly oneOs: OneOsService) {}

  @Post(':id/take-back')
  @HttpCode(200)
  @RequireAnyScope('social.create_content')
  takeBack(
    @CurrentActor() actor: Actor,
    @Param('id', UuidPipe) id: string,
    @Body(new ZodPipe(planVersionBody)) body: PlanVersionBody,
  ) {
    return this.oneOs.takeBack(actor, id, body);
  }
}
