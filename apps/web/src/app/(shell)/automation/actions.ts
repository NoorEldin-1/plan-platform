'use server';

import { toActionResult, type ActionResult } from '../../../lib/api/org';
import type {
  DescribedWorkflow,
  DescribeWorkflowInput,
  Hook,
  Run,
  ValidationIssue,
  Workflow,
} from '../../../lib/api/automation';
import { getAutomationApi } from '../../../lib/api/automation.server';

/** Server actions of the automation screens (task 4.2). The API owns every authorization decision. */

export async function createWorkflowAction(input: {
  name: string;
  description?: string;
}): Promise<ActionResult<Workflow>> {
  return toActionResult(async () => (await getAutomationApi()).createWorkflow(input));
}

/** Builds a draft from a person's words. It is not published or enabled. */
export async function describeWorkflowAction(
  input: DescribeWorkflowInput,
): Promise<ActionResult<DescribedWorkflow>> {
  return toActionResult(async () => (await getAutomationApi()).describeWorkflow(input));
}

export async function archiveWorkflowAction(
  id: string,
  expectedVersion: number,
): Promise<ActionResult<void>> {
  return toActionResult(async () =>
    (await getAutomationApi()).archiveWorkflow(id, expectedVersion),
  );
}

export async function saveWorkflowAction(
  id: string,
  input: {
    expectedVersion: number;
    name?: string;
    description?: string | null;
    definition?: Record<string, unknown>;
  },
): Promise<ActionResult<Workflow>> {
  return toActionResult(async () => (await getAutomationApi()).updateWorkflow(id, input));
}

export async function validateWorkflowAction(
  id: string,
): Promise<ActionResult<{ valid: boolean; issues: ValidationIssue[] }>> {
  return toActionResult(async () => (await getAutomationApi()).validate(id));
}

export async function publishWorkflowAction(
  id: string,
  expectedVersion: number,
): Promise<ActionResult<Workflow>> {
  return toActionResult(async () => (await getAutomationApi()).publish(id, expectedVersion));
}

export async function setWorkflowEnabledAction(
  id: string,
  expectedVersion: number,
  enabled: boolean,
): Promise<ActionResult<Workflow>> {
  return toActionResult(async () =>
    (await getAutomationApi()).setEnabled(id, expectedVersion, enabled),
  );
}

export async function replayRunAction(id: string): Promise<ActionResult<Run>> {
  return toActionResult(async () => (await getAutomationApi()).replay(id));
}

export async function createHookAction(
  name: string,
): Promise<ActionResult<{ hook: Hook; secret: string }>> {
  return toActionResult(async () => (await getAutomationApi()).createHook(name));
}

export async function rotateHookAction(
  id: string,
): Promise<ActionResult<{ hook: Hook; secret: string }>> {
  return toActionResult(async () => (await getAutomationApi()).rotateHook(id));
}

export async function disableHookAction(id: string): Promise<ActionResult<Hook>> {
  return toActionResult(async () => (await getAutomationApi()).disableHook(id));
}
