import { Module, type OnModuleInit } from '@nestjs/common';
import { ProjectsModule } from '../projects/projects.module.js';
import { ProjectsService } from '../projects/projects.service.js';
import {
  FileAuthorizerRegistry,
  deliverableFileAuthorizer,
  projectFileAuthorizer,
} from './files.authorizers.js';
import { CompletionSlots } from './completion-slots.js';
import { FILES_RUNTIME, loadFilesRuntime } from './files.config.js';
import { FilesController } from './files.controller.js';
import { FileLifecycleHooks } from './files.lifecycle.js';
import { FilesService } from './files.service.js';

/**
 * Files & attachments (task 2.7). Requires `DatabaseModule` (global `DB`) and `AuthModule` (global guards).
 * Other modules make their resources attachable by injecting {@link FileAuthorizerRegistry} and registering a
 * `FileTargetAuthorizer` in `onModuleInit` (tasks do this in their own module).
 */
@Module({
  imports: [ProjectsModule],
  controllers: [FilesController],
  providers: [
    { provide: FILES_RUNTIME, useFactory: () => loadFilesRuntime() },
    FileAuthorizerRegistry,
    FileLifecycleHooks,
    { provide: CompletionSlots, useFactory: () => new CompletionSlots() },
    FilesService,
  ],
  exports: [FileAuthorizerRegistry, FileLifecycleHooks, FilesService],
})
export class FilesModule implements OnModuleInit {
  constructor(
    private readonly registry: FileAuthorizerRegistry,
    private readonly projects: ProjectsService,
  ) {}

  onModuleInit(): void {
    this.registry.register(projectFileAuthorizer(this.projects));
    this.registry.register(projectFileAuthorizer(this.projects, 'project_studio'));
    this.registry.register(deliverableFileAuthorizer(this.projects));
  }
}
