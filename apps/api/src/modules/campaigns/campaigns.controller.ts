import { Body, Controller, Get, Param, Patch, Post, Query } from '@nestjs/common';
import { CurrentActor, type Actor } from '../organizations/actor.js';
import { RequireAnyScope } from '../organizations/authz.js';
import { UuidPipe, ZodPipe } from '../organizations/zod.pipe.js';
import {
  campaignListQuery,
  createCampaignBody,
  updateCampaignBody,
  type CampaignListQuery,
  type CreateCampaignBody,
  type UpdateCampaignBody,
} from './campaigns.schemas.js';
import { CampaignsService } from './campaigns.service.js';

/** Campaigns of the Studio (task 3.1). The service re-checks brand visibility and the manage permission. */
@Controller('campaigns')
export class CampaignsController {
  constructor(private readonly campaigns: CampaignsService) {}

  @Get()
  @RequireAnyScope('social.read')
  list(@CurrentActor() actor: Actor, @Query(new ZodPipe(campaignListQuery)) q: CampaignListQuery) {
    return this.campaigns.list(actor, q);
  }

  @Post()
  @RequireAnyScope('social.manage_campaign')
  create(
    @CurrentActor() actor: Actor,
    @Body(new ZodPipe(createCampaignBody)) body: CreateCampaignBody,
  ) {
    return this.campaigns.create(actor, body);
  }

  @Get(':id')
  @RequireAnyScope('social.read')
  get(@CurrentActor() actor: Actor, @Param('id', UuidPipe) id: string) {
    return this.campaigns.get(actor, id);
  }

  @Patch(':id')
  @RequireAnyScope('social.manage_campaign')
  update(
    @CurrentActor() actor: Actor,
    @Param('id', UuidPipe) id: string,
    @Body(new ZodPipe(updateCampaignBody)) body: UpdateCampaignBody,
  ) {
    return this.campaigns.update(actor, id, body);
  }
}
