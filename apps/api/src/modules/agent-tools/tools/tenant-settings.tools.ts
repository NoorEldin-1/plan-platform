import { enabledFeatureFlags } from '@plan/types';
import { FeatureFlagsService } from '../../tenant-settings/feature-flags.service.js';
import { buildIntegrationStatus } from '../../tenant-settings/integrations.status.js';
import {
  updateFeatureFlagsBody,
  updateTenantSettingsBody,
} from '../../tenant-settings/tenant-settings.schemas.js';
import { TenantSettingsService } from '../../tenant-settings/tenant-settings.service.js';
import { routeInput, splitArgs, svc, tool } from '../tool-input.js';
import type { ToolDef } from '../tool.types.js';

/** Organization settings, feature flags and integration readiness (organization-level permissions). */
export const TENANT_SETTINGS_TOOLS: readonly ToolDef[] = [
  tool({
    name: 'get_organization_settings',
    module: 'tenant-settings',
    kind: 'read',
    sensitive: false,
    permission: 'settings.manage',
    gate: 'org',
    route: 'GET /settings',
    description:
      'For administrators: the organization settings (support e-mail, daily digest hour, whether guest invites are allowed) and their version.',
    input: routeInput({}),
    run: (actor) => svc(TenantSettingsService).getSettings(actor),
  }),
  tool({
    name: 'update_organization_settings',
    module: 'tenant-settings',
    kind: 'write',
    sensitive: true,
    permission: 'settings.manage',
    gate: 'org',
    route: 'PATCH /settings',
    description:
      'Change organization settings: supportEmail (or null), notificationDigestHour (0-23), allowGuestInvites, chatRetentionDays (30-3650: older chat messages are deleted for good; null keeps them). Pass expectedVersion from get_organization_settings.',
    input: routeInput({}, updateTenantSettingsBody),
    run: (actor, args) => {
      const { rest } = splitArgs(args, [], updateTenantSettingsBody);
      return svc(TenantSettingsService).updateSettings(actor, rest);
    },
  }),
  tool({
    name: 'get_feature_flags',
    module: 'tenant-settings',
    kind: 'read',
    sensitive: false,
    permission: null,
    route: 'GET /settings/feature-flags',
    description:
      'Which optional features (automation, social, AI and so on) are switched on for this organization. Explains why a tool says FEATURE_DISABLED.',
    input: routeInput({}),
    run: (actor) => svc(TenantSettingsService).getFlags(actor),
  }),
  tool({
    name: 'update_feature_flags',
    module: 'tenant-settings',
    kind: 'write',
    sensitive: true,
    approval: 'web',
    permission: 'settings.manage',
    gate: 'org',
    route: 'PATCH /settings/feature-flags',
    description:
      'Switch optional features on (true) or off (false) for the organization, or back to the platform default (null): flags is an object of flag name to value.',
    input: routeInput({}, updateFeatureFlagsBody),
    run: (actor, args) => {
      const { rest } = splitArgs(args, [], updateFeatureFlagsBody);
      return svc(TenantSettingsService).updateFlags(actor, rest);
    },
  }),
  tool({
    name: 'get_integration_status',
    module: 'tenant-settings',
    kind: 'read',
    sensitive: false,
    permission: 'integration.manage',
    gate: 'org',
    route: 'GET /settings/integrations',
    description:
      'For administrators: whether each integration (e-mail, storage, social networks, AI...) is configured and ready. Never shows secret values.',
    input: routeInput({}),
    run: async (actor) => {
      const enabled = enabledFeatureFlags(
        await svc(FeatureFlagsService).resolve(actor.organizationId),
      );
      return buildIntegrationStatus(process.env, enabled);
    },
  }),
];
