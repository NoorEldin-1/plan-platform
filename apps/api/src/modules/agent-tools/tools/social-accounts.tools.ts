import { z } from 'zod';
import {
  archiveCompetitorBody,
  createCompetitorBody,
  listCompetitorsQuery,
} from '../../social-accounts/competitors.schemas.js';
import { CompetitorsService } from '../../social-accounts/competitors.service.js';
import {
  connectAccountBody,
  disconnectAccountBody,
  listAccountsQuery,
  listMetricsQuery,
  reauthorizeAccountBody,
  updateAccountBody,
} from '../../social-accounts/social-accounts.schemas.js';
import { SocialAccountsService } from '../../social-accounts/social-accounts.service.js';
import { listInboxQuery, updateInboxItemBody } from '../../social-accounts/social-inbox.schemas.js';
import { SocialInboxService } from '../../social-accounts/social-inbox.service.js';
import { idParam, routeInput, splitArgs, svc, tool } from '../tool-input.js';
import type { ToolDef } from '../tool.types.js';

const accountId = idParam('Social account id (use list_social_accounts to find it)');
const competitorId = idParam('Competitor id (use list_competitors to find it)');

// Raw strings in the flat input; the route's own schema splits / normalizes them in `run`.
const metricsInput = z.object({
  ...listMetricsQuery.shape,
  postIds: z.string().optional().describe('Provider post ids, comma separated (at most 100)'),
});
const competitorInput = z.object({
  ...createCompetitorBody.shape,
  handle: z.string().max(100).describe('The public handle, with or without "@"'),
});

/** Social accounts (connection, status, metrics), competitor tracking and the community inbox. */
export const SOCIAL_ACCOUNTS_TOOLS: readonly ToolDef[] = [
  tool({
    name: 'list_social_providers',
    module: 'social-accounts',
    kind: 'read',
    sensitive: false,
    permission: 'social.read',
    route: 'GET /social/providers',
    description:
      'List the social platforms that can be connected in this organization and what each supports.',
    input: routeInput({}),
    run: async (actor) => ({ items: svc(SocialAccountsService).providers(actor) }),
  }),
  tool({
    name: 'list_social_accounts',
    module: 'social-accounts',
    kind: 'read',
    sensitive: false,
    permission: 'social.read',
    route: 'GET /social/accounts',
    description:
      'List connected social accounts, filtered by provider, status or brand. Use it to find account ids for brands and posts.',
    input: routeInput({}, listAccountsQuery),
    run: (actor, args) => {
      const { rest } = splitArgs(args, [], listAccountsQuery);
      return svc(SocialAccountsService).list(actor, rest);
    },
  }),
  tool({
    name: 'connect_social_account',
    module: 'social-accounts',
    kind: 'write',
    sensitive: true,
    approval: 'web',
    permission: 'social.connect_account',
    route: 'POST /social/accounts/connect',
    description:
      'Start connecting a social account: returns the provider authorization link that the person must open in a browser to finish.',
    input: routeInput({}, connectAccountBody),
    run: (actor, args) => {
      const { rest } = splitArgs(args, [], connectAccountBody);
      return svc(SocialAccountsService).connect(actor, rest);
    },
  }),
  tool({
    name: 'get_social_metrics',
    module: 'social-accounts',
    kind: 'read',
    sensitive: false,
    permission: 'social.read',
    route: 'GET /social/metrics',
    description:
      'Latest metric readings per published post. Needs accountId (uuid) or comma-separated provider postIds; paged.',
    input: routeInput({}, metricsInput),
    run: (actor, args) => {
      const { rest } = splitArgs(args, [], listMetricsQuery);
      return svc(SocialAccountsService).metrics(actor, rest);
    },
  }),
  tool({
    name: 'get_social_account',
    module: 'social-accounts',
    kind: 'read',
    sensitive: false,
    permission: 'social.read',
    route: 'GET /social/accounts/:id',
    description: 'Read one connected social account: provider, status, brand and version.',
    input: routeInput({ id: accountId }),
    run: (actor, args) => svc(SocialAccountsService).get(actor, args.id.toLowerCase()),
  }),
  tool({
    name: 'update_social_account',
    module: 'social-accounts',
    kind: 'write',
    sensitive: true,
    permission: 'social.connect_account',
    route: 'PATCH /social/accounts/:id',
    description:
      'Move a social account to another brand (brandId uuid, or null for none). Pass expectedVersion from get_social_account.',
    input: routeInput({ id: accountId }, updateAccountBody),
    run: (actor, args) => {
      const { params, rest } = splitArgs(args, ['id'], updateAccountBody);
      return svc(SocialAccountsService).update(actor, params.id!, rest);
    },
  }),
  tool({
    name: 'reauthorize_social_account',
    module: 'social-accounts',
    kind: 'write',
    sensitive: true,
    permission: 'social.connect_account',
    route: 'POST /social/accounts/:id/reauthorize',
    description:
      'Start re-authorizing a social account whose access expired: returns the provider link the person must open to finish.',
    input: routeInput({ id: accountId }, reauthorizeAccountBody),
    run: (actor, args) => {
      const { params, rest } = splitArgs(args, ['id'], reauthorizeAccountBody);
      return svc(SocialAccountsService).reauthorize(actor, params.id!, rest);
    },
  }),
  tool({
    name: 'check_social_account',
    module: 'social-accounts',
    kind: 'write',
    sensitive: false,
    permission: 'social.connect_account',
    route: 'POST /social/accounts/:id/check',
    description:
      'Refresh the credentials of a social account now, to see whether it still works or needs re-authorization.',
    input: routeInput({ id: accountId }),
    run: (actor, args) => svc(SocialAccountsService).check(actor, args.id.toLowerCase()),
  }),
  tool({
    name: 'disconnect_social_account',
    module: 'social-accounts',
    kind: 'write',
    sensitive: true,
    approval: 'web',
    permission: 'social.connect_account',
    route: 'POST /social/accounts/:id/disconnect',
    description:
      'Disconnect a social account (its tokens are revoked and it can no longer publish). expectedVersion is optional.',
    input: routeInput({ id: accountId }, disconnectAccountBody),
    run: (actor, args) => {
      const { params, rest } = splitArgs(args, ['id'], disconnectAccountBody);
      return svc(SocialAccountsService).disconnect(actor, params.id!, rest);
    },
  }),
  // ---- competitors
  tool({
    name: 'list_competitor_providers',
    module: 'social-accounts',
    kind: 'read',
    sensitive: false,
    permission: 'social.read',
    route: 'GET /studio/competitors/providers',
    description: 'List the platforms on which public competitor accounts can be followed.',
    input: routeInput({}),
    run: async (actor) => svc(CompetitorsService).providers(actor),
  }),
  tool({
    name: 'list_competitors',
    module: 'social-accounts',
    kind: 'read',
    sensitive: false,
    permission: 'social.read',
    route: 'GET /studio/competitors',
    description:
      'List the competitor accounts brands follow (active by default), optionally for one brand (uuid).',
    input: routeInput({}, listCompetitorsQuery),
    run: (actor, args) => {
      const { rest } = splitArgs(args, [], listCompetitorsQuery);
      return svc(CompetitorsService).list(actor, rest);
    },
  }),
  tool({
    name: 'get_competitor',
    module: 'social-accounts',
    kind: 'read',
    sensitive: false,
    permission: 'social.read',
    route: 'GET /studio/competitors/:id',
    description: 'Read one followed competitor account with its latest public readings.',
    input: routeInput({ id: competitorId }),
    run: (actor, args) => svc(CompetitorsService).get(actor, args.id.toLowerCase()),
  }),
  tool({
    name: 'add_competitor',
    module: 'social-accounts',
    kind: 'write',
    sensitive: false,
    permission: 'social.manage_brand',
    route: 'POST /studio/competitors',
    description:
      'Follow a public competitor account for a brand: brandId (uuid), provider and handle; displayName optional.',
    input: routeInput({}, competitorInput),
    run: (actor, args) => {
      const { rest } = splitArgs(args, [], createCompetitorBody);
      return svc(CompetitorsService).create(actor, rest);
    },
  }),
  tool({
    name: 'archive_competitor',
    module: 'social-accounts',
    kind: 'write',
    sensitive: true,
    permission: 'social.manage_brand',
    route: 'POST /studio/competitors/:id/archive',
    description:
      'Stop following a competitor account (archived, history kept). Pass expectedVersion from get_competitor.',
    input: routeInput({ id: competitorId }, archiveCompetitorBody),
    run: (actor, args) => {
      const { params, rest } = splitArgs(args, ['id'], archiveCompetitorBody);
      return svc(CompetitorsService).archive(actor, params.id!, rest);
    },
  }),
  // ---- inbox
  tool({
    name: 'list_social_inbox',
    module: 'social-accounts',
    kind: 'read',
    sensitive: false,
    permission: 'social.read',
    route: 'GET /studio/inbox',
    description:
      'List community inbox items (comments, messages, mentions), open by default, filtered by account or kind, with paging.',
    input: routeInput({}, listInboxQuery),
    run: (actor, args) => {
      const { rest } = splitArgs(args, [], listInboxQuery);
      return svc(SocialInboxService).list(actor, rest);
    },
  }),
  tool({
    name: 'get_social_inbox_sync',
    module: 'social-accounts',
    kind: 'read',
    sensitive: false,
    permission: 'social.read',
    route: 'GET /studio/inbox/sync',
    description: 'Show when the community inbox was last synced from each account.',
    input: routeInput({}),
    run: async (actor) => svc(SocialInboxService).sync(actor),
  }),
  tool({
    name: 'update_social_inbox_item',
    module: 'social-accounts',
    kind: 'write',
    sensitive: false,
    permission: 'social.publish',
    route: 'PATCH /studio/inbox/:id',
    description:
      'Close or reopen an inbox item and/or (un)assign it to a member. Pass expectedVersion from list_social_inbox.',
    input: routeInput({ id: idParam('Inbox item id') }, updateInboxItemBody),
    run: (actor, args) => {
      const { params, rest } = splitArgs(args, ['id'], updateInboxItemBody);
      return svc(SocialInboxService).update(actor, params.id!, rest);
    },
  }),
];
