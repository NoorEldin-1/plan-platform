import { Module, type OnModuleInit } from '@nestjs/common';
import { FileAuthorizerRegistry, FilesModule } from '../files/index.js';
import { KnowledgeController } from './knowledge.controller.js';
import { knowledgeFileAuthorizer } from './knowledge.files.js';
import { KnowledgeService } from './knowledge.service.js';

/** Knowledge base (task 3.13). Makes `knowledge_document` an attachable resource type of the files module. */
@Module({
  imports: [FilesModule],
  controllers: [KnowledgeController],
  providers: [KnowledgeService],
  exports: [KnowledgeService],
})
export class KnowledgeModule implements OnModuleInit {
  constructor(
    private readonly registry: FileAuthorizerRegistry,
    private readonly knowledge: KnowledgeService,
  ) {}

  onModuleInit(): void {
    this.registry.register(knowledgeFileAuthorizer(this.knowledge));
  }
}
