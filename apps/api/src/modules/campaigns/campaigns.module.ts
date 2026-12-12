import { Module } from '@nestjs/common';
import { BrandsModule } from '../brands/index.js';
import { CampaignsController } from './campaigns.controller.js';
import { CampaignsService } from './campaigns.service.js';

/** Campaigns (task 3.1): objective, dates, owner, budget, channels and KPIs, scoped to a brand. */
@Module({
  imports: [BrandsModule],
  controllers: [CampaignsController],
  providers: [CampaignsService],
  exports: [CampaignsService],
})
export class CampaignsModule {}
