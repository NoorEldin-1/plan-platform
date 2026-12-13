'use server';

import type {
  Asset,
  AssetDetail,
  Idea,
  IdeaInput,
  FrozenVersion,
  IdeaPatch,
  MediaKind,
  Paged,
  PostDetail,
  PostInput,
  PostPatch,
  ValidationIssue,
} from '../../../lib/api/content';
import { getContentApi } from '../../../lib/api/content.server';
import { toActionResult, type ActionResult } from '../../../lib/api/org';

/** Server actions behind the Studio ideas, media and content screens (the API re-checks every permission). */
const run = <T>(
  fn: (api: Awaited<ReturnType<typeof getContentApi>>) => Promise<T>,
): Promise<ActionResult<T>> => toActionResult(async () => fn(await getContentApi()));

export async function createIdeaAction(input: IdeaInput): Promise<ActionResult<Idea>> {
  return run((api) => api.createIdea(input));
}
export async function updateIdeaAction(
  id: string,
  expectedVersion: number,
  patch: IdeaPatch,
): Promise<ActionResult<Idea>> {
  return run((api) => api.updateIdea(id, expectedVersion, patch));
}
export async function convertIdeaAction(
  id: string,
  title?: string,
): Promise<ActionResult<PostDetail>> {
  return run((api) => api.convertIdea(id, title));
}

export async function createAssetAction(input: {
  brandId: string;
  name: string;
  kind: MediaKind;
}): Promise<ActionResult<Asset>> {
  return run((api) => api.createAsset(input));
}
export async function updateAssetAction(
  id: string,
  expectedVersion: number,
  patch: { name?: string; status?: 'active' | 'archived' },
): Promise<ActionResult<Asset>> {
  return run((api) => api.updateAsset(id, expectedVersion, patch));
}
export async function getAssetAction(id: string): Promise<ActionResult<AssetDetail>> {
  return run((api) => api.getAsset(id));
}
export async function listAssetsAction(brandId: string): Promise<ActionResult<Paged<Asset>>> {
  return run((api) => api.listAssets({ brandId, status: 'active', pageSize: 100 }));
}

export async function createPostAction(input: PostInput): Promise<ActionResult<PostDetail>> {
  return run((api) => api.createPost(input));
}
export async function updatePostAction(
  id: string,
  expectedVersion: number,
  patch: PostPatch,
): Promise<ActionResult<PostDetail>> {
  return run((api) => api.updatePost(id, expectedVersion, patch));
}
export async function validatePostAction(
  id: string,
): Promise<ActionResult<{ valid: boolean; issues: ValidationIssue[] }>> {
  return run((api) => api.validatePost(id));
}
export async function submitPostAction(
  id: string,
  expectedVersion: number,
  note?: string,
): Promise<ActionResult<PostDetail>> {
  return run((api) => api.submitPost(id, expectedVersion, note));
}
export async function withdrawPostAction(
  id: string,
  expectedVersion: number,
): Promise<ActionResult<PostDetail>> {
  return run((api) => api.withdrawPost(id, expectedVersion));
}
export async function getVersionAction(
  postId: string,
  versionId: string,
): Promise<ActionResult<FrozenVersion>> {
  return run((api) => api.getVersion(postId, versionId));
}
