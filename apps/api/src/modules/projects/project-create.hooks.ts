import { Injectable } from '@nestjs/common';
import type { Tx } from '@plan/database';
import type { CreateProjectProcedureInput } from '@plan/validation';
import type { Actor } from '../organizations/actor.js';
import { unprocessable } from '../organizations/errors.js';

export interface CreatedProject {
  id: string;
  code: string;
  title: string;
  ownerMembershipId: string;
  startDate: Date;
  targetDate: Date;
}

export type ProcedureInstantiation = (
  tx: Tx,
  actor: Actor,
  project: CreatedProject,
  input: CreateProjectProcedureInput,
) => Promise<void>;

/**
 * Extension point of project creation. The procedures module registers how a delivery procedure is laid out on a new
 * project; it runs INSIDE the creation transaction, so the project and its procedure commit or roll back together.
 * (A registry instead of an import keeps projects free of a dependency on the procedures module, which builds on it.)
 */
@Injectable()
export class ProjectCreateHooks {
  private procedure: ProcedureInstantiation | undefined;

  useProcedure(fn: ProcedureInstantiation): void {
    this.procedure = fn;
  }

  async applyProcedure(
    tx: Tx,
    actor: Actor,
    project: CreatedProject,
    input: CreateProjectProcedureInput,
  ): Promise<void> {
    if (!this.procedure) {
      throw unprocessable('PROCEDURE_UNAVAILABLE', 'Delivery procedures are not available');
    }
    await this.procedure(tx, actor, project, input);
  }
}
