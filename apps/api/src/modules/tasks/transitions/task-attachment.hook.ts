import { Injectable } from '@nestjs/common';
import type { Tx } from '@plan/database';
import type { AttachedFile, FileLifecycleHook } from '../../files/index.js';
import type { Actor } from '../../organizations/actor.js';
import { TaskRevisionHook } from './task-revision.hook.js';

/**
 * Attachments are part of the work (spec p.5): a file attached to a task that is waiting for approval or already
 * completed is a material edit, exactly like changing its description. The hook runs in the transaction that
 * records the attachment, so the reopened review and the file commit together.
 */
@Injectable()
export class TaskAttachmentHook implements FileLifecycleHook {
  constructor(private readonly revision: TaskRevisionHook) {}

  async onAttached(tx: Tx, actor: Actor, file: AttachedFile): Promise<void> {
    if (file.resourceType !== 'task') return;
    const task = await tx.task.findFirst({
      where: { id: file.resourceId, organizationId: actor.organizationId, deletedAt: null },
      select: { status: true, projectId: true, version: true },
    });
    if (!task || (task.status !== 'completed' && task.status !== 'pending_approval')) return;
    await this.revision.beforeMaterialEdit(
      tx,
      actor,
      {
        taskId: file.resourceId,
        projectId: task.projectId,
        fields: [`attachment ${file.fileName}`],
      },
      task.version,
    );
  }
}
