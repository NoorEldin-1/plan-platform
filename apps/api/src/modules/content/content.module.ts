import { Module, type OnModuleInit } from '@nestjs/common';
import { BrandsModule } from '../brands/index.js';
import { FileAuthorizerRegistry, FileLifecycleHooks, FilesModule } from '../files/index.js';
import { ContentAccess } from './content.access.js';
import { ContentHooks } from './content.hooks.js';
import { IdeasController } from './ideas.controller.js';
import { IdeasService } from './ideas.service.js';
import { MediaController } from './media.controller.js';
import { MediaReadGrants } from './media.read-grants.js';
import { MEDIA_RESOURCE_TYPE, MediaService } from './media.service.js';
import { PostsController } from './posts.controller.js';
import { PostsService } from './posts.service.js';

/**
 * Content studio (task 3.2): ideas, posts with per-channel variants, frozen versions and the media library.
 * Makes `media_asset` an attachable resource type of the files module (uploads are scanned like any file).
 * Tasks 3.3 (approvals) and 3.6 (scheduling) consume {@link ContentHooks} and {@link PostsService.engineTransition}.
 */
@Module({
  imports: [BrandsModule, FilesModule],
  controllers: [IdeasController, PostsController, MediaController],
  providers: [
    ContentAccess,
    ContentHooks,
    IdeasService,
    PostsService,
    MediaService,
    MediaReadGrants,
  ],
  exports: [ContentAccess, ContentHooks, PostsService, MediaService, MediaReadGrants],
})
export class ContentModule implements OnModuleInit {
  constructor(
    private readonly registry: FileAuthorizerRegistry,
    private readonly lifecycle: FileLifecycleHooks,
    private readonly media: MediaService,
  ) {}

  onModuleInit(): void {
    this.registry.register({
      resourceType: MEDIA_RESOURCE_TYPE,
      authorizeRead: (tx, actor, id, fileId) => this.media.authorizeFileRead(tx, actor, id, fileId),
      authorizeUpload: (tx, actor, id) => this.media.authorizeFileUpload(tx, actor, id),
    });
    this.lifecycle.register({
      onAttached: (tx, actor, file) => this.media.onFileAttached(tx, actor, file),
    });
  }
}
