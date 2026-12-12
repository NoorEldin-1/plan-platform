import { Injectable } from '@nestjs/common';
import type { Tx } from '@plan/database';
import type { Actor } from '../organizations/actor.js';

/** A material edit about to be written to a task (see {@link MATERIAL_FIELDS}). */
export interface MaterialEdit {
  taskId: string;
  projectId: string;
  /** Which material fields the request really changes. */
  fields: string[];
}

/**
 * A module that reacts to material edits of a task BEFORE the edit is written, in the edit's transaction
 * (task 2.3 reopens review after approval). It returns the task's version after its own changes, which is the
 * version the edit must then be written against.
 */
export interface TaskEditHook {
  beforeMaterialEdit(tx: Tx, actor: Actor, edit: MaterialEdit, version: number): Promise<number>;
}

/** Fields whose change alters what was reviewed or approved (spec p.5). Assignees, tags, priority and dates are administrative. */
export const MATERIAL_FIELDS = ['title', 'description', 'acceptanceCriteria'] as const;

@Injectable()
export class TaskEditHooks {
  private readonly hooks: TaskEditHook[] = [];

  register(hook: TaskEditHook): void {
    this.hooks.push(hook);
  }

  async beforeMaterialEdit(
    tx: Tx,
    actor: Actor,
    edit: MaterialEdit,
    version: number,
  ): Promise<number> {
    let v = version;
    for (const hook of this.hooks) v = await hook.beforeMaterialEdit(tx, actor, edit, v);
    return v;
  }
}
