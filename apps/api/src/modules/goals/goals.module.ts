import { Module } from '@nestjs/common';
import { GoalsController } from './goals.controller.js';
import { GoalsService } from './goals.service.js';

/** Goals / OKRs (task 3.13). Requires `DatabaseModule` (global `DB`) and `AuthModule` (global guards). */
@Module({
  controllers: [GoalsController],
  providers: [GoalsService],
  exports: [GoalsService],
})
export class GoalsModule {}
