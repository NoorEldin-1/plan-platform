import {
  campaignListQuery,
  createCampaignBody,
  updateCampaignBody,
} from '../../campaigns/campaigns.schemas.js';
import { CampaignsService } from '../../campaigns/campaigns.service.js';
import { idParam, routeInput, splitArgs, svc, tool } from '../tool-input.js';
import type { ToolDef } from '../tool.types.js';

const id = idParam('Campaign id (use list_campaigns to find it)');

/** Studio campaigns: list, read, create, edit. */
export const CAMPAIGNS_TOOLS: readonly ToolDef[] = [
  tool({
    name: 'list_campaigns',
    module: 'campaigns',
    kind: 'read',
    sensitive: false,
    permission: 'social.read',
    route: 'GET /campaigns',
    description:
      'List marketing campaigns of the brands the user can see, filtered by brand or status, with paging.',
    input: routeInput({}, campaignListQuery),
    run: (actor, args) => {
      const { rest } = splitArgs(args, [], campaignListQuery);
      return svc(CampaignsService).list(actor, rest);
    },
  }),
  tool({
    name: 'create_campaign',
    module: 'campaigns',
    kind: 'write',
    sensitive: false,
    permission: 'social.manage_campaign',
    route: 'POST /campaigns',
    description:
      'Create a campaign for a brand. Needs brandId (uuid, list_brands), a name, startDate and endDate (YYYY-MM-DD); a budget needs a currency.',
    input: routeInput({}, createCampaignBody),
    run: (actor, args) => {
      const { rest } = splitArgs(args, [], createCampaignBody);
      return svc(CampaignsService).create(actor, rest);
    },
  }),
  tool({
    name: 'get_campaign',
    module: 'campaigns',
    kind: 'read',
    sensitive: false,
    permission: 'social.read',
    route: 'GET /campaigns/:id',
    description: 'Read one campaign: brand, dates, budget, channels, KPIs, status and version.',
    input: routeInput({ id }),
    run: (actor, args) => svc(CampaignsService).get(actor, args.id.toLowerCase()),
  }),
  tool({
    name: 'update_campaign',
    module: 'campaigns',
    kind: 'write',
    sensitive: false,
    permission: 'social.manage_campaign',
    route: 'PATCH /campaigns/:id',
    description:
      'Edit a campaign (name, objective, dates YYYY-MM-DD, status, budget, channels, KPIs). Pass expectedVersion from get_campaign.',
    input: routeInput({ id }, updateCampaignBody),
    run: (actor, args) => {
      const { params, rest } = splitArgs(args, ['id'], updateCampaignBody);
      return svc(CampaignsService).update(actor, params.id!, rest);
    },
  }),
];
