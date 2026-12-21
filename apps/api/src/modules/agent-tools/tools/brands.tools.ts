import {
  addBrandMemberBody,
  assignAccountBody,
  brandListQuery,
  createBrandBody,
  updateBrandBody,
} from '../../brands/brands.schemas.js';
import { BrandsService } from '../../brands/brands.service.js';
import { idParam, routeInput, splitArgs, svc, tool } from '../tool-input.js';
import type { ToolDef } from '../tool.types.js';

const id = idParam('Brand id (use list_brands to find it)');

/** Studio brands: list, read, create, edit, brand members and the social accounts assigned to a brand. */
export const BRANDS_TOOLS: readonly ToolDef[] = [
  tool({
    name: 'list_brands',
    module: 'brands',
    kind: 'read',
    sensitive: false,
    permission: 'social.read',
    route: 'GET /brands',
    description:
      'List the Studio brands the user can see, with paging. Use it to find brand ids for campaigns, content and publishing.',
    input: routeInput({}, brandListQuery),
    run: (actor, args) => {
      const { rest } = splitArgs(args, [], brandListQuery);
      return svc(BrandsService).list(actor, rest);
    },
  }),
  tool({
    name: 'create_brand',
    module: 'brands',
    kind: 'write',
    sensitive: false,
    permission: 'social.manage_brand',
    route: 'POST /brands',
    description:
      'Create a Studio brand. Needs a name and an IANA time zone such as "Africa/Cairo"; a description is optional.',
    input: routeInput({}, createBrandBody),
    run: (actor, args) => {
      const { rest } = splitArgs(args, [], createBrandBody);
      return svc(BrandsService).create(actor, rest);
    },
  }),
  tool({
    name: 'get_brand',
    module: 'brands',
    kind: 'read',
    sensitive: false,
    permission: 'social.read',
    route: 'GET /brands/:id',
    description:
      'Read one brand with its members, assigned social accounts and version. The id is a uuid (list_brands finds it).',
    input: routeInput({ id }),
    run: (actor, args) => svc(BrandsService).get(actor, args.id.toLowerCase()),
  }),
  tool({
    name: 'update_brand',
    module: 'brands',
    kind: 'write',
    sensitive: true,
    permission: 'social.manage_brand',
    route: 'PATCH /brands/:id',
    description:
      'Edit a brand (name, description, time zone) or archive/restore it with status. Pass expectedVersion from get_brand.',
    input: routeInput({ id }, updateBrandBody),
    run: (actor, args) => {
      const { params, rest } = splitArgs(args, ['id'], updateBrandBody);
      return svc(BrandsService).update(actor, params.id!, rest);
    },
  }),
  tool({
    name: 'add_brand_member',
    module: 'brands',
    kind: 'write',
    sensitive: true,
    permission: 'social.manage_brand',
    route: 'POST /brands/:id/members',
    description:
      'Give an organization member access to a brand. membershipId is a uuid (list_members or search finds it).',
    input: routeInput({ id }, addBrandMemberBody),
    run: (actor, args) => {
      const { params, rest } = splitArgs(args, ['id'], addBrandMemberBody);
      return svc(BrandsService).addMember(actor, params.id!, rest);
    },
  }),
  tool({
    name: 'remove_brand_member',
    module: 'brands',
    kind: 'write',
    sensitive: true,
    permission: 'social.manage_brand',
    route: 'DELETE /brands/:id/members/:membershipId',
    description:
      'Remove a member from a brand (they keep their organization membership). Ids are uuids from get_brand.',
    input: routeInput({ id, membershipId: idParam('Membership id of the brand member') }),
    run: async (actor, args) => {
      const { params } = splitArgs(args, ['id', 'membershipId']);
      await svc(BrandsService).removeMember(actor, params.id!, params.membershipId!);
      return { removed: true };
    },
  }),
  tool({
    name: 'assign_social_account_to_brand',
    module: 'brands',
    kind: 'write',
    sensitive: true,
    permission: 'social.manage_brand',
    route: 'POST /brands/:id/accounts',
    description:
      'Assign a connected social account to a brand so its posts can publish there. socialAccountId is a uuid from list_social_accounts.',
    input: routeInput({ id }, assignAccountBody),
    run: (actor, args) => {
      const { params, rest } = splitArgs(args, ['id'], assignAccountBody);
      return svc(BrandsService).assignAccount(actor, params.id!, rest);
    },
  }),
  tool({
    name: 'unassign_social_account_from_brand',
    module: 'brands',
    kind: 'write',
    sensitive: true,
    permission: 'social.manage_brand',
    route: 'DELETE /brands/:id/accounts/:socialAccountId',
    description:
      'Take a social account away from a brand (the account stays connected). Ids are uuids from get_brand.',
    input: routeInput({ id, socialAccountId: idParam('Social account id') }),
    run: async (actor, args) => {
      const { params } = splitArgs(args, ['id', 'socialAccountId']);
      await svc(BrandsService).unassignAccount(actor, params.id!, params.socialAccountId!);
      return { unassigned: true };
    },
  }),
];
