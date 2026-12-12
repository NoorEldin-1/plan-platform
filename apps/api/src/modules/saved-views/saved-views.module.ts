import { Module } from '@nestjs/common';
import { ProjectsModule } from '../projects/index.js';
import { SavedViewsController } from './saved-views.controller.js';
import { SavedViewsService } from './saved-views.service.js';

/** Saved task views (task 2.5). Requires `DatabaseModule` (global `DB`) and `AuthModule` (global guards). */
@Module({
  imports: [ProjectsModule],
  controllers: [SavedViewsController],
  providers: [SavedViewsService],
})
export class SavedViewsModule {}
