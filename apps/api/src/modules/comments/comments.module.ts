import { Module, type OnModuleInit } from '@nestjs/common';
import { CommentTargets, deliverableTarget, projectTarget } from './comment-targets.js';
import { CommentsController } from './comments.controller.js';
import { CommentsService } from './comments.service.js';

/**
 * Comments, mentions and edit history (task 2.8). Needs the global `DB`, `NotificationsService` and realtime
 * modules. Other modules attach their resource type by injecting `CommentTargets` and calling `register`.
 */
@Module({
  controllers: [CommentsController],
  providers: [CommentsService, CommentTargets],
  exports: [CommentTargets, CommentsService],
})
export class CommentsModule implements OnModuleInit {
  constructor(private readonly targets: CommentTargets) {}

  onModuleInit(): void {
    this.targets.register(projectTarget);
    this.targets.register(deliverableTarget);
  }
}
