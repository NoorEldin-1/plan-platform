import { z } from 'zod';
import {
  putApprovalSettingsBody,
  summariesQuery,
} from '../../content/approvals/content-approvals.schemas.js';
import { ContentApprovalsService } from '../../content/approvals/content-approvals.service.js';
import {
  assetListQuery,
  convertIdeaBody,
  createAssetBody,
  createIdeaBody,
  createPostBody,
  ideaListQuery,
  postListQuery,
  postTransitionBody,
  submitPostBody,
  updateAssetBody,
  updateIdeaBody,
  updatePostBody,
} from '../../content/content.schemas.js';
import { IdeasService } from '../../content/ideas.service.js';
import { MediaService } from '../../content/media.service.js';
import { PostsService } from '../../content/posts.service.js';
import { idParam, routeInput, splitArgs, svc, tool } from '../tool-input.js';
import type { ToolDef } from '../tool.types.js';

const ideaId = idParam('Content idea id (use list_content_ideas to find it)');
const assetId = idParam('Media asset id (use list_media_assets to find it)');
const postId = idParam('Post id (use list_posts to find it)');
const brandId = idParam('Brand id (use list_brands to find it)');

// Comma-separated query fields stay raw strings in the flat input; the route's own schema splits them in `run`.
const postListInput = z.object({
  ...postListQuery.shape,
  ids: z.string().optional().describe('Post ids, comma separated (at most 100)'),
});
const summariesInput = z.object({
  requestIds: z.string().describe('Approval request ids, comma separated (at most 50)'),
});

/** Studio content: ideas, the media library, posts and their versions, and content approvals. */
export const CONTENT_TOOLS: readonly ToolDef[] = [
  // ---- ideas
  tool({
    name: 'list_content_ideas',
    module: 'content',
    kind: 'read',
    sensitive: false,
    permission: 'social.read',
    route: 'GET /content/ideas',
    description:
      'List content ideas (open by default) of the brands the user can see, filtered by brand, status or text, with paging. For the monthly content plan use list_content_plan_ideas.',
    input: routeInput({}, ideaListQuery),
    run: (actor, args) => {
      const { rest } = splitArgs(args, [], ideaListQuery);
      return svc(IdeasService).list(actor, rest);
    },
  }),
  tool({
    name: 'create_content_idea',
    module: 'content',
    kind: 'write',
    sensitive: false,
    permission: 'social.create_content',
    route: 'POST /content/ideas',
    description:
      'Capture a content idea for a brand. Needs brandId (uuid, list_brands) and a title; targetDate is YYYY-MM-DD.',
    input: routeInput({}, createIdeaBody),
    run: (actor, args) => {
      const { rest } = splitArgs(args, [], createIdeaBody);
      return svc(IdeasService).create(actor, rest);
    },
  }),
  tool({
    name: 'get_content_idea',
    module: 'content',
    kind: 'read',
    sensitive: false,
    permission: 'social.read',
    route: 'GET /content/ideas/:id',
    description: 'Read one content idea with its status and version.',
    input: routeInput({ id: ideaId }),
    run: (actor, args) => svc(IdeasService).get(actor, args.id.toLowerCase()),
  }),
  tool({
    name: 'update_content_idea',
    module: 'content',
    kind: 'write',
    sensitive: false,
    permission: 'social.create_content',
    route: 'PATCH /content/ideas/:id',
    description:
      'Edit a content idea or discard/reopen it with status. Pass expectedVersion from get_content_idea; dates are YYYY-MM-DD.',
    input: routeInput({ id: ideaId }, updateIdeaBody),
    run: (actor, args) => {
      const { params, rest } = splitArgs(args, ['id'], updateIdeaBody);
      return svc(IdeasService).update(actor, params.id!, rest);
    },
  }),
  tool({
    name: 'convert_content_idea',
    module: 'content',
    kind: 'write',
    sensitive: false,
    permission: 'social.create_content',
    route: 'POST /content/ideas/:id/convert',
    description:
      'Turn an open content idea into a draft post (optionally with a new title). The idea becomes "converted".',
    input: routeInput({ id: ideaId }, convertIdeaBody),
    run: (actor, args) => {
      const { params, rest } = splitArgs(args, ['id'], convertIdeaBody);
      return svc(PostsService).convertIdea(actor, params.id!, rest);
    },
  }),
  // ---- media
  tool({
    name: 'list_media_assets',
    module: 'content',
    kind: 'read',
    sensitive: false,
    permission: 'social.read',
    route: 'GET /content/media',
    description:
      'List media library assets (images, videos, documents) of the visible brands, filtered by brand, kind, status or text.',
    input: routeInput({}, assetListQuery),
    run: (actor, args) => {
      const { rest } = splitArgs(args, [], assetListQuery);
      return svc(MediaService).list(actor, rest);
    },
  }),
  tool({
    name: 'create_media_asset',
    module: 'content',
    kind: 'write',
    sensitive: false,
    permission: 'social.create_content',
    route: 'POST /content/media',
    description:
      'Register a media asset for a brand from a file already uploaded through the files feature (resource type media_asset).',
    input: routeInput({}, createAssetBody),
    run: (actor, args) => {
      const { rest } = splitArgs(args, [], createAssetBody);
      return svc(MediaService).create(actor, rest);
    },
  }),
  tool({
    name: 'get_media_asset',
    module: 'content',
    kind: 'read',
    sensitive: false,
    permission: 'social.read',
    route: 'GET /content/media/:id',
    description: 'Read one media asset with its versions and file metadata.',
    input: routeInput({ id: assetId }),
    run: (actor, args) => svc(MediaService).get(actor, args.id.toLowerCase()),
  }),
  tool({
    name: 'update_media_asset',
    module: 'content',
    kind: 'write',
    sensitive: true,
    permission: 'social.create_content',
    route: 'PATCH /content/media/:id',
    description:
      'Rename a media asset or archive/restore it with status. Pass expectedVersion from get_media_asset.',
    input: routeInput({ id: assetId }, updateAssetBody),
    run: (actor, args) => {
      const { params, rest } = splitArgs(args, ['id'], updateAssetBody);
      return svc(MediaService).update(actor, params.id!, rest);
    },
  }),
  // ---- posts
  tool({
    name: 'list_posts',
    module: 'content',
    kind: 'read',
    sensitive: false,
    permission: 'social.read',
    route: 'GET /content/posts',
    description:
      'List social posts of the visible brands, filtered by brand, campaign, status, text or comma-separated ids, with paging. For the monthly content plan use list_content_plan_posts.',
    input: routeInput({}, postListInput),
    run: (actor, args) => {
      const { rest } = splitArgs(args, [], postListQuery);
      return svc(PostsService).list(actor, rest);
    },
  }),
  tool({
    name: 'create_post',
    module: 'content',
    kind: 'write',
    sensitive: false,
    permission: 'social.create_content',
    route: 'POST /content/posts',
    description:
      'Create a draft social post for a brand: title, caption, media and per-account variants. brandId is a uuid (list_brands). For the monthly content plan use create_content_plan_post.',
    input: routeInput({}, createPostBody),
    run: (actor, args) => {
      const { rest } = splitArgs(args, [], createPostBody);
      return svc(PostsService).create(actor, rest);
    },
  }),
  tool({
    name: 'get_post',
    module: 'content',
    kind: 'read',
    sensitive: false,
    permission: 'social.read',
    route: 'GET /content/posts/:id',
    description: 'Read one social post: caption, media, variants per account, status and version.',
    input: routeInput({ id: postId }),
    run: (actor, args) => svc(PostsService).get(actor, args.id.toLowerCase()),
  }),
  tool({
    name: 'update_post',
    module: 'content',
    kind: 'write',
    sensitive: false,
    permission: 'social.create_content',
    route: 'PATCH /content/posts/:id',
    description:
      'Edit a social post (title, brief, caption, media, variants, due time). Pass expectedVersion from get_post.',
    input: routeInput({ id: postId }, updatePostBody),
    run: (actor, args) => {
      const { params, rest } = splitArgs(args, ['id'], updatePostBody);
      return svc(PostsService).update(actor, params.id!, rest);
    },
  }),
  tool({
    name: 'validate_post',
    module: 'content',
    kind: 'read',
    sensitive: false,
    permission: 'social.read',
    route: 'POST /content/posts/:id/validate',
    description:
      'Check a post against the rules of every target platform (length, media) without changing it.',
    input: routeInput({ id: postId }),
    run: (actor, args) => svc(PostsService).validate(actor, args.id.toLowerCase()),
  }),
  tool({
    name: 'submit_post_for_review',
    module: 'content',
    kind: 'write',
    sensitive: false,
    permission: 'social.create_content',
    route: 'POST /content/posts/:id/submit',
    description:
      'Submit a post for review/approval: freezes a version and starts the brand approval route. Optional note.',
    input: routeInput({ id: postId }, submitPostBody),
    run: (actor, args) => {
      const { params, rest } = splitArgs(args, ['id'], submitPostBody);
      return svc(PostsService).submit(actor, params.id!, rest);
    },
  }),
  tool({
    name: 'transition_post',
    module: 'content',
    kind: 'write',
    sensitive: true,
    permission: 'social.create_content',
    alsoAccepts: ['social.schedule'],
    route: 'POST /content/posts/:id/transitions',
    description:
      'Move a post back into production or cancel it (to: "in_production" or "cancelled").',
    input: routeInput({ id: postId }, postTransitionBody),
    run: (actor, args) => {
      const { params, rest } = splitArgs(args, ['id'], postTransitionBody);
      return svc(PostsService).transition(actor, params.id!, rest);
    },
  }),
  tool({
    name: 'list_post_versions',
    module: 'content',
    kind: 'read',
    sensitive: false,
    permission: 'social.read',
    route: 'GET /content/posts/:id/versions',
    description: 'List the frozen versions of a post (one per submission).',
    input: routeInput({ id: postId }),
    run: (actor, args) => svc(PostsService).listVersions(actor, args.id.toLowerCase()),
  }),
  tool({
    name: 'get_post_version',
    module: 'content',
    kind: 'read',
    sensitive: false,
    permission: 'social.read',
    route: 'GET /content/posts/:id/versions/:versionId',
    description:
      'Read one frozen version of a post exactly as it was submitted. versionId comes from list_post_versions.',
    input: routeInput({ id: postId, versionId: idParam('Post version id') }),
    run: (actor, args) => {
      const { params } = splitArgs(args, ['id', 'versionId']);
      return svc(PostsService).getVersion(actor, params.id!, params.versionId!);
    },
  }),
  // ---- approvals
  tool({
    name: 'get_content_approval_summaries',
    module: 'content',
    kind: 'read',
    sensitive: false,
    permission: 'approval.read',
    alsoAccepts: ['approval.decide', 'social.read'],
    route: 'GET /content/approvals/summaries',
    description:
      'Describe content approval requests (which post, brand and version) for comma-separated approval request ids.',
    input: routeInput({}, summariesInput),
    run: (actor, args) => {
      const { rest } = splitArgs(args, [], summariesQuery);
      return svc(ContentApprovalsService).summaries(actor, rest.requestIds);
    },
  }),
  tool({
    name: 'preview_content_approval',
    module: 'content',
    kind: 'read',
    sensitive: false,
    permission: 'approval.read',
    alsoAccepts: ['approval.decide', 'social.read'],
    route: 'GET /content/approvals/:requestId/preview',
    description:
      'Show the exact post version an approval request is about, so it can be reviewed before deciding.',
    input: routeInput({ requestId: idParam('Approval request id') }),
    run: (actor, args) => svc(ContentApprovalsService).preview(actor, args.requestId.toLowerCase()),
  }),
  tool({
    name: 'list_post_approvals',
    module: 'content',
    kind: 'read',
    sensitive: false,
    permission: 'social.read',
    route: 'GET /content/posts/:postId/approvals',
    description: 'List the approval history of a post (requests, steps and decisions).',
    input: routeInput({ postId }),
    run: (actor, args) => svc(ContentApprovalsService).forPost(actor, args.postId.toLowerCase()),
  }),
  tool({
    name: 'get_brand_approval_settings',
    module: 'content',
    kind: 'read',
    sensitive: false,
    permission: 'social.read',
    route: 'GET /content/brands/:brandId/approval-settings',
    description:
      'Read the approval route of a brand: whether brand and client approval are required and who approves.',
    input: routeInput({ brandId }),
    run: (actor, args) =>
      svc(ContentApprovalsService).getSettings(actor, args.brandId.toLowerCase()),
  }),
  tool({
    name: 'set_brand_approval_settings',
    module: 'content',
    kind: 'write',
    sensitive: true,
    permission: 'social.manage_brand',
    route: 'PUT /content/brands/:brandId/approval-settings',
    description:
      'Replace the approval route of a brand (brand approvers, client recipients). Pass expectedVersion once settings exist.',
    input: routeInput({ brandId }, putApprovalSettingsBody),
    run: (actor, args) => {
      const { params, rest } = splitArgs(args, ['brandId'], putApprovalSettingsBody);
      return svc(ContentApprovalsService).putSettings(actor, params.brandId!, rest);
    },
  }),
  tool({
    name: 'unshare_post_from_clients',
    module: 'content',
    kind: 'write',
    sensitive: true,
    permission: 'social.manage_brand',
    route: 'DELETE /content/posts/:postId/client-share',
    description:
      'Take the shared version of a post away from the clients it was shared with (audited; the post itself stays).',
    input: routeInput({ postId }),
    run: async (actor, args) => {
      await svc(ContentApprovalsService).unshareFromClients(actor, args.postId.toLowerCase());
      return { unshared: true };
    },
  }),
];
