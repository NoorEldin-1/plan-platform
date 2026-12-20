'use server';

import { toActionResult, type ActionResult } from '../../../../lib/api/org';
import type {
  ProcedureDefinition,
  ProcedureTemplateDetail,
  RoleAssignmentInput,
  RoleDefault,
} from '../../../../lib/api/procedures';
import { getProceduresApi } from '../../../../lib/api/procedures.server';

/** Template library and editor actions. They run with the session's token; the API authorizes and audits. */
export async function copyProcedureAction(
  id: string,
): Promise<ActionResult<ProcedureTemplateDetail>> {
  return toActionResult(async () => (await getProceduresApi()).copyTemplate(id));
}

export async function saveProcedureDraftAction(
  id: string,
  definition: ProcedureDefinition,
): Promise<ActionResult<ProcedureTemplateDetail>> {
  return toActionResult(async () => (await getProceduresApi()).saveDraft(id, definition));
}

export async function publishProcedureAction(
  id: string,
): Promise<ActionResult<ProcedureTemplateDetail>> {
  return toActionResult(async () => (await getProceduresApi()).publish(id));
}

export async function saveRoleDefaultsAction(
  roles: RoleAssignmentInput[],
): Promise<ActionResult<RoleDefault[]>> {
  return toActionResult(async () => (await getProceduresApi()).setRoleDefaults(roles));
}
