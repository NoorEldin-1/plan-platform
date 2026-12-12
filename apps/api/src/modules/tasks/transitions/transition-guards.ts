import { Injectable } from '@nestjs/common';
import type { Tx } from '@plan/database';
import type { TaskStatus } from '@plan/validation';
import type { Actor } from '../../organizations/actor.js';
import type { TaskRow } from '../tasks.dto.js';
import type { TransitionAction } from './transition-table.js';

export interface TransitionGuardContext {
  tx: Tx;
  actor: Actor;
  task: TaskRow;
  from: TaskStatus;
  to: TaskStatus;
  action: TransitionAction;
}

/**
 * Extension point for modules that add their own rules to a task transition (for example 2.4: "a task cannot
 * start while a predecessor is unfinished"). A guard runs in the transition's transaction AFTER the state
 * machine and the caller's permission were checked, and vetoes by THROWING (use `guardRefused`). It must be
 * read-only and fast. Not run for approval outcomes (the engine decides those).
 */
export interface TransitionGuard {
  readonly name: string;
  check(ctx: TransitionGuardContext): Promise<void>;
}

@Injectable()
export class TransitionGuards {
  private readonly guards = new Map<string, TransitionGuard>();

  register(guard: TransitionGuard): void {
    if (this.guards.has(guard.name))
      throw new Error(`A transition guard named "${guard.name}" is already registered`);
    this.guards.set(guard.name, guard);
  }

  list(): string[] {
    return [...this.guards.keys()].sort();
  }

  async run(ctx: TransitionGuardContext): Promise<void> {
    for (const guard of this.guards.values()) await guard.check(ctx);
  }
}
