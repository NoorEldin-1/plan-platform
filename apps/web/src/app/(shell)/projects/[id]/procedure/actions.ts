'use server';

import { toActionResult, type ActionResult } from '../../../../../lib/api/org';
import type {
  GateDecision,
  NewStage,
  OutputLink,
  ProjectProcedure,
  StageSuggestions,
  StarterPlanResult,
  TailoringMerge,
  TailoringRequestResult,
} from '../../../../../lib/api/procedures';
import { getProceduresApi } from '../../../../../lib/api/procedures.server';

/** Stage commands of the Procedure tab. They run with the session's token; the API authorizes and audits. */
export async function stageCommandAction(
  projectId: string,
  code: string,
  command: 'start' | 'complete',
): Promise<ActionResult<ProjectProcedure>> {
  return toActionResult(async () =>
    (await getProceduresApi()).stageCommand(projectId, code, command),
  );
}

export async function setCriterionAction(
  projectId: string,
  code: string,
  key: string,
  checked: boolean,
): Promise<ActionResult<ProjectProcedure>> {
  return toActionResult(async () =>
    (await getProceduresApi()).setCriterion(projectId, code, key, checked),
  );
}

export async function linkOutputAction(
  projectId: string,
  code: string,
  key: string,
  link: OutputLink,
): Promise<ActionResult<ProjectProcedure>> {
  return toActionResult(async () =>
    (await getProceduresApi()).linkOutput(projectId, code, key, link),
  );
}

export async function unlinkOutputAction(
  projectId: string,
  code: string,
  key: string,
): Promise<ActionResult<ProjectProcedure>> {
  return toActionResult(async () => (await getProceduresApi()).unlinkOutput(projectId, code, key));
}

export async function reopenStageAction(
  projectId: string,
  code: string,
  reason: string,
): Promise<ActionResult<ProjectProcedure>> {
  return toActionResult(async () =>
    (await getProceduresApi()).reopenStage(projectId, code, reason),
  );
}

/** Approves a gate or sends its phase back; the API checks who may decide. */
export async function decideGateAction(
  projectId: string,
  code: string,
  decision: GateDecision,
): Promise<ActionResult<ProjectProcedure>> {
  return toActionResult(async () =>
    (await getProceduresApi()).decideGate(projectId, code, decision),
  );
}

/** Adds the suggested tasks, risks, sprints and milestones the project does not have yet. */
export async function applyStarterPlanAction(
  projectId: string,
  locale: 'en' | 'ar',
): Promise<ActionResult<StarterPlanResult>> {
  return toActionResult(async () => (await getProceduresApi()).applyStarterPlan(projectId, locale));
}

/** Extra stages this project may need. Nothing is changed. */
export async function suggestStagesAction(
  projectId: string,
  locale: 'en' | 'ar',
  prompt: string,
): Promise<ActionResult<StageSuggestions>> {
  return toActionResult(async () =>
    (await getProceduresApi()).suggestStages(projectId, locale, prompt),
  );
}

/** Adds the stages the person picked, with their tasks. */
export async function addStagesAction(
  projectId: string,
  stages: NewStage[],
): Promise<ActionResult<ProjectProcedure>> {
  return toActionResult(async () => (await getProceduresApi()).addStages(projectId, stages));
}

/** Requests tailoring after creation: it becomes a change request, applied when approved. */
export async function requestTailoringAction(
  projectId: string,
  actions: TailoringMerge[],
  reason: string,
): Promise<ActionResult<TailoringRequestResult>> {
  return toActionResult(async () =>
    (await getProceduresApi()).requestTailoring(projectId, actions, reason),
  );
}
