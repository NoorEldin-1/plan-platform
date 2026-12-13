import { Controller, Get, Header } from '@nestjs/common';
import { RequirePermission } from '@plan/permissions/nest';
import { enabledFeatureFlags } from '@plan/types';
import { CurrentActor, type Actor } from '../organizations/actor.js';
import { FeatureFlagsService } from './feature-flags.service.js';
import { buildIntegrationStatus, type IntegrationsDto } from './integrations.status.js';

/**
 * `GET /settings/integrations` (task 4.6b): read-only readiness of every integration for the admin screen. It reads
 * configuration only (never a secret value, never a network call). Needs the organization-level `integration.manage`.
 */
@Controller('settings')
export class IntegrationsController {
  constructor(private readonly flags: FeatureFlagsService) {}

  @Get('integrations')
  @Header('Cache-Control', 'no-store')
  @RequirePermission('integration.manage')
  async status(@CurrentActor() actor: Actor): Promise<IntegrationsDto> {
    const enabled = enabledFeatureFlags(await this.flags.resolve(actor.organizationId));
    return buildIntegrationStatus(process.env, enabled);
  }
}
