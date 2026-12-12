import { Module } from '@nestjs/common';
import { ProjectsModule } from '../projects/index.js';
import { RisksController } from './risks.controller.js';
import { RisksService } from './risks.service.js';

/** Risk register (task 2.6). Exports `RisksService.projectRiskStats` for the executive dashboard (2.13). */
@Module({
  imports: [ProjectsModule],
  controllers: [RisksController],
  providers: [RisksService],
  exports: [RisksService],
})
export class RisksModule {}
