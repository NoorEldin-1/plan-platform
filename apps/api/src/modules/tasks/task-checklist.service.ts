import { Injectable } from '@nestjs/common';
import type { CreateChecklistItemInput, UpdateChecklistItemInput } from '@plan/validation';
import type { Actor } from '../organizations/actor.js';
import { recordChange } from '../organizations/audit.js';
import { notFound } from '../organizations/errors.js';
import { toChecklistItemDto, type ChecklistItemDto } from './tasks.dto.js';
import { checklistFull } from './tasks.errors.js';
import { TasksService } from './tasks.service.js';

const MAX_ITEMS = 100;

/**
 * Personal checklist of a task. Unlike acceptance criteria these never block submission, so changing them does
 * not move the task's version. Needs `task.update` on the task (assignees included) and a writable project.
 */
@Injectable()
export class TaskChecklistService {
  constructor(private readonly tasks: TasksService) {}

  async list(actor: Actor, taskId: string): Promise<{ items: ChecklistItemDto[] }> {
    return this.tasks.run(actor, async (tx) => {
      await this.tasks.loadTask(tx, actor, taskId);
      const items = await tx.taskChecklistItem.findMany({
        where: { organizationId: actor.organizationId, taskId },
        orderBy: [{ position: 'asc' }, { createdAt: 'asc' }],
      });
      return { items: items.map(toChecklistItemDto) };
    });
  }

  async add(
    actor: Actor,
    taskId: string,
    input: CreateChecklistItemInput,
  ): Promise<ChecklistItemDto> {
    return this.tasks.run(actor, async (tx) => {
      const loaded = await this.tasks.loadTask(tx, actor, taskId);
      this.tasks.requireTask(loaded, actor, 'task.update');
      const existing = await tx.taskChecklistItem.aggregate({
        where: { organizationId: actor.organizationId, taskId },
        _max: { position: true },
        _count: { _all: true },
      });
      if (existing._count._all >= MAX_ITEMS) throw checklistFull();
      const item = await tx.taskChecklistItem.create({
        data: {
          organizationId: actor.organizationId,
          projectId: loaded.task.projectId,
          taskId,
          text: input.text,
          position: (existing._max.position ?? -1) + 1,
        },
      });
      await this.audit(tx, actor, 'task.checklist.add', loaded.task.code, taskId, {
        text: input.text,
      });
      return toChecklistItemDto(item);
    });
  }

  async update(
    actor: Actor,
    taskId: string,
    itemId: string,
    input: UpdateChecklistItemInput,
  ): Promise<ChecklistItemDto> {
    return this.tasks.run(actor, async (tx) => {
      const loaded = await this.tasks.loadTask(tx, actor, taskId);
      this.tasks.requireTask(loaded, actor, 'task.update');
      const items = await tx.taskChecklistItem.findMany({
        where: { organizationId: actor.organizationId, taskId },
        orderBy: [{ position: 'asc' }, { createdAt: 'asc' }],
      });
      const item = items.find((i) => i.id === itemId);
      if (!item) throw notFound('Checklist item');

      if (input.position !== undefined) {
        const order = items.filter((i) => i.id !== itemId);
        order.splice(Math.min(input.position, order.length), 0, item);
        for (const [position, i] of order.entries()) {
          if (i.position !== position)
            await tx.taskChecklistItem.update({ where: { id: i.id }, data: { position } });
        }
      }
      const updated = await tx.taskChecklistItem.update({
        where: { id: itemId },
        data: {
          ...(input.text !== undefined ? { text: input.text } : {}),
          ...(input.done !== undefined
            ? { done: input.done, doneAt: input.done ? new Date() : null }
            : {}),
        },
      });
      await this.audit(tx, actor, 'task.checklist.update', loaded.task.code, taskId, {
        itemId,
        changed: Object.keys(input),
      });
      return toChecklistItemDto(updated);
    });
  }

  async remove(actor: Actor, taskId: string, itemId: string): Promise<void> {
    await this.tasks.run(actor, async (tx) => {
      const loaded = await this.tasks.loadTask(tx, actor, taskId);
      this.tasks.requireTask(loaded, actor, 'task.update');
      const res = await tx.taskChecklistItem.deleteMany({
        where: { id: itemId, organizationId: actor.organizationId, taskId },
      });
      if (res.count === 0) throw notFound('Checklist item');
      const rest = await tx.taskChecklistItem.findMany({
        where: { organizationId: actor.organizationId, taskId },
        orderBy: [{ position: 'asc' }, { createdAt: 'asc' }],
      });
      for (const [position, i] of rest.entries()) {
        if (i.position !== position)
          await tx.taskChecklistItem.update({ where: { id: i.id }, data: { position } });
      }
      await this.audit(tx, actor, 'task.checklist.remove', loaded.task.code, taskId, { itemId });
    });
  }

  private audit(
    tx: Parameters<typeof recordChange>[0],
    actor: Actor,
    operation: string,
    code: string,
    taskId: string,
    detail: Record<string, unknown>,
  ): Promise<void> {
    return recordChange(tx, actor, {
      operation,
      resourceType: 'task',
      resourceId: taskId,
      summary: { code, ...detail } as never,
    });
  }
}
