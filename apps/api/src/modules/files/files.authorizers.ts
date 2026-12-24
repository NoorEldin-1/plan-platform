import { Injectable } from '@nestjs/common';
import type { Tx } from '@plan/database';
import { authorize } from '../organizations/authz.js';
import type { Actor } from '../organizations/actor.js';
import { notFound } from '../organizations/errors.js';
import { projectResource } from '../projects/projects.access.js';
import { ProjectsService } from '../projects/projects.service.js';

/**
 * How a kind of resource (a project, a deliverable, later a task) decides who may attach and read files.
 * Both methods run in the caller's tenant transaction and THROW (404 when the caller may not even see the
 * resource, 403 when they see it but lack the permission, 409 when it is read-only); they return when allowed.
 * Fail closed: a resource type without a registered authorizer cannot hold files.
 */
export interface FileTargetAuthorizer {
  /** Stored in `files.resource_type`: lowercase letters and `_` only. */
  readonly resourceType: string;
  /**
   * May the actor see files attached to this resource (list, metadata, download)? `fileId` is set when one
   * specific file is being read, so an authorizer can grant access to exact files only.
   */
  authorizeRead(tx: Tx, actor: Actor, resourceId: string, fileId?: string): Promise<void>;
  /** May the actor attach a new file (or a new version) to this resource? */
  authorizeUpload(tx: Tx, actor: Actor, resourceId: string): Promise<void>;
  /** May the actor delete files of this resource? Returns its project. Without this method nobody can. */
  authorizeDelete?(tx: Tx, actor: Actor, resourceId: string): Promise<{ projectId: string }>;
}

/**
 * The registry other modules use to make their resources attachable:
 *
 *   constructor(registry: FileAuthorizerRegistry) {}
 *   onModuleInit() { this.registry.register({ resourceType: 'task', authorizeRead..., authorizeUpload... }); }
 */
@Injectable()
export class FileAuthorizerRegistry {
  private readonly byType = new Map<string, FileTargetAuthorizer>();

  register(authorizer: FileTargetAuthorizer): void {
    if (!/^[a-z][a-z_]{0,39}$/.test(authorizer.resourceType))
      throw new Error(`Invalid file resource type: ${authorizer.resourceType}`);
    if (this.byType.has(authorizer.resourceType))
      throw new Error(`A file authorizer for ${authorizer.resourceType} is already registered`);
    this.byType.set(authorizer.resourceType, authorizer);
  }

  get(resourceType: string): FileTargetAuthorizer | undefined {
    return this.byType.get(resourceType);
  }

  types(): string[] {
    return [...this.byType.keys()].sort();
  }
}

/** Files kept directly on a project (`project`) or in its Studio library (`project_studio`): readable by whoever may read the project (+ `file.read`), uploadable with `file.upload`. */
export function projectFileAuthorizer(
  projects: ProjectsService,
  resourceType: 'project' | 'project_studio' = 'project',
): FileTargetAuthorizer {
  return {
    resourceType,
    async authorizeRead(tx, actor, projectId) {
      const project = await projects.loadReadable(tx, actor, projectId);
      authorize(actor.principal, 'file.read', projectResource(project));
    },
    async authorizeUpload(tx, actor, projectId) {
      await projects.loadWritable(tx, actor, projectId, 'file.upload');
    },
    // The project's owner, its managers and the owners of the organization.
    async authorizeDelete(tx, actor, projectId) {
      await projects.loadWritable(tx, actor, projectId, 'file.delete');
      return { projectId };
    },
  };
}

/** Files of a deliverable follow its project. */
export function deliverableFileAuthorizer(projects: ProjectsService): FileTargetAuthorizer {
  const projectOf = async (tx: Tx, actor: Actor, deliverableId: string): Promise<string> => {
    const row = await tx.deliverable.findFirst({
      where: { id: deliverableId, organizationId: actor.organizationId },
      select: { projectId: true },
    });
    if (!row) throw notFound('Deliverable');
    return row.projectId;
  };
  return {
    resourceType: 'deliverable',
    async authorizeRead(tx, actor, deliverableId) {
      const project = await projects.loadReadable(
        tx,
        actor,
        await projectOf(tx, actor, deliverableId),
      );
      authorize(actor.principal, 'file.read', projectResource(project));
    },
    async authorizeUpload(tx, actor, deliverableId) {
      await projects.loadWritable(
        tx,
        actor,
        await projectOf(tx, actor, deliverableId),
        'file.upload',
      );
    },
    async authorizeDelete(tx, actor, deliverableId) {
      const projectId = await projectOf(tx, actor, deliverableId);
      await projects.loadWritable(tx, actor, projectId, 'file.delete');
      return { projectId };
    },
  };
}
