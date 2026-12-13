import { Module, type OnModuleInit } from '@nestjs/common';
import { MeilisearchAdapter, loadMeilisearchConfig } from '@plan/search';
import { FileAuthorizerRegistry, FilesModule } from '../files/index.js';
import { KnowledgeController } from './knowledge.controller.js';
import { knowledgeFileAuthorizer } from './knowledge.files.js';
import { KnowledgeSearchBackend, MEILISEARCH_ADAPTER } from './knowledge.search.js';
import { KnowledgeService } from './knowledge.service.js';

/** Knowledge base (task 3.13). Makes `knowledge_document` an attachable resource type of the files module. */
@Module({
  imports: [FilesModule],
  controllers: [KnowledgeController],
  providers: [
    KnowledgeService,
    KnowledgeSearchBackend,
    {
      provide: MEILISEARCH_ADAPTER,
      useFactory: () => {
        const config = loadMeilisearchConfig();
        return config
          ? new MeilisearchAdapter({ url: config.url, apiKey: config.searchKey ?? config.apiKey })
          : null;
      },
    },
  ],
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
