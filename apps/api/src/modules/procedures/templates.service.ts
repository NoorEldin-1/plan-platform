import { Injectable } from '@nestjs/common';
import type { Tx } from '@plan/database';
import { seedBuiltinProcedures } from './templates.seed.js';

/** Procedure templates of an organization: the built-in library plus custom copies (versioned). */
@Injectable()
export class TemplatesService {
  /**
   * Makes sure the organization has the five built-in procedures. Called on organization creation and lazily before
   * any procedure read (organizations created by other paths, and every organization that existed before v1.2).
   */
  seedBuiltins(tx: Tx, organizationId: string): Promise<number> {
    return seedBuiltinProcedures(tx, organizationId);
  }
}
