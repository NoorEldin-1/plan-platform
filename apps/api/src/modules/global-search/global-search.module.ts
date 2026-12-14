import { Module } from '@nestjs/common';
import { KnowledgeModule } from '../knowledge/knowledge.module.js';
import { GlobalSearchController } from './global-search.controller.js';
import { GlobalSearchService } from './global-search.service.js';

/** Global search over projects, tasks, people and knowledge articles. Needs the global `DatabaseModule` and `AuthModule`. */
@Module({
  imports: [KnowledgeModule],
  controllers: [GlobalSearchController],
  providers: [GlobalSearchService],
})
export class GlobalSearchModule {}
