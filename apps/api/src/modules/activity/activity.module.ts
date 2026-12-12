import { Module } from '@nestjs/common';
import { CommentsModule } from '../comments/comments.module.js';
import { ProjectsModule } from '../projects/projects.module.js';
import { ActivityController } from './activity.controller.js';
import { ActivityService } from './activity.service.js';

/** Activity feeds per project and per resource (task 2.8). */
@Module({
  imports: [ProjectsModule, CommentsModule],
  controllers: [ActivityController],
  providers: [ActivityService],
})
export class ActivityModule {}
