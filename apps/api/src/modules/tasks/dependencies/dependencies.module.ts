import { Module } from '@nestjs/common';
import { ProjectsModule } from '../../projects/index.js';
import { TasksModule } from '../tasks.module.js';
import { DependenciesController } from './dependencies.controller.js';
import { DependenciesService } from './dependencies.service.js';

/** Task dependencies and the project timeline (task 2.4). Builds on `TasksService` from `TasksModule`. */
@Module({
  imports: [TasksModule, ProjectsModule],
  controllers: [DependenciesController],
  providers: [DependenciesService],
  exports: [DependenciesService],
})
export class DependenciesModule {}
