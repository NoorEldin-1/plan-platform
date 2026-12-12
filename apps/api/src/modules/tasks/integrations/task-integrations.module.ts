import { Inject, Module, type OnModuleInit } from '@nestjs/common';
import { withTenant, type PrismaClient } from '@plan/database';
import { authorize } from '../../organizations/authz.js';
import { DB } from '../../../database/database.module.js';
import { ResourceAuthorizers } from '../../../realtime/resource-authorizers.js';
import { CommentTargets, CommentsModule } from '../../comments/index.js';
import { FileAuthorizerRegistry, FilesModule } from '../../files/index.js';
import { projectResource } from '../../projects/index.js';
import { projectArchived } from '../../projects/projects.errors.js';
import { taskResource } from '../tasks.access.js';
import { TasksModule } from '../tasks.module.js';
import { TasksService } from '../tasks.service.js';
import { loadTaskAccess } from './task-access.js';

/**
 * Makes a task a first-class resource of the platform (task 2.3): it can carry comments (and so mentions and
 * activity), files and realtime subscriptions, all under the read rule of `GET /tasks/:id`.
 *
 *  - realtime: subscribing to `task:<id>` needs the same access as reading the task (no existence oracle);
 *  - comments: `type: 'task'` target (`canRead` is the task read rule);
 *  - files: read = may read the task and `file.read`; upload = `file.upload` on the task, project not archived.
 */
@Module({ imports: [TasksModule, CommentsModule, FilesModule] })
export class TaskIntegrationsModule implements OnModuleInit {
  constructor(
    @Inject(DB) private readonly db: PrismaClient,
    private readonly tasks: TasksService,
    private readonly comments: CommentTargets,
    private readonly files: FileAuthorizerRegistry,
    private readonly realtime: ResourceAuthorizers,
  ) {}

  onModuleInit(): void {
    // Realtime first: the comment target would register an equivalent authorizer itself, but this one is explicit.
    this.realtime.register('task', async (ctx) => {
      try {
        return await withTenant(
          ctx.organizationId,
          ctx.userId,
          async (tx) => {
            const access = await loadTaskAccess(tx, ctx.organizationId, ctx.resourceId);
            return (
              access?.canRead({ principal: ctx.principal, membershipId: ctx.membershipId }) ?? false
            );
          },
          { db: this.db },
        );
      } catch {
        return false; // fail closed: never an oracle, never a leak
      }
    });

    this.comments.register({
      type: 'task',
      load: async (tx, organizationId, id) => {
        const access = await loadTaskAccess(tx, organizationId, id);
        if (!access) return null;
        return {
          projectId: access.projectId,
          title: `${access.code} ${access.title}`,
          link: `/tasks/${access.taskId}`,
          archived: access.archived,
          canRead: access.canRead,
          canModerate: access.canModerate,
        };
      },
    });

    this.files.register({
      resourceType: 'task',
      authorizeRead: async (tx, actor, taskId) => {
        const loaded = await this.tasks.loadTask(tx, actor, taskId); // 404 unless the project is visible
        const resource = projectResource(loaded.project);
        authorize(actor.principal, 'task.read', resource);
        authorize(actor.principal, 'file.read', resource);
      },
      authorizeUpload: async (tx, actor, taskId) => {
        const loaded = await this.tasks.loadTask(tx, actor, taskId);
        authorize(actor.principal, 'task.read', projectResource(loaded.project));
        authorize(
          actor.principal,
          'file.upload',
          taskResource(loaded.project, loaded.participants),
        );
        if (loaded.project.status === 'archived') throw projectArchived();
      },
    });
  }
}
