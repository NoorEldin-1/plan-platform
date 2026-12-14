import { Module } from '@nestjs/common';
import { GoalsModule } from '../goals/goals.module.js';
import { KnowledgeModule } from '../knowledge/knowledge.module.js';
import { MyWorkController } from './my-work.controller.js';
import { MyWorkService } from './my-work.service.js';

/**
 * "My workspace" read side (task 2.12, extended): my tasks, projects, goals and documents. Requires the global
 * `DatabaseModule` and `AuthModule`; goals and documents are read through their own services so their visibility
 * rules stay the only ones.
 */
@Module({
  imports: [GoalsModule, KnowledgeModule],
  controllers: [MyWorkController],
  providers: [MyWorkService],
})
export class MyWorkModule {}
