'use server';

import type {
  CommitPlanImportBody,
  ConvertPlanIdeaBody,
  CreatePlanImportBody,
  StagePlanRowsBody,
} from '@plan/validation';
import type {
  ContentPlanApi,
  ImportPreview,
  ImportResult,
  OneOsSendResult,
  PlanIdea,
  PlanIdeaInput,
  PlanIdeaPatch,
  PlanPost,
  PlanPostInput,
  PlanPostPage,
  PlanPostPatch,
  PlanPostQuery,
} from '../../../../lib/api/content-plan';
import { getContentPlanApi } from '../../../../lib/api/content-plan.server';
import { toActionResult, type ActionResult } from '../../../../lib/api/org';

/** Server actions behind the content plan screens (the API checks every permission again). */
const run = <T>(fn: (api: ContentPlanApi) => Promise<T>): Promise<ActionResult<T>> =>
  toActionResult(async () => fn(await getContentPlanApi()));

export async function listPostsAction(query: PlanPostQuery): Promise<ActionResult<PlanPostPage>> {
  return run((api) => api.listPosts(query));
}
export async function getPostAction(id: string): Promise<ActionResult<PlanPost>> {
  return run((api) => api.getPost(id));
}
export async function createPostAction(input: PlanPostInput): Promise<ActionResult<PlanPost>> {
  return run((api) => api.createPost(input));
}
export async function updatePostAction(
  id: string,
  expectedVersion: number,
  patch: PlanPostPatch,
): Promise<ActionResult<PlanPost>> {
  return run((api) => api.updatePost(id, expectedVersion, patch));
}
export async function archivePostAction(
  id: string,
  expectedVersion: number,
): Promise<ActionResult<PlanPost>> {
  return run((api) => api.archivePost(id, expectedVersion));
}
export async function restorePostAction(
  id: string,
  expectedVersion: number,
): Promise<ActionResult<PlanPost>> {
  return run((api) => api.restorePost(id, expectedVersion));
}

export async function sendToOneOsAction(
  postIds: string[],
): Promise<ActionResult<{ results: OneOsSendResult[] }>> {
  return run((api) => api.sendToOneOs(postIds));
}
export async function takeBackAction(
  id: string,
  expectedVersion: number,
): Promise<ActionResult<PlanPost>> {
  return run((api) => api.takeBack(id, expectedVersion));
}

export async function createIdeaAction(input: PlanIdeaInput): Promise<ActionResult<PlanIdea>> {
  return run((api) => api.createIdea(input));
}
export async function updateIdeaAction(
  id: string,
  expectedVersion: number,
  patch: PlanIdeaPatch,
): Promise<ActionResult<PlanIdea>> {
  return run((api) => api.updateIdea(id, expectedVersion, patch));
}
export async function archiveIdeaAction(
  id: string,
  expectedVersion: number,
): Promise<ActionResult<PlanIdea>> {
  return run((api) => api.archiveIdea(id, expectedVersion));
}
export async function convertIdeaAction(
  id: string,
  body: ConvertPlanIdeaBody,
): Promise<ActionResult<PlanPost>> {
  return run((api) => api.convertIdea(id, body));
}

export async function lastMappingAction(
  signature: string,
): Promise<ActionResult<{ mapping: unknown }>> {
  return run((api) => api.lastMapping(signature));
}
export async function startImportAction(
  body: CreatePlanImportBody,
): Promise<ActionResult<ImportResult>> {
  return run((api) => api.startImport(body));
}
export async function getImportAction(id: string): Promise<ActionResult<ImportResult>> {
  return run((api) => api.getImport(id));
}
export async function stageRowsAction(
  id: string,
  rows: StagePlanRowsBody['rows'],
): Promise<ActionResult<{ rows: number }>> {
  return run((api) => api.stageRows(id, rows));
}
export async function previewImportAction(id: string): Promise<ActionResult<ImportPreview>> {
  return run((api) => api.previewImport(id));
}
export async function commitImportAction(
  id: string,
  decisions: CommitPlanImportBody['decisions'],
): Promise<ActionResult<ImportResult>> {
  return run((api) => api.commitImport(id, decisions));
}
export async function undoImportAction(id: string): Promise<ActionResult<ImportResult>> {
  return run((api) => api.undoImport(id));
}
