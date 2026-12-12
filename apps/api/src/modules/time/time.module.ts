import { Module } from '@nestjs/common';
import { ProjectsModule } from '../projects/index.js';
import { TimeController } from './time.controller.js';
import { TimeService } from './time.service.js';

/** Time tracking (task 3.8). Requires `DatabaseModule` (global `DB`) and `AuthModule` (global guards). Exports the service for timesheets (3.9). */
@Module({
  imports: [ProjectsModule],
  controllers: [TimeController],
  providers: [TimeService],
  exports: [TimeService],
})
export class TimeModule {}
